import { describe, expect, it } from "vitest";
import type { Activity, Snapshot } from "./api";
import { applyActivityPoll, sameContent } from "./contentEqual";

const snapshot = {
  config: { models: [] },
  health: [{ model_id: "a", failures: 0, cooldown_remaining_secs: 0 }],
  summary: { requests: 4, failures: 1, per_model: [{ model: "a", requests: 4 }] },
  recent: [{ id: "r1", at: "2026-01-01T00:00:00Z", ok: true }],
} as unknown as Snapshot;

const activity = {
  health: [{ model_id: "a", failures: 0, cooldown_remaining_secs: 0 }],
  summary: { requests: 4, failures: 1, per_model: [{ model: "a", requests: 4 }] },
  recent: [{ id: "r1", at: "2026-01-01T00:00:00Z", ok: true }],
} as unknown as Activity;

describe("poll content comparison", () => {
  it("compares nested poll content structurally rather than by reference", () => {
    expect(sameContent(snapshot.summary, structuredClone(snapshot.summary))).toBe(true);
    expect(sameContent(snapshot.recent, [...snapshot.recent, ...snapshot.recent])).toBe(false);
    expect(sameContent({ a: 1, b: undefined }, { a: 1 })).toBe(false);
  });

  it("skips the snapshot update when an activity poll has no new content", () => {
    let current = snapshot;
    let updates = 0;
    const setSnapshot = (next: Snapshot) => {
      current = next;
      updates += 1;
    };
    const poll = (sample: Activity) => {
      const next = applyActivityPoll(current, sample);
      if (next) setSnapshot(next);
    };

    poll(structuredClone(activity));
    expect(updates).toBe(0);
    expect(current).toBe(snapshot);

    poll({ ...activity, summary: { ...activity.summary, requests: 5 } });
    expect(updates).toBe(1);
    expect(current.config).toBe(snapshot.config);
  });
});
