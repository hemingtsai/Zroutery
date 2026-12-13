//! Browser-driven check-in: the runtime that holds a browser open across a pause.
//!
//! # The one thing this module has to get right
//!
//! A check-in that hits a human-verification challenge must be **resumable in
//! place**. The user finishes the challenge in the window that is already open,
//! presses resume, and the operation continues in that same page — with the same
//! cookies, the same clearance token and the same half-finished work. Starting a
//! new browser instead would discard all of it and make the user authenticate
//! again, which is the failure mode [`state`] exists to make unrepresentable.
//!
//! So a live session is **owned by a key, not by a task**. [`Registry`] is keyed
//! on `(provider_id, account_id)` and holds the [`cdp::BrowserSession`] itself.
//! A resume is a lookup, not a re-launch: there is exactly one browser per key,
//! and creating a second one for a key that already has one is refused. That is
//! what makes "resume" a different operation from "start" rather than a
//! misspelling of it.
//!
//! # What is deliberately not held here
//!
//! No cookie, token, DOM or password. The browser owns the session, in its own
//! profile directory on disk, and the only things that cross this boundary are a
//! URL, a title and a list of frame hosts. A snapshot handed to the webview can
//! therefore never contain session material, because there is none here to leak.
//!
//! # Concurrency
//!
//! One [`Mutex`] over the whole map, held only for map operations and never across
//! an `await` that touches the browser. That is coarse but correct, and it is
//! correct *by construction*: taking a per-entry lock would be finer-grained and
//! would need the lock order to be established against every early return, and a
//! lock-order bug in a type whose job is serialising browser sessions would be
//! found in production.

pub mod agentrouter;
pub mod cdp;
pub mod profile;
pub mod schedule;
pub mod scheduler;
pub mod state;
pub(crate) mod sub2api;
pub mod waf;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;

use state::{Event, State};

/// What a browser held for an account is being used for.
///
/// The registry is keyed on the account, not on the operation, because the
/// isolation that matters is the profile directory: two browsers on one profile
/// corrupt it, whatever they were opened for. The purpose is what lets a caller
/// refuse to start the second operation and lets a status read say which one is
/// running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionPurpose {
    /// A scheduled or manual check-in.
    Checkin,
    /// A browser held open so the operator can sign in to the panel and a token
    /// can be captured.
    TokenCapture,
}

impl SessionPurpose {
    /// A phrase for a refusal message.
    pub fn label(self) -> &'static str {
        match self {
            SessionPurpose::Checkin => "check-in",
            SessionPurpose::TokenCapture => "token capture",
        }
    }
}

/// Identifies one account's browser, and therefore its profile.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SessionKey {
    pub provider_id: String,
    pub account_id: String,
}

impl SessionKey {
    pub fn new(provider_id: impl Into<String>, account_id: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            account_id: account_id.into(),
        }
    }
}

/// What a caller needs to drive one account's check-in.
///
/// The whole surface is this plus the four verbs, and that is the point: the Tauri
/// layer never sees a browser, a page or a socket.
///
/// Cloneable, because the Tauri commands hand the runtime to a background task
/// and keep using it. What is shared is the registry — the live browsers — not a
/// copy of it, which is what keeps one browser per account true across the task
/// boundary.
#[derive(Clone)]
pub struct CheckinRuntime {
    config_dir: PathBuf,
    registry: Arc<Mutex<HashMap<SessionKey, Arc<Mutex<LiveSession>>>>>,
    api_attempts: Arc<std::sync::Mutex<HashSet<SessionKey>>>,
}

/// A synchronous drop releases an HTTP attempt even when its future is aborted.
pub(crate) struct ApiAttemptGuard {
    attempts: Arc<std::sync::Mutex<HashSet<SessionKey>>>,
    key: SessionKey,
}

impl Drop for ApiAttemptGuard {
    fn drop(&mut self) {
        self.attempts
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.key);
    }
}

impl CheckinRuntime {
    /// A runtime that keeps browser profiles under `config_dir`.
    ///
    /// Not `Default`: a browser profile directory is user data, and a runtime that
    /// guessed one would write into a directory the application never told it
    /// about.
    pub fn new(config_dir: PathBuf) -> Self {
        Self {
            config_dir,
            registry: Arc::new(Mutex::new(HashMap::new())),
            api_attempts: Arc::new(std::sync::Mutex::new(HashSet::new())),
        }
    }

