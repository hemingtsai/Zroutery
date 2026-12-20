import { describe, expect, it } from "vitest";
import {
  emptyModel,
  emptyProvider,
  type ModelEntry,
  type Provider,
  type Snapshot,
  type TakeoverStatus,
} from "../../api";
import { prerequisiteState } from "./Prerequisites";

const provider = emptyProvider("acme", "Acme", "openai_compatible", "https://acme.test/v1");
const model = emptyModel("acme", "acme-chat", { tier: "standard" });
const active: TakeoverStatus = {
  state: "active",
  config_path: "C:/fixture/codex",
  generation: 1,
};

function snapshot({
  token = "zr-…abcd",
  providers = [provider],
  models = [model],
}: {
  token?: string;
  providers?: Provider[];
  models?: ModelEntry[];
} = {}): Snapshot {
  return {
    server: { token_hint: token },
    config: { providers, models },
  } as unknown as Snapshot;
}

describe("prerequisiteState", () => {
  it("reports the three conditions and where each is fixed", () => {
    const items = prerequisiteState(snapshot(), active, "setup");
    expect(items.map((item) => item.key)).toEqual(["token", "model", "client"]);
    expect(items.map((item) => item.target)).toEqual(["settings", "models", "client"]);
    expect(items.every((item) => item.met)).toBe(true);
    expect(items.map((item) => item.label)).toEqual([
      "takeover.prereq.token",
      "takeover.prereq.model_setup",
      "takeover.prereq.client",
    ]);
  });

  it("reads the token from the snapshot's hint", () => {
    expect(prerequisiteState(snapshot({ token: "" }), active, "setup")[0].met).toBe(false);
    expect(prerequisiteState(snapshot({ token: "  " }), active, "setup")[0].met).toBe(false);
  });

  it("keeps the two model conditions apart: setup takes exact models, cutover tiers only", () => {
    const exact = snapshot({ models: [emptyModel("acme", "acme-chat")] });
    expect(prerequisiteState(exact, active, "setup")[1]).toMatchObject({
      met: true,
      label: "takeover.prereq.model_setup",
    });
    expect(prerequisiteState(exact, active, "cutover")[1]).toMatchObject({
      met: false,
      label: "takeover.prereq.model_cutover",
    });
  });

  it("does not count a model the gateway could not route", () => {
    const off = { ...provider, enabled: false };
    expect(prerequisiteState(snapshot({ providers: [off] }), active, "setup")[1].met).toBe(false);
    const disabled = snapshot({ models: [{ ...model, enabled: false }] });
    expect(prerequisiteState(disabled, active, "setup")[1].met).toBe(false);
    const decision = emptyProvider("d", "D", "decision", "https://d.test");
    expect(
      prerequisiteState(
        snapshot({ providers: [decision], models: [emptyModel("d", "d-chat")] }),
        active,
        "setup",
      )[1].met,
    ).toBe(false);
  });

  it("names why a client configuration is not readable", () => {
    const label = (status: TakeoverStatus | TakeoverStatus[] | null) =>
      prerequisiteState(snapshot(), status, "setup")[2];
    expect(label({ state: "error", reason: "broken" })).toMatchObject({
      met: false,
      label: "takeover.prereq.client_error",
    });
    expect(label({ state: "not_detected", searched: [], reason: "none" })).toMatchObject({
      met: false,
      label: "takeover.prereq.client_missing",
    });
    expect(label(null)).toMatchObject({ met: false, label: "takeover.prereq.client_none" });
    expect(
      label({ state: "available", config_path: "C:/x", blocker: "no token" }),
    ).toMatchObject({ met: true, label: "takeover.prereq.client" });
    // A page of rows is readable when any one of them is.
    expect(label([{ state: "not_detected", searched: [], reason: "none" }, active])).toMatchObject({
      met: true,
    });
    expect(label([{ state: "error", reason: "broken" }])).toMatchObject({
      met: false,
      label: "takeover.prereq.client_error",
    });
  });
});
