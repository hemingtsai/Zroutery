/**
 * The imported-history browse filters, as data.
 *
 * The three enum filters are shared Selects now, not native menus, and a
 * Select is a value plus a list of options plus the mapping between them. That
 * mapping is the part worth testing without a browser: "no filter" is a
 * sentinel (Radix rejects the empty string), the query field is optional, and
 * every choice resets pagination because a page number is meaningless across a
 * change of denominator. The labels are dictionary keys, not sentences, so the
 * same option list serves all three languages.
 */
import type { ImportedDuplicate, ImportedGranularity, ImportedHistoryQuery } from "../../api";
import type { TKey } from "../../i18n";

/** The "any" choice. A real option value, never stored in the query. */
export const IMPORT_FILTER_ALL = "__all__";

export interface FilterOption {
  value: string;
  label: TKey;
}

export const GRANULARITY_OPTIONS: FilterOption[] = [
  { value: IMPORT_FILTER_ALL, label: "activity.import_filter_all" },
  { value: "request", label: "activity.import_filter_request" },
  { value: "day", label: "activity.import_filter_aggregate" },
];

export const DUPLICATE_OPTIONS: FilterOption[] = [
  { value: IMPORT_FILTER_ALL, label: "activity.import_filter_all" },
  { value: "suspected", label: "activity.import_filter_duplicate_yes" },
  { value: "none", label: "activity.import_filter_duplicate_no" },
];

export const PRICED_OPTIONS: FilterOption[] = [
  { value: IMPORT_FILTER_ALL, label: "activity.import_filter_all" },
  { value: "yes", label: "activity.import_filter_priced_yes" },
  { value: "no", label: "activity.import_filter_priced_no" },
];

/** The options as the Select shows them, in the reader's language. */
export function filterOptions(
  options: FilterOption[],
  t: (key: TKey) => string,
): { value: string; label: string }[] {
  return options.map((option) => ({ value: option.value, label: t(option.label) }));
}

/**
 * The data-source field's hint. The accepted values stay in the datalist as
 * data (`proxy`, `session_log`, …) and are never translated; the hint itself
 * is a sentence and lives in the dictionaries.
 */
export const DATA_SOURCE_PLACEHOLDER: TKey = "activity.import_filter_data_source_hint";

/** What each Select shows for the current query. */
export function granularityValue(query: ImportedHistoryQuery): string {
  return query.granularity ?? IMPORT_FILTER_ALL;
}

export function duplicateValue(query: ImportedHistoryQuery): string {
  return query.duplicate ?? IMPORT_FILTER_ALL;
}

export function pricedValue(query: ImportedHistoryQuery): string {
  return query.priced === true ? "yes" : query.priced === false ? "no" : IMPORT_FILTER_ALL;
}

/*
 * The next query for each choice: the sentinel clears the field (undefined, not
 * null, so the query object stays as sparse as it was), a real value sets it,
 * and the page resets because the row set changed under the pager. Other
 * filters are carried untouched.
 */
export function withGranularity(query: ImportedHistoryQuery, value: string): ImportedHistoryQuery {
  return {
    ...query,
    granularity: value === IMPORT_FILTER_ALL ? undefined : (value as ImportedGranularity),
    page: 1,
  };
}

export function withDuplicate(query: ImportedHistoryQuery, value: string): ImportedHistoryQuery {
  return {
    ...query,
    duplicate: value === IMPORT_FILTER_ALL ? undefined : (value as ImportedDuplicate),
    page: 1,
  };
}

export function withPriced(query: ImportedHistoryQuery, value: string): ImportedHistoryQuery {
  return {
    ...query,
    priced: value === "yes" ? true : value === "no" ? false : undefined,
    page: 1,
  };
}
