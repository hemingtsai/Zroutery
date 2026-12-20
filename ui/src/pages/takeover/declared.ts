/**
 * The union between the four built-in agent rows and the clients a plugin
 * declares.
 *
 * A declared client is not a `TakeoverAgent`: the built-in enum is fixed in
 * Rust, and a plugin adds no variant to it. So the two sources are joined at
 * the row level, not the agent level - the page renders the native readings in
 * their fixed order and the declared ones after them, each declared client
 * once. This module is data-free on purpose: it decides identity, state words
 * and which actions a state allows; it never reads a snapshot.
 */
import type { LocalizedName, PluginClientView } from "../../api";
import type { TKey } from "../../i18n";
import type { TakeoverAction } from "./bands";

/**
 * The backend's identity for one declared client.
 *
 * It is `plugin_id` + `contribution_id`, which is exactly the ownership
 * store's key (`plugin-<id>.<contribution>`): a live installation and its
 * orphaned store are the same client and must not become two rows.
 */
export function declaredClientKey(client: PluginClientView): string {
  return `${client.plugin_id}/${client.contribution_id}`;
}

/** A row key that cannot collide with a built-in agent name. */
export function declaredRowKey(client: PluginClientView): string {
  return `plugin:${declaredClientKey(client)}`;
}

/**
 * The short state word, with an `error: <reason>` split into its reason.
 *
 * The backend's `state` is a word (`verified`, `adopted`, `releasing`,
 * `released`) or `error: <reason>`; the reason is shown as sent because it is
 * the only description of a failure the backend did not classify.
 */
export function declaredState(client: PluginClientView): {
  state: string;
  reason: string | null;
} {
  const match = /^error\s*:\s*([\s\S]*)$/.exec(client.state);
  if (match) return { state: "error", reason: match[1].trim() || null };
  return { state: client.state.trim(), reason: null };
}

/**
 * One row per declared identity, keeping the backend's order.
 *
 * The native list is never part of this function's input and is never dropped:
 * the page concatenates the two, and this only guarantees the declared half has
 * no repeated identity (a duplicated reply, or a store that also enumerated as
 * a live installation).
 */
export function declaredClientsUnion(clients: PluginClientView[]): PluginClientView[] {
  const seen = new Set<string>();
  const union: PluginClientView[] = [];
  for (const client of clients) {
    const key = declaredClientKey(client);
    if (seen.has(key)) continue;
    seen.add(key);
    union.push(client);
  }
  return union;
}

/**
 * Which actions one declared client's state allows.
 *
 * `adopt` needs a live package and a detected file, because the preview reads
 * the config; `release` is the host-owned recovery action and stays available
 * for an orphaned store whose package is gone. A `releasing` store refuses
 * everything until the in-flight release settles.
 */
export function declaredActions(client: PluginClientView): Record<TakeoverAction, boolean> {
  const { state } = declaredState(client);
  const live = client.plugin_present && client.detected && client.config_path !== "";
  const adopt = live && (state === "verified" || state === "released");
  return {
    adopt,
    release: state === "adopted",
    // Adoption opens the same drawer the menu sync uses, so the menu is only
    // a separate action once there is nothing to adopt.
    menu: live && state !== "releasing" && !adopt,
    refresh: state === "error" || !client.detected,
  };
}

/** The pill's text for one declared state. Unknown words stay as sent. */
export function declaredBand(state: string): TKey | string {
  switch (state) {
    case "adopted":
      return "takeover.band.connected";
    case "verified":
    case "released":
      return "takeover.band.disconnected";
    case "releasing":
    case "error":
      return "takeover.band.decide";
    default:
      return state;
  }
}

/** The pill's tone for one declared state. */
export function declaredTone(state: string): "neutral" | "ok" | "warn" | "danger" {
  switch (state) {
    case "adopted":
      return "ok";
    case "releasing":
      return "warn";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

/** A declared client's name in the reader's language, English when absent. */
export function declaredClientName(
  lang: "en" | "zh" | "zh-TW",
  name: LocalizedName,
): string {
  const key = lang === "zh" ? "zh-CN" : lang;
  return name[key] || name.en;
}
