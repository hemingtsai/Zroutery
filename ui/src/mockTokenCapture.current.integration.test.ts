import { afterEach, describe, expect, it, vi } from "vitest";
import baseline from "./mockTokenCapture.baseline.json";
import { addedCommands, expectedHolds, expectedCheckins, snapshotProjections } from "./test-fixtures/p5-expectations";

const registeredHandlers = vi.hoisted(() => ({ current: null as Record<string, (...args: any[]) => unknown> | null }));

vi.mock("../mock-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mock-runtime")>();
  return {
    ...actual,
    installMockRuntime: (handlers: Record<string, (...args: any[]) => unknown>, allocateCallbackId: () => number) => {
      registeredHandlers.current = handlers;
      actual.installMockRuntime(handlers, allocateCallbackId);
    },
  };
});

const FIXTURE_COMMANDS = [
  "start_token_capture",
  "get_token_capture_status",
  "cancel_token_capture",
  "complete_token_capture",
] as const;

describe("token capture fixtures through the real mock bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves the full baseline, account isolation, publication, and cleanup", async () => {
    const values = new Map<string, string>();
    let writes = 0;
    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); writes++; },
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("document", {
      documentElement: { dataset: {} },
      getElementById: vi.fn(() => null),
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await import("../mock-bridge");
    const { api } = await import("./api");
    const runtime = (window as any).__TAURI_INTERNALS__;
    const trace: Array<{ command: string; args: Record<string, unknown>; outcome: "resolved" | "rejected"; value: any }> = [];
    const returned: object[] = [];
    const call = async (command: string, args: Record<string, unknown> = {}) => {
      try {
        const value = await runtime.invoke(command, args);
        trace.push({ command, args, outcome: "resolved", value: structuredClone(value) });
        returned.push(value);
        return value;
      } catch (error) {
        trace.push({ command, args, outcome: "rejected", value: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    };
    const installedCommands = Object.keys(registeredHandlers.current ?? {}).sort();
    const fixtureCommands = installedCommands.filter((key) => key.includes("token_capture"));
    expect(fixtureCommands).toEqual([...FIXTURE_COMMANDS].sort());
    const account = { providerId: "relay-main", accountId: "acct-0" };
    const other = { providerId: "relay-main", accountId: "acct-1" };
    const unknown = { providerId: "missing", accountId: "acct-0" };
    const configs: Array<{ label: string; config: unknown; writes: number }> = [];
    const checkpoint = async (label: string) => {
      const snapshot = await runtime.invoke("get_snapshot");
      const { config } = snapshot;
      const expected = snapshotProjections.find((row) => row.label === label)!;
      expect(expected).toBeDefined();
      expect(snapshot.keys).toEqual(expected.keys);
      expect(snapshot.newapi_available).toBe(true);
      expect(snapshot.server.token_hint).toBe("mock-only-…0000");
      expect(snapshot.wallet_holds).toEqual(expectedHolds);
      expect(snapshot.checkin).toEqual(expectedCheckins);
      const stored = values.get("zroutery-mock-config");
      if (stored) expect(JSON.parse(stored)).toEqual(config);
      configs.push({ label, config, writes });
    };

    await checkpoint("initial");
    await call("get_token_capture_status", account);
    await call("cancel_token_capture", account);
    await expect(call("complete_token_capture", account)).rejects.toThrow("capture_not_stored");
    const opening = await call("start_token_capture", account);
    opening.phase = "caller-edited";
    await call("start_token_capture", account);
    await expect(call("complete_token_capture", account)).rejects.toThrow("capture_not_stored");
    await call("get_token_capture_status", account);
    await call("start_token_capture", account);
    await call("start_token_capture", other);
    await call("get_token_capture_status", account);
    await call("start_token_capture", account);
    await call("cancel_token_capture", account);
    await call("get_token_capture_status", account);
    await expect(call("complete_token_capture", account)).rejects.toThrow("capture_not_stored");
    await call("start_token_capture", account);
    await call("get_token_capture_status", other);
    await call("cancel_token_capture", other);
    await call("get_token_capture_status", other);
    for (let poll = 0; poll < 3; poll++) await call("get_token_capture_status", account);
    await call("cancel_token_capture", account);
    await call("get_token_capture_status", account);
    await checkpoint("stored-does-not-publish");

    // Completion reads the current config, including edits made while capture was open.
    const { config } = await runtime.invoke("get_snapshot");
    config.routing.max_attempts = 7;
    config.providers[0].name = "Edited during capture";
    await runtime.invoke("save_config", { config });
    await call("complete_token_capture", { ...account, confirmIdentityChange: false });
    await checkpoint("published-current-config");
    await call("get_token_capture_status", account);
    await expect(call("complete_token_capture", account)).rejects.toThrow("capture_not_stored");
    await call("cancel_token_capture", account);
    await call("start_token_capture", account);
    await call("cancel_token_capture", account);

    await call("start_token_capture", other);
    for (let poll = 0; poll < 3; poll++) await call("get_token_capture_status", other);
    await call("complete_token_capture", { ...other, confirmIdentityChange: true });
    await checkpoint("second-account-published");

    await call("start_token_capture", unknown);
    for (let poll = 0; poll < 3; poll++) await call("get_token_capture_status", unknown);
    await expect(call("complete_token_capture", unknown)).rejects.toThrow("unknown_account");
    await call("get_token_capture_status", unknown);
    await expect(call("complete_token_capture", unknown)).rejects.toThrow("unknown_account");
    // Unlike a live duplicate, starting a stored capture restarts its canned timeline.
    await call("start_token_capture", unknown);
    await call("cancel_token_capture", unknown);
    await checkpoint("refusal-does-not-persist");

    await call("start_token_capture");
    await call("get_token_capture_status");
    await call("cancel_token_capture");
    await call("get_token_capture_status");
    await expect(call("complete_token_capture")).rejects.toThrow("capture_not_stored");
    // Pair keys retain their delimiter, rather than merging adjacent identifiers.
    await call("start_token_capture", { providerId: "ab", accountId: "c" });
    await call("get_token_capture_status", { providerId: "a", accountId: "bc" });
    await call("cancel_token_capture", { providerId: "ab", accountId: "c" });
    await expect(call("not_a_token_capture_fixture")).rejects.toThrow("mock-bridge: no fixture for not_a_token_capture_fixture");

    const typedViews = [
      await api.tokenCaptureStatus("relay-main", "acct-0"),
      await api.startTokenCapture("relay-main", "acct-0"),
      await api.cancelTokenCapture("relay-main", "acct-0"),
    ];
    await expect(api.completeTokenCapture("relay-main", "acct-0")).rejects.toThrow("capture_not_stored");
    const freshValues = new Set(returned).size === returned.length;
    expect(freshValues).toBe(true);
    expect(values.size).toBe(1);
    const proof = { installedCommands, fixtureCommands, trace, configs, typedViews, freshValues };
    const proofMode = (globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }).process?.env?.MOCK_BRIDGE_PROOF;
    if (proofMode) console.log(`MOCK_TOKEN_CAPTURE_TRACE=${JSON.stringify(proof)}`);
    expect(proof).toEqual({ ...baseline, installedCommands: [...baseline.installedCommands, ...addedCommands].sort() });
    expect(installedCommands.filter((name) => !baseline.installedCommands.includes(name))).toEqual(addedCommands);
    expect(baseline.installedCommands.filter((name) => !installedCommands.includes(name))).toEqual([]);
    expect(trace).toHaveLength(52);
    expect(configs.map((row) => ({ label: row.label, writes: row.writes }))).toEqual(baseline.configs.map((row) => ({ label: row.label, writes: row.writes })));
  });
});
