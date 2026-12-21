import type { PluginManifestV1, PermissionRequest, ThemeV1, UiNode } from "../../../../docs/development/plugin-api-v1";

import type { Account } from "./index";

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

/** The two presentations of the interface: simple filters, geek shows all. */
export type UiMode = "simple" | "geek";

/** Light, dark, or whatever the operating system reports. */
export type ThemePreference = "system" | "light" | "dark";

/**
 * Interface presentation preferences.
 *
 * Every field is optional: an absent field means the operator never stored a
 * choice, which is how the dashboard tells "never chosen" from "chosen the
 * default" while it migrates its pre-configuration storage once. The gateway
 * never reads this section.
 */
export interface AppearanceConfig {
  mode?: UiMode | null;
  theme?: ThemePreference | null;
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

/** Each omitted protocol inherits the provider's base_url. */
export interface ProviderUpstreamUrls {
  openai_chat_completions?: string;
  openai_responses?: string;
  anthropic_messages?: string;
}

export interface Provider {
  /** Projection-only provenance. Never saved as a native provider copy. */
  plugin_origin?: { installation_id: string; contribution_id: string; package_digest: string };
  id: string;
  name: string;
  kind: ProviderKind;
  base_url: string;
  upstream_urls?: ProviderUpstreamUrls;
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
   * protocol. `chat` is the default. `responses` selects the Responses URL,
   * encoder and stream parser together.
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
  /** Interface presentation preferences; absent when none was ever stored. */
  appearance?: AppearanceConfig;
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