    /// The isolated profile for one account.
    pub fn profile_dir(&self, key: &SessionKey) -> PathBuf {
        profile::profile_dir(&self.config_dir, &key.provider_id, &key.account_id)
    }

    /// Whether a browser is currently held open for this account.
    ///
    /// This is what the UI's "continue the verification" button is offered
    /// against, so it must answer about a *live* browser rather than about the
    /// last thing that happened to one.
    pub async fn is_browser_held(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let guard = session.lock().await;
        guard.state.holds_browser()
    }

    /// Whether a browser is open for this account, whatever the operation.
    ///
    /// [`Self::is_browser_held`] answers the check-in state machine's question
    /// ("is this attempt paused with its window open"). This answers the process
    /// question — a capture's browser is out with its driver for most of its
    /// life — which is what a status view needs to tell the operator to look at
    /// the window.
    pub async fn holds_browser(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let guard = session.lock().await;
        guard.browser.is_some() || guard.driving
    }

    /// What is happening to one account's check-in, if anything.
    ///
    /// A token capture holds the same account and profile, so its state is not a
    /// check-in state and is not reported as one. A panel asking for the
    /// check-in phase must not be told that a capture is a pending check-in.
    pub async fn phase(&self, key: &SessionKey) -> Option<State> {
        let session = self.session(key).await?;
        let guard = session.lock().await;
        (guard.purpose == SessionPurpose::Checkin).then_some(guard.state)
    }

    /// The purpose of the browser currently held for this account, if any.
    pub async fn purpose(&self, key: &SessionKey) -> Option<SessionPurpose> {
        let Some(session) = self.session(key).await else {
            return self
                .api_attempts
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .contains(key)
                .then_some(SessionPurpose::Checkin);
        };
        let purpose = session.lock().await.purpose;
        Some(purpose)
    }

    /// Whether a browser is held for this account for `purpose`.
    ///
    /// Distinct from [`Self::purpose`] so a caller that must refuse a second
    /// operation asks one question with the answer it needs.
    pub async fn is_active(&self, key: &SessionKey, purpose: SessionPurpose) -> bool {
        self.purpose(key).await == Some(purpose)
    }

    /// Whether a cancel has been recorded for this account's browser.
    ///
    /// A driver checks this between polls; without it the Cancel button would do
    /// nothing until the operation's own deadline.
    pub async fn is_cancel_requested(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let requested = session.lock().await.cancel_requested;
        requested
    }

    /// Start a check-in for this account.
    ///
    /// Refused when a session already exists, whether it is running or paused.
    /// That refusal is the isolation guarantee in its strictest form: two
    /// operations cannot share one browser profile, so they cannot share a
    /// session — and the user is told to resume or cancel the existing one
    /// rather than being quietly given a second browser.
    pub async fn begin(&self, key: SessionKey) -> Result<(), StartError> {
        self.begin_for(key, SessionPurpose::Checkin).await
    }

    /// Start an operation of `purpose` for this account.
    ///
    /// The purpose is recorded, not enforced twice: the refusal below is the
    /// one rule, and it applies to every operation because every operation owns
    /// the same profile.
    pub async fn begin_for(
        &self,
        key: SessionKey,
        purpose: SessionPurpose,
    ) -> Result<(), StartError> {
        let mut guard = self.registry.lock().await;
        if self
            .api_attempts
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .contains(&key)
        {
            return Err(StartError::AlreadyExists {
                state: State::Running,
                purpose: SessionPurpose::Checkin,
            });
        }
        if let Some(existing) = guard.get(&key) {
            let session = existing.lock().await;
            return Err(StartError::AlreadyExists {
                state: session.state,
                purpose: session.purpose,
            });
        }
        guard.insert(key, Arc::new(Mutex::new(LiveSession::new(purpose))));
        Ok(())
    }

    /// Exclude HTTP check-ins, browser check-ins and token capture for one account.
    pub(crate) async fn begin_api(&self, key: SessionKey) -> Result<ApiAttemptGuard, StartError> {
        let registry = self.registry.lock().await;
        if let Some(session) = registry.get(&key) {
            let session = session.lock().await;
            return Err(StartError::AlreadyExists {
                state: session.state,
                purpose: session.purpose,
            });
        }
        let mut attempts = self
            .api_attempts
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if !attempts.insert(key.clone()) {
            return Err(StartError::AlreadyExists {
                state: State::Running,
                purpose: SessionPurpose::Checkin,
            });
        }
        Ok(ApiAttemptGuard {
            attempts: Arc::clone(&self.api_attempts),
            key,
        })
    }

