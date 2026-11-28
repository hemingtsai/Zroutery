/**
 * Typed bridge to the Rust side. The shapes mirror the serde output of
 * `zroutery-core` and `src-tauri`, so field names stay snake_case.
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { TKey } from "./i18n";
import type { PluginManifestV1, PermissionRequest, ThemeV1, UiNode } from "../../docs/development/plugin-api-v1";

/** Management is host-only IPC, never a command forwarding surface for ESM. */
export interface PluginInstallation {
  installation_id: string;
  plugin_id: string;
  package_digest: string;
  version: string;
  enabled: boolean;
  grant_epoch: string;
  permissions: PermissionRequest[];
  manifest: PluginManifestV1;
  sandbox_available: boolean;
  previous_digest: string | null;
  diagnostic: string | null;
}
export interface PluginReload {
  /** False means no sandboxed worker executable was found beside the app. */
  worker_found: boolean;
  /** The fresh sandbox attestation: `verified` or `unavailable`. */
  sandbox: "verified" | "unavailable";
  /** AppContainer profiles swept from the ledger during this reload. */
  cleaned_profiles: number;
}
export interface PluginInspection {
  stage_id: string;
  package_digest: string;
  manifest: PluginManifestV1;
  added_permissions: PermissionRequest[];
  removed_permissions: PermissionRequest[];
}
export interface PluginTheme {
  theme_id: string;
  package_digest: string;
  theme: ThemeV1;
}
export interface PluginUiView {
  installation_id: string;
  contribution_id: string;
  revision: string;
  node: UiNode;
  actions: Record<string, string>;
}
export interface PluginCredentialState {
  present: boolean;
  state: "missing" | "ready" | "locked" | "unavailable";
}

export type ModelTier = "fast" | "standard" | "reasoning" | "frontier";
/** @deprecated Use ModelTier. */
export type ModelClass = ModelTier;
/** Mirrors the serde names of `ProviderKind` in `zroutery-core::config`. The
 * two `opencode_*` kinds are gateway targets rather than wire dialects: both
 * speak the OpenAI dialect and both lock their client identity to
 * `opencode_cli`. */
export type ProviderKind =
  | "anthropic"
  | "openai_compatible"
  | "opencode_zen_free"
  | "opencode_console"
  | "decision";
/** Mirrors `ProviderClientProfile` in `zroutery-core::config`: the client
 * identity presented upstream, and which of that client's own headers are
 * forwarded with it. */
export type ProviderClientProfile =
  | "auto"
  | "native"
  | "claude_code"
  | "codex"
  | "opencode_cli";
export type NamingStyle = "internal" | "anthropic" | "openai";
export type RoutingStrategy =
  | "priority"
  | "weighted_random"
  | "round_robin"
  | "lowest_latency"
  | "balanced";

export const TIERS: ModelTier[] = ["fast", "standard", "reasoning", "frontier"];
/** @deprecated Use TIERS. */
export const CLASSES = TIERS;

/** Token rates, or a distinct per-execution tariff when per_request is set. */
export interface Pricing {
  currency: string;
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number | null;
  cache_write_per_mtok: number | null;
  cache_write_5m_per_mtok?: number | null;
  cache_write_1h_per_mtok?: number | null;
  per_request?: number | null;
}

export interface Cost {
  currency: string;
  amount: number;
}

/** Spend per currency; never summed across currencies. */
export type CostTotals = Record<string, number>;

export type BalancePreset =
  | "none"
  | "deep_seek"
  | "moonshot"
  | "silicon_flow"
  | "open_router"
  | "sub2api"
  | "custom";

/**
 * The balance probes a provider can be asked at.
 *
 * The labels are translation *keys*, not words. They used to be English
 * literals, which made the whole "Probe" dropdown English inside a Chinese
 * interface — the one dropdown whose options are all descriptions rather than
 * product names.
 *
 * `hint` says what the probe asks for, and it used to have no rendering path
 * at all: the data was there and nothing showed it. It is a key for the same
 * reason, and the page renders the chosen one.
 */
export const BALANCE_PRESETS: {
  id: BalancePreset;
  labelKey: string;
  hintKey: string;
}[] = [
  {
    id: "none",
    labelKey: "balance_preset.none",
    hintKey: "balance_hint.none",
  },
  { id: "deep_seek", labelKey: "balance_preset.deep_seek", hintKey: "balance_hint.deep_seek" },
  { id: "moonshot", labelKey: "balance_preset.moonshot", hintKey: "balance_hint.moonshot" },
  {
    id: "silicon_flow",
    labelKey: "balance_preset.silicon_flow",
    hintKey: "balance_hint.silicon_flow",
  },
  {
    id: "open_router",
    labelKey: "balance_preset.open_router",
    hintKey: "balance_hint.open_router",
  },
  {
    id: "sub2api",
    labelKey: "balance_preset.sub2api",
    hintKey: "balance_hint.sub2api",
  },
  {
    id: "custom",
    labelKey: "balance_preset.custom",
    hintKey: "balance_hint.custom",
  },
];

export interface BalanceProbe {
  path: string;
  remaining_pointer: string | null;
  total_pointer: string | null;
  used_pointer: string | null;
  currency_pointer: string | null;
  currency: string | null;
}

export interface BalanceConfig {
  preset: BalancePreset;
  custom: BalanceProbe | null;
}

export interface Balance {
  currency: string;
  remaining: number | null;
  total: number | null;
  used: number | null;
}

/** The last answer from a provider's balance endpoint. */
export interface BalanceStatus {
  checked_at: string;
  /** The last figure the provider reported. A failed check keeps it. */
  balance: Balance | null;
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
}

/** A latched empty wallet. Only an operator releases it. */
export interface WalletHold {
  provider_id: string;
  account_id: string | null;
  key_id: string | null;
  held_at: number;
  reason: string;
}

export interface BalanceRefreshConfig {
  enabled: boolean;
  interval_secs: number;
}

/** One announcement from a NewAPI panel's public `/api/status`. */
export interface NewApiAnnouncement {
  id: number | null;
  title: string | null;
  content: string | null;
  publish_date: unknown;
  type: unknown;
}

/** One model price read from a NewAPI panel, already in USD per million. */
export interface NewApiPrice {
  model: string;
  group: string;
  input_per_mtok: number | null;
  output_per_mtok: number | null;
  cache_read_per_mtok: number | null;
  cache_write_per_mtok: number | null;
  per_request: number | null;
}

export interface ProviderQuirks {
  use_max_completion_tokens: boolean;
  drop_temperature: boolean;
  drop_top_p: boolean;
  drop_stop: boolean;
  stream_usage: boolean;
  system_as_developer: boolean;
  send_reasoning_effort: boolean;
  /**
   * Make Responses history portable across upstreams.
   *
   * Off by default: it trades reasoning continuity for portability by dropping
   * reasoning items and history ids an earlier upstream issued. Turn it on for
   * a relay that may serve one conversation through several accounts or
   * resources (AgentRouter, CC Switch, an aggregate endpoint).
   */
  portable_history: boolean;
}

/**
 * Per-provider request-repair overrides. Every field left `undefined` (the
 * default) inherits `routing.rectifier`; a set value wins for the requests
 * this provider serves. The master switch has no override — turning repairs
 * off wholesale is a gateway-wide policy on the Routing page.
 */
export interface ProviderRepairOverrides {
  thinking_signature?: boolean;
  media_fallback?: boolean;
  thinking_budget?: boolean;
  thinking_fallback?: boolean;
  codex_metadata?: boolean;
  codex_auto?: boolean;
}

export interface Provider {
  /** Projection-only provenance. Never saved as a native provider copy. */
  plugin_origin?: { installation_id: string; contribution_id: string; package_digest: string };
  id: string;
  name: string;
  kind: ProviderKind;
  base_url: string;
  key_ref: string;
  extra_headers: Record<string, string>;
  /** The identity presented upstream. `claude_code` and `codex` also forward
   * that client's own headers; `native` forwards none. */
  client_profile: ProviderClientProfile;
  /** Also send the key as `Authorization: Bearer`, for Anthropic relays that
   * read the Bearer header instead of `x-api-key`. */
  bearer_auth: boolean;
  enabled: boolean;
  timeout_secs: number;
  connect_timeout_secs: number;
  /** Missing/null inherits the gateway; false follows the system proxy only
   * for this upstream, true is direct. ZROUTERY_NO_PROXY remains authoritative. */
  bypass_proxy?: boolean | null;
  anthropic_version: string | null;
  /**
   * Which OpenAI surface this provider answers, when it speaks the OpenAI
   * protocol. `chat` is the default; `responses` points the same base url at
   * `/v1/responses` and switches every encoder and stream parser with it.
   * Anthropic and decision providers ignore it.
   */
  api_surface: "chat" | "responses";
  quirks: ProviderQuirks;
  /** Absent fields inherit `routing.rectifier` — the tri-state grammar of
   * `bypass_proxy`: undefined is "follow the global default". */
  repair?: ProviderRepairOverrides;
  balance: BalanceConfig;
  /** How to ask this provider for a decision, when it answers decisions.
   *
   * Only meaningful for a provider of kind `decision`; every other kind
   * ignores it. */
  decision: DecisionConfig;
  /** Accounts this provider hosts, when it hosts any. */
  accounts?: Account[];
}

/** How to ask a decision endpoint for an answer. */
export interface DecisionConfig {
  /** The path on the provider's base url that answers decisions. */
  path: string;
  /** The confidence the answer must carry, in either direction, before it is
   * acted on. Below it the Auto Mode blocks, because the gate is closed
   * unless the evidence is strong. */
  threshold: number;
}

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  structured_output: boolean;
  audio: boolean;
  video: boolean;
  files: boolean;
}

/**
 * A model is identified by its provider plus the upstream name. The id clients
 * use is derived from that pair by the backend and arrives in
 * `Snapshot.exposed_ids`, so this side never re-implements the rule.
 */
export interface ModelEntry {
  provider_id: string;
  upstream_model: string;
  tier: ModelTier | null;
  priority: number;
  weight: number;
  enabled: boolean;
  capabilities: ModelCapabilities;
  display_name: string | null;
  aliases: string[];
  max_output_tokens: number | null;
  /** The model's context window in tokens, when known. */
  context_window: number | null;
  /**
   * Per-model circuit-breaker overrides. `null` follows the global
   * `routing.break_after_failures` / `routing.cooldown_secs`; a number tunes
   * only this model's breaker.
   */
  breaker_failure_threshold?: number | null;
  breaker_cooldown_secs?: number | null;
  /**
   * Reasoning-effort levels the takeover publishes as client variants, in
   * picker order. Filled from models.dev on import and correctable by hand.
   */
  effort_levels: string[];
  reasoning_capability?: {
    schema_version: number;
    source: string;
    observed_at: number;
    provider_id: string;
    upstream_model: string;
    dialect: string;
    effort_levels: string[];
    token_budget: boolean;
    effort_budgets?: Record<string, number>;
    manual?: boolean;
  } | null;
  /** Entered by hand, like the tier. Without it a request is logged unpriced. */
  pricing: Pricing | null;
}

