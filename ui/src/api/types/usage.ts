import type { AccountBalance, AccountEvent, AppConfig, Balance, BalanceStatus, BudgetStatus, CheckinView, ConfigIssue, Cost, CostTotals, Election, Pricing, Provider, RateQuote, RequestKind, ServerStatus, UsageDay, WalletHold } from "./index";

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
}

export interface RequestRecord {
  id: string;
  at: string;
  ingress: string;
  /** `main` or `auto_mode`. */
  kind: RequestKind;
  requested_model: string;
  /**
   * Who sent it, attributed at request time. Optional in the type because
   * records written before client attribution existed deserialize without
   * it (the backend defaults to its explicit unknown bucket); the ledger's
   * client dimension and the stream filter match on `client_id`.
   */
  client?: { client_id: string; client_name: string };
  resolved_model: string | null;
  provider_name: string | null;
  stream: boolean;
  status: number;
  ok: boolean;
  error: string | null;
  latency_ms: number;
  ttft_ms: number | null;
  /**
   * Legacy/final-attempt usage. Aggregates use `accounting.observed_usage`
   * instead when accounting is present; the two are alternatives, never added.
   */
  usage: Usage;
  /**
   * Legacy/final-attempt cost. Without accounting, `null` means unpriced, not
   * free. With accounting, aggregates replace this with `known_cost` and use
   * `unknown_cost_attempts` to decide whether the request is partly unpriced.
   */
  cost: Cost | null;
  attempts: number;
  provider_id?: string;
  model_name?: string;
  account_id?: string;
  inference_key_id?: string;
  accounting?: RequestAccounting;
  upstream_declared?: UpstreamModelDeclaration | null;
  /** Source of the read-only usage view; absent on ordinary local snapshots. */
  usage_source?: string;
}

export type DeclaredIdentity =
  | { state: "missing" }
  | { state: "declared"; value: string }
  | { state: "auto_only"; value: string }
  | { state: "conflicting"; value: string[] };

export interface UpstreamModelDeclaration {
  schema_version: number;
  model: DeclaredIdentity;
  model_version: DeclaredIdentity;
}

export type UsageEvidence = "absent" | "partial" | "measured" | "invalid" | "conflicting";

/** Server-side sub-inference metadata; never includes response content or signatures. */
export interface UsageIteration {
  kind: string;
  model: string | null;
  usage: Usage;
  cache_write_5m_tokens: number | null;
  cache_write_1h_tokens: number | null;
  billed: boolean | null;
  cost?: Cost | null;
  cost_complete: boolean;
  rate_quote?: RateQuote | null;
}

/** Immutable per-send facts; provider configuration is never used to rebuild old identities. */
export interface UsageAttempt {
  id: string;
  request_id: string | null;
  /** Generating request linked to this gateway-owned safety review, when present. */
  parent_request_id?: string | null;
  execution: {
    provider_id: string;
    provider_name: string;
    model_id: string;
    model_name: string;
    upstream_model: string;
    dialect: string;
    upstream_protocol?: string | null;
    account_id: string | null;
    inference_key_id: string | null;
    binding_version: string | null;
    pricing: Pricing | null;
    iteration_pricing?: Record<string, Pricing>;
    iteration_quotes?: Record<string, RateQuote>;
  };
  declared?: UpstreamModelDeclaration | null;
  started_at: string;
  finished_at: string | null;
  state: "in_flight" | "served" | "failed" | "cancelled" | "interrupted";
  sent: boolean;
  usage: Usage | null;
  /** The stored wire evidence; missing on legacy attempts. */
  usage_evidence?: UsageEvidence | null;
  usage_iterations?: UsageIteration[] | null;
  unknown_cost_parts?: number;
  cost: Cost | null;
}

export interface UsageSourceView {
  source_name: string;
  revision: number;
  summary: StatsSummary;
  recent: RequestRecord[];
  days: UsageDay[];
}

export interface UsageSourcesView {
  local: UsageSourceView;
  standby: UsageSourceView | null;
}