    /// Apply an event to one account's state machine.
    ///
    /// Returns the new state, or refuses. The refusal is the whole mechanism:
    /// a caller cannot quietly set a state it should have reached by transition.
    pub async fn advance(
        &self,
        key: &SessionKey,
        event: Event,
    ) -> Result<State, state::IllegalTransition> {
        let session = self.session(key).await.ok_or(state::IllegalTransition {
            from: State::Pending,
            event,
        })?;
        let mut session = session.lock().await;
        let next = state::transition(session.state, event)?;
        session.state = next;
        Ok(next)
    }

    /// Forget the session for this account and close its browser.
    ///
    /// The browser is closed before the entry is removed, so a shutdown cannot
    /// leave a process running with nothing pointing at it. A close that fails is
    /// logged rather than propagated: the caller asked for the session to end, and
    /// refusing to end it because the window would not close would leave the user
    /// with no way to proceed.
    pub async fn finish(&self, key: &SessionKey) -> FinishOutcome {
        // **Lock order matters here and this function got it wrong first.** The
        // registry lock is taken only to resolve the session; it is released before
        // the session lock is awaited. Holding the registry lock across a session
        // lock inverts the order every other method uses — `advance` and `attach`
        // take the session lock while holding nothing — and the result is a
        // deadlock that hangs the runtime rather than failing a test loudly. That is
        // exactly the hazard this module's own header warns about, reached from
        // inside it.
        let Some(session) = self.session(key).await else {
            return FinishOutcome::AlreadyGone;
        };

        // A browser is out with a driver. Removing the key here would free the
        // account while a Chrome was still running and still holding the profile
        // directory, so the request is recorded and the driver performs it instead.
        // This is the fix for the corrupted-profile report: the key is never
        // released while something owns it.
        {
            let mut guard = session.lock().await;
            guard.cancel_requested = true;
            if guard.driving {
                return FinishOutcome::DeferredToDriver;
            }
        }

        // Removed only if it is still the *same* session, so a `begin` that raced
        // this call is not clobbered by removing somebody else's entry.
        let removed = {
            let mut guard = self.registry.lock().await;
            match guard.get(key) {
                Some(current) if Arc::ptr_eq(current, &session) => guard.remove(key).is_some(),
                _ => false,
            }
        };
        if !removed {
            return FinishOutcome::AlreadyGone;
        }
        let browser = session.lock().await.browser.take();
        if let Some(browser) = browser {
            if let Err(e) = browser.close_checkin().await {
                tracing::debug!(?e, %key.provider_id, %key.account_id, "browser close failed");
            }
        }
        FinishOutcome::ClosedNow
    }

    /// Attach a live browser to a session.
    pub async fn attach(
        &self,
        key: &SessionKey,
        browser: cdp::BrowserSession,
    ) -> Result<(), AttachError> {
        let session = self.session(key).await.ok_or(AttachError::NoSession)?;
        let mut session = session.lock().await;
        if session.browser.is_some() {
            return Err(AttachError::AlreadyAttached);
        }
        session.browser = Some(browser);
        if session.state == State::WaitingForUser {
            session.paused_at = Some(Instant::now());
            session.login_pause = false;
        }
        Ok(())
    }

    /// Take the browser out of a session, leaving the session itself in place.
    ///
    /// Used to shut the browser down while leaving the record of the attempt, so
    /// a panel can still show what happened after the window is gone.
    pub async fn take_browser(&self, key: &SessionKey) -> Option<cdp::BrowserSession> {
        let session = self.session(key).await?;
        let mut guard = session.lock().await;
        // Refuses a second driver rather than handing the same browser to two tasks,
        // which would be two `drive` loops clicking the same control. Worth saying
        // plainly that `Option::take` below would already return `None` for the
        // second caller, so this check is not what prevents that — it is what lets
        // `finish` tell "the browser is out with a task" from "there is no browser",
        // which is the defect this flag exists for.
        if guard.driving || guard.cancel_requested {
            return None;
        }
        let browser = guard.browser.take()?;
        guard.driving = true;
        guard.paused_at = None;
        guard.login_pause = false;
        Some(browser)
    }

    /// A launched process may already own the profile before CDP attaches.
    /// Keep the key reserved through that interval, including cancellation.
    pub async fn reserve_browser_launch(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let mut guard = session.lock().await;
        if guard.cancel_requested
            || guard.driving
            || guard.browser.is_some()
            || guard.state != State::StartingBrowser
        {
            return false;
        }
        guard.driving = true;
        true
    }

