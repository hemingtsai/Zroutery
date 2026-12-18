import type { Activity, Snapshot } from "./api";

/**
 * Structural equality for the bounded JSON values polled from the backend.
 *
 * Poll replies are freshly decoded objects even when nothing changed, so a
 * reference check would always see a difference. The payloads are small and
 * finite (a model-health list, the activity summary, at most 200 recent
 * records, and up to four takeover views), so a recursive comparison with
 * early exits is cheaper than serialising both sides to JSON and allocates
 * nothing.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!sameContent(a[index], b[index])) return false;
    }
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!sameContent(left[key], right[key])) return false;
  }
  return true;
}

/**
 * The snapshot an activity poll should publish, or null when every field the
 * poll carries already matches the current snapshot. Returning null lets the
 * caller skip setSnapshot, so an unchanged poll causes no render and cannot
 * disturb a drag in progress on the Overview page.
 */
export function applyActivityPoll(current: Snapshot, activity: Activity): Snapshot | null {
  const keys = Object.keys(activity) as (keyof Activity)[];
  if (keys.every((key) => sameContent(current[key], activity[key]))) return null;
  return { ...current, ...activity };
}
