import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, type ImportedHistoryQuery } from "../../api";
import { en, type Dict, type TKey } from "../../i18n/en";
import { zh } from "../../i18n/zh";
import { zhTW } from "../../i18n.zhTW";
import { importedClearConfirmation } from "./importClear";

vi.mock("../../api", () => ({ api: { queryImportedHistory: vi.fn(), clearImportedUsageScoped: vi.fn() } }));

function translate(dict: Dict) {
  return (key: TKey, params?: Record<string, string | number>) =>
    dict[key].replace(/\{(\w+)\}/g, (token, name) => String(params?.[name] ?? token));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.queryImportedHistory).mockResolvedValue({
    records: [], page: 1, page_size: 1, total: 219, revision: 7,
  });
});

function bodyText(request: Awaited<ReturnType<typeof importedClearConfirmation>>): string {
  return typeof request?.body === "string" ? request.body : "";
}

describe("imported history clear confirmation", () => {
  it("counts the deletion scope across all pages and dates, then clears exactly that scope after confirmation", async () => {
    const filters: ImportedHistoryQuery = {
      source: "ccswitch", instance: "desktop", client: "claude",
      provider_id: "provider-a", model: "model-a", currency: "USD", data_source: "proxy",
      from: "2026-12-01", until: "2026-12-02", granularity: "request", duplicate: "suspected", priced: false,
      page: 3, page_size: 50, expected_revision: 1,
    };
    const request = await importedClearConfirmation(filters, translate(en), (scope) => void api.clearImportedUsageScoped(scope));
    expect(api.queryImportedHistory).toHaveBeenCalledExactlyOnceWith({
      source: "ccswitch", instance: "desktop", client: "claude", page: 1, page_size: 1,
    });
    expect(bodyText(request)).toContain("Estimated removal: 219 imported facts matching all of these conditions");
    expect(bodyText(request)).toContain('Source = "ccswitch"; Instance = "desktop"; Client = "claude"');
    expect(bodyText(request)).toContain("This covers all dates and pages");
    expect(bodyText(request)).toContain("Provider, model, currency, data source, date, granularity, duplicate and pricing filters do not limit deletion");
    expect(bodyText(request)).toContain("records outside the current list may be removed");
    expect(bodyText(request)).toContain("This cannot be undone");
    expect(bodyText(request)).toContain("count may change if history changes");
    expect(request?.title).toBe("Clear by source / instance / client");
    expect(request?.confirmLabel).toBe(request?.title);
    expect(request?.danger).toBe(true);
    expect(api.clearImportedUsageScoped).not.toHaveBeenCalled();

    // Edits after preview must not silently retarget the confirmed deletion.
    filters.source = "opencode";
    request?.onConfirm();
    expect(api.clearImportedUsageScoped).toHaveBeenCalledExactlyOnceWith({
      source: "ccswitch", instance: "desktop", client: "claude",
    });
  });

  it.each([
    ["en", en, 'Source = "ccswitch"; Instance = All; Client = All', "outside the current list", "cannot be undone"],
    ["zh", zh, '来源 = "ccswitch"；实例 = 全部；客户端 = 全部', "当前列表之外", "无法撤销"],
    ["zhTW", zhTW, '來源 = "ccswitch"；實例 = 全部；用戶端 = 全部', "目前清單之外", "無法復原"],
  ] as const)("%s explicitly names the scope, unrestricted dimensions, count and warning", async (_lang, dict, scope, outside, irreversible) => {
    const request = await importedClearConfirmation({ source: "ccswitch" }, translate(dict), vi.fn());
    expect(bodyText(request)).toContain(scope);
    expect(bodyText(request)).toContain("219");
    expect(bodyText(request)).toContain(outside);
    expect(bodyText(request)).toContain(irreversible);
    expect(bodyText(request)).not.toMatch(/\{\w+\}/);
  });

  it.each(["source", "instance", "client"] as const)("accepts a %s-only scope and labels the other dimensions unrestricted", async (key) => {
    const request = await importedClearConfirmation({ [key]: "selected" }, translate(en), vi.fn());
    expect(api.queryImportedHistory).toHaveBeenCalledExactlyOnceWith({ [key]: "selected", page: 1, page_size: 1 });
    expect(bodyText(request).match(/= All/g)).toHaveLength(2);
  });

  it("distinguishes a literal All identity from an unrestricted field", async () => {
    const request = await importedClearConfirmation({ client: "All" }, translate(en), vi.fn());
    expect(bodyText(request)).toContain('Source = All; Instance = All; Client = "All"');
  });

  it("refuses an empty identity scope even when narrower browse filters are selected", async () => {
    const onConfirm = vi.fn();
    expect(await importedClearConfirmation({ source: "", instance: null, model: "model-a", priced: false }, translate(en), onConfirm)).toBeNull();
    expect(api.queryImportedHistory).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("does not offer a destructive confirmation when the deletion count cannot be read", async () => {
    vi.mocked(api.queryImportedHistory).mockRejectedValue(new Error("history unavailable"));
    const onConfirm = vi.fn();
    await expect(importedClearConfirmation({ source: "ccswitch" }, translate(en), onConfirm)).rejects.toThrow("history unavailable");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(api.clearImportedUsageScoped).not.toHaveBeenCalled();
  });
});
