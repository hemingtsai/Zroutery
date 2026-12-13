import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account, AppConfig, EffectiveRate, Snapshot } from "./api";

const P = "relay-main";
const A = "acct-0";
const B = "acct-1";
const SCOPE = ["api_checkin", "clear_account_key", "discard_account_key", "publish_account_key", "remove_account", "remove_account_inference_key", "set_account_inference_key", "set_account_key", "stage_account_key"];

async function setup() {
  const store = new Map<string, string>();
  const persisted: string[] = [];
  let denyWrites = false;
  vi.stubGlobal("window", { location: { search: "" } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { if (denyWrites) throw new Error("synthetic storage denied"); store.set(key, value); persisted.push(value); },
    removeItem: (key: string) => store.delete(key),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: () => null });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await import("../mock-bridge");
  const { api } = await import("./api");
  const runtime = (window as any).__TAURI_INTERNALS__;
  const observed: Array<{ command: string; args: Record<string, unknown> }> = [];
  const settled: Array<{ command: string; outcome: string; value: unknown }> = [];
  const realInvoke = runtime.invoke.bind(runtime);
  const record = (command: string, value: any) => {
    const projection = value?.config ? { config: value.config, config_revision: value.config_revision, keys: value.keys, checkin: value.checkin } : value;
    settled.push({ command, outcome: "resolved", value: structuredClone(projection) });
    return value;
  };
  const refused = (command: string, error: unknown) => {
    settled.push({ command, outcome: "rejected", value: error instanceof Error ? error.message : String(error) });
    throw error;
  };
  // Observe only; every call still enters the installed, unmodified runtime handler.
  const invoke = vi.spyOn(runtime, "invoke").mockImplementation((...input: unknown[]) => {
    const [command, args] = input as [string, Record<string, unknown> | undefined];
    observed.push({ command, args: structuredClone(args ?? {}) });
    try { return realInvoke(command, args).then((value: unknown) => record(command, value), (error: unknown) => refused(command, error)); }
    catch (error) { return refused(command, error); }
  });
  const declaration = (s: Snapshot, id = A, provider = P): Account => s.config.providers.find((p) => p.id === provider)!.accounts!.find((a) => a.account_id === id)!;
  const raw = async (): Promise<Snapshot> => realInvoke("get_snapshot");
  const save = async (edit: (config: AppConfig) => void) => {
    const config = (await api.snapshot()).config;
    edit(config);
    return api.saveConfig(config);
  };
  const assertStored = async (sentinels: string[]) => {
    const snapshot = await raw();
    const stored = JSON.parse(store.get("zroutery-mock-config")!);
    expect(stored).toEqual(snapshot.config);
    expect(stored).not.toHaveProperty("__config_revision");
    const text = JSON.stringify([persisted, snapshot]);
    for (const sentinel of sentinels) expect(text).not.toContain(sentinel);
    expect([...store.keys()]).toEqual(["zroutery-mock-config"]);
    expect(warn).not.toHaveBeenCalled();
  };
  const proof = async (label: string) => {
    const snapshot = await raw();
    console.log("MOCK_ACCOUNT_PROOF=" + JSON.stringify({
      label, calls: observed.map(({ command }) => command), writes: persisted.length,
      config_revision: snapshot.config_revision, keys: snapshot.keys,
      accounts: snapshot.config.providers.map((p) => ({ id: p.id, accounts: p.accounts })),
      checkin: snapshot.checkin, scopeCovered: SCOPE.filter((cmd) => observed.some((c) => c.command === cmd)),
      trace: settled.filter((call) => SCOPE.includes(call.command)),
      runtimeInstalled: !!runtime.invoke && info.mock.calls.some((c) => c[0] === "[mock-bridge] installed; commands:"),
    }));
  };
  return { api, declaration, save, raw, store, persisted, assertStored, observed, invoke, proof, denyWrites: (value: boolean) => { denyWrites = value; } };
}

