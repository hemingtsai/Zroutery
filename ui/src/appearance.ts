/**
 * Appearance preferences: the interface mode and the light/dark choice,
 * owned by the configuration document.
 *
 * They used to live in local storage. The document now holds them, and the old
 * storage is read exactly once per installation: a field the document has
 * never carried is filled from the legacy keys, saved, and the keys are
 * removed. After that the document is authoritative and local storage is not
 * consulted again — there is no per-start fallback. The skin is a separate
 * axis with its own plugin lifecycle and is not part of this section.
 */
import type { AppearanceConfig } from "./api";
import { loadMode, type UiMode } from "./mode";
import { loadThemePref, type ThemePref } from "./theme";

/** The resolved appearance the shell presents. */
export interface AppearancePreferences {
  mode: UiMode;
  theme: ThemePref;
}

/** First-launch defaults: the short list and the system theme. */
export const DEFAULT_APPEARANCE: AppearancePreferences = {
  mode: "simple",
  theme: "system",
};

const MODE_KEY = "zroutery-mode";
const THEME_KEY = "zroutery-theme";
/** The keys the appearance migration reads and removes. The skin keeps its own. */
export const LEGACY_APPEARANCE_KEYS = [MODE_KEY, THEME_KEY];

const isMode = (value: unknown): value is UiMode => value === "simple" || value === "geek";
const isTheme = (value: unknown): value is ThemePref =>
  value === "system" || value === "light" || value === "dark";

/** The choices the document actually stores; anything unreadable is absent. */
export function storedAppearance(
  config: AppearanceConfig | undefined,
): Partial<AppearancePreferences> {
  const stored: Partial<AppearancePreferences> = {};
  if (isMode(config?.mode)) stored.mode = config.mode;
  if (isTheme(config?.theme)) stored.theme = config.theme;
  return stored;
}

/** Whether any choice has never been written to the document. */
export function hasUnstoredAppearance(stored: Partial<AppearancePreferences>): boolean {
  return stored.mode === undefined || stored.theme === undefined;
}

/**
 * Read the pre-configuration storage once.
 *
 * Only called while the document lacks a field; a complete document never
 * reads it.
 */
export function legacyAppearance(): Partial<AppearancePreferences> {
  const legacy: Partial<AppearancePreferences> = {};
  if (localStorage.getItem(MODE_KEY)) legacy.mode = loadMode();
  if (localStorage.getItem(THEME_KEY)) legacy.theme = loadThemePref();
  return legacy;
}

/** What to present: the document per field, then the legacy value, then the default. */
export function resolveAppearance(
  stored: Partial<AppearancePreferences>,
  legacy: Partial<AppearancePreferences>,
): AppearancePreferences {
  return {
    mode: stored.mode ?? legacy.mode ?? DEFAULT_APPEARANCE.mode,
    theme: stored.theme ?? legacy.theme ?? DEFAULT_APPEARANCE.theme,
  };
}

/** The legacy fields the document lacks and the one-time migration must write. */
export function migrationPatch(
  stored: Partial<AppearancePreferences>,
  legacy: Partial<AppearancePreferences>,
): Partial<AppearancePreferences> {
  const patch: Partial<AppearancePreferences> = {};
  if (stored.mode === undefined && legacy.mode !== undefined) patch.mode = legacy.mode;
  if (stored.theme === undefined && legacy.theme !== undefined) patch.theme = legacy.theme;
  return patch;
}

/** Drop the old keys only once the migrated values are safely in the document. */
export function clearLegacyAppearance(): void {
  for (const key of LEGACY_APPEARANCE_KEYS) localStorage.removeItem(key);
}
