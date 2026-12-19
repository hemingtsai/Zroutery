import { afterEach, describe, expect, it, vi } from "vitest";
import legacyToken from "./mockTokenCapture.baseline.json";
import { addedCommands } from "./test-fixtures/p5-expectations";
const composed = vi.hoisted(() => ({ handlers: {} as Record<string, (args: any) => unknown> }));
vi.mock("../mock-runtime", async (original) => {
  const actual = await original<typeof import("../mock-runtime")>();
  return { ...actual, installMockRuntime: (...args: Parameters<typeof actual.installMockRuntime>) => {
    composed.handlers = args[0];
    actual.installMockRuntime(...args);
  } };
});

describe("browser mock bridge handler wiring", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("registers event, ML, and plugin fixtures through the real bridge entry", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    const themeLink = { remove: vi.fn() };
    const dataset: Record<string, string> = { pluginTheme: "org.zroutery.theme.md3" };
    const documentMock = {
      documentElement: { dataset },
      getElementById: vi.fn((id: string) => id === "zroutery-plugin-theme" ? themeLink : null),
    };
    vi.stubGlobal("document", documentMock);

    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await import("../mock-bridge");

    const runtime = (window as any).__TAURI_INTERNALS__;
    await expect(runtime.invoke("plugin:event|listen")).resolves.toBe(1);
    expect(runtime.transformCallback(() => {})).toBe(2);
    await expect(runtime.invoke("plugin:event|listen")).resolves.toBe(3);
    await expect(runtime.invoke("plugin:event|unlisten")).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith("[mock-bridge] installed; commands:", 115);

    const status = await runtime.invoke("get_ml_status");
    expect(status.active.model_id).toBe("ranker-2026-10-15");
    expect(status.blind_candidates).toEqual([
      { model_id: "codex:gpt-5-codex", provider_id: "codex" },
      { model_id: "relay-main:glm-4.6", provider_id: "relay-main" },
    ]);
    await expect(runtime.invoke("get_ml_shadow")).resolves.toMatchObject({ traces_read: 2140 });
    await expect(runtime.invoke("get_ml_traces")).resolves.toMatchObject({ records: 18_402 });
    await expect(runtime.invoke("clear_ml_traces")).resolves.toMatchObject({ cleared: true });
    await expect(runtime.invoke("rollback_ml_model")).resolves.toMatchObject({ outcome: "reloaded" });
    await expect(runtime.invoke("run_ml_promotion_round")).resolves.toMatchObject({
      round: { decision: { verdict: "rejected" } },
    });

    const initialSnapshot = await runtime.invoke("get_snapshot");
    await expect(runtime.invoke("list_plugins")).resolves.toEqual([]);
    await expect(runtime.invoke("store_plugin_credential", {
      installationId: "missing",
    })).resolves.toEqual(initialSnapshot);
    await expect(runtime.invoke("clear_plugin_credential", {
      installationId: "missing",
    })).resolves.toEqual(initialSnapshot);
    await expect(runtime.invoke("get_plugin_credential_status")).resolves.toEqual({
      present: false,
      state: "missing",
    });
    await expect(runtime.invoke("get_plugin_themes")).resolves.toEqual([]);
    await expect(runtime.invoke("inspect_plugin_package", { path: "fixture" })).resolves.toBeNull();
    expect(() => runtime.invoke("install_plugin_package", { path: "fixture" }))
      .toThrow("invalid_manifest");
    expect(() => runtime.invoke("activate_plugin", {
      installationId: "missing",
      packageDigest: "stale",
    })).toThrow("stale_revision");
    expect(() => runtime.invoke("disable_plugin", { installationId: "missing" }))
      .toThrow("permission_denied");
    expect(() => runtime.invoke("remove_plugin", { installationId: "missing" }))
      .toThrow("permission_denied");
    expect(() => runtime.invoke("update_plugin", { installationId: "missing" }))
      .toThrow("invalid_manifest");
    expect(() => runtime.invoke("rollback_plugin", { installationId: "missing" }))
      .toThrow("stale_revision");
    expect(() => runtime.invoke("render_plugin_ui", {
      installationId: "missing",
      contributionId: "view",
    })).toThrow("permission_denied");
    expect(() => runtime.invoke("invoke_plugin_ui_action", {
      installationId: "missing",
      action: "missing",
      revision: "stale",
    })).toThrow("stale_revision");
    expect(() => runtime.invoke("instantiate_plugin_provider", {
      installationId: "missing",
      contributionId: "provider",
    })).toThrow("permission_denied");
    expect(() => runtime.invoke("reset_plugin_options", { installationId: "missing" }))
      .toThrow("permission_denied");
    await expect(runtime.invoke("enter_safe_appearance")).resolves.toBeNull();
    expect(dataset).toEqual({ safeAppearance: "true" });
    expect(documentMock.getElementById).toHaveBeenCalledWith("zroutery-plugin-theme");
    expect(themeLink.remove).toHaveBeenCalledOnce();
  });

  it("delivers composed event callbacks and unlistens without reusing callback ids", async () => {
    vi.resetModules();
    const values = new Map<string, string>();
    const events = new Map<string, Set<(event: { detail: unknown }) => void>>();
    vi.stubGlobal("window", {
      location: { search: "" },
      addEventListener(name: string, callback: (event: { detail: unknown }) => void) {
        if (!events.has(name)) events.set(name, new Set());
        events.get(name)!.add(callback);
      },
    });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: () => null });
    await import("../mock-bridge");
    const runtime = (window as any).__TAURI_INTERNALS__;
    expect(Object.keys(composed.handlers).sort()).toEqual([...legacyToken.installedCommands, ...addedCommands].sort());
    const received: unknown[] = [];
    const event = "zroutery://deep-link";
    const handler = runtime.transformCallback((payload: unknown) => received.push(payload));
    const eventId = await runtime.invoke("plugin:event|listen", { event, handler });
    expect([handler, eventId]).toEqual([1, 2]);
    const emit = (detail: unknown) => events.get(event)?.forEach((callback) => callback({ detail }));
    emit("https://models");
    emit({ payload: "zroutery://models" });
    expect(received).toEqual([]);
    expect(await runtime.invoke("deep_link_current")).toBeNull();
    emit("zroutery://models/routing");
    expect(received).toEqual([{ event, id: eventId, payload: "zroutery://models/routing" }]);
    expect(await runtime.invoke("deep_link_current")).toBe("zroutery://models/routing");
    await expect(runtime.invoke("plugin:event|unlisten", { event, eventId })).resolves.toBeNull();
    emit("zroutery://settings");
    expect(received).toEqual([{ event, id: eventId, payload: "zroutery://models/routing" }]);
    expect(await runtime.invoke("deep_link_current")).toBe("zroutery://settings");
    const second: unknown[] = [];
    const handler2 = runtime.transformCallback((payload: unknown) => second.push(payload));
    const eventId2 = await runtime.invoke("plugin:event|listen", { event, handler: handler2 });
    expect([handler2, eventId2]).toEqual([3, 4]);
    emit("zroutery://overview");
    expect(second).toEqual([{ event, id: eventId2, payload: "zroutery://overview" }]);
    expect(received).toHaveLength(1);
    await runtime.invoke("plugin:event|unlisten", { event, eventId: eventId2 });
    expect(values.size).toBe(0);
  });
});
