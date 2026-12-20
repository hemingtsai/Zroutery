import { describe, expect, it } from "vitest";
import type { PluginClientView } from "../../api";
import {
  declaredActions,
  declaredBand,
  declaredClientKey,
  declaredClientName,
  declaredClientsUnion,
  declaredRowKey,
  declaredState,
  declaredTone,
} from "./declared";

function client(overrides: Partial<PluginClientView> = {}): PluginClientView {
  return {
    installation_id: "installation-relay",
    plugin_id: "com.example.relay",
    contribution_id: "client",
    name: { en: "Relay client", "zh-CN": "中转客户端", "zh-TW": "中轉客戶端" },
    config_path: "C:/Users/operator/.relay/config.json",
    detected: true,
    state: "verified",
    conflicts: 0,
    managed_fields: [],
    plugin_present: true,
    ...overrides,
  };
}

const STATES = ["verified", "adopted", "releasing", "released", "error: store unreadable"];

describe("declaredState", () => {
  it("splits an error reason from its state word and keeps known words whole", () => {
    expect(
      Object.fromEntries(
        STATES.map((state) => [state, declaredState(client({ state }))]),
      ),
    ).toEqual({
      verified: { state: "verified", reason: null },
      adopted: { state: "adopted", reason: null },
      releasing: { state: "releasing", reason: null },
      released: { state: "released", reason: null },
      "error: store unreadable": { state: "error", reason: "store unreadable" },
    });
  });

  it("keeps a colon inside the reason and tolerates a bare error", () => {
    expect(declaredState(client({ state: "error: open C:/x.json: denied" }))).toEqual({
      state: "error",
      reason: "open C:/x.json: denied",
    });
    expect(declaredState(client({ state: "error:" }))).toEqual({ state: "error", reason: null });
  });
});

describe("declaredClientsUnion", () => {
  it("keeps the first row per identity and drops a repeated reply", () => {
    const first = client({ installation_id: "a" });
    const duplicate = client({ installation_id: "b", state: "adopted" });
    const other = client({ plugin_id: "com.example.other", contribution_id: "agent" });
    expect(declaredClientsUnion([first, duplicate, other])).toEqual([first, other]);
  });

  it("keeps an orphaned store distinct only by plugin and contribution", () => {
    const live = client();
    const orphan = client({ installation_id: "", plugin_present: false });
    expect(declaredClientsUnion([live, orphan])).toEqual([live]);
    expect(declaredClientKey(orphan)).toBe(declaredClientKey(live));
  });
});

describe("row identity", () => {
  it("cannot collide with a built-in agent name", () => {
    for (const agent of ["claude", "codex", "gemini", "opencode"]) {
      expect(declaredRowKey(client())).not.toBe(agent);
    }
    expect(declaredRowKey(client())).toBe("plugin:com.example.relay/client");
  });
});

describe("declaredActions", () => {
  it("offers adoption only to a live, detected client", () => {
    expect(declaredActions(client())).toEqual({
      adopt: true,
      release: false,
      menu: false,
      refresh: false,
    });
    expect(
      declaredActions(client({ state: "released" })).adopt,
    ).toBe(true);
    expect(
      declaredActions(client({ state: "released", detected: false })).adopt,
    ).toBe(false);
    expect(
      declaredActions(client({ state: "verified", plugin_present: false })).adopt,
    ).toBe(false);
  });

  it("keeps release for an adopted or orphaned store and nothing else", () => {
    expect(declaredActions(client({ state: "adopted" }))).toEqual({
      adopt: false,
      release: true,
      menu: true,
      refresh: false,
    });
    expect(
      declaredActions(client({ state: "adopted", plugin_present: false })),
    ).toMatchObject({ release: true, menu: false });
    expect(
      declaredActions(client({ state: "releasing" })),
    ).toMatchObject({ release: false, adopt: false, menu: false });
  });

  it("offers a retry to an error or an undetected client", () => {
    expect(declaredActions(client({ state: "error: denied" }))).toMatchObject({
      adopt: false,
      release: false,
      refresh: true,
    });
    expect(declaredActions(client({ detected: false }))).toMatchObject({
      adopt: false,
      refresh: true,
    });
  });
});

describe("declaredBand and declaredTone", () => {
  it("covers every state word the backend sends", () => {
    expect(
      Object.fromEntries(
        ["verified", "adopted", "releasing", "released", "error"].map((state) => [
          state,
          [declaredBand(state), declaredTone(state)],
        ]),
      ),
    ).toEqual({
      verified: ["takeover.band.disconnected", "neutral"],
      adopted: ["takeover.band.connected", "ok"],
      releasing: ["takeover.band.decide", "warn"],
      released: ["takeover.band.disconnected", "neutral"],
      error: ["takeover.band.decide", "danger"],
    });
  });

  it("shows an unknown state word as sent rather than guessing", () => {
    expect(declaredBand("locked")).toBe("locked");
    expect(declaredTone("locked")).toBe("neutral");
  });
});

describe("declaredClientName", () => {
  it("maps the UI language onto the wire's locale tags", () => {
    const name = client().name;
    expect(declaredClientName("en", name)).toBe("Relay client");
    expect(declaredClientName("zh", name)).toBe("中转客户端");
    expect(declaredClientName("zh-TW", name)).toBe("中轉客戶端");
  });

  it("falls back to English when a locale is empty", () => {
    expect(
      declaredClientName("zh", { en: "Only English", "zh-CN": "", "zh-TW": "" }),
    ).toBe("Only English");
  });
});
