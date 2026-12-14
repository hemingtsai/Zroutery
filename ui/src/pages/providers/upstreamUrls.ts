import type { Provider, ProviderKind, ProviderUpstreamUrls } from "../../api";
import { decisionUrl } from "./kindMeta";

export type Protocol = keyof ProviderUpstreamUrls;
export type UrlField = Protocol | "base_url";

export const protocols = [
  { key: "openai_chat_completions", name: "OpenAI Chat Completions", path: "/chat/completions" },
  { key: "openai_responses", name: "OpenAI Responses", path: "/responses" },
  { key: "anthropic_messages", name: "Anthropic Messages", path: "/messages" },
] as const;

/** Mirrors ProviderConfig::dialect, including the two OpenCode kinds. */
export function activeProtocol(kind: ProviderKind, surface: Provider["api_surface"]): Protocol | null {
  if (kind === "decision") return null;
  if (kind === "anthropic") return "anthropic_messages";
  return surface === "responses" ? "openai_responses" : "openai_chat_completions";
}

export function validUpstreamUrl(value: string): boolean {
  const url = value.trim();
  if (!/^https?:\/\/[^/@]+(?:\/.*)?$/i.test(url) || /[\s\p{Cc}\\?#]/u.test(url)) return false;
  try {
    return Boolean(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Match api_endpoint_url, replacing only a complete endpoint in the path. */
export function requestUrl(value: string, protocol: Protocol): string {
  if (!validUpstreamUrl(value)) return "";
  const base = value.trim().replace(/\/+$/, "");
  const path = protocols.find(({ key }) => key === protocol)!.path;
  const complete = protocols.find(({ path }) => base.endsWith(path));
  if (complete) {
    const prefix = base.slice(0, -complete.path.length);
    if (prefix.includes("://")) return prefix + path;
  }
  return base + (/\/v[0-9]+$/.test(base) ? "" : "/v1") + path;
}

export function providerEndpoint(provider: Provider): string {
  const protocol = activeProtocol(provider.kind, provider.api_surface);
  if (!protocol) return decisionUrl(provider.base_url, provider.decision.path);
  return requestUrl(provider.upstream_urls?.[protocol]?.trim() || provider.base_url, protocol);
}

export function validOverrides(urls?: ProviderUpstreamUrls): boolean {
  return protocols.every(({ key }) => {
    const value = urls?.[key];
    return value == null || (typeof value === "string" && (!value.trim() || validUpstreamUrl(value)));
  });
}

/** Rebase one edit onto the provider currently being saved. */
export function setUpstreamUrl(provider: Provider, key: UrlField, value: string) {
  const url = value.trim();
  if (key === "base_url") {
    provider.base_url = url;
  } else if (url) {
    (provider.upstream_urls ??= {})[key] = url;
  } else if (provider.upstream_urls) {
    delete provider.upstream_urls[key];
    if (!Object.keys(provider.upstream_urls).length) delete provider.upstream_urls;
  }
}