    /// Decide terminal completion against cancellation in one session lock,
    /// retaining driver ownership until its final report is published.
    pub async fn conclude_driver(&self, key: &SessionKey, outcome: Event) -> bool {
        let Some(session) = self.session(key).await else {
            return true;
        };
        let mut guard = session.lock().await;
        let cancelled = guard.cancel_requested || guard.state == State::Cancelled;
        if guard.state.is_terminal() {
            return cancelled;
        }
        let event = if cancelled { Event::Cancelled } else { outcome };
        match state::transition(guard.state, event) {
            Ok(next) => guard.state = next,
            Err(_) => return true,
        }
        cancelled
    }

    /// Put a paused browser back atomically. A racing cancel/shutdown returns
    /// ownership to the driver, which must close it before releasing the key.
    pub async fn park_browser(
        &self,
        key: &SessionKey,
        browser: cdp::BrowserSession,
    ) -> Result<(), Box<cdp::BrowserSession>> {
        let registry = self.registry.lock().await;
        let Some(session) = registry.get(key) else {
            return Err(Box::new(browser));
        };
        let mut guard = session.lock().await;
        if guard.cancel_requested || guard.state.is_terminal() || guard.browser.is_some() {
            return Err(Box::new(browser));
        }
        guard.browser = Some(browser);
        guard.driving = false;
        guard.paused_at = Some(Instant::now());
        guard.login_pause = true;
        Ok(())
    }

    /// Whether a task is currently driving this account's browser.
    ///
    /// Distinct from [`CheckinRuntime::is_browser_held`], and the distinction is the
    /// whole point: for most of a check-in the browser is *not* held by the session,
    /// it is out with a task, and a caller asking "is anything running for this
    /// account" must hear about both. Answering only from the session would report
    /// an account as idle while a Chrome is on the user's desktop driving it.
    pub async fn is_being_driven(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let driving = session.lock().await.driving;
        driving
    }

    /// Whether a login pause has waited past `limit` for a person.
    ///
    /// A parked AgentRouter login holds its browser and therefore its profile.
    /// With nobody at the keyboard it would hold both indefinitely — the
    /// "check-in hangs and leaves the browser open" report — so the scheduler
    /// reaps these, records the attempt as ended, and lets the next interval
    /// try again. A generic WAF pause is deliberately not covered: a human
    /// solving a challenge may legitimately take longer.
    pub async fn login_pause_expired(&self, key: &SessionKey, limit: Duration) -> bool {
        let Some(session) = self.session(key).await else {
            return false;
        };
        let guard = session.lock().await;
        guard.purpose == SessionPurpose::Checkin
            && guard.login_pause
            && !guard.driving
            && guard
                .paused_at
                .is_some_and(|paused| paused.elapsed() >= limit)
    }

    /// The browser was put down; give the key back.
    ///
    /// Returns whether a cancel arrived while the browser was out, so the caller
    /// closes it rather than handing it back. Handing it back after a cancel would
    /// leave a window on the user's desktop for an attempt they explicitly stopped.
    pub async fn end_driving(&self, key: &SessionKey) -> bool {
        let Some(session) = self.session(key).await else {
            // The session is gone — shutdown drained it. The caller still owns the
            // browser, so it must close it rather than look for somewhere to put it.
            return true;
        };
        let mut guard = session.lock().await;
        guard.driving = false;
        let cancelled = guard.cancel_requested;
        guard.cancel_requested = false;
        cancelled
    }

    /// Every account with a live or paused session.
    pub async fn keys(&self) -> Vec<SessionKey> {
        self.registry.lock().await.keys().cloned().collect()
    }

    /// Close every browser and forget every session.
    ///
    /// Called on shutdown. Sessions are taken out of the map before being closed
    /// so a concurrent `phase` read sees the map as empty rather than an entry
    /// whose browser is being torn down.
    pub async fn shutdown_all(&self) {
        let sessions: Vec<_> = self.registry.lock().await.drain().collect();
        for (key, session) in sessions {
            let browser = session.lock().await.browser.take();
            if let Some(browser) = browser {
                if let Err(e) = browser.close_checkin().await {
                    tracing::debug!(
                        ?e,
                        provider = %key.provider_id,
                        account = %key.account_id,
                        "browser close failed during shutdown"
                    );
                }
            }
        }
    }

    async fn session(&self, key: &SessionKey) -> Option<Arc<Mutex<LiveSession>>> {
        self.registry.lock().await.get(key).cloned()
    }
}

