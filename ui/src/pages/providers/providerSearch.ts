import type { ModelEntry, Provider } from "../../api";

/**
 * The text a provider search compares against.
 *
 * The row shows the name, id and base URL; the models belonging to this
 * provider are searchable by their configured names and aliases too. A
 * provider's models are attached by `provider_id`, not by position, so a
 * model search never matches the wrong row.
 */
export function providerSearchText(provider: Provider, models: ModelEntry[]): string {
  return [
    provider.name,
    provider.id,
    provider.base_url,
    ...models.flatMap((model) => [
      model.upstream_model,
      model.display_name ?? "",
      ...(model.aliases ?? []),
    ]),
  ]
    .join(" ")
    .toLowerCase();
}

/**
 * Filter the provider list by a free-text query.
 *
 * Matching is a case-insensitive substring over the provider's name, id and
 * base URL and the names/aliases of its configured models. A blank query
 * returns the original list unchanged; the caller owns whether search is open
 * at all, so a closed search never filters.
 */
export function filterProviders(
  providers: Provider[],
  models: ModelEntry[],
  query: string,
): Provider[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return providers;
  const modelsByProvider = new Map<string, ModelEntry[]>();
  for (const model of models) {
    const bucket = modelsByProvider.get(model.provider_id);
    if (bucket) bucket.push(model);
    else modelsByProvider.set(model.provider_id, [model]);
  }
  return providers.filter((provider) =>
    providerSearchText(provider, modelsByProvider.get(provider.id) ?? []).includes(needle),
  );
}
