/** Expand a locale section without repeating its prefix on every key.
 * Object.entries preserves section order; spreads keep it at the same position
 * in the flat dictionary. Values, including plurals and placeholders, pass
 * through unchanged. The mapped type keeps every full key visible to TKey.
 */
export function namespace<const P extends string, const T extends Record<string, string>>(
  prefix: P,
  entries: T,
): { [K in keyof T & string as `${P}.${K}`]: T[K] } {
  return Object.fromEntries(
    Object.entries(entries).map(([key, value]) => [`${prefix}.${key}`, value]),
  ) as { [K in keyof T & string as `${P}.${K}`]: T[K] };
}
