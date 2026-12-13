import type {
  ImportClearScope,
  ImportedHistoryFact,
  ImportedHistoryQuery,
  ImportedUsageTotals,
  ImportedUsageView,
  UsageHistorySourceOffer,
  UsageImportOutcome,
  UsageImportPreview,
  UsageImportRange,
} from "../../src/api";
import type { MockHandlers } from "../../mock-runtime";

interface PreparedImport {
  preview: UsageImportPreview;
  facts: ImportedHistoryFact[] | null;
  base_revision: number;
}
interface ImportState {
  revision: number;
  facts: ImportedHistoryFact[];
  pending: Record<string, PreparedImport>;
  cancelled: string[];
  reports: Record<string, { fingerprint: string; outcome: UsageImportOutcome }>;
}

/** Private adapters only; the four IPC argument and response shapes stay unchanged. */
export interface UsageImportMockContext {
  now?: () => number;
  /** Decide cancellation first; call the supplier only when saving. */
  saveArchive?: (archive: () => string) => string | null | Promise<string | null>;
}

const STORE_KEY = "zroutery-mock-imported-facts";
const copy = <T>(value: T): T => structuredClone(value);
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;
const storedState = sessionStorage.getItem(STORE_KEY);
let state: ImportState = JSON.parse(storedState ?? "null") ?? {
  revision: 0, facts: [], pending: {}, cancelled: [], reports: {},
};
function publish(next: ImportState): void {
  sessionStorage.setItem(STORE_KEY, JSON.stringify(next));
  state = next;
}
function object(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid imported history object");
  }
}
function strings(value: object, names: string[]): void {
  for (const key of names) {
    const item = (value as Record<string, unknown>)[key];
    if (item != null && typeof item !== "string") throw new Error(`invalid imported history ${key}`);
  }
}
function requiredArgument(args: object, key: string, command: string): void {
  object(args);
  if (!Object.hasOwn(args, key) || (args as Record<string, unknown>)[key] === undefined) {
    throw new Error(`command ${command} missing required key ${key}`);
  }
}
interface ImportInstant { seconds: number; nanoseconds: number }
const compareInstant = (left: ImportInstant, right: ImportInstant) =>
  left.seconds < right.seconds ? -1 : left.seconds > right.seconds ? 1 :
    left.nanoseconds < right.nanoseconds ? -1 : left.nanoseconds > right.nanoseconds ? 1 : 0;
const millisecondInstant = (value: number): ImportInstant => ({
  seconds: Math.floor(value / 1_000), nanoseconds: ((value % 1_000 + 1_000) % 1_000) * 1_000_000,
});

// chrono 0.4.45: datetime/serde.rs::DateTimeVisitor, format/parse.rs::parse_rfc3339_relaxed,
// format/scan.rs::nanosecond and format/parsed.rs::to_naive_time. Keep the UTC
// second and fractional field separate (including chrono's leap-second field).
function bound(value: string | null | undefined): ImportInstant | null {
  if (value == null) return null;
  const parts = typeof value === "string" && /^\s*([+-]\d+|\d{1,4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})[Tt ]\s*(\d{1,2})\s*:\s*(\d{1,2})\s*:\s*(\d{1,2})(?:\.(\d+))?\s*(Z|UTC|[+\-−]\d{2}[:\s]*\d{2})\s*$/i.exec(value);
  if (!parts) {
    throw new Error("invalid imported history timestamp");
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = "", zone] = parts;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const offset = /^[+\-−](\d{2})[:\s]*(\d{2})$/.exec(zone);
  const offsetHours = offset ? Number(offset[1]) : 0, offsetMinutes = offset ? Number(offset[2]) : 0;
  if (year < -262_143 || year > 262_142 || month < 1 || month > 12 || day < 1 || day > 31 ||
    hour > 23 || minute > 59 || second > 60 || offsetHours > 23 || offsetMinutes > 59) {
    throw new Error("invalid imported history timestamp");
  }
  // Date supplies only the Gregorian calendar's integral second, never parses
  // the input or rounds its fractional digits. setUTCFullYear preserves years 0..99.
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, Math.min(second, 59), 0);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    throw new Error("invalid imported history timestamp");
  }
  const offsetSeconds = (offsetHours * 3_600 + offsetMinutes * 60) * (zone[0] === "+" ? 1 : -1);
  const seconds = calendar.getTime() / 1_000 - offsetSeconds;
  const utcYear = new Date(seconds * 1_000).getUTCFullYear();
  if (utcYear < -262_143 || utcYear > 262_142) throw new Error("invalid imported history timestamp");
  return { seconds, nanoseconds: Number(fraction.slice(0, 9).padEnd(9, "0")) + (second === 60 ? 1_000_000_000 : 0) };
}
function range(value: UsageImportRange, validate = true): [ImportInstant | null, ImportInstant | null] {
  object(value);
  const from = bound(value.from), until = bound(value.until);
  if (validate && from !== null && until !== null && compareInstant(from, until) >= 0) {
    throw new Error("an import window must end after it starts");
  }
  return [from, until];
}
/** Wire range fields only; extra input values never enter a preview or storage. */
function projectImportRange(value: UsageImportRange): UsageImportRange {
  object(value);
  const projected: UsageImportRange = {};
  for (const key of ["from", "until"] as const) {
    if (Object.hasOwn(value, key) && value[key] !== undefined) {
      bound(value[key]);
      projected[key] = value[key];
    }
  }
  range(projected);
  return projected;
}

