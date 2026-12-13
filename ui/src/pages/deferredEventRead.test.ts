import { Children, isValidElement, type ChangeEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { emptyProvider, type AppConfig, type Provider, type Snapshot } from "../api";
import { createSaveQueue } from "../saveQueue";
import { ProviderDrawer } from "./providers/ProviderDrawer";
import Routing from "./routing/RoutingPage";
import { DEFAULT_RECTIFIER, RECTIFIERS } from "./routing/DefaultDrawer";

// The existing unit suite runs in Node. Shallowly evaluate the pages to call
// their actual input handlers; the save queue and mutations remain real.
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useMemo: (factory: () => unknown) => factory(),
  useState: (initial: unknown) => [initial, vi.fn()],
}));
vi.mock("../i18n", async (importOriginal) => ({
  ...await importOriginal<typeof import("../i18n")>(),
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock("../mode", async (importOriginal) => ({
  ...await importOriginal<typeof import("../mode")>(),
  useMode: () => "geek",
}));
vi.mock("../components", async (importOriginal) => ({
  ...await importOriginal<typeof import("../components")>(),
  useToast: () => vi.fn(),
}));

type Input = InputHTMLAttributes<HTMLInputElement>;

function inputs(node: ReactNode): Input[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode; tabs?: { content: ReactNode }[] }>(child)) return [];
    return [
      ...(child.type === "input" ? [child.props as Input] : []),
      ...inputs(child.props.children),
      ...(child.props.tabs ?? []).flatMap((tab) => inputs(tab.content)),
    ];
  });
}

function change(input: Input, value: string | boolean) {
  const target = { value: "", checked: false };
  if (typeof value === "boolean") target.checked = value;
  else target.value = value;
  const event = { currentTarget: target as typeof target | null };
  input.onChange!(event as ChangeEvent<HTMLInputElement>);
  // React clears currentTarget when dispatch ends. The element can also change
  // again before a queued save, so retaining the element is not a snapshot.
  event.currentTarget = null;
  target.value = "/later-dom-value";
  target.checked = !target.checked;
}

function saveHarness(blocked: boolean) {
  const provider = emptyProvider("decision", "Decision", "decision", "https://decision.example");
  let committed = {
    config: {
      providers: [provider],
      models: [],
      routing: { strategy: "priority", naming_style: "internal", rectifier: { ...DEFAULT_RECTIFIER } },
      vision: { enabled: false },
      classifier: { enabled: false },
    },
    keys: {},
    balances: {},
    wallet_holds: [],
    health: [],
    exposed_ids: [],
  } as unknown as Snapshot;
  const written: AppConfig[] = [];
  const fail = vi.fn();
  const queue = createSaveQueue({
    begin: () => {},
    apply: (next) => { committed = next; },
    fail,
    finish: () => {},
  });
  const pending: Promise<boolean>[] = [];
  let release = () => {};
  if (blocked) {
    const hold = new Promise<Snapshot>((resolve) => {
      release = () => resolve(committed);
    });
    pending.push(queue.run(() => hold));
  }
  const save = (mutate: (config: AppConfig) => AppConfig | null) => {
    const result = queue.run(async () => {
      const next = mutate(structuredClone(committed.config));
      if (next) written.push(next);
      return { ...committed, config: next ?? committed.config };
    });
    pending.push(result);
    return result;
  };
  const onUpdate = (mutate: (provider: Provider) => void) => {
    void save((config) => {
      mutate(config.providers[0]);
      return config;
    });
  };
  return {
    snapshot: committed,
    provider,
    save,
    onUpdate,
    written,
    async finish() {
      // A later unrelated edit must survive every input save before it.
      onUpdate((next) => { next.name = "Later edit"; });
      expect(written).toEqual([]);
      release();
      expect(await Promise.all(pending)).toEqual(pending.map(() => true));
      expect(fail).not.toHaveBeenCalled();
      expect(written).toHaveLength(3);
      expect(committed.config.providers[0].name).toBe("Later edit");
    },
  };
}

describe.each([false, true])("event values saved after dispatch (in-flight save: %s)", (blocked) => {
  it.each([
    { field: "path" as const, values: ["/v1/first", "/v1/second"], expected: ["/v1/first", "/v1/second"] },
    { field: "threshold" as const, values: ["0.6", "0.95"], expected: [0.6, 0.95] },
    { field: "threshold" as const, values: ["Infinity", "0.75"], expected: [0.85, 0.75] },
  ])("captures decision $field values $values", async ({ field, values, expected }) => {
    const h = saveHarness(blocked);
    const tree = ProviderDrawer({
      provider: h.provider,
      snapshot: h.snapshot,
      busy: false,
      save: h.save,
      run: vi.fn(),
      onClose: vi.fn(),
      onUpdate: h.onUpdate,
      onRemove: vi.fn(),
    });
    const input = inputs(tree).find((candidate) => candidate.value === h.provider.decision[field]);
    expect(input).toBeDefined();
    for (const value of values) change(input!, value);

    await h.finish();
    expect(h.written.slice(0, 2).map((config) => config.providers[0].decision[field])).toEqual(expected);
    expect(h.written[2].providers[0].decision[field]).toEqual(expected[1]);
  });

  it.each([
    { field: "enabled" as const, label: "rectifier.enable" },
    ...RECTIFIERS,
  ])("captures rectifier $field toggles", async ({ field, label }) => {
    const h = saveHarness(blocked);
    const tree = Routing({ snapshot: h.snapshot, save: h.save, run: vi.fn(), busy: false });
    const input = inputs(tree).find((candidate) => candidate["aria-label"] === label);
    expect(input).toBeDefined();
    change(input!, false);
    change(input!, true);

    await h.finish();
    expect(h.written.slice(0, 2).map((config) => config.routing.rectifier?.[field])).toEqual([false, true]);
    expect(h.written[2].routing.rectifier?.[field]).toBe(true);
  });
});
