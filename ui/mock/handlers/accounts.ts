import type { Account, AccountBinding, AppConfig, BindingPreview, CheckinView, Provider, RemoteIdentity } from "../../src/api";
import type { MockHandlers } from "../../mock-runtime";

/** Private browser fixtures: only reference presence is retained, never input keys. */
export function createAccountHandlers({ getConfig, setConfig, snapshot, now }: {
  getConfig: () => AppConfig;
  setConfig: (config: AppConfig) => void;
  snapshot: () => unknown;
  now: number;
}) {
  const present = new Set(["zroutery/anthropic/relay-main", "zroutery/openai/dsk"]);
  const reports = new Map<string, { report: Omit<CheckinView, "schedule">; settledAt: number }>();
  const publications = new Map<string, {
    providerId: string; accountId: string; previousVersion: string; previousRef: string;
    stagedRef: string; binding: AccountBinding; phase: "ready" | "published" | "discarded";
  }>();
  let serial = 0;
  const pair = (providerId: string, accountId: string) => JSON.stringify([providerId, accountId]);
  const checkinScope = (a: Account) => JSON.stringify([a.binding?.generation ?? null, a.binding?.identity_revision ?? null, a.probe_kind ?? "new_api"]);
  const observedScopes = new Map(getConfig().providers.flatMap((p) => (p.accounts ?? []).map((a) => [pair(p.id, a.account_id), checkinScope(a)] as const)));
  // Canned seed observations belong only to the original unbound declarations;
  // a persisted incarnation must not gain those observations on a page reload.
  const invalidatedSeeds = new Set(getConfig().providers.flatMap((p) => (p.accounts ?? [])
    .filter((a) => a.binding != null).map((a) => pair(p.id, a.account_id))));
  const lookup = (config: AppConfig, providerId: string, accountId: string): [Provider, Account] => {
    const provider = config.providers.find((p) => p.id === providerId);
    if (!provider) throw new Error(`unknown provider \`${providerId}\``);
    const account = provider.accounts?.find((a) => a.account_id === accountId);
    if (!account) throw new Error(`unknown account \`${accountId}\` on provider \`${providerId}\``);
    return [provider, account];
  };
  const refs = (config: AppConfig) => new Set([
    ...config.providers.flatMap((p) => [p.key_ref, ...(p.accounts ?? []).flatMap((a) => [a.key_ref, ...a.inference_keys.map((k) => k.key_ref)])]),
    ...(config.plugin_instances ?? []).flatMap((p) => p.credentials.flatMap((c) => c && typeof c === "object" && "key_ref" in c && typeof c.key_ref === "string" ? [c.key_ref] : [])),
  ].filter(Boolean));
  const fresh = (prefix: string) => {
    let ref: string;
    do { ref = `${prefix}:mock-${++serial}`; } while (present.has(ref) || refs(getConfig()).has(ref));
    return ref;
  };
  const forget = (candidates: string[]) => {
    const live = refs(getConfig());
    for (const ref of candidates) if (!live.has(ref)) present.delete(ref);
  };
  const version = (a: Account) => a.binding
    ? `${a.binding.generation}:${a.binding.credential_revision}:${a.binding.identity_revision}`
    : `legacy:${a.key_ref}:${a.maintenance.new_api_user ?? ""}`;
  const binding = (): AccountBinding => ({ generation: fresh("binding"), credential_revision: 0, identity_revision: 0, verification: "pending", identity: null, reason: null });
  const root = (p: Provider, a: Account) => {
    let value = (a.maintenance.panel_url?.trim() || p.base_url.trim()).replace(/\/+$/, "");
    while (/\/(v1|api)$/.test(value)) value = value.replace(/\/(v1|api)$/, "").replace(/\/+$/, "");
    if (!a.maintenance.panel_url?.trim() && value.toLowerCase() === "https://ps.air-outer.com") value = "https://agentrouter.org";
    let parsed: URL;
    try { parsed = new URL(value); } catch { throw new Error("base_url is not a valid URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("base_url must start with http:// or https://");
    if (!parsed.hostname) throw new Error("base_url has no host");
    if (parsed.username || parsed.password || /^https?:\/\/[^/?#]*:@/i.test(value)) throw new Error("base_url must not embed credentials");
    if (parsed.href.includes("?") || parsed.href.includes("#")) throw new Error("base_url must not carry a query string or fragment");
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
  };
  const changed = (a: Account, identity: RemoteIdentity | null) => !!identity && (a.binding?.identity
    ? a.binding.identity.panel_root.replace(/\/+$/, "") !== identity.panel_root.replace(/\/+$/, "") || a.binding.identity.user_id !== identity.user_id
    : a.maintenance.new_api_user !== null && a.maintenance.new_api_user !== identity.user_id);
  const secret = (value: string, panel: boolean) => {
    const trimmed = value.trim();
    if (!trimmed || new TextEncoder().encode(trimmed).length > 4096 || (panel && /\s/u.test(trimmed))) {
      throw new Error(panel ? "the panel token is empty, too long or contains whitespace" : "the inference key exceeds 4096 bytes");
    }
    return trimmed;
  };
  const stage = (providerId: string, accountId: string, apiKey: string, userId?: string | null): BindingPreview => {
    const token = secret(apiKey, true);
    const [p, a] = lookup(getConfig(), providerId, accountId);
    if (a.probe_kind === "sub2api") throw new Error("mock-bridge: Sub2API binding verification is not modeled");
    // A fixed response fixture, not an identity decoded from the token or user hint.
    const identity: RemoteIdentity | null = a.probe_kind === "none" ? null : {
      panel_root: root(p, a), user_id: "101", username: "mock-user", group: "default",
      verified_at: now, source: "mock fixture (no HTTP verification)",
    };
    if (identity) {
      if (/\p{Cc}/u.test(token)) throw new Error("api_key must not contain whitespace or control characters");
      if (token.startsWith("sk-")) throw new Error("the stored credential is a relay API key, not a panel access token");
      if (userId != null && userId !== identity.user_id) throw new Error("the verified remote identity does not match New-Api-User");
    }
    const next = structuredClone(a.binding ?? binding());
    next.credential_revision++;
    const identityChanged = changed(a, identity);
    if (identityChanged || (!a.binding?.identity && identity)) next.identity_revision++;
    next.identity = identity;
    next.verification = identity ? "verified" : "pending";
    next.reason = identity ? null : "no identity probe declared; credential remains pending verification";
    const stagedRef = fresh(`provider:${providerId}:account:${accountId}:binding`);
    const publicationId = stagedRef.slice(stagedRef.lastIndexOf(":") + 1);
    publications.set(publicationId, { providerId, accountId, previousVersion: version(a), previousRef: a.key_ref, stagedRef, binding: next, phase: "ready" });
    present.add(stagedRef);
    return structuredClone({ publication_id: publicationId, identity, verification: next.verification, identity_changed: identityChanged, previous_identity: a.binding?.identity ?? null, reason: next.reason });
  };
  const publication = (id: string) => {
    const value = publications.get(id);
    if (!value) throw new Error("unknown binding publication");
    return value;
  };
  const discard = (id: string) => {
    const value = publication(id);
    forget([value.stagedRef]);
    value.phase = "discarded";
    return null;
  };
  const publish = (id: string, confirm: boolean) => {
    const value = publication(id);
    if (value.phase !== "ready") throw new Error("binding publication is not ready");
    const config = structuredClone(getConfig());
    const a = config.providers.find((p) => p.id === value.providerId)?.accounts?.find((a) => a.account_id === value.accountId);
    if (!a) throw new Error("the account was removed before binding publication");
    if (a.probe_kind === "sub2api") throw new Error("mock-bridge: Sub2API binding publication is not modeled");
    if (version(a) !== value.previousVersion) throw new Error("the account changed before binding publication; discard this preview and retry");
    const panel = a.maintenance.panel_url?.trim();
    if (panel && value.binding.identity && panel.replace(/\/+$/, "") !== value.binding.identity.panel_root.replace(/\/+$/, "")) throw new Error("the panel root changed after identity verification; create a new preview");
    if (changed(a, value.binding.identity) && !confirm) throw new Error("remote identity changed; explicit confirmation is required");
    if (!present.has(value.stagedRef)) throw new Error("the staged credential is no longer available");
    a.key_ref = value.stagedRef;
    a.binding = structuredClone(value.binding);
    a.maintenance.new_api_user = value.binding.identity?.user_id ?? null;
    setConfig(config);
    value.phase = "published";
    forget([value.previousRef]);
    return snapshot();
  };
  const expire = (a: Account, keyId: string) => {
    if (a.effective_rates) a.effective_rates = a.effective_rates.filter((rate) => rate.inference_key_id !== keyId);
  };
  const checkinReport = (a: Account, stored: { report: Omit<CheckinView, "schedule">; settledAt: number }): CheckinView => {
    const interval = a.maintenance.checkin_interval_secs;
    const enabled = a.maintenance.checkin_enabled;
    return structuredClone({ ...stored.report, schedule: {
      decision: !enabled ? "disabled" : interval != null && interval > 0 ? "not_due" : "no_policy",
      next_due_at: enabled && interval != null && interval > 0 ? stored.settledAt + interval : null,
      last_settled_at: stored.settledAt,
    } });
  };
  const handlers: MockHandlers = {
    stage_account_key: (args: { providerId: string; accountId: string; apiKey: string; userId?: string | null }) => stage(args.providerId, args.accountId, args.apiKey, args.userId),
    publish_account_key: (args: { publicationId: string; confirmIdentityChange: boolean }) => publish(args.publicationId, args.confirmIdentityChange),
    discard_account_key: (args: { publicationId: string }) => discard(args.publicationId),
    set_account_key: (args: { providerId: string; accountId: string; apiKey: string }) => {
      if (!args.apiKey.trim()) throw new Error("the API key is empty");
      if (new TextEncoder().encode(args.apiKey.trim()).length > 4096) throw new Error("the API key exceeds 4096 bytes");
      const preview = stage(args.providerId, args.accountId, args.apiKey);
      if (preview.identity_changed) {
        discard(preview.publication_id);
        throw new Error("the token belongs to a different remote identity; use the binding preview and explicitly confirm the identity change");
      }
      return publish(preview.publication_id, false);
    },
    clear_account_key: (args: { providerId: string; accountId: string }) => {
      const config = structuredClone(getConfig());
      const [p, a] = lookup(config, args.providerId, args.accountId);
      if (!a.key_ref || a.key_ref === p.key_ref) return snapshot();
      const old = a.key_ref;
      a.key_ref = fresh(`provider:${p.id}:account:${a.account_id}:missing`);
      a.binding = structuredClone(a.binding ?? binding());
      a.binding.credential_revision++;
      a.binding.verification = "pending";
      a.binding.reason = "panel token removed";
      setConfig(config);
      forget([old]);
      return snapshot();
    },
    remove_account: (args: { providerId: string; accountId: string }) => {
      const config = structuredClone(getConfig());
      const [p, a] = lookup(config, args.providerId, args.accountId);
      p.accounts = p.accounts!.filter((item) => item !== a);
      setConfig(config);
      forget([a.key_ref, ...a.inference_keys.map((key) => key.key_ref)]);
      return snapshot();
    },
    set_account_inference_key: (args: { providerId: string; accountId: string; keyId: string; apiKey?: string | null; priority?: number | null; enabled?: boolean | null; note?: string | null }) => {
      const id = args.keyId.trim();
      if (!id) throw new Error("the inference key id is empty");
      if (Array.from(id).length > 64) throw new Error("the inference key id exceeds 64 characters");
      if (/[:\s]/u.test(id)) throw new Error("the inference key id cannot contain `:` or whitespace");
      const supplied = !!args.apiKey?.trim();
      if (supplied) secret(args.apiKey!, false);
      if (args.priority != null && (!Number.isInteger(args.priority) || args.priority < -2147483648 || args.priority > 2147483647)) throw new Error("inference key priority must be an i32");
      const config = structuredClone(getConfig());
      const [, a] = lookup(config, args.providerId, args.accountId);
      let key = a.inference_keys.find((k) => k.id === id);
      const old = key?.key_ref ?? "";
      if (!key) {
        if (!supplied) throw new Error("a new inference key needs its secret");
        if (a.inference_keys.length >= 32) throw new Error("an account cannot hold more than 32 inference keys");
        key = { id, key_ref: "", priority: 0, enabled: true, note: "" };
        a.inference_keys.push(key);
      }
      if (args.priority != null) key.priority = args.priority;
      if (args.enabled != null) key.enabled = args.enabled;
      if (args.note != null) key.note = Array.from(args.note).slice(0, 200).join("");
      if (supplied) {
        key.key_ref = fresh(`provider:${args.providerId}:account:${args.accountId}:inference:${id}`);
        expire(a, id);
      }
      setConfig(config);
      if (supplied) present.add(key.key_ref);
      forget([old]);
      return snapshot();
    },
    remove_account_inference_key: (args: { providerId: string; accountId: string; keyId: string }) => {
      const config = structuredClone(getConfig());
      const [, a] = lookup(config, args.providerId, args.accountId);
      const index = a.inference_keys.findIndex((key) => key.id === args.keyId);
      if (index < 0) throw new Error(`unknown inference key \`${args.keyId}\` on account \`${args.accountId}\``);
      const [key] = a.inference_keys.splice(index, 1);
      expire(a, args.keyId);
      setConfig(config);
      forget([key.key_ref]);
      return snapshot();
    },
    api_checkin: (args: { providerId: string; accountId: string }): CheckinView => {
      const [p, a] = lookup(getConfig(), args.providerId, args.accountId);
      if (a.probe_kind === "sub2api") throw new Error("mock-bridge: Sub2API check-in is not modeled");
      if (!p.enabled || !a.enabled) throw new Error("check-in is disabled for this provider or account");
      if (!present.has(a.key_ref.trim() || p.key_ref)) throw new Error("no panel access token is stored for this account");
      const key = pair(p.id, a.account_id);
      const previous = reports.get(key);
      const view: CheckinView = {
        provider_id: p.id, account_id: a.account_id, phase: previous ? "already_completed" : "succeeded",
        browser_held: false, awaiting_user: false, failure: null,
        reward_amount: 0.5, reward_unit: "USD", reward_source: previous ? "provider_record" : "provider_response", last_completed_at: now,
        schedule: { decision: "unknown", next_due_at: null, last_settled_at: null },
      };
      const { schedule: _schedule, ...report } = view;
      reports.set(key, { report, settledAt: now });
      return structuredClone(view);
    },
  };
  return {
    handlers,
    keys: () => {
      const keys: Record<string, boolean> = {};
      for (const p of getConfig().providers) {
        keys[p.id] = present.has(p.key_ref);
        for (const a of p.accounts ?? []) {
          if (a.key_ref && a.key_ref !== p.key_ref) keys[a.key_ref] = present.has(a.key_ref);
          for (const key of a.inference_keys) if (key.key_ref) keys[key.key_ref] = present.has(key.key_ref);
        }
      }
      return keys;
    },
    // Called by the shared config writer only after persistent storage succeeds.
    configPublished: (config: AppConfig) => {
      const scopes = new Map(config.providers.flatMap((p) => (p.accounts ?? []).map((a) => [pair(p.id, a.account_id), checkinScope(a)] as const)));
      for (const [key, scope] of observedScopes) if (scopes.get(key) !== scope) {
        reports.delete(key);
        invalidatedSeeds.add(key);
      }
      observedScopes.clear();
      for (const [key, scope] of scopes) observedScopes.set(key, scope);
    },
    checkins: (seed: CheckinView[]) => getConfig().providers.flatMap((p) => (p.accounts ?? []).map((a) => {
      const stored = reports.get(pair(p.id, a.account_id));
      return stored ? checkinReport(a, stored) : structuredClone((!invalidatedSeeds.has(pair(p.id, a.account_id)) && (a.probe_kind ?? "new_api") === "new_api"
        ? seed.find((v) => v.provider_id === p.id && v.account_id === a.account_id) : undefined) ?? {
        provider_id: p.id, account_id: a.account_id, phase: "idle", browser_held: false, awaiting_user: false, failure: null,
        reward_amount: null, reward_unit: null, reward_source: null, last_completed_at: null,
        schedule: { decision: a.maintenance.checkin_enabled ? "needs_first_observation" : "disabled", next_due_at: null, last_settled_at: null },
      });
    })),
    checkinStatus: (args: { providerId: string; accountId: string }) => {
      const [, a] = lookup(getConfig(), args.providerId, args.accountId);
      const report = reports.get(pair(args.providerId, args.accountId));
      return report ? checkinReport(a, report) : undefined;
    },
    // The existing save_config seam must not roll back backend-owned bindings.
    prepareConfig: (config: AppConfig) => {
      for (const p of config.providers) for (const a of p.accounts ?? []) {
        const old = getConfig().providers.find((item) => item.id === p.id)?.accounts?.find((item) => item.account_id === a.account_id);
        if (old) {
          if (JSON.stringify(a.binding ?? null) !== JSON.stringify(old.binding ?? null) || (old.binding && a.key_ref !== old.key_ref)) throw new Error("the account binding changed since this configuration was read; refresh before saving");
        } else {
          a.binding = binding();
          a.probe_kind ??= "none";
          if (!a.key_ref.trim()) a.key_ref = fresh(`provider:${p.id}:account:${a.account_id}:unbound`);
        }
      }
      return config;
    },
  };
}
