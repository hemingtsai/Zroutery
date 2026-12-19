import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../../api";
import { Segment } from "../../components";
import { en, type Dict, type TKey } from "../../i18n/en";
import { zh } from "../../i18n/zh";
import { zhTW } from "../../i18n.zhTW";
import { GeneralPane } from "./general";

let dictionary: Dict = en;
vi.mock("../../i18n", async (original) => ({
  ...await original<typeof import("../../i18n")>(),
  useI18n: () => ({ lang: "en", setLang: vi.fn(), t: (key: TKey) => dictionary[key] ?? key }),
}));

function makeSnapshot(windowOverrides: Partial<Snapshot["config"]["window"]> = {}): Snapshot {
  return {
    config: {
      window: {
        launch_on_login: false,
        silent_start: false,
        keep_in_tray: false,
        ...windowOverrides,
      },
      balances: { enabled: false, interval_secs: 900 },
    },
    version: "1.0.0",
    config_path: "/tmp/config.json",
  } as unknown as Snapshot;
}

function props(overrides: Partial<Parameters<typeof GeneralPane>[0]> = {}): Parameters<typeof GeneralPane>[0] {
  return {
    snapshot: makeSnapshot(),
    save: vi.fn(),
    mode: "geek",
    onModeChange: vi.fn(),
    themePref: "system",
    onThemePref: vi.fn(),
    skin: "industrial",
    skinFallback: false,
    onSkinChange: vi.fn(),
    simpleOnly: false,
    ...overrides,
  };
}

function render(skinFallback: boolean, dict: Dict, snapshot: Snapshot = makeSnapshot()): string {
  dictionary = dict;
  return renderToStaticMarkup(createElement(GeneralPane, {
    ...props(),
    snapshot,
    skinFallback,
  }));
}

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

describe("skin fallback notice", () => {
  it.each([
    ["en", en],
    ["zh", zh],
    ["zh-TW", zhTW],
  ] as const)("shows one localized explanation in %s only when the skin fell back", (_lang, dict) => {
    const html = render(true, dict);
    expect(html).toContain(dict["skin.fallback"]);
    expect(render(false, dict)).not.toContain(dict["skin.fallback"]);
  });
});

describe("appearance controls", () => {
  it("uses Segment for mode, language and theme with the existing theme options and callback", () => {
    dictionary = en;
    const onThemePref = vi.fn();
    const tree = GeneralPane(props({ onThemePref })) as ReactElement;
    const segments = elements(tree).filter((element) => element.type === Segment);
    expect(segments.map((segment) => segment.props.ariaLabel)).toEqual([
      en["mode.toggle_aria"],
      en["settings.language"],
      en["settings.theme"],
    ]);
    const theme = segments[2];
    expect(theme.props.value).toBe("system");
    expect(theme.props.options).toEqual([
      { value: "system", label: en["theme.system"] },
      { value: "light", label: en["theme.light"] },
      { value: "dark", label: en["theme.dark"] },
    ]);
    (theme.props.onChange as (value: string) => void)("dark");
    expect(onThemePref).toHaveBeenCalledExactlyOnceWith("dark");
  });

  it("shows the silent-start row only when launch at login is enabled", () => {
    dictionary = en;
    const off = render(false, en, makeSnapshot({ launch_on_login: false, silent_start: true }));
    expect(off).not.toContain(en["win.silent_start"]);
    expect(off).not.toContain(en["win.silent_start_hint"]);

    const on = render(false, en, makeSnapshot({ launch_on_login: true, silent_start: true }));
    expect(on).toContain(en["win.silent_start"]);
    expect(on).toContain(en["win.silent_start_hint"]);
    expect(on).toContain(`aria-label="${en["win.silent_start"]}"`);
  });
});
