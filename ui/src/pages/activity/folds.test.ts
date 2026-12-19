import { describe, expect, it } from "vitest";
import { FOLD_PREFIX, foldKey, foldOpen, storeFold, type FoldStorage } from "./folds";

/** An in-memory Storage with the two methods the page uses. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: FoldStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
}

describe("activity fold state", () => {
  it("is expanded when nothing was ever stored", () => {
    expect(foldOpen(memoryStorage().storage, "ledger-client")).toBe(true);
    expect(foldOpen(null, "ledger-client")).toBe(true);
  });

  it("folds only on the stored closed value", () => {
    const read = (value: string) =>
      foldOpen(memoryStorage({ [foldKey("ledger-client")]: value }).storage, "ledger-client");
    expect(read("closed")).toBe(false);
    expect(read("open")).toBe(true);
    // An unknown or empty entry is not evidence that the reader folded it.
    expect(read("")).toBe(true);
    expect(read("false")).toBe(true);
  });

  it("keeps each block's state to itself", () => {
    const { storage } = memoryStorage({ [foldKey("ledger-client")]: "closed" });
    expect(foldOpen(storage, "ledger-client")).toBe(false);
    expect(foldOpen(storage, "ledger-model")).toBe(true);
    expect(foldOpen(storage, "budgets")).toBe(true);
  });

  it("remembers a toggle under the application's namespace", () => {
    const { storage, values } = memoryStorage();
    storeFold(storage, "import-history", false);
    expect(values.get(`${FOLD_PREFIX}import-history`)).toBe("closed");
    expect(foldOpen(storage, "import-history")).toBe(false);
    storeFold(storage, "import-history", true);
    expect(foldOpen(storage, "import-history")).toBe(true);
  });

  it("treats refused storage as an open block and a lost preference", () => {
    const refusing: FoldStorage = {
      getItem: () => {
        throw new Error("storage is disabled");
      },
      setItem: () => {
        throw new Error("storage is disabled");
      },
    };
    expect(foldOpen(refusing, "budgets")).toBe(true);
    expect(() => storeFold(refusing, "budgets", false)).not.toThrow();
  });
});
