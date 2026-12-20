import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ImportedHistoryQuery } from "../../api";
import { en } from "../../i18n/en";
import { zh } from "../../i18n/zh";
import { zhTW } from "../../i18n.zhTW";
import {
  DATA_SOURCE_PLACEHOLDER,
  DUPLICATE_OPTIONS,
  GRANULARITY_OPTIONS,
  IMPORT_FILTER_ALL,
  PRICED_OPTIONS,
  duplicateValue,
  filterOptions,
  granularityValue,
  pricedValue,
  withDuplicate,
  withGranularity,
  withPriced,
} from "./importFilters";

const dictionaries = { en, zh, zhTW };

const narrowing: ImportedHistoryQuery = {
  page: 3,
  page_size: 50,
  source: "cc-switch",
  granularity: "day",
  duplicate: "suspected",
  priced: false,
};

describe("import browse filter options", () => {
  it("offers the sentinel first and one real value per choice", () => {
    expect(GRANULARITY_OPTIONS.map((option) => option.value)).toEqual([IMPORT_FILTER_ALL, "request", "day"]);
    expect(DUPLICATE_OPTIONS.map((option) => option.value)).toEqual([IMPORT_FILTER_ALL, "suspected", "none"]);
    expect(PRICED_OPTIONS.map((option) => option.value)).toEqual([IMPORT_FILTER_ALL, "yes", "no"]);
  });

  it("labels every option in all three dictionaries", () => {
    for (const options of [GRANULARITY_OPTIONS, DUPLICATE_OPTIONS, PRICED_OPTIONS]) {
      for (const option of options) {
        for (const dict of Object.values(dictionaries)) {
          expect(dict[option.label]).toBeTruthy();
        }
      }
    }
  });

  it("renders the options through the reader's dictionary", () => {
    expect(filterOptions(GRANULARITY_OPTIONS, (key) => zh[key])).toEqual([
      { value: IMPORT_FILTER_ALL, label: "全部" },
      { value: "request", label: "请求" },
      { value: "day", label: "聚合" },
    ]);
    expect(filterOptions(PRICED_OPTIONS, (key) => zhTW[key])[1]).toEqual({
      value: "yes",
      label: "已計價",
    });
  });
});

describe("import browse filter values", () => {
  it("shows the sentinel when the query is not narrowing", () => {
    expect(granularityValue({})).toBe(IMPORT_FILTER_ALL);
    expect(duplicateValue({})).toBe(IMPORT_FILTER_ALL);
    expect(pricedValue({})).toBe(IMPORT_FILTER_ALL);
  });

  it("maps a narrowing query back to its selected option", () => {
    expect(granularityValue(narrowing)).toBe("day");
    expect(duplicateValue(narrowing)).toBe("suspected");
    expect(pricedValue(narrowing)).toBe("no");
    expect(pricedValue({ priced: true })).toBe("yes");
  });
});

describe("import browse filter changes", () => {
  it("sets a real choice, keeps the other filters and resets the page", () => {
    const next = withGranularity(narrowing, "request");
    expect(next.granularity).toBe("request");
    expect(next.source).toBe("cc-switch");
    expect(next.duplicate).toBe("suspected");
    expect(next.page).toBe(1);
  });

  it("clears the field on the sentinel instead of storing it", () => {
    const next = withGranularity(narrowing, IMPORT_FILTER_ALL);
    expect(next.granularity).toBeUndefined();
    expect(next.page).toBe(1);

    const duplicate = withDuplicate(narrowing, IMPORT_FILTER_ALL);
    expect(duplicate.duplicate).toBeUndefined();

    const priced = withPriced(narrowing, IMPORT_FILTER_ALL);
    expect(priced.priced).toBeUndefined();
  });

  it("carries the priced tri-state through its option values", () => {
    expect(withDuplicate(narrowing, "none").duplicate).toBe("none");
    expect(withPriced(narrowing, "yes").priced).toBe(true);
    expect(withPriced(narrowing, "no").priced).toBe(false);
    expect(withPriced(narrowing, "yes").page).toBe(1);
  });
});

describe("the data source hint", () => {
  it("is a localised sentence, not the list of accepted values", () => {
    for (const dict of Object.values(dictionaries)) {
      expect(dict[DATA_SOURCE_PLACEHOLDER]).toBeTruthy();
    }
    expect(zh[DATA_SOURCE_PLACEHOLDER]).not.toBe(en[DATA_SOURCE_PLACEHOLDER]);
    expect(zhTW[DATA_SOURCE_PLACEHOLDER]).not.toBe(en[DATA_SOURCE_PLACEHOLDER]);
  });

  it("is rendered from the dictionary, with no English literal left in the page", () => {
    const source = readFileSync(resolve(process.cwd(), "src/pages/Activity.tsx"), "utf8");
    expect(source).toContain("placeholder={t(DATA_SOURCE_PLACEHOLDER)}");
    expect(source).not.toMatch(/placeholder="[^"]+"/);
  });
});
