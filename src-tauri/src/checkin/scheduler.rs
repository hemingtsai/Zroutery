//! The scheduler: deciding which accounts are due, unattended.
//!
//! # What this is for
//!
//! [`decide`] in the core says whether one account is due. This module is the
//! thing that walks the declared accounts, asks it about each, and starts the ones
//! that come back [`MaintenanceDecision::Due`]. It runs on a timer, which is the
//! entire reason it needs its own module and its own tests: a check-in opened by
//! hand has a person watching it, and a check-in opened by a timer does not.
//!
//! # The three ways this can go wrong, and the guard for each
//!
//! **Starting a browser for an account that already has one.** A scan overlaps an
//! attempt in flight by construction: the attempt runs for up to a minute and the
//! scan runs every tick. [`CheckinRuntime::begin`] already refuses a second
//! session for a key, so this is refused rather than doubled, and the refusal is
//! counted rather than logged per account — at a one-minute tick a per-account log
//! line is a flood.
//!
//! **Restarting an account that is paused on a challenge.** This is the serious
//! one. A WAF pause holds its session *deliberately*, waiting for a human, and it
//! may wait for hours. A scheduler that treated "not terminal" as "ready to start
//! again" would open a fresh browser every tick for as long as the human took,
//! each one needing the same verification — turning one challenge into an
//! unbounded pile of windows and hammering the very endpoint that is already
//! suspicious of us. So the scan skips any account with a live session, and it
//! does not care whether that session is healthy. This is the same conclusion the
//! state machine reaches from the other direction: see `checkin::state`, which has
//! no transition out of `WaitingForUser` that starts anything.
//!
//! **Reporting success for something it did not do.** A scan that counted a
//! launch as a check-in would inflate every reward figure. It records nothing
//! itself: the settlement timestamp is written by the attempt's own observation
//! step, which is the only place that knows what actually happened.
//!
//! # Why the scan does not decide what a check-in is worth
//!
//! It cannot, and the separation is not incidental. The scan knows a check-in was
//! *due*; only the provider's structured observation establishes that a reward was
//! *granted*, and that is the same execution-versus-observation discipline the
//! check-in itself is built on. A scheduler that inferred an award from the fact
//! that it fired would fabricate money in the direction an operator most wants to
//! believe.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use zroutery_core::account::checkin::{decide_api, MaintenanceDecision};
use zroutery_core::config::MaintenanceConfig;

use crate::checkin::{FinishOutcome, SessionKey};
use crate::state::{CheckinView, Desktop};

/// How often the scheduler looks for accounts that are due.
///
/// A minute, and the number is a floor on how *often we ask* rather than on how
/// often anything runs: [`decide`] is a comparison against a stored timestamp, so
/// the cost of a tick is a walk over the configured accounts and nothing else. The
/// alternative — waking exactly when each account is due — would need a timer per
/// account and would make a configuration edit restart them all.
pub const SCAN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);

/// What one pass decided, before anything was opened.
///
/// **Splitting this from [`ScanOutcome`] is what makes the scheduler testable, and
/// the reason it was split is a defect this module caused.** Deciding and launching
/// were one function, so a test that asserted only on the decision still ran the
/// launch: `find_browser` succeeds on a developer machine, so asserting "this
/// account is due" opened a real Chrome window thirty times across a suite run and
/// left thirty profile directories behind in the temporary directory. A test that
/// cannot be run hermetically is a test whose cost is invisible until it is paid,
/// and this one was paid in disk.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ScanPlan {
    /// Accounts the scan looked at.
    pub considered: usize,
    /// The accounts a decision called due *and* actionable, in configuration
    /// order.
    pub due: Vec<SessionKey>,
    /// Accounts a decision called due but no executor can act on: no stored
    /// credential and no browser configuration. Counted rather than launched,
    /// and reported `not_applicable` by `schedule_view` by the same rule.
    pub unactionable: usize,
}

/// The timing decision adjusted for the executors this build can actually drive.
///
/// `decide_api` answers "is this account due"; whether anyone can act on a due
/// answer depends on what exists — a stored credential for the HTTP path, a
/// configured browser for the held-session path. That adjustment used to be
/// re-derived at each of the three places that render or act on the decision
/// (`scan`, `decisions_by_kind`, `schedule_view`), which is three copies of one
/// rule waiting to drift, so it lives here now, next to its tests.
///
/// The second correction is the one that makes "signed in, so it signs in" true:
/// an account that has **never** checked in reports `NeedsFirstObservation`,
/// which is the right conservatism for the browser executor — the alternative is
/// opening one visible window per account seconds after launch — but wrong for
/// the HTTP executor, which opens no window, costs two or three requests, and
/// settles whatever happens. So a fresh account holding a panel credential runs
/// now, and the schedule takes over from the settlement it records. The first
/// attempt still needs a person only where a person is actually needed.
///
/// Pure, so the same decision a panel renders is provably the one the scan acts
/// on: both call this, and neither keeps a private copy of the rules.
pub(crate) fn executor_decision(
    maintenance: &MaintenanceConfig,
    timing: MaintenanceDecision,
    has_credential: bool,
) -> MaintenanceDecision {
    match timing {
        // Due with no executor at all: "the interval elapsed" is true, but
        // nothing can act, and reporting due would promise a run the scan
        // refuses on every tick.
        MaintenanceDecision::Due { .. }
            if !maintenance.is_browser_checkin_configured() && !has_credential =>
        {
            MaintenanceDecision::NotApplicable
        }
        // Fresh account, HTTP executor available: the first run needs no window
        // and no person, so "nothing has been observed yet" is not a reason to
        // wait — run it and let the interval take over from the settlement.
        MaintenanceDecision::NeedsFirstObservation if has_credential => {
            MaintenanceDecision::Due { since_last_secs: 0 }
        }
        other => other,
    }
}

/// Login-settled panels have no independent check-in selector. Use the same
/// account-aware browser availability in the scan and the status projection.
pub(crate) fn account_executor_decision(
    desktop: &Desktop,
    key: &SessionKey,
    maintenance: &MaintenanceConfig,
    timing: MaintenanceDecision,
    has_credential: bool,
) -> MaintenanceDecision {
    let Ok(root) = crate::checkin_commands::panel_root(desktop, &key.provider_id, &key.account_id)
    else {
        return MaintenanceDecision::NotApplicable;
    };
    if super::agentrouter::is_panel(&root)
        && !crate::checkin_commands::browser_checkin_configured(
            desktop,
            &key.provider_id,
            &key.account_id,
        )
    {
        return if maintenance.checkin_enabled {
            MaintenanceDecision::NotApplicable
        } else {
            MaintenanceDecision::Disabled
        };
    }
    if matches!(timing, MaintenanceDecision::Due { .. })
        && crate::checkin_commands::browser_checkin_configured(
            desktop,
            &key.provider_id,
            &key.account_id,
        )
    {
        timing
    } else {
        executor_decision(maintenance, timing, has_credential)
    }
}

