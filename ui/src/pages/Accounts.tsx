/**
 * The accounts page: the runtime face of every declared account.
 *
 * # Why this is its own page, and not the provider drawer
 *
 * The split is declaration versus observation, and it follows the grain the
 * backend already has. The provider drawer edits what an account *is* — that it
 * exists, where its credential lives, what maintenance was asked for — which is
 * provider-scoped configuration written through a config save. This page shows
 * what an account *is doing* — the probe reading, the check-in phase, why the
 * scheduler acted or did not — which is runtime state that changes while nobody
 * is editing anything. One page per concern: a drawer that mixed both asked the
 * reader to hold a configuration question and an operations question in the same
 * scroll, and neither one benefits from the other's company.
 *
 * # What is deliberately not here
 *
 * No secret crosses this boundary, ever. The key column reads the snapshot's
 * key-presence map — whether a credential exists — and nothing else, the same
 * discipline the provider key field follows. And requests do not route by
 * account: the serving path resolves one credential per provider, which the
 * lede says rather than hides.
 */
import { useEffect, useState } from "react";
import { useI18n, describeBackendError, type TKey } from "../i18n";
import { BrowserTokenButton } from "../BrowserTokenButton";
import { Badge, Button, EmptyState, MenuItem, PageHead, Popover, Section, useToast } from "../components";
import {
  api,
  errorText,
  type AccountBalance,
  type AccountEvent,
  type AccountSyncOutcome,
  type CheckinView,
  type Maintenance,
  type Provider,
  type ReconcileReport,
  type Snapshot,
} from "../api";
import type { TaskKind } from "../saveQueue";
import { browserCheckinMissing, checkinAllTargets, hasLiveCheckin, isLoginSettledCheckin } from "../accountCheckin";

