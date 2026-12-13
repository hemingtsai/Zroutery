import { afterEach, describe, expect, it, vi } from "vitest";

const FIXTURE_COMMANDS = [
  "discover_usage_history_sources",
  "pick_usage_history_source",
  "preview_usage_history_import",
  "commit_usage_history_import",
  "pending_usage_history_imports",
  "cancel_usage_history_import",
  "get_imported_usage",
  "clear_imported_usage",
  "clear_imported_usage_scoped",
  "query_imported_history",
  "export_imported_history",
  "export_imported_history_file",
] as const;

const MANAGE_IMPORT_COMMANDS = [
  "clear_imported_usage_scoped",
  "query_imported_history",
  "export_imported_history",
  "export_imported_history_file",
] as const;

describe("usage import fixtures through the real mock bridge", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves the modeled command set, wire shapes, and fail-closed boundaries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 6, 12));
    const values = new Map<string, string>();
    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("document", {
      documentElement: { dataset: {} },
      getElementById: vi.fn(() => null),
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await import("../mock-bridge");
    const { createUsageImportHandlers } = await import("../mock/handlers/usage-imports");

    expect(Object.keys(createUsageImportHandlers()).sort()).toEqual([...FIXTURE_COMMANDS].sort());
    const runtime = (window as any).__TAURI_INTERNALS__;
    const trace: Array<{ command: string; outcome: "resolved" | "rejected"; value: unknown }> = [];
    const call = async (command: string, args: Record<string, unknown> = {}) => {
      try {
        const value = await runtime.invoke(command, args);
        trace.push({ command, outcome: "resolved", value });
        return value;
      } catch (error) {
        const value = error instanceof Error ? error.message : String(error);
        trace.push({ command, outcome: "rejected", value });
        throw error;
      }
    };

    const initial = await call("get_imported_usage", { days: 2 });
    expect(initial).toEqual({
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
    });

    const sources = await call("discover_usage_history_sources");
    expect(sources).toEqual([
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
    ]);
    await expect(call("pick_usage_history_source", { kind: "file" }))
      .resolves.toBe("C:\\Users\\operator\\.cc-switch\\cc-switch.db");
    await expect(call("pick_usage_history_source", { kind: "folder" }))
      .resolves.toBe("C:\\Users\\operator\\.claude\\projects");

    const preview = await call("preview_usage_history_import", {
      path: "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
      instance: "cc-switch",
      runId: "proof-run-1",
      range: {
        from: new Date(2026, 10, 30).toISOString(),
        until: new Date(2026, 11, 5).toISOString(),
      },
    });
    expect(preview).toEqual({
      source: "ccswitch",
      instance: "cc-switch",
      source_version: 21,
      requests: 4,
      aggregates: 1,
      suspected: 1,
      covered_totals: 0,
      priced: 4,
      unpriced: 1,
      failures: 3,
      days: ["2026-11-30", "2026-12-02", "2026-12-04"],
      warnings: [],
      run_id: "proof-run-1",
      fingerprint: "mock-proof-run-1",
      range: {
        from: new Date(2026, 10, 30).toISOString(),
        until: new Date(2026, 11, 5).toISOString(),
      },
      cancelled: false,
    });
    expect(await call("pending_usage_history_imports")).toEqual([preview]);
    await expect(call("commit_usage_history_import", {
      runId: "proof-run-1",
      fingerprint: "stale-fingerprint",
    })).rejects.toThrow("Import preview is stale");
    const committed = await call("commit_usage_history_import", {
      runId: "proof-run-1",
      fingerprint: preview.fingerprint,
    });
    expect(committed).toEqual({
      inserted: 5,
      updated: 0,
      unchanged: 0,
      revision: 5,
      cancelled: false,
    });
    expect(await call("commit_usage_history_import", {
      runId: "proof-run-1",
      fingerprint: preview.fingerprint,
    })).toEqual(committed);
    const imported = await call("get_imported_usage", { days: 7 });
    expect(imported).toEqual({
      totals: {
        requests: 10,
        failures: 3,
        input_tokens: 1_000,
        output_tokens: 200,
        cache_read_tokens: 300,
        cache_write_tokens: 100,
        unpriced_requests: 1,
        suspected_requests: 1,
        aggregate_requests: 7,
        cost: { USD: 2, CNY: 1.25 },
      },
      first_day: "2026-11-30",
      days: [
        {
          day: "2026-11-30",
          requests: 7,
          failures: 2,
          cache_read_tokens: 210,
          cache_write_tokens: 70,
          input_tokens: 700,
          output_tokens: 140,
          unpriced_requests: 0,
          cost: { USD: 1.75 },
        },
        {
          day: "2026-12-02",
          requests: 2,
          failures: 1,
          cache_read_tokens: 60,
          cache_write_tokens: 20,
          input_tokens: 200,
          output_tokens: 40,
          unpriced_requests: 0,
          cost: { USD: 0.25, CNY: 1.25 },
        },
        {
          day: "2026-12-04",
          requests: 1,
          failures: 0,
          cache_read_tokens: 30,
          cache_write_tokens: 10,
          input_tokens: 100,
          output_tokens: 20,
          unpriced_requests: 1,
          cost: {},
        },
      ],
    });

    expect(await call("get_imported_usage", { days: 2 })).toEqual({
      ...initial,
      first_day: "2026-11-30",
    });

    const cancelledPreview = await call("preview_usage_history_import", {
      path: "C:\\Users\\operator\\.claude\\projects",
      runId: "proof-run-2",
    });
    expect(cancelledPreview).toEqual({
      source: "claudecode",
      instance: "projects",
      source_version: 0,
      requests: 2,
      aggregates: 0,
      suspected: 0,
      covered_totals: 0,
      priced: 0,
      unpriced: 2,
      failures: 0,
      days: ["2026-12-02", "2026-12-04"],
      warnings: [],
      run_id: "proof-run-2",
      fingerprint: "mock-proof-run-2",
      range: {},
      cancelled: false,
    });
    await expect(call("cancel_usage_history_import", { runId: "proof-run-2" }))
      .resolves.toBe(true);
    expect(await call("pending_usage_history_imports")).toEqual([]);
    expect(await call("commit_usage_history_import", {
      runId: "proof-run-2",
      fingerprint: cancelledPreview.fingerprint,
    })).toEqual({ inserted: 0, updated: 0, unchanged: 0, revision: 5, cancelled: true });

    const pendingAtClear = await call("preview_usage_history_import", {
      path: "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
      runId: "proof-run-3",
    });
    expect(await call("pending_usage_history_imports")).toEqual([pendingAtClear]);
    await expect(call("clear_imported_usage")).resolves.toBe(5);
    expect(await call("pending_usage_history_imports")).toEqual([]);
    await expect(call("commit_usage_history_import", {
      runId: "proof-run-3",
      fingerprint: pendingAtClear.fingerprint,
    })).resolves.toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 0,
      revision: 10,
      cancelled: true,
    });
    expect(await call("get_imported_usage", { days: 2 })).toEqual(initial);

    const emptyArchive = { schema_version: 1, revision: 10, records: [] };
    const emptyPage = { records: [], page: 1, page_size: 1, total: 0, revision: 10 };
    for (const command of MANAGE_IMPORT_COMMANDS) {
      if (command === "clear_imported_usage_scoped") {
        await expect(call(command, { scope: { instance: "missing" } })).resolves.toBe(0);
        await expect(call(command))
          .rejects.toThrow("command clear_imported_usage_scoped missing required key scope");
        await expect(call(command, { scope: null }))
          .rejects.toThrow("invalid imported history object");
        await expect(call(command, { scope: { instance: 1 } }))
          .rejects.toThrow("invalid imported history instance");
        expect(await call("get_imported_usage", { days: 2 })).toEqual(initial);
      } else if (command === "query_imported_history") {
        await expect(call(command))
          .rejects.toThrow("command query_imported_history missing required key query");
        await expect(call(command, { query: null }))
          .rejects.toThrow("invalid imported history object");
        await expect(call(command, { query: {} })).resolves.toEqual(emptyPage);
        await expect(call(command, { query: { from: "invalid" } }))
          .rejects.toThrow("invalid imported history timestamp");
        expect(await call("get_imported_usage", { days: 2 })).toEqual(initial);
      } else if (command === "export_imported_history") {
        expect(JSON.parse(await call(command))).toEqual(emptyArchive);
        await expect(call(command, { query: { from: "invalid" } }))
          .rejects.toThrow("invalid imported history timestamp");
      } else {
        await expect(call(command)).rejects.toThrow("imported history file saving is not modeled");
        // Keep the portable memory archive assertion separate from file saving.
        const uri = `data:application/json;charset=utf-8,${encodeURIComponent(await call("export_imported_history"))}`;
        expect(uri).toBe(
          `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(emptyArchive, null, 2))}`,
        );
        await expect(call(command, { query: { from: "invalid" } }))
          .rejects.toThrow("invalid imported history timestamp");
      }
    }
    await expect(call("unmodeled_import_command"))
      .rejects.toThrow("mock-bridge: no fixture for unmodeled_import_command");
    const observedFixtureCommands = [...new Set(trace
      .filter((row) => FIXTURE_COMMANDS.includes(row.command as never))
      .map((row) => row.command))].sort();
    expect(observedFixtureCommands).toEqual([...FIXTURE_COMMANDS].sort());

    const proofMode = (globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }).process?.env?.MOCK_BRIDGE_PROOF === "1";
    if (proofMode) {
      console.log(`MOCK_IMPORTS_TRACE=${JSON.stringify({
        fixtureCommands: FIXTURE_COMMANDS,
        manageCommands: MANAGE_IMPORT_COMMANDS,
        trace,
      })}`);
    }
  });
});