// Sanitize existing previews before any read or subsequent publication. Legacy
// previews still require a fresh preview because their facts were not saved.
let migrated = false;
const legacyState = storedState === null ? sessionStorage.getItem("zroutery-mock-imports") : null;
if (legacyState !== null) {
  for (const [id, preview] of JSON.parse(legacyState)) {
    Object.defineProperty(state.pending, id, {
      value: { preview: { ...preview, range: projectImportRange(preview.range ?? {}) }, facts: null, base_revision: 0 },
      enumerable: true, writable: true, configurable: true,
    });
  }
  migrated = true;
}
for (const pending of Object.values(state.pending)) {
  const projected = projectImportRange(pending.preview.range ?? {});
  if (JSON.stringify(projected) !== JSON.stringify(pending.preview.range)) migrated = true;
  pending.preview.range = projected;
}
if (migrated) publish(state);
// Drop the superseded mock preview container only after primary storage succeeds.
if (sessionStorage.getItem("zroutery-mock-imports") !== null) sessionStorage.removeItem("zroutery-mock-imports");
const localDay = (at: Date) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/** Invented accounting metadata, never a source database, account or request body. */
function syntheticImportedFacts(source: string, instance: string, now: number): ImportedHistoryFact[] {
  const day = (offset: number, midnight = false) => {
    const at = new Date(now);
    // Request instants are fixed in UTC; day totals keep their local midnight.
    if (midnight) {
      at.setDate(at.getDate() - offset);
      at.setHours(0, 0, 0, 0);
    } else {
      at.setUTCDate(at.getUTCDate() - offset);
      at.setUTCHours(12, 0, 0, 0);
    }
    return { at: at.toISOString(), day: localDay(at) };
  };
  const base: ImportedHistoryFact = {
    source, instance, entity_id: "request-a", revision: "", granularity: "request",
    ...day(4), client: "claude", provider_id: "synthetic-provider", model: "synthetic-model",
    request_model: null, pricing_model: null,
    tokens: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 30, cache_write_tokens: 10, reasoning_tokens: 5 },
    input_semantics: "total", cost: { currency: "USD", amount: 0.25 },
    reported_cost: { currency: "USD", amount: 0.25 }, priced: true,
    latency_ms: 40, ttft_ms: null, status: 200, ok: true, streaming: false,
    requests: 1, failures: 0, data_source: "proxy", duplicate: "none",
    duplicate_of: null, multiplier: null, error: null,
  };
  const unpriced = { ...base, entity_id: "request-c", ...day(2), cost: null,
    reported_cost: null, priced: false, status: null, ok: null, data_source: "session_log" };
  if (source === "claudecode") {
    return [unpriced, { ...copy(unpriced), entity_id: "request-a", ...day(4) }];
  }
  return [base, {
    ...copy(base), entity_id: "request-b", client: "codex", status: 500, ok: false,
    failures: 1, cost: { currency: "CNY", amount: 1.25 },
    reported_cost: { currency: "CNY", amount: 1.25 }, error: "synthetic source failure",
  }, unpriced, {
    ...copy(base), entity_id: "suspected-a", duplicate: "suspected",
    duplicate_of: "request-a", data_source: "session_log",
  }, {
    ...copy(base), entity_id: "day-total", granularity: "day", ...day(6, true),
    requests: 7, failures: 2, status: null, ok: null,
    tokens: { input_tokens: 700, output_tokens: 140, cache_read_tokens: 210, cache_write_tokens: 70, reasoning_tokens: 35 },
    cost: { currency: "USD", amount: 1.75 }, reported_cost: { currency: "USD", amount: 1.75 },
  }];
}

