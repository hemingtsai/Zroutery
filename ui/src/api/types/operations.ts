import type { ClientSetupPreview, ModelCapabilities, ModelTier, Pricing } from "./index";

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

/**
 * A name a plugin declares for one of its contributions, per locale.
 *
 * Mirrors `zroutery_plugin_api::manifest::Localized`: the JSON keys are the
 * locale tags themselves, so the wire keeps `zh-CN`/`zh-TW` rather than a
 * snake_case field.
 */
export interface LocalizedName {
  en: string;
  "zh-CN": string;
  "zh-TW": string;
}

/**
 * One plugin-declared client's takeover reading.
 *
 * Mirrors `src-tauri/src/plugins/clients.rs::PluginClientView`. `state` is a
 * short word (`verified`, `adopted`, `releasing`, `released`) or
 * `error: <reason>`. `plugin_present` is false once the package stops
 * declaring the client: the store and descriptor survive that, so a release
 * stays available.
 */
export interface PluginClientView {
  installation_id: string;
  plugin_id: string;
  contribution_id: string;
  name: LocalizedName;
  config_path: string;
  detected: boolean;
  state: string;
  conflicts: number;
  managed_fields: string[];
  plugin_present: boolean;
}

/**
 * What one plugin-declared client's takeover would change, bound to the
 * config it was computed against.
 *
 * `proposal.fingerprint` must travel back with the apply call: the backend
 * refuses a takeover whose config moved since this preview was taken, so the
 * thing the user approved is provably the thing that gets written. `classes`
 * is the same offered-class shape the native client-menu preview returns.
 */
export interface PluginClientPreview {
  installation_id: string;
  plugin_id: string;
  contribution_id: string;
  proposal: TakeoverProposal;
  config_path: string;
  gateway_url: string;
  classes: ClientSetupPreview["classes"];
}

/** What a plugin client release decided, per field, plus the fresh state. */
export interface PluginClientReleaseView {
  report: ResolutionReport;
  conflicts: FieldConflict[];
  state: string;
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
