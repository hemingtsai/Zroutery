import { describe, expect, it } from "vitest";
import type { TakeoverStatus } from "../../api";
import { takeoverBand, visibleActions } from "./bands";

const STATES: TakeoverStatus["state"][] = [
  "unsupported",
  "not_detected",
  "available",
  "ready",
  "active",
  "conflict",
  "degraded",
  "released",
  "error",
];

describe("takeoverBand", () => {
  it("covers all nine states with the three bands", () => {
    expect(STATES).toHaveLength(9);
    expect(
      Object.fromEntries(STATES.map((state) => [state, takeoverBand(state)])),
    ).toEqual({
      unsupported: "takeover.band.disconnected",
      not_detected: "takeover.band.disconnected",
      available: "takeover.band.disconnected",
      released: "takeover.band.disconnected",
      ready: "takeover.band.decide",
      conflict: "takeover.band.decide",
      error: "takeover.band.decide",
      active: "takeover.band.connected",
      degraded: "takeover.band.connected",
    });
  });
});

describe("visibleActions", () => {
  it("keeps at most two actions on the row and moves the rest into the details", () => {
    expect(
      visibleActions({ release: true, adopt: true, menu: true, refresh: true }),
    ).toEqual({ visible: ["release", "adopt"], secondary: ["menu", "refresh"] });
    expect(
      visibleActions({ release: false, adopt: false, menu: true, refresh: true }),
    ).toEqual({ visible: ["menu", "refresh"], secondary: [] });
    expect(
      visibleActions({ release: false, adopt: false, menu: false, refresh: false }),
    ).toEqual({ visible: [], secondary: [] });
  });
});