describe("account commands through installMockRuntime, Tauri invoke and the original API wrappers", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

  it("stages without publishing, checks identity, denies unconfirmed changes, publishes once and safely discards", async () => {
    const h = await setup();
    const key = "synthetic-panel-input-not-for-storage";
    const before = await h.raw();
    const preview = await h.api.stageAccountKey(P, A, key);
    expect(preview).toEqual({ publication_id: expect.any(String), identity: { panel_root: "https://relay.example.com", user_id: "101", username: "mock-user", group: "default", verified_at: 1792230060, source: "mock fixture (no HTTP verification)" }, verification: "verified", identity_changed: false, previous_identity: null, reason: null });
    expect(await h.raw()).toEqual(before);
    expect(h.persisted).toHaveLength(0);
    expect(h.observed.at(-1)).toEqual({ command: "stage_account_key", args: { providerId: P, accountId: A, apiKey: key, userId: null } });
    preview.identity!.user_id = "caller-edit";
    const published = await h.api.publishAccountKey(preview.publication_id, false);
    const account = h.declaration(published);
    expect(account.key_ref).toMatch(/^provider:relay-main:account:acct-0:binding:mock-/);
    expect(published.keys[account.key_ref]).toBe(true);
    expect(account.binding).toMatchObject({ credential_revision: 1, identity_revision: 1, verification: "verified", identity: { user_id: "101" } });
    expect(account.maintenance.new_api_user).toBe("101");
    expect(published.config.__config_revision).toBe(published.config_revision);
    expect(published.config_revision).not.toBe(before.config_revision);
    await expect(h.api.publishAccountKey(preview.publication_id, false)).rejects.toThrow("not ready");
    expect(await h.api.discardAccountKey(preview.publication_id)).toBeNull();
    await h.api.discardAccountKey(preview.publication_id);
    expect((await h.raw()).keys[account.key_ref]).toBe(true);
    await h.save((c) => { const other = c.providers[0].accounts![1]; other.maintenance.new_api_user = "202"; });
    const change = await h.api.stageAccountKey(P, B, key, "101");
    expect(change.identity_changed).toBe(true);
    const deniedBefore = await h.raw();
    const writes = h.persisted.length;
    await expect(h.api.publishAccountKey(change.publication_id, false)).rejects.toThrow("explicit confirmation");
    expect(await h.raw()).toEqual(deniedBefore);
    expect(h.persisted).toHaveLength(writes);
    const confirmed = await h.api.publishAccountKey(change.publication_id, true);
    expect(h.declaration(confirmed, B).maintenance.new_api_user).toBe("101");
    expect(h.declaration(confirmed).key_ref).toBe(account.key_ref);
    const discarded = await h.api.stageAccountKey(P, A, key);
    await h.api.discardAccountKey(discarded.publication_id);
    await h.api.discardAccountKey(discarded.publication_id);
    await expect(h.api.publishAccountKey(discarded.publication_id, true)).rejects.toThrow("not ready");
    await expect(h.api.discardAccountKey("missing")).rejects.toThrow("unknown binding publication");
    await expect(h.api.publishAccountKey("missing", true)).rejects.toThrow("unknown binding publication");
    await h.assertStored([key, "caller-edit"]);
    await h.proof("stage-confirm-discard");
  });

  it("rejects malformed, wrong-hint, unsaved and changed-identity shortcuts without changing configuration", async () => {
    const h = await setup();
    const key = "synthetic-validation-only";
    const before = await h.raw();
    for (const invalid of ["", "  ", "contains space", "line\nbreak", "界".repeat(1366)]) {
      await expect(h.api.stageAccountKey(P, A, invalid)).rejects.toThrow("panel token");
    }
    await expect(h.api.setAccountKey(P, A, " ")).rejects.toThrow("API key is empty");
    await expect(h.api.setAccountKey(P, A, "界".repeat(1366))).rejects.toThrow("4096 bytes");
    await expect(h.api.stageAccountKey(P, A, "sk-relay-not-a-panel-token")).rejects.toThrow("relay API key");
    await expect(h.api.stageAccountKey(P, A, key, "202")).rejects.toThrow("does not match New-Api-User");
    await expect(h.api.setAccountKey(P, "unsaved", key)).rejects.toThrow("unknown account");
    await expect(h.api.stageAccountKey("missing", A, key)).rejects.toThrow("unknown provider");
    expect(await h.raw()).toEqual(before);
    expect(h.persisted).toHaveLength(0);
    await h.save((c) => { c.providers[0].accounts![0].maintenance.new_api_user = "202"; });
    const denied = await h.raw();
    await expect(h.api.setAccountKey(P, A, key)).rejects.toThrow("different remote identity");
    expect(await h.raw()).toEqual(denied);
    await h.assertStored([key, "sk-relay-not-a-panel-token"]);
    await h.proof("validation-denied");
  });

  it("refuses stale previews after competing publication, clear, root edits, removal and incarnation replacement", async () => {
    const h = await setup();
    const key = "synthetic-stale-only";
    const first = await h.api.stageAccountKey(P, A, key);
    const second = await h.api.stageAccountKey(P, A, key);
    await h.api.publishAccountKey(first.publication_id, false);
    await expect(h.api.publishAccountKey(second.publication_id, true)).rejects.toThrow("account changed before");
    await h.api.discardAccountKey(second.publication_id);
    const staleClear = await h.api.stageAccountKey(P, A, key);
    await h.api.clearAccountKey(P, A);
    await expect(h.api.publishAccountKey(staleClear.publication_id, true)).rejects.toThrow("account changed before");
    await h.api.discardAccountKey(staleClear.publication_id);
    const rootEdit = await h.api.stageAccountKey(P, A, key);
    await h.save((c) => { c.providers[0].accounts![0].maintenance.panel_url = "https://other.example.test"; });
    await expect(h.api.publishAccountKey(rootEdit.publication_id, true)).rejects.toThrow("panel root changed");
    await h.api.discardAccountKey(rootEdit.publication_id);
    const removed = await h.api.stageAccountKey(P, B, key);
    const old = structuredClone(h.declaration(await h.raw(), B));
    await h.api.removeAccount(P, B);
    await expect(h.api.publishAccountKey(removed.publication_id, true)).rejects.toThrow("account was removed before");
    await h.save((c) => { c.providers[0].accounts!.push(old); });
    expect(h.declaration(await h.raw(), B).binding?.generation).not.toBe(old.binding?.generation);
    await expect(h.api.publishAccountKey(removed.publication_id, true)).rejects.toThrow("account changed before");
    await h.api.discardAccountKey(removed.publication_id);
    await h.assertStored([key]);
    await h.proof("stale-scope-incarnation");
  });

  it("publishes pending bindings without inheriting user headers and prevents stale saves rolling bindings back", async () => {
    const h = await setup();
    const key = "synthetic-pending-only";
    await h.save((c) => { const a = c.providers[0].accounts![0]; a.probe_kind = "none"; a.maintenance.new_api_user = "202"; });
    const old = (await h.api.snapshot()).config;
    const pending = await h.api.stageAccountKey(P, A, key, "not-an-identity");
    expect(pending).toMatchObject({ identity: null, identity_changed: false, verification: "pending", reason: "no identity probe declared; credential remains pending verification" });
    const snapshot = await h.api.publishAccountKey(pending.publication_id, false);
    expect(h.declaration(snapshot).maintenance.new_api_user).toBeNull();
    expect(h.declaration(snapshot).binding?.identity).toBeNull();
    await expect(h.api.saveConfig(old)).rejects.toThrow("configuration changed");
    delete old.__config_revision;
    await expect(h.api.saveConfig(old)).rejects.toThrow("account binding changed");
    const copy = await h.api.snapshot();
    h.declaration(copy).binding!.credential_revision = 999;
    expect(h.declaration(await h.api.snapshot()).binding!.credential_revision).toBe(1);
    await h.assertStored([key, "not-an-identity"]);
    await h.proof("pending-no-header-stale-save");
  });

  it("clears into missing sentinels, preserves every live reference, and removes only unshared account credentials", async () => {
    const h = await setup();
    const key = "synthetic-reference-cleanup";
    await h.save((c) => { c.providers[0].accounts![0].key_ref = ""; c.providers[0].accounts![1].key_ref = c.providers[0].key_ref; });
    const before = await h.raw();
    await h.api.clearAccountKey(P, A);
    await h.api.clearAccountKey(P, B);
    expect(await h.raw()).toEqual(before);
    const first = await h.api.setAccountKey(P, A, key);
    const shared = h.declaration(first).key_ref;
    await h.save((c) => { c.providers[0].accounts![1].key_ref = shared; });
    const cleared = await h.api.clearAccountKey(P, A);
    const missing = h.declaration(cleared).key_ref;
    expect(missing).toContain(":missing:");
    expect(cleared.keys[missing]).toBe(false);
    expect(cleared.keys[shared]).toBe(true);
    expect(h.declaration(cleared).binding).toMatchObject({ credential_revision: 2, verification: "pending", reason: "panel token removed" });
    const visible = await h.api.clearAccountKey(P, A);
    expect(h.declaration(visible).binding!.credential_revision).toBe(3);
    const removed = await h.api.removeAccount(P, B);
    expect(removed.keys).not.toHaveProperty(shared);
    const probe = structuredClone(h.declaration(removed));
    probe.account_id = "probe-orphan"; probe.binding = null; probe.key_ref = shared;
    await h.save((c) => { c.providers[0].accounts!.push(probe); });
    expect((await h.raw()).keys[shared]).toBe(false);
    expect((await h.raw()).keys[P]).toBe(true);
    await expect(h.api.removeAccount(P, B)).rejects.toThrow("unknown account");
    await expect(h.api.clearAccountKey("missing", A)).rejects.toThrow("unknown provider");
    await h.assertStored([key]);
    await h.proof("clear-remove-shared-orphan");
  });

  it("creates, reorders, toggles, rotates and removes inference keys without changing weight or unrelated rates", async () => {
    const h = await setup();
    const key = "synthetic-inference-only";
    const initial = await h.raw();
    const first = await h.api.setAccountInferenceKey(P, A, " first ", { api_key: key, priority: 20, note: "😀".repeat(201) });
    const firstKey = h.declaration(first).inference_keys[0];
    expect(firstKey).toMatchObject({ id: "first", enabled: true, priority: 20, note: "😀".repeat(200) });
    expect(first.keys[firstKey.key_ref]).toBe(true);
    const second = await h.api.setAccountInferenceKey(P, A, "second", { api_key: key, priority: 10 });
    const secondRef = h.declaration(second).inference_keys[1].key_ref;
    await h.api.setAccountInferenceKey(P, A, "first", { priority: 0 });
    await h.api.setAccountInferenceKey(P, A, "second", { priority: 10 });
    const metadata = await h.api.setAccountInferenceKey(P, A, "second", { api_key: "   ", enabled: false });
    expect(h.declaration(metadata).inference_keys.map(({ id, priority }) => [id, priority])).toEqual([["first", 0], ["second", 10]]);
    expect(h.declaration(metadata).inference_keys[0].key_ref).toBe(firstKey.key_ref);
    expect(h.declaration(metadata).inference_keys[1]).toMatchObject({ key_ref: secondRef, enabled: false });
    const rate = (id: string, inference_key_id: string | null): EffectiveRate => ({ schema_version: 1, id, upstream_model: "m", dialect: "chat", binding_version: "fixture", inference_key_id, group: null, source: "manual_override", observed_at: 1, expires_at: null, evidence: "synthetic", pricing: { currency: "USD", input_per_mtok: 1, output_per_mtok: 1, cache_read_per_mtok: null, cache_write_per_mtok: null } });
    await h.save((c) => {
      c.providers[0].accounts![0].effective_rates = [rate("key", "first"), rate("other-key", "second"), rate("account", null)];
      c.providers[0].accounts![1].inference_keys.push({ ...firstKey, id: "shared" });
    });
    const rotated = await h.api.setAccountInferenceKey(P, A, "first", { api_key: key });
    const rotatedRef = h.declaration(rotated).inference_keys[0].key_ref;
    expect(rotatedRef).not.toBe(firstKey.key_ref);
    expect(rotated.keys[firstKey.key_ref]).toBe(true);
    expect(h.declaration(rotated).effective_rates!.map((r) => r.id)).toEqual(["other-key", "account"]);
    expect(rotated.config.models.map((m) => m.weight)).toEqual(initial.config.models.map((m) => m.weight));
    expect(rotated.config.routing).toEqual(initial.config.routing);
    const removed = await h.api.removeAccountInferenceKey(P, A, "second");
    expect(h.declaration(removed).inference_keys.map((k) => k.id)).toEqual(["first"]);
    expect(h.declaration(removed).effective_rates!.map((r) => r.id)).toEqual(["account"]);
    await expect(h.api.removeAccountInferenceKey(P, A, " first ")).rejects.toThrow("unknown inference key");
    await h.api.removeAccountInferenceKey(P, B, "shared");
    const probe = { ...firstKey, id: "probe-orphan" };
    await h.save((c) => { c.providers[0].accounts![1].inference_keys.push(probe); });
    expect((await h.raw()).keys[firstKey.key_ref]).toBe(false);
    expect((await h.raw()).keys[rotatedRef]).toBe(true);
    await h.api.removeAccount(P, A);
    expect((await h.raw()).keys).not.toHaveProperty(rotatedRef);
    await h.assertStored([key]);
    await h.proof("inference-order-rates-weight-cleanup");
  });

  it("rejects invalid inference mutations atomically and enforces the 32-key limit", async () => {
    const h = await setup();
    const key = "synthetic-inference-validation";
    const before = await h.raw();
    for (const id of ["", "bad:id", "bad id", "x".repeat(65)]) await expect(h.api.setAccountInferenceKey(P, A, id, { api_key: key })).rejects.toThrow("inference key id");
    await expect(h.api.setAccountInferenceKey(P, A, "new", {})).rejects.toThrow("needs its secret");
    await expect(h.api.setAccountInferenceKey(P, A, "new", { api_key: "界".repeat(1366) })).rejects.toThrow("4096 bytes");
    await expect(h.api.setAccountInferenceKey(P, A, "new", { api_key: key, priority: 0.5 })).rejects.toThrow("i32");
    await expect(h.api.setAccountInferenceKey(P, "missing", "new", { api_key: key })).rejects.toThrow("unknown account");
    await expect(h.api.removeAccountInferenceKey(P, A, "missing")).rejects.toThrow("unknown inference key");
    expect(await h.raw()).toEqual(before);
    expect(h.persisted).toHaveLength(0);
    await h.save((c) => { c.providers[0].accounts![0].inference_keys = Array.from({ length: 32 }, (_, i) => ({ id: `k${i}`, key_ref: `synthetic:ref:${i}`, enabled: true, priority: i, note: "" })); });
    const full = await h.raw();
    await expect(h.api.setAccountInferenceKey(P, A, "overflow", { api_key: key })).rejects.toThrow("more than 32");
    expect(await h.raw()).toEqual(full);
    await h.api.setAccountInferenceKey(P, A, "k0", { enabled: false, priority: -1 });
    expect(h.declaration(await h.raw()).inference_keys).toHaveLength(32);
    await h.assertStored([key]);
    await h.proof("inference-validation-limit");
  });

  it("records a nonempty API check-in result with account isolation, idempotent repeats and terminal cancellation", async () => {
    const h = await setup();
    const key = "synthetic-checkin-only";
    await expect(h.api.apiCheckin(P, A)).rejects.toThrow("no panel access token");
    await h.api.setAccountKey(P, A, key);
    const before = await h.raw();
    const view = await h.api.apiCheckin(P, A);
    expect(h.observed.at(-1)).toEqual({ command: "api_checkin", args: { providerId: P, accountId: A } });
    expect(view).toMatchObject({ provider_id: P, account_id: A, phase: "succeeded", browser_held: false, awaiting_user: false, failure: null, reward_amount: 0.5, reward_unit: "USD", reward_source: "provider_response" });
    expect(view.schedule).toEqual({ decision: "unknown", next_due_at: null, last_settled_at: null });
    const projected = { ...view, schedule: { decision: "not_due", next_due_at: view.last_completed_at! + 86400, last_settled_at: view.last_completed_at } };
    expect(await h.api.checkinStatus(P, A)).toEqual(projected);
    const after = await h.raw();
    expect(after.checkin!.find((v) => v.account_id === A)).toEqual(projected);
    expect(after.checkin!.find((v) => v.account_id === B)).toEqual(before.checkin!.find((v) => v.account_id === B));
    expect(after.config).toEqual(before.config);
    expect(after.account_events).toEqual(before.account_events);
    expect(after.account_balances).toEqual(before.account_balances);
    view.reward_amount = 999;
    expect((await h.api.checkinStatus(P, A)).reward_amount).toBe(0.5);
    const repeated = await h.api.apiCheckin(P, A);
    expect(repeated.phase).toBe("already_completed");
    expect(repeated.reward_source).toBe("provider_record");
    expect(repeated.schedule).toEqual({ decision: "unknown", next_due_at: null, last_settled_at: null });
    expect(await h.api.cancelCheckin(P, A)).toEqual({ ...repeated, schedule: projected.schedule });
    await h.save((c) => { c.providers[0].accounts![0].enabled = false; });
    await expect(h.api.apiCheckin(P, A)).rejects.toThrow("disabled");
    await expect(h.api.apiCheckin(P, "missing")).rejects.toThrow("unknown account");
    await h.api.removeAccount(P, A);
    await expect(h.api.checkinStatus(P, A)).rejects.toThrow("unknown account");
    expect((await h.raw()).checkin!.some((v) => v.account_id === A)).toBe(false);
    await h.assertStored([key]);
    await h.proof("api-checkin-persisted-report-isolation");
  });

  it("keeps the document and live key presence unchanged when persistence refuses a mutation", async () => {
    const h = await setup();
    const key = "synthetic-storage-denial-only";
    await h.api.setAccountKey(P, A, key);
    await h.api.setAccountInferenceKey(P, A, "first", { api_key: key });
    const preview = await h.api.stageAccountKey(P, A, key);
    const before = await h.raw();
    const count = h.persisted.length;
    h.denyWrites(true);
    for (const mutation of [
      () => h.api.publishAccountKey(preview.publication_id, false),
      () => h.api.setAccountKey(P, A, key),
      () => h.api.clearAccountKey(P, A),
      () => h.api.removeAccount(P, A),
      () => h.api.setAccountInferenceKey(P, A, "first", { api_key: key }),
      () => h.api.setAccountInferenceKey(P, A, "new", { api_key: key }),
      () => h.api.removeAccountInferenceKey(P, A, "first"),
      () => h.save((c) => { c.providers[0].name = "must-not-land"; }),
    ]) {
      await expect(mutation()).rejects.toThrow("storage denied");
      expect(await h.raw()).toEqual(before);
      expect(h.persisted).toHaveLength(count);
    }
    h.denyWrites(false);
    const published = await h.api.publishAccountKey(preview.publication_id, false);
    expect(h.declaration(published).key_ref).not.toBe(h.declaration(before).key_ref);
    await h.assertStored([key, "must-not-land"]);
    await h.proof("storage-denied-atomic");
  });

  it("preserves a reference owned by another provider and deletes it only after the last owner", async () => {
    const h = await setup();
    const key = "synthetic-cross-provider-only";
    const published = await h.api.setAccountKey(P, A, key);
    const ref = h.declaration(published).key_ref;
    const template = structuredClone(h.declaration(published));
    await h.save((c) => {
      c.providers[1].key_ref = ref;
      c.providers[1].accounts = [{ ...template, account_id: A, binding: null }];
    });
    await h.api.clearAccountKey(P, A);
    expect((await h.raw()).keys.dsk).toBe(true);
    expect((await h.raw()).keys[ref]).toBeUndefined(); // Same-provider refs use the provider-id entry.
    await h.api.removeAccount("dsk", A);
    expect((await h.raw()).keys.dsk).toBe(true);
    await h.save((c) => { c.providers[1].key_ref = "synthetic:dsk:replacement"; c.providers[0].accounts![1].key_ref = ref; });
    expect((await h.raw()).keys[ref]).toBe(true);
    await h.api.clearAccountKey(P, B);
    await h.save((c) => { c.providers[0].accounts!.push({ ...template, account_id: "probe-ref", binding: null }); });
    expect((await h.raw()).keys[ref]).toBe(false);
    await h.assertStored([key]);
    await h.proof("cross-provider-shared-ref");
  });

  it("keeps credential presence and ready publications memory-only across a module reload", async () => {
    const h = await setup();
    const key = "synthetic-no-reload-secret";
    const published = await h.api.setAccountKey(P, A, key);
    const ref = h.declaration(published).key_ref;
    const preview = await h.api.stageAccountKey(P, A, key);
    expect(published.keys[ref]).toBe(true);
    await h.assertStored([key]);
    vi.resetModules();
    await import("../mock-bridge");
    const { api } = await import("./api");
    const reloaded = await api.snapshot();
    expect(h.declaration(reloaded).key_ref).toBe(ref);
    expect(reloaded.keys[ref]).toBe(false);
    await expect(api.publishAccountKey(preview.publication_id, true)).rejects.toThrow("unknown binding publication");
    await expect(api.apiCheckin(P, A)).rejects.toThrow("no panel access token");
    expect(JSON.stringify([...h.store.values()])).not.toContain(key);
    // A provider pointing to an account fixture ref must not mint its presence on reload.
    const saved = reloaded.config;
    saved.providers[1].key_ref = ref;
    await api.saveConfig(saved);
    vi.resetModules();
    await import("../mock-bridge");
    const { api: again } = await import("./api");
    expect((await again.snapshot()).keys.dsk).toBe(false);
    console.log("MOCK_ACCOUNT_RELOAD_PROOF=" + JSON.stringify({ publishedReferenceRetained: h.declaration(reloaded).key_ref === ref, credentialPresenceRetained: reloaded.keys[ref], publicationRetained: false, persistedStores: [...h.store.keys()] }));
  });
});
