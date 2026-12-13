import { previewId } from "./models";
import type { TKey } from "../i18n";

import type { AppConfig, BalanceProbe, ClassifierCandidate, Cost, CostTotals, ModelEntry, ModelTier, NamingStyle, Pricing, Provider, ProviderClientProfile, ProviderKind, RequestKind, RequestRecord, ServerStatus } from "./types";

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
