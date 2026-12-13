import type {
  ImportedUsageView,
  UsageHistorySourceOffer,
  UsageImportOutcome,
  UsageImportPreview,
} from "../../../api";
import type { MockHandlers } from "../mock-runtime";

/** The external history copy and its preview/commit lifecycle. */
let importedHistory: { requests: number } | null = null;
const pendingImports = new Map<string, UsageImportPreview>(
  JSON.parse(sessionStorage.getItem("zroutery-mock-imports") ?? "[]"),
);
const cancelledImports = new Set<string>();
const importReports = new Map<string, UsageImportOutcome>();
const savePendingImports = () =>
  sessionStorage.setItem("zroutery-mock-imports", JSON.stringify([...pendingImports]));

export function createUsageImportHandlers(): Pick<
  MockHandlers,
  | "discover_usage_history_sources"
  | "pick_usage_history_source"
  | "preview_usage_history_import"
  | "commit_usage_history_import"
  | "pending_usage_history_imports"
  | "cancel_usage_history_import"
  | "get_imported_usage"
  | "clear_imported_usage"
> {
  return {
    discover_usage_history_sources: (): UsageHistorySourceOffer[] => [
      {
        source: "ccswitch",
        label: "CC Switch",
        path: "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
        recent: true,
      },
      {
        source: "claudecode",
        label: "Claude Code",
        path: "C:\\Users\\operator\\.claude\\projects",
        recent: false,
      },
    ],
    pick_usage_history_source: (args: { kind?: string } = {}) =>
      args.kind === "folder"
        ? "C:\\Users\\operator\\.claude\\projects"
        : "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
    /*
     * The preview is deliberately not a clean total: it carries day totals, a
     * suspected duplicate and unpriced rows, so the confirmation screen is
     * exercised against the states that actually need explaining. A folder is a
     * transcripts copy, and transcripts carry no price and no failures.
     */
    preview_usage_history_import: (args: {
      path?: string;
      instance?: string | null;
      runId: string;
      range?: { from?: string | null; until?: string | null };
    }): UsageImportPreview => {
      const folder = (args.path ?? "").endsWith("projects");
      const preview: UsageImportPreview = {
        source: folder ? "claudecode" : "ccswitch",
        instance: args.instance ?? (folder ? "projects" : "cc-switch"),
        source_version: folder ? 0 : 21,
        requests: folder ? 86 : 412,
        aggregates: folder ? 0 : 7,
        suspected: folder ? 0 : 3,
        covered_totals: folder ? 0 : 12,
        priced: folder ? 0 : 398,
        unpriced: folder ? 86 : 14,
        failures: folder ? 0 : 6,
        days: [],
        warnings: [],
        run_id: args.runId,
        fingerprint: `mock-${args.runId}`,
        range: args.range ?? {},
        cancelled: cancelledImports.has(args.runId),
      };
      if (!preview.cancelled) {
        pendingImports.set(args.runId, preview);
        savePendingImports();
      }
      return preview;
    },
    commit_usage_history_import: (args: { runId: string; fingerprint: string }): UsageImportOutcome => {
      const saved = importReports.get(args.runId);
      if (saved) return saved;
      if (cancelledImports.has(args.runId)) {
        return { inserted: 0, updated: 0, unchanged: 0, revision: 0, cancelled: true };
      }
      const preview = pendingImports.get(args.runId);
      if (!preview || preview.fingerprint !== args.fingerprint) throw new Error("Import preview is stale");
      importedHistory = { requests: preview.requests + preview.aggregates - preview.suspected };
      const outcome = {
        inserted: preview.requests + preview.aggregates,
        updated: 0, unchanged: 0, revision: 419, cancelled: false,
      };
      pendingImports.delete(args.runId);
      savePendingImports();
      importReports.set(args.runId, outcome);
      return outcome;
    },
    pending_usage_history_imports: () => [...pendingImports.values()],
    get_imported_usage: (): ImportedUsageView =>
      importedHistory === null
        ? {
            totals: {
              requests: 0,
              failures: 0,
              input_tokens: 0,
              output_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              unpriced_requests: 0,
              suspected_requests: 0,
              aggregate_requests: 0,
              cost: {},
            },
            first_day: null,
            days: [],
          }
        : {
            totals: {
              requests: importedHistory.requests,
              failures: 6,
              input_tokens: 1_284_000,
              output_tokens: 96_400,
              cache_read_tokens: 812_000,
              cache_write_tokens: 24_000,
              unpriced_requests: 14,
              suspected_requests: 3,
              aggregate_requests: 7,
              cost: { USD: 12.75 },
            },
            first_day: "2025-10-31",
            /*
             * Two days, oldest first, summing to the totals above. The page
             * reads the first as the period's start: imported history extends
             * further back than this device's own ledger, and the lede has to say so.
             */
            days: [
              {
                day: "2025-10-31",
                requests: 208,
                failures: 3,
                cache_read_tokens: 401_000,
                cache_write_tokens: 12_000,
                input_tokens: 612_000,
                output_tokens: 48_200,
                unpriced_requests: 7,
                cost: { USD: 6.4 },
              },
              {
                day: "2025-11-01",
                requests: 208,
                failures: 3,
                cache_read_tokens: 411_000,
                cache_write_tokens: 12_000,
                input_tokens: 672_000,
                output_tokens: 48_200,
                unpriced_requests: 7,
                cost: { USD: 6.35 },
              },
            ],
          },
    cancel_usage_history_import: (args: { runId: string }) => {
      if (importReports.has(args.runId)) return false;
      cancelledImports.add(args.runId);
      pendingImports.delete(args.runId);
      savePendingImports();
      return true;
    },
    clear_imported_usage: () => {
      importedHistory = null;
      for (const id of pendingImports.keys()) cancelledImports.add(id);
      pendingImports.clear();
      savePendingImports();
      return 419;
    },
  };
}
