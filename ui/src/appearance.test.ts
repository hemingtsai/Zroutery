import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearLegacyAppearance,
  DEFAULT_APPEARANCE,
  hasUnstoredAppearance,
  LEGACY_APPEARANCE_KEYS,
  legacyAppearance,
  migrationPatch,
  resolveAppearance,
  storedAppearance,
} from "./appearance";

function stubStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

describe("appearance preferences in the configuration document", () => {
  it("treats an absent section as no stored choice", () => {
    expect(storedAppearance(undefined)).toEqual({});
    expect(storedAppearance({})).toEqual({});
    expect(hasUnstoredAppearance(storedAppearance(undefined))).toBe(true);
  });

  it("ignores values it cannot read instead of trusting them", () => {
    const stored = storedAppearance({
      mode: "expert" as never,
      theme: "sepia" as never,
    });
    expect(stored).toEqual({});
  });

  it("lets the document win over legacy storage field by field", () => {
    const stored = { mode: "simple" as const };
    const legacy = { mode: "geek" as const, theme: "dark" as const };
    expect(resolveAppearance(stored, legacy)).toEqual({
      mode: "simple",
      theme: "dark",
    });
    // Only the fields the document lacks are migrated.
    expect(migrationPatch(stored, legacy)).toEqual({ theme: "dark" });
  });

  it("falls back to the first-launch defaults when nothing was ever stored", () => {
    expect(resolveAppearance({}, {})).toEqual(DEFAULT_APPEARANCE);
    expect(migrationPatch({}, {})).toEqual({});
  });

  it("reads the old keys once and clears them after the migration", () => {
    const values = stubStorage({ "zroutery-mode": "geek", "zroutery-theme": "dark" });
    expect(legacyAppearance()).toEqual({ mode: "geek", theme: "dark" });
    // Reading does not destroy anything: a failed save must retry next start.
    expect(values.has("zroutery-mode")).toBe(true);
    clearLegacyAppearance();
    for (const key of LEGACY_APPEARANCE_KEYS) expect(values.has(key)).toBe(false);
  });

  it("reports a complete document as fully stored so storage is not read again", () => {
    expect(hasUnstoredAppearance({ mode: "geek", theme: "light" })).toBe(false);
  });
});
