/**
 * The three bands a client row collapses its nine states into.
 *
 * Nine state names in one column is a list to decode, not a page to read. The
 * band answers the only question the row's shape asks - is a client connected,
 * is something waiting on the operator, is nothing connected - and the exact
 * state stays in the row's own disclosure. `degraded` is a connected client the
 * gateway cannot fully vouch for, so it keeps the connected pill and the
 * warning tone.
 *
 * This module is data-free on purpose: it names a band and a pill, it never
 * reads a snapshot.
 */
import type { TakeoverStatus } from "../../api";
import type { TKey } from "../../i18n";

/** The pill's text for one state. The test pins all nine. */
export function takeoverBand(state: TakeoverStatus["state"]): TKey {
  switch (state) {
    case "active":
    case "degraded":
      return "takeover.band.connected";
    case "ready":
    case "conflict":
    case "error":
      return "takeover.band.decide";
    case "unsupported":
    case "not_detected":
    case "available":
    case "released":
      return "takeover.band.disconnected";
  }
}

/** The four actions a client row can offer. */
export type TakeoverAction = "release" | "adopt" | "menu" | "refresh";

/**
 * At most two actions stay on the row; the rest move into its details.
 *
 * Release is the destructive way out and adopt the way in, so they lead; the
 * model-menu sync is a preference and a refresh is a retry, so they follow.
 */
export function visibleActions(available: Record<TakeoverAction, boolean>): {
  visible: TakeoverAction[];
  secondary: TakeoverAction[];
} {
  const ordered = (["release", "adopt", "menu", "refresh"] as const).filter(
    (action) => available[action],
  );
  return { visible: ordered.slice(0, 2), secondary: ordered.slice(2) };
}
