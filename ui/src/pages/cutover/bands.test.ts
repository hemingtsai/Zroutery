import { describe, expect, it } from "vitest";
import type { MigrationStateName } from "../../api";
import { cutoverBand } from "./bands";

const STATES: MigrationStateName[] = [
  "detected",
  "prepared",
  "verified",
  "switched",
  "completed",
  "rolled_back",
  "failed",
];

describe("cutoverBand", () => {
  it("covers all seven states, reading interruption from the record", () => {
    expect(STATES).toHaveLength(7);
    expect(
      Object.fromEntries(
        STATES.map((state) => [state, cutoverBand(state, true)]),
      ),
    ).toEqual({
      detected: "detected",
      prepared: "interrupted",
      verified: "interrupted",
      switched: "interrupted",
      completed: "done",
      rolled_back: "done",
      failed: "interrupted",
    });
  });

  it("does not call a finished run interrupted when the record says it was not", () => {
    expect(cutoverBand("failed", false)).toBe("done");
    expect(cutoverBand("completed", false)).toBe("done");
    expect(cutoverBand("detected", false)).toBe("detected");
  });
});
