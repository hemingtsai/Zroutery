import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyModel, emptyProvider, type Snapshot } from "../api";
import { en, type Dict, type TKey } from "../i18n/en";
import Overview, { RecentRow } from "./Overview";

let dictionary: Dict = en;
vi.mock("../i18n", async (original) => {
  const actual = await original<typeof import("../i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      lang: "en",
      setLang: vi.fn(),
      t: (key: TKey, params?: Record<string, string | number>) => {
        let text = dictionary[key] ?? key;
        for (const [name, value] of Object.entries(params ?? {})) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
        return text;
      },
      plural: (n: number, key: TKey, params?: Record<string, string | number>) =>
        String(dictionary[key] ?? key).replaceAll("{n}", String(n)).concat(Object.entries(params ?? {}).map(([k, v]) => ` ${k}=${v}`).join("")),
    }),
  };
});

type SnapshotShape = {
  provider?: boolean;
  providerEnabled?: boolean;
  model?: boolean;
  modelEnabled?: boolean;
  recent?: boolean;
};

function snapshot({
  provider = false,
  providerEnabled = true,
  model = false,
  modelEnabled = true,
  recent = false,
}: SnapshotShape = {}): Snapshot {
  const p = emptyProvider("p", "Provider", "openai_compatible", "https://example.test/v1");
  p.enabled = providerEnabled;
  const m = emptyModel("p", "model");
  m.enabled = modelEnabled;
  return {
    config: {
      providers: provider ? [p] : [],
      models: model ? [m] : [],
      routing: { strategy: "priority", naming_style: "internal" },
      classifier: { enabled: false, candidates: [] },
    },
    server: { running: true, host: "127.0.0.1", port: 8787 },
    recent: recent
      ? [
          {
            id: "req-1",
            at: "2026-12-04T10:24:58Z",
            ingress: "anthropic",
            kind: "main",
            requested_model: "standard",
            resolved_model: "p-model",
            model_name: "Model",
            provider_name: "Provider",
            stream: false,
            status: 200,
            ok: true,
            error: null,
            latency_ms: 100,
            ttft_ms: null,
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              reasoning_tokens: 0,
            },
            cost: null,
            attempts: 1,
          },
        ]
      : [],
    health: [],
    wallet_holds: [],
    balances: {},
    exposed_ids: model ? ["p-model"] : [],
  } as unknown as Snapshot;
}

function render(state: Snapshot): string {
  return renderToStaticMarkup(
    createElement(Overview, {
      snapshot: state,
      onNavigate: vi.fn(),
      save: vi.fn(async () => true),
      run: vi.fn(async () => true),
      busy: false,
    }),
  );
}

function setupPath(html: string): string | null {
  return html.match(/<section class="setup-path"[\s\S]*?<\/section>/)?.[0] ?? null;
}

function setupButtons(html: string): string[] {
  const path = setupPath(html);
  return path?.match(/<button[^>]*class="btn btn-default"[^>]*>[\s\S]*?<\/button>/g) ?? [];
}

describe("Overview sections and setup path", () => {
  it("uses Section h2 headings with named regions for the three blocks", () => {
    const html = render(snapshot({ provider: true, model: true, recent: true }));
    const sections = [
      ...html.matchAll(
        /<section class="section" aria-labelledby="([^"]+)">[\s\S]*?<h2 class="section-title" id="([^"]+)">([^<]+)<\/h2>/g,
      ),
    ].map((match) => ({
      labelledby: match[1],
      id: match[2],
      title: match[3],
    }));

    expect(sections.map((section) => section.title)).toEqual([
      en["nav.routing"],
      en["task.providers"],
      en["overview.recent"],
    ]);
    for (const section of sections) expect(section.labelledby).toBe(section.id);
  });

  it("checks off completed setup steps using real snapshot state", () => {
    const onlyProvider = render(snapshot({ provider: true }));
    const providerButtons = setupButtons(onlyProvider);
    expect(providerButtons).toHaveLength(3);
    expect(providerButtons[0]).toContain("✓");
    expect(providerButtons[0]).toContain(en["overview.setup_done"]);
    expect(providerButtons[1]).not.toContain("✓");
    expect(providerButtons[2]).not.toContain("✓");

    const providerAndModel = render(snapshot({ provider: true, model: true }));
    const twoDone = setupButtons(providerAndModel);
    expect(twoDone[0]).toContain("✓");
    expect(twoDone[1]).toContain("✓");
    expect(twoDone[1]).toContain(en["overview.setup_done"]);
    expect(twoDone[2]).not.toContain("✓");

    const disabledProvider = render(snapshot({ provider: true, providerEnabled: false }));
    expect(setupButtons(disabledProvider).every((button) => !button.includes("✓"))).toBe(true);

    const disabledModel = render(snapshot({ provider: true, model: true, modelEnabled: false }));
    const oneDone = setupButtons(disabledModel);
    expect(oneDone[0]).toContain("✓");
    expect(oneDone[1]).not.toContain("✓");
  });

  it("removes the entire setup path once all three steps are complete", () => {
    expect(setupPath(render(snapshot({ provider: true, model: true })))).not.toBeNull();
    expect(setupPath(render(snapshot({ provider: true, model: true, recent: true })))).toBeNull();
  });

  it("opens Activity from a recent request row, as a native keyboard button", () => {
    const state = snapshot({ provider: true, model: true, recent: true });
    const html = render(state);
    expect(html).toContain('<button type="button" class="timeline-item"');
    expect(html).not.toContain('<span class="timeline-item"');

    const onOpen = vi.fn();
    const row = RecentRow({ record: state.recent[0], model: "Model", onOpen });
    expect(row.type).toBe("button");
    expect(row.props.type).toBe("button");
    row.props.onClick();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
