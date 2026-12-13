import type { MockHandlers } from "../../mock-runtime";
import type { RequestRecord, UsageHistoryPage, UsageHistoryQuery } from "../../src/api";

/** Activity's local query and legacy archive fixtures; record/config ownership stays in the bridge. */
export function createLocalHistoryHandlers(
  recent: () => RequestRecord[],
  snapshot: () => unknown,
  now: number,
): MockHandlers {
  return {
    query_usage_history: async (args: { query?: UsageHistoryQuery }): Promise<UsageHistoryPage> => {
      const query = args.query ?? {};
      const revision = 1;
      const parseBound = (name: "from" | "until", value: string | null | undefined) => {
        if (value == null) return null;
        const parsed = Date.parse(value);
        if (!Number.isFinite(parsed)) throw new Error(`invalid usage history ${name} timestamp`);
        return parsed;
      };
      const from = parseBound("from", query.from);
      const until = parseBound("until", query.until);
      if (from !== null && until !== null && from >= until) {
        throw new Error("history start must precede its exclusive end");
      }
      for (const value of [query.client_id, query.provider_id, query.model_id]) {
        if (value != null && new TextEncoder().encode(value).byteLength > 512) {
          throw new Error("history filter exceeds 512 bytes");
        }
      }
      if (query.expected_revision != null && query.expected_revision < 0) {
        throw new Error("history revision cannot be negative");
      }
      if (query.expected_revision != null && query.expected_revision !== revision) {
        throw new Error("usage history changed; refresh from the first page");
      }
      const records = recent()
        .filter((record) => {
          const at = Date.parse(record.at);
          return (
            (query.client_id == null || record.client?.client_id === query.client_id) &&
            (query.provider_id == null || record.provider_id === query.provider_id) &&
            (query.model_id == null || record.resolved_model === query.model_id) &&
            (!query.failures_only || !record.ok) &&
            (from === null || at >= from) &&
            (until === null || at < until)
          );
        })
        .sort((left, right) => {
          const byTime = right.at.localeCompare(left.at);
          return byTime !== 0 ? byTime : right.id.localeCompare(left.id);
        });
      const pageSize = Math.min(200, Math.max(1, Math.trunc(query.page_size ?? 50)));
      const lastPage = Math.max(1, Math.ceil(records.length / pageSize));
      const requestedPage = Math.max(1, Math.trunc(query.page ?? 1));
      const page = Math.min(requestedPage, lastPage);
      const offset = (page - 1) * pageSize;
      return {
        records: records.slice(offset, offset + pageSize),
        page,
        page_size: pageSize,
        total: records.length,
        revision,
      };
    },
    // Preserve the existing mock archive bytes. Native archives instead use
    // schema_version; these compatibility fixtures do not model native import.
    export_usage_history: () =>
      JSON.stringify(
        { version: 1, exported_at: new Date(now).toISOString(), records: recent() },
        null,
        2,
      ),
    // A canned successful native dialog choice, without accepting a pathname.
    export_usage_history_file: () => {
      const stamp = new Date(now);
      const two = (n: number) => String(n).padStart(2, "0");
      const name =
        `${stamp.getFullYear()}${two(stamp.getMonth() + 1)}${two(stamp.getDate())}` +
        `-${two(stamp.getHours())}${two(stamp.getMinutes())}${two(stamp.getSeconds())}`;
      return `C:\\Users\\operator\\Downloads\\zroutery-usage-${name}.json`;
    },
    import_usage_history: () => snapshot(),
    clear_client_usage: () => snapshot(),
  };
}
