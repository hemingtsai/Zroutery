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
] as const;

const UNMODELED_IMPORT_COMMANDS = [
  "clear_imported_usage_scoped",
  "query_imported_history",
  "export_imported_history",
  "export_imported_history_file",
] as const;

describe("usage import fixtures through the real mock bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves the modeled command set, wire shapes, and fail-closed omissions", async () => {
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
    await import("./test-fixtures/p5-legacy/mock-bridge");
    const { createUsageImportHandlers } = await import("./test-fixtures/p5-legacy/handlers/usage-imports");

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
      range: { from: "2025-10-31", until: "2025-11-02" },
    });
    expect(preview).toEqual({
      source: "ccswitch",
      instance: "cc-switch",
      source_version: 21,
      requests: 412,
      aggregates: 7,
      suspected: 3,
      covered_totals: 12,
      priced: 398,
      unpriced: 14,
      failures: 6,
      days: [],
      warnings: [],
      run_id: "proof-run-1",
      fingerprint: "mock-proof-run-1",
      range: { from: "2025-10-31", until: "2025-11-02" },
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
      inserted: 419,
      updated: 0,
      unchanged: 0,
      revision: 419,
      cancelled: false,
    });
    expect(await call("commit_usage_history_import", {
      runId: "proof-run-1",
      fingerprint: preview.fingerprint,
    })).toEqual(committed);
    const imported = await call("get_imported_usage", { days: 2 });
    expect(imported).toEqual({
      totals: {
        requests: 416,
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
    });

    const cancelledPreview = await call("preview_usage_history_import", {
      path: "C:\\Users\\operator\\.claude\\projects",
      runId: "proof-run-2",
    });
    expect(cancelledPreview).toEqual({
      source: "claudecode",
      instance: "projects",
      source_version: 0,
      requests: 86,
      aggregates: 0,
      suspected: 0,
      covered_totals: 0,
      priced: 0,
      unpriced: 86,
      failures: 0,
      days: [],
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
    })).toMatchObject({ cancelled: true, inserted: 0 });

    const pendingAtClear = await call("preview_usage_history_import", {
      path: "C:\\Users\\operator\\.cc-switch\\cc-switch.db",
      runId: "proof-run-3",
    });
    expect(await call("pending_usage_history_imports")).toEqual([pendingAtClear]);
    await expect(call("clear_imported_usage")).resolves.toBe(419);
    expect(await call("pending_usage_history_imports")).toEqual([]);
    await expect(call("commit_usage_history_import", {
      runId: "proof-run-3",
      fingerprint: pendingAtClear.fingerprint,
    })).resolves.toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 0,
      revision: 0,
      cancelled: true,
    });
    expect(await call("get_imported_usage", { days: 2 })).toEqual(initial);

    for (const command of UNMODELED_IMPORT_COMMANDS) {
      await expect(call(command)).rejects.toThrow(`mock-bridge: no fixture for ${command}`);
    }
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
        unmodeledCommands: UNMODELED_IMPORT_COMMANDS,
        trace,
      })}`);
    }
  });
});
