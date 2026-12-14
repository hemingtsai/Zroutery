import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyProvider } from "../../api";
import { I18nProvider, prepareLang } from "../../i18n";
import { UpstreamUrlFields } from "./UpstreamUrlFields";
import { providerEndpoint, requestUrl, setUpstreamUrl, validUpstreamUrl } from "./upstreamUrls";

afterEach(() => vi.unstubAllGlobals());

describe("protocol-specific upstream addresses", () => {
  it("retains independent URLs when changing the surface, kind and default on one provider", () => {
    const p = emptyProvider("relay", "Relay", "openai_compatible", "https://default.example");
    expect(providerEndpoint(p)).toBe("https://default.example/v1/chat/completions");
    setUpstreamUrl(p, "openai_chat_completions", "https://chat.example/v2/");
    p.api_surface = "responses";
    expect(providerEndpoint(p)).toBe("https://default.example/v1/responses");
    setUpstreamUrl(p, "openai_responses", "https://other.example/custom/responses");
    expect(providerEndpoint(p)).toBe("https://other.example/custom/responses");
    p.kind = "anthropic";
    setUpstreamUrl(p, "base_url", "https://changed.example/prefix/v3/");
    expect(providerEndpoint(p)).toBe("https://changed.example/prefix/v3/messages");
    setUpstreamUrl(p, "anthropic_messages", "https://messages.example/v1/messages/");
    expect(providerEndpoint(p)).toBe("https://messages.example/v1/messages");
    p.kind = "openai_compatible";
    p.api_surface = "chat";
    expect(providerEndpoint(p)).toBe("https://chat.example/v2/chat/completions");
    setUpstreamUrl(p, "openai_chat_completions", "   ");
    expect(providerEndpoint(p)).toBe("https://changed.example/prefix/v3/chat/completions");
    p.kind = "opencode_console";
    p.api_surface = "responses";
    expect(providerEndpoint(p)).toBe("https://other.example/custom/responses");
    setUpstreamUrl(p, "openai_responses", "");
    setUpstreamUrl(p, "anthropic_messages", "");
    expect(p).not.toHaveProperty("upstream_urls");
  });

  it("recognizes complete paths without mistaking a hostname for a path", () => {
    expect(requestUrl("https://relay.example/t/v2/chat/completions/", "openai_responses")).toBe("https://relay.example/t/v2/responses");
    expect(requestUrl("https://relay.example/v1/responses", "openai_responses")).toBe("https://relay.example/v1/responses");
    expect(requestUrl("http://messages", "anthropic_messages")).toBe("http://messages/v1/messages");
    expect(requestUrl("http://[::1]:8080/custom/v10/", "anthropic_messages")).toBe("http://[::1]:8080/custom/v10/messages");
  });

  it("neither accepts nor previews malformed addresses or embedded credentials", () => {
    for (const url of ["", "https://", "http:///path", "ftp://example.test", "https://user@relay.example", "https://host:99999", "https://host?", "https://host/#", "https://host/a b"]) {
      expect(validUpstreamUrl(url)).toBe(false);
      expect(requestUrl(url, "openai_responses")).toBe("");
    }
  });

  it.each([
    ["en", "Default upstream URL", "Set URLs by protocol", "Inherits default", "Custom URL"],
    ["zh", "默认上游 URL", "按协议设置", "继承默认值", "专用地址"],
    ["zh-TW", "預設上游 URL", "按協議設定", "沿用預設值", "專用網址"],
  ] as const)("labels inheritance, errors and resolved URLs in %s", async (lang, ...labels) => {
    vi.stubGlobal("localStorage", { getItem: () => lang });
    await prepareLang(lang);
    const html = renderToStaticMarkup(<I18nProvider>
      <UpstreamUrlFields kind="openai_compatible" baseUrl="https://default.example" surface="responses"
        onSurface={vi.fn()} onCommit={vi.fn()} decisionPath=""
        urls={{ openai_responses: "https://relay.example/v2", anthropic_messages: "bad URL" }} />
    </I18nProvider>);
    for (const label of labels) expect(html).toContain(label);
    expect(html).toContain("https://default.example/v1/chat/completions");
    expect(html).toContain("https://relay.example/v2/responses");
    expect(html).toContain('aria-invalid="true"');
    expect(html).not.toContain("bad URL/v1/messages");
  });

  it("keeps Decision on its own path with no protocol inputs", () => {
    vi.stubGlobal("localStorage", { getItem: () => "en" });
    const p = emptyProvider("d", "Decision", "decision", "https://relay.example/v1");
    setUpstreamUrl(p, "openai_chat_completions", "https://other.example");
    p.decision.path = "/custom";
    expect(providerEndpoint(p)).toBe("https://relay.example/v1/custom");
    const html = renderToStaticMarkup(<I18nProvider>
      <UpstreamUrlFields kind={p.kind} baseUrl={p.base_url} surface={p.api_surface} onSurface={vi.fn()}
        urls={p.upstream_urls} decisionPath={p.decision.path} onCommit={vi.fn()} />
    </I18nProvider>);
    expect(html).toContain("https://relay.example/v1/custom");
    expect(html).not.toContain("Set URLs by protocol");
    expect(html).not.toContain("https://other.example");
  });
});