/** How `balanced` weighs the two axes, and the request it prices them against. */
export interface ScoringConfig {
  price_weight: number;
  latency_weight: number;
  reference_input_tokens: number;
  reference_output_tokens: number;
}

/** A structural fingerprint of one classifier stage. All present fields must match. */
export interface ClassifierSignature {
  name: string;
  max_tokens: number | null;
  temperature: number | null;
  stop_sequence: string | null;
  system_contains: string[];
}

export interface BuiltinDetectors {
  anthropic_beta: boolean;
  xml_classifier_signature: boolean;
  model_1m_signature: boolean;
  /** Codex Guardian's synchronous/asynchronous review prompts. */
  codex_guardian_signature: boolean;
}

export interface DetectionConfig {
  enabled: boolean;
  minimum_confidence: number;
  builtins: BuiltinDetectors;
  /** Extra fingerprints on top of the built-ins. */
  signatures: ClassifierSignature[];
}

/** One member of the classifier pool: an existing model id, plus its place. */
export interface ClassifierCandidate {
  /** Exposed id (or alias) of an existing model entry. */
  model: string;
  priority: number;
  enabled: boolean;
}

/** Spacing between two generated candidate priorities. */
export const CANDIDATE_PRIORITY_STEP = 10;

export function nextCandidatePriority(candidates: ClassifierCandidate[]): number {
  return (
    candidates.reduce((max, c) => Math.max(max, c.priority), 0) + CANDIDATE_PRIORITY_STEP
  );
}

/**
 * The pool order a priority strategy would try.
 *
 * Rust sorts the pool by `priority`, ascending, not by the order the entries
 * happen to sit in the array, so anything that displays or renumbers the pool
 * has to use the same rule.
 */
export function orderCandidatesByPriority<T extends { priority: number; model: string }>(
  candidates: T[],
): T[] {
  return [...candidates].sort(
    (a, b) => a.priority - b.priority || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
  );
}

/**
 * Move one candidate `delta` places and renumber the whole pool.
 *
 * Swapping two array elements only changes what the page draws: the router
 * still sorts by `priority`, so a move that is not written into the numbers is
 * a move the gateway never makes. The pool is renumbered from the array order
 * the user is looking at, which is what "up" means; renumbering whatever order
 * the priorities already implied would leave them exactly as they were.
 */
export function moveCandidatePriority(
  candidates: ClassifierCandidate[],
  model: string,
  delta: number,
): ClassifierCandidate[] | null {
  const index = candidates.findIndex((c) => c.model === model);
  const swap = index + delta;
  if (index < 0 || swap < 0 || swap >= candidates.length) return null;
  const next = candidates.map((c) => ({ ...c }));
  const moved = next[index];
  next[index] = next[swap];
  next[swap] = moved;
  return next.map((candidate, place) => ({
    ...candidate,
    priority: CANDIDATE_PRIORITY_STEP * (place + 1),
  }));
}

/** Routing policy for Auto Mode classifier side queries. */
export interface ClassifierConfig {
  enabled: boolean;
  /** Uses this pool for embedded Claude Code checks; default true under enabled. */
  server_review?: boolean;
  /** Total review deadline, not a per-attempt retry window; defaults to 30. */
  server_review_timeout_secs?: number;
  strategy: RoutingStrategy;
  failover: boolean;
  max_attempts: number;
  candidates: ClassifierCandidate[];
  detection: DetectionConfig;
}

/** How the desktop app behaves as a resident process. */
export interface WindowBehavior {
  /** Launch Zroutery at OS login. */
  launch_on_login: boolean;
  /** Start without showing the main window; the tray is the only presence. */
  silent_start: boolean;
  /** Closing the window keeps the process and the gateway alive in the tray. */
  keep_in_tray: boolean;
}

/** Vision fallback: describing images for models that cannot see them. */
export interface VisionConfig {
  enabled: boolean;
  /** Exposed id of an existing model that can describe images. */
  model: string | null;
  /** What replaces an image when no description is possible. */
  placeholder: string;
}

/** What a request was for: the main conversation or a side query. */
export type RequestKind = "main" | "auto_mode" | "codex_guardian" | "codex_guardian_risk";

/**
 * Whether a request is a side query rather than the conversation itself.
 *
 * Every side kind is served from the Auto review pool and reported as review
 * traffic, whatever protocol the client asked in (`<block>` for Claude Code,
 * JSON `outcome` or high/low for Codex's Guardian). Testing a record against one kind by
 * name would show the other as ordinary traffic.
 */
export function isSideKind(kind: RequestKind): boolean {
  return kind !== "main";
}

export interface RoutingConfig {
  strategy: RoutingStrategy;
  failover: boolean;
  max_attempts: number;
  break_after_failures: number;
  cooldown_secs: number;
  unknown_model_fallback: ModelTier | null;
  client_aliases: Record<string, ModelTier>;
  match_claude_names: boolean;
  scoring: ScoringConfig;
  elect_on_start: boolean;
  naming_style: NamingStyle;
  rectifier: RectifierConfig;
}

/**
 * Repairs tried against the same upstream after it rejected a request.
 *
 * A repair retry is not a failover: the same provider and model are asked again
 * with a shape the provider is known to accept, and the retry does not count
 * against the circuit breaker. `thinking_fallback` is the exception — it is not
 * a retry at all, but the decision that a reasoning request may go to a model
 * declaring no thinking support, with the reasoning controls removed and the
 * attempt marked degraded.
 */
export interface RectifierConfig {
  enabled: boolean;
  thinking_signature: boolean;
  media_fallback: boolean;
  thinking_budget: boolean;
  thinking_fallback: boolean;
  codex_metadata: boolean;
  codex_auto: boolean;
}

/** One model's place in its tier, with the numbers that put it there. */
export interface Ranked {
  model_id: string;
  /** Lower is better. `null` when the model did not answer its probe. */
  score: number | null;
  latency_ms: number | null;
  price: Cost | null;
  note: string | null;
}

export interface TierElection {
  tier: ModelTier;
  /** Best first. */
  ranked: Ranked[];
  /** Whether price took part in the scoring. */
  priced: boolean;
  /** Why price was left out, when it was. */
  note: string | null;
}
/** @deprecated Use TierElection. */
export type ClassElection = TierElection;

export interface Election {
  decided_at: string;
  scoring: ScoringConfig;
  tiers: Partial<Record<ModelTier, TierElection>>;
}

export interface ServerConfig {
  host: string;
  port: number;
  require_auth: boolean;
  /** Always empty in snapshots; sending it back empty keeps the stored token. */
  auth_token: string;
  autostart: boolean;
  allow_cors: boolean;
  cors_origins: string[];
  max_body_mib: number;
  log_limit: number;
  /** Bypass the system proxy for upstream requests. */
  bypass_proxy: boolean;
}

export type BudgetPeriod = "day" | "month";

/** What a budget covers. Serialised with a `kind` tag by the backend. */
export type BudgetScope =
  | { kind: "global" }
  | { kind: "provider"; id: string }
  | { kind: "tier"; tier: ModelTier };

export type OnExceeded = { action: "reject" } | { action: "degrade"; to: ModelTier };

export interface Budget {
  id: string;
  scope: BudgetScope;
  period: BudgetPeriod;
  limit: Cost;
  on_exceeded: OnExceeded;
  enabled: boolean;
}

/** A budget with the spend counted against it. */
export interface BudgetStatus {
  budget: Budget;
  spent: Cost;
  /** Over 1.0 means the limit has been passed. */
  used: number;
}

export interface ShadowConfig {
  enabled: boolean;
  max_decisions: number;
  max_age_secs: number;
}

export interface MlRoutingConfig {
  enabled: boolean;
  state_dir: string;
  exploration_probability: number;
  exploration_seed: number;
}

export interface AppConfig {
  schema_version?: number;
  plugin_instances?: readonly {
    id: string; name: string; installation_id: string; contribution_id: string; package_digest: string; enabled: boolean;
    credentials: readonly unknown[]; accounts: readonly Account[];
  }[];
  /**
   * Bridge-only revision bound to this exact configuration document.
   *
   * The invoke wrapper adds it to snapshot configs as an enumerable property so
   * `structuredClone` and object spread preserve the guard. `saveConfig` strips
   * it before IPC: it is never a Rust config field and is never persisted.
   */
  __config_revision?: string;
  server: ServerConfig;
  routing: RoutingConfig;
  /** Auto Mode classifier routing; orthogonal to `routing`. */
  classifier: ClassifierConfig;
  /** Desktop application lifecycle. */
  window: WindowBehavior;
  /** Vision fallback for models that cannot see. */
  vision: VisionConfig;
  /** Automatic wallet checks for providers that publish a balance. */
  balances: BalanceRefreshConfig;
  /** Shadow evaluation — the hard prerequisite for any sample. Absent in builds without `ml`. */
  shadow?: ShadowConfig;
  /** Learned routing — re-orders plan when enabled and durable state is configured. */
  ml_routing?: MlRoutingConfig;
  providers: Provider[];
  models: ModelEntry[];
  budgets: Budget[];
}

export interface ConfigIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  subject: string | null;
}

export interface ServerStatus {
  running: boolean;
  address: string | null;
  base_url: string | null;
  host: string;
  port: number;
  require_auth: boolean;
  /** `zr-…abcd`. The real token only arrives through `revealToken`. */
  token_hint: string;
  exposed: boolean;
}

/**
 * Native operating-system accent colours for the desktop theme.
 *
 * `accent` and `accent_fg` are CSS `#rrggbb` colours; `accent_soft` is either
 * `#rrggbb` or `rgba(...)`. The command returns `null` when the OS cannot
 * provide an accent, in which case pages retain their CSS fallback colours.
 */
export interface SystemAccent {
  accent: string;
  accent_soft: string;
  accent_fg: string;
}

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
  probe_kind?: "none" | "new_api" | null;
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

// ------------------------------------------------------------------ takeover

/** The external clients Zroutery can hold config fields for. */
export type TakeoverAgent = "claude" | "codex" | "gemini" | "opencode";

