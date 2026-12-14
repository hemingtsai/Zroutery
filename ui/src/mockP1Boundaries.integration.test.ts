import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, UsageImportRange } from "./api";

async function boot(stored: Array<[string, string]> = [], blocked = false) {
  vi.resetModules();
  const storage = new Map(stored);
  const writes: string[] = [];
  let deny = blocked;
  vi.stubGlobal("window", { location: { search: "" }, addEventListener() {} });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById() { return null; } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { if (deny) throw new Error("synthetic storage denied"); storage.set(key, value); writes.push(value); },
    removeItem: (key: string) => storage.delete(key),
  });
  vi.spyOn(console, "info").mockImplementation(() => {});
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const network = vi.fn(() => { throw new Error("network forbidden"); });
  vi.stubGlobal("fetch", network);
  await import("../mock-bridge");
  const { api } = await import("./api");
  const save = async (edit: (config: AppConfig) => void) => {
    const config = (await api.snapshot()).config;
    edit(config);
    return api.saveConfig(config);
  };
  return { api, save, storage, writes, warning, network, deny: (value: boolean) => { deny = value; } };
}
const P = "relay-main", A = "acct-0", B = "acct-1";
const STORE = "zroutery-mock-imported-facts";
const marker = "synthetic-range-boundary-marker";