/**
 * What an import from another tool's history database would store.
 *
 * `requests` counts rows that describe one call, `aggregates` rows that describe
 * a whole day because the source pruned the detail. `suspected` counts rows the
 * source has no proof of being distinct; they are stored and shown but kept out
 * of every total. `covered_totals` counts day totals skipped because that day
 * still has detail, so the same usage is never counted twice.
 */
export interface UsageImportPreview {
  source: string;
  /** The copy being imported: the importer's identity for it. */
  instance: string;
  source_version: number;
  requests: number;
  aggregates: number;
  suspected: number;
  covered_totals: number;
  priced: number;
  unpriced: number;
  failures: number;
  days: string[];
  warnings: string[];
  /** Durable, unpublished snapshot. Confirmation never reopens the source. */
  run_id: string | null;
  fingerprint: string | null;
  range: UsageImportRange;
  cancelled: boolean;
}

/** UTC, half-open bounds; omitted bounds read all available history. */
export interface UsageImportRange {
  from?: string | null;
  until?: string | null;
}

/** What one commit changed. */
export interface UsageImportOutcome {
  inserted: number;
  updated: number;
  unchanged: number;
  revision: number;
  cancelled: boolean;
}

/**
 * A history source the backend can offer without a file dialog.
 *
 * `source` is the adapter family the path belongs to (`ccswitch`,
 * `claudecode`); `recent` marks a path that was read on this machine before.
 * Discovery only checks that the path exists — reading it is still the
 * preview's job.
 */
export interface UsageHistorySourceOffer {
  source: string;
  label: string;
  path: string;
  recent: boolean;
}

/**
 * Imported history, counted apart from this device's own usage.
 *
 * `suspected_requests` are excluded from `requests`; `aggregate_requests` is the
 * part of `requests` that came from a day total; `unpriced_requests` had tokens
 * but no price, and are not free.
 */
export interface ImportedUsageTotals {
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  unpriced_requests: number;
  suspected_requests: number;
  aggregate_requests: number;
  cost: Record<string, number>;
}

export interface ImportedUsageView {
  totals: ImportedUsageTotals;
  days: UsageDay[];
  /**
   * The earliest counted imported day in the whole store, `YYYY-MM-DD`.
   *
   * `days` is windowed; an import older than the window must still name the
   * period the page's figures cover, so the start is reported separately.
   */
  first_day?: string | null;
}

export type ImportedGranularity = "request" | "day";
export type ImportedDuplicate = "none" | "suspected";

export interface ImportedHistoryQuery {
  page?: number;
  page_size?: number;
  expected_revision?: number | null;
  source?: string | null;
  instance?: string | null;
  client?: string | null;
  provider_id?: string | null;
  model?: string | null;
  granularity?: ImportedGranularity | null;
  duplicate?: ImportedDuplicate | null;
  priced?: boolean | null;
  currency?: string | null;
  data_source?: string | null;
  from?: string | null;
  until?: string | null;
}

export interface ImportedHistoryFact {
  source: string;
  instance: string;
  entity_id: string;
  revision: string;
  granularity: ImportedGranularity;
  at: string;
  day: string;
  client: string | null;
  provider_id: string | null;
  model: string | null;
  request_model: string | null;
  pricing_model: string | null;
  tokens: Usage;
  input_semantics: string | null;
  cost: { currency: string; amount: number } | null;
  reported_cost: { currency: string; amount: number } | null;
  priced: boolean;
  latency_ms: number | null;
  ttft_ms: number | null;
  status: number | null;
  ok: boolean | null;
  streaming: boolean;
  requests: number;
  failures: number;
  data_source: string;
  duplicate: ImportedDuplicate;
  duplicate_of: string | null;
  multiplier: number | null;
  error: string | null;
}

export interface ImportedHistoryPage {
  records: ImportedHistoryFact[];
  page: number;
  page_size: number;
  total: number;
  revision: number;
}

export interface ImportClearScope {
  source?: string | null;
  instance?: string | null;
  client?: string | null;
}

export interface ImportedHistoryArchive {
  schema_version: number;
  revision: number;
  records: ImportedHistoryFact[];
}

