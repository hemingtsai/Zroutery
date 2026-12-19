/**
 * Bulk catalogue import: fetch a provider's models.dev listing, filter,
 * multi-select, and add the chosen models in one save.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  TIERS,
  type AppConfig,
  api,
  emptyModel,
  errorText,
  previewId,
  virtualId,
  type DiscoveredModel,
  type ModelEntry,
  type ModelTier,
  type Provider,
} from "../../api";
import { describeBackendError, useI18n } from "../../i18n";
import { Badge, Button, EmptyState, Loading, ModelSummary, Select, Toggle, useToast } from "../../components";
import { catalogueChoice } from "../../modelChoices";
import { modelPriceText } from "./priceText";

/**
 * Rows drawn at once. A catalogue is a remote list of unbounded length; the
 * panel is a picker, not a table to read end to end, so it draws a bounded
 * first screen and says how many it left out.
 */
const CATALOGUE_LIMIT = 200;

/**
 * Add several models from the selected provider's own catalogue.
 *
 * The provider drawer could already add one catalogue entry at a time, with a
 * tier chosen per row. This is the bulk path: search, filter, select, one tier
 * for the batch, one save. It reads the same `fetch_provider_models` command
 * and copies the same fields — prices, the context window, the output cap and
 * the capability flags — so an imported model is not a poorer entry than one
 * typed by hand.
 *
 * A decision provider has no catalogue to browse, so the control is absent
 * there rather than present and empty.
 */
