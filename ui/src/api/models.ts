import type { ModelEntry, ModelTier, Provider, Snapshot } from "./types";

/** A configured model together with the id the backend exposes it as. */
export interface ModelRow {
  model: ModelEntry;
  id: string;
  /** Index into `config.models`, used when editing. */
  index: number;
}

/** Display only. Identity, search, edit and upstream values keep stable keys. */
export function modelName(model: Pick<ModelEntry, "display_name" | "upstream_model">): string {
  return model.display_name?.trim() || model.upstream_model;
}

export function modelRows(snapshot: Snapshot): ModelRow[] {
  return snapshot.config.models.map((model, index) => ({
    model,
    id: snapshot.exposed_ids[index] ?? `${model.provider_id}-${model.upstream_model}`,
    index,
  }));
}

/** Members of a tier in the order the router would try them. */
export function tierMembers(
  rows: ModelRow[],
  providers: Provider[],
  tier: ModelTier,
): ModelRow[] {
  return rows
    .filter((r) => r.model.tier === tier && r.model.enabled)
    .filter((r) => providers.find((p) => p.id === r.model.provider_id)?.enabled)
    .sort((a, b) => a.model.priority - b.model.priority || a.id.localeCompare(b.id));
}
/** @deprecated Use tierMembers. */
export const classMembers = tierMembers;

/**
 * Rewrite a tier's priorities from a drag order.
 *
 * The pool order IS the priority order — `tierMembers` sorts by it, and the
 * router's Priority strategy reads the same numbers back (selection falls back
 * to by_priority wherever an election has not spoken) — so a drag is a
 * renumber, not an array move. The order is renumbered 10, 20, 30…: the gaps
 * leave room for a hand-set priority later, and only entries the pool named
 * are touched, so a disabled model keeps its number and re-enters wherever it
 * left.
 *
 * Returns null instead of guessing when the order no longer matches the
 * config: a model removed or re-tiered between the drag and the save must not
 * silently reorder its neighbours around a ghost.
 */
export function applyTierOrder(
  models: ModelEntry[],
  tier: ModelTier,
  order: readonly { provider_id: string; upstream_model: string }[],
): ModelEntry[] | null {
  const tierKeys = new Set(
    models
      .filter((m) => m.tier === tier)
      .map((m) => `${m.provider_id}\n${m.upstream_model}`),
  );
  const priorities = new Map<string, number>();
  for (const [index, entry] of order.entries()) {
    const key = `${entry.provider_id}\n${entry.upstream_model}`;
    if (!tierKeys.has(key) || priorities.has(key)) return null;
    priorities.set(key, (index + 1) * 10);
  }
  return models.map((m) => {
    const priority =
      m.tier === tier ? priorities.get(`${m.provider_id}\n${m.upstream_model}`) : undefined;
    return priority === undefined ? m : { ...m, priority };
  });
}

/**
 * Preview of the id a model will get. Display only: the backend derives the real
 * one, and `Snapshot.exposed_ids` is what gets rendered afterwards.
 */
export function previewId(providerId: string, upstreamModel: string): string {
  return `${providerId.trim()}-${upstreamModel.trim()}`.replace(/[^A-Za-z0-9._-]/g, "-");
}

/**
 * A token count as the short form a catalogue and a drawer use: `1M`, `200K`.
 *
 * The underlying number is kept exactly; only the label rounds, and only to one
 * decimal, so 1,048,576 still reads as `1M` and 1,500,000 as `1.5M`.
 */
export function contextText(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined) return "—";
  const short = (value: number, unit: number, suffix: string) => {
    const scaled = value / unit;
    const rounded = Number.isInteger(scaled) ? scaled : Number(scaled.toFixed(1));
    return `${rounded}${suffix}`;
  };
  if (tokens >= 1_000_000) return short(tokens, 1_000_000, "M");
  if (tokens >= 1_000) return short(tokens, 1_000, "K");
  return String(tokens);
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "provider"
  );
}
