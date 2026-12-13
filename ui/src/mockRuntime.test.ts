import { afterEach, describe, expect, it, vi } from "vitest";
import { installMockRuntime } from "../mock-runtime";

describe("mock Tauri runtime", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("forwards command arguments and resolves sync and async fixtures", async () => {
    const invoke = vi.fn((args: { value: number }) => ({ value: args.value }));
    let nextId = 1;
    vi.stubGlobal("window", {});
    installMockRuntime(
      { sync: invoke, async: async (args: { value: number }) => args.value },
      () => nextId++,
    );

    const runtime = (window as any).__TAURI_INTERNALS__;
    await expect(runtime.invoke("sync", { value: 4 })).resolves.toEqual({ value: 4 });
    await expect(runtime.invoke("async", { value: 7 })).resolves.toBe(7);
    expect(invoke).toHaveBeenCalledWith({ value: 4 });
    expect(runtime.convertFileSrc("C:/fixture/file.png")).toBe("C:/fixture/file.png");
  });

  it("rejects unmodelled commands instead of returning a plausible empty result", async () => {
    vi.stubGlobal("window", {});
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    installMockRuntime({}, () => 1);

    await expect((window as any).__TAURI_INTERNALS__.invoke("missing", { id: "x" }))
      .rejects.toThrow("mock-bridge: no fixture for missing");
    expect(warning).toHaveBeenCalledWith("[mock-bridge] no fixture for", "missing");
  });

  it("shares callback ids with event listeners and supports teardown", async () => {
    let nextId = 1;
    vi.stubGlobal("window", {});
    installMockRuntime({ listen: () => nextId++ }, () => nextId++);
    const runtime = (window as any).__TAURI_INTERNALS__;
    const callback = vi.fn();
    const first = runtime.transformCallback(callback);
    const eventListener = await runtime.invoke("listen");
    const second = runtime.transformCallback(callback);

    expect([first, eventListener, second]).toEqual([1, 2, 3]);
    runtime.unregisterCallback(first);
    expect((window as any).__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener()).toBeUndefined();
    runtime.unregisterCallback(second);
  });
});
