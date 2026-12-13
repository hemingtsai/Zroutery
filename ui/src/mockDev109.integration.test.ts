import { afterEach, describe, expect, it, vi } from "vitest";

describe("dev trip_model_health wrapper refuses unsupported mock operation", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });
  it("returns a fixed refusal, one invoke per wrapper call, with no parameters logged or state changes", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { location: { search: "" }, addEventListener() {} });
    vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById() { return null; } });
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const network = vi.fn(() => { throw new Error("network forbidden"); });
    vi.stubGlobal("fetch", network);
    await import("../mock-bridge");
    const { api } = await import("./api");
    const runtime = (window as any).__TAURI_INTERNALS__;
    const raw = runtime.invoke.bind(runtime);
    const calls: Array<{ command: string; args: unknown }> = [];
    runtime.invoke = (command: string, args: unknown) => { calls.push({ command, args }); return raw(command, args); };
    const before = await api.snapshot();
    const stored = [...storage];
    for (const seconds of [60, 604800, 59, 604801, 1.5]) {
      const start = calls.length;
      await expect(api.tripHealth("synthetic-unmodeled-model", seconds)).rejects.toThrow("mock-bridge: trip_model_health is not supported");
      expect(calls.slice(start)).toEqual([{ command: "trip_model_health", args: { modelId: "synthetic-unmodeled-model", cooldownSecs: seconds } }]);
      expect(await api.snapshot()).toEqual(before);
      expect([...storage]).toEqual(stored);
    }
    expect(warning).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });
});