/** A whole number of seconds, as a short relative phrase. */
function ago(unix_secs: number): string {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - unix_secs);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export default function Accounts({
  snapshot,
  run,
  refresh,
  busy,
}: {
  snapshot: Snapshot;
  run: (task: () => Promise<Snapshot>, kind?: TaskKind) => Promise<boolean>;
  refresh: () => Promise<void>;
  busy: boolean;
}) {
  const { t } = useI18n();
  const notify = useToast();

  // What the last account probe established, held as the backend's own report
  // rather than folded into a summary, because the four outcomes are four
  // different statements. See `ReconcileTable` below.
  const [report, setReport] = useState<ReconcileReport | null>(null);
  const [probing, setProbing] = useState(false);
  // The account an HTTP check-in is in flight for, so the one button shows
  // progress without freezing the rest of the page.
  const [checking, setChecking] = useState<string | null>(null);
  // A bulk browser check-in is walking the accounts one by one.
  const [startingAll, setStartingAll] = useState(false);

  const liveCheckin = hasLiveCheckin(snapshot.checkin);
  useEffect(() => {
    if (!liveCheckin) return;
    let disposed = false;
    let pending = false;
    const tick = async () => {
      if (disposed || pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        await refresh();
      } finally {
        pending = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 1500);
    const onVisibility = () => void tick();
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [liveCheckin, refresh]);

  // Offered only when the build actually contains the account subsystem. A
  // command that was never registered looks exactly like one that failed, so the
  // absence is declared in the snapshot rather than discovered by pressing.
  if (!snapshot.account_available) {
    return <EmptyState title={t("accounts.empty_build")} />;
  }

  const withAccounts = (snapshot.config.providers ?? []).filter(
    (p) => (p.accounts ?? []).length > 0,
  );
  // The bulk action is offered against the accounts a press could start now.
  const bulkTargets = checkinAllTargets(withAccounts, snapshot.checkin);

  // With nothing declared there is nothing to probe, so the page is the
  // explanation and where to declare one — not a disabled probe button over an
  // empty list.
  if (withAccounts.length === 0) {
    return (
      <>
        <PageHead lede={t("accounts.lede")} />
        <EmptyState title={t("accounts.none")} />
      </>
    );
  }

  /**
   * Probe every declared, enabled account, in one call.
   *
   * One call covers every provider, which is why this sits at the top of the
   * page and not inside one provider's section. Nothing calls this on a timer or
   * at startup: probing costs a network request per account, so the button is
   * the policy about when.
   */
  const probeAccounts = async () => {
    setProbing(true);
    try {
      setReport(await api.reconcileAccounts());
      // The reconciler published into the account store, which is where the
      // snapshot's balances and per-account figures are read from. Re-read the
      // snapshot rather than patching it here, so the page cannot end up showing
      // a probe result beside balances from before it ran. The re-read is an
      // observation: it claims no save, and nothing here saved anything.
      await run(api.snapshot, "observe");
    } catch (e) {
      notify("error", describeBackendError(t, errorText(e)));
    } finally {
      setProbing(false);
    }
  };

  /**
   * Check one account in over the panel's own HTTP API — the stored credential
   * is the login, no browser.
   *
   * The outcome is surfaced with the backend's own phase wording, and the
   * snapshot is re-read so the row's balance reflects any reward that was
   * observed rather than the balance from before the check-in.
   */
  const checkInHttp = async (providerId: string, accountId: string) => {
    const key = `${providerId}/${accountId}`;
    setChecking(key);
    try {
      const view = await api.apiCheckin(providerId, accountId);
      // The backend's own phase wording, with the reward when one was observed.
      // An unrecognised phase renders as itself rather than as a neighbour.
      const label = PHASE_KEYS.has(view.phase)
        ? t(`account.phase.${view.phase}` as TKey)
        : view.phase;
      const reward =
        view.reward_amount !== null ? ` (+${view.reward_amount} ${view.reward_unit ?? ""})` : "";
      notify("ok", `${label}${reward}`);
      // A check-in is a runtime event, not a configuration write; the re-read
      // that follows is an observation and claims no save.
      await run(api.snapshot, "observe");
    } catch (e) {
      notify("error", `${t("accounts.checkin_api_failed")}: ${describeBackendError(t, errorText(e))}`);
    } finally {
      setChecking(null);
    }
  };

  /**
   * Start every eligible browser check-in, one account at a time.
   *
   * Multi-account is sequential rather than one call because each account owns
   * an isolated profile and its own window, and a login-settled panel needs a
   * human in each. Accounts already running or awaiting a person are excluded
   * by `checkinAllTargets`, so a press cannot replace an existing session.
   */
  const checkInAll = async () => {
    const targets = checkinAllTargets(withAccounts, snapshot.checkin);
    if (targets.length === 0) {
      notify("ok", t("accounts.checkin_all_none"));
      return;
    }
    setStartingAll(true);
    let started = 0;
    let failed = 0;
    for (const target of targets) {
      try {
        await api.startCheckin(target.providerId, target.accountId);
        started += 1;
      } catch {
        failed += 1;
      }
    }
    // Each launch changed runtime state; re-read rather than patch locally.
    await run(api.snapshot, "observe");
    setStartingAll(false);
    if (failed === 0) {
      notify("ok", t("accounts.checkin_all_started", { count: started }));
    } else {
      notify("error", t("accounts.checkin_all_partial", { started, failed }));
    }
  };

  return (
    <>
      <PageHead
        lede={t("accounts.lede")}
        actions={
          <Button
            kind="primary"
            disabled={busy || startingAll || bulkTargets.length === 0}
            title={t("accounts.checkin_all_hint")}
            onClick={() => void checkInAll()}
          >
            {startingAll
              ? t("accounts.checkin_all_running")
              : t("accounts.checkin_all")}
          </Button>
        }
      />

      <Section
        title={t("accounts.probe_section")}
        hint={t("accounts.probe_hint")}
        actions={
          <Button
            kind="primary"
            onClick={() => void probeAccounts()}
            disabled={busy || probing}
          >
            {probing ? t("accounts.probing") : t("accounts.probe_now")}
          </Button>
        }
      >
        {report === null ? (
          <EmptyState title={t("accounts.probe_idle")} />
        ) : (
          <ReconcileTable report={report} />
        )}
      </Section>

      {withAccounts.map((provider) => (
        <Section
          key={provider.id}
          title={
            <>
              {provider.name}{" "}
              {!provider.enabled && (
                <span className="muted">· {t("accounts.provider_disabled")}</span>
              )}
            </>
          }
          hint={provider.base_url}
        >
          <div className="list">
            {(provider.accounts ?? []).map((account) => (
              <AccountRow
                key={account.account_id}
                provider={provider}
                accountId={account.account_id}
                maintenance={account.maintenance}
                snapshot={snapshot}
                checking={checking === `${provider.id}/${account.account_id}`}
                busy={busy}
                onHttpCheckin={() => void checkInHttp(provider.id, account.account_id)}
                run={run}
                onBrowserStart={() =>
                  void startBrowser(
                    provider.id,
                    account.account_id,
                    provider,
                    account.maintenance,
                    notify,
                    t,
                  ).then(refresh)
                }
                onBrowserResume={() =>
                  void resumeBrowser(provider.id, account.account_id, notify, t).then(refresh)
                }
                onBrowserCancel={() =>
                  void cancelBrowser(provider.id, account.account_id, notify, t).then(refresh)
                }
              />
            ))}
          </div>
        </Section>
      ))}

      <EventsSection events={snapshot.account_events ?? []} />
    </>
  );
}

/** One account's whole runtime reading, with the actions that act on it. */
function AccountRow({
  provider,
  accountId,
  maintenance,
  snapshot,
  checking,
  busy,
  run,
  onHttpCheckin,
  onBrowserStart,
  onBrowserResume,
  onBrowserCancel,
}: {
  provider: Provider;
  accountId: string;
  maintenance: Maintenance;
  snapshot: Snapshot;
  checking: boolean;
  busy: boolean;
  /** Reloads the snapshot after an action that changes what the page shows. */
  run: (task: () => Promise<Snapshot>) => Promise<boolean>;
  onHttpCheckin: () => void;
  onBrowserStart: () => void;
  onBrowserResume: () => void;
  onBrowserCancel: () => void;
}) {
  const { t } = useI18n();
  const view = checkinFor(snapshot.checkin, provider.id, accountId);
  const balance = (snapshot.account_balances ?? []).find(
    (b) => b.provider_id === provider.id && b.account_id === accountId,
  );
  const declaration = (provider.accounts ?? []).find((a) => a.account_id === accountId);
  const paused = view.awaiting_user;
  const loginSettled = isLoginSettledCheckin(provider, maintenance);

  // The backend publishes a closed phase vocabulary, and a template key is not a
  // key TypeScript can check. The fallback matters more than the cast: an
  // unrecognised phase must read as "unknown", never as a phase that implies a
  // reward or a success.
  const phaseLabel = PHASE_KEYS.has(view.phase)
    ? t(`account.phase.${view.phase}` as Parameters<typeof t>[0])
    : view.phase;

  // Whether this account's credential is its own. The keys map carries the
  // account's own reference only when it declares one, so "absent" means two
  // different things and the label says which: either the account shares the
  // provider's secret, or it declared its own and none is stored.
  const ownRef =
    accountKeyRef(provider, accountId) !== (provider.key_ref || "");
  const ownStored = ownRef && (snapshot.keys ?? {})[accountKeyRef(provider, accountId)];

  const status = balance?.status ?? "unprobed";
  // Capture is a recovery action: an account whose credential was rejected,
  // or whose remote identity has not been verified, is the one that needs a
  // new panel token. A healthy, verified account keeps its row quiet.
  const showTokenCapture =
    snapshot.token_capture_available &&
    (status === "authentication_expired" ||
      declaration?.binding?.verification !== "verified");
  const statusTone =
    status === "active"
      ? "ok"
      : status === "quota_exhausted" || status === "rate_limited"
        ? "warn"
        : status === "suspended" || status === "authentication_expired"
          ? "danger"
          : "neutral";

  const apiCheckinVisible = snapshot.api_checkin_available && !loginSettled;
  const browserAvailable = snapshot.account_maintenance_available;
  const browserInline = !paused && browserAvailable && !apiCheckinVisible;
  const browserMissing = browserCheckinMissing(provider, maintenance);
  const browserDisabledReason = !maintenance.checkin_enabled
    ? t("account.not_enabled")
    : browserMissing === "path"
      ? t("account.need_path")
      : browserMissing === "selector"
        ? t("account.need_selector")
        : view.phase === "running"
          ? t("account.phase.running")
          : busy
            ? t("common.working")
            : undefined;
  const browserMenu = !paused && browserAvailable && !browserInline;
  const closeBrowserMenu = browserAvailable && view.browser_held;
  const accountMenu = paused || browserMenu || closeBrowserMenu;

  return (
    <div className="account-maint">
      <div className="row-main">
        <span className="row-title mono truncate" title={accountId}>
          {accountId}
        </span>
        <Badge tone={statusTone}>
          {STATUS_KEYS.has(status)
            ? t(`accounts.status.${status}` as Parameters<typeof t>[0])
            : status}
        </Badge>
        {/*
         * The credential note is the identity line's last inline member — the
         * class, not `:first-of-type`, is what marks it: the row title is a
         * span too, and of-type matching would silently pick the title.
         */}
        <span className="row-sub row-sub-note muted">
          {ownRef
            ? ownStored
              ? t("accounts.own_key_stored")
              : t("accounts.own_key_missing")
            : t("accounts.shared_key")}
        </span>
        {balance && (
          <span className="row-sub mono">
            {t("account.balance")} {accountBalanceLabel(balance, t, ago)}
          </span>
        )}
        {/*
          The credential-type hint, shown exactly where it is actionable. The
          panel API authenticates with the site's *access token* — the string on
          the panel's personal-settings page — and an `sk-` relay key fails there
          with an answer that reads as "wrong password". Saying which is which
          here is the difference between a fixable declaration and a stale one.
        */}
        {status === "authentication_expired" && (
          <span className="row-sub warn-text">{t("accounts.auth_hint")}</span>
        )}
        {balance?.last_failure !== null && balance?.last_failure !== undefined && (
          <span className="row-sub warn-text">
            {t("accounts.last_failure")} {ago(balance.last_failure)}
          </span>
        )}
        {/*
         * The phase is the row's answer to "what is this account doing", and
         * it changes on its own: the browser asks a human, the human answers,
         * the check-in settles. A live region announces those changes, because
         * the alternative is a row that silently becomes "checked in" while
         * the operator is looking at something else. The last check-in rides
         * here rather than on a line of its own — "· checked in 6d ago" is a
         * continuation of the phase, not a fact on its own, and a stacked
         * layout would leave its separator hanging at the start of a line.
         */}
        <span className="row-sub" role="status">
          {phaseLabel}
          {view.last_completed_at !== null && (
            <span className="muted">
              {" · "}
              {t("account.last_checkin")} {ago(view.last_completed_at)}
            </span>
          )}
        </span>
        {view.failure && <span className="row-sub warn-text">{view.failure}</span>}
        {/*
          Why the scheduler is or is not acting, in its own words. Without this an
          operator who sets an interval sees a row that never changes and cannot
          tell a policy that is working from a policy that is doing nothing.
        */}
        <span className="row-sub muted">{scheduleLabel(view)}</span>
        {/*
          A reward is shown only when one was observed, and its source travels
          with it. A figure recovered from provider log text is weaker evidence
          than one the provider reported in a structured field, and printing them
          identically would claim more than the backend knows.
        */}
        {view.reward_amount !== null && (
          <span className="row-sub mono">
            {t("account.reward")} {view.reward_amount} {view.reward_unit ?? ""}
            {view.reward_source === "event_content" && (
              <span className="muted"> · {t("account.reward_weak_source")}</span>
            )}
            {view.reward_source === "balance_delta" && (
              <span className="muted"> · {t("account.reward_inferred")}</span>
            )}
          </span>
        )}
        {latestEventFor(snapshot.account_events, provider.id, accountId) && (
          <span className="row-sub mono">
            {eventLabel(latestEventFor(snapshot.account_events, provider.id, accountId)!, t)}
          </span>
        )}
      </div>

      <div className="controls">
        {paused ? (
          <Button kind="primary" disabled={busy} onClick={onBrowserResume}>
            {t("account.resume")}
          </Button>
        ) : (
          <>
            {apiCheckinVisible && (
              <Button
                kind="primary"
                disabled={busy || checking || !maintenance.checkin_enabled}
                title={t("accounts.checkin_api_hint")}
                onClick={onHttpCheckin}
              >
                {checking ? t("accounts.checking") : t("accounts.checkin_api")}
              </Button>
            )}
            {browserInline && (
              <Button
                kind={loginSettled ? "primary" : "ghost"}
                disabled={busy || view.phase === "running" || !maintenance.checkin_enabled}
                onClick={onBrowserStart}
              >
                {t("account.checkin")}
              </Button>
            )}
          </>
        )}
        {accountMenu && (
          <Popover
            trigger={t("common.more")}
            ariaLabel={`${t("common.more")} · ${accountId}`}
            triggerClassName="linky"
          >
            {(close) => (
              <>
                {paused ? (
                  <MenuItem
                    disabledReason={busy ? t("common.working") : undefined}
                    onClick={() => {
                      close();
                      onBrowserCancel();
                    }}
                  >
                    {t("account.cancel")}
                  </MenuItem>
                ) : (
                  <>
                    {browserMenu && (
                      <MenuItem
                        disabledReason={browserDisabledReason}
                        onClick={() => {
                          close();
                          onBrowserStart();
                        }}
                      >
                        {t("account.checkin")}
                      </MenuItem>
                    )}
                    {closeBrowserMenu && (
                      <MenuItem
                        disabledReason={busy ? t("common.working") : undefined}
                        onClick={() => {
                          close();
                          onBrowserCancel();
                        }}
                      >
                        {t("account.close_browser")}
                      </MenuItem>
                    )}
                  </>
                )}
              </>
            )}
          </Popover>
        )}
        {showTokenCapture && (
          <BrowserTokenButton
            providerId={provider.id}
            accountId={accountId}
            run={run}
            busy={busy}
          />
        )}
      </div>

    </div>
  );
}

/** The reference one account's credential lives under, from the keys map's own convention. */
function accountKeyRef(provider: Provider, accountId: string): string {
  const account = (provider.accounts ?? []).find((a) => a.account_id === accountId);
  return account?.key_ref?.trim() ? account.key_ref : (provider.key_ref || "");
}

/** One observed thing that happened to an account's resources. */
function EventsSection({ events }: { events: AccountEvent[] }) {
  const { t } = useI18n();
  if (events.length === 0) {
    return (
      <Section title={t("accounts.events_section")} hint={t("accounts.events_hint")}>
        <EmptyState title={t("accounts.events_none")} />
      </Section>
    );
  }
  return (
    <Section title={t("accounts.events_section")} hint={t("accounts.events_hint")}>
      <table className="table">
        {/*
          * The section has a visible title, but a table read out of context —
          * by a screen reader's table list, where the heading above it is not
          * part of the announcement — needs its own name. The caption is
          * visually hidden because the design already shows the title.
          */}
        <caption className="table-caption">{t("accounts.events_section")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("accounts.events_when")}</th>
            <th scope="col">{t("field.account")}</th>
            <th scope="col">{t("accounts.events_what")}</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event, index) => (
            <tr key={`${event.provider_id}/${event.account_id}/${event.observed_at}/${index}`}>
              <td className="mono">{ago(event.observed_at)}</td>
              <td className="mono">
                {event.provider_id}/{event.account_id}
              </td>
              <td>{eventLabel(event, t)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

// ------------------------------------------------------------- moved helpers
// The probe table and the check-in row vocabulary moved here with the surface:
// the provider drawer keeps the declaration, and these render observations.

/** An empty report is its own sentence rather than an empty table. */
function ReconcileTable({ report }: { report: ReconcileReport }) {
  const { t } = useI18n();
  if (report.outcomes.length === 0) {
    return <EmptyState title={t("accounts.probe_none")} />;
  }
  return (
    /*
     * A live region, because the report arrives on its own: the operator
     * presses "probe every account", the probe runs against a remote panel,
     * and the answer appears here. Without a live region the answer is a
     * silent change in a table, and the difference between "probed" and "not
     * probed" — the distinction the report exists to keep — is only visible.
     */
    <table className="table" role="status">
      <thead>
        <tr>
          <th scope="col">{t("field.provider")}</th>
          <th scope="col">{t("field.account")}</th>
          <th scope="col">{t("accounts.probe_outcome")}</th>
        </tr>
      </thead>
      <tbody>
        {report.outcomes.map(([providerId, accountId, outcome], index) => (
          <tr key={`${providerId}/${accountId}/${index}`}>
            <td className="mono">{providerId}</td>
            <td className="mono">{accountId}</td>
            <td>
              <ReconcileOutcome outcome={outcome} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * One account's outcome, in the backend's own terms.
 *
 * The four are kept apart rather than collapsed into one healthy/unhealthy pair:
 * `refreshed` is a reading, `unsupported` is an account nothing was able to ask,
 * `partially_reported` is a provider that declined to say something, and
 * `failed` is an account that was asked and refused. A failure's reason is
 * passed through the backend-error translator first, so the common refusals —
 * a missing or relay-key credential, a stale classifier candidate — read as
 * instructions rather than as internal vocabulary; whatever it cannot
 * translate prints as the backend said it.
 */
function ReconcileOutcome({ outcome }: { outcome: AccountSyncOutcome }) {
  const { t } = useI18n();
  if (outcome === "refreshed") {
    return <span className="row-sub">{t("account.sync.refreshed")}</span>;
  }
  if (outcome === "unsupported") {
    return <span className="row-sub">{t("account.sync.unsupported")}</span>;
  }
  if ("failed" in outcome) {
    return (
      <span className="row-sub warn-text">
        {t("account.sync.failed")} · {describeBackendError(t, outcome.failed.reason)}
      </span>
    );
  }
  // The missing fields are named rather than counted, because "partially
  // reported" without the list is a claim that something was withheld without
  // saying what.
  return (
    <span className="row-sub">
      {t("account.sync.partially_reported")} · {outcome.partially_reported.missing.join(", ")}
    </span>
  );
}

/** The check-in view for one account, or a neutral one when the snapshot carries none. */
function checkinFor(
  views: CheckinView[] | undefined,
  providerId: string,
  accountId: string,
): CheckinView {
  return (
    views?.find((v) => v.provider_id === providerId && v.account_id === accountId) ?? {
      provider_id: providerId,
      account_id: accountId,
      phase: "idle",
      browser_held: false,
      awaiting_user: false,
      failure: null,
      reward_amount: null,
      reward_unit: null,
      reward_source: null,
      last_completed_at: null,
      // "unknown" rather than a guess: the backend is the only thing that knows
      // this account's declaration and history.
      schedule: { decision: "unknown", next_due_at: null, last_settled_at: null },
    }
  );
}

/** One account's line: who it is, what it has left, and how well that is known. */
function accountBalanceLabel(
  balance: AccountBalance,
  t: (key: TKey, params?: Record<string, string | number>) => string,
  ago: (at: number) => string,
): string {
  if (balance.status === "unprobed") {
    // Not a balance of zero. Nobody has asked this account yet.
    return t("accounts.status.unprobed");
  }
  if (balance.remaining === null) {
    // The probe ended without a figure; the status says what is known, in the
    // panel's words rather than the wire vocabulary's.
    return STATUS_KEYS.has(balance.status)
      ? t(`accounts.status.${balance.status}` as Parameters<typeof t>[0])
      : balance.status;
  }
  const stale =
    balance.last_failure !== null
      ? ` · ${t("accounts.last_failure")} ${ago(balance.last_failure)}`
      : "";
  return `${t("account.balance_amount", {
    remaining: balance.remaining,
    unit: balance.unit ?? "",
    total: balance.total ?? t("common.unknown"),
  })}${stale}`;
}

/** The most recent observed event for one account, if there is one. */
function latestEventFor(
  events: AccountEvent[] | undefined,
  providerId: string,
  accountId: string,
): AccountEvent | undefined {
  let newest: AccountEvent | undefined;
  for (const event of events ?? []) {
    if (event.provider_id !== providerId || event.account_id !== accountId) continue;
    if (!newest || event.observed_at > newest.observed_at) newest = event;
  }
  return newest;
}

/** The effects the backend publishes, so an unknown one can be told apart. */
const EFFECT_KEYS = new Set(["credited", "debited", "no_change", "unobserved"]);
/** Where a figure was read from, strongest evidence first. */
const EVENT_SOURCE_KEYS = new Set([
  "operation_response",
  "provider_response",
  "account_state",
  "account_log",
]);

/**
 * One observed change, in words, with where it came from.
 *
 * The source is named rather than implied because the three are not equally
 * trustworthy: a structured field the provider returned is evidence, text
 * scraped from a localised log is a fallback.
 */
function eventLabel(
  event: AccountEvent,
  t: (key: TKey, params?: Record<string, string | number>) => string,
): string {
  const effect = EFFECT_KEYS.has(event.effect)
    ? t(`account.effect.${event.effect}` as TKey)
    : event.effect;
  if ((event.effect === "credited" || event.effect === "debited") && event.amount !== null) {
    const sign = event.effect === "credited" ? "+" : "-";
    const source = EVENT_SOURCE_KEYS.has(event.source)
      ? t(`account.source.${event.source}` as TKey)
      : event.source;
    return `${sign}${event.amount} ${event.unit ?? ""} · ${source}`;
  }
  return effect;
}

/** The scheduler decisions the backend publishes. */
const SCHEDULE_KEYS = new Set([
  "disabled",
  "not_applicable",
  "needs_first_observation",
  "no_policy",
  "not_due",
  "due",
  "unknown",
]);

/** One sentence saying why the scheduler did or did not act on this account. */
function scheduleLabel(view: CheckinView): string {
  const { t } = useI18n();
  const decision = view.schedule?.decision ?? "unknown";
  const reason = SCHEDULE_KEYS.has(decision)
    ? t(`account.schedule.${decision}` as Parameters<typeof t>[0])
    : decision;
  const next = view.schedule?.next_due_at;
  if (next !== null && next !== undefined) {
    return `${reason} · ${t("account.next_run")} ${ago(next)}`;
  }
  return reason;
}

/** The phases the backend publishes, so an unknown one can be told apart. */
const PHASE_KEYS = new Set([
  "idle",
  "running",
  "waiting_for_user",
  "succeeded",
  "already_completed",
  "not_supported",
  "failed",
  "cancelled",
  "cancelling",
]);

/** The statuses the balance view publishes, so an unknown one can be told apart. */
const STATUS_KEYS = new Set([
  "active",
  "suspended",
  "quota_exhausted",
  "rate_limited",
  "authentication_expired",
  "unknown",
  "unprobed",
]);

// ------------------------------------------------------------ browser actions
// Same pre-flight checks the provider drawer applied, because the browser path
// is the same operation no matter which surface starts it: a declaration that
// cannot be acted on is refused with the name of the missing setting, here and
// not only in the backend, so the reader is told which line to fix.

async function startBrowser(
  providerId: string,
  accountId: string,
  provider: Provider,
  maintenance: Maintenance,
  notify: ReturnType<typeof useToast>,
  t: (key: TKey, params?: Record<string, string | number>) => string,
): Promise<void> {
  if (!maintenance.checkin_enabled) {
    notify("error", t("account.not_enabled"));
    return;
  }
  const requirement = browserCheckinMissing(provider, maintenance);
  const missing = requirement === "path"
    ? t("account.need_path")
    : requirement === "selector"
      ? t("account.need_selector")
      : null;
  if (missing) {
    notify("error", missing);
    return;
  }
  try {
    await api.startCheckin(providerId, accountId);
    // The press is acknowledged. The browser then runs on its own — it may
    // need a human, and it will say so in the row — so what is announced here
    // is that the attempt started, not what it will end as.
    notify("ok", t("account.started"));
  } catch (e) {
    notify("error", `${t("account.start_failed")}: ${errorText(e)}`);
  }
}

async function resumeBrowser(
  providerId: string,
  accountId: string,
  notify: ReturnType<typeof useToast>,
  t: (key: TKey, params?: Record<string, string | number>) => string,
): Promise<void> {
  try {
    await api.resumeCheckin(providerId, accountId);
    notify("ok", t("account.resumed"));
  } catch (e) {
    notify("error", `${t("account.resume_failed")}: ${errorText(e)}`);
  }
}

async function cancelBrowser(
  providerId: string,
  accountId: string,
  notify: ReturnType<typeof useToast>,
  t: (key: TKey, params?: Record<string, string | number>) => string,
): Promise<void> {
  try {
    await api.cancelCheckin(providerId, accountId);
    notify("ok", t("account.cancelled"));
  } catch (e) {
    notify("error", `${t("account.cancel_failed")}: ${errorText(e)}`);
  }
}