/// Decide which accounts are due, and open nothing.
///
/// Free of side effects beyond reading the configuration and the durable schedule,
/// which is the whole reason it is separate. Every scheduling rule is decided here
/// and can therefore be asserted without a browser on the machine.
pub async fn scan(desktop: &Arc<Desktop>, now: i64) -> ScanPlan {
    let mut plan = ScanPlan::default();

    // Snapshot the declaration first and work from that. Reading the live config
    // per account would mean an account added halfway through the walk is seen and
    // an account removed halfway through it is half-processed.
    let declared: Vec<(String, String)> = {
        let config = desktop.core.config();
        config
            .providers
            .iter()
            .flat_map(|p| {
                p.accounts
                    .iter()
                    .map(move |a| (p.id.clone(), a.account_id.clone()))
            })
            .collect()
    };

    // Pruning here rather than at load: the configuration is only readable now, and
    // pruning against an empty declaration would erase every history in the file.
    let forgotten = desktop.checkin_schedule.prune_to(&declared);
    if forgotten > 0 {
        tracing::debug!(
            forgotten,
            "check-in schedule dropped accounts that are no longer declared"
        );
    }

    for (provider_id, account_id) in declared {
        plan.considered += 1;
        let Some(maintenance) = desktop.maintenance_for(&provider_id, &account_id) else {
            continue;
        };
        // The timing decision is executor-agnostic on purpose: whether an
        // account is due is a scheduling question, and *how* it would run is the
        // next question, not part of this one. The executor adjustment is shared
        // with the panel so what is rendered is what would run.
        if !account_executor_decision(
            desktop,
            &SessionKey::new(&provider_id, &account_id),
            &maintenance,
            decide_api(
                &maintenance,
                desktop
                    .checkin_schedule
                    .last_settled_at(&provider_id, &account_id),
                now,
            ),
            desktop.has_account_credential(&provider_id, &account_id),
        )
        .should_run()
        {
            continue;
        }
        // An account that is due must also be actionable: an executor is either
        // a stored credential (the HTTP path) or a configured browser. Neither
        // means the declaration is a sentence without an ending, and reporting
        // it due would make the scan refuse it on every tick — counted forever,
        // explained nowhere. The panel sees `not_applicable` for exactly these,
        // from the same rule in `schedule_view`.
        if crate::checkin_commands::browser_checkin_configured(desktop, &provider_id, &account_id)
            || desktop.has_account_credential(&provider_id, &account_id)
        {
            plan.due.push(SessionKey::new(&provider_id, &account_id));
        } else {
            plan.unactionable += 1;
        }
    }
    plan
}

/// Decide and then act: open a browser for each account a decision called due.
///
/// The only part of this module that opens anything, and it is the only part that
/// needs a browser to exist on the machine.
pub async fn run(desktop: &Arc<Desktop>, now: i64) -> ScanOutcome {
    // A parked login that nobody came back to must not hold a browser (and its
    // profile) until the application restarts. Reaping is bounded and records
    // the attempt as ended, so it is not retried on the next tick.
    let expired = expire_login_pauses(desktop, now, super::agentrouter::HUMAN_TIMEOUT).await;
    if expired > 0 {
        tracing::info!(expired, "closed login pauses that were left unattended");
    }
    let plan = scan(desktop, now).await;
    let mut outcome = ScanOutcome {
        considered: plan.considered,
        due: plan.due.len(),
        ..ScanOutcome::default()
    };

    for key in plan.due {
        // The guard that keeps a WAF pause from becoming a spawn loop. Asked about
        // the live runtime, never inferred from a stored report: a report written
        // before a pause must not be read as "nothing is running".
        if desktop.checkin.purpose(&key).await.is_some() {
            outcome.skipped_busy += 1;
            continue;
        }
        let browser_configured = crate::checkin_commands::browser_checkin_configured(
            desktop,
            &key.provider_id,
            &key.account_id,
        );
        let login_settled =
            crate::checkin_commands::panel_root(desktop, &key.provider_id, &key.account_id)
                .is_ok_and(|root| super::agentrouter::is_panel(&root));

        // The HTTP path first, wherever a credential makes it possible. It costs
        // no window and no person, and it is the only executor an unattended
        // scan can rely on; the browser is the fallback for the one case the
        // panel itself reserves for a human — a challenge it wants solved in a
        // real page.
        #[cfg(feature = "newapi")]
        if !login_settled && desktop.has_account_credential(&key.provider_id, &key.account_id) {
            let sub2api = desktop.panel_probe_kind(&key.provider_id, &key.account_id)
                == Ok(zroutery_core::config::AccountProbeKind::Sub2Api);
            match crate::checkin_commands::api_checkin_once(
                desktop,
                &key.provider_id,
                &key.account_id,
            )
            .await
            {
                Ok(view) if view.phase == "waiting_for_user" => {
                    // The panel wants a person. Hand the account to the browser
                    // path when one is configured — it opens the page, holds the
                    // session and settles itself when the attempt ends. Without
                    // a browser there is nothing to hand to: the attempt ended
                    // refused-before-executed, and it is settled here so the
                    // scan does not retry it on every tick.
                    if !browser_configured {
                        outcome.refused += 1;
                        crate::checkin_commands::settle_api_handoff(
                            desktop,
                            &key.provider_id,
                            &key.account_id,
                        );
                        continue;
                    }
                }
                Ok(_) => {
                    outcome.api_started += 1;
                    continue;
                }
                Err(_) if browser_configured && !sub2api => {
                    // The HTTP attempt ended in a transport failure. The browser
                    // path may still be able to act, and if it can, it should:
                    // the panel being unreachable over one client is not proof
                    // it is unreachable over all.
                }
                Err(e) => {
                    // Sub2API may have executed before a binding change made
                    // publication stale. Never replay it through the browser.
                    outcome.refused += 1;
                    tracing::debug!(
                        provider = %key.provider_id,
                        account = %key.account_id,
                        error = %e,
                        "scheduler's HTTP check-in did not complete"
                    );
                    continue;
                }
            }
        }
        match crate::checkin_commands::launch_attempt(desktop, &key.provider_id, &key.account_id)
            .await
        {
            Ok(_) => {
                outcome.started += 1;
                tracing::debug!(
                    provider = %key.provider_id,
                    account = %key.account_id,
                    "scheduler started a due check-in"
                );
            }
            Err(e) => {
                if login_settled {
                    record_settlement(desktop, &key.provider_id, &key.account_id, now);
                }
                // Counted, not asserted. A scan that refused to launch because one
                // account is busy must still try the others, so this is recorded and
                // the walk continues.
                outcome.refused += 1;
                tracing::debug!(
                    provider = %key.provider_id,
                    account = %key.account_id,
                    error = %e,
                    "scheduler could not start a due check-in"
                );
            }
        }
    }
    outcome
}

