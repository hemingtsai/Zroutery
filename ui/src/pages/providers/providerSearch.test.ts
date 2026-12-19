import { describe, expect, it } from "vitest";
import { emptyModel, emptyProvider } from "../../api";
import { filterProviders } from "./providerSearch";

function fixture() {
  const alpha = emptyProvider("alpha-id", "Alpha Relay", "openai_compatible", "https://alpha.example/v1");
  const beta = emptyProvider("beta-id", "Beta Cloud", "openai_compatible", "https://beta.example/v1");
  const models = [
    emptyModel("alpha-id", "alpha-chat", { display_name: "Alpha Vision" }),
    emptyModel("beta-id", "beta-model", { aliases: ["beta-alias"] }),
  ];
  return { providers: [alpha, beta], models };
}

describe("filterProviders", () => {
  it("matches provider name, id and base URL", () => {
    const { providers, models } = fixture();
    expect(filterProviders(providers, models, "alpha relay").map((p) => p.id)).toEqual(["alpha-id"]);
    expect(filterProviders(providers, models, "BETA-ID").map((p) => p.id)).toEqual(["beta-id"]);
    expect(filterProviders(providers, models, "beta.example").map((p) => p.id)).toEqual(["beta-id"]);
  });

  it("matches each provider's own model names and aliases, never another provider's", () => {
    const { providers, models } = fixture();
    expect(filterProviders(providers, models, "alpha-chat").map((p) => p.id)).toEqual(["alpha-id"]);
    expect(filterProviders(providers, models, "alpha vision").map((p) => p.id)).toEqual(["alpha-id"]);
    expect(filterProviders(providers, models, "beta-alias").map((p) => p.id)).toEqual(["beta-id"]);
    expect(filterProviders(providers, models, "beta-model").map((p) => p.id)).toEqual(["beta-id"]);
    expect(filterProviders(providers, models, "alpha-chat").map((p) => p.id)).not.toContain("beta-id");
  });

  it("returns the original list for a blank query and an empty list for no match", () => {
    const { providers, models } = fixture();
    expect(filterProviders(providers, models, "")).toBe(providers);
    expect(filterProviders(providers, models, "   ")).toBe(providers);
    expect(filterProviders(providers, models, "missing-provider")).toEqual([]);
  });
});