describe("reviewed P1 mock boundaries through original wrappers", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

  it("projects only legal from/until, ignores extra getters and keeps preview reloads and writes clean", async () => {
    const h = await boot();
    const input = { from: null, until: null, body: { marker } };
    const getter = vi.fn(() => { throw new Error("an extra field must not be evaluated"); });
    Object.defineProperty(input, "request", { get: getter, enumerable: true });
    const first = await h.api.previewUsageHistoryImport("synthetic/history.db", "range", "range", input);
    expect(first.range).toEqual({ from: null, until: null });
    expect(getter).not.toHaveBeenCalled();
    expect((await h.api.pendingUsageHistoryImports())[0].range).toEqual(first.range);
    expect(JSON.stringify([first, h.writes, [...h.storage], h.warning.mock.calls])).not.toContain(marker);
    const storage = [...h.storage];
    const reloaded = await boot(storage);
    expect((await reloaded.api.pendingUsageHistoryImports())[0]).toEqual(first);
    const accepted = await reloaded.api.previewUsageHistoryImport("synthetic/history.db", "bounds", "bounds", {
      from: "2026-12-01T00:00:00Z", until: "2026-12-03T00:00:00Z", body: { marker },
    } as UsageImportRange);
    expect(accepted.range).toEqual({ from: "2026-12-01T00:00:00Z", until: "2026-12-03T00:00:00Z" });
    const before = [...reloaded.storage];
    await expect(reloaded.api.previewUsageHistoryImport("synthetic/history.db", "invalid", "invalid", { from: 7 } as unknown as UsageImportRange)).rejects.toThrow("invalid imported history timestamp");
    expect([...reloaded.storage]).toEqual(before);
    expect(JSON.stringify([reloaded.writes, [...reloaded.storage]])).not.toContain(marker);
    expect(h.network).not.toHaveBeenCalled();
    expect(reloaded.network).not.toHaveBeenCalled();
  });

  it("sanitizes existing primary and legacy previews before reread or persistence, keeping legacy facts unpublishable", async () => {
    const h = await boot();
    const preview = await h.api.previewUsageHistoryImport("synthetic/history.db", "saved", "saved");
    const primary = JSON.parse(h.storage.get(STORE)!);
    primary.pending.saved.preview.range = { from: null, body: { marker } };
    const migrated = await boot([[STORE, JSON.stringify(primary)]]);
    expect((await migrated.api.pendingUsageHistoryImports())[0].range).toEqual({ from: null });
    expect(migrated.writes.length).toBeGreaterThan(0);
    expect(JSON.stringify([migrated.writes, [...migrated.storage]])).not.toContain(marker);
    const old = { ...preview, range: { until: null, body: { marker } } };
    const legacy = await boot([["zroutery-mock-imports", JSON.stringify([["saved", old]])]]);
    expect((await legacy.api.pendingUsageHistoryImports())[0].range).toEqual({ until: null });
    expect(legacy.storage.has("zroutery-mock-imports")).toBe(false);
    expect(JSON.stringify([legacy.writes, [...legacy.storage]])).not.toContain(marker);
    await expect(legacy.api.commitUsageHistoryImport("saved", preview.fingerprint!)).rejects.toThrow("stale");
    await expect(boot([[STORE, JSON.stringify(primary)]], true)).rejects.toThrow("storage denied");
  });

  it("clears successful check-ins after committed account deletion and same-ID recreation without seeding old success", async () => {
    const h = await boot();
    await h.api.setAccountKey(P, A, "synthetic-checkin-first");
    await h.api.apiCheckin(P, A);
    const original = structuredClone((await h.api.snapshot()).config.providers[0].accounts![0]);
    h.deny(true);
    const before = await h.api.snapshot();
    await expect(h.api.removeAccount(P, A)).rejects.toThrow("storage denied");
    expect(await h.api.snapshot()).toEqual(before);
    expect((await h.api.checkinStatus(P, A)).phase).toBe("succeeded");
    h.deny(false);
    await h.api.removeAccount(P, A);
    await h.save((config) => { config.providers[0].accounts!.push({ ...original, probe_kind: "sub2api" }); });
    expect((await h.api.checkinStatus(P, A))).toMatchObject({ phase: "idle", reward_amount: null, last_completed_at: null });
    const snapshot = await h.api.snapshot();
    const recreated = snapshot.config.providers[0].accounts!.find((account) => account.account_id === A)!;
    expect(recreated.binding!.generation).not.toBe(original.binding!.generation);
    expect(snapshot.checkin!.find((row) => row.account_id === A)!.phase).toBe("idle");
    await expect(h.api.apiCheckin(P, A)).rejects.toThrow("Sub2API check-in is not modeled");
    await h.save((config) => { config.providers[0].accounts!.find((a) => a.account_id === A)!.probe_kind = "new_api"; });
    const reloaded = await boot([...h.storage]);
    expect((await reloaded.api.checkinStatus(P, A))).toMatchObject({ phase: "idle", reward_amount: null, last_completed_at: null });
  });

  it("invalidates save_config removal, provider removal and probe changes only after storage succeeds, preserving bindings and other accounts", async () => {
    const h = await boot();
    for (const id of [A, B]) { await h.api.setAccountKey(P, id, "synthetic-checkin-isolation"); await h.api.apiCheckin(P, id); }
    const before = await h.api.snapshot();
    const binding = structuredClone(before.config.providers[0].accounts![0].binding);
    const sibling = await h.api.checkinStatus(P, B);
    const mutations = [
      () => h.save((c) => { c.providers[0].accounts = c.providers[0].accounts!.filter((a) => a.account_id !== A); }),
      () => h.save((c) => { c.providers[0].accounts![0].probe_kind = "sub2api"; }),
      () => h.save((c) => { c.providers = c.providers.filter((p) => p.id !== P); }),
    ];
    h.deny(true);
    for (const mutation of mutations) { await expect(mutation()).rejects.toThrow("storage denied"); expect(await h.api.snapshot()).toEqual(before); }
    h.deny(false);
    await mutations[1]();
    expect((await h.api.snapshot()).config.providers[0].accounts![0].binding).toEqual(binding);
    expect((await h.api.checkinStatus(P, A)).phase).toBe("idle");
    expect(await h.api.checkinStatus(P, B)).toEqual(sibling);
    await h.save((c) => { c.providers[0].accounts![0].probe_kind = "new_api"; });
    expect((await h.api.checkinStatus(P, A)).phase).toBe("idle");
    expect((await h.api.apiCheckin(P, A)).phase).toBe("succeeded");
    const declaration = structuredClone((await h.api.snapshot()).config.providers[0].accounts![0]);
    await mutations[0]();
    await h.save((c) => { c.providers[0].accounts!.push({ ...declaration, probe_kind: "sub2api" }); });
    expect((await h.api.checkinStatus(P, A)).phase).toBe("idle");
    expect(await h.api.checkinStatus(P, B)).toEqual(sibling);
    const provider = structuredClone((await h.api.snapshot()).config.providers[0]);
    await mutations[2]();
    await h.save((c) => { c.providers.unshift(provider); });
    expect((await h.api.checkinStatus(P, B)).phase).toBe("idle");
    expect(h.network).not.toHaveBeenCalled();
  });

  it("round-trips protocol URLs on one provider through save_config, reload and clearing", async () => {
    const h = await boot();
    const original = (await h.api.snapshot()).config.providers[0];
    const urls = {
      openai_chat_completions: "https://chat.example/v2",
      openai_responses: "https://responses.example/v1",
      anthropic_messages: "https://messages.example/v1/messages",
    };
    await h.save((config) => { config.providers[0].upstream_urls = urls; });
    await h.save((config) => { config.providers[0].api_surface = "responses"; });
    const reloaded = await boot([...h.storage]);
    const result = await reloaded.save((config) => { config.providers[0].api_surface = "chat"; });
    expect(result.config.providers[0]).toMatchObject({ id: original.id, base_url: original.base_url, upstream_urls: urls });
    const stored = [...reloaded.storage];
    await expect(reloaded.save((c) => { c.providers[0].upstream_urls = { openai_responses: "file:///bad" }; })).rejects.toThrow("upstream URL");
    expect([...reloaded.storage]).toEqual(stored);
    const cleared = await reloaded.save((c) => { c.providers[0].upstream_urls = { openai_responses: " " }; });
    expect(cleared.config.providers[0]).not.toHaveProperty("upstream_urls");
    expect(h.network).not.toHaveBeenCalled();
    expect(reloaded.network).not.toHaveBeenCalled();
  });
});
