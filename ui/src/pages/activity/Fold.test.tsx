import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Fold } from "./Fold";
import { foldKey, type FoldStorage } from "./folds";

/** An in-memory Storage, installed as the page's window storage. */
function installStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: FoldStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Fold", () => {
  it("is expanded on a first visit, with its title, count and body", () => {
    installStorage();
    const html = renderToStaticMarkup(
      <Fold id="ledger-client" title="By client" count={4}>
        rows
      </Fold>,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-open="true"');
    expect(html).toContain("By client");
    expect(html).toContain(">4<");
    expect(html).toContain("rows");
    expect(html).not.toContain("inert");
  });

  it("honours a stored fold and keeps the body mounted but inert", () => {
    installStorage({ [foldKey("ledger-client")]: "closed" });
    const html = renderToStaticMarkup(
      <Fold id="ledger-client" title="By client">
        rows
      </Fold>,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-open="false"');
    // Mounted so the height can animate, inert so a keyboard cannot enter it.
    expect(html).toContain("rows");
    expect(html).toContain("inert");
  });

  it("reads each block's own key", () => {
    installStorage({ [foldKey("budgets")]: "closed" });
    const budgets = renderToStaticMarkup(
      <Fold id="budgets" title="Budgets">
        table
      </Fold>,
    );
    const imported = renderToStaticMarkup(
      <Fold id="import-history" title="Imported history">
        rows
      </Fold>,
    );
    expect(budgets).toContain('aria-expanded="false"');
    expect(imported).toContain('aria-expanded="true"');
  });

  it("stays expanded where there is no storage at all", () => {
    // Server rendering and the unit environment have no window.
    vi.stubGlobal("window", undefined);
    const html = renderToStaticMarkup(
      <Fold id="ledger-model" title="By model">
        rows
      </Fold>,
    );
    expect(html).toContain('aria-expanded="true"');
  });
});
