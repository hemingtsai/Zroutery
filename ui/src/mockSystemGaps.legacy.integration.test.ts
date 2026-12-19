import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import type { PluginInstallation } from "./api";

const registered = vi.hoisted(() => ({ handlers: {} as Record<string, (args: any) => unknown> }));
vi.mock("./test-fixtures/p5-system/mock-runtime", async (original) => {
  const actual = await original<typeof import("./test-fixtures/p5-system/mock-runtime")>();
  return { ...actual, installMockRuntime: (...args: Parameters<typeof actual.installMockRuntime>) => {
    registered.handlers = args[0];
    actual.installMockRuntime(...args);
  } };
});

const root = process.cwd();
const proofs: Record<string, unknown> = {};
const trace: Array<{ command: string; args: unknown; outcome: string; value: unknown }> = [];

async function boot(search = "") {
  vi.resetModules();
  const values = new Map<string, string>();
  const events = new Map<string, Set<(event: unknown) => void>>();
  vi.stubGlobal("window", {
    location: { search },
    addEventListener(name: string, handler: (event: unknown) => void) {
      if (!events.has(name)) events.set(name, new Set());
      events.get(name)!.add(handler);
    },
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: () => null });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("fetch", () => { throw new Error("network forbidden in mock proof"); });
  await import("./test-fixtures/p5-system/mock-bridge");
  const runtime = (window as any).__TAURI_INTERNALS__;
  const invoke = runtime.invoke.bind(runtime);
  // Observe the actual runtime; no command is replaced and no reply is synthesized here.
  runtime.invoke = async (command: string, args: unknown = {}) => {
    try {
      const value = await invoke(command, args);
      trace.push({ command, args, outcome: "resolved", value: structuredClone(value) });
      return value;
    } catch (error) {
      trace.push({ command, args, outcome: "rejected", value: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
  const mod = await import("./api");
  return { ...mod, values, runtime, emit: (name: string, detail: unknown) => events.get(name)?.forEach((fn) => fn({ detail })) };
}

describe("six system gaps through installMockRuntime, bridge and original API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (process.env.MOCK_SYSTEM_GAPS_PROOF === "1") console.log(`MOCK_SYSTEM_GAPS_PROOF=${JSON.stringify({ proofs, trace })}`);
  });

  it("keeps valid initial/current deep links, emits later links and tears down subscriptions", async () => {
    let app = await boot();
    expect(await app.deepLinkCurrent()).toBeNull();
    app = await boot("?mockDeepLink=" + encodeURIComponent("https://providers"));
    expect(await app.deepLinkCurrent()).toBeNull();
    app = await boot("?mockDeepLink=" + encodeURIComponent("zroutery://providers/accounts"));
    const navigation = await import("./navigation");
    expect(navigation.routeForDeepLink(await app.deepLinkCurrent() ?? "")).toBe("accounts");
    const links: string[] = [];
    const off = await app.onDeepLink((url) => links.push(url));
    app.emit(app.DEEP_LINK_EVENT, "https://models");
    app.emit(app.DEEP_LINK_EVENT, "not a URL");
    app.emit(app.DEEP_LINK_EVENT, { payload: "zroutery://models" });
    expect(links).toEqual([]);
    expect(await app.deepLinkCurrent()).toBe("zroutery://providers/accounts");
    app.emit(app.DEEP_LINK_EVENT, "zroutery://models/routing");
    expect(links).toEqual(["zroutery://models/routing"]);
    expect(await app.deepLinkCurrent()).toBe("zroutery://models/routing");
    await off();
    app.emit(app.DEEP_LINK_EVENT, "zroutery://settings");
    expect(links).toHaveLength(1);
    expect(await app.deepLinkCurrent()).toBe("zroutery://settings");
    expect(navigation.routeForDeepLink("zroutery://not-a-page")).toBeNull();
    const second: string[] = [];
    const off2 = await app.onDeepLink((url) => second.push(url));
    app.emit(app.DEEP_LINK_EVENT, "zroutery://overview");
    expect(second).toEqual(["zroutery://overview"]);
    await off2();
    proofs.deep_link_current = { initial: "zroutery://providers/accounts", current: await app.deepLinkCurrent(), invalid_scheme_ignored: true, unlisten_isolated: true, repeat_registration: true };
  });

  it("reads nonempty scoped announcements and model/group quotes without changing config", async () => {
    const { api, values } = await boot();
    const before = await api.snapshot();
    expect(before.newapi_available).toBe(true);
    const announcements = await api.fetchNewapiAnnouncements("relay-main", "acct-0");
    const prices = await api.previewNewapiPricing("relay-main", "acct-0");
    expect(announcements).toHaveLength(1);
    expect(announcements[0].content).toContain("Synthetic");
    expect(new Set(prices.map((price) => price.group))).toEqual(new Set(["default", "vip"]));
    expect(prices.filter((price) => price.group === "default").map((price) => price.model)).toEqual(
      before.config.models.filter((model) => model.provider_id === "relay-main").map((model) => model.upstream_model),
    );
    expect(prices.every((price) => price.model && price.input_per_mtok! > 0 && price.output_per_mtok! > 0)).toBe(true);
    announcements[0].content = "caller edit";
    prices[0].group = "caller edit";
    expect((await api.fetchNewapiAnnouncements("relay-main", "acct-1"))[0].content).not.toBe("caller edit");
    expect((await api.previewNewapiPricing("relay-main", "acct-1"))[0].group).toBe("default");
    for (const read of [api.fetchNewapiAnnouncements, api.previewNewapiPricing]) {
      await expect(read("missing", null)).rejects.toThrow("unknown provider");
      await expect(read("relay-main", "missing")).rejects.toThrow("unknown account");
      await expect(read("dsk", null)).rejects.toThrow("mock_newapi_panel_unavailable");
    }
    expect((await api.snapshot()).config).toEqual(before.config);
    expect(values.size).toBe(0);
    const next = structuredClone(before.config);
    next.providers[0].accounts![1].maintenance.panel_url = "https://unavailable.example.invalid";
    await api.saveConfig(next);
    await expect(api.previewNewapiPricing("relay-main", "acct-1")).rejects.toThrow("mock_newapi_panel_unavailable");
    expect((await api.previewNewapiPricing("relay-main", "acct-0")).length).toBeGreaterThan(0);
    proofs.fetch_newapi_announcements = { nonempty: true, readonly: true, fresh: true, scope_errors: true };
    proofs.preview_newapi_pricing = { models: [...new Set(prices.map((price) => price.model))], groups: ["default", "vip"], readonly: true, sibling_error_isolated: true };
  });

  it("uses the exact NewApiPanel read handler to isolate stale errors, generations and accounts", async () => {
    const { api } = await boot();
    const initial = await api.snapshot();
    const source = readFileSync(resolve(root, "src/pages/NewApiPanel.tsx"), "utf8");
    const read = source.match(/  const readPanel = async \(\) => \{[\s\S]*?\n  \};/);
    const effect = source.match(/  useEffect\(\(\) => \{([\s\S]*?)\n  \}, \[provider.id, provider.base_url, accountId, panelUrl\]\);/);
    expect(read).not.toBeNull();
    expect(effect).not.toBeNull();
    const state: Record<string, any> = { announcements: null, prices: null, announcementError: null, pricingError: null, loading: false, group: "default" };
    const env: Record<string, any> = { api, provider: initial.config.providers[0], accountId: "acct-0", selectedAccount: initial.config.providers[0].accounts![0], generation: { current: 0 }, errorText: (e: any) => e.message };
    for (const key of ["announcements", "prices", "announcementError", "pricingError", "loading", "group", "keyId"]) {
      env[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value: any) => { state[key] = typeof value === "function" ? value(state[key]) : value; };
    }
    const methods = runInNewContext(read![0] + `\nfunction changeScope() { ${effect![1]} }\n({readPanel,changeScope})`, env);
    // Both calls execute real handlers; switching scope invalidates the first in-flight generation.
    const old = methods.readPanel();
    env.accountId = "missing";
    env.selectedAccount = undefined;
    methods.changeScope();
    const freshError = methods.readPanel();
    await Promise.all([old, freshError]);
    expect(state.announcements).toBeNull();
    expect(state.prices).toBeNull();
    expect(state.announcementError).toContain("unknown account");
    expect(state.pricingError).toContain("unknown account");
    env.accountId = "acct-1";
    env.selectedAccount = initial.config.providers[0].accounts![1];
    methods.changeScope();
    expect(state.announcementError).toBeNull();
    expect(state.pricingError).toBeNull();
    await methods.readPanel();
    expect(state.announcements.length).toBeGreaterThan(0);
    expect(state.prices.length).toBeGreaterThan(0);
    const first = state.prices;
    await Promise.all([methods.readPanel(), methods.readPanel()]);
    expect(state.prices).toEqual(first);
    expect(state.prices).not.toBe(first);
    env.accountId = "missing";
    methods.changeScope();
    const staleError = methods.readPanel();
    env.accountId = "acct-0";
    env.selectedAccount = initial.config.providers[0].accounts![0];
    methods.changeScope();
    await Promise.all([staleError, methods.readPanel()]);
    expect(state.announcementError).toBeNull();
    expect(state.pricingError).toBeNull();
    expect(state.announcements.length).toBeGreaterThan(0);
    const inFlight = methods.readPanel();
    methods.changeScope()(); // Actual cleanup increments generation before completion.
    await inFlight;
    expect(state.announcements).toBeNull();
    expect(state.prices).toBeNull();
    proofs.newapi_generation = { source_handler: true, old_success_cannot_replace_new_error: true, old_error_cannot_replace_new_success: true, error_cleared_on_scope_change: true, repeated_generation: true, cleanup_isolated: true, real_react_or_browser: "UNRUN" };
  });

  it("requires the real GatewayPane confirmation and rotates only in-memory synthetic token/hint", async () => {
    const { api, values } = await boot();
    const before = await api.snapshot();
    const original = await api.revealToken();
    expect(original).toMatch(/^mock-only-not-a-credential-/);
    const source = readFileSync(resolve(root, "src/pages/settings/gateway.tsx"), "utf8");
    const click = source.match(/onClick=\{\(\) =>\s*(setConfirm\(\{\s*title: t\("confirm.regenerate_token"\)[\s\S]*?\n\s*\}\))\s*\}/);
    expect(click).not.toBeNull();
    let confirmation: any;
    let revealed: string | null = original;
    let calls = 0;
    let work: Promise<unknown> | undefined;
    runInNewContext(click![1], { t: (key: string) => key, api, setConfirm: (value: unknown) => { confirmation = value; }, setRevealed: (value: string | null) => { revealed = value; }, run: (task: () => Promise<unknown>) => { calls++; return work = task(); } });
    expect(calls).toBe(0);
    expect(await api.revealToken()).toBe(original); // Opening/cancelling the dialog is not rotation.
    expect(confirmation.danger).toBe(true);
    confirmation.onConfirm();
    await work;
    expect(calls).toBe(1);
    expect(revealed).toBeNull();
    const first = await api.snapshot();
    const synthetic = await api.revealToken();
    expect(first.server.token_hint).not.toBe(before.server.token_hint);
    expect(synthetic).not.toBe(original);
    expect(JSON.stringify(first)).not.toContain(synthetic);
    expect(first.config.server.auth_token).toBe("");
    const second = await api.regenerateToken();
    expect(second.server.token_hint).not.toBe(first.server.token_hint);
    expect((await api.snapshot()).server.token_hint).toBe(second.server.token_hint);
    expect(second.config).toEqual(before.config);
    expect(values.size).toBe(0);
    await expect((await boot()).api.revealToken()).resolves.toBe(original);
    proofs.regenerate_token = { actual_confirmation_handler: true, cancelled_does_not_rotate: true, repeated_hint_changes: [before.server.token_hint, first.server.token_hint, second.server.token_hint], config_and_storage_unchanged: true, synthetic_only: true, real_credential: "UNRUN" };
  });

  it("actually releases only the exact wallet tuple and keeps unrelated holds and config", async () => {
    const { api, values } = await boot();
    const before = await api.snapshot();
    expect(before.wallet_holds).toHaveLength(5);
    const released = await api.releaseWalletHold("relay-main", "acct-0", "mock-key");
    expect(released.wallet_holds).toEqual(before.wallet_holds.filter((hold) => hold.key_id !== "mock-key"));
    expect((await api.snapshot()).wallet_holds).toEqual(released.wallet_holds);
    expect((await api.releaseWalletHold("relay-main", "acct-0", "mock-key")).wallet_holds).toEqual(released.wallet_holds);
    const account = await api.releaseWalletHold("relay-main", "acct-0");
    expect(account.wallet_holds.some((hold) => hold.account_id === "acct-1")).toBe(true);
    expect(account.wallet_holds.some((hold) => hold.provider_id === "relay-main" && hold.account_id === null)).toBe(true);
    await expect(api.releaseWalletHold("missing")).rejects.toThrow("unknown provider");
    expect((await api.snapshot()).wallet_holds).toEqual(account.wallet_holds);
    const provider = await api.releaseWalletHold("relay-main");
    expect(provider.wallet_holds).toHaveLength(2);
    expect(provider.wallet_holds.some((hold) => hold.provider_id === "dsk")).toBe(true);
    provider.wallet_holds.length = 0;
    expect((await api.snapshot()).wallet_holds).toHaveLength(2);
    expect((await api.snapshot()).config).toEqual(before.config);
    expect(values.size).toBe(0);
    proofs.release_wallet_hold = { initial: before.wallet_holds, after_key: released.wallet_holds, after_account: account.wallet_holds, final: (await api.snapshot()).wallet_holds, exact_tuple: true, duplicate_idempotent: true, unknown_provider_rejected: true };
  });

  it("reloads the existing plugin registry state, sweeps synthetic stale profiles once and never claims native worker proof", async () => {
    const { api, runtime } = await boot();
    expect(await api.reloadPlugins()).toEqual({ worker_found: false, sandbox: "unavailable", cleaned_profiles: 0 });
    expect(await api.plugins()).toEqual([]);
    const { createPluginHandlers } = await import("./test-fixtures/p5-system/handlers/plugins");
    const { installMockRuntime } = await import("./test-fixtures/p5-system/mock-runtime");
    const snapshot = await api.snapshot();
    const manifest = { manifest_version: 1, id: "org.mock.runtime", version: "1.0.0", name: { en: "Synthetic runtime" }, host_api: { major: 1, minor: 0 }, runtime: { engine: "quickjs", entries: {} }, requires: [], permissions: [], contributions: {} };
    const registry = [ { installation_id: "runtime-a", plugin_id: manifest.id, package_digest: "mock-digest", version: "1.0.0", enabled: true, grant_epoch: "1", permissions: [], manifest, sandbox_available: false, previous_digest: null, diagnostic: null } ] as unknown as PluginInstallation[];
    const reloadState = { worker_found: true, sandbox: "verified" as "verified" | "unavailable", profiles: new Map([["active", "runtime-a"], ["stale", "gone"]]), failure: undefined as string | undefined };
    let next = 1;
    // Only the factory's inputs are synthetic; invoke/install/runtime/wrappers and handlers remain real.
    installMockRuntime(createPluginHandlers({ getConfig: () => snapshot.config, setConfig: () => { throw new Error("reload must not write config"); }, snapshot: () => snapshot, registry, reloadState }), () => next++);
    const first = await api.reloadPlugins();
    expect(first).toEqual({ worker_found: true, sandbox: "verified", cleaned_profiles: 1 });
    expect(reloadState.profiles).toEqual(new Map([["active", "runtime-a"]]));
    expect((await api.plugins())[0]).toMatchObject({ enabled: true, sandbox_available: true, diagnostic: null, grant_epoch: "1" });
    const exposed = await api.plugins();
    exposed[0].enabled = false;
    expect((await api.plugins())[0].enabled).toBe(true);
    expect((await api.reloadPlugins()).cleaned_profiles).toBe(0);
    reloadState.failure = "plugin_crashed";
    await expect(api.reloadPlugins()).rejects.toThrow("plugin_crashed");
    expect(reloadState.profiles.size).toBe(1);
    expect((await api.plugins())[0]).toMatchObject({ enabled: true, sandbox_available: true });
    reloadState.failure = undefined;
    reloadState.worker_found = false;
    const missing = await api.reloadPlugins();
    expect(missing).toEqual({ worker_found: false, sandbox: "unavailable", cleaned_profiles: 0 });
    expect((await api.plugins())[0].diagnostic).toBe("sandbox_unavailable");
    reloadState.worker_found = true;
    reloadState.sandbox = "unavailable";
    expect((await api.reloadPlugins()).sandbox).toBe("unavailable");
    await api.disablePlugin("runtime-a");
    expect((await api.reloadPlugins()).cleaned_profiles).toBe(1);
    expect(reloadState.profiles.size).toBe(0);
    await expect(api.disablePlugin("missing")).rejects.toThrow("permission_denied");
    await api.removePlugin("runtime-a");
    expect(await api.plugins()).toEqual([]);
    expect((await api.reloadPlugins()).cleaned_profiles).toBe(0);
    expect(runtime).not.toBe((window as any).__TAURI_INTERNALS__);
    proofs.reload_plugins = { default: { worker_found: false, sandbox: "unavailable", cleaned_profiles: 0 }, simulated_verified: first, simulated_missing_worker: missing, simulated_crash_rejected_without_state_change: true, sweep_repeat: [1, 0, 1, 0], registry_mutations_observed: true, actual_native_worker_sandbox_ledger: "UNRUN" };
  });

  it("keeps all eighteen other gaps explicit rather than manufacturing successes", async () => {
    const app = await boot();
    const names = ["src/api/commands.ts", "src/api/events.ts"].flatMap((file) =>
      [...readFileSync(resolve(root, file), "utf8").matchAll(/invokeCommand(?:<[^;]*?>)?\(\s*"([a-z_]+)"/g)].map((match) => match[1]),
    );
    expect(new Set(names).size).toBe(113);
    const installed = Object.keys(registered.handlers);
    expect(installed.filter((command) => !command.startsWith("plugin:")).length).toBe(95);
    expect(installed.filter((command) => command.startsWith("plugin:")).length).toBe(2);
    const remaining = ["api_checkin", "clear_account_key", "clear_imported_usage_scoped", "discard_account_key", "export_imported_history", "export_imported_history_file", "plugin_client_apply", "plugin_client_list", "plugin_client_preview", "plugin_client_release", "publish_account_key", "query_imported_history", "remove_account", "remove_account_inference_key", "set_account_inference_key", "set_account_key", "stage_account_key", "trip_model_health"];
    for (const command of remaining) {
      await expect(app.runtime.invoke(command)).rejects.toThrow(`mock-bridge: no fixture for ${command}`);
    }
    expect([...new Set(names)].filter((name) => !installed.includes(name)).sort()).toEqual(remaining);
    proofs.remaining = { api_count: new Set(names).size, installed_app_fixture_count: installed.filter((command) => !command.startsWith("plugin:")).length, installed_event_fixture_count: installed.filter((command) => command.startsWith("plugin:")).length, installed_commands: installed.sort(), candidate_missing: remaining, baseline_missing: 19, boundary: "Presence count is not semantic coverage. Frozen G1 remains 89+2 / 19." };
  });
});
