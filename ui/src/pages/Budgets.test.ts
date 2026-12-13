import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Budget, Snapshot } from "../api";
import { en, type Dict, type TKey } from "../i18n/en";
import { zh } from "../i18n/zh";
import { zhTW } from "../i18n.zhTW";
import Budgets from "./Budgets";

let dictionary: Dict = en;
vi.mock("../i18n", async (original) => ({
  ...await original<typeof import("../i18n")>(),
  useI18n: () => ({ t: (key: TKey) => dictionary[key] }),
}));

const budget: Budget = {
  id: "disabled-budget",
  scope: { kind: "global" },
  period: "day",
  limit: { currency: "USD", amount: 100 },
  enabled: false,
  on_exceeded: { action: "reject" },
};
const snapshot = {
  config: { providers: [] },
  budgets: [{ budget, spent: { currency: "USD", amount: 0 }, used: 0 }],
} as unknown as Snapshot;

describe.each([
  {
    lang: "en", dict: en,
    prerequisites: ["effective or explicit fallback rate", "Each covered scope", "enabled limit matching the executed billing currency", "rejected even below the limit"],
    defaults: ["enabled immediately when saved", "default to rejecting requests"],
  },
  {
    lang: "zh", dict: zh,
    prerequisites: ["有效价格或显式兜底价", "每个覆盖范围", "实际执行计费币种匹配的已启用限额", "即使未到限额也会拒绝请求"],
    defaults: ["保存后默认立即启用", "默认拒绝请求"],
  },
  {
    lang: "zh-TW", dict: zhTW,
    prerequisites: ["有效價格或明確設定的備援價格", "每個覆蓋範圍", "實際執行計費幣別相符的已啟用限額", "即使未達限額也會拒絕請求"],
    defaults: ["儲存後預設立即啟用", "預設拒絕請求"],
  },
])("budget guidance in $lang", ({ dict, prerequisites, defaults }) => {
  it("shows the admission requirements before an existing budget can be enabled, even at zero spend", () => {
    dictionary = dict;
    const html = renderToStaticMarkup(createElement(Budgets, {
      snapshot, save: async () => true, busy: false,
    }));
    const warning = dict["budget.preconditions_hint"];
    for (const phrase of prerequisites) expect(warning).toContain(phrase);
    expect(html).toContain(`<p class="field-hint">${warning}</p>`);
    expect(html.indexOf(warning)).toBeLessThan(html.indexOf('type="checkbox"'));
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain('checked=""');
  });

  it("explains the creation defaults in the reader's language", () => {
    for (const phrase of defaults) expect(dict["budget.create_hint"]).toContain(phrase);
  });
});
