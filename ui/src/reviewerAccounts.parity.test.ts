import { afterEach, describe, expect, it, vi } from "vitest";

async function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal("window", { location: { search: "" } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => store.delete(key),
  });
  vi.stubGlobal("document", { documentElement: { dataset: {} }, getElementById: () => null });
  vi.spyOn(console, "info").mockImplementation(() => {});
  await import("../mock-bridge");
  const { api } = await import("./api");
  const save = async (edit: (config: Awaited<ReturnType<typeof api.snapshot>>["config"]) => void) => {
    const config = (await api.snapshot()).config;
    edit(config);
    return api.saveConfig(config);
  };
  return { api, save };
}

describe("independent review: native Rust local boundaries", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

  it("refuses a NewAPI control-character token before claiming verified identity", async () => {
    const { api } = await setup();
    const result = await api.stageAccountKey("relay-main", "acct-0", "synthetic\u0001invalid").then(
      (preview) => ({ outcome: "resolved", verification: preview.verification }),
      (error: unknown) => ({ outcome: "rejected", message: error instanceof Error ? error.message : String(error) }),
    );
    console.log("REVIEW_PARITY=" + JSON.stringify({ case: "control-character", result }));
    expect(result.outcome).toBe("rejected");
  });

  it("does not claim verified NewAPI identity for a non-http panel root", async () => {
    const { api, save } = await setup();
    await save((config) => { config.providers[0].accounts![0].maintenance.panel_url = "file:///synthetic-panel"; });
    const result = await api.stageAccountKey("relay-main", "acct-0", "synthetic-review-only").then(
      (preview) => ({ outcome: "resolved", verification: preview.verification, panel_root: preview.identity?.panel_root }),
      (error: unknown) => ({ outcome: "rejected", message: error instanceof Error ? error.message : String(error) }),
    );
    console.log("REVIEW_PARITY=" + JSON.stringify({ case: "non-http-root", result }));
    expect(result.outcome).toBe("rejected");
  });

  it("preserves the API check-in immediate unknown schedule wire boundary", async () => {
    const { api } = await setup();
    await api.setAccountKey("relay-main", "acct-0", "synthetic-review-only");
    const immediate = await api.apiCheckin("relay-main", "acct-0");
    console.log("REVIEW_PARITY=" + JSON.stringify({ case: "immediate-schedule", schedule: immediate.schedule }));
    expect(immediate.schedule).toEqual({ decision: "unknown", next_due_at: null, last_settled_at: null });
  });

  it("derives post-check-in schedules from the latest declaration on status and snapshot reads", async () => {
    const { api, save } = await setup();
    await api.setAccountKey("relay-main", "acct-0", "synthetic-review-only");
    await api.apiCheckin("relay-main", "acct-0");
    await save((config) => { config.providers[0].accounts![0].maintenance.checkin_enabled = false; });
    const status = await api.checkinStatus("relay-main", "acct-0");
    const snapshot = await api.snapshot();
    const row = snapshot.checkin!.find((view) => view.provider_id === "relay-main" && view.account_id === "acct-0")!;
    console.log("REVIEW_PARITY=" + JSON.stringify({ case: "live-schedule", enabled: false, status: status.schedule, snapshot: row.schedule }));
    expect({ status: status.schedule.decision, snapshot: row.schedule.decision }).toEqual({ status: "disabled", snapshot: "disabled" });
  });
});
