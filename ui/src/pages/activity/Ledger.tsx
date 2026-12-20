import type { MouseEvent, ReactNode } from "react";
import {
  Badge,
  Button,
  Disclosure,
  EmptyState,
  Failure,
  Section,
  Segment,
  StatusDot,
  num,
} from "../../components";
import {
  totalsText,
  type ClientTotals,
  type ModelHealth,
  type StatsSummary,
} from "../../api";
import { useI18n } from "../../i18n";
import { Fold } from "./Fold";

interface LedgerProps {
  summary: Pick<StatsSummary, "per_client" | "per_model">;
  health: ModelHealth[];
  usageSource: "local" | "standby";
  dimension: "client" | "model";
  onDimensionChange: (dimension: "client" | "model") => void;
  streamClient: string | null;
  streamModel: string | null;
  onToggleClient: (clientId: string) => void;
  onToggleModel: (modelId: string) => void;
  onClearClient: (clientId: string, clientName: string) => void;
  modelLabel: (modelId: string) => string;
  historyError: string | null;
  importedRows: number;
  exportedPath: string | null;
  shortPath: (path: string) => string;
  onExport: () => void;
  onImport: () => void;
}

const rowActivate =
  (toggle: () => void) =>
  (event: MouseEvent<HTMLTableRowElement>): void => {
    if ((event.target as HTMLElement).closest("button, a")) return;
    toggle();
  };

/** The keyboard route into a ledger row's stream filter. */
function LedgerName({
  pressed,
  onToggle,
  title,
  children,
}: {
  pressed: boolean;
  onToggle: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ledger-name"
      aria-pressed={pressed}
      title={title}
      onClick={onToggle}
    >
      {children}
    </button>
  );
}

