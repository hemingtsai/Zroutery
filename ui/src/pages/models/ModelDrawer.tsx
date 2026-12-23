/**
 * The model detail drawer: summary, tier assignment, performance,
 * configuration (rename, aliases, capabilities, effort levels), price.
 *
 * All writes arrive as `onUpdate(mutate)` — the mutation receives the model
 * from the config being committed, never a captured object.
 */
import { useState, type ReactNode } from "react";
import {
  TIERS,
  contextText,
  modelName,
  ms,
  tierName,
  virtualId,
  type ModelTier,
  type ModelEntry,
  type ModelRow,
  type NamingStyle,
  type Provider,
  type Snapshot,
} from "../../api";
import { useI18n, type TKey } from "../../i18n";
import { protocolLabel } from "../../modelChoices";
import { providerEndpoint } from "../providers/upstreamUrls";
import { SaveFeedbackReset } from "../../saveQueue";
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  KeyValue,
  NumberField,
  Section,
  Select,
  StatusDot,
  TextField,
  Toggle,
} from "../../components";
import { PriceFields } from "./PriceFields";

/**
 * Reasoning-effort levels the gateway accepts, in picker order.
 *
 * Must match `zroutery_core::config::EFFORT_LEVELS`: the takeover offers each
 * class's declared subset as client variants, and a value outside this list is
 * not encodable to any dialect.
 */
export const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

/**
 * Every capability flag, as the drawer's switch grid reads it. The order is
 * the list's, so the drawer and the model summary name the same flags.
 */
const CAPABILITY_TOGGLES: readonly { key: keyof ModelEntry["capabilities"]; label: TKey }[] = [
  { key: "tools", label: "models.tool_use" },
  { key: "vision", label: "models.vision" },
  { key: "thinking", label: "models.thinking" },
  { key: "structured_output", label: "models.structured" },
  { key: "audio", label: "models.audio" },
  { key: "video", label: "models.video" },
  { key: "files", label: "models.files" },
];

/**
 * Everything outside a model entry that names it, resolved by the page.
 *
 * The drawer renders this and never re-derives it: the pool order, the
 * election and the Auto Mode candidates all come from the snapshot, and a
 * second derivation inside the drawer would be a second answer to drift.
 */
export interface ModelUsedBy {
  /** The model's tier, or null when it holds none (a decision model never does). */
  tier: ModelTier | null;
  /** 1-based place among the tier's enabled members, or null when not in that pool. */
  place: number | null;
  /** Enabled members in the tier's pool. */
  poolSize: number;
  /** 1-based place in the last election's order for the tier, when it was ranked. */
  elected: number | null;
  /** Auto Mode pool entries naming this model, each with its pool priority. */
  autoMode: { model: string; priority: number; enabled: boolean }[];
  /** Whether the vision fallback names this model. */
  vision: boolean;
}

/**
 * One model's whole story. "Used for" answers where it sits in routing;
 * performance is what the proxy has observed, not a promise.
 */