function validateQuery(query: ImportedHistoryQuery, exporting = false, validateRange = true): [ImportInstant | null, ImportInstant | null] {
  object(query);
  strings(query, ["source", "instance", "client", "provider_id", "model", "currency", "data_source"]);
  const bounds = range(query, validateRange);
  for (const key of ["page", "page_size"] as const) {
    const value = query[key];
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff)) {
      throw new Error(`invalid imported history ${key}`);
    }
  }
  if (query.expected_revision != null && !Number.isSafeInteger(query.expected_revision)) {
    throw new Error("invalid imported history revision");
  }
  if (query.granularity != null && !["request", "day"].includes(query.granularity)) throw new Error("invalid imported granularity");
  if (query.duplicate != null && !["none", "suspected"].includes(query.duplicate)) throw new Error("invalid imported duplicate");
  if (query.priced != null && typeof query.priced !== "boolean") throw new Error("invalid imported pricing filter");
  if (!exporting && query.expected_revision != null) {
    if (query.expected_revision < 0) throw new Error("expected revision cannot be negative");
    if (query.expected_revision !== state.revision) throw new Error("imported history changed; refresh from the first page");
  }
  return bounds;
}
function select(query: ImportedHistoryQuery, exporting = false): ImportedHistoryFact[] {
  const [from, until] = validateQuery(query, exporting);
  return state.facts.filter((fact) => {
    const at = bound(fact.at)!;
    return ["source", "instance", "client", "provider_id", "model", "granularity", "duplicate", "priced"]
      .every((key) => query[key as keyof ImportedHistoryQuery] == null ||
        query[key as keyof ImportedHistoryQuery] === fact[key as keyof ImportedHistoryFact]) &&
      (!query.currency || fact.cost?.currency === query.currency) &&
      (!query.data_source || fact.data_source === query.data_source) &&
      (from === null || compareInstant(at, from) >= 0) && (until === null || compareInstant(at, until) < 0);
  }).sort((a, b) => {
    const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    return compareInstant(bound(a.at)!, bound(b.at)!) * (exporting ? 1 : -1) ||
      compare(a.source, b.source) || compare(a.instance, b.instance) ||
      compare(a.entity_id, b.entity_id) * (exporting ? 1 : -1);
  });
}
function archive(query: ImportedHistoryQuery | null | undefined): string {
  return JSON.stringify({ schema_version: 1, revision: state.revision,
    records: select(query ?? {}, true).map((fact) => ({ ...fact, error: null })) }, null, 2);
}
const emptyTotals = (): ImportedUsageTotals => ({ requests: 0, failures: 0,
  input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
  unpriced_requests: 0, suspected_requests: 0, aggregate_requests: 0, cost: {} });