/// What one pass over the accounts did, for logging and for tests.
///
/// A summary rather than a list of launches, because the interesting figure is
/// usually zero and "the scan ran and did nothing" has to be sayable without
/// reading a per-account log.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ScanOutcome {
    /// Accounts the scan looked at.
    pub considered: usize,
    /// Accounts that came back due *and* actionable.
    pub due: usize,
    /// Of those, attempts completed over the panel's own HTTP API.
    pub api_started: usize,
    /// Of those, attempts actually opened in a browser.
    pub started: usize,
    /// Accounts skipped because a session is live or waiting for a human.
    pub skipped_busy: usize,
    /// Attempts the launch refused, most often because a session appeared first.
    pub refused: usize,
}

/// Close login pauses that waited past `limit`, record them as ended, and free
/// their profiles.
///
/// Only an AgentRouter login pause is bounded here: it holds a whole browser
/// window for a human sign-in, and nobody returning to it used to leave that
/// window open indefinitely. A generic WAF challenge is left alone because it
/// may legitimately take a person longer. Recording a failed view *and* a
/// settlement is what stops the scan from reopening the same window every tick.
pub(crate) async fn expire_login_pauses(
    desktop: &Arc<Desktop>,
    now: i64,
    limit: Duration,
) -> usize {
    let mut expired = 0;
    for key in desktop.checkin.keys().await {
        if !desktop.checkin.login_pause_expired(&key, limit).await {
            continue;
        }
        if matches!(
            desktop.checkin.finish(&key).await,
            FinishOutcome::AlreadyGone
        ) {
            continue;
        }
        let mut view = CheckinView::idle(&key.provider_id, &key.account_id);
        view.phase = "failed".into();
        view.failure = Some(
            "the GitHub sign-in window was left open past the check-in's human-time limit, \
             so it was closed; start the check-in again when you can finish the sign-in"
                .into(),
        );
        desktop.record_checkin_view(view);
        record_settlement(desktop, &key.provider_id, &key.account_id, now);
        expired += 1;
    }
    expired
}

/// Record that an account settled, for the scheduler's next decision.
///
/// Called by the observation step rather than by the scan, because that is the
/// only place that knows whether an attempt actually finished. A *failure* counts
/// as a settlement, and deliberately so: an account that cannot check in must not
/// be retried on every tick, which is how one broken account turns a scheduler
/// into a loop. The interval is measured from the attempt, not from a success.
pub(crate) fn record_settlement(desktop: &Desktop, provider_id: &str, account_id: &str, at: i64) {
    if desktop
        .checkin_schedule
        .record_settled(provider_id, account_id, at)
    {
        tracing::debug!(
            provider = %provider_id,
            account = %account_id,
            at,
            "recorded a check-in settlement"
        );
    }
}

/// Group the accounts by why the scheduler did or did not act, for a panel.
///
/// Exists because the six answers are six different messages for the user and a
/// count per kind is what makes them renderable at all. Two reasons sharing a
/// group would send an operator to fix the wrong thing.
pub fn decisions_by_kind(
    desktop: &Desktop,
    now: i64,
) -> BTreeMap<&'static str, Vec<(String, String)>> {
    let mut grouped: BTreeMap<&'static str, Vec<(String, String)>> = BTreeMap::new();
    for provider in &desktop.core.config().providers {
        for account in &provider.accounts {
            let Some(maintenance) = desktop.maintenance_for(&provider.id, &account.account_id)
            else {
                continue;
            };
            let decision = {
                let timing = decide_api(
                    &maintenance,
                    desktop
                        .checkin_schedule
                        .last_settled_at(&provider.id, &account.account_id),
                    now,
                );
                // The same rule `scan` applies before launching and
                // `schedule_view` applies before rendering: due with no executor
                // is a declaration that cannot be acted on, and saying "due"
                // would promise a run the scan will refuse — and a fresh account
                // with a credential is due now, which the panel must say too.
                account_executor_decision(
                    desktop,
                    &SessionKey::new(&provider.id, &account.account_id),
                    &maintenance,
                    timing,
                    desktop.has_account_credential(&provider.id, &account.account_id),
                )
            };
            let kind = match decision {
                MaintenanceDecision::NotApplicable => "not_applicable",
                MaintenanceDecision::Disabled => "disabled",
                MaintenanceDecision::NeedsFirstObservation => "needs_first_observation",
                MaintenanceDecision::NoPolicy => "no_policy",
                MaintenanceDecision::NotDue { .. } => "not_due",
                MaintenanceDecision::Due { .. } => "due",
            };
            grouped
                .entry(kind)
                .or_default()
                .push((provider.id.clone(), account.account_id.clone()));
        }
    }
    grouped
}

#[cfg(test)]
mod tests {
    use super::*;

    use zroutery_core::config::{AppConfig, MaintenanceConfig};

    fn account(id: &str, maintenance: &MaintenanceConfig) -> serde_json::Value {
        serde_json::json!({ "account_id": id, "maintenance": maintenance })
    }

    /// A configuration built through its own deserialiser.
    ///
    /// Not a struct literal, for a reason worth keeping: `ProviderConfig` names a
    /// private type in one of its fields, so it cannot be built that way from out
    /// here at all. Going through the document an operator writes is also a better
    /// fixture — it exercises the real defaults rather than asserting against
    /// whichever fields this test happened to remember.
    fn config_with(accounts: Vec<serde_json::Value>) -> AppConfig {
        let document = serde_json::json!({
            "providers": [{
                "id": "prov",
                "name": "prov",
                "kind": "openai_compatible",
                "base_url": "https://example.invalid",
                // Named explicitly: the document shape defaults `key_ref` to
                // empty, and the credential tests below need the same reference
                // `ProviderConfig::new` would have generated.
                "key_ref": "provider:prov",
                "accounts": accounts,
            }]
        });
        serde_json::from_value(document).expect("the fixture is a valid configuration")
    }