/**
 * A bounded query over durable usage history.
 *
 * Pages are 1-based and clamp to the last available page; an empty result is
 * page 1. `page_size` defaults to 50 and clamps to 1..=200. Records are newest
 * first, ordered by `at DESC, id DESC`.
 *
 * Time bounds are UTC ISO timestamps: `from` is inclusive, `until` is
 * exclusive, and a query with `from >= until` is rejected. Each identity
 * filter is limited to 512 UTF-8 bytes. `expected_revision` must be
 * non-negative and binds a follow-up page to the same history snapshot.
 */
export interface UsageHistoryQuery {
  page?: number;
  page_size?: number;
  client_id?: string | null;
  provider_id?: string | null;
  model_id?: string | null;
  from?: string | null;
  until?: string | null;
  failures_only?: boolean;
  expected_revision?: number | null;
}

export interface UsageHistoryPage {
  /** Newest first: `at DESC`, with `id DESC` as the stable tie-breaker. */
  records: RequestRecord[];
  page: number;
  page_size: number;
  total: number;
  revision: number;
}

export interface RequestAccounting {
  schema_version: number;
  persistence: "durable" | "pending" | "volatile";
  attempt_ids: string[];
  /** Known spend across all attempts; replaces `RequestRecord.cost` in aggregates. */
  known_cost: CostTotals;
  /** A positive value makes this request unpriced even when some known cost remains. */
  unknown_cost_attempts: number;
  /** Usage observed across all attempts; replaces `RequestRecord.usage` in aggregates. */
  observed_usage: Usage;
  unknown_usage_attempts: number;
}

export interface AccountingStatus {
  required: boolean;
  durable: boolean;
  available: boolean;
  pending_settlements: number;
  pending_attempts: number;
  unreconciled_attempts: number;
  error: string | null;
  observed_at?: string | null;
  aggregate?: {
    participating: number;
    succeeded: number;
    failed: number;
    unverified: number;
    partial: boolean;
    by_currency: Record<string, Balance>;
    failures: string[];
  } | null;
  commits: number;
  last_commit_wait_ms: number | null;
}

export interface ModelHealth {
  model_id: string;
  consecutive_failures: number;
  total_success: number;
  total_failure: number;
  avg_latency_ms: number;
  cooldown_remaining_secs: number;
  rate_limit_remaining_secs?: number;
  /** Seconds left of an operator-requested trip; folded into cooldown_remaining_secs. */
  manual_cooldown_remaining_secs?: number;
  last_error: string | null;
}

export interface ModelTotals {
  model_id: string;
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  cost: CostTotals;
  avg_latency_ms: number;
}

/** Counters for one request kind, so classifier traffic is visible as itself. */
export interface KindTotals {
  kind: string;
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  avg_latency_ms: number;
}

/** Counters for one client, including the durable-history view. */
export interface ClientTotals {
  client_id: string;
  client_name: string;
  family: string;
  source: string;
  confidence: string;
  requests: number;
  failures: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  cost: CostTotals;
  avg_latency_ms: number;
  avg_ttft_ms: number | null;
  streamed: number;
}

/**
 * Aggregates one request window. For a record with accounting, every token
 * column comes from `accounting.observed_usage` and known spend comes from
 * `accounting.known_cost`; the legacy `usage`/`cost` pair is used only when
 * accounting is absent. Replacement rather than addition preserves failed
 * attempts without double-counting the final attempt.
 */
export interface StatsSummary {
  since: string;
  requests: number;
  failures: number;
  /** Cache reads and writes are subsets of `input_tokens`, not additions. */
  cache_read_tokens: number;
  cache_write_tokens: number;
  input_tokens: number;
  output_tokens: number;
  /**
   * Requests with `accounting.unknown_cost_attempts > 0`, or legacy requests
   * with no accounting whose `cost` is null. Known subtotals remain in `cost`.
   */
  unpriced_requests: number;
  /**
   * Known spend per currency. Accounting `known_cost` replaces legacy `cost`
   * for that request; both values are never added together.
   */
  cost: CostTotals;
  per_model: ModelTotals[];
  per_kind: KindTotals[];
  per_client: ClientTotals[];
}

