import { Children, isValidElement, type ChangeEvent, type InputHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { emptyProvider, type AppConfig, type Provider, type Snapshot } from "../api";
import { commitInputKeys, numberDraftCommit, NumberField, TextField } from "../components";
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

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode; tabs?: { content: ReactNode }[] }>(child)) return [];
    return [
      child as ReactElement<Record<string, unknown>>,
      ...elements(child.props.children),
      ...(child.props.tabs ?? []).flatMap((tab) => elements(tab.content)),
    ];
  });
}

function textDraft(initial: string, onCommit: (value: string) => void) {
  let value = initial;
  let draft = initial;
  const skipNextBlur = { current: false };
  let keys!: ReturnType<typeof commitInputKeys>;
  const rerender = () => {
    keys = commitInputKeys({
      dirty: draft !== value,
      commit: () => {
        if (draft !== value) {
          onCommit(draft);
          value = draft;
        }
      },
      restore: () => {
        draft = value;
        rerender();
      },
      blur: () => {},
      skipNextBlur,
    });
  };
  rerender();
  return {
    type: (next: string) => {
      draft = next;
      rerender();
    },
    enter: () => keys.onKeyDown({ key: "Enter", preventDefault() {} }),
  };
}

function numberDraft(
  initial: number,
  limits: { min: number; max: number },
  onCommit: (value: number | null) => void,
) {
  let value: number | null = initial;
  let draft = String(initial);
  const skipNextBlur = { current: false };
  let keys!: ReturnType<typeof commitInputKeys>;
  const rerender = () => {
    keys = commitInputKeys({
      dirty: draft !== (value === null ? "" : String(value)),
      commit: () => {
        const result = numberDraftCommit(draft, value, limits);
        if (result.kind === "commit") {
          onCommit(result.value);
          value = result.value;
        }
        draft = result.canonical;
        rerender();
      },
      restore: () => {
        draft = value === null ? "" : String(value);
        rerender();
      },
      blur: () => {},
      skipNextBlur,
    });
  };
  rerender();
  return {
    type: (next: string) => {
      draft = next;
      rerender();
    },
    enter: () => keys.onKeyDown({ key: "Enter", preventDefault() {} }),
  };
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
    async finish(expectedWrites = 3) {
      // A later unrelated edit must survive every input save before it.
      onUpdate((next) => { next.name = "Later edit"; });
      expect(written).toEqual([]);
      release();
      expect(await Promise.all(pending)).toEqual(pending.map(() => true));
      expect(fail).not.toHaveBeenCalled();
      expect(written).toHaveLength(expectedWrites);
      expect(committed.config.providers[0].name).toBe("Later edit");
    },
  };
}

describe.each([false, true])("event values saved after dispatch (in-flight save: %s)", (blocked) => {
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

describe.each([false, true])("decision fields use shared commit inputs (in-flight save: %s)", (blocked) => {
  function decisionFields() {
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
    const all = elements(tree);
    const pathField = all.find((element) => element.props.label === "providers.decision_path");
    const thresholdField = all.find((element) => element.props.label === "providers.decision_threshold");
    expect(pathField?.type).toBe(TextField);
    expect(thresholdField?.type).toBe(NumberField);
    expect(thresholdField?.props).toMatchObject({ min: 0.5, max: 1 });
    const pathCommit = vi.fn(pathField!.props.onCommit as (value: string) => void);
    const thresholdCommit = vi.fn(thresholdField!.props.onCommit as (value: number | null) => void);
    return {
      h,
      pathCommit,
      thresholdCommit,
      path: textDraft(h.provider.decision.path, pathCommit),
      threshold: numberDraft(
        h.provider.decision.threshold,
        { min: thresholdField!.props.min as number, max: thresholdField!.props.max as number },
        thresholdCommit,
      ),
    };
  }

  it("defers path edits until commit and saves only the committed value", async () => {
    const { h, path, pathCommit } = decisionFields();
    path.type("/v1/first");
    path.type("/v1/second");
    expect(pathCommit).not.toHaveBeenCalled();
    expect(h.written).toEqual([]);

    path.enter();
    expect(pathCommit).toHaveBeenCalledExactlyOnceWith("/v1/second");
    await h.finish(2);
    expect(h.written[0].providers[0].decision.path).toBe("/v1/second");
    expect(h.written[1].providers[0].name).toBe("Later edit");
  });

  it("defers threshold edits and clamps both ends to 0.5..1", async () => {
    const { h, threshold, thresholdCommit } = decisionFields();
    threshold.type("0.1");
    expect(thresholdCommit).not.toHaveBeenCalled();
    expect(h.written).toEqual([]);

    threshold.enter();
    expect(thresholdCommit).toHaveBeenLastCalledWith(0.5);
    threshold.type("2");
    threshold.enter();
    expect(thresholdCommit).toHaveBeenLastCalledWith(1);
    await h.finish(3);
    expect(h.written.slice(0, 2).map((config) => config.providers[0].decision.threshold)).toEqual([0.5, 1]);
    expect(h.written[2].providers[0].name).toBe("Later edit");
  });

  it("leaves a non-finite threshold draft uncommitted", async () => {
    const { h, threshold, thresholdCommit } = decisionFields();
    threshold.type("Infinity");
    threshold.enter();
    expect(thresholdCommit).not.toHaveBeenCalled();
    expect(h.written).toEqual([]);
    await h.finish(1);
    expect(h.written[0].providers[0].name).toBe("Later edit");
  });
});
