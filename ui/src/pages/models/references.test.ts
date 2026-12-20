import { describe, expect, it } from "vitest";
import { emptyModel, type AppConfig, type ModelRow } from "../../api";
import { detachModelReferences, namesOf, referencesTo } from "./references";

/** A model row as `modelRows` builds it: an entry plus its exposed id. */
function row(id: string, upstream: string, aliases: string[] = []): ModelRow {
  return { id, index: 0, model: { ...emptyModel("p", upstream), aliases } };
}

/** Only the two reference holders matter here; the rest is the shell's. */
function config(overrides: Record<string, unknown> = {}): AppConfig {
  return {
    classifier: { candidates: [], enabled: false },
    vision: { enabled: false, model: null, placeholder: "[Unsupported Image]" },
    ...overrides,
  } as unknown as AppConfig;
}

describe("namesOf", () => {
  it("is the exposed id first, then every alias", () => {
    expect(namesOf(row("p-main", "main", ["short", "short-2"]))).toEqual([
      "p-main",
      "short",
      "short-2",
    ]);
  });

  it("is just the id when the model has no aliases", () => {
    expect(namesOf(row("p-main", "main"))).toEqual(["p-main"]);
  });
});

describe("referencesTo", () => {
  it("finds the Auto Mode candidate that names the exposed id", () => {
    const found = referencesTo(
      config({
        classifier: {
          candidates: [
            { model: "p-main", priority: 10, enabled: true },
            { model: "other", priority: 20, enabled: false },
          ],
          enabled: true,
        },
      }),
      new Set(["p-main"]),
    );
    expect(found.autoMode).toEqual([{ model: "p-main", priority: 10, enabled: true }]);
    expect(found.vision).toBeNull();
  });

  it("finds a candidate that names an alias, because the pool reaches models by either", () => {
    const found = referencesTo(
      config({
        classifier: {
          candidates: [{ model: "short", priority: 30, enabled: true }],
          enabled: true,
        },
      }),
      new Set(namesOf(row("p-main", "main", ["short"]))),
    );
    expect(found.autoMode.map((candidate) => candidate.model)).toEqual(["short"]);
  });

  it("reports the vision fallback only when it names one of the models", () => {
    const vision = { enabled: true, model: "p-main", placeholder: "x" };
    expect(referencesTo(config({ vision }), new Set(["p-main"])).vision).toBe("p-main");
    expect(referencesTo(config({ vision }), new Set(["p-other"])).vision).toBeNull();
  });

  it("keeps every matching candidate, in stored order", () => {
    const candidates = [
      { model: "p-main", priority: 20, enabled: true },
      { model: "other", priority: 10, enabled: true },
      { model: "short", priority: 30, enabled: false },
    ];
    const found = referencesTo(
      config({ classifier: { candidates, enabled: true } }),
      new Set(["p-main", "short"]),
    );
    expect(found.autoMode).toEqual([candidates[0], candidates[2]]);
  });
});

describe("detachModelReferences", () => {
  it("drops candidates by id and by alias and keeps the rest", () => {
    const cfg = config({
      classifier: {
        candidates: [
          { model: "p-main", priority: 20, enabled: true },
          { model: "other", priority: 10, enabled: true },
          { model: "short", priority: 30, enabled: false },
        ],
        enabled: true,
      },
    });
    detachModelReferences(cfg, ["p-main", "short"]);
    expect(cfg.classifier.candidates).toEqual([
      { model: "other", priority: 10, enabled: true },
    ]);
  });

  it("clears the vision fallback only when it names a deleted model", () => {
    const kept = config({ vision: { enabled: true, model: "other", placeholder: "x" } });
    detachModelReferences(kept, ["p-main"]);
    expect(kept.vision.model).toBe("other");

    const cleared = config({ vision: { enabled: true, model: "p-main", placeholder: "x" } });
    detachModelReferences(cleared, ["p-main"]);
    expect(cleared.vision.model).toBeNull();
  });

  it("leaves a config that names nothing unchanged", () => {
    const cfg = config({
      classifier: {
        candidates: [{ model: "other", priority: 10, enabled: true }],
        enabled: true,
      },
      vision: { enabled: true, model: "other", placeholder: "x" },
    });
    const before = JSON.parse(JSON.stringify(cfg));
    detachModelReferences(cfg, ["p-main"]);
    expect(cfg).toEqual(before);
  });

  it("removes exactly what referencesTo listed, so the confirmation cannot lie", () => {
    const cfg = config({
      classifier: {
        candidates: [
          { model: "p-main", priority: 20, enabled: true },
          { model: "short", priority: 30, enabled: false },
          { model: "other", priority: 10, enabled: true },
        ],
        enabled: true,
      },
      vision: { enabled: true, model: "p-main", placeholder: "x" },
    });
    const names = new Set(namesOf(row("p-main", "main", ["short"])));
    const listed = referencesTo(cfg, names);
    detachModelReferences(cfg, [...names]);
    expect(listed.autoMode).toHaveLength(2);
    expect(listed.vision).toBe("p-main");
    expect(cfg.classifier.candidates.map((candidate) => candidate.model)).toEqual(["other"]);
    expect(cfg.vision.model).toBeNull();
  });
});
