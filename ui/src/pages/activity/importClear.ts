import { api, type ImportClearScope, type ImportedHistoryQuery } from "../../api";
import { num, type ConfirmRequest } from "../../components";
import type { TKey } from "../../i18n";

type Translate = (key: TKey, params?: Record<string, string | number>) => string;

/** Preview the backend's identity scope, independently of the narrower browse query. */
export async function importedClearConfirmation(
  filters: ImportedHistoryQuery,
  t: Translate,
  onConfirm: (scope: ImportClearScope) => void,
): Promise<ConfirmRequest | null> {
  const scope: ImportClearScope = {};
  if (filters.source) scope.source = filters.source;
  if (filters.instance) scope.instance = filters.instance;
  if (filters.client) scope.client = filters.client;
  if (Object.keys(scope).length === 0) return null;

  const preview = await api.queryImportedHistory({ ...scope, page: 1, page_size: 1 });
  const value = (field: string | null | undefined) =>
    field ? JSON.stringify(field) : t("activity.import_filter_all");
  return {
    title: t("activity.import_browse_clear_scope"),
    body: t("activity.import_browse_clear_scope_body", {
      n: num(preview.total),
      source: value(scope.source),
      instance: value(scope.instance),
      client: value(scope.client),
    }),
    confirmLabel: t("activity.import_browse_clear_scope"),
    danger: true,
    onConfirm: () => onConfirm(scope),
  };
}
