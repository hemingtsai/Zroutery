/**
 * The three things a client takeover or a cutover needs, in one place.
 *
 * They used to be scattered: a missing gateway token surfaced as a takeover
 * blocker, a tierless model as a warning on another page, and an unreadable
 * client configuration as the row's own error - each in its own words, and
 * none of them together. This bar answers "what is missing before I continue?"
 * once, and every item is a link to where it is fixed.
 *
 * The state is derived by a pure function of the snapshot and the statuses the
 * caller already holds; nothing here fetches or decides a takeover. The two
 * contexts differ on purpose: a setup menu may offer exact models as well as
 * tier pools (`include_exact`), while the whole-file cutover only has tier
 * pools, so unifying the sentence would make one of the two pages lie.
 */
import type { Snapshot, TakeoverStatus } from "../../api";
import type { TKey } from "../../i18n";
import { useI18n } from "../../i18n";
import type { Page } from "../../navigation";

export type PrerequisiteKey = "token" | "model" | "client";
export type PrerequisiteTarget = "settings" | "models" | "client";
export type PrerequisiteContext = "setup" | "cutover";

export interface Prerequisite {
  key: PrerequisiteKey;
  met: boolean;
  /** The dictionary key describing this item in this state. */
  label: TKey;
  /** Where the item is fixed. */
  target: PrerequisiteTarget;
}

/** One row's status, a page of them, or nothing read yet. */
export type PrerequisiteStatus = TakeoverStatus | TakeoverStatus[] | null;

function statusesOf(status: PrerequisiteStatus): TakeoverStatus[] {
  return status === null ? [] : Array.isArray(status) ? status : [status];
}

/**
 * The three conditions, each met or not.
 *
 * - token: the gateway has a token (the snapshot carries only its hint).
 * - model: setup needs one enabled model on an enabled provider, tiered or
 *   exact; cutover needs one enabled tiered model, because it builds tier
 *   pools only. Both exclude decision providers, as the backend target does.
 * - client: a row is readable when its status carries a config path or is
 *   `available`; error and not-detected rows keep their own reason.
 */
export function prerequisiteState(
  snapshot: Snapshot,
  status: PrerequisiteStatus,
  context: PrerequisiteContext,
): Prerequisite[] {
  const providers = new Map(snapshot.config.providers.map((p) => [p.id, p]));
  const usable = (m: Snapshot["config"]["models"][number]) => {
    const provider = providers.get(m.provider_id);
    return m.enabled && provider?.enabled === true && provider.kind !== "decision";
  };
  const modelMet = snapshot.config.models.some(
    (m) => usable(m) && (context === "setup" || m.tier !== null),
  );

  const rows = statusesOf(status);
  const readable = rows.some((s) => s.state === "available" || "config_path" in s);
  const clientLabel: TKey = readable
    ? "takeover.prereq.client"
    : rows.some((s) => s.state === "error")
      ? "takeover.prereq.client_error"
      : rows.some((s) => s.state === "not_detected")
        ? "takeover.prereq.client_missing"
        : "takeover.prereq.client_none";

  return [
    {
      key: "token",
      met: snapshot.server.token_hint.trim().length > 0,
      label: "takeover.prereq.token",
      target: "settings",
    },
    {
      key: "model",
      met: modelMet,
      label: context === "cutover" ? "takeover.prereq.model_cutover" : "takeover.prereq.model_setup",
      target: "models",
    },
    { key: "client", met: readable, label: clientLabel, target: "client" },
  ];
}

/**
 * The bar itself: three text actions, met or unmet.
 *
 * Text actions rather than selects on purpose - the setup drawer already owns
 * the one combobox, and a second one beside it would change what that surface
 * is. `onTarget` handles the client item (open the row's detail or drawer);
 * the other two navigate.
 */
export function Prerequisites({
  snapshot,
  status,
  context,
  onNavigate,
  onTarget,
}: {
  snapshot: Snapshot;
  status: PrerequisiteStatus;
  context: PrerequisiteContext;
  onNavigate?: (page: Page) => void;
  onTarget?: (target: PrerequisiteTarget) => void;
}) {
  const { t } = useI18n();
  const items = prerequisiteState(snapshot, status, context);
  const act = (target: PrerequisiteTarget) => {
    if (target === "client") {
      onTarget?.(target);
      return;
    }
    onNavigate?.(target === "settings" ? "settings" : "models");
  };
  return (
    <div
      className="controls"
      role="group"
      aria-label={t("takeover.prereq.group")}
      data-prerequisites={context}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className={`linky ${item.met ? "" : "warn-text"}`}
          onClick={() => act(item.target)}
        >
          <span aria-hidden>{item.met ? "✓" : "!"}</span> {t(item.label)}
        </button>
      ))}
    </div>
  );
}