export interface Snapshot {
  plugin_providers?: { provider: Provider; plugin_origin: NonNullable<Provider["plugin_origin"]> }[];
  safe_appearance?: boolean;
  config: AppConfig;
  /**
   * Opaque digest of the current saved configuration. Full saves compare the
   * revision this window most recently observed so an older window cannot
   * overwrite a targeted mutation made by another one.
   */
  config_revision: string;
  /** Exposed id per entry of `config.models`, same order. */
  exposed_ids: string[];
  issues: ConfigIssue[];
  blocking: boolean;
  server: ServerStatus;
  keys: Record<string, boolean>;
  health: ModelHealth[];
  summary: StatsSummary;
  recent: RequestRecord[];
  warning: string | null;
  config_path: string;
  version: string;
  /** provider id -> last balance check. */
  balances: Record<string, BalanceStatus>;
  /** Empty wallets latched by the router; only a manual release clears one. */
  wallet_holds: WalletHold[];
  /** The last election, when one has been held this run. */
  election: Election | null;
  /** Every budget with what has been spent against it. */
  budgets: BudgetStatus[];
  accounting?: AccountingStatus;
  /**
   * Whether this build contains a learning stack.
   *
   * Declared rather than discovered. To the webview a command that was never
   * registered and a command that failed are the same event, so the panel asks
   * first and a failed call stays a failure instead of being read as "this build
   * has no ML".
   */
  ml_available: boolean;
  /**
   * Whether this build contains account maintenance and browser check-in.
   *
   * Asked rather than discovered, for the same reason as `ml_available`: a
   * command that was never registered looks exactly like one that failed, and a
   * panel that probes for it would report "no account maintenance" on a build
   * where the bridge is merely broken.
   */
  account_maintenance_available: boolean;
  /**
   * Whether this build contains the account subsystem at all.
   *
   * Distinct from `account_maintenance_available`, and asked for the same reason:
   * `account-maint` implies `account`, so a build can have one without the other,
   * and the two answer different questions — whether declared accounts can be
   * probed at all, or whether they can be checked in through a browser. Reading
   * one for the other offers a control the build cannot serve.
   */
  account_available: boolean;
  /**
   * Whether this build can check an account in over the panel's own HTTP API.
   *
   * A third flag, not a combination of the two above: it needs the report views
   * of `account-maint` *and* the panel adapter of `newapi`, and a build can hold
   * one without the other. Offering the HTTP check-in from the browser flag
   * alone would call a command that does not exist in an `account-maint`-only
   * build.
   */
  api_checkin_available: boolean;
  /** Whether this build contains the NewAPI panel adapter. */
  newapi_available: boolean;
  /**
   * Whether this build can capture a NewAPI panel token in a browser.
   *
   * Needs `account-maint` (the browser registry) and `account` (the credential
   * path); `account-maint` does not imply the desktop `account` feature, so a
   * build can hold a browser and not the command. The dashboard asks before
   * offering the button.
   */
  token_capture_available: boolean;
  /**
   * Whether this build can actually talk to OpenCode's gateway.
   *
   * The two OpenCode provider kinds and the `opencode_cli` client profile are
   * configuration rather than code, so they survive every build — but the
   * request shaping that makes OpenCode's gateway accept a request does not,
   * and the gateway checks a fixed fingerprint and rejects anything else. A
   * build without the feature can therefore be *told* to use them and will have
   * every request refused, so the kinds and the profile are offered only where
   * they work.
   */
  opencode_available: boolean;
  /** What each declared account's check-in is doing. */
  checkin?: CheckinView[];
  /** Observed resource events, newest first. */
  account_events?: AccountEvent[];
  /**
   * Per-account balances.
   *
   * One entry per declared account of every enabled provider. The backend emits
   * them all rather than only the multi-account ones: with one account the
   * provider-level figure may not even exist (most relays publish no balance
   * endpoint), and hiding the account's own reading on the assumption that a
   * provider total covers it is exactly how a probed account used to be visible
   * nowhere.
   */
  account_balances?: AccountBalance[];
}
