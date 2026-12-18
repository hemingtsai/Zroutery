import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../../api";
import { en, type Dict, type TKey } from "../../i18n/en";
import { zh } from "../../i18n/zh";
import { zhTW } from "../../i18n.zhTW";
import { GeneralPane } from "./general";

let dictionary: Dict = en;
vi.mock("../../i18n", async (original) => ({
  ...await original<typeof import("../../i18n")>(),
  useI18n: () => ({ lang: "en", setLang: vi.fn(), t: (key: TKey) => dictionary[key] ?? key }),
}));

const snapshot = {
  config: {
    window: { launch_on_login: false, silent_start: false, keep_in_tray: false },
    balances: { enabled: false, interval_secs: 900 },
  },
  version: "1.0.0",
  config_path: "/tmp/config.json",
} as unknown as Snapshot;

function render(skinFallback: boolean, dict: Dict): string {
  dictionary = dict;
  return renderToStaticMarkup(createElement(GeneralPane, {
    snapshot,
    save: vi.fn(),
    mode: "geek",
    onModeChange: vi.fn(),
    themePref: "system",
    onThemePref: vi.fn(),
    skin: "industrial",
    skinFallback,
    onSkinChange: vi.fn(),
    simpleOnly: false,
  }));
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
