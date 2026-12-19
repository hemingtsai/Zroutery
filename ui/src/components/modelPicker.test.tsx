import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  emptyModel,
  emptyProvider,
  type ClientSetupPreview,
  type DiscoveredModel,
  type ModelRow,
} from "../api";
import {
  catalogueChoice,
  draftChoice,
  rowChoice,
  setupClassChoice,
} from "../modelChoices";
import { ModelPicker, ModelSummary, modelChoiceFields } from "./modelPicker";

const provider = emptyProvider(
  "acme",
  "Acme",
  "openai_compatible",
  "https://acme.test/v1",
);

const model = emptyModel("acme", "acme-chat", {
  display_name: "Acme Chat",
  context_window: 128_000,
  max_output_tokens: 4_096,
  capabilities: {
    vision: true,
    tools: true,
    thinking: false,
    structured_output: false,
    audio: false,
    video: false,
    files: false,
  },
  effort_levels: ["low", "high"],
});

const row: ModelRow = { model, id: "acme-acme-chat", index: 0 };

const catalogueEntry: DiscoveredModel = {
  id: "acme-chat",
  pricing: null,
  context_window: 128_000,
  max_output: 4_096,
  capabilities: model.capabilities,
  effort_levels: ["low", "high"],
  free: false,
};

const setupClass: ClientSetupPreview["classes"][number] = {
  model: "acme-acme-chat",
  display_name: "Acme · Acme Chat",
  effort_levels: ["low", "high"],
  capabilities: model.capabilities,
  context_window: 128_000,
  max_output_tokens: 4_096,
  capability_source: "configured exact provider/model",
};

describe("ModelSummary", () => {
  it("shows the six fields in one fixed order", () => {
    const html = renderToStaticMarkup(
      <ModelSummary choice={rowChoice(row, provider)} />,
    );
    const facts = html.slice(html.indexOf("model-choice-facts"));
    expect(facts).toContain("Acme");
    expect(facts.indexOf("Acme")).toBeLessThan(facts.indexOf("128K"));
    expect(facts.indexOf("128K")).toBeLessThan(facts.indexOf("low / high"));
    expect(facts.indexOf("low / high")).toBeLessThan(
      facts.indexOf("OpenAI Chat Completions"),
    );
    expect(html).toContain("vision · tools");
  });

  it("omits a field it does not know instead of printing a dash", () => {
    const html = renderToStaticMarkup(
      <ModelSummary choice={{ value: "x", name: "only a name" }} />,
    );
    expect(html).toContain("only a name");
    expect(html).not.toContain("model-choice-facts");
    expect(html).not.toContain("—");
  });
});

describe("the five places a model is offered", () => {
  /*
   * One configured model, read through each place's own mapping. The vision
   * fallback and the Auto Mode pool both offer configured rows, so they share
   * the row mapping; the add form describes a draft that may already exist,
   * the catalogue a fetched entry, and the takeover drawer a class the backend
   * aggregated.
   */
  const places = {
    addForm: draftChoice(provider, model.upstream_model, model),
    catalogue: catalogueChoice(catalogueEntry, provider, model),
    vision: rowChoice(row, provider),
    autoMode: rowChoice(row, provider),
    takeover: setupClassChoice(setupClass),
  };

  it("agrees on every field the same model carries", () => {
    const fields = Object.fromEntries(
      Object.entries(places).map(([place, choice]) => [place, modelChoiceFields(choice)]),
    );
    for (const [place, entry] of Object.entries(fields)) {
      expect(entry.contextWindow, place).toBe(128_000);
      expect(entry.capabilities, place).toEqual(["vision", "tools"]);
      expect(entry.effortLevels, place).toEqual(["low", "high"]);
    }
    for (const place of ["addForm", "catalogue", "vision", "autoMode"] as const) {
      expect(fields[place].provider, place).toBe("Acme");
      expect(fields[place].name, place).toBe("Acme Chat");
      expect(fields[place].protocol, place).toBe("OpenAI Chat Completions");
    }
    // The setup drawer's source is the backend's aggregated class, which
    // carries no provider or protocol; nothing is invented to fill them.
    expect(fields.takeover.provider).toBeNull();
    expect(fields.takeover.protocol).toBeNull();
  });

  it("renders the shared values in every place", () => {
    for (const [place, choice] of Object.entries(places)) {
      const html = renderToStaticMarkup(<ModelSummary choice={choice} />);
      expect(html, place).toContain("128K");
      expect(html, place).toContain("low / high");
      expect(html, place).toContain("vision · tools");
    }
  });
});

describe("the takeover setup classes", () => {
  const classes: ClientSetupPreview["classes"] = [
    setupClass,
    {
      ...setupClass,
      model: "standard-class",
      display_name: "Zroutery · 标准",
      effort_levels: ["low"],
      capability_source: "configured shared pool",
    },
  ];

  it("maps the preview list one to one, in order, without dropping or adding", () => {
    const choices = classes.map(setupClassChoice);
    expect(choices.map((choice) => choice.value)).toEqual(
      classes.map((entry) => entry.model),
    );
    expect(choices.map((choice) => choice.name)).toEqual(
      classes.map((entry) => entry.display_name),
    );
    // The candidate set itself is pinned by mockTakeover.integration.test.ts,
    // which compares the full client_setup_preview payload to its baseline.
    expect(choices.every((choice) => choice.provider === undefined)).toBe(true);
    expect(choices.every((choice) => choice.protocol === undefined)).toBe(true);
  });
});

describe("ModelPicker", () => {
  it("keeps the trigger to the name and the menu to the whole entry", () => {
    const html = renderToStaticMarkup(
      <ModelPicker
        ariaLabel="Model"
        value="acme-acme-chat"
        onChange={() => {}}
        choices={[rowChoice(row, provider)]}
      />,
    );
    expect(html).toContain("Acme Chat");
    expect(html).not.toContain("128K");
  });
});
