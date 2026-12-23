import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyProvider, type Account, type Snapshot } from "../api";
import { en } from "../i18n/en";
import { MenuItem, Popover } from "./menu";
import { ProviderRow } from "../pages/providers/ProviderRow";
import { ModelListRow } from "../pages/models/ModelListRow";
import Accounts from "../pages/Accounts";

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  Trigger: ({ children, ...props }: Record<string, unknown>) =>
    createElement("button", props, children as ReactNode),
  Portal: ({ children }: { children?: ReactNode }) => children,
  Content: ({ children }: { children?: ReactNode }) =>
    createElement("div", { className: "popover" }, children),
  Item: ({
    children,
    onSelect: _onSelect,
    ...props
  }: Record<string, unknown>) => createElement("button", props, children as ReactNode),
}));

vi.mock("../i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      lang: "en",
      setLang: vi.fn(),
      t: (key: string, params?: Record<string, string | number>) => {
        let text: string = en[key as keyof typeof en] ?? key;
        for (const [name, value] of Object.entries(params ?? {})) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
        return text;
      },
      plural: (n: number, key: string, params?: Record<string, string | number>) => {
        let text: string = en[key as keyof typeof en] ?? key;
        text = text.replaceAll("{n}", String(n));
        for (const [name, value] of Object.entries(params ?? {})) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
        return text;
      },
    }),
  };
});

describe("Popover and MenuItem", () => {
  it("defaults the trigger class to bar-action and accepts an override", () => {
    const defaultTrigger = renderToStaticMarkup(
      <Popover trigger="Open">
        <MenuItem onClick={() => {}}>One</MenuItem>
      </Popover>,
    );
    expect(defaultTrigger).toContain('class="bar-action"');

    const customTrigger = renderToStaticMarkup(
      <Popover trigger="More" triggerClassName="linky">
        <MenuItem onClick={() => {}}>One</MenuItem>
      </Popover>,
    );
    expect(customTrigger).toContain('class="linky"');
    expect(customTrigger).not.toContain('class="bar-action"');
  });

  it("keeps a disabled item visible with its reason", () => {
    const html = renderToStaticMarkup(
      <Popover trigger="More">
        <MenuItem disabledReason="No balance source configured" onClick={() => {}}>
          Check now
        </MenuItem>
      </Popover>,
    );
    expect(html).toContain("Check now");
    expect(html).toContain("No balance source configured");
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});

describe("row more menus", () => {
  it("keeps the provider's secondary actions in its more menu", () => {
    const html = renderToStaticMarkup(
      <ProviderRow
        id="deepseek"
        name="DeepSeek"
        baseUrl="https://api.deepseek.com/v1"
        kind="openai_compatible"
        modelCount={1}
        status="ok"
        selected={false}
        showBalance={false}
        balance={undefined}
        onOpen={() => {}}
        onCheckBalance={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(html).toContain(en["common.more"]);
    expect(html).toContain(en["providers.check_now"]);
    expect(html).toContain(en["confirm.remove_provider"]);
    expect(html).toContain(en["providers.balance_no_source"]);
  });

  it("keeps the model's secondary action in its more menu", () => {
    const html = renderToStaticMarkup(
      <ModelListRow
        id="deepseek-chat"
        name="deepseek-chat"
        status="ok"
        providerLine="DeepSeek"
        price="No price configured"
        priceTitle={null}
        latency="812 ms"
        selected={false}
        checked={false}
        onOpen={() => {}}
        onRemove={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain(en["common.more"]);
    expect(html).toContain(en["confirm.remove_model"]);
  });

  it("keeps the account's primary action on the row and its secondary action in the menu", () => {
    const provider = emptyProvider(
      "acme",
      "Acme",
      "openai_compatible",
      "https://acme.test/v1",
    );
    const account: Account = {
      account_id: "main",
      enabled: true,
      key_ref: "provider:acme:account:main",
      inference_keys: [],
      maintenance: {
        checkin_enabled: true,
        checkin_interval_secs: 86400,
        checkin_path: "/checkin",
        checkin_trigger_selector: "button.checkin",
        login_path: "/sign-in",
        panel_url: null,
        new_api_user: null,
        browser_executable: "",
      },
      binding: null,
    };
    provider.accounts = [account];
    const snapshot = {
      config: { providers: [provider], models: [] },
      keys: {},
      account_available: true,
      account_maintenance_available: true,
      api_checkin_available: true,
      token_capture_available: false,
      checkin: [],
      account_events: [],
      account_balances: [],
    } as unknown as Snapshot;

    const html = renderToStaticMarkup(
      createElement(Accounts, {
        snapshot,
        run: vi.fn(async () => true),
        refresh: vi.fn(async () => {}),
        busy: false,
      }),
    );
    expect(html).toContain(en["accounts.checkin_api"]);
    expect(html).toContain(en["common.more"]);
    expect(html).toContain(en["account.checkin"]);
  });

  it("shows why a disabled account menu item cannot run", () => {
    const provider = emptyProvider(
      "acme",
      "Acme",
      "openai_compatible",
      "https://acme.test/v1",
    );
    const account: Account = {
      account_id: "main",
      enabled: true,
      key_ref: "provider:acme:account:main",
      inference_keys: [],
      maintenance: {
        checkin_enabled: false,
        checkin_interval_secs: null,
        checkin_path: null,
        checkin_trigger_selector: null,
        login_path: null,
        panel_url: null,
        new_api_user: null,
        browser_executable: "",
      },
      binding: null,
    };
    provider.accounts = [account];
    const snapshot = {
      config: { providers: [provider], models: [] },
      keys: {},
      account_available: true,
      account_maintenance_available: true,
      api_checkin_available: true,
      token_capture_available: false,
      checkin: [],
      account_events: [],
      account_balances: [],
    } as unknown as Snapshot;

    const html = renderToStaticMarkup(
      createElement(Accounts, {
        snapshot,
        run: vi.fn(async () => true),
        refresh: vi.fn(async () => {}),
        busy: false,
      }),
    );
    expect(html).toContain(en["account.checkin"]);
    expect(html).toContain("Check-in is off for this account");
  });
});