export function CatalogueImport({
  provider,
  configured,
  save,
  busy,
  onImported,
}: {
  provider: Provider | undefined;
  /** Upstream name to configured entry, for the models this provider already has. */
  configured: Map<string, ModelEntry>;
  save: (mutate: (config: AppConfig) => AppConfig | null) => Promise<boolean>;
  busy: boolean;
  /** The exposed id of the first model an import added, to open its drawer. */
  onImported?: (id: string) => void;
}) {
  const { t } = useI18n();
  const notify = useToast();
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<DiscoveredModel[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(provider?.kind === "opencode_zen_free");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [tier, setTier] = useState<ModelTier | "none">("none");
  // Which catalogue request is allowed to answer; unmounting bumps it.
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (models ?? []).filter(
      (d) =>
        (!freeOnly || d.free) &&
        (!needle || d.id.toLowerCase().includes(needle)),
    );
  }, [models, freeOnly, query]);

  if (!provider || provider.kind === "decision") return null;

  const load = async () => {
    const request = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const found = await api.fetchModels(provider);
      if (request !== generation.current) return;
      setModels(found);
      if (found.length === 0) {
        notify("error", t("providers.empty_catalogue", { name: provider.name }));
      }
    } catch (e) {
      if (request !== generation.current) return;
      // The panel keeps the failure until a retry replaces it: a toast is
      // gone before the operator has read the reason.
      setError(describeBackendError(t, errorText(e)));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // The selection is the whole catalogue's, not the filtered view's: a row
  // hidden by the search stays chosen, is counted, and is imported.
  const chosen = (models ?? []).filter(
    (d) => selected.has(d.id) && !configured.has(d.id),
  );
  const chosenCount = chosen.length;
  const hiddenChosen =
    chosenCount -
    visible.filter((d) => selected.has(d.id) && !configured.has(d.id)).length;

  const addSelected = async () => {
    if (chosenCount === 0) return;
    const ok = await save((cfg) => {
      const next = structuredClone(cfg);
      for (const entry of chosen) {
        if (
          next.models.some(
            (m) => m.provider_id === provider.id && m.upstream_model === entry.id,
          )
        ) {
          continue;
        }
        next.models.push(
          emptyModel(provider.id, entry.id, {
            tier: tier === "none" ? null : tier,
            pricing: entry.pricing,
            context_window: entry.context_window ?? null,
            max_output_tokens: entry.max_output ?? null,
            ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
            effort_levels: entry.effort_levels ?? [],
          }),
        );
      }
      return next;
    });
    if (ok) {
      setSelected(new Set());
      notify("ok", t("models.imported", { n: chosenCount }));
      onImported?.(previewId(provider.id, chosen[0].id));
    }
  };

  /** Add every visible, not-yet-configured row to the selection. */
  const selectAll = () =>
    setSelected((current) => {
      const next = new Set(current);
      for (const entry of visible) if (!configured.has(entry.id)) next.add(entry.id);
      return next;
    });

  return (
    <>
      <div className="controls">
        <Button
          kind="ghost"
          disabled={busy || loading}
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next && models === null) void load();
          }}
        >
          {open ? t("models.import_hide") : t("models.import_browse")}
        </Button>
        {open && (
          <Button kind="ghost" disabled={loading} onClick={() => void load()}>
            {t("models.refresh")}
          </Button>
        )}
        {loading && <Loading>{t("common.loading")}</Loading>}
      </div>
      {open && error && (
        <>
          <p className="field-hint field-hint-danger" role="alert">
            {error}
          </p>
          <Button kind="ghost" onClick={() => void load()}>
            {t("models.retry")}
          </Button>
        </>
      )}
      {open && models !== null && (
        <>
          <div className="controls">
            <input
              type="search"
              aria-label={t("models.import_search")}
              placeholder={t("models.import_search")}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
            {provider.kind === "opencode_zen_free" && (
              <Toggle
                label={t("providers.free_only")}
                hint={t("providers.free_only_hint")}
                checked={freeOnly}
                onChange={setFreeOnly}
              />
            )}
            <Select<ModelTier | "none">
              ariaLabel={t("models.import_tier")}
              value={tier}
              onChange={setTier}
              options={[
                { value: "none", label: t("models.no_tier") },
                ...TIERS.map((c) => ({ value: c, label: virtualId(c) })),
              ]}
            />
            <Button
              kind="primary"
              disabled={busy || chosenCount === 0}
              onClick={() => void addSelected()}
            >
              {t("models.import_add", { n: chosenCount })}
            </Button>
          </div>
          <div className="controls">
            <Button kind="ghost" onClick={selectAll}>
              {t("models.select_all")}
            </Button>
            <Button kind="ghost" onClick={() => setSelected(new Set())}>
              {t("common.clear")}
            </Button>
            <span className="muted">{t("models.selected", { n: chosenCount })}</span>
            {hiddenChosen > 0 && (
              <span className="muted">{t("models.hidden", { n: hiddenChosen })}</span>
            )}
          </div>
          <p className="muted">
            {freeOnly
              ? t("providers.catalogue_shown", {
                  shown: visible.length,
                  total: models.length,
                })
              : t("providers.catalogue_total", { total: models.length })}
            {visible.length > CATALOGUE_LIMIT
              ? ` · ${t("models.capped", {
                  shown: CATALOGUE_LIMIT,
                  total: visible.length,
                })}`
              : ""}
          </p>
          {visible.length === 0 ? (
            <EmptyState
              title={
                freeOnly
                  ? t("providers.catalogue_no_free", { total: models.length })
                  : t("models.import_empty")
              }
            />
          ) : (
            <div className="list">
              {visible.slice(0, CATALOGUE_LIMIT).map((entry) => {
                const price = modelPriceText(entry.pricing, t);
                return (
                  <label key={entry.id} className={`list-row ${configured.has(entry.id) ? "muted" : ""}`}>
                    <input
                      type="checkbox"
                      aria-label={entry.id}
                      checked={configured.has(entry.id) || selected.has(entry.id)}
                      disabled={configured.has(entry.id)}
                      onChange={() => toggle(entry.id)}
                    />
                    <div className="row-main">
                      <ModelSummary
                        choice={{
                          ...catalogueChoice(entry, provider, configured.get(entry.id)),
                          badges: entry.free ? (
                            <Badge>{t("providers.free_badge")}</Badge>
                          ) : undefined,
                        }}
                      />
                      <span className="row-sub">{price.line}</span>
                    </div>
                    {configured.has(entry.id) && (
                      <Badge tone="ok">{t("models.import_added")}</Badge>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
    </>
  );
}
