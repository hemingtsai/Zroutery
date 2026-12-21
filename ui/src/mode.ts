import { createContext, useContext } from "react";

/**
 * The two presentations of the same application.
 *
 * Simple mode filters what the interface *shows*; geek mode shows everything.
 * The split is a reading preference, not a switch on behaviour: nothing behind
 * the simple mode's curtain stops working. The choice is stored in the
 * configuration document (see `appearance.ts`); the local-storage helpers
 * below are the one-time migration path from where it used to live.
 */
export type UiMode = "simple" | "geek";

/** The pre-configuration key, read once by the migration. */
const STORAGE_KEY = "zroutery-mode";

/**
 * The mode the pre-configuration storage holds, for the one-time migration.
 *
 * An unreadable or absent value reads as simple: the only stored string that
 * means geek is "geek".
 */
export function loadMode(): UiMode {
  return localStorage.getItem(STORAGE_KEY) === "geek" ? "geek" : "simple";
}

/** Write the pre-configuration key; only the migration tests use this now. */
export function storeMode(mode: UiMode): void {
  localStorage.setItem(STORAGE_KEY, mode);
}

/**
 * The mode the shell is presenting.
 *
 * The value lives with the shell (it needs the snapshot to warn about advanced
 * configuration when the mode narrows), and everything that only filters its
 * rendering reads it here — the same shape as SaveStatusContext: a plain value
 * in context, and a hook that re-renders its readers when the value changes,
 * which is the point.
 */
export const ModeContext = createContext<UiMode>("simple");

/** Read the interface mode. */
export function useMode(): UiMode {
  return useContext(ModeContext);
}