/** One field an adoption would rewrite: where it is, what it holds, what lands. */
export interface ProposedChange {
  field_path: string;
  current: unknown;
  managed: unknown;
}

/**
 * A preview of an adoption, bound to the config it was computed against.
 *
 * `fingerprint` must travel back with the confirm call: the backend refuses an
 * adopt whose config has moved since this digest was taken, so the thing the
 * user approved is provably the thing that gets written.
 */
export interface TakeoverProposal {
  managed_fields: string[];
  changes: ProposedChange[];
  fingerprint: string;
}

/** One field someone changed behind a held takeover. */
export interface FieldConflict {
  field_path: string;
  original_value: unknown;
  last_applied: unknown;
  current_external: unknown;
}

/**
 * Where one client's takeover stands, mirroring
 * `zroutery_core::agent_takeover::TakeoverStatus` (tagged, snake_case).
 *
 * The nine states are kept apart rather than collapsed into held/not-held:
 * `degraded` is a written config nobody has proven in effect, and `conflict`
 * is a field someone changed behind Zroutery's back — merging either into
 * `active` would hide the exact moment a user must decide something.
 */
export type TakeoverStatus =
  | { state: "unsupported"; reason: string }
  | { state: "not_detected"; searched: string[]; reason: string }
  | { state: "available"; config_path: string; blocker: string }
  | { state: "ready"; config_path: string; proposal: TakeoverProposal }
  | { state: "active"; config_path: string; generation: number }
  | { state: "conflict"; config_path: string; conflicts: FieldConflict[] }
  | { state: "degraded"; config_path: string; generation: number; reasons: string[] }
  | { state: "released"; config_path: string; generation: number }
  | { state: "error"; reason: string };

export interface TakeoverView {
  agent: TakeoverAgent;
  status: TakeoverStatus;
}

/** What a release did, per field. Mirrors `ResolutionReport`. */
export interface ResolutionReport {
  strategy: "keep_external" | "overwrite_with_managed" | "skip";
  kept_external: string[];
  overwritten: string[];
  skipped: string[];
}

export interface TakeoverReleaseView {
  agent: TakeoverAgent;
  report: ResolutionReport;
  conflicts: FieldConflict[];
  status: TakeoverStatus;
}

// ------------------------------------------------------------------ cutover

/**
 * Where the cutover record stands, mirroring
 * `zroutery_core::migration::MigrationState`.
 *
 * `prepared`, `verified` and `switched` are kept apart from `detected` even
 * though the panel mostly treats them alike, because they are not alike: they
 * are the three states that mean work started and did not finish, and the
 * distinction is what tells a fresh install from one that was interrupted
 * mid-cutover.
 */
export type MigrationStateName =
  | "detected"
  | "prepared"
  | "verified"
  | "switched"
  | "completed"
  | "rolled_back"
  | "failed";

/**
 * One step of the cutover, as a reviewable sentence.
 *
 * The typed action itself is deliberately not on the wire. A panel that
 * received it would be asking a user to confirm a Rust enum rather than a
 * change to their system.
 */
export interface MigrationStepView {
  kind: string;
  description: string;
  /** Whether a rollback puts back what this step changed. */
  reversible: boolean;
  /**
   * The values this step's sentence is built from.
   *
   * The window words the step in the reader's language, and a sentence that
   * names a client, a port, a file or an endpoint cannot be translated without
   * them. `description` is the backend's own English sentence and the fallback
   * for a kind this build has no translation for.
   */
  params: {
    /** The client or process the step is about. */
    subject: string | null;
    /** The port, when the step is about one. */
    port: number | null;
    /** The file the step installs over, when it installs one. */
    path: string | null;
    /** The endpoint the step asks, when it asks one. */
    url: string | null;
  };
}

/**
 * What a cutover would do, bound to the config it was built against.
 *
 * `fingerprint` travels back with the apply call for the same reason the
 * takeover proposal's does: the backend refuses a plan whose digest has moved,
 * so the plan the user read is provably the plan that runs.
 */
export interface MigrationPreview {
  agent: TakeoverAgent;
  config_path: string | null;
  steps: MigrationStepView[];
  fingerprint: string;
  /** Why this client cannot be cut over, when it cannot. */
  blocked_reason: string | null;
}

/**
 * Where the migration record stands and whether the way back is open.
 *
 * `interrupted` and `has_snapshot` answer different questions and the page
 * renders them apart: an interrupted migration with no snapshot is a cutover
 * that cannot be undone, which is the one case where offering rollback would
 * be offering a button that cannot help.
 */
export interface MigrationStatus {
  state: MigrationStateName;
  interrupted: boolean;
  has_snapshot: boolean;
  snapshot_files: string[];
  durable: boolean;
  persist_error: string | null;
  owned_processes: string[];
}

/**
 * What a run produced. Mirrors `zroutery_core::migration::MigrationResult`.
 *
 * `rolled_back` is *not* the same question as `state`, and the page keeps them
 * apart: the state machine records that a rollback transition happened, while
 * this records whether the files actually came back. They diverge exactly when a
 * restore fails, which is the case a user most needs to be told about.
 */
export interface MigrationResult {
  state: MigrationStateName;
  steps_completed: number;
  steps_total: number;
  errors: string[];
  warnings: string[];
  duration_ms: number;
  rolled_back: boolean;
  restored_files: string[];
  failed_restores: string[];
}

/** One entry of a provider's catalogue, with prices when it publishes them. */
export interface DiscoveredModel {
  id: string;
  pricing: Pricing | null;
  /**
   * Context window in tokens, when the source publishes it. Kept so a model
   * added from a catalogue starts with the window its provider declares
   * instead of an empty field.
   */
  context_window?: number | null;
  /** Maximum output tokens, when the source publishes it. */
  max_output?: number | null;
  /** Capability flags, when the source publishes them. */
  capabilities?: ModelCapabilities | null;
  /**
   * Reasoning-effort levels the catalogue declares for this model, in picker
   * order. Copied into the model entry on import and editable afterwards; an
   * empty list means the model declares none, so the takeover writes no
   * variant picker for it.
   */
  effort_levels?: string[];
  /**
   * Whether the provider's source marks this model as served on a zero-cost
   * tier. Always present — the Rust side defaults it to `false` rather than
   * omitting it.
   *
   * This is a property of the source's catalogue, not a promise that the model
   * will answer: a paid id, a region-blocked id and a deprecated id can all be
   * free, and a free id can stop serving without the catalogue changing.
   */
  free: boolean;
}

/** A CC Switch provider reduced to what an import decision needs. */
export interface CcProvider {
  source_id: string;
  name: string;
  base_url: string;
  models: { upstream_model: string; tier: ModelTier | null }[];
  is_current: boolean;
}

/** A CC Switch provider plus what an import would do with it. */
export interface CcProviderDraft {
  source_id: string;
  name: string;
  base_url: string;
  models: { upstream_model: string; tier: ModelTier | null }[];
  is_current: boolean;
  /** The Zroutery provider id this would get. */
  target_id: string;
  /** A provider with the same endpoint already exists. */
  already_imported: boolean;
}

export interface CcSwitchPreview {
  source: string;
  providers: CcProviderDraft[];
}

/** The counters the Activity tab polls for, without the configuration. */
export interface Activity {
  health: ModelHealth[];
  summary: StatsSummary;
  recent: RequestRecord[];
  accounting?: AccountingStatus;
}

/**
 * Least-privilege state exposed to the independent tray-panel webview.
 *
 * Deliberately not a `Snapshot`: it contains no configuration document,
 * provider endpoints, headers, key references, raw failures or routing traces.
 * The tray panel must use this DTO and its targeted mutation commands rather
 * than the main window's snapshot/activity/config APIs.
 */
export interface TraySnapshot {
  server: {
    running: boolean;
    base_url: string | null;
    host: string;
    port: number;
  };
  strategy: RoutingStrategy;
  tiers: {
    tier: ModelTier;
    models: {
      id: string;
      name: string;
      provider_id: string;
      enabled: boolean;
      priority: number;
    }[];
    /** Most recently observed model in this tier, or null when none is known. */
    recent_model_id: string | null;
  }[];
  providers: {
    id: string;
    name: string;
    enabled: boolean;
  }[];
  /** Safe request summaries only; the backend caps this list at eight. */
  recent: {
    id: string;
    at: string;
    client_name: string;
    model_name: string | null;
    ok: boolean;
    latency_ms: number;
  }[];
}

export interface ClientSetupOptions {
  /** An offered usage class or exact exposed model id; null preserves the client default. */
  default_class: string | null;
  standby: boolean;
}

export interface ClientSetupPreview {
  agent: TakeoverAgent;
  classes: {
    model: string;
    display_name: string;
    effort_levels: string[];
    capabilities: ModelCapabilities;
    context_window: number | null;
    max_output_tokens: number | null;
    capability_source: string;
  }[];
  unavailable_classes: string[];
  catalogue_fingerprint: string;
  proposal: TakeoverProposal;
  config_path: string;
  gateway_url: string;
  notes: string[];
}

/**
 * One local calendar day of usage, for the Activity page's charts.
 *
 * The backend buckets by the operator's local day, so a request at 00:30
 * belongs to the day it was made rather than to the UTC day before it.
 * Token and cost values use the same accounting-replaces-legacy rule as
 * `StatsSummary`; all columns therefore describe the same daily window.
 */
export interface UsageDay {
  /** Local day, `YYYY-MM-DD`. */
  day: string;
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
   * Known spend per currency, preserving accounting `known_cost` even when
   * `unpriced_requests` is non-zero and never adding legacy cost beside it.
   */
  cost: CostTotals;
}

/**
 * What the learned model is doing, mirroring `zroutery_core::ml::MlStatus`.
 *
 * Deliberately shallow about quality: this document reports what is installed
 * and what has been counted, not whether the model is any good. That claim
 * lives in a promotion decision, and a dashboard that implied otherwise would
 * be the exact confusion the ML boundary exists to prevent.
 */
export type PromotionVerdict = "promoted" | "rejected" | "blocked";

export interface PromotedModelStatus {
  model_id: string;
  commit_id: string;
  verdict: PromotionVerdict;
  dataset_fingerprint: string;
  fitted_partition_fingerprint: string;
  gate_config_identity: string;
  required_baseline: string;
  paired_requests: number;
  holdout_loss: number;
  promoted_at: number;
}

export interface PromotionHistoryEntry {
  action: "promote" | "rollback";
  commit_id: string;
  gate_identity: string;
  verdict: PromotionVerdict;
  at: number;
  note: string;
}

