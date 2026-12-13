import type { Pricing } from "./index";

/**
 * One account's check-in, as the dashboard renders it.
 *
 * `phase` is a closed vocabulary rather than a boolean, because "never tried",
 * "waiting for you", "already done today" and "failed" are four different things
 * that a flag collapses into two. `reward_amount` is present only when an
 * observation established one; an absent reward means nothing was observed, which
 * is not the same as a reward of zero.
 */
/**
 * One account hosted by a provider.
 *
 * A declaration, not an observation: it says the account exists and where its
 * credential lives, never what state it is in. Quota, balance and the last
 * check-in are readings that expire, so they live in the snapshot's `checkin`
 * array rather than here — writing them into the configuration would turn a
 * number that was true once into configuration that still reads as authoritative.
 */
export interface Account {
  account_id: string;
  key_ref: string;
  enabled: boolean;
  /** Explicit inference credentials the routing path may send upstream. */
  inference_keys: InferenceKey[];
  maintenance: Maintenance;
  binding?: AccountBinding | null;
  probe_kind?: "none" | "new_api" | "sub2api" | null;
  effective_rates?: EffectiveRate[];
}

export interface EffectiveRate {
  schema_version: number;
  id: string;
  upstream_model: string;
  dialect: string;
  binding_version: string;
  inference_key_id: string | null;
  group: string | null;
  source: "public_catalogue" | "verified_effective" | "manual_override" | "manual_fallback";
  observed_at: number;
  expires_at: number | null;
  evidence: string;
  pricing: Pricing;
}

export interface RateQuote {
  schema_version: number;
  rate_id: string | null;
  source: EffectiveRate["source"];
  estimated: boolean;
  binding_version: string | null;
  group: string | null;
  pricing: Pricing;
  missing: string[];
}

export interface RemoteIdentity {
  panel_root: string;
  user_id: string;
  username: string | null;
  group: string | null;
  verified_at: number;
  source: string;
}

export interface AccountBinding {
  generation: string;
  credential_revision: number;
  identity_revision: number;
  verification: "verified" | "pending" | "rejected";
  identity: RemoteIdentity | null;
  reason: string | null;
}

export interface BindingPreview {
  publication_id: string;
  identity: RemoteIdentity | null;
  verification: "verified" | "pending" | "rejected";
  identity_changed: boolean;
  previous_identity: RemoteIdentity | null;
  reason: string | null;
}

/**
 * One inference credential attached to an account.
 *
 * The reference is a keychain address, never the secret: the dashboard learns
 * whether it exists through `snapshot.keys`, exactly as it does for a provider
 * key. `key_ref` stays separate from the account's panel token on purpose —
 * the panel token probes balances and signs in, and is never sent as a chat
 * credential.
 */
export interface InferenceKey {
  /** Stable name within the account; shown in the list. */
  id: string;
  key_ref: string;
  enabled: boolean;
  /** Lower is tried first. Ties keep declaration order. */
  priority: number;
  /** Free-form operator note; never used for routing. */
  note: string;
}

/**
 * What the user asked to be done about an account's resources.
 *
 * No credential field exists here, by design. Check-in runs in a real browser
 * which holds its own session in its own profile, so there is nothing for a
 * password in a user-editable file to accomplish. `checkin_path` is required for
 * browser check-in and deliberately has no default: relays host their console at
 * different paths, and a wrong default would navigate a real browser somewhere
 * useless while reporting progress.
 */
export interface Maintenance {
  checkin_enabled: boolean;
  checkin_interval_secs: number | null;
  checkin_path: string | null;
  /**
   * CSS selector for the check-in control on that page.
   *
   * Required alongside `checkin_path`. The browser activates the panel's own
   * button rather than posting the request itself, so this is what the operation
   * clicks — and it has no default because the markup of any particular relay's
   * console is not something this file can know.
   */
  checkin_trigger_selector: string | null;
  login_path: string | null;
  /**
   * The panel's own root, when the dashboard lives on a different host than
   * the relay endpoint. Empty means "same host" — the common case, and the
   * one the backend derives by stripping the endpoint's relay suffixes.
   */
  panel_url: string | null;
  /**
   * The panel user id the New-Api-User header must name, when the panel's
   * middleware demands one (AgentRouter does, on /api/user/self itself).
   * Filled automatically by the browser token capture; empty means the panel
   * never wanted the header.
   */
  new_api_user: string | null;
  browser_executable: string;
}

