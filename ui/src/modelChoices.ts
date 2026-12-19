/**
 * The five places that offer a model, mapped into the one `ModelChoice` shape.
 *
 * Each function is a pure projection of data its caller already holds: the
 * configuration snapshot, a fetched catalogue entry, or the takeover preview's
 * aggregated classes. Nothing here fetches, filters or re-aggregates - the
 * takeover mapping in particular copies `ClientSetupPreview["classes"]` field
 * by field, so the backend's tier intersection stays the only thing that
 * decides which classes exist and what they share.
 */
import type {
  ClientSetupPreview,
  DiscoveredModel,
  ModelEntry,
  ModelRow,
  Provider,
} from "./api";
import { modelName } from "./api";
import type { ModelChoice } from "./components";
import { activeProtocol, protocols } from "./pages/providers/upstreamUrls";

/** 上游协议: the protocol the provider's outbound dialect actually uses. */
export function protocolLabel(provider: Provider | undefined): string | null {
  if (!provider) return null;
  const key = activeProtocol(provider.kind, provider.api_surface);
  return protocols.find((protocol) => protocol.key === key)?.name ?? null;
}

/** A configured model row, as the vision fallback and Auto Mode offer it. */
export function rowChoice(row: ModelRow, provider: Provider | undefined): ModelChoice {
  return {
    value: row.id,
    provider: provider?.name ?? null,
    name: modelName(row.model),
    contextWindow: row.model.context_window,
    capabilities: row.model.capabilities,
    effortLevels: row.model.effort_levels,
    protocol: protocolLabel(provider),
  };
}

/**
 * One line of a provider's fetched catalogue.
 *
 * A name that is already configured carries that entry: the catalogue row and
 * the places that offer the configured model then read the same name, window,
 * capabilities and effort levels, instead of the row saying the raw upstream id
 * while the vision fallback says the display name.
 */
export function catalogueChoice(
  entry: DiscoveredModel,
  provider: Provider,
  configured?: ModelEntry,
): ModelChoice {
  return {
    value: entry.id,
    provider: provider.name,
    name: configured ? modelName(configured) : entry.id,
    contextWindow: configured?.context_window ?? entry.context_window ?? null,
    capabilities: configured?.capabilities ?? entry.capabilities ?? null,
    effortLevels: configured?.effort_levels ?? entry.effort_levels ?? [],
    protocol: protocolLabel(provider),
  };
}

/** The model being typed into the Models add form, before it exists. */
export function draftChoice(
  provider: Provider,
  upstreamModel: string,
  known?: ModelEntry,
): ModelChoice {
  return {
    value: `${provider.id}\n${upstreamModel}`,
    provider: provider.name,
    name: known ? modelName(known) : upstreamModel,
    contextWindow: known?.context_window ?? null,
    capabilities: known?.capabilities ?? null,
    effortLevels: known?.effort_levels ?? [],
    protocol: protocolLabel(provider),
  };
}

/**
 * One class of the takeover setup preview.
 *
 * A class is either a usage pool (`Zroutery · 快速`, whose limits are the
 * members' common intersection) or an exact configured model. Both arrive
 * already aggregated and already named by the backend; this only forwards
 * them, so the drawer cannot quietly disagree with the gateway.
 */
export function setupClassChoice(
  entry: ClientSetupPreview["classes"][number],
): ModelChoice {
  return {
    value: entry.model,
    name: entry.display_name,
    contextWindow: entry.context_window,
    capabilities: entry.capabilities,
    effortLevels: entry.effort_levels,
  };
}
