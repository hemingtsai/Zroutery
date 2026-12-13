import type { AccountingStatus, CostTotals, ModelCapabilities, ModelHealth, ModelTier, RequestRecord, RoutingStrategy, StatsSummary, TakeoverAgent, TakeoverProposal } from "./index";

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