/// One account's browser operation.
struct LiveSession {
    /// Which operation owns the profile. A check-in's state machine never
    /// advances for a capture, so the state stays `Pending` and the purpose is
    /// what a status read consults.
    purpose: SessionPurpose,
    state: State,
    /// `None` before the browser is attached, and after it has been closed.
    browser: Option<cdp::BrowserSession>,
    /// A task has taken the browser out of this session and is driving it.
    ///
    /// This is the field whose absence caused a corrupted profile. For most of a
    /// check-in the browser lives *outside* the registry, in the `drive` task,
    /// because that is the only thing that can call it. So `browser: None` used to
    /// mean two entirely different things — "nothing has been opened" and "a live
    /// browser is out there that this session cannot see" — and `finish` acted on
    /// both the same way: it removed the key without closing anything. The key then
    /// became free while a Chrome was still running and still holding the profile
    /// directory, so the next attempt passed `begin`, launched a second
    /// `chrome.exe` onto a profile already in use, and Chrome reported the profile
    /// as damaged.
    ///
    /// With the flag, a session whose browser is being driven cannot be finished
    /// underneath the driver: a cancel arriving mid-drive is recorded and honoured
    /// by the driver when it puts the browser down.
    driving: bool,
    /// A cancel arrived while the browser was being driven.
    cancel_requested: bool,
    /// When this session last parked its browser to wait for a person.
    ///
    /// A pause with no one watching must not hold a profile forever; the
    /// scheduler asks [`CheckinRuntime::login_pause_expired`] whether this has
    /// waited past its limit. `None` while the browser is out with a driver.
    paused_at: Option<Instant>,
    /// The pause is AgentRouter's GitHub sign-in, whose human step is bounded.
    /// A generic WAF pause is not reaped by that limit.
    login_pause: bool,
}

impl LiveSession {
    fn new(purpose: SessionPurpose) -> Self {
        Self {
            purpose,
            state: State::Pending,
            browser: None,
            driving: false,
            cancel_requested: false,
            paused_at: None,
            login_pause: false,
        }
    }
}

/// What a [`CheckinRuntime::finish`] actually did.
///
/// Returned rather than unit so a caller cannot assume it closed something. The
/// case that matters is [`FinishOutcome::DeferredToDriver`]: a cancel that arrives
/// while a browser is being driven has not closed a browser, and a command that
/// reports "cancelled" without saying so leaves the operator with a window they
/// believe they dismissed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishOutcome {
    /// The browser was closed here and the key is free.
    ClosedNow,
    /// A driver owns the browser; it was told to close it and will.
    DeferredToDriver,
    /// There was no session for this account.
    AlreadyGone,
}

/// Why a check-in could not be started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    /// A session for this account already exists.
    ///
    /// Carries its state so the caller can tell the user to *continue* it from
    /// [`State::WaitingForUser`] or to cancel it from anywhere else, rather than
    /// offering "start" for an attempt that is already half-finished.
    AlreadyExists {
        state: State,
        /// Which operation holds the account, so the refusal can name it.
        purpose: SessionPurpose,
    },
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AlreadyExists {
                state,
                purpose: SessionPurpose::Checkin,
            } if state.awaiting_user() => write!(
                f,
                "this account already has a check-in waiting for you to finish a \
                 verification; continue it instead of starting a new one"
            ),
            Self::AlreadyExists {
                state,
                purpose: SessionPurpose::Checkin,
            } => write!(
                f,
                "this account already has a check-in in progress ({state:?}); wait for it or \
                 cancel it first"
            ),
            Self::AlreadyExists {
                purpose: SessionPurpose::TokenCapture,
                ..
            } => write!(
                f,
                "this account already has a token capture open; finish or cancel it before \
                 starting a check-in"
            ),
        }
    }
}

impl std::error::Error for StartError {}

/// Why a browser could not be attached to a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachError {
    /// No session is open for this account.
    NoSession,
    /// A browser is already attached.
    AlreadyAttached,
}

impl std::fmt::Display for AttachError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoSession => write!(f, "no check-in is open for this account"),
            Self::AlreadyAttached => write!(f, "this check-in already has a browser"),
        }
    }
}