export interface BlindCandidate {
  /** The exposed model id, the key the router records outcomes under. */
  model_id: string;
  /** The provider that would serve it. */
  provider_id: string;
}

export interface MlStatus {
  routing_enabled: boolean;
  durable_state: boolean;
  traces_open: boolean;
  model_store_open: boolean;
  active: PromotedModelStatus | null;
  active_decision: PromotionDecision | null;
  history: PromotionHistoryEntry[];
  routing: {
    rankings: number;
    fallbacks: number;
    /** Deliberate alternatives tried with a model attached. */
    explorations: number;
    /**
     * Deliberate alternatives tried with *no* model attached, purely to gather
     * evidence about a candidate the current plan never reached.
     *
     * Counted apart from `explorations` because they are different claims. One is
     * the model choosing to try something else; the other is the router admitting
     * it knows nothing and going to find out. Showing them as one number would
     * let the second be read as the first.
     */
    blind_explorations: number;
    attached: boolean;
  };
  exploration_probability: number;
  exploration_seed: number;
  /**
   * Configured candidates the router holds no evidence about.
   *
   * `exploration_probability` ships at 0, and exploration returns `Exploit` at
   * zero before it draws, so a candidate the deterministic plan never picks can
   * never be reached. Adding a provider then looks like adding a capability and
   * is in fact inert, which is why this is reported rather than left for the
   * reader to derive from the probability above.
   */
  blind_candidates: BlindCandidate[];
  dataset: {
    ingested: number;
    samples: number;
    no_decision_time_input: number;
    rejected: number;
    evicted_by_count: number;
    evicted_by_age: number;
    faults: number;
  };
  traces: {
    appended: number;
    nothing: number;
    refused: number;
    io_errors: number;
  } | null;
  shadow: { enabled: boolean; decisions_recorded: number; faults: number };
  read_at: number;
}

/** One named gate criterion, with the number it was decided on. */
export interface PromotionCriterion {
  name: string;
  held: boolean;
  measured: number | null;
  threshold: number | null;
  reason: string;
}

export interface PromotionDecision {
  verdict: PromotionVerdict;
  candidate_commit: string;
  model_id: string;
  learning_event_count: number;
  dataset_fingerprint: string;
  fitted_partition_fingerprint: string;
  holdout_loss: number;
  gate_config_identity: string;
  criteria: PromotionCriterion[];
  baseline: string;
  paired_requests: number;
  decided_at: number;
  revision: string | null;
}

/** Why a shadow record contributed nothing to the quality measurement. */
export type ShadowGap =
  | "alternative_unmeasured"
  | "agreement"
  | "no_alternative"
  | "no_candidates";

/**
 * What the serving model would have done with the traffic already served.
 *
 * Mirrors `zroutery_core::ml::ShadowAnalysis`. The `Option`-valued means are the
 * point: a body with nothing measured reports `null` rather than zero, because a
 * zero improvement and an unmeasured one are different facts and averaging them
 * together is how a dashboard ends up claiming a model is worth exactly nothing
 * on the strength of never having been tested.
 */
export interface ShadowAnalysis {
  dataset_fingerprint: string;
  records: number;
  decision_records: number;
  prediction_only_records: number;
  agreements: number;
  disagreements: number;
  disagreements_measured: number;
  /** 0.0 to 1.0. */
  agreement_rate: number;
  measured_alternative_rate: number;
  alternative_selections: Record<string, number>;
  mean_estimated_utility_delta: number | null;
  mean_observed_utility_delta: number | null;
  mean_regret: number | null;
  harmful_alternatives: number;
  helpful_alternatives: number;
  gaps: Record<ShadowGap, number>;
  produced_at: number;
}

/**
 * The result of asking for a replay.
 *
 * `analysis` and `reason` are separate on purpose: "no model is attached" and
 * "the model disagreed with production on nothing" are different answers, and an
 * operator who reads one as the other draws the wrong conclusion from both.
 */
export interface ShadowAnalysisStatus {
  /** The bound that was applied, not a claim about all the history there is. */
  traces_read: number;
  commit_id: string | null;
  reason: string | null;
  analysis: ShadowAnalysis | null;
}

/**
 * What one promotion round decided, mirroring
 * `zroutery_core::ml::status::PromotionRoundStatus`.
 *
 * The states are kept apart rather than collapsed, because each answers a
 * different question:
 *
 * * `decision` set — the gate judged a candidate;
 * * `reason` set with no decision — no round could be run, and the reason says
 *   which precondition was missing;
 * * `installed` set — a model is serving as a result of this round.
 *
 * `installed` is deliberately not implied by an authorising decision. Judging a
 * model and installing it are separate acts, and the endpoint takes
 * `install: false` by default for exactly that reason.
 */
export interface MlPromotionRoundStatus {
  /** Traces the round read. */
  traces_read: number;
  candidate_commit: string | null;
  decision: PromotionDecision | null;
  /** What the candidate would have done with the same traffic. */
  analysis: ShadowAnalysis | null;
  /**
   * How often the learned policy named each candidate.
   *
   * A ranking that named one candidate on every request has not learned a
   * ranking, whatever the gate said, so this is the number from the round worth
   * having at a glance.
   */
  policy_choices: Record<string, number>;
  installed: string | null;
  reload: ReloadOutcome;
  reason: string | null;
  /** A fault that did not prevent the round from being reported. */
  error: string | null;
}

/** The round's verdict, and the status it left behind. */
export interface MlPromotionRound {
  round: MlPromotionRoundStatus;
  status: MlStatus;
}

/**
 * How much durable history exists, without reading it into memory.
 *
 * `records` is `null` when the log could not be counted, which is a different
 * answer from zero records: a zero renders as "nothing collected" and a null
 * renders as "could not tell", and conflating them is how an operator reads a
 * permission fault as an empty install.
 */
export interface MlTraceInfo {
  records: number | null;
  bytes_on_disk: number;
  path: string | null;
  counters: MlStatus["traces"];
  error: string | null;
}

/**
 * What discarding the durable history removed.
 *
 * `cleared: false` with no error is a real answer rather than a failure:
 * deleting an empty log did what was asked.
 */
export interface MlTraceClear {
  cleared: boolean;
  removed_bytes: number;
  error: string | null;
}

/** What re-reading the durable pointer did, and the status that resulted. */
export interface MlRollback {
  outcome: ReloadOutcome;
  status: MlStatus;
}

export interface ReloadOutcome {
  attached: boolean;
  commit_id: string | null;
  error: string | null;
}

/** Attach each snapshot revision to the exact config document it describes. */
function invoke<T>(
  command: string,
  args?: Record<string, unknown> | number[] | ArrayBuffer | Uint8Array,
): Promise<T> {
  return tauriInvoke<T>(command, args).then((reply) => {
    if (reply !== null && typeof reply === "object") {
      const candidate = reply as { config?: unknown; config_revision?: unknown };
      if (
        candidate.config !== null &&
        typeof candidate.config === "object" &&
        typeof candidate.config_revision === "string"
      ) {
        // Assignment creates an enumerable property, intentionally: config
        // clones and top-level spreads must carry their own concurrency token.
        (candidate.config as AppConfig).__config_revision = candidate.config_revision;
        const plugins = (reply as unknown as Snapshot).plugin_providers ?? [];
        (candidate.config as AppConfig).providers.push(...plugins.map((view) => ({ ...view.provider, plugin_origin: view.plugin_origin })));
      }
    }
    return reply;
  });
}

