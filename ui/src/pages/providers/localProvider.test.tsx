import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyProvider, type Provider, type Snapshot } from "../../api";
import { I18nProvider } from "../../i18n";
import Providers from "../Providers";
import { ProviderDrawer } from "./ProviderDrawer";

vi.mock("../../components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components")>();
  return {
    ...actual,
    // The real drawer is a Radix portal and needs a DOM; the production markup
    // around its body is not what these cases test.
    Drawer: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
      <div className="drawer">
        <div className="drawer-title">{title}</div>
        {children}
      </div>
    ),
  };
});

afterEach(() => vi.unstubAllGlobals());

function snapshot(providers: Provider[]): Snapshot {
  return {
    config: {
      providers,
      models: [],
      routing: { strategy: "priority", naming_style: "internal" },
      vision: { enabled: false },
      classifier: { enabled: false },
    },
    keys: {},
    balances: {},
    wallet_holds: [],
    health: [],
    exposed_ids: [],
    opencode_available: true,
    account_available: false,
    newapi_available: false,
  } as unknown as Snapshot;
}

function english() {
  vi.stubGlobal("localStorage", { getItem: () => "en" });
}

function renderProviders(providers: Provider[]): string {
  english();
  return renderToStaticMarkup(
    <I18nProvider>
      <Providers
        snapshot={snapshot(providers)}
        save={vi.fn(async () => true)}
        run={vi.fn(async () => true)}
        busy={false}
      />
    </I18nProvider>,
  );
}

function renderDrawer(provider: Provider): string {
  english();
  const state = snapshot([provider]);
  return renderToStaticMarkup(
    <I18nProvider>
      <ProviderDrawer
        provider={provider}
        snapshot={state}
        busy={false}
        save={vi.fn(async () => true)}
        run={vi.fn(async () => true)}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
        onRemove={vi.fn()}
      />
    </I18nProvider>,
  );
}

function providerRow(html: string, name: string): string {
  const rows = html.match(/<button[^>]*aria-label="Open [^"]*"[^>]*>[\s\S]*?<\/button>/g) ?? [];
  return rows.find((row) => row.includes(`Open ${name} `)) ?? "";
}

describe("provider rows and drawers by host", () => {
  it.each([
    "http://localhost:11434/v1",
    "http://127.0.0.1:11434/v1",
    "http://[::1]:11434/v1",
  ])("shows a green dot and no key field for loopback %s", (baseUrl) => {
    const local = emptyProvider("local", "Local", "openai_compatible", baseUrl);
    const remote = emptyProvider("remote", "Remote", "openai_compatible", "https://relay.example/v1");

    const html = renderProviders([local, remote]);
    const localRow = providerRow(html, "Local");
    const remoteRow = providerRow(html, "Remote");
    expect(localRow).toContain("dot-ok");
    expect(localRow).toContain("Enabled");
    expect(remoteRow).toContain("dot-warn");
    expect(remoteRow).toContain("No credential stored");

    const drawer = renderDrawer(local);
    expect(drawer).not.toContain('type="password"');
    expect(drawer).toContain("dot-ok");
    expect(drawer).toContain("no credential needed");
  });

  it("still requires a key for an ordinary remote provider", () => {
    const remote = emptyProvider("remote", "Remote", "openai_compatible", "https://relay.example/v1");
    const html = renderProviders([remote]);
    const row = providerRow(html, "Remote");
    expect(row).toContain("dot-warn");

    const drawer = renderDrawer(remote);
    expect(drawer).toContain("dot-warn");
    expect(drawer).toContain("no key stored");
    expect(drawer).toContain('type="password"');
  });
});