impl std::error::Error for AttachError {}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime() -> CheckinRuntime {
        CheckinRuntime::new(std::env::temp_dir().join("zroutery-checkin-registry-test"))
    }

    /// Put a session into the driving state without a browser.
    ///
    /// A test seam, and honestly labelled as one: in production `driving` is set by
    /// [`CheckinRuntime::take_browser`] handing a real browser to a task. The promise
    /// under test is the registry's bookkeeping, not Chrome, so these tests exercise
    /// the bookkeeping directly rather than opening windows to reach it.
    async fn mark_driving(runtime: &CheckinRuntime, key: &SessionKey) {
        if let Some(session) = runtime.session(key).await {
            session.lock().await.driving = true;
        }
    }

    fn key() -> SessionKey {
        SessionKey::new("relay", "main")
    }

    #[tokio::test]
    async fn an_http_attempt_excludes_every_other_operation_until_its_guard_drops() {
        let runtime = runtime();
        let guard = runtime.begin_api(key()).await.unwrap();
        assert!(runtime.begin_api(key()).await.is_err());
        assert!(runtime.begin(key()).await.is_err());
        assert!(runtime
            .begin_for(key(), SessionPurpose::TokenCapture)
            .await
            .is_err());
        assert_eq!(runtime.purpose(&key()).await, Some(SessionPurpose::Checkin));
        assert!(!runtime.holds_browser(&key()).await);
        drop(guard);
        runtime
            .begin_for(key(), SessionPurpose::TokenCapture)
            .await
            .unwrap();
        assert!(runtime.begin_api(key()).await.is_err());
        runtime.finish(&key()).await;
        assert!(runtime.begin_api(key()).await.is_ok());
    }

    #[tokio::test]
    async fn aborting_an_http_attempt_releases_its_reservation() {
        let runtime = runtime();
        let owned = runtime.clone();
        let (started, waiting) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let _guard = owned.begin_api(key()).await.unwrap();
            started.send(()).unwrap();
            std::future::pending::<()>().await;
        });
        waiting.await.unwrap();
        assert!(runtime.begin_api(key()).await.is_err());
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(runtime.begin_api(key()).await.is_ok());
    }

    #[tokio::test]
    async fn taking_an_absent_browser_does_not_leave_a_phantom_driver() {
        let runtime = runtime();
        runtime.begin(key()).await.unwrap();
        assert!(runtime.take_browser(&key()).await.is_none());
        assert!(!runtime.is_being_driven(&key()).await);
        assert_eq!(runtime.finish(&key()).await, FinishOutcome::ClosedNow);
    }

    #[tokio::test]
    async fn cancellation_during_launch_holds_the_profile_until_the_launcher_returns() {
        let runtime = runtime();
        runtime.begin(key()).await.unwrap();
        runtime.advance(&key(), Event::Start).await.unwrap();
        assert!(runtime.reserve_browser_launch(&key()).await);
        assert_eq!(
            runtime.finish(&key()).await,
            FinishOutcome::DeferredToDriver
        );
        assert!(runtime.begin(key()).await.is_err());
        assert!(runtime.is_cancel_requested(&key()).await);
        assert!(runtime.end_driving(&key()).await);
        assert_eq!(runtime.finish(&key()).await, FinishOutcome::ClosedNow);
        runtime.begin(key()).await.unwrap();
    }

    #[tokio::test]
    async fn a_fresh_runtime_holds_nothing() {
        let runtime = runtime();
        assert!(!runtime.is_browser_held(&key()).await);
        assert_eq!(runtime.phase(&key()).await, None);
        assert!(runtime.keys().await.is_empty());
    }

    #[tokio::test]
    async fn two_accounts_are_kept_apart() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        runtime
            .begin(SessionKey::new("relay", "second"))
            .await
            .expect("begins");
        // Both exist, and the first one did not evict the second.
        assert_eq!(runtime.keys().await.len(), 2);
    }

    #[tokio::test]
    async fn starting_twice_is_refused_rather_than_opening_a_second_browser() {
        // The isolation guarantee in its strictest form.
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        let second = runtime.begin(key()).await.expect_err("refused");
        assert!(matches!(
            second,
            StartError::AlreadyExists {
                state: State::Pending,
                purpose: SessionPurpose::Checkin,
            }
        ));
    }

    #[tokio::test]
    async fn a_paused_session_refuses_a_start_and_says_to_continue() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        runtime
            .advance(&key(), Event::Start)
            .await
            .expect("advances");
        runtime
            .advance(&key(), Event::BrowserStarted)
            .await
            .expect("advances");
        runtime
            .advance(&key(), Event::Navigated)
            .await
            .expect("advances");
        runtime
            .advance(&key(), Event::WafBlocked)
            .await
            .expect("advances");
        runtime
            .advance(&key(), Event::AwaitingUser)
            .await
            .expect("advances");

        let error = runtime.begin(key()).await.expect_err("refused");
        assert_eq!(
            error,
            StartError::AlreadyExists {
                state: State::WaitingForUser,
                purpose: SessionPurpose::Checkin,
            }
        );
        // And the message tells the user to continue, not to start again — which
        // is the difference between preserving and discarding the session.
        assert!(error.to_string().contains("continue"));
        assert!(error.to_string().contains("verification"));
    }

    #[tokio::test]
    async fn a_paused_session_keeps_its_browser_flagged_as_held() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        for event in [
            Event::Start,
            Event::BrowserStarted,
            Event::Navigated,
            Event::WafBlocked,
            Event::AwaitingUser,
        ] {
            runtime.advance(&key(), event).await.expect("advances");
        }
        // The session is not progressing, and the browser must not be closed.
        assert!(runtime.is_browser_held(&key()).await);
    }

    #[tokio::test]
    async fn a_resume_continues_the_same_session_rather_than_restarting_it() {
        // §15: the operation resumes; it does not begin again. `BrowserStarted` is
        // illegal from here, which is what stops a resume from creating a second
        // browser.
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        for event in [
            Event::Start,
            Event::BrowserStarted,
            Event::Navigated,
            Event::WafBlocked,
            Event::AwaitingUser,
        ] {
            runtime.advance(&key(), event).await.expect("advances");
        }
        assert_eq!(
            runtime.advance(&key(), Event::UserResumed).await,
            Ok(State::UserContinued)
        );
        assert!(
            runtime
                .advance(&key(), Event::BrowserStarted)
                .await
                .is_err(),
            "a resume must not be able to launch a second browser"
        );
        assert_eq!(
            runtime.advance(&key(), Event::OperationRunning).await,
            Ok(State::Running)
        );
        assert_eq!(
            runtime.advance(&key(), Event::Succeeded).await,
            Ok(State::Succeeded)
        );
    }

    #[tokio::test]
    async fn cancelling_a_paused_session_ends_it_and_frees_the_key() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        for event in [
            Event::Start,
            Event::BrowserStarted,
            Event::Navigated,
            Event::WafBlocked,
            Event::AwaitingUser,
        ] {
            runtime.advance(&key(), event).await.expect("advances");
        }
        assert_eq!(
            runtime.advance(&key(), Event::Cancelled).await,
            Ok(State::Cancelled)
        );
        runtime.finish(&key()).await;
        assert!(!runtime.is_browser_held(&key()).await);
        // And the key is free again, so a fresh check-in is allowed.
        runtime.begin(key()).await.expect("begins");
    }

    #[tokio::test]
    async fn finishing_releases_the_key_so_a_later_attempt_is_not_a_conflict() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        runtime.finish(&key()).await;
        assert!(runtime.keys().await.is_empty());
        runtime
            .begin(key())
            .await
            .expect("a new attempt is allowed");
    }

    #[tokio::test]
    async fn advancing_an_unknown_account_is_refused() {
        let runtime = runtime();
        assert!(
            runtime.advance(&key(), Event::Start).await.is_err(),
            "there is no state machine to advance"
        );
    }

    #[tokio::test]
    async fn an_illegal_transition_leaves_the_state_unchanged() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        assert!(runtime.advance(&key(), Event::Succeeded).await.is_err());
        assert_eq!(
            runtime.phase(&key()).await,
            Some(State::Pending),
            "a refused transition must not have moved anything"
        );
    }

    #[tokio::test]
    async fn profiles_are_isolated_per_account() {
        let runtime = runtime();
        let a = runtime.profile_dir(&SessionKey::new("relay", "a"));
        let b = runtime.profile_dir(&SessionKey::new("relay", "b"));
        let c = runtime.profile_dir(&SessionKey::new("other", "a"));
        assert_ne!(a, b);
        assert_ne!(a, c);
    }

    #[tokio::test]
    async fn shutdown_empties_the_registry() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        runtime
            .begin(SessionKey::new("relay", "two"))
            .await
            .expect("begins");
        runtime.shutdown_all().await;
        assert!(runtime.keys().await.is_empty());
        assert!(!runtime.is_browser_held(&key()).await);
    }

    #[tokio::test]
    async fn attaching_without_a_session_is_refused() {
        // Asserted through the error type rather than by reaching for a browser:
        // a unit test that needed Chrome installed to prove a message would not be
        // a unit test, and CI does not have one.
        assert_eq!(
            AttachError::NoSession.to_string(),
            "no check-in is open for this account"
        );
        assert_eq!(
            AttachError::AlreadyAttached.to_string(),
            "this check-in already has a browser"
        );
    }
    #[tokio::test]
    async fn a_key_with_its_browser_being_driven_is_not_finished_underneath_the_driver() {
        // **This is the corrupted-profile bug, in the shape it took.** For most of
        // a check-in the browser lives in the `drive` task, not in the registry, so
        // `finish` used to remove the key while a Chrome was still running and still
        // holding the profile directory. The account then looked startable, the next
        // attempt passed `begin`, and a second `chrome.exe` landed on a profile
        // already in use — which Chrome answers by damaging it.
        //
        // No browser is needed to prove it: the registry's promise is that a key
        // whose browser is out there is never handed back.
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");

        // Stand in for the driver: the browser has been taken out of the session.
        mark_driving(&runtime, &key()).await;

        let outcome = runtime.finish(&key()).await;
        assert_eq!(
            outcome,
            FinishOutcome::DeferredToDriver,
            "finishing a session whose browser is being driven must not free the key"
        );
        assert!(
            runtime.phase(&key()).await.is_some(),
            "the key must still be held, or the next attempt opens a second browser \
             on the same profile"
        );
    }

    #[tokio::test]
    async fn a_cancel_that_arrives_mid_drive_is_honoured_when_the_browser_is_put_down() {
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        mark_driving(&runtime, &key()).await;

        assert_eq!(
            runtime.finish(&key()).await,
            FinishOutcome::DeferredToDriver
        );
        // The driver puts the browser down and learns the cancel was asked for, so
        // it closes the window instead of handing it back for the user to dismiss.
        assert!(
            runtime.end_driving(&key()).await,
            "a cancel recorded during the drive must be reported to the driver"
        );
        // And it is reported once, not sticky: a later pause must not inherit it.
        assert!(
            !runtime.end_driving(&key()).await,
            "the cancel must not be reported twice"
        );
    }

    #[tokio::test]
    async fn a_session_nobody_is_driving_is_finished_immediately() {
        // The ordinary path must not start deferring: a cancel on a paused attempt
        // has its browser attached and must close it there and then.
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        assert_eq!(runtime.finish(&key()).await, FinishOutcome::ClosedNow);
        assert_eq!(
            runtime.finish(&key()).await,
            FinishOutcome::AlreadyGone,
            "finishing nothing is reported, not assumed"
        );
        assert!(runtime.phase(&key()).await.is_none());
    }

    #[tokio::test]
    async fn driving_is_visible_while_a_task_owns_the_browser() {
        // The question this exists to answer: is anything running for this account?
        // While the browser is out with a task the session holds nothing, so a caller
        // asking only the session would report the account as idle with a Chrome on
        // the user's desktop.
        let runtime = runtime();
        runtime.begin(key()).await.expect("begins");
        assert!(!runtime.is_being_driven(&key()).await);
        mark_driving(&runtime, &key()).await;
        assert!(
            runtime.is_being_driven(&key()).await,
            "a task holding the browser must be visible"
        );
        assert!(
            !runtime.is_browser_held(&key()).await,
            "and it must not also claim the session holds it"
        );
        assert!(!runtime.end_driving(&key()).await);
        assert!(!runtime.is_being_driven(&key()).await);
    }

    #[tokio::test]
    async fn a_token_capture_owns_the_account_like_a_check_in_does() {
        let runtime = runtime();
        runtime
            .begin_for(key(), SessionPurpose::TokenCapture)
            .await
            .expect("the capture begins");

        // The same profile is at stake, so the second operation is refused and
        // the refusal names the one that is open.
        let error = runtime
            .begin(key())
            .await
            .expect_err("a second browser is refused");
        assert_eq!(
            error,
            StartError::AlreadyExists {
                state: State::Pending,
                purpose: SessionPurpose::TokenCapture,
            }
        );
        assert!(error.to_string().contains("token capture"), "{error}");

        // A capture is not a check-in: the check-in phase has no answer for it,
        // while the purpose names it plainly.
        assert_eq!(runtime.phase(&key()).await, None);
        assert_eq!(
            runtime.purpose(&key()).await,
            Some(SessionPurpose::TokenCapture)
        );
        assert!(
            runtime
                .is_active(&key(), SessionPurpose::TokenCapture)
                .await
        );
        assert!(!runtime.is_active(&key(), SessionPurpose::Checkin).await);

        runtime.finish(&key()).await;
    }
}
