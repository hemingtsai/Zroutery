import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, CheckinView } from "./api";

const P = "relay-main";
const A = "acct-0";
const UNKNOWN = { decision: "unknown", next_due_at: null, last_settled_at: null };

async function setup() {
  const store = new Map<string, string>();
  const writes: string[] = [];
  vi.stubGlobal("window", { location: { search: "" } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); writes.push(value); },
    removeItem: (key: string) => store.delete(key),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: () => null });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await import("../mock-bridge");
  const { api } = await import("./api");
  const runtime = (window as any).__TAURI_INTERNALS__;
  const original = runtime.invoke.bind(runtime);
  const commands: string[] = [];
  vi.spyOn(runtime, "invoke").mockImplementation((...input: unknown[]) => {
    commands.push(input[0] as string);
    return original(...input);
  });
  const save = async (edit: (config: AppConfig) => void) => {
    const config = (await api.snapshot()).config;
    edit(config);
    return api.saveConfig(config);
  };
  const rows = async () => {
    const snapshot = await api.snapshot();
    return snapshot.checkin!;
  };
  const read = async () => {
    const status = await api.checkinStatus(P, A);
    const snapshot = (await rows()).find((view) => view.provider_id === P && view.account_id === A)!;
    return { status, snapshot };
  };
  return { api, store, writes, commands, save, read, rows };
}

