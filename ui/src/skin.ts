import { createContext, useContext } from "react";
import { applyThemeRef } from "./themes/registry";
import { loadThemeRef, storeThemeRef, type ThemeRef } from "./themes/preferences";

/**
 * Compatibility entry points for the shell's appearance axis. A skin now names
 * a validated data-plugin theme; the Industrial stylesheet remains the default
 * and recovery path. Light/dark/system stays independently owned by theme.ts.
 */
export type Skin = ThemeRef;

/**
 * The skin to start in.
 *
 * Legacy md3/fluent values migrate once; the preferred reference survives a
 * missing/disabled/corrupt pack while the active renderer falls back safely.
 */
export function loadSkin(): Skin {
  return loadThemeRef();
}

/** Remember the skin across sessions, the way the theme preference is. */
export function storeSkin(skin: Skin): void {
  storeThemeRef(skin);
}

/**
 * Put the skin on the document and return the skin actually in effect.
 *
 * A reference selects compiled host recipes. No stored string becomes CSS,
 * and there are no MD3/Fluent identity branches in the runtime renderer. A
 * missing, disabled or unsafe skin recovers to Industrial without changing
 * the stored preference.
 */
export function applySkin(skin: Skin): Skin {
  return applyThemeRef(skin);
}

/** The applied skin and whether the stored preference had to fall back. */
export function resolveSkin(preferred: Skin): { skin: Skin; fallback: boolean } {
  const applied = applySkin(preferred);
  return { skin: applied, fallback: applied !== preferred };
}

/**
 * Persist an explicit operator choice and report the skin now in effect.
 * Choosing the skin already on screen is still an explicit choice: it replaces
 * a stored preference that had been falling back, so the notice can clear.
 */
export function selectSkin(next: Skin): { skin: Skin; fallback: boolean } {
  storeSkin(next);
  return resolveSkin(loadSkin());
}

/**
 * The skin the shell is presenting.
 *
 * The value lives with the shell (it applies the attribute and hands the choice
 * to Settings), and the same shape as ModeContext: a plain value in context,
 * and a hook that re-renders its readers when the value changes.
 */
export const SkinContext = createContext<Skin>("industrial");

/** Read the interface skin. */
export function useSkin(): Skin {
  return useContext(SkinContext);
}
