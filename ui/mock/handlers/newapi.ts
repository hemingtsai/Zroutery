import type { AppConfig, NewApiAnnouncement, NewApiPrice } from "../../src/api";

/** Public panel fixtures only; no credential lookup, HTTP or price publication. */
export function createNewapiHandlers(getConfig: () => AppConfig) {
  const panel = ({ providerId, accountId }: { providerId?: string; accountId?: string | null }) => {
    const config = getConfig();
    const provider = config.providers.find((candidate) => candidate.id === providerId);
    if (!provider) throw new Error(`unknown provider \`${providerId ?? ""}\``);
    const account = accountId == null
      ? provider.accounts?.find((candidate) => candidate.enabled)
      : provider.accounts?.find((candidate) => candidate.account_id === accountId);
    if (accountId != null && !account) throw new Error(`unknown account \`${accountId}\` on provider \`${provider.id}\``);
    if (account?.probe_kind === "sub2api") throw new Error("mock-bridge: Sub2API public panel data is not modeled");
    let url: URL;
    try { url = new URL(account?.maintenance.panel_url?.trim() || provider.base_url); }
    catch { throw new Error("mock_newapi_panel_unavailable"); }
    if (url.protocol !== "https:" || url.origin !== "https://relay.example.com") {
      throw new Error("mock_newapi_panel_unavailable");
    }
    return { provider, models: config.models.filter((model) => model.provider_id === provider.id) };
  };
  return {
    fetch_newapi_announcements: (args: { providerId?: string; accountId?: string | null }): NewApiAnnouncement[] => {
      const { provider } = panel(args);
      return [{ id: 1, title: `${provider.name} — mock panel`, content: "Synthetic public announcement; no upstream was contacted.", publish_date: "2026-10-17", type: "info" }];
    },
    preview_newapi_pricing: (args: { providerId?: string; accountId?: string | null }): NewApiPrice[] => {
      const { models } = panel(args);
      return ["default", "vip"].flatMap((group) => models.map((model): NewApiPrice => ({
        model: model.upstream_model, group,
        input_per_mtok: group === "vip" ? 1.5 : 3,
        output_per_mtok: group === "vip" ? 7.5 : 15,
        cache_read_per_mtok: null, cache_write_per_mtok: null, per_request: null,
      })));
    },
  };
}
