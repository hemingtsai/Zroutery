import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyModel, emptyProvider, type Snapshot } from "../api";
import { EmptyState } from "../components";
import Providers from "./Providers";
import { ProviderRow } from "./providers/ProviderRow";

const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  cursor: 0,
  rerender: () => {},
}));

// The suite runs in Node without a DOM. Drive the page's real state and
// handlers through a tiny hook harness, as the deferred-event tests do.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.states)) {
        hooks.states[index] =
          typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const set = (next: unknown) => {
        hooks.states[index] =
          typeof next === "function"
            ? (next as (current: unknown) => unknown)(hooks.states[index])
            : next;
        hooks.rerender();
      };
      return [hooks.states[index], set];
    },
    useRef: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.refs)) hooks.refs[index] = { current: initial };
      return hooks.refs[index];
    },
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: () => {},
  };
});

vi.mock("../i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n")>();
  const { en } = await import("../i18n/en");
  const interpolate = (template: string, params?: Record<string, string | number>) =>
    template.replace(/\{(\w+)\}/g, (match, name) =>
      params && params[name] !== undefined ? String(params[name]) : match,
    );
  return {
    ...actual,
    useI18n: () => ({
      lang: "en",
      setLang: vi.fn(),
      t: (key: string, params?: Record<string, string | number>) =>
        interpolate(en[key as keyof typeof en] ?? key, params),
      plural: (n: number, key: string, params?: Record<string, string | number>) =>
        interpolate(en[key as keyof typeof en] ?? key, { n, ...params }),
    }),
  };
});

vi.mock("../components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components")>();
  return {
    ...actual,
    useToast: () => () => {},
  };
});

function snapshot(): Snapshot {
  const alpha = emptyProvider("alpha-id", "Alpha Relay", "openai_compatible", "https://alpha.example/v1");
  const beta = emptyProvider("beta-id", "Beta Cloud", "openai_compatible", "https://beta.example/v1");
  return {
    config: {
      providers: [alpha, beta],
      models: [
        emptyModel("alpha-id", "alpha-chat", { display_name: "Alpha Vision" }),
        emptyModel("beta-id", "beta-model", { aliases: ["beta-alias"] }),
      ],
      routing: { strategy: "priority", naming_style: "internal" },
      vision: { enabled: false },
      classifier: { enabled: false },
    },
    keys: {},
    balances: {},
    wallet_holds: [],
    health: [],
    exposed_ids: [],
    opencode_available: true,
    account_available: false,
    newapi_available: false,
  } as unknown as Snapshot;
}

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement(child)) return [];
    const props = child.props as Record<string, unknown>;
    const nested = [props.children, props.actions].flatMap((value) =>
      value == null ? [] : elements(value as ReactNode),
    );
    return [child as ReactElement<Record<string, unknown>>, ...nested];
  });
}

function mount() {
  hooks.states = [];
  hooks.refs = [];
  hooks.cursor = 0;
  const state = snapshot();
  let tree!: ReactElement;
  const render = () => {
    hooks.cursor = 0;
    tree = Providers({
      snapshot: state,
      save: vi.fn(async () => true),
      run: vi.fn(async () => true),
      busy: false,
    }) as ReactElement;
  };
  hooks.rerender = render;
  render();

  const all = () => elements(tree);
  const toggle = () =>
    all().find(
      (element) =>
        element.type === "button" &&
        typeof element.props.className === "string" &&
        element.props.className.includes("provider-search-toggle"),
    );
  const input = () => all().find((element) => element.type === "input" && element.props.type === "search");
  const rowNames = () =>
    all()
      .filter((element) => element.type === ProviderRow)
      .map((element) => element.props.name as string);
  const type = (value: string) => {
    const field = input();
    expect(field).toBeDefined();
    (field!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value },
    });
  };
  const pressEscape = () => {
    const field = input();
    expect(field).toBeDefined();
    let prevented = false;
    (field!.props.onKeyDown as (event: { key: string; preventDefault: () => void }) => void)({
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
  };
  const clickToggle = () => {
    (toggle()!.props.onClick as () => void)();
  };
  const clearButtons = () =>
    all().filter(
      (element) =>
        element.props.children === "Clear search" && typeof element.props.onClick === "function",
    );
  const clickClear = () => {
    const button = clearButtons()[0];
    expect(button).toBeDefined();
    (button.props.onClick as () => void)();
  };
  const noMatchMessage = () =>
    all().find(
      (element) =>
        (element.type === "p" &&
          typeof element.props.children === "string" &&
          element.props.children.includes("No providers match")) ||
        (element.type === EmptyState &&
          typeof element.props.title === "string" &&
          element.props.title.includes("No providers match")),
    );
  return { all, toggle, input, rowNames, type, pressEscape, clickToggle, clearButtons, clickClear, noMatchMessage };
}

beforeEach(() => {
  hooks.rerender = () => {};
});

describe("Providers search", () => {
  it("starts closed and matches provider name, id, base URL and model names", () => {
    const page = mount();
    expect(page.input()).toBeUndefined();
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);

    page.clickToggle();
    expect(page.input()).toBeDefined();
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);

    page.type("alpha relay");
    expect(page.rowNames()).toEqual(["Alpha Relay"]);
    page.type("BETA-ID");
    expect(page.rowNames()).toEqual(["Beta Cloud"]);
    page.type("beta.example");
    expect(page.rowNames()).toEqual(["Beta Cloud"]);
    page.type("alpha-chat");
    expect(page.rowNames()).toEqual(["Alpha Relay"]);
    page.type("beta-alias");
    expect(page.rowNames()).toEqual(["Beta Cloud"]);
  });

  it("closes on Escape, clears the filter and restores the full list", () => {
    const page = mount();
    page.clickToggle();
    page.type("alpha");
    expect(page.rowNames()).toEqual(["Alpha Relay"]);

    page.pressEscape();
    expect(page.input()).toBeUndefined();
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);

    page.clickToggle();
    expect((page.input()!.props as { value?: string }).value).toBe("");
    page.type("no-such-provider");
    expect(page.rowNames()).toEqual([]);
    expect(page.noMatchMessage()).toBeDefined();

    page.pressEscape();
    expect(page.input()).toBeUndefined();
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);
  });

  it("recovers from zero matches by clearing or closing search", () => {
    const page = mount();
    page.clickToggle();
    page.type("missing-provider");
    expect(page.rowNames()).toEqual([]);
    expect(page.noMatchMessage()).toBeDefined();
    expect(page.clearButtons().length).toBeGreaterThan(0);

    page.clickClear();
    expect((page.input()!.props as { value?: string }).value).toBe("");
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);
    expect(page.noMatchMessage()).toBeUndefined();

    page.type("missing-provider");
    expect(page.rowNames()).toEqual([]);
    page.clickToggle();
    expect(page.input()).toBeUndefined();
    expect(page.rowNames()).toEqual(["Alpha Relay", "Beta Cloud"]);
  });
});