describe("R1-R4 account fixture local-boundary regressions through the original wrappers", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

  it("R1 rejects C0, DEL and C1 controls for NewAPI without publication or persistence, retaining the no-probe distinction", async () => {
    const h = await setup();
    const before = await h.api.snapshot();
    const controls = [0x00, 0x01, 0x1f, 0x7f, 0x80, 0x85, 0x9f];
    for (const codepoint of controls) {
      const token = `synthetic${String.fromCodePoint(codepoint)}refusal`;
      await expect(h.api.stageAccountKey(P, A, token)).rejects.toThrow(/control characters|panel token/);
      await expect(h.api.setAccountKey(P, A, token)).rejects.toThrow(/control characters|panel token/);
      expect(await h.api.snapshot()).toEqual(before);
      expect(h.writes).toHaveLength(0);
    }
    const allowed = await h.api.stageAccountKey(P, A, "synthetic-accepted-after-refusal");
    expect(allowed.publication_id).toBe("mock-2"); // Refusals did not create a staged publication.
    await h.api.discardAccountKey(allowed.publication_id);
    await h.save((c) => { c.providers[0].accounts![0].probe_kind = "none"; });
    const count = h.writes.length;
    const noProbe = await h.api.stageAccountKey(P, A, "synthetic\u0001unprobed");
    expect(noProbe).toMatchObject({ verification: "pending", identity: null, identity_changed: false });
    expect(h.writes).toHaveLength(count);
    await h.api.discardAccountKey(noProbe.publication_id);
    expect(JSON.stringify(h.writes)).not.toContain("synthetic");
    console.log("ACCOUNT_FIX_PROOF=" + JSON.stringify({ finding: "R1", rejectedControls: controls, rejectedWrapperCalls: controls.length * 2, noProbe: noProbe.verification, commands: h.commands, persistedKey: false }));
  });

  it("R2 refuses invalid scheme, host, credentials, query and fragment roots before a verified NewAPI response", async () => {
    const h = await setup();
    const invalid = [
      "file:///synthetic-panel", "ftp://synthetic.example.test", "not-a-url", "https://", "https://?query",
      "https://[invalid", "https://synthetic.example.test:99999", "https://synthetic.example.test:bad",
      "https://user:password@synthetic.example.test", "https://:password@synthetic.example.test",
      "https://synthetic.example.test?query=1", "https://synthetic.example.test?", "https://synthetic.example.test#fragment", "https://synthetic.example.test#",
    ];
    for (const panel of invalid) {
      await h.save((c) => { c.providers[0].accounts![0].maintenance.panel_url = panel; });
      const before = await h.api.snapshot();
      const writes = h.writes.length;
      await expect(h.api.stageAccountKey(P, A, "synthetic-url-refusal")).rejects.toThrow("base_url");
      expect(await h.api.snapshot()).toEqual(before);
      expect(h.writes).toHaveLength(writes);
    }
    await h.save((c) => { c.providers[0].accounts![0].maintenance.panel_url = null; c.providers[0].base_url = "file:///synthetic-base"; });
    await expect(h.api.stageAccountKey(P, A, "synthetic-url-refusal")).rejects.toThrow("base_url");
    expect(JSON.stringify(h.writes)).not.toContain("synthetic-url-refusal");
    console.log("ACCOUNT_FIX_PROOF=" + JSON.stringify({ finding: "R2", refusedPanelRoots: invalid.length, refusedProviderRoot: true, commands: h.commands, persistedKey: false }));
  });

  it("R2 accepts HTTP(S) hostname, IPv4 and IPv6 roots with normalized paths and preserves no-probe URL behavior", async () => {
    const h = await setup();
    const roots = [
      ["https://synthetic.example.test/api/v1/", "https://synthetic.example.test"],
      ["http://127.0.0.1:8080/panel/api/", "http://127.0.0.1:8080/panel"],
      ["https://[::1]:8443/panel/v1", "https://[::1]:8443/panel"],
      ["HTTPS://SYNTHETIC.EXAMPLE.TEST:443/panel", "https://synthetic.example.test/panel"],
    ];
    const observed: string[] = [];
    for (const [panel, expected] of roots) {
      await h.save((c) => { c.providers[0].accounts![0].maintenance.panel_url = panel; });
      const preview = await h.api.stageAccountKey(P, A, "synthetic-url-accepted");
      expect(preview.verification).toBe("verified");
      expect(preview.identity!.panel_root).toBe(expected);
      observed.push(preview.identity!.panel_root);
      await h.api.discardAccountKey(preview.publication_id);
    }
    await h.save((c) => { const a = c.providers[0].accounts![0]; a.probe_kind = "none"; a.maintenance.panel_url = "file:///synthetic-unprobed"; });
    const noProbe = await h.api.stageAccountKey(P, A, "synthetic-url-accepted");
    expect(noProbe).toMatchObject({ verification: "pending", identity: null });
    await h.api.discardAccountKey(noProbe.publication_id);
    expect(JSON.stringify(h.writes)).not.toContain("synthetic-url-accepted");
    console.log("ACCOUNT_FIX_PROOF=" + JSON.stringify({ finding: "R2-valid", observed, noProbe: noProbe.verification, commands: h.commands }));
  });

  it("R3 separates immediate unknown schedules from read projections and reports repeated reward as provider_record", async () => {
    const h = await setup();
    await h.api.setAccountKey(P, A, "synthetic-checkin-response");
    const immediate = await h.api.apiCheckin(P, A);
    expect(immediate.schedule).toEqual(UNKNOWN);
    expect(immediate).toMatchObject({ phase: "succeeded", reward_amount: 0.5, reward_unit: "USD", reward_source: "provider_response", browser_held: false, awaiting_user: false });
    const projected: CheckinView = { ...immediate, schedule: { decision: "not_due", next_due_at: immediate.last_completed_at! + 86400, last_settled_at: immediate.last_completed_at } };
    expect(await h.read()).toEqual({ status: projected, snapshot: projected });
    expect(immediate.schedule).toEqual(UNKNOWN);
    const repeated = await h.api.apiCheckin(P, A);
    expect(repeated).toEqual({ ...immediate, phase: "already_completed", reward_source: "provider_record", schedule: UNKNOWN });
    const repeatedProjection = { ...repeated, schedule: projected.schedule };
    expect(await h.read()).toEqual({ status: repeatedProjection, snapshot: repeatedProjection });
    expect(await h.api.cancelCheckin(P, A)).toEqual(repeatedProjection);
    expect(immediate.reward_source).toBe("provider_response");
    expect(JSON.stringify(h.writes)).not.toContain("synthetic-checkin-response");
    console.log("ACCOUNT_FIX_PROOF=" + JSON.stringify({ finding: "R3", immediate, repeated, projectedSchedule: projected.schedule, commands: h.commands }));
  });

  it("R4 reprojects enabled, disabled, edited-interval and absent-policy schedules on both reads while preserving unobserved seed rows", async () => {
    const h = await setup();
    const seeds = await h.rows();
    await h.api.setAccountKey(P, A, "synthetic-live-schedule");
    const immediate = await h.api.apiCheckin(P, A);
    const settled = immediate.last_completed_at!;
    const checks: Array<{ enabled: boolean; interval: number | null; decision: string; next: number | null }> = [
      { enabled: false, interval: 86400, decision: "disabled", next: null },
      { enabled: true, interval: 3600, decision: "not_due", next: settled + 3600 },
      { enabled: true, interval: null, decision: "no_policy", next: null },
      { enabled: true, interval: 0, decision: "no_policy", next: null },
      { enabled: false, interval: 7200, decision: "disabled", next: null },
      { enabled: true, interval: 7200, decision: "not_due", next: settled + 7200 },
    ];
    const observed = [];
    for (const check of checks) {
      await h.save((c) => { const a = c.providers[0].accounts![0]; a.maintenance.checkin_enabled = check.enabled; a.maintenance.checkin_interval_secs = check.interval; });
      const result = await h.read();
      const expected = { ...immediate, schedule: { decision: check.decision, next_due_at: check.next, last_settled_at: settled } };
      expect(result).toEqual({ status: expected, snapshot: expected });
      expect((await h.rows()).find((row) => row.account_id === "acct-1")).toEqual(seeds.find((row) => row.account_id === "acct-1"));
      result.status.schedule.decision = "caller-edited";
      expect((await h.read()).snapshot.schedule).toEqual(expected.schedule);
      observed.push({ enabled: check.enabled, interval: check.interval, schedule: expected.schedule });
    }
    expect(immediate.schedule).toEqual(UNKNOWN);
    expect(JSON.stringify(h.writes)).not.toContain("synthetic-live-schedule");
    console.log("ACCOUNT_FIX_PROOF=" + JSON.stringify({ finding: "R4", observed, unchangedOtherSeed: true, commands: h.commands }));
  });
});
