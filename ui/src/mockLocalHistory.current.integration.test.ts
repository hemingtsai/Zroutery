import { afterEach, describe, expect, it, vi } from "vitest";
import expectedProof from "./test-fixtures/p5-local-composed.expected.json";
import { addedCommands, legacyCommands, expectedHolds, expectedCheckins } from "./test-fixtures/p5-expectations";

const registered = vi.hoisted(() => ({ handlers: {} as Record<string, (args: any) => unknown> }));
vi.mock("../mock-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mock-runtime")>();
  return {
    ...actual,
    installMockRuntime: (handlers: typeof registered.handlers, allocate: () => number) => {
      registered.handlers = handlers;
      actual.installMockRuntime(handlers, allocate);
    },
  };
});

describe("local history through the real mock bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves query validation, paging, archive bytes, and compatibility responses", async () => {
    const stored = new Map<string, string>();
    let writes = 0;
    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); writes++; },
      removeItem: (key: string) => stored.delete(key),
    });
    vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: vi.fn(() => null) });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await import("../mock-bridge");
    const { api } = await import("./api");
    const runtime = (window as any).__TAURI_INTERNALS__;
    const initial = await runtime.invoke("get_snapshot");
    const trace: Array<{ command: string; args: unknown; outcome: string; value: unknown }> = [];
    const call = async (command: string, args: Record<string, unknown> = {}) => {
      try {
        const value = await runtime.invoke(command, args);
        trace.push({ command, args, outcome: "resolved", value: structuredClone(value) });
        return value;
      } catch (error) {
        trace.push({ command, args, outcome: "rejected", value: error instanceof Error ? error.message : String(error) });
        return null;
      }
    };

    for (const query of [
      {}, { page: 2, page_size: 2 }, { page: 999, page_size: 200 },
      { page: 0, page_size: 0 }, { page: 2.9, page_size: 3.9 },
      { failures_only: true, page_size: 2 }, { client_id: "opencode", page_size: 2 },
      { provider_id: "dsk", page_size: 2 }, { model_id: "relay-main:claude-sonnet-4-5", page_size: 2 },
      { client_id: "missing" },
      { from: "2026-10-17T09:39:26Z", until: "2026-10-17T09:41:00Z" },
      { expected_revision: 1, page_size: 1 },
      { from: "invalid" }, { until: "invalid" },
      { from: "2026-10-17", until: "2026-10-17" },
      { expected_revision: -1 }, { expected_revision: 2 },
      { client_id: "a".repeat(513) }, { provider_id: "界".repeat(171) },
      { model_id: "m".repeat(513) }, { client_id: "a".repeat(512) },
    ]) await call("query_usage_history", { query });

    const archive = await call("export_usage_history");
    expect(typeof archive).toBe("string");
    expect(JSON.parse(archive).records).toEqual(initial.recent);
    const path = await call("export_usage_history_file");
    expect(path).toMatch(/^C:\\Users\\operator\\Downloads\\zroutery-usage-\d{8}-\d{6}\.json$/);
    // Native dialog naming follows the machine's local timezone; normalize only
    // that pathname in the frozen trace, preserving the returned name above.
    trace.at(-1)!.value = String(path).replace(/\d{8}-\d{6}/, "<local-time>");
    for (const [command, args] of [
      ["import_usage_history", { archive }],
      ["import_usage_history", { archive: "legacy fixture accepts this" }],
      ["clear_client_usage", { clientId: "opencode" }],
      ["clear_client_usage", { clientId: "missing" }],
    ] as const) {
      const value = await runtime.invoke(command, args);
      expect(value).toEqual(initial);
      expect(value).not.toBe(initial);
      trace.push({ command, args, outcome: "resolved", value: { snapshotKeys: Object.keys(value).sort(), unchanged: true } });
    }
    const typedPage = await api.usageHistory({ page: 2, page_size: 2, expected_revision: 1 });
    expect(typedPage).toEqual(trace[1].value);
    expect(await api.exportUsageHistory()).toBe(archive);
    expect(await api.exportUsageHistoryFile()).toBe(path);
    const typedSnapshot = { ...initial, config: { ...initial.config, __config_revision: initial.config_revision } };
    expect(await api.importUsageHistory(archive)).toEqual(typedSnapshot);
    expect(await api.clearClientUsage("opencode")).toEqual(typedSnapshot);
    expect(await runtime.invoke("get_activity")).toEqual({ health: initial.health, summary: initial.summary, recent: initial.recent });
    const first = await runtime.invoke("query_usage_history", { query: { page_size: 1 } });
    const requestedModel = first.records[0].requested_model;
    first.records[0].requested_model = "caller-edited";
    expect((await runtime.invoke("query_usage_history", { query: { page_size: 1 } })).records[0].requested_model).toBe(requestedModel);
    await expect(runtime.invoke("not_a_history_fixture")).rejects.toThrow("mock-bridge: no fixture for not_a_history_fixture");
    expect(writes).toBe(0);
    expect(stored.size).toBe(0);
    const proof = {
      installedCommands: Object.keys(registered.handlers).sort(),
      trace,
      snapshotKeys: Object.keys(initial).sort(),
      typedPage,
      writes,
    };
    const proofMode = (globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }).process?.env?.MOCK_BRIDGE_PROOF;
    if (proofMode) console.log(`MOCK_LOCAL_HISTORY_TRACE=${JSON.stringify(proof)}`);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(proof)));
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect({ sha256, calls: trace.length }).toEqual({"sha256": "6c06b0b8310c8d537543e66ce9b79aecc2c46cabf49dd1bf34874a59c0841424", "calls": 27});
    expect(proof).toEqual(expectedProof);
    expect(proof.installedCommands.filter((name) => !legacyCommands.includes(name))).toEqual(addedCommands);
    expect(legacyCommands.filter((name) => !proof.installedCommands.includes(name))).toEqual([]);
    expect(proof.snapshotKeys).toEqual(expectedProof.snapshotKeys);
    expect(initial.newapi_available).toBe(true);
    expect(initial.keys).toEqual({
      "relay-main": true,
      "zroutery/account/relay-main/0": false,
      "zroutery/account/relay-main/1": false,
      dsk: true,
      codex: false,
    });
    expect(initial.server.token_hint).toBe("mock-only-…0000");
    expect(initial.wallet_holds).toEqual(expectedHolds);
    expect(initial.checkin).toEqual(expectedCheckins);
  });
});