function ClientNameCell({
  client,
  pressed,
  onToggle,
}: {
  client: ClientTotals;
  pressed: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  if (client.client_name && client.client_name !== client.client_id) {
    return (
      <LedgerName pressed={pressed} onToggle={onToggle}>
        <span className="mono">{client.client_name}</span>
        <span className="muted"> · {client.client_id}</span>
      </LedgerName>
    );
  }
  const shortId = client.client_id.length > 24
    ? `${client.client_id.slice(0, 23)}…`
    : client.client_id;
  return (
    <LedgerName pressed={pressed} onToggle={onToggle} title={client.client_id}>
      <span className="muted">
        {t("activity.client_unknown")} <span className="mono">{shortId}</span>
      </span>
    </LedgerName>
  );
}

const isStray = (client: ClientTotals) =>
  client.requests <= 1 && client.failures >= client.requests && Object.keys(client.cost).length === 0;

export function ActivityLedger({
  summary,
  health,
  usageSource,
  dimension,
  onDimensionChange,
  streamClient,
  streamModel,
  onToggleClient,
  onToggleModel,
  onClearClient,
  modelLabel,
  historyError,
  importedRows,
  exportedPath,
  shortPath,
  onExport,
  onImport,
}: LedgerProps) {
  const { t } = useI18n();
  const majorClients = summary.per_client
    .filter((client) => !isStray(client))
    .sort((a, b) => b.requests - a.requests || a.client_id.localeCompare(b.client_id));
  const strayClients = summary.per_client.filter(isStray);
  const ledgerModels = [...summary.per_model].sort(
    (a, b) => b.requests - a.requests || a.model_id.localeCompare(b.model_id),
  );
  const healthByModel = new Map(
    (usageSource === "local" ? health : []).map((item) => [item.model_id, item]),
  );

  return (
    <Section
      title={t("activity.ledger")}
      hint={t("activity.ledger_hint")}
      actions={
        <div className="row gap wrap">
          <Segment<"client" | "model">
            ariaLabel={t("activity.ledger_cut")}
            value={dimension}
            onChange={onDimensionChange}
            options={[
              { value: "client", label: t("activity.by_client") },
              { value: "model", label: t("activity.by_model") },
            ]}
          />
          {usageSource === "local" && (
            <>
              <button type="button" className="linky" onClick={onExport}>
                {t("activity.export_history")}
              </button>
              <button type="button" className="linky" onClick={onImport}>
                {t("activity.import_history")}
              </button>
            </>
          )}
        </div>
      }
    >
      {historyError && <Failure>{historyError}</Failure>}
      {usageSource === "local" && importedRows > 0 && (
        <p className="field-hint">{t("activity.ledger_local_only")}</p>
      )}
      {exportedPath && (
        <p className="field-hint" title={exportedPath}>
          {t("activity.exported_to", { path: shortPath(exportedPath) })}
        </p>
      )}
      {dimension === "client" ? (
        summary.per_client.length === 0 ? (
          <EmptyState title={t("activity.nothing")} />
        ) : (
          /*
           * Each cut is its own remembered block: a reader who folded the
           * model table keeps it folded when the segment switches back, and
           * the client table's state is not the model table's. The `key` is
           * load-bearing -- both branches sit at the same position, so
           * without it React would hand the new dimension the old one's
           * remembered open state.
           */
          <Fold
            key="client"
            id="ledger-client"
            title={t("activity.by_client")}
            count={summary.per_client.length}
          >
            <>
              {majorClients.length > 0 && (
                <div className="table-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">{t("activity.client")}</th>
                        <th scope="col">{t("models.requests")}</th>
                        <th scope="col">{t("field.input")} / {t("field.output")}</th>
                        <th scope="col">{t("activity.spend")}</th>
                        {usageSource === "local" && <th scope="col">{t("common.actions")}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {majorClients.map((client) => (
                        <tr
                          key={client.client_id}
                          className={`selectable${streamClient === client.client_id ? " selected" : ""}`}
                          onClick={rowActivate(() => onToggleClient(client.client_id))}
                        >
                          <td>
                            <ClientNameCell
                              client={client}
                              pressed={streamClient === client.client_id}
                              onToggle={() => onToggleClient(client.client_id)}
                            />
                          </td>
                          <td className="mono nowrap">
                            {num(client.requests)}
                            {client.failures > 0 && (
                              <Badge tone="danger">{t("activity.n_failed", { n: client.failures })}</Badge>
                            )}
                          </td>
                          <td className="muted mono">
                            {num(client.input_tokens)} / {num(client.output_tokens)}
                          </td>
                          <td className="mono nowrap">{totalsText(client.cost)}</td>
                          {usageSource === "local" && (
                            <td>
                              <Button
                                kind="ghost"
                                ariaLabel={t("activity.clear_client_named", {
                                  name: client.client_name || client.client_id,
                                })}
                                onClick={() => onClearClient(client.client_id, client.client_name)}
                              >
                                {t("activity.clear_client")}
                              </Button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {strayClients.length > 0 && (
                <div className="stray-clients">
                  <Disclosure title={t("activity.minor_clients", { n: strayClients.length })}>
                    <div className="table-scroll">
                      <table className="table">
                        <tbody>
                          {strayClients.map((client) => (
                            <tr
                              key={client.client_id}
                              className={`selectable${streamClient === client.client_id ? " selected" : ""}`}
                              onClick={rowActivate(() => onToggleClient(client.client_id))}
                            >
                              <td>
                                <ClientNameCell
                                  client={client}
                                  pressed={streamClient === client.client_id}
                                  onToggle={() => onToggleClient(client.client_id)}
                                />
                              </td>
                              <td className="mono nowrap">
                                {num(client.requests)}
                                {client.failures > 0 && (
                                  <Badge tone="danger">{t("activity.n_failed", { n: client.failures })}</Badge>
                                )}
                              </td>
                              <td className="muted mono">
                                {num(client.input_tokens)} / {num(client.output_tokens)}
                              </td>
                              <td className="mono nowrap">{totalsText(client.cost)}</td>
                              {usageSource === "local" && <td>
                                <Button
                                  kind="ghost"
                                  ariaLabel={t("activity.clear_client_named", {
                                    name: client.client_name || client.client_id,
                                  })}
                                  onClick={() => onClearClient(client.client_id, client.client_name)}
                                >
                                  {t("activity.clear_client")}
                                </Button>
                              </td>}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Disclosure>
                </div>
              )}
            </>
          </Fold>
        )
      ) : ledgerModels.length > 0 ? (
        <Fold key="model" id="ledger-model" title={t("activity.by_model")} count={ledgerModels.length}>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t("field.model_name")}</th>
                  <th scope="col">{t("models.requests")}</th>
                  <th scope="col">{t("field.input")} / {t("field.output")}</th>
                  <th scope="col">{t("activity.spend")}</th>
                  <th scope="col">{t("activity.health_col")}</th>
                </tr>
              </thead>
              <tbody>
                {ledgerModels.map((model) => {
                  const item = healthByModel.get(model.model_id);
                  const healthState = item
                    ? [
                        item.total_success + item.total_failure > 0
                          ? t("activity.ok_failed", {
                              ok: num(item.total_success),
                              failed: num(item.total_failure),
                            })
                          : null,
                        item.cooldown_remaining_secs > 0
                          ? t(
                              (item.rate_limit_remaining_secs ?? 0) > 0
                                ? "activity.rate_cooling"
                                : "activity.cooling",
                              { n: item.cooldown_remaining_secs },
                            )
                          : null,
                        item.last_error,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined;
                  return (
                    <tr
                      key={model.model_id}
                      className={`selectable${streamModel === model.model_id ? " selected" : ""}`}
                      onClick={rowActivate(() => onToggleModel(model.model_id))}
                    >
                      <td>
                        <LedgerName
                          pressed={streamModel === model.model_id}
                          onToggle={() => onToggleModel(model.model_id)}
                          title={model.model_id}
                        >
                          <span className="mono">{modelLabel(model.model_id)}</span>
                        </LedgerName>
                      </td>
                      <td className="mono nowrap">
                        {num(model.requests)}
                        {model.failures > 0 && (
                          <Badge tone="danger">{t("activity.n_failed", { n: model.failures })}</Badge>
                        )}
                      </td>
                      <td className="muted mono">
                        {num(model.input_tokens)} / {num(model.output_tokens)}
                      </td>
                      <td className="mono nowrap">{totalsText(model.cost)}</td>
                      <td>
                        {item && (
                          <span title={healthState}>
                            <StatusDot
                              tone={
                                item.cooldown_remaining_secs > 0
                                  ? "warn"
                                  : item.total_failure > item.total_success
                                    ? "danger"
                                    : "ok"
                              }
                              state={healthState}
                            />
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Fold>
      ) : (
        <EmptyState title={t("activity.nothing")} />
      )}
    </Section>
  );
}