export const api = {
  instantiatePluginProvider: (installation_id: string, contribution_id: string, name: string) =>
    invoke<Snapshot>("instantiate_plugin_provider", { installationId: installation_id, contributionId: contribution_id, name }),
  storePluginCredential: (instance_id: string, slot_id: string, secret: string, expected_revision: string, account_id?: string) =>
    invoke<Snapshot>("store_plugin_credential", { instanceId: instance_id, slotId: slot_id, secret, expectedRevision: expected_revision, accountId: account_id ?? null }),
  clearPluginCredential: (instance_id: string, slot_id: string, expected_revision: string, account_id?: string) =>
    invoke<Snapshot>("clear_plugin_credential", { instanceId: instance_id, slotId: slot_id, expectedRevision: expected_revision, accountId: account_id ?? null }),
  pluginCredentialStatus: (instance_id: string, slot_id: string, account_id?: string) =>
    invoke<PluginCredentialState>("get_plugin_credential_status", { instanceId: instance_id, slotId: slot_id, accountId: account_id ?? null }),
  reloadPlugins: () => invoke<PluginReload>("reload_plugins"),
  plugins: () => invoke<PluginInstallation[]>("list_plugins"),
  inspectPlugin: () => invoke<PluginInspection | null>("inspect_plugin_package"),
  installPlugin: (stage_id: string, package_digest: string) =>
    invoke<PluginInstallation>("install_plugin_package", { stageId: stage_id, packageDigest: package_digest }),
  activatePlugin: (installation_id: string, package_digest: string, permissions: PermissionRequest[]) =>
    invoke<PluginInstallation>("activate_plugin", { installationId: installation_id, packageDigest: package_digest, permissions }),
  disablePlugin: (installation_id: string) => invoke<PluginInstallation>("disable_plugin", { installationId: installation_id }),
  removePlugin: (installation_id: string) => invoke<void>("remove_plugin", { installationId: installation_id }),
  updatePlugin: (installation_id: string, stage_id: string, package_digest: string) =>
    invoke<PluginInstallation>("update_plugin", { installationId: installation_id, stageId: stage_id, packageDigest: package_digest }),
  rollbackPlugin: (installation_id: string) => invoke<PluginInstallation>("rollback_plugin", { installationId: installation_id }),
  resetPluginOptions: (installation_id: string) => invoke<void>("reset_plugin_options", { installationId: installation_id }),
  pluginThemes: () => invoke<PluginTheme[]>("get_plugin_themes"),
  renderPluginUi: (installation_id: string, contribution_id: string) =>
    invoke<PluginUiView>("render_plugin_ui", { installationId: installation_id, contributionId: contribution_id }),
  pluginUiAction: (installation_id: string, action: string, revision: string, fields: Record<string, string>) =>
    invoke<void>("invoke_plugin_ui_action", { installationId: installation_id, action, revision, fields }),
  safeAppearance: () => invoke<void>("enter_safe_appearance"),
  snapshot: () => invoke<Snapshot>("get_snapshot"),
  activity: () => invoke<Activity>("get_activity"),
  /** Least-privilege state for the tray-panel webview. */
  traySnapshot: () => invoke<TraySnapshot>("get_tray_snapshot"),
  /** Tray-only targeted mutation; never grants the panel a full config. */
  traySetProviderEnabled: (provider_id: string, enabled: boolean) =>
    invoke<TraySnapshot>("tray_set_provider_enabled", {
      providerId: provider_id,
      enabled,
    }),
  /** Tray-only gateway toggle returning a fresh narrow projection. */
  traySetGatewayRunning: (running: boolean) =>
    invoke<TraySnapshot>("tray_set_gateway_running", { running }),
  /** Native OS accent, or `null` when unavailable; pages keep CSS fallbacks. */
  systemAccent: () => invoke<SystemAccent | null>("get_system_accent"),
  /**
   * `days` local days ending today, oldest first, with quiet days as zeros.
   *
   * The chart is a trend, so the page loads a year once and slices it rather
   * than asking again whenever the reader changes the range.
   */
  usageDays: (days: number) => invoke<UsageDay[]>("get_usage_days", { days }),
  usageSources: (days: number) => invoke<UsageSourcesView>("get_usage_sources", { days }),
  chooseStandbyUsageDatabase: () => invoke<string | null>("choose_standby_usage_database"),
  /**
   * History sources this machine already has, plus paths used before. The
   * backend only checks that each path exists; nothing is read here.
   */
  discoverUsageHistorySources: () =>
    invoke<UsageHistorySourceOffer[]>("discover_usage_history_sources"),
  /**
   * Pick another tool's history source. The native dialog returns a path and
   * nothing else; reading it is the preview step's job, so an unreadable path
   * reports its reason beside the confirmation screen.
   *
   * `folder` selects a directory of client transcripts, anything else a
   * database file. The backend decides which adapter the path belongs to; the
   * caller never names the tool.
   */
  pickUsageHistorySource: (kind: "file" | "folder" = "file") =>
    invoke<string | null>("pick_usage_history_source", { kind }),
  /**
   * Stage a read-only source snapshot without publishing history.
   * `instance` defaults to the file's stem on the backend; pass it only when
   * correcting the label a person confirmed.
   */
  previewUsageHistoryImport: (
    path: string,
    run_id: string,
    instance?: string,
    range: UsageImportRange = {},
  ) =>
    invoke<UsageImportPreview>("preview_usage_history_import", {
      path,
      runId: run_id,
      instance: instance ?? null,
      range,
    }),
  /**
   * Atomically publish the exact prepared snapshot. A stale history revision
   * requires a fresh preview; a repeated confirmation returns its saved report.
   */
  commitUsageHistoryImport: (run_id: string, fingerprint: string) =>
    invoke<UsageImportOutcome>("commit_usage_history_import", {
      runId: run_id,
      fingerprint,
    }),
  /** True when cancelled; false when publication already crossed its commit point. */
  cancelUsageHistoryImport: (run_id: string) =>
    invoke<boolean>("cancel_usage_history_import", { runId: run_id }),
  /** Prepared snapshots survive a restart and can be confirmed without rereading. */
  pendingUsageHistoryImports: () =>
    invoke<UsageImportPreview[]>("pending_usage_history_imports"),
  /** Imported history inside the same `days` window the local card uses. */
  importedUsage: (days: number) => invoke<ImportedUsageView>("get_imported_usage", { days }),
  /** Query imported history facts with filters and stable revision pagination. */
  queryImportedHistory: (query: ImportedHistoryQuery = {}) =>
    invoke<ImportedHistoryPage>("query_imported_history", { query }),
  /**
   * Clear imported history only. Local usage, spend, wallet and health stay.
   */
  clearImportedUsage: () => invoke<number>("clear_imported_usage"),
  /** Clear imported history matching `scope`. Local usage/spend/wallet/health stay. */
  clearImportedUsageScoped: (scope: ImportClearScope = {}) =>
    invoke<number>("clear_imported_usage_scoped", { scope }),
  /** Export imported history as a portable JSON archive string. */
  exportImportedHistory: (query?: ImportedHistoryQuery | null) =>
    invoke<string>("export_imported_history", { query: query ?? null }),
  /** Export imported history to a user-selected file. Returns the path or null if cancelled. */
  exportImportedHistoryFile: (query?: ImportedHistoryQuery | null) =>
    invoke<string | null>("export_imported_history_file", { query: query ?? null }),
  usageHistory: (query: UsageHistoryQuery = {}) =>
    invoke<UsageHistoryPage>("query_usage_history", { query }),
  usageAttempts: (request_id: string) =>
    invoke<UsageAttempt[]>("get_usage_attempts", { requestId: request_id }),
  logs: () => invoke<string[]>("get_logs"),
  /**
   * Live counters and the stored pointer. Read-only.
   *
   * Call only when `snapshot.ml_available` is true. A missing command and a
   * failing one are indistinguishable from here, so the absence is declared in
   * the snapshot rather than discovered by catching this call.
   */
  mlStatus: () => invoke<MlStatus>("get_ml_status"),
  /** Replay the serving model over recorded history. Bounded by `limit`. */
  mlShadow: (limit: number) => invoke<ShadowAnalysisStatus>("get_ml_shadow", { limit }),
  /**
   * Withdraw the serving model and return to the previously promoted one.
   *
   * Returns the outcome together with the freshly read status, so the dashboard
   * cannot render a state the process is not in.
   */
  rollbackMlModel: () => invoke<MlRollback>("rollback_ml_model"),
  /**
   * Run one promotion round over the recorded traffic.
   *
   * `install` defaults to false and this side passes it explicitly rather than
   * relying on that default: judging a model and installing it are separate
   * acts, and only the second changes what every later request is served by.
   * `baseline` names the comparison the gate must beat; the evidence floors are
   * not caller-controlled in either the command or the HTTP twin.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  mlPromote: (install: boolean, baseline?: string) =>
    invoke<MlPromotionRound>("run_ml_promotion_round", { install, baseline }),
  /**
   * Size and record count of the durable trace log.
   *
   * Read-only and streaming inside the backend: this is a button a panel polls,
   * not a request path, so it must not load a year of traffic into memory.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  mlTraces: () => invoke<MlTraceInfo>("get_ml_traces"),
  /**
   * Discard the operator's own history.
   *
   * Operator-initiated only, and the absence of a retention policy is
   * deliberate: the promotion round trains from the whole log, so a policy that
   * fired on its own would change what the next model learns from without
   * anyone asking.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  clearMlTraces: () => invoke<MlTraceClear>("clear_ml_traces"),
  /**
   * Open a real browser and check this account in.
   *
   * `start` and `resume` are deliberately separate calls rather than one with a
   * flag. A resume continues the browser already open — with the session that was
   * halfway through solving a challenge — and implementing it as a fresh start
   * would make the user authenticate again every time a WAF appears, which is the
   * whole thing this feature exists to avoid.
   *
   * Call only when `snapshot.account_maintenance_available` is true.
   */
  startCheckin: (provider_id: string, account_id: string) =>
    invoke<CheckinView>("start_checkin", { providerId: provider_id, accountId: account_id }),
  /**
   * Check one account in over the panel's own HTTP API — no browser.
   *
   * The stored credential is the login: the panel adapter authenticates with
   * it, posts the check-in endpoint, and observes what was granted. An instance
   * that demands a Turnstile challenge answers `waiting_for_user`, which is the
   * browser path's cue — the challenge exists to be solved by a person in a
   * real page.
   *
   * Call only when `snapshot.api_checkin_available` is true.
   */
  apiCheckin: (provider_id: string, account_id: string) =>
    invoke<CheckinView>("api_checkin", { providerId: provider_id, accountId: account_id }),
  /** Continue a check-in that is waiting on a human-verification challenge. */
  resumeCheckin: (provider_id: string, account_id: string) =>
    invoke<CheckinView>("resume_checkin", { providerId: provider_id, accountId: account_id }),
  /** Stop a check-in and close its browser. */
  cancelCheckin: (provider_id: string, account_id: string) =>
    invoke<CheckinView>("cancel_checkin", { providerId: provider_id, accountId: account_id }),
  /** Read one account's check-in state. Cheap enough to poll. */
  checkinStatus: (provider_id: string, account_id: string) =>
    invoke<CheckinView>("get_checkin_status", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /**
   * Open the account's isolated browser on the panel's sign-in page and wait
   * for a durable token.
   *
   * Returns as soon as the browser is up; poll `tokenCaptureStatus` for the
   * rest. Call only when `snapshot.token_capture_available` is true.
   */
  startTokenCapture: (provider_id: string, account_id: string) =>
    invoke<TokenCaptureView>("start_token_capture", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /** Read one capture's phase. Cheap enough to poll. */
  tokenCaptureStatus: (provider_id: string, account_id: string) =>
    invoke<TokenCaptureView>("get_token_capture_status", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /** Stop a capture and close its browser. */
  cancelTokenCapture: (provider_id: string, account_id: string) =>
    invoke<TokenCaptureView>("cancel_token_capture", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /**
   * Point the account declaration at the token the capture stored.
   *
   * Called after the phase is `stored`; the driver has already written the
   * secret, and this reads the configuration as it is now rather than one the
   * UI captured while the browser was open.
   */
  completeTokenCapture: (provider_id: string, account_id: string, confirm_identity_change = false) =>
    invoke<TokenCaptureView>("complete_token_capture", {
      providerId: provider_id,
      accountId: account_id,
      confirmIdentityChange: confirm_identity_change,
    }),
  /**
   * Probe every declared, enabled account and return what the reconciler did.
   *
   * One call covers every provider, so a caller that wants this per provider has
   * to filter the report itself — the backend does not probe a subset.
   *
   * Costs one network request per declared account, which is why nothing calls
   * it on a timer or at startup: this is the operation, not a policy about when.
   * The returned document is Core's own `ReconcileReport`, so what is shown and
   * what the reconciler did are the same value by construction.
   *
   * Call only when `snapshot.account_available` is true, for the same reason the
   * other gated wrappers carry: a command that was never registered and a
   * command that failed are the same event to the webview.
   */
  reconcileAccounts: () => invoke<ReconcileReport>("reconcile_accounts"),
  /**
   * Store one account's own credential and point its declaration at it.
   *
   * Call only when `snapshot.account_available` is true, and only after the
   * declaration itself is saved: the command looks the account up in the
   * stored configuration, so an unsaved declaration reads as unknown.
   */
  setAccountKey: (provider_id: string, account_id: string, api_key: string) =>
    invoke<Snapshot>("set_account_key", {
      providerId: provider_id,
      accountId: account_id,
      apiKey: api_key,
    }),
  /** Stage and verify only when snapshot.account_available is true. */
  stageAccountKey: (provider_id: string, account_id: string, api_key: string, user_id?: string) =>
    invoke<BindingPreview>("stage_account_key", { providerId: provider_id, accountId: account_id, apiKey: api_key, userId: user_id ?? null }),
  /** Publish only when snapshot.account_available is true. */
  publishAccountKey: (publication_id: string, confirm_identity_change: boolean) =>
    invoke<Snapshot>("publish_account_key", { publicationId: publication_id, confirmIdentityChange: confirm_identity_change }),
  /** Discard only when snapshot.account_available is true. */
  discardAccountKey: (publication_id: string) => invoke<void>("discard_account_key", { publicationId: publication_id }),
  /** Drop one account's own credential; it resolves to the provider's key again. */
  clearAccountKey: (provider_id: string, account_id: string) =>
    invoke<Snapshot>("clear_account_key", { providerId: provider_id, accountId: account_id }),
  /** Remove one account declaration, and the credential only it referenced.
   *
   * Call only when `snapshot.account_available` is true.
   */
  removeAccount: (provider_id: string, account_id: string) =>
    invoke<Snapshot>("remove_account", { providerId: provider_id, accountId: account_id }),
  /**
   * Create or update one inference key on an account.
   *
   * `api_key` is omitted when only `enabled`/`priority` changes, so reordering
   * the pool never asks for a secret that is already stored. The command edits
   * the saved configuration; call it only after the account declaration exists
   * on disk, and only when `snapshot.account_available` is true.
   */
  setAccountInferenceKey: (
    provider_id: string,
    account_id: string,
    key_id: string,
    options: { api_key?: string; priority?: number; enabled?: boolean; note?: string },
  ) =>
    invoke<Snapshot>("set_account_inference_key", {
      providerId: provider_id,
      accountId: account_id,
      keyId: key_id,
      apiKey: options.api_key ?? null,
      priority: options.priority ?? null,
      enabled: options.enabled ?? null,
      note: options.note ?? null,
    }),
  /** Remove one inference key; its secret goes only when nothing else names it. */
  removeAccountInferenceKey: (provider_id: string, account_id: string, key_id: string) =>
    invoke<Snapshot>("remove_account_inference_key", {
      providerId: provider_id,
      accountId: account_id,
      keyId: key_id,
    }),
  /**
   * Every external agent's takeover reading, in a fixed order.
   *
   * Not part of the snapshot: it reads each client's config file from disk,
   * which is work a poll would repeat for nothing. Call on page mount and
   * after adopt/release.
   */
  takeoverStatus: () => invoke<TakeoverView[]>("takeover_status"),
  clientSetupPreview: (agent: TakeoverAgent, options: ClientSetupOptions) => invoke<ClientSetupPreview>("client_setup_preview", { agent, options }),
  clientSetupApply: (agent: TakeoverAgent, options: ClientSetupOptions, expected_fingerprint: string) =>
    invoke<TakeoverView>("client_setup_apply", { agent, options, expectedFingerprint: expected_fingerprint }),
  /**
   * Take one agent over.
   *
   * `expected_fingerprint` is the digest of the proposal the user confirmed;
   * passing it makes the backend refuse when the agent's config moved between
   * the preview and the click, which is the whole guarantee the preview buys.
   */
  takeoverAdopt: (agent: TakeoverAgent, expected_fingerprint: string | null) =>
    invoke<TakeoverView>("takeover_adopt", { agent, expectedFingerprint: expected_fingerprint }),
  /**
   * Give one agent's fields back, deciding conflicts with `strategy`.
   *
   * `keep_external` preserves what the user changed behind the takeover,
   * `overwrite_with_managed` restores Zroutery's values, `skip` leaves the
   * field exactly as it stands and stops managing it.
   */
  takeoverRelease: (agent: TakeoverAgent, strategy: ResolutionReport["strategy"]) =>
    invoke<TakeoverReleaseView>("takeover_release", { agent, strategy }),

  /**
   * Where the cutover record stands, and whether the way back is open.
   *
   * Not part of the snapshot: it opens a manifest on first call and reads the
   * rollback snapshot beside it. Call on page mount and after any run.
   *
   * Not capability-gated. `zroutery_core::migration` is compiled into every
   * build, so unlike `account` or `ml` there is no configuration in which these
   * commands are absent and the page has nothing to detect.
   */
  migrationStatus: () => invoke<MigrationStatus>("migration_status"),
  /**
   * The cutover plan for every client this build can migrate.
   *
   * Read-only: it reads each client's config path and builds a plan without
   * writing anything, so a page may call it as often as it likes.
   */
  migrationPreviews: () => invoke<MigrationPreview[]>("migration_previews"),
  /**
   * Run one client's cutover.
   *
   * `expected_fingerprint` is the digest of the plan the user confirmed;
   * passing it makes the backend refuse when the plan moved between the
   * preview and the click.
   *
   * The backend snapshots the client's config file before writing anything, so
   * a failed run can be put back. That is the guarantee worth reading before
   * offering the button: without it this call would rewrite a config with no
   * record of what was there.
   */
  migrationApply: (agent: TakeoverAgent, expected_fingerprint: string | null) =>
    invoke<MigrationResult>("migration_apply", {
      agent,
      expectedFingerprint: expected_fingerprint,
    }),
  /**
   * Restore the client's config file exactly as the snapshot captured it.
   *
   * Offered only when the record is `failed`, because that is the only state
   * with a permitted transition back — a `completed` cutover has no rollback
   * the state machine will record, even though the bytes are on disk.
   */
  migrationRollback: () => invoke<MigrationResult>("migration_rollback"),

  /**
   * Full replacement guarded by the revision attached to this config document.
   * The bridge marker is removed before IPC and therefore never reaches Rust or
   * disk. A legacy config without a marker remains an unguarded legacy save;
   * no unrelated later snapshot is allowed to lend it a revision.
   */
  saveConfig: (config: AppConfig) => {
    const { __config_revision: expectedRevision, ...persisted } = config;
    persisted.providers = persisted.providers.filter((provider) => !provider.plugin_origin);
    return invoke<Snapshot>("save_config", {
      config: persisted,
      expectedRevision,
    });
  },
  /** Main-window targeted mutation; the tray panel uses `traySetProviderEnabled`. */
  setProviderEnabled: (provider_id: string, enabled: boolean) =>
    invoke<Snapshot>("set_provider_enabled", { providerId: provider_id, enabled }),
  setKey: (provider_id: string, api_key: string) =>
    invoke<Snapshot>("set_provider_key", { providerId: provider_id, apiKey: api_key }),
  clearKey: (provider_id: string) =>
    invoke<Snapshot>("clear_provider_key", { providerId: provider_id }),
  /**
   * Remove a provider, its models and the credential only it used.
   *
   * One backend round trip: the key reference is read before the
   * configuration changes, so a custom `key_ref` is cleared rather than
   * guessed, and a reference another provider shares is kept.
   */
  removeProvider: (provider_id: string) =>
    invoke<Snapshot>("remove_provider", { providerId: provider_id }),
  fetchModels: (provider: Provider) =>
    invoke<DiscoveredModel[]>("fetch_provider_models", { provider }),
  refreshBalance: (provider_id: string) =>
    invoke<Snapshot>("refresh_balance", { providerId: provider_id }),
  refreshBalances: () => invoke<Snapshot>("refresh_balances"),
  /** NewAPI panel announcements; public and credential-free. Call only when
   * `snapshot.newapi_available` is true. */
  fetchNewapiAnnouncements: (provider_id: string, account_id: string | null = null) =>
    invoke<NewApiAnnouncement[]>("fetch_newapi_announcements", { providerId: provider_id, accountId: account_id }),
  /** Read the panel's published prices without changing anything. Call only when
   * `snapshot.newapi_available` is true. */
  previewNewapiPricing: (provider_id: string, account_id: string | null = null) =>
    invoke<NewApiPrice[]>("preview_newapi_pricing", { providerId: provider_id, accountId: account_id }),
  /** Explicitly use this public quote as an estimated fallback for one account/key. Call only when
   * `snapshot.newapi_available` is true. */
  importNewapiPricing: (provider_id: string, account_id: string, group: string, inference_key_id: string | null = null) =>
    invoke<Snapshot>("import_newapi_pricing", { providerId: provider_id, accountId: account_id, group, inferenceKeyId: inference_key_id }),
  /** Probes every tier member, so it costs one tiny request each. */
  runElection: () => invoke<Snapshot>("run_election"),
  start: () => invoke<Snapshot>("start_proxy"),
  stop: () => invoke<Snapshot>("stop_proxy"),
  regenerateToken: () => invoke<Snapshot>("regenerate_token"),
  /** Explicit user action; everything else works off `token_hint`. */
  revealToken: () => invoke<string>("reveal_token"),
  /** Copies in Rust so the token never enters this side. */
  copyToken: () => invoke<void>("copy_token"),
  clearStats: () => invoke<Snapshot>("clear_stats"),
  /** One client's durable usage history, leaving every other client alone. */
  clearClientUsage: (client_id: string) =>
    invoke<Snapshot>("clear_client_usage", { clientId: client_id }),
  /**
   * The durable history as a portable JSON archive.
   *
   * The archive carries accounting metadata only; prompts, completions,
   * routing traces and failure bodies are deliberately absent.
   */
  exportUsageHistory: () => invoke<string>("export_usage_history"),
  /** Opens the native save dialog; `null` means the user cancelled. */
  exportUsageHistoryFile: () => invoke<string | null>("export_usage_history_file"),
  importUsageHistory: (archive: string) =>
    invoke<Snapshot>("import_usage_history", { archive }),
  /** Clear a latched empty wallet after topping it up or fixing the account. */
  releaseWalletHold: (provider_id: string, account_id?: string | null, key_id?: string | null) =>
    invoke<Snapshot>("release_wallet_hold", {
      providerId: provider_id,
      accountId: account_id ?? null,
      keyId: key_id ?? null,
    }),
  resetHealth: (model_id: string) =>
    invoke<Snapshot>("reset_model_health", { modelId: model_id }),
  /** Operator-requested trip: refuse this model for a bounded window. */
  tripHealth: (model_id: string, cooldown_secs: number) =>
    invoke<Snapshot>("trip_model_health", { modelId: model_id, cooldownSecs: cooldown_secs }),
  copy: (text: string) => invoke<void>("copy_text", { text }),
  trayPanelReady: () => invoke<void>("tray_panel_ready"),
  hideTrayPanel: () => invoke<void>("hide_tray_panel"),
  showDashboard: () => invoke<void>("show_dashboard"),
  hide: () => invoke<void>("hide_window"),
  quit: () => invoke<void>("quit_app"),
  /** What CC Switch has on this machine, without importing anything. */
  ccswitchPreview: () => invoke<CcSwitchPreview>("ccswitch_preview"),
  /** Import the selected providers; ids are CC Switch's own provider ids. */
  ccswitchImport: (ids: string[]) =>
    invoke<Snapshot>("ccswitch_import", { ids }),
};

/** Desktop-shell identity for the independent tray panel webview. */
export const TRAY_PANEL_WINDOW_LABEL = "tray-panel";
export const TRAY_PANEL_ROUTE = "index.html?mode=tray-panel";

/**
 * Tray actions that change the gateway state. The tray has no snapshot to
 * return and the window is very likely hidden when it is used, so the new
 * state is announced and every window re-reads it; without this the page
 * keeps drawing the state it loaded when it first opened. The name mirrors
 * `GATEWAY_STATE_EVENT` in `src-tauri/src/tray.rs`.
 */
export const GATEWAY_STATE_EVENT = "zroutery://gateway-state-changed";

export function onGatewayStateChanged(handler: () => void): Promise<UnlistenFn> {
  return listen(GATEWAY_STATE_EVENT, () => handler());
}

/**
 * Configuration changed in another window. The event is only an invalidation
 * signal: no configuration (and therefore no secret-bearing payload) crosses
 * it. Pages should re-read a snapshot when handling it so this window receives
 * the latest config and `config_revision`; that listener handoff remains page
 * work rather than bridge behavior.
 */
export const CONFIG_STATE_EVENT = "zroutery://config-state-changed";

export function onConfigStateChanged(handler: () => void): Promise<UnlistenFn> {
  return listen<void>(CONFIG_STATE_EVENT, () => handler());
}

/**
 * A `zroutery://` link, handed over from the desktop shell.
 *
 * The name is a pair with `DEEP_LINK_EVENT` in `src-tauri/src/shell.rs`, the
 * same way `GATEWAY_STATE_EVENT` is a pair with the one in `tray.rs`. The
 * payload is the URL as a string, because the shell does not know what the
 * pages are called — that is the window layer's business, and the shell is
 * the one that has to keep working when the window does not exist yet.
 */
export const DEEP_LINK_EVENT = "zroutery://deep-link";

export function onDeepLink(handler: (url: string) => void): Promise<UnlistenFn> {
  return listen(DEEP_LINK_EVENT, (event) => handler(String(event.payload ?? "")));
}

/**
 * The link that started this application, if one did.
 *
 * A link that arrives while the application is already running is delivered as
 * an event, and the listener above catches it. A link that *started* the
 * application is announced before the dashboard has finished loading, so there
 * is no listener yet and the event goes to nobody. The shell keeps it, and
 * this asks for it — which is what makes "open this application with a link"
 * and "the application was already running" land on the same page.
 */
export function deepLinkCurrent(): Promise<string | null> {
  return invoke<string | null>("deep_link_current");
}

/**
 * The page a `zroutery://` link names, or `null` when it names none.
 *
 * The host of the URL is the page: `zroutery://providers` opens the providers
 * page, and `zroutery://providers/settings` would open the same one, because
 * the path is a sub-view of the page and a sub-view is not a page.
 *
 * A link that names nothing is not an error — a scheme that can be pointed at
 * by a person typing it has to be able to arrive with a path that means
 * nothing to the application — so it returns `null` and the caller keeps the
 * page it was on. The name is matched exactly rather than loosely: a link
 * that opened the wrong page would be worse than one that opened none.
 */
export function pageForDeepLink(url: string): string | null {
  // Only this application's own scheme is acted on. The shell only emits its
  // own, but a link is user input and this is the boundary where that matters.
  const text = String(url ?? "");
  if (!text.startsWith("zroutery://")) return null;
  const rest = text.slice("zroutery://".length);
  const host = rest.split(/[/?#]/, 1)[0]?.toLowerCase() ?? "";
  return host.length > 0 ? host : null;
}

/**
 * Which gateway command the *current* state calls for.
 *
 * Reading this from a rendered snapshot misreads the state whenever the
 * gateway was started or stopped elsewhere — a stopped gateway would be
 * "stopped" again instead of started. Callers load the server status first and
 * ask this what to do with it.
 */
export function gatewayAction(status: Pick<ServerStatus, "running">): "start" | "stop" {
  return status.running ? "stop" : "start";
}

/**
 * Readable text for anything thrown across the IPC boundary.
 *
 * Tauri rejects with a string, but a render bug can throw an Error or a plain
 * object, and `String(value)` turns those into `[object Object]`.
 */
export function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  if (value && typeof value === "object") {
    const maybe = value as { message?: unknown; error?: unknown };
    if (typeof maybe.message === "string") return maybe.message;
    if (typeof maybe.error === "string") return maybe.error;
    try {
      return JSON.stringify(value);
    } catch {
      return "unknown error";
    }
  }
  return String(value ?? "unknown error");
}

/**
 * Money for humans: enough decimals to see a single cheap request, not so many
 * that a total becomes unreadable.
 */
export function money(currency: string, amount: number): string {
  const digits = Math.abs(amount) > 0 && Math.abs(amount) < 0.01 ? 6 : 2;
  return `${amount.toFixed(digits)} ${currency}`;
}

export function costText(cost: Cost | null): string {
  return cost ? money(cost.currency, cost.amount) : "—";
}

export function totalsText(totals: CostTotals): string {
  const entries = Object.entries(totals);
  if (entries.length === 0) return "—";
  return entries.map(([currency, amount]) => money(currency, amount)).join(" + ");
}

/**
 * The one duration formatter, in three tiers.
 *
 * Under a second the reader is a developer comparing cold starts: raw ms.
 * Under a minute, seconds with two decimals, as the classifier stat line has
 * always read. At a minute and beyond the figure stops being a number to
 * compare and becomes a length of time to sit through — the overview once
 * printed a real request as "267522 ms", and even "267.52 s" is arithmetic
 * before it is information. Minutes (then hours, defensively — a stalled
 * upstream can outlive its timeout) read as waiting reads.
 *
 * Unit symbols stay symbols rather than translated words: `ms`/`s`/`m` are
 * data labels like `USD`, and every locale this app ships already reads them.
 */
export function ms(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(2)} s`;
  const total = Math.round(value / 1000);
  if (total < 3600) {
    return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
  }
  return `${Math.floor(total / 3600)}h ${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}m`;
}

/**
 * Generation speed in tokens per second, or `null` when the record cannot say
 * it honestly. Mirrors cc-switch's routing-side formula (output ÷ the window
 * between first token and completion) including both of its honesty gates;
 * a record that fails any gate has no speed rather than a wrong one, so the
 * caller renders nothing instead of a misleading figure.
 *
 * The four gates, each against a specific lie:
 *
 * 1. `stream` — a non-streaming response never reports a first-token time, so
 *    there is no generation window to measure. No speed, not 0.
 * 2. `ttft_ms != null` — without the first-token timestamp the window has no
 *    start; this is the import-source case (session logs that never timed the
 *    first token) and the same answer as gate 1: null, not an estimate.
 * 3. generation window ≥ 100 ms — defends against the transport-burst fake
 *    speed: a relay that buffers and then emits the whole answer at once (or a
 *    short reply that lands in one network packet) divides real output by a
 *    window that measured transfer, not generation.
 * 4. output ≥ 100 tokens — the same burst artifact from the reply side: on a
 *    short reply the first-token wait dominates and the figure reads as
 *    transmission speed, not generation speed.
 *
 * Reads the final-attempt `usage`, like every other row-level figure; the
 * aggregates that prefer `accounting.observed_usage` live elsewhere.
 */
export function tps(record: RequestRecord): number | null {
  if (!record.stream) return null;
  if (record.ttft_ms === null) return null;
  if (record.latency_ms - record.ttft_ms < 100) return null;
  if (record.usage.output_tokens < 100) return null;
  return record.usage.output_tokens / ((record.latency_ms - record.ttft_ms) / 1000);
}

/**
 * A count as the short figure a KPI row or a chart axis carries: 950, 12.3k,
 * 4.5M, 1.4B.
 *
 * Moved here from the usage charts, which had the only copy: the KPI row above
 * the charts abbreviates the very totals the charts draw, and two spellings of
 * one figure on one screen is how a reader ends up doing arithmetic between
 * them. The underlying number is kept exactly — only the label rounds, and
 * only to one decimal — and the full figure belongs in the element's `title`
 * next to it. (`contextText` is the token-budget spelling of the same idea,
 * with capital units; these lowercase forms stay with the axes they came
 * from.)
 */
export function compactCount(value: number): string {
  const trim = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  if (value < 1_000) return String(Math.round(value));
  if (value < 1_000_000) return `${trim(value / 1_000)}k`;
  if (value < 1_000_000_000) return `${trim(value / 1_000_000)}M`;
  return `${trim(value / 1_000_000_000)}B`;
}

export function emptyPricing(currency = "USD"): Pricing {
  return {
    currency,
    input_per_mtok: 0,
    output_per_mtok: 0,
    cache_read_per_mtok: null,
    cache_write_per_mtok: null,
  };
}

/**
 * A new model entry, mirroring `ModelEntry::for_upstream` in the core.
 *
 * The two constructors — the models page and the provider catalogue — used to
 * carry their own copy of this literal, and the copies had already drifted
 * (`max_output` and `context_window` from a catalogue were dropped by both).
 * One constructor is the reason the next field cannot be forgotten in one of
 * them.
 */
/**
 * A new model entry, mirroring `ModelEntry::for_upstream` in the core.
 *
 * The two constructors — the models page and the provider catalogue — used to
 * carry their own copy of this literal, and the copies had already drifted
 * (`max_output` and `context_window` from a catalogue were dropped by both).
 * One constructor is the reason the next field cannot be forgotten in one of
 * them.
 */
export function emptyModel(
  provider_id: string,
  upstream_model: string,
  overrides: Partial<ModelEntry> = {},
): ModelEntry {
  return {
    provider_id,
    upstream_model,
    tier: null,
    priority: 0,
    weight: 1,
    enabled: true,
    capabilities: {
      vision: false,
      tools: true,
      thinking: false,
      structured_output: false,
      audio: false,
      video: false,
      files: false,
    },
    display_name: null,
    aliases: [],
    max_output_tokens: null,
    context_window: null,
    breaker_failure_threshold: null,
    breaker_cooldown_secs: null,
    effort_levels: [],
    pricing: null,
    ...overrides,
  };
}

/**
 * A new provider, mirroring `ProviderConfig::new` in the core.
 *
 * The per-kind defaults are the ones the backend's own constructor applies:
 * an Anthropic provider presents Claude Code, an OpenCode provider presents the
 * CLI (the config refuses any other profile), a decision endpoint presents
 * nothing because its request is not a chat.
 */
export function emptyProvider(
  id: string,
  name: string,
  kind: ProviderKind,
  base_url: string,
  overrides: Partial<Provider> = {},
): Provider {
  const profile: ProviderClientProfile =
    kind === "anthropic"
      ? "claude_code"
      : kind === "opencode_zen_free" || kind === "opencode_console"
        ? "opencode_cli"
        : kind === "decision"
          ? "native"
          : "auto";
  return {
    id,
    name,
    kind,
    base_url,
    key_ref: `provider:${id}`,
    extra_headers: {},
    client_profile: profile,
    bearer_auth: false,
    enabled: true,
    timeout_secs: 600,
    connect_timeout_secs: 15,
    bypass_proxy: null,
    anthropic_version: null,
    api_surface: "chat",
    quirks: {
      use_max_completion_tokens: false,
      drop_temperature: false,
      drop_top_p: false,
      drop_stop: false,
      stream_usage: true,
      system_as_developer: false,
      send_reasoning_effort: false,
      portable_history: false,
    },
    repair: {},
    balance: { preset: "none", custom: null },
    decision: { path: "/v1/systemone", threshold: 0.85 },
    accounts: [],
    ...overrides,
  };
}

/** The free Jev decision model OpenCode Zen serves without a credential. */
export const ZEN_JEV_BASE_URL = "https://opencode.ai/inference/systemone";
const ZEN_JEV_LEGACY_BASE_URL = "https://opencode.ai/zen";
export const ZEN_JEV_PATH = "/v1/systemone";
export const ZEN_JEV_MODEL = "jev-1.13-free";
export const ZEN_JEV_PROVIDER_ID = "opencode-zen-jev";
/**
 * The confidence the Auto review acts on for this preset.
 *
 * 0.6 is the value openchamber measured on 31 mixed permission samples (28
 * correct, every miss on the safe side). The decision provider's own default is
 * stricter; the preset is the one place where a measured value is better than a
 * policy number.
 */
export const ZEN_JEV_THRESHOLD = 0.6;

/** Whether `provider` is the anonymous Zen Jev endpoint, whatever its id. */
export function isZenJevProvider(provider: Provider): boolean {
  return (
    provider.kind === "decision" &&
    [ZEN_JEV_BASE_URL, ZEN_JEV_LEGACY_BASE_URL].includes(provider.base_url.trim().replace(/\/+$/, "")) &&
    provider.decision.path.trim() === ZEN_JEV_PATH
  );
}

/**
 * Add the free Zen Jev decision model and put it first in the Auto review pool.
 *
 * One mutation for three facts that only make sense together: the provider that
 * answers the typed question, the model that names it, and the pool member that
 * reaches it. Returns `null` when the candidate is already there, which is what
 * makes the button idempotent.
 *
 * The provider is matched by signature, not by id: a provider the operator
 * already made for this endpoint is reused, and an id collision with a
 * different provider gets a suffix instead of being overwritten. Priorities are
 * shifted so Jev is asked first while the existing order is preserved — a
 * preset that lands last would be a decision model the Auto review never asks.
 */
export function applyZenJevPreset(cfg: AppConfig): AppConfig | null {
  const next = structuredClone(cfg);
  let provider = next.providers.find(isZenJevProvider);
  let migrated = false;
  if (provider && provider.base_url.trim().replace(/\/+$/, "") === ZEN_JEV_LEGACY_BASE_URL) {
    provider.base_url = ZEN_JEV_BASE_URL;
    migrated = true;
  }
  if (!provider) {
    let id = ZEN_JEV_PROVIDER_ID;
    for (let n = 2; next.providers.some((p) => p.id === id); n += 1) {
      id = `${ZEN_JEV_PROVIDER_ID}-${n}`;
    }
    provider = emptyProvider(id, "OpenCode Zen · Jev (free)", "decision", ZEN_JEV_BASE_URL, {
      key_ref: "",
      extra_headers: { "x-opencode-client": "zroutery" },
      timeout_secs: 15,
      connect_timeout_secs: 10,
      decision: { path: ZEN_JEV_PATH, threshold: ZEN_JEV_THRESHOLD },
    });
    next.providers.push(provider);
  }
  const providerId = provider.id;

  let model = next.models.find(
    (m) => m.provider_id === providerId && m.upstream_model === ZEN_JEV_MODEL,
  );
  if (!model) {
    model = emptyModel(providerId, ZEN_JEV_MODEL);
    next.models.push(model);
  }
  const modelId = previewId(providerId, ZEN_JEV_MODEL);
  const names = new Set([modelId, ...model.aliases]);
  if (next.classifier.candidates.some((c) => names.has(c.model))) return migrated ? next : null;

  next.classifier.candidates = next.classifier.candidates.map((c) => ({
    ...c,
    priority: c.priority + CANDIDATE_PRIORITY_STEP,
  }));
  next.classifier.candidates.push({
    model: modelId,
    priority: CANDIDATE_PRIORITY_STEP,
    enabled: true,
  });
  next.classifier.enabled = true;
  return next;
}

export function defaultProbe(): BalanceProbe {
  return {
    path: "/user/balance",
    remaining_pointer: "/balance",
    total_pointer: null,
    used_pointer: null,
    currency_pointer: null,
    currency: null,
  };
}

/** The virtual model id a tier is exposed as. */
export function virtualId(tier: ModelTier, style: NamingStyle = "internal"): string {
  const map: Record<NamingStyle, Record<ModelTier, string>> = {
    internal: { fast: "fast-class", standard: "standard-class", reasoning: "reasoning-class", frontier: "frontier-class" },
    anthropic: { fast: "haiku-class", standard: "sonnet-class", reasoning: "opus-class", frontier: "fable-class" },
    openai: { fast: "luna-class", standard: "terra-class", reasoning: "sol-class", frontier: "astra-class" },
  };
  return map[style][tier];
}

/**
 * The tier in words, for prose that is describing a model rather than routing
 * it.
 *
 * `virtualId` is the name a client asks for and has to stay exactly as
 * configured; this is the readable label, so a row can say which tier a model
 * belongs to without printing `standard-class` or a bare enum value.
 *
 * The translator is typed by parameter rather than taken as a dependency,
 * because the dictionary's key union lives in i18n and this file is what it
 * describes. The import is type-only and erased, so there is no cycle at
 * runtime.
 */
export function tierName(
  tier: ModelTier,
  t: (key: TKey, params?: Record<string, string | number>) => string,
): string {
  return t(`tier.name.${tier}` as TKey);
}

/** A configured model together with the id the backend exposes it as. */
export interface ModelRow {
  model: ModelEntry;
  id: string;
  /** Index into `config.models`, used when editing. */
  index: number;
}

/** Display only. Identity, search, edit and upstream values keep stable keys. */
export function modelName(model: Pick<ModelEntry, "display_name" | "upstream_model">): string {
  return model.display_name?.trim() || model.upstream_model;
}

export function modelRows(snapshot: Snapshot): ModelRow[] {
  return snapshot.config.models.map((model, index) => ({
    model,
    id: snapshot.exposed_ids[index] ?? `${model.provider_id}-${model.upstream_model}`,
    index,
  }));
}

/** Members of a tier in the order the router would try them. */
export function tierMembers(
  rows: ModelRow[],
  providers: Provider[],
  tier: ModelTier,
): ModelRow[] {
  return rows
    .filter((r) => r.model.tier === tier && r.model.enabled)
    .filter((r) => providers.find((p) => p.id === r.model.provider_id)?.enabled)
    .sort((a, b) => a.model.priority - b.model.priority || a.id.localeCompare(b.id));
}
/** @deprecated Use tierMembers. */
export const classMembers = tierMembers;

/**
 * Rewrite a tier's priorities from a drag order.
 *
 * The pool order IS the priority order — `tierMembers` sorts by it, and the
 * router's Priority strategy reads the same numbers back (selection falls back
 * to by_priority wherever an election has not spoken) — so a drag is a
 * renumber, not an array move. The order is renumbered 10, 20, 30…: the gaps
 * leave room for a hand-set priority later, and only entries the pool named
 * are touched, so a disabled model keeps its number and re-enters wherever it
 * left.
 *
 * Returns null instead of guessing when the order no longer matches the
 * config: a model removed or re-tiered between the drag and the save must not
 * silently reorder its neighbours around a ghost.
 */
export function applyTierOrder(
  models: ModelEntry[],
  tier: ModelTier,
  order: readonly { provider_id: string; upstream_model: string }[],
): ModelEntry[] | null {
  const tierKeys = new Set(
    models
      .filter((m) => m.tier === tier)
      .map((m) => `${m.provider_id}\n${m.upstream_model}`),
  );
  const priorities = new Map<string, number>();
  for (const [index, entry] of order.entries()) {
    const key = `${entry.provider_id}\n${entry.upstream_model}`;
    if (!tierKeys.has(key) || priorities.has(key)) return null;
    priorities.set(key, (index + 1) * 10);
  }
  return models.map((m) => {
    const priority =
      m.tier === tier ? priorities.get(`${m.provider_id}\n${m.upstream_model}`) : undefined;
    return priority === undefined ? m : { ...m, priority };
  });
}

/**
 * Preview of the id a model will get. Display only: the backend derives the real
 * one, and `Snapshot.exposed_ids` is what gets rendered afterwards.
 */
export function previewId(providerId: string, upstreamModel: string): string {
  return `${providerId.trim()}-${upstreamModel.trim()}`.replace(/[^A-Za-z0-9._-]/g, "-");
}

/**
 * A token count as the short form a catalogue and a drawer use: `1M`, `200K`.
 *
 * The underlying number is kept exactly; only the label rounds, and only to one
 * decimal, so 1,048,576 still reads as `1M` and 1,500,000 as `1.5M`.
 */
export function contextText(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined) return "—";
  const short = (value: number, unit: number, suffix: string) => {
    const scaled = value / unit;
    const rounded = Number.isInteger(scaled) ? scaled : Number(scaled.toFixed(1));
    return `${rounded}${suffix}`;
  };
  if (tokens >= 1_000_000) return short(tokens, 1_000_000, "M");
  if (tokens >= 1_000) return short(tokens, 1_000, "K");
  return String(tokens);
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "provider"
  );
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