export interface CheckinView {
  provider_id: string;
  account_id: string;
  /**
   * `idle` | `running` | `waiting_for_user` | `succeeded` |
   * `already_completed` | `not_supported` | `failed` | `cancelled`.
   */
  phase: string;
  /** Whether a browser window is open for this account right now. */
  browser_held: boolean;
  /** Whether the user is being asked to finish a challenge in that window. */
  awaiting_user: boolean;
  failure: string | null;
  reward_amount: number | null;
  reward_unit: string | null;
  /**
   * Where the reward figure came from: `provider_response`, `provider_record`,
   * `event_content` or `balance_delta`.
   *
   * Rendered alongside the figure, because a number recovered from provider log
   * text is weaker evidence than one the provider reported in a structured field,
   * and a panel that shows them identically is claiming more than it knows.
   */
  reward_source: string | null;
  last_completed_at: number | null;
  /**
   * Why the scheduler did or did not act, and when it next will.
   *
   * `decision` is one of `disabled`, `not_applicable`, `needs_first_observation`,
   * `no_policy`, `not_due` or `due`. Each is a different sentence for the user, and
   * collapsing them would leave somebody staring at an account that looks broken
   * because they never turned anything on.
   *
   * `next_due_at` is null whenever the decision names no time, which is not the same
   * as zero: an account that has never run has no future due time, and rendering 0
   * as a date would claim 1970.
   */
  schedule: CheckinScheduleView;
}

/** The scheduler's answer for one account. */
export interface CheckinScheduleView {
  decision: string;
  next_due_at: number | null;
  last_settled_at: number | null;
}

/**
 * One browser token capture's state.
 *
 * Never carries the token: the secret goes from the page to the system
 * credential store, and the dashboard only learns whether it exists.
 */
export interface TokenCaptureView {
  provider_id: string;
  account_id: string;
  /**
   * `idle` | `opening` | `waiting` | `needs_verification` | `stored` |
   * `captured` | `failed` | `cancelled` | `unsupported`.
   *
   * `stored` means the secret is in the credential store and the account
   * declaration has not been pointed at it yet; the UI calls
   * `completeTokenCapture` to finish.
   */
  phase: string;
  message: string | null;
  username: string | null;
  /** Whether a browser window is open for this account right now. */
  browser_held: boolean;
  binding_preview?: BindingPreview;
}
/**
 * One observed thing that happened to an account's resources.
 *
 * `effect` is `credited`, `debited`, `no_change` or `unobserved`, and the last two
 * are different facts rather than synonyms: one says the provider established that
 * nothing moved, the other says nothing established either way.
 *
 * `source` is where the figure came from — `operation_response`, `account_state` or
 * `account_log`. The log is the weakest of the three, because its text is localised
 * and forks reword it, so a figure read from it is a fallback rather than a
 * confirmation.
 */
export interface AccountEvent {
  provider_id: string;
  account_id: string;
  observed_at: number;
  kind: string;
  effect: string;
  /** Present only when an amount is established. */
  amount: number | null;
  unit: string | null;
  source: string;
  description: string;
}

/**
 * What a reconcile did with one account, mirroring
 * `zroutery_core::account::AccountSyncOutcome`.
 *
 * Serde's external tagging, so the two carrying variants arrive as objects and
 * the two bare ones as strings. The shape is load-bearing rather than decorative:
 * it is what keeps `failed` from rendering as an account with no reason, which is
 * the mistake a panel is most likely to make with this document.
 */
export type AccountSyncOutcome =
  | "refreshed"
  /** The provider answered, but declines to report usage or quota. */
  | { partially_reported: { missing: string[] } }
  /** No backend in this build speaks to this provider's account API. */
  | "unsupported"
  | { failed: { reason: string } };

/**
 * The result of probing the declared accounts, mirroring
 * `zroutery_core::account::ReconcileReport`.
 *
 * One entry per declared *enabled* account, in probe order, as
 * `(provider_id, account_id, outcome)`. The pair is carried rather than looked up
 * because the account store is keyed on it.
 *
 * Absence is itself a reading and the two halves must not be merged: an account
 * missing from this report is one that is disabled or not declared, while an
 * account present as `unsupported` is one that was probed and established
 * nothing. A panel that collapses the two renders a deliberately disabled
 * account as an unhealthy one.
 */
export interface ReconcileReport {
  outcomes: [string, string, AccountSyncOutcome][];
}


/**
 * One account's probed state.
 *
 * `status` is `active`, `suspended`, `quota_exhausted`, `rate_limited`,
 * `authentication_expired`, `unknown` or `unprobed`. `unprobed` is not a status the
 * provider reported: it means nobody has asked this account yet, which is not the
 * same as an account with nothing left, and a zero balance would claim the second.
 */
export interface AccountBalance {
  provider_id: string;
  account_id: string;
  status: string;
  remaining: number | null;
  total: number | null;
  used: number | null;
  unit: string | null;
  last_sync: number | null;
  last_failure: number | null;
}
