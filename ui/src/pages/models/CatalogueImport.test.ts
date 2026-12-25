import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, emptyProvider } from "../../api";
import { CatalogueImport } from "./CatalogueImport";

const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  cursor: 0,
  rerender: () => {},
}));

const catalogue = vi.hoisted(() => [
  { id: "alpha", pricing: null, free: false, context_window: null },
  { id: "bravo", pricing: null, free: false, context_window: null },
  { id: "charlie", pricing: null, free: false, context_window: null },
]);

// The suite runs in Node without a DOM; drive CatalogueImport's real state
// and handlers through a tiny hook harness.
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

vi.mock("../../i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../i18n")>();
  const { en } = await import("../../i18n/en");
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

vi.mock("../../components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components")>();
  return {
    ...actual,
    useToast: () => () => {},
  };
});

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return {
    ...actual,
    api: { ...actual.api, fetchModels: vi.fn(async () => catalogue) },
  };
});

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement(child)) return [];
    const props = child.props as Record<string, unknown>;
    return [
      child as ReactElement<Record<string, unknown>>,
      ...elements(props.children as ReactNode),
    ];
  });
}

async function mount(save = vi.fn(async (_mutate: unknown) => true)) {
  hooks.states = [];
  hooks.refs = [];
  hooks.cursor = 0;
  let tree!: ReactElement;
  const render = () => {
    hooks.cursor = 0;
    tree = CatalogueImport({
      provider: emptyProvider("p", "Provider", "openai_compatible", "https://example.test/v1"),
      configured: new Map(),
      save,
      busy: false,
    }) as ReactElement;
  };
  hooks.rerender = render;
  render();
  const all = () => elements(tree);
  const button = (label: string) =>
    all().find(
      (element) =>
        typeof element.props.onClick === "function" && element.props.children === label,
    );
  const browse = button("Browse the provider's catalogue");
  expect(browse).toBeDefined();
  (browse!.props.onClick as () => void)();
  await Promise.resolve();
  await Promise.resolve();
  return {
    all,
    button,
    save,
    search: () => all().find((element) => element.type === "input" && element.props.type === "search"),
    checkbox: (id: string) =>
      all().find(
        (element) =>
          element.type === "input" &&
          element.props.type === "checkbox" &&
          element.props["aria-label"] === id,
      ),
  };
}

/** Two microtask turns: enough for the mocked catalogue promise to settle. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  hooks.rerender = () => {};
});

describe("CatalogueImport search Escape", () => {
  it("clears the search and keeps the panel open with three selected rows", async () => {
    const page = await mount();
    const selected = ["alpha", "bravo", "charlie"];
    for (const id of selected) {
      const box = page.checkbox(id);
      expect(box).toBeDefined();
      (box!.props.onChange as () => void)();
    }
    for (const id of selected) expect(page.checkbox(id)!.props.checked).toBe(true);

    const search = page.search();
    expect(search).toBeDefined();
    (search!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "deep" },
    });
    expect(page.search()!.props.value).toBe("deep");

    let prevented = false;
    (page.search()!.props.onKeyDown as (event: { key: string; preventDefault: () => void }) => void)({
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(page.search()).toBeDefined();
    expect(page.search()!.props.value).toBe("");
    for (const id of selected) expect(page.checkbox(id)!.props.checked).toBe(true);
  });
});

describe("CatalogueImport panel", () => {
  it("counts and imports a selected row the filter hides", async () => {
    const page = await mount();
    (page.checkbox("alpha")!.props.onChange as () => void)();
    (page.search()!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "bravo" },
    });
    // The filter hides the row; the selection is not silently dropped.
    expect(page.checkbox("alpha")).toBeUndefined();
    expect(page.all().some((element) => element.props.children === "1 selected")).toBe(true);
    expect(page.all().some((element) => element.props.children === "1 hidden by the filter")).toBe(true);

    const add = page.button("Add selected (1)");
    expect(add).toBeDefined();
    (add!.props.onClick as () => void)();
    await flush();

    const mutate = page.save.mock.calls[0][0] as (config: {
      models: unknown[];
    }) => { models: { upstream_model: string }[] };
    const next = mutate({ models: [] });
    expect(next.models.map((model) => model.upstream_model)).toEqual(["alpha"]);
  });

  it("shows a failed catalogue load in the panel and retries it", async () => {
    vi.mocked(api.fetchModels).mockRejectedValueOnce(new Error("catalogue unreachable"));
    const page = await mount();
    // The error line is the shared Failure primitive, which owns the alert
    // role and the retry action; the element harness sees the primitive node,
    // so assert on its props and the retry callback it renders.
    const failure = page.all().find(
      (element) => typeof element.props.retry === "object" && element.props.retry !== null,
    );
    expect(failure).toBeDefined();
    expect(String(failure!.props.children)).toContain("catalogue unreachable");
    const retry = failure!.props.retry as { label: string; onClick: () => void };
    expect(retry.label).toBe("Retry");

    retry.onClick();
    await flush();

    expect(page.checkbox("alpha")).toBeDefined();
    expect(
      page.all().some(
        (element) => typeof element.props.retry === "object" && element.props.retry !== null,
      ),
    ).toBe(false);
  });
});