    /// A desktop over a scratch directory that cleans itself up when it is dropped.
    ///
    /// The cleanup is not tidiness. Before it existed, one suite run left a hundred
    /// and seventy megabytes of temporary directories behind, thirty of them
    /// containing a real browser profile, because a test that asserted only on a
    /// decision still executed the launch. A fixture whose leak is invisible is a
    /// fixture that gets paid for in somebody else's disk.
    struct Scratch(std::path::PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn scratch(tag: &str) -> Scratch {
        let dir =
            std::env::temp_dir().join(format!("zroutery-sched-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("scratch dir");
        Scratch(dir)
    }

    fn secrets() -> Arc<crate::secrets::KeychainSecrets> {
        Arc::new(crate::secrets::KeychainSecrets::new(format!(
            "app.zroutery.test.{}",
            uuid::Uuid::new_v4()
        )))
    }

    fn desktop(config: AppConfig) -> (Arc<Desktop>, Scratch) {
        let dir = scratch("run");
        let desktop = Arc::new(Desktop::new(dir.0.clone(), config, secrets()));
        (desktop, dir)
    }

    /// A declaration that can be acted on, so each fixture varies one field.
    fn daily(interval: Option<u64>) -> MaintenanceConfig {
        MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: interval,
            checkin_path: Some("/console/personal".into()),
            checkin_trigger_selector: Some("button.checkin".into()),
            ..Default::default()
        }
    }

    fn one_account(interval: Option<u64>) -> (Arc<Desktop>, Scratch) {
        desktop(config_with(vec![account("a", &daily(interval))]))
    }

    #[tokio::test]
    async fn a_login_settled_panel_is_due_without_a_nonexistent_checkin_button() {
        let mut config = config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(60),
                panel_url: Some("https://agentrouter.org".into()),
                new_api_user: Some("7".into()),
                ..Default::default()
            },
        )]);
        config.providers[0].base_url = "https://ps.air-outer.com/v1".into();
        let (desktop, _dir) = desktop(config);
        record_settlement(&desktop, "prov", "a", 100);
        assert_eq!(
            scan(&desktop, 160).await.due,
            vec![SessionKey::new("prov", "a")]
        );
        assert_eq!(
            decisions_by_kind(&desktop, 160).get("due").map(Vec::len),
            Some(1)
        );
    }

    #[tokio::test]
    async fn a_login_settled_account_without_identity_is_not_retried_on_every_tick() {
        let maintenance = MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: Some(1),
            panel_url: Some("https://agentrouter.org".into()),
            ..Default::default()
        };
        let (desktop, _dir) = desktop(config_with(vec![account("a", &maintenance)]));
        let key = SessionKey::new("prov", "a");
        assert_eq!(
            account_executor_decision(
                &desktop,
                &key,
                &maintenance,
                MaintenanceDecision::Due {
                    since_last_secs: 10
                },
                true
            ),
            MaintenanceDecision::NotApplicable
        );
        record_settlement(&desktop, "prov", "a", 0);
        assert!(scan(&desktop, 10).await.due.is_empty());
    }

    #[tokio::test]
    async fn a_token_capture_blocks_checkin_before_any_executor_runs() {
        let (desktop, _dir) = one_account(Some(1));
        record_settlement(&desktop, "prov", "a", 0);
        let key = SessionKey::new("prov", "a");
        desktop
            .checkin
            .begin_for(key.clone(), crate::checkin::SessionPurpose::TokenCapture)
            .await
            .unwrap();
        let outcome = run(&desktop, 10).await;
        assert_eq!(outcome.skipped_busy, 1);
        assert_eq!(outcome.started + outcome.api_started, 0);
        desktop.checkin.finish(&key).await;
    }

    #[tokio::test]
    async fn a_login_executor_launch_failure_is_settled_once_per_interval() {
        let maintenance = MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: Some(60),
            panel_url: Some("https://agentrouter.org".into()),
            new_api_user: Some("7".into()),
            browser_executable: "/nonexistent/zroutery-test-browser".into(),
            ..Default::default()
        };
        let (desktop, _dir) = desktop(config_with(vec![account("a", &maintenance)]));
        record_settlement(&desktop, "prov", "a", 0);
        let outcome = run(&desktop, 100).await;
        assert_eq!(outcome.refused, 1);
        assert_eq!(outcome.started + outcome.api_started, 0);
        assert_eq!(
            desktop.checkin_schedule.last_settled_at("prov", "a"),
            Some(100)
        );
        assert!(scan(&desktop, 101).await.due.is_empty());
        assert!(desktop
            .checkin
            .purpose(&SessionKey::new("prov", "a"))
            .await
            .is_none());
    }

    #[tokio::test]
    async fn an_account_with_no_history_is_not_due() {
        // The conservative branch, and the one that stops every configured account
        // being opened within seconds of launch.
        let (desktop, _dir) = one_account(Some(60));
        let plan = scan(&desktop, 1_000).await;
        assert_eq!(plan.considered, 1);
        assert_eq!(
            plan.due.len(),
            0,
            "no history means no evidence about when to act"
        );
    }

    #[tokio::test]
    async fn an_account_that_settled_long_enough_ago_is_due() {
        let (desktop, _dir) = one_account(Some(3_600));
        record_settlement(&desktop, "prov", "a", 1_000);
        assert_eq!(
            scan(&desktop, 1_999).await.due.len(),
            0,
            "still inside the interval"
        );
        assert_eq!(
            scan(&desktop, 1_000 + 3_600).await.due.len(),
            1,
            "the interval elapsed"
        );
    }

    #[tokio::test]
    async fn deciding_never_opens_a_browser() {
        // **The regression that keeps this module honest.** Deciding and launching
        // were one function, so asserting "this account is due" ran the launch too:
        // `find_browser` succeeds on a developer machine, and a suite run opened
        // thirty real browsers and left thirty profiles in the temporary directory.
        // This asserts the split rather than the scheduling rules, because the rules
        // are all tested above and this is the property that makes them testable.
        let (desktop, dir) = one_account(Some(1));
        record_settlement(&desktop, "prov", "a", 0);
        assert_eq!(
            scan(&desktop, 1_000_000).await.due.len(),
            1,
            "the account is due"
        );
        assert!(
            !dir.0.join("browser-profiles").exists(),
            "deciding must not create a browser profile, so this suite cannot open \
             windows or leave state behind"
        );
    }

    #[tokio::test]
    async fn a_settlement_is_survived_by_a_new_desktop_over_the_same_file() {
        // What a relaunch looks like. Without the durable schedule every account
        // would come back with no history, and the launch would open a browser for
        // every one of them.
        let dir = scratch("restart");
        let config = config_with(vec![account("a", &daily(Some(3_600)))]);
        let first = Arc::new(Desktop::new(dir.0.clone(), config.clone(), secrets()));
        record_settlement(&first, "prov", "a", 1_000);

        let second = Arc::new(Desktop::new(dir.0.clone(), config, secrets()));
        assert_eq!(
            scan(&second, 1_000 + 3_599).await.due.len(),
            0,
            "a relaunched application must not treat a settled account as untried"
        );
    }

    #[tokio::test]
    async fn a_declaration_that_cannot_be_acted_on_is_never_due() {
        let not_configured = MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: Some(60),
            checkin_path: Some("/console/personal".into()),
            ..Default::default()
        };
        let (desktop, _dir) = desktop(config_with(vec![account("a", &not_configured)]));
        record_settlement(&desktop, "prov", "a", 0);
        assert_eq!(scan(&desktop, 1_000_000).await.due.len(), 0);
    }

    #[tokio::test]
    async fn a_disabled_account_is_never_due() {
        let off = MaintenanceConfig {
            checkin_enabled: false,
            ..daily(Some(60))
        };
        let (desktop, _dir) = desktop(config_with(vec![account("a", &off)]));
        record_settlement(&desktop, "prov", "a", 0);
        assert_eq!(scan(&desktop, 1_000_000).await.due.len(), 0);
    }

    #[tokio::test]
    async fn a_live_session_is_skipped_by_the_launch_not_by_the_decision() {
        // The serious one: a WAF pause holds its session for as long as the human
        // takes, and a launch that restarted it would open a fresh browser every
        // tick for the same unverified endpoint. The decision still says due — that
        // is correct — and the guard is the launch's job.
        let (desktop, _dir) = one_account(Some(1));
        record_settlement(&desktop, "prov", "a", 0);
        let key = SessionKey::new("prov", "a");
        desktop
            .checkin
            .begin(key.clone())
            .await
            .expect("occupy the key");

        assert_eq!(scan(&desktop, 1_000_000).await.due.len(), 1);

        let outcome = run(&desktop, 1_000_000).await;
        assert_eq!(outcome.due, 1);
        assert_eq!(
            outcome.skipped_busy, 1,
            "a live session must be skipped, not restarted"
        );
        assert_eq!(outcome.started, 0);
        desktop.checkin.finish(&key).await;
    }

    #[tokio::test]
    async fn a_failed_attempt_still_counts_as_a_settlement() {
        // Otherwise an account that cannot check in is due on every single tick,
        // and one broken account turns the scheduler into a loop.
        let (desktop, _dir) = one_account(Some(3_600));
        record_settlement(&desktop, "prov", "a", 1_000);
        assert_eq!(scan(&desktop, 1_000 + 10).await.due.len(), 0);
        assert_eq!(scan(&desktop, 1_000 + 3_601).await.due.len(), 1);
    }

    #[tokio::test]
    async fn every_declining_reason_reaches_the_panel_as_its_own_group() {
        // A panel renders these; two reasons sharing a group would send an operator
        // to fix the wrong thing. Each account carries a different declaration so
        // each reason comes from configuration rather than from timing.
        //
        // The "unconfigured" account exercises the executor correction: its timing
        // is due (enabled, interval, settled), but its browser declaration is half
        // a sentence — a page with no control — and no credential backs the HTTP
        // path, so due-with-no-executor is reported as `not_applicable` by the
        // same rule the scan applies before launching.
        let unconfigured = MaintenanceConfig {
            checkin_enabled: true,
            // Short enough that the settlement below puts it due at `now`, which
            // is the precondition the executor correction answers: due, with half
            // a browser declaration and no credential.
            checkin_interval_secs: Some(60),
            checkin_path: Some("/console/personal".into()),
            ..Default::default()
        };
        let (desktop, _dir) = desktop(config_with(vec![
            account(
                "off",
                &MaintenanceConfig {
                    checkin_enabled: false,
                    ..daily(Some(3_600))
                },
            ),
            account("unconfigured", &unconfigured),
            account("nointerval", &daily(None)),
            account("fresh", &daily(Some(3_600))),
            account("settled", &daily(Some(3_600))),
        ]));
        record_settlement(&desktop, "prov", "nointerval", 0);
        record_settlement(&desktop, "prov", "settled", 0);
        record_settlement(&desktop, "prov", "unconfigured", 0);

        let grouped = decisions_by_kind(&desktop, 1_000);
        assert_eq!(grouped.get("disabled").map(Vec::len), Some(1));
        assert_eq!(grouped.get("not_applicable").map(Vec::len), Some(1));
        assert_eq!(
            grouped.get("needs_first_observation").map(Vec::len),
            Some(1),
            "an account that has never run reports its own reason, not 'no policy'"
        );
        assert_eq!(
            grouped.get("no_policy").map(Vec::len),
            Some(1),
            "a settled account with no interval says the interval is missing"
        );
        assert_eq!(
            grouped.get("not_due").map(Vec::len),
            Some(1),
            "the only account with both a policy and a history, not yet due"
        );
        assert!(
            !grouped.contains_key("due"),
            "nothing is due an hour after settling against a one-hour interval"
        );
    }

    #[tokio::test]
    async fn the_scan_considers_every_declared_account_exactly_once() {
        let (desktop, _dir) = desktop(config_with(vec![
            account("a", &daily(Some(3_600))),
            account("b", &daily(Some(3_600))),
            account("c", &daily(Some(3_600))),
        ]));
        let plan = scan(&desktop, 1_000).await;
        assert_eq!(plan.considered, 3);
        assert_eq!(plan.due.len(), 0);
    }

    #[tokio::test]
    async fn a_forgotten_account_leaves_nothing_behind_in_the_schedule() {
        // An account removed from the configuration must stop being scheduled, and
        // its history must not sit in the file forever.
        let mut config = config_with(vec![
            account("kept", &daily(Some(3_600))),
            account("removed", &daily(Some(3_600))),
        ]);
        let dir = scratch("prune");

        let first = Arc::new(Desktop::new(dir.0.clone(), config.clone(), secrets()));
        record_settlement(&first, "prov", "kept", 10);
        record_settlement(&first, "prov", "removed", 20);
        drop(first);

        config.providers[0]
            .accounts
            .retain(|a| a.account_id == "kept");
        let second = Arc::new(Desktop::new(dir.0.clone(), config, secrets()));
        scan(&second, 100).await;
        assert_eq!(
            second.checkin_schedule.last_settled_at("prov", "removed"),
            None,
            "an undeclared account must not keep a history"
        );
        assert_eq!(
            second.checkin_schedule.last_settled_at("prov", "kept"),
            Some(10)
        );
    }

    // ── the executor adjustment ─────────────────────────────────────────

    use crate::secrets::{CredentialBackend, KeychainSecrets, StoreError};
    use std::sync::Mutex;

    /// A credential store that lives in memory, so a test can hold a credential
    /// without writing anything into the machine's real keychain.
    #[derive(Default)]
    struct FakeSecrets(Mutex<std::collections::HashMap<String, String>>);

    impl CredentialBackend for FakeSecrets {
        fn get(&self, key_ref: &str) -> Result<String, StoreError> {
            self.0
                .lock()
                .unwrap()
                .get(key_ref)
                .cloned()
                .ok_or(StoreError::NoEntry)
        }
        fn set(&self, key_ref: &str, secret: &str) -> Result<(), StoreError> {
            self.0
                .lock()
                .unwrap()
                .insert(key_ref.to_string(), secret.to_string());
            Ok(())
        }
        fn delete(&self, key_ref: &str) -> Result<(), StoreError> {
            self.0.lock().unwrap().remove(key_ref);
            Ok(())
        }
    }

    fn desktop_with_secrets(config: AppConfig) -> (Arc<Desktop>, Arc<KeychainSecrets>, Scratch) {
        let dir = scratch("secrets");
        let store = Arc::new(KeychainSecrets::with_backend(Box::new(
            FakeSecrets::default(),
        )));
        (
            Arc::new(Desktop::new(dir.0.clone(), config, store.clone())),
            store,
            dir,
        )
    }

    #[tokio::test]
    async fn sub2api_checkin_uses_its_panel_token_and_settles_the_schedule() {
        use axum::routing::get;
        use axum::{Json, Router};
        use zroutery_core::config::AccountProbeKind;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let app = Router::new()
                .route("/api/v1/redeem/checkin/status", get(|| async {
                    Json(serde_json::json!({"code": 0, "data": {"enabled": true, "checked_in_today": false}}))
                }))
                .route("/api/v1/redeem/checkin", axum::routing::post(|headers: axum::http::HeaderMap| async move {
                    assert_eq!(headers.get("authorization").unwrap(), "Bearer sub2api-fixture-token");
                    assert!(headers.get("new-api-user").is_none());
                    Json(serde_json::json!({"code": 0, "data": {"reward_amount": 1.25}}))
                }));
            axum::serve(listener, app).await.unwrap();
        });
        let mut config = config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(86_400),
                panel_url: Some(root),
                ..Default::default()
            },
        )]);
        config.providers[0].accounts[0].probe_kind = Some(AccountProbeKind::Sub2Api);
        config.providers[0].accounts[0].key_ref = "account:a".into();
        let (desktop, store, _dir) = desktop_with_secrets(config);
        store.set("provider:prov", "sk-inference-key").unwrap();
        store.set("account:a", "sub2api-fixture-token").unwrap();

        let outcome = run(&desktop, chrono::Utc::now().timestamp()).await;
        assert_eq!(outcome.api_started, 1);
        assert_eq!(outcome.started, 0);
        let view = desktop.checkin_view("prov", "a").await.unwrap();
        assert_eq!(view.phase, "succeeded");
        assert_eq!(view.reward_amount, Some(1.25));
        assert_eq!(view.reward_unit.as_deref(), Some("USD"));
        assert_eq!(view.schedule.decision, "not_due");
        assert!(desktop.checkin.keys().await.is_empty());
        let events = desktop.account_events.recent(10);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].provider_id, "prov");
        assert!(!serde_json::to_string(&view)
            .unwrap()
            .contains("fixture-token"));
        assert_eq!(
            run(&desktop, chrono::Utc::now().timestamp())
                .await
                .api_started,
            0
        );
        task.abort();
    }

    async fn sub2api_waiting_fixture() -> (
        Arc<Desktop>,
        Scratch,
        tokio::task::JoinHandle<()>,
        Arc<tokio::sync::Notify>,
        Arc<tokio::sync::Notify>,
        Arc<std::sync::atomic::AtomicUsize>,
    ) {
        use axum::{
            routing::{get, post},
            Json, Router,
        };
        use zroutery_core::config::{AccountBinding, AccountProbeKind};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let posts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let started = entered.clone();
        let resume = release.clone();
        let count = posts.clone();
        let app = Router::new()
            .route("/api/v1/redeem/checkin/status", get(|| async {
                Json(serde_json::json!({"code": 0, "data": {"enabled": true, "checked_in_today": false}}))
            }))
            .route("/api/v1/redeem/checkin", post(move || {
                let entered = started.clone();
                let release = resume.clone();
                let count = count.clone();
                async move {
                    count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    entered.notify_one();
                    release.notified().await;
                    Json(serde_json::json!({"code": 0, "data": {"reward_amount": 1.25}}))
                }
            }));
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let mut config = config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(86_400),
                panel_url: Some(root),
                ..Default::default()
            },
        )]);
        config.providers[0].accounts[0].probe_kind = Some(AccountProbeKind::Sub2Api);
        config.providers[0].accounts[0].binding = Some(AccountBinding::fresh());
        let (desktop, secrets, dir) = desktop_with_secrets(config);
        secrets
            .set("provider:prov", "sub2api-fixture-token")
            .unwrap();
        (desktop, dir, server, entered, release, posts)
    }

    #[tokio::test]
    async fn sub2api_manual_and_scheduled_calls_cannot_overlap() {
        let (desktop, _dir, server, entered, release, posts) = sub2api_waiting_fixture().await;
        let owned = desktop.clone();
        let first = tokio::spawn(async move {
            crate::checkin_commands::api_checkin_once(&owned, "prov", "a").await
        });
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        assert!(
            crate::checkin_commands::api_checkin_once(&desktop, "prov", "a")
                .await
                .is_err()
        );
        let scan = run(&desktop, chrono::Utc::now().timestamp()).await;
        assert_eq!(scan.skipped_busy, 1);
        release.notify_one();
        assert_eq!(first.await.unwrap().unwrap().phase, "succeeded");
        assert_eq!(posts.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(desktop.account_events.recent(10).len(), 1);
        assert!(desktop
            .checkin
            .purpose(&SessionKey::new("prov", "a"))
            .await
            .is_none());
        server.abort();
    }

    #[tokio::test]
    async fn sub2api_result_cannot_publish_after_a_binding_or_panel_change() {
        for change in ["binding", "panel", "credential", "disabled", "removed"] {
            let (desktop, _dir, server, entered, release, _) = sub2api_waiting_fixture().await;
            let owned = desktop.clone();
            let first = tokio::spawn(async move {
                crate::checkin_commands::api_checkin_once(&owned, "prov", "a").await
            });
            tokio::time::timeout(Duration::from_secs(5), entered.notified())
                .await
                .unwrap();
            if change == "credential" {
                desktop
                    .write_provider_key("prov", Some("replacement-fixture-token"))
                    .await
                    .unwrap();
            } else {
                let _publication = desktop.migration.lock().await;
                let mut config = (*desktop.core.config()).clone();
                let account = &mut config.providers[0].accounts[0];
                match change {
                    "binding" => account.binding.as_mut().unwrap().credential_revision += 1,
                    "panel" => {
                        account.maintenance.panel_url = Some("https://another.example".into())
                    }
                    "disabled" => account.maintenance.checkin_enabled = false,
                    "removed" => config.providers[0].accounts.clear(),
                    _ => unreachable!(),
                }
                desktop.core.set_config(config);
            }
            release.notify_one();
            assert!(
                first
                    .await
                    .unwrap()
                    .unwrap_err()
                    .contains("binding changed"),
                "{change}"
            );
            assert!(desktop.account_events.recent(10).is_empty(), "{change}");
            assert_eq!(
                desktop.checkin_schedule.last_settled_at("prov", "a"),
                None,
                "{change}"
            );
            if change != "removed" {
                assert_eq!(
                    desktop.checkin_view("prov", "a").await.unwrap().phase,
                    "idle",
                    "{change}"
                );
            }
            server.abort();
        }
    }

    #[tokio::test]
    async fn sub2api_scheduler_never_falls_back_to_browser_after_a_stale_response() {
        let (desktop, _dir, server, entered, release, posts) = sub2api_waiting_fixture().await;
        let mut config = (*desktop.core.config()).clone();
        let maintenance = &mut config.providers[0].accounts[0].maintenance;
        maintenance.checkin_path = Some("/checkin".into());
        maintenance.checkin_trigger_selector = Some("button.checkin".into());
        // A fallback would fail launch and count a second refusal, so the test
        // observes the erroneous path without opening a real browser.
        maintenance.browser_executable = "Z:/missing/sub2api-browser.exe".into();
        desktop.core.set_config(config);
        let owned = desktop.clone();
        let scan = tokio::spawn(async move { run(&owned, chrono::Utc::now().timestamp()).await });
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        {
            let _publication = desktop.migration.lock().await;
            let mut config = (*desktop.core.config()).clone();
            config.providers[0].accounts[0]
                .binding
                .as_mut()
                .unwrap()
                .credential_revision += 1;
            desktop.core.set_config(config);
        }
        release.notify_one();
        let outcome = scan.await.unwrap();
        assert_eq!(outcome.refused, 1);
        assert_eq!(outcome.started, 0);
        assert_eq!(posts.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(desktop.account_events.recent(10).is_empty());
        assert!(desktop
            .checkin_schedule
            .last_settled_at("prov", "a")
            .is_none());
        // A fallback reaches `cdp::launch`, which creates the profile before it
        // spawns the missing executable. Its absence is independent evidence:
        // a failed fallback also ends with refused=1 and started=0.
        assert!(!desktop
            .checkin
            .profile_dir(&SessionKey::new("prov", "a"))
            .exists());
        server.abort();
    }

    #[tokio::test]
    async fn sub2api_inherited_credential_writes_share_the_publication_lock() {
        use zroutery_core::config::SecretStore;
        for clear in [false, true] {
            let (desktop, _dir, server, _, _, _) = sub2api_waiting_fixture().await;
            let publication = desktop.migration.lock().await;
            let owned = desktop.clone();
            let (started, ready) = tokio::sync::oneshot::channel();
            let writer = tokio::spawn(async move {
                started.send(()).unwrap();
                owned
                    .write_provider_key("prov", (!clear).then_some("replacement-fixture-token"))
                    .await
            });
            ready.await.unwrap();
            assert!(
                tokio::time::timeout(Duration::from_millis(100), desktop.migration.lock())
                    .await
                    .is_err()
            );
            assert_eq!(
                desktop.secrets.get("provider:prov").as_deref(),
                Some("sub2api-fixture-token")
            );
            assert!(!writer.is_finished());
            drop(publication);
            writer.await.unwrap().unwrap();
            assert_eq!(
                desktop.secrets.get("provider:prov").as_deref(),
                (!clear).then_some("replacement-fixture-token")
            );
            server.abort();
        }
    }

    #[test]
    fn a_fresh_account_with_a_credential_is_due_now() {
        // "Signed in, so it signs in": the first HTTP run needs no window and no
        // person, so the browser path's conservatism does not apply when the only
        // executor is the panel API.
        let m = MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: Some(86_400),
            ..Default::default()
        };
        assert_eq!(
            executor_decision(&m, MaintenanceDecision::NeedsFirstObservation, true),
            MaintenanceDecision::Due { since_last_secs: 0 }
        );
        // Without a credential the conservatism stands: a browser-only account
        // still waits for its first, person-started attempt.
        assert_eq!(
            executor_decision(&m, MaintenanceDecision::NeedsFirstObservation, false),
            MaintenanceDecision::NeedsFirstObservation
        );
        // The correction never invents a due answer for a reason that is not
        // about freshness.
        assert_eq!(
            executor_decision(&m, MaintenanceDecision::NoPolicy, true),
            MaintenanceDecision::NoPolicy,
            "no interval still means no automatic run, credential or not"
        );
        assert_eq!(
            executor_decision(&m, MaintenanceDecision::Disabled, true),
            MaintenanceDecision::Disabled
        );
        // The not-applicable correction is unchanged and shares the rule.
        assert_eq!(
            executor_decision(&m, MaintenanceDecision::Due { since_last_secs: 5 }, false),
            MaintenanceDecision::NotApplicable
        );
        let browser_backed = MaintenanceConfig {
            checkin_path: Some("/console/personal".into()),
            checkin_trigger_selector: Some("button".into()),
            ..m
        };
        assert!(executor_decision(
            &browser_backed,
            MaintenanceDecision::Due { since_last_secs: 5 },
            false
        )
        .should_run());
    }

    #[tokio::test]
    async fn a_signed_in_account_with_no_history_reaches_the_scan_as_due() {
        // The end-to-end shape of the correction: declare an HTTP-only account,
        // store a panel credential, and the first scan finds it due — no manual
        // first attempt required.
        let (desktop, store, _dir) = desktop_with_secrets(config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(86_400),
                ..Default::default()
            },
        )]));
        store.set("provider:prov", "panel-access-token").unwrap();

        let plan = scan(&desktop, 1_000).await;
        assert_eq!(plan.due.len(), 1, "fresh but signed in: run it now");
    }

    #[tokio::test]
    async fn a_fresh_account_without_any_executor_is_not_due() {
        let (desktop, _store, _dir) = desktop_with_secrets(config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(86_400),
                ..Default::default()
            },
        )]));

        let plan = scan(&desktop, 1_000).await;
        assert_eq!(plan.due.len(), 0);
        assert_eq!(
            plan.unactionable, 0,
            "a fresh account is not due rather than due-and-refused, so it is not counted \
             as unactionable either"
        );
    }

    #[tokio::test]
    async fn two_login_settled_accounts_are_scheduled_and_settled_independently() {
        // Multi-account check-in is structural: each account owns a distinct
        // profile and a distinct key. This proves the scan carries both, the run
        // attempts both, and one account's outcome does not settle or block the
        // other's.
        let login = |user: &str| MaintenanceConfig {
            checkin_enabled: true,
            checkin_interval_secs: Some(60),
            panel_url: Some("https://agentrouter.org".into()),
            new_api_user: Some(user.into()),
            browser_executable: "/nonexistent/zroutery-test-browser".into(),
            ..Default::default()
        };
        let (desktop, _dir) = desktop(config_with(vec![
            account("first", &login("7")),
            account("second", &login("8")),
        ]));
        record_settlement(&desktop, "prov", "first", 0);
        record_settlement(&desktop, "prov", "second", 0);

        let plan = scan(&desktop, 100).await;
        assert_eq!(
            plan.due,
            vec![
                SessionKey::new("prov", "first"),
                SessionKey::new("prov", "second")
            ],
            "every due account appears once, in declaration order"
        );

        let outcome = run(&desktop, 100).await;
        assert_eq!(outcome.due, 2);
        assert_eq!(outcome.refused, 2, "each launch is attempted, not skipped");
        for id in ["first", "second"] {
            assert_eq!(
                desktop.checkin_schedule.last_settled_at("prov", id),
                Some(100),
                "{id} settles its own attempt"
            );
            assert!(
                desktop
                    .checkin
                    .purpose(&SessionKey::new("prov", id))
                    .await
                    .is_none(),
                "{id} must not stay held after its attempt ended"
            );
        }
    }

    // ── reserved browser observation ────────────────────────────────────

    /// A Sub2API panel whose status read blocks until the test releases it.
    async fn sub2api_observation_fixture() -> (
        Arc<Desktop>,
        Scratch,
        tokio::task::JoinHandle<()>,
        Arc<tokio::sync::Notify>,
        Arc<tokio::sync::Notify>,
    ) {
        use axum::{routing::get, Json, Router};
        use zroutery_core::config::{AccountBinding, AccountProbeKind};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let started = entered.clone();
        let resume = release.clone();
        let app = Router::new().route(
            "/api/v1/redeem/checkin/status",
            get(move || {
                let entered = started.clone();
                let release = resume.clone();
                async move {
                    entered.notify_one();
                    release.notified().await;
                    Json(serde_json::json!({
                        "code": 0,
                        "data": {"enabled": true, "checked_in_today": true}
                    }))
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut config = config_with(vec![account(
            "a",
            &MaintenanceConfig {
                checkin_enabled: true,
                checkin_interval_secs: Some(86_400),
                panel_url: Some(root),
                ..Default::default()
            },
        )]);
        config.providers[0].accounts[0].probe_kind = Some(AccountProbeKind::Sub2Api);
        config.providers[0].accounts[0].binding = Some(AccountBinding::fresh());
        let (desktop, secrets, dir) = desktop_with_secrets(config);
        secrets
            .set("provider:prov", "sub2api-fixture-token")
            .unwrap();
        (desktop, dir, server, entered, release)
    }

    #[tokio::test]
    async fn sub2api_browser_observation_drops_its_result_after_a_rebind() {
        let (desktop, _dir, server, entered, release) = sub2api_observation_fixture().await;
        let owned = desktop.clone();
        let task = tokio::spawn(async move {
            crate::checkin::sub2api::observe_browser(
                &owned,
                "prov",
                "a",
                chrono::Utc::now().timestamp(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        {
            let _publication = desktop.migration.lock().await;
            let mut config = (*desktop.core.config()).clone();
            config.providers[0].accounts[0]
                .binding
                .as_mut()
                .unwrap()
                .credential_revision += 1;
            desktop.core.set_config(config);
        }
        release.notify_one();
        assert!(task.await.unwrap().is_none());
        assert!(desktop.account_events.recent(10).is_empty());
        assert_eq!(
            desktop.checkin_view("prov", "a").await.unwrap().phase,
            "idle"
        );
        server.abort();
    }

    #[tokio::test]
    async fn sub2api_browser_observation_releases_its_reservation_on_cancel() {
        let (desktop, _dir, server, entered, _release) = sub2api_observation_fixture().await;
        let owned = desktop.clone();
        let task = tokio::spawn(async move {
            crate::checkin::sub2api::observe_browser(
                &owned,
                "prov",
                "a",
                chrono::Utc::now().timestamp(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        let key = SessionKey::new("prov", "a");
        assert!(desktop.checkin.begin_api(key.clone()).await.is_err());
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(desktop.checkin.begin_api(key).await.is_ok());
        assert!(desktop.account_events.recent(10).is_empty());
        server.abort();
    }

    #[tokio::test]
    async fn sub2api_browser_observation_refuses_a_second_start() {
        let (desktop, _dir, server, entered, release) = sub2api_observation_fixture().await;
        let owned = desktop.clone();
        let task = tokio::spawn(async move {
            crate::checkin::sub2api::observe_browser(
                &owned,
                "prov",
                "a",
                chrono::Utc::now().timestamp(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        assert!(
            crate::checkin_commands::api_checkin_once(&desktop, "prov", "a")
                .await
                .is_err()
        );
        release.notify_one();
        assert!(task.await.unwrap().is_some());
        assert_eq!(desktop.account_events.recent(10).len(), 1);
        assert!(desktop
            .checkin
            .purpose(&SessionKey::new("prov", "a"))
            .await
            .is_none());
        server.abort();
    }
}