function totals(facts: ImportedHistoryFact[]): ImportedUsageTotals {
  const value = emptyTotals();
  for (const fact of facts) {
    if (fact.duplicate === "suspected") { value.suspected_requests += fact.requests; continue; }
    value.requests += fact.requests;
    value.failures += fact.failures;
    for (const key of ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"] as const) value[key] += fact.tokens[key];
    if (!fact.priced) value.unpriced_requests += fact.requests;
    if (fact.granularity === "day") value.aggregate_requests += fact.requests;
    if (fact.cost) value.cost[fact.cost.currency] = (value.cost[fact.cost.currency] ?? 0) + fact.cost.amount;
  }
  return value;
}
function clear(scope: ImportClearScope): number {
  object(scope);
  strings(scope, ["source", "instance", "client"]);
  const matches = (fact: { source: string; instance: string; client?: string | null }) =>
    (!scope.source || fact.source === scope.source) && (!scope.instance || fact.instance === scope.instance) &&
    (!scope.client || fact.client === scope.client);
  const next = copy(state);
  next.facts = next.facts.filter((fact) => !matches(fact));
  const removed = state.facts.length - next.facts.length;
  next.revision += removed;
  if (!scope.client) {
    for (const [id, pending] of Object.entries(next.pending)) {
      if (matches(pending.preview)) { next.cancelled.push(id); delete next.pending[id]; }
    }
  }
  publish(next);
  return removed;
}

/** One owner for publication, queries, clearing, totals and portable mock exports. */
export function createUsageImportHandlers(context: UsageImportMockContext = {}): MockHandlers {
  return {
    discover_usage_history_sources: (): UsageHistorySourceOffer[] => [
      { source: "ccswitch", label: "CC Switch", path: "C:\\Users\\operator\\.cc-switch\\cc-switch.db", recent: true },
      { source: "claudecode", label: "Claude Code", path: "C:\\Users\\operator\\.claude\\projects", recent: false },
    ],
    pick_usage_history_source: (args: { kind?: string } = {}) => args.kind === "folder"
      ? "C:\\Users\\operator\\.claude\\projects" : "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
    preview_usage_history_import: (args: { path: string; instance?: string | null; runId: string; range?: UsageImportRange | null }): UsageImportPreview => {
      if (typeof args.path !== "string" || typeof args.runId !== "string" || !args.runId.trim()) throw new Error("invalid import source or run id");
      if (own(state.pending, args.runId) || own(state.reports, args.runId)) throw new Error("cannot begin import run (use a new run id)");
      const folder = args.path.endsWith("projects");
      const source = folder ? "claudecode" : "ccswitch";
      const instance = args.instance ?? (folder ? "projects" : "cc-switch");
      if (typeof instance !== "string" || !instance.trim()) throw new Error("an import run needs a source and an instance");
      const window = projectImportRange(args.range ?? {});
      const [from, until] = range(window);
      const facts = syntheticImportedFacts(source, instance, context.now?.() ?? Date.now()).filter((fact) => {
        const at = bound(fact.at)!;
        const end = new Date(`${fact.day}T00:00:00`);
        end.setDate(end.getDate() + 1);
        return (from === null || compareInstant(at, from) >= 0) &&
          (until === null || compareInstant(at, until) < 0 &&
            (fact.granularity !== "day" || compareInstant(millisecondInstant(end.getTime()), until) <= 0));
      });
      const preview: UsageImportPreview = {
        source, instance, source_version: folder ? 0 : 21,
        requests: facts.filter((fact) => fact.granularity === "request").length,
        aggregates: facts.filter((fact) => fact.granularity === "day").length,
        suspected: facts.filter((fact) => fact.duplicate === "suspected").length,
        covered_totals: 0, priced: facts.filter((fact) => fact.priced).length,
        unpriced: facts.filter((fact) => !fact.priced).length,
        failures: facts.reduce((sum, fact) => sum + fact.failures, 0),
        days: [...new Set(facts.map((fact) => fact.day))].sort(), warnings: [],
        run_id: args.runId, fingerprint: `mock-${args.runId}`, range: window,
        cancelled: state.cancelled.includes(args.runId),
      };
      if (!preview.cancelled) {
        const next = copy(state);
        Object.defineProperty(next.pending, args.runId, { value: { preview: copy(preview), facts, base_revision: state.revision }, enumerable: true, writable: true, configurable: true });
        publish(next);
      }
      return copy(preview);
    },
    commit_usage_history_import: (args: { runId: string; fingerprint: string }): UsageImportOutcome => {
      const saved = own(state.reports, args.runId);
      if (saved) {
        if (saved.fingerprint !== args.fingerprint) throw new Error("Import preview is stale");
        return copy(saved.outcome);
      }
      if (state.cancelled.includes(args.runId)) return { inserted: 0, updated: 0, unchanged: 0, revision: state.revision, cancelled: true };
      const pending = own(state.pending, args.runId);
      if (!pending?.facts || pending.preview.fingerprint !== args.fingerprint) throw new Error("Import preview is stale");
      if (pending.base_revision !== state.revision) throw new Error("imported history changed since preview; prepare a new preview");
      const next = copy(state);
      const outcome: UsageImportOutcome = { inserted: 0, updated: 0, unchanged: 0, revision: state.revision, cancelled: false };
      for (const fact of pending.facts) {
        const index = next.facts.findIndex((existing) => existing.source === fact.source && existing.instance === fact.instance && existing.entity_id === fact.entity_id);
        if (index < 0) { next.facts.push(copy(fact)); outcome.inserted++; }
        else if (JSON.stringify(next.facts[index]) === JSON.stringify(fact)) { outcome.unchanged++; continue; }
        else { next.facts[index] = copy(fact); outcome.updated++; }
        next.revision++;
      }
      outcome.revision = next.revision;
      delete next.pending[args.runId];
      Object.defineProperty(next.reports, args.runId, { value: { fingerprint: args.fingerprint, outcome: copy(outcome) }, enumerable: true, writable: true, configurable: true });
      publish(next);
      return outcome;
    },
    pending_usage_history_imports: () => copy(Object.values(state.pending).map((pending) => pending.preview)),
    cancel_usage_history_import: (args: { runId: string }) => {
      if (own(state.reports, args.runId)) return false;
      const next = copy(state);
      if (!next.cancelled.includes(args.runId)) next.cancelled.push(args.runId);
      delete next.pending[args.runId];
      publish(next);
      return true;
    },
    get_imported_usage: (args: { days?: number }): ImportedUsageView => {
      const today = new Date(context.now?.() ?? Date.now());
      const first = new Date(today);
      first.setDate(first.getDate() - Math.min(400, Math.max(1, args.days ?? 1)) + 1);
      first.setHours(0, 0, 0, 0);
      const facts = state.facts.filter((fact) => compareInstant(bound(fact.at)!, millisecondInstant(first.getTime())) >= 0);
      const days = [...new Set(facts.filter((fact) => fact.duplicate === "none" && fact.day <= localDay(today)).map((fact) => fact.day))].sort();
      return {
        totals: totals(facts),
        first_day: state.facts.filter((fact) => fact.duplicate === "none").map((fact) => fact.day).sort()[0] ?? null,
        days: days.map((day) => {
          const { suspected_requests: _suspected, aggregate_requests: _aggregate, ...value } = totals(facts.filter((fact) => fact.day === day));
          return { day, ...value };
        }),
      };
    },
    clear_imported_usage: () => clear({}),
    clear_imported_usage_scoped: (args: { scope: ImportClearScope }) => {
      requiredArgument(args, "scope", "clear_imported_usage_scoped");
      return clear(args.scope);
    },
    query_imported_history: (args: { query: ImportedHistoryQuery }) => {
      requiredArgument(args, "query", "query_imported_history");
      const query = args.query;
      const facts = select(query);
      const size = Math.min(200, Math.max(1, query.page_size ?? 0));
      const page = Math.min(Math.max(1, query.page ?? 0), Math.max(1, Math.ceil(facts.length / size)));
      return { records: copy(facts.slice((page - 1) * size, page * size)), page, page_size: size, total: facts.length, revision: state.revision };
    },
    export_imported_history: (args: { query?: ImportedHistoryQuery | null }) => archive(args.query),
    export_imported_history_file: (args: { query?: ImportedHistoryQuery | null }) => {
      const query = args.query ?? {};
      // Rust deserializes wire fields before the dialog, but checks range order
      // only when constructing the archive after a destination was selected.
      validateQuery(query, true, false);
      const text = () => archive(query);
      if (!context.saveArchive) throw new Error("mock-bridge: imported history file saving is not modeled; use export_imported_history for archive text");
      return context.saveArchive(text);
    },
  };
}