export function ModelDrawer({
  row,
  provider,
  health,
  busy,
  namingStyle,
  globalBreakAfterFailures,
  globalCooldownSecs,
  usedBy,
  onClose,
  onUpdate,
  onRename,
  onRemove,
  onTrip,
  onReset,
}: {
  row: ModelRow;
  provider: Provider | undefined;
  health: Snapshot["health"][number] | undefined;
  busy: boolean;
  namingStyle: NamingStyle;
  /** The global breaker tunables, shown as what an empty override follows. */
  globalBreakAfterFailures: number;
  globalCooldownSecs: number;
  /** Where else this model is named, resolved from the snapshot by the page. */
  usedBy: ModelUsedBy;
  onClose: () => void;
  /** Receives the model being committed, so a nested object is merged onto
   *  the latest one rather than a copy captured at render time. */
  onUpdate: (mutate: (model: ModelEntry) => void) => void;
  /** Renames the model; resolves to a reason it could not be done, or null. */
  onRename: (next: string) => Promise<string | null>;
  onRemove: () => void;
  /** Operator-requested trip: refuse this model for the given seconds. */
  onTrip: (cooldown_secs: number) => void;
  /** Release a manual trip (and any breaker state) early. */
  onReset: () => void;
}) {
  const m = row.model;
  const { t } = useI18n();
  const [renameError, setRenameError] = useState<string | null>(null);
  const status = !m.enabled || provider?.enabled === false ? "off" : "ok";
  const dialect = provider?.kind === "anthropic" ? "anthropic"
    : provider?.api_surface === "responses" ? "open_a_i_responses" : "open_a_i";
  const evidence = m.reasoning_capability;
  const currentEvidence = evidence?.schema_version === 1
    && evidence.provider_id === provider?.id && evidence.upstream_model === m.upstream_model
    && evidence.dialect === dialect ? evidence : null;
  const displayedEfforts = currentEvidence?.effort_levels ?? m.effort_levels ?? [];
  // A decision model answers the Auto Mode's questions and cannot answer a
  // request that wants prose, so no tier exists for it to hold. The drawer
  // used to show the tier select disabled with a "—" in it — a control that
  // refused every choice it offered — and explained itself in a row below the
  // aliases, two screens away from the control it explained. The explanation
  // takes the tier row's own place instead, and the select is gone entirely:
  // a row that says why there is no choice does not also draw one.
  const tierLocked = provider?.kind === "decision";

  /**
   * Manual trip presets, in minutes. Bounded by the backend command's window
   * (`trip_model_health` accepts 60..=604800 seconds), so the smallest preset
   * is five minutes and the largest six hours.
   */
  const TRIP_MINUTES = [5, 15, 30, 60, 360];
  // The picker speaks strings (`Select` values are strings), the command
  // speaks seconds — the conversion lives at the one place the two meet.
  const [tripMinutes, setTripMinutes] = useState("15");
  const manualLeft = health?.manual_cooldown_remaining_secs ?? 0;

  /**
   * One cooldown row with its cause named, because three different windows
   * (a manual trip, a rate limit, an open breaker) fold into the same
   * remaining-seconds figure and a bare number would make the operator guess.
   */
  const cooldownRow: [ReactNode, ReactNode] | null = (() => {
    if (!health || health.cooldown_remaining_secs <= 0) return null;
    const n = health.cooldown_remaining_secs;
    const cause = manualLeft > 0
      ? t("models.cooldown_manual", { n })
      : (health.rate_limit_remaining_secs ?? 0) > 0
        ? t("models.cooldown_rate", { n })
        : t("models.cooldown_circuit", { n });
    return [t("models.cooldown"), <span className="mono">{cause}</span>];
  })();

  // The rows are built before the markup so that the tier row and its
  // explanation are alternatives, not one row and a patch on it: a conditional
  // inside the array literal is a tuple the compiler cannot type.
  const rows: [ReactNode, ReactNode][] = [
    [t("field.provider"), provider?.name ?? t("models.missing_provider")],
    [t("models.upstream"), <span className="mono">{m.upstream_model}</span>],
    // The endpoint is what the request actually leaves for, overrides
    // included, and the protocol is the dialect spoken there: the two facts
    // a misrouted model is diagnosed by.
    [
      t("models.endpoint"),
      <span className="mono">{provider ? providerEndpoint(provider) : t("common.dash")}</span>,
    ],
    [t("models.protocol"), protocolLabel(provider) ?? t("common.dash")],
  ];
  if (tierLocked) {
    rows.push([
      t("models.tier_decision"),
      <span className="muted">{t("models.tier_decision_hint")}</span>,
    ]);
  } else {
    rows.push([
      t("settings.f_class"),
      <Select<ModelTier | "none">
        ariaLabel={t("models.tier_for", { model: m.upstream_model })}
        value={m.tier ?? "none"}
        disabled={busy}
        onChange={(next) =>
          onUpdate((model) => {
            model.tier = next === "none" ? null : next;
          })
        }
        options={[
          { value: "none", label: "—" },
          ...TIERS.map((c) => ({ value: c, label: virtualId(c, namingStyle) })),
        ]}
      />,
    ]);
  }
  rows.push(
    [
      t("common.enabled"),
      <Toggle
        label=""
        // The visible label is empty because the row beside it already
        // says "Enabled" — which left the switch itself with no name at
        // all, announcing as "checkbox, unchecked" and nothing more.
        ariaLabel={t("common.enabled")}
        checked={m.enabled}
        onChange={(enabled) =>
          onUpdate((model) => {
            model.enabled = enabled;
          })
        }
      />,
    ],
    [
      t("models.aliases"),
      m.aliases.length ? <span className="mono">{m.aliases.join(", ")}</span> : t("common.dash"),
    ],
  );

  /*
   * The "Used by" lines, in words. A tier with no pool entry says so rather
   * than printing a rank of zero; an election place is only shown when the last
   * election actually ranked this model.
   */
  const tierUsedText =
    usedBy.tier === null
      ? t("models.used_no_tier")
      : usedBy.place === null
        ? t("models.used_pool_absent", { tier: tierName(usedBy.tier, t) })
        : [
            t("models.used_pool", {
              tier: tierName(usedBy.tier, t),
              place: usedBy.place,
              total: usedBy.poolSize,
            }),
            ...(usedBy.elected !== null
              ? [t("models.used_elected", { n: usedBy.elected })]
              : []),
          ].join(" · ");
  const autoModeUsedText =
    usedBy.autoMode.length === 0
      ? t("models.used_auto_none")
      : usedBy.autoMode
          .map(
            (candidate) =>
              t("models.used_auto_entry", {
                model: candidate.model,
                priority: candidate.priority,
              }) + (candidate.enabled ? "" : ` · ${t("status.disabled")}`),
          )
          .join("; ");

  return (
    <Drawer title={<><StatusDot tone={status} /> <span>{modelName(m)}</span></>} onClose={onClose}>
      {/* A drawer opened for one model starts with no verdict inherited from
          the surface before it. */}
      <SaveFeedbackReset />
      <KeyValue rows={rows} />

      {/*
       * What else names this model: the tier pool it competes in (and the
       * election's place, when one was held), the Auto Mode pool entries that
       * reach it by id or alias, and the vision fallback. Resolved by the page
       * from the snapshot; the drawer only prints it.
       */}
      <Section title={t("models.used_by")}>
        <KeyValue
          rows={[
            [t("models.used_tier"), tierUsedText],
            [t("models.used_auto"), autoModeUsedText],
            [
              t("models.used_vision"),
              usedBy.vision ? t("common.yes") : t("common.no"),
            ],
          ]}
        />
      </Section>

      <Section title={t("models.performance")}>
        {health ? (
          <KeyValue
            rows={[
              [t("models.avg_latency"), <span className="mono">{ms(health.avg_latency_ms)}</span>],
              [t("models.requests"), <span className="mono">{health.total_success + health.total_failure}</span>],
              [
                t("models.failures"),
                health.total_failure > 0 ? (
                  <Badge tone="danger">{health.total_failure}</Badge>
                ) : (
                  <span className="mono">0</span>
                ),
              ],
              [t("models.last_error"), health.last_error ?? t("common.dash")],
              ...(cooldownRow ? [cooldownRow] : []),
            ]}
          />
        ) : (
          <EmptyState title={t("models.no_traffic")} />
        )}
        {/*
         * The trip control sits beside the health it governs, not in the
         * configuration section below: a trip is a runtime decision that
         * writes no configuration, and the reader looking at a cooling model
         * needs the release next to the countdown, not one section away.
         */}
        <div className="controls">
          <Select
            ariaLabel={t("models.trip_for")}
            value={tripMinutes}
            onChange={setTripMinutes}
            options={TRIP_MINUTES.map((n) => ({
              value: String(n),
              label: t("models.trip_minutes", { n }),
            }))}
          />
          <Button kind="ghost" onClick={() => onTrip(Number(tripMinutes) * 60)}>
            {t("models.trip")}
          </Button>
          {manualLeft > 0 && (
            <Button kind="primary" onClick={onReset}>
              {t("models.trip_release")}
            </Button>
          )}
        </div>
        <p className="field-hint">{t("models.trip_hint")}</p>
      </Section>

      <Section title={t("providers.configuration")}>
        <div className="controls">
          <TextField
            label={t("models.upstream")}
            ariaLabel={t("models.upstream")}
            hint={t("models.f_model_name_hint")}
            value={m.upstream_model}
            onCommit={(v) => {
              void onRename(v).then((error) => setRenameError(error));
            }}
          />
          {renameError && <p className="field-hint field-hint-danger">{renameError}</p>}
          <TextField
            label={t("models.f_display")}
            hint={t("models.f_display_hint")}
            value={m.display_name ?? ""}
            placeholder={m.upstream_model}
            onCommit={(v) =>
              onUpdate((model) => {
                model.display_name = v || null;
              })
            }
          />
          <NumberField
            label={t("models.f_priority")}
            hint={t("models.f_priority_hint")}
            min={0}
            integer
            value={m.priority}
            onCommit={(priority) =>
              onUpdate((model) => {
                model.priority = priority ?? 0;
              })
            }
          />
          <NumberField
            label={t("models.f_weight")}
            hint={t("models.f_weight_hint")}
            min={1}
            integer
            value={m.weight}
            onCommit={(weight) =>
              onUpdate((model) => {
                model.weight = weight ?? 1;
              })
            }
          />
          <NumberField
            label={t("models.f_max_tokens")}
            hint={t("models.f_max_tokens_hint")}
            min={1}
            placeholder={t("models.price_unlimited")}
            integer
            value={m.max_output_tokens}
            onCommit={(max_output_tokens) =>
              onUpdate((model) => {
                model.max_output_tokens = max_output_tokens;
              })
            }
          />
          <NumberField
            label={t("models.f_context_window")}
            hint={
              m.context_window !== null
                ? `${contextText(m.context_window)} · ${t("models.f_context_window_hint")}`
                : t("models.f_context_window_hint")
            }
            min={1}
            placeholder={t("models.context_unknown")}
            integer
            value={m.context_window}
            onCommit={(context_window) =>
              onUpdate((model) => {
                model.context_window = context_window;
              })
            }
          />
          {/*
           * The per-model breaker overrides. Both follow the global tunables
           * when left empty — the placeholder names the value an empty field
           * resolves to, so the operator never has to open the routing drawer
           * to learn what the default is.
           */}
          <NumberField
            label={t("models.f_breaker_threshold")}
            hint={t("models.f_breaker_threshold_hint", { n: globalBreakAfterFailures })}
            min={1}
            placeholder={String(globalBreakAfterFailures)}
            integer
            value={m.breaker_failure_threshold ?? null}
            onCommit={(breaker_failure_threshold) =>
              onUpdate((model) => {
                model.breaker_failure_threshold = breaker_failure_threshold;
              })
            }
          />
          <NumberField
            label={t("models.f_breaker_cooldown")}
            hint={t("models.f_breaker_cooldown_hint", { n: globalCooldownSecs })}
            min={1}
            placeholder={String(globalCooldownSecs)}
            integer
            value={m.breaker_cooldown_secs ?? null}
            onCommit={(breaker_cooldown_secs) =>
              onUpdate((model) => {
                model.breaker_cooldown_secs = breaker_cooldown_secs;
              })
            }
          />
          <div className="field-actions">
            <Button
              kind="ghost"
              onClick={() =>
                onUpdate((model) => {
                  model.context_window = 1_000_000;
                })
              }
            >
              {t("models.context_set_1m")}
            </Button>
          </div>
          <TextField
            label={t("models.aliases")}
            hint={t("models.f_aliases_hint")}
            value={m.aliases.join(", ")}
            onCommit={(v) =>
              onUpdate((model) => {
                model.aliases = v
                  .split(",")
                  .map((a) => a.trim())
                  .filter(Boolean);
              })
            }
            wide
          />
        </div>
        <div className="grid-two">
          {CAPABILITY_TOGGLES.map(({ key, label }) => (
            <Toggle
              key={key}
              label={t(label)}
              ariaLabel={t(label)}
              checked={m.capabilities[key]}
              onChange={(v) =>
                onUpdate((model) => {
                  model.capabilities[key] = v;
                })
              }
            />
          ))}
        </div>
        <div className="field-label">{t("models.effort_levels")}</div>
        <div className="field-actions">
          {EFFORT_LEVELS.map((level) => {
            const declared = displayedEfforts.includes(level);
            return (
              <Button
                key={level}
                kind={declared ? "primary" : "ghost"}
                aria-pressed={declared}
                disabled={busy}
                onClick={() =>
                  onUpdate((model) => {
                    const current = currentEvidence?.effort_levels ?? model.effort_levels ?? [];
                    model.effort_levels = declared
                      ? current.filter((value) => value !== level)
                      : EFFORT_LEVELS.filter(
                          (candidate) =>
                            candidate === level || current.includes(candidate),
                         );
                    if (provider) {
                      model.reasoning_capability = {
                        schema_version: 1,
                        source: "manual model settings",
                        observed_at: Math.floor(Date.now() / 1000),
                        provider_id: provider.id,
                        upstream_model: model.upstream_model,
                        dialect,
                        effort_levels: [...model.effort_levels],
                        token_budget: currentEvidence?.token_budget ?? false,
                        effort_budgets: currentEvidence?.effort_budgets ?? {},
                        manual: true,
                      };
                    }
                  })
                }
              >
                {level}
              </Button>
            );
          })}
        </div>
        <p className="field-hint">{t("models.effort_levels_hint")}</p>
      </Section>

      <Section title={t("models.price")} hint={t("models.price_hint")}>
        <PriceFields
          pricing={m.pricing}
          onChange={(mutate) => onUpdate(mutate)}
        />
      </Section>

      <div>
        <Button kind="danger" disabled={busy} onClick={onRemove}>
          {t("confirm.remove_model")}
        </Button>
      </div>
    </Drawer>
  );
}
