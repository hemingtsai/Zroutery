import { afterEach, describe, expect, it, vi } from "vitest";
import { composeMockHandlers, installMockRuntime } from "../mock-runtime";

async function boot() {
  vi.resetModules();
  const storage = new Map<string, string>();
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  const network = vi.fn(() => { throw new Error("network forbidden"); });
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("window", { location: { search: "" }, addEventListener() {} });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById() { return null; } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  await import("../mock-bridge");
  const app = await import("./api");
  const runtime = (window as any).__TAURI_INTERNALS__;
  const raw = runtime.invoke.bind(runtime);
  const calls: string[] = [];
  runtime.invoke = (command: string, args: unknown) => { calls.push(command); return raw(command, args); };
  const once = async <T>(command: string, run: () => Promise<T>): Promise<T> => {
    const before = calls.length;
    try { return await run(); }
    finally { expect(calls.slice(before)).toEqual([command]); }
  };
  return { ...app, runtime, calls, once, storage, warnings, network };
}

describe("current G1 composed mock contract", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

  it("executes all 19 original wrappers exactly once per call and keeps file saving an explicit refusal", async () => {
    const h = await boot();
    const { api, once } = h;
    const input = "synthetic-alignment-input";
    const preview = await once("stage_account_key", () => api.stageAccountKey("relay-main", "acct-0", input));
    expect(preview.identity?.source).toContain("mock fixture");
    const published = await once("publish_account_key", () => api.publishAccountKey(preview.publication_id, false));
    expect(published.config.providers[0].accounts![0].binding?.verification).toBe("verified");
    await once("discard_account_key", () => api.discardAccountKey(preview.publication_id));
    expect((await once("api_checkin", () => api.apiCheckin("relay-main", "acct-0"))).phase).toBe("succeeded");
    const inference = await once("set_account_inference_key", () => api.setAccountInferenceKey("relay-main", "acct-0", "proof", { api_key: input, priority: 4 }));
    expect(inference.config.providers[0].accounts![0].inference_keys[0].priority).toBe(4);
    const removed = await once("remove_account_inference_key", () => api.removeAccountInferenceKey("relay-main", "acct-0", "proof"));
    expect(removed.config.providers[0].accounts![0].inference_keys).toEqual([]);
    await once("clear_account_key", () => api.clearAccountKey("relay-main", "acct-0"));
    await once("set_account_key", () => api.setAccountKey("relay-main", "acct-0", input));
    expect((await once("remove_account", () => api.removeAccount("relay-main", "acct-1"))).config.providers[0].accounts).toHaveLength(1);
    const pending = await api.previewUsageHistoryImport("synthetic/history.db", "alignment", "alignment");
    expect(pending.fingerprint).toBeTypeOf("string");
    await api.commitUsageHistoryImport("alignment", pending.fingerprint!);
    expect((await once("query_imported_history", () => api.queryImportedHistory({ instance: "alignment" }))).total).toBe(5);
    const archive = JSON.parse(await once("export_imported_history", () => api.exportImportedHistory({ instance: "alignment" })));
    expect(archive.records).toHaveLength(5);
    const beforeFile = JSON.stringify([...h.storage]);
    await expect(once("export_imported_history_file", () => api.exportImportedHistoryFile({ instance: "alignment" }))).rejects.toThrow("file saving is not modeled");
    expect(JSON.stringify([...h.storage])).toBe(beforeFile);
    expect(await once("clear_imported_usage_scoped", () => api.clearImportedUsageScoped({ instance: "alignment" }))).toBe(5);
    expect(await once("deep_link_current", () => h.deepLinkCurrent())).toBeNull();
    expect(await once("fetch_newapi_announcements", () => api.fetchNewapiAnnouncements("relay-main", "acct-0"))).toHaveLength(1);
    expect((await once("preview_newapi_pricing", () => api.previewNewapiPricing("relay-main", "acct-0"))).length).toBeGreaterThan(0);
    const before = await api.snapshot();
    const rotated = await once("regenerate_token", () => api.regenerateToken());
    expect(rotated.server.token_hint).not.toBe(before.server.token_hint);
    const released = await once("release_wallet_hold", () => api.releaseWalletHold("relay-main", "acct-0", "mock-key"));
    expect(released.wallet_holds).toHaveLength(before.wallet_holds.length - 1);
    expect(await once("reload_plugins", () => api.reloadPlugins())).toEqual({ worker_found: false, sandbox: "unavailable", cleaned_profiles: 0 });
    expect(h.warnings).not.toHaveBeenCalled();
    expect(JSON.stringify([await api.snapshot(), [...h.storage], h.warnings.mock.calls])).not.toContain(input);
    expect(h.network).not.toHaveBeenCalled();
  });

  it("preserves saved Sub2API declarations and refuses unmodeled verification and check-in without state or secret leakage", async () => {
    const h = await boot();
    const config = (await h.api.snapshot()).config;
    const account = structuredClone(config.providers[0].accounts![0]);
    account.account_id = "sub2-fixture";
    account.probe_kind = "sub2api";
    account.binding = null;
    account.key_ref = "";
    account.maintenance.new_api_user = "hint-that-is-not-NewAPI";
    config.providers[0].accounts!.push(account);
    const saved = await h.api.saveConfig(config);
    expect(saved.config.providers[0].accounts!.at(-1)).toMatchObject({ probe_kind: "sub2api", binding: { verification: "pending" } });
    const snapshot = await h.api.snapshot();
    const store = [...h.storage];
    const input = "sk-synthetic-sub2-input";
    for (const [command, run] of [
      ["stage_account_key", () => h.api.stageAccountKey("relay-main", "sub2-fixture", input, "unrelated-user-hint")],
      ["set_account_key", () => h.api.setAccountKey("relay-main", "sub2-fixture", input)],
      ["api_checkin", () => h.api.apiCheckin("relay-main", "sub2-fixture")],
      ["fetch_newapi_announcements", () => h.api.fetchNewapiAnnouncements("relay-main", "sub2-fixture")],
      ["preview_newapi_pricing", () => h.api.previewNewapiPricing("relay-main", "sub2-fixture")],
    ] as const) {
      await expect(h.once<unknown>(command, run)).rejects.toThrow(/Sub2API.*not modeled/);
      expect(await h.api.snapshot()).toEqual(snapshot);
      expect([...h.storage]).toEqual(store);
    }
    expect(JSON.stringify([snapshot, store, h.warnings.mock.calls])).not.toContain(input);
    const ready = await h.api.stageAccountKey("relay-main", "acct-0", "synthetic-staged-before-probe-change");
    const changed = (await h.api.snapshot()).config;
    changed.providers[0].accounts![0].probe_kind = "sub2api";
    await h.api.saveConfig(changed);
    const beforePublication = await h.api.snapshot();
    const beforeWrites = [...h.storage];
    await expect(h.once("publish_account_key", () => h.api.publishAccountKey(ready.publication_id, true))).rejects.toThrow("Sub2API binding publication is not modeled");
    expect(await h.api.snapshot()).toEqual(beforePublication);
    expect([...h.storage]).toEqual(beforeWrites);
    await h.api.discardAccountKey(ready.publication_id);
    expect(h.network).not.toHaveBeenCalled();
  });

  it("rejects unknown and inherited keys as promises while never logging argument values", async () => {
    const h = await boot();
    const input = { apiKey: "synthetic-unknown-secret", body: { private: "synthetic-request" } };
    const before = await h.api.snapshot();
    const store = [...h.storage];
    for (const command of ["unknown_g1", "toString", "constructor", "__proto__"]) {
      const response = h.runtime.invoke(command, input);
      expect(response).toBeInstanceOf(Promise);
      await expect(response).rejects.toThrow(`mock-bridge: no fixture for ${command}`);
    }
    expect(h.warnings.mock.calls).toEqual(["unknown_g1", "toString", "constructor", "__proto__"].map((command) => ["[mock-bridge] no fixture for", command]));
    expect(await h.api.snapshot()).toEqual(before);
    expect([...h.storage]).toEqual(store);
    expect(JSON.stringify(h.warnings.mock.calls)).not.toContain("synthetic-");
    expect(h.network).not.toHaveBeenCalled();
  });

  it("rejects duplicate groups and reserved runtime keys before installation and preserves the previous runtime", async () => {
    const h = await boot();
    const called = vi.fn();
    expect(() => composeMockHandlers({ same: called }, { same: called })).toThrow("duplicate fixture for same");
    expect(() => installMockRuntime({ deep_link_current: called }, () => 1)).toThrow("duplicate fixture for deep_link_current");
    expect(() => installMockRuntime({ "plugin:event|listen": called }, () => 1)).toThrow("duplicate fixture for plugin:event|listen");
    expect((window as any).__TAURI_INTERNALS__).toBe(h.runtime);
    expect(called).not.toHaveBeenCalled();
  });
});
