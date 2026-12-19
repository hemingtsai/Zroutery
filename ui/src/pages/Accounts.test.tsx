import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyProvider, type Account, type AccountBalance, type AccountBinding, type Snapshot } from "../api";
import { en, type Dict, type TKey } from "../i18n/en";
import Accounts from "./Accounts";

let dictionary: Dict = en;
vi.mock("../i18n", async (original) => {
  const actual = await original<typeof import("../i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      lang: "en",
      setLang: vi.fn(),
      t: (key: TKey, params?: Record<string, string | number>) => {
        let text = dictionary[key] ?? key;
        for (const [name, value] of Object.entries(params ?? {})) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
        return text;
      },
      plural: (n: number, key: TKey, params?: Record<string, string | number>) =>
        String(dictionary[key] ?? key).replaceAll("{n}", String(n)).concat(Object.entries(params ?? {}).map(([k, v]) => ` ${k}=${v}`).join("")),
    }),
  };
});

function account(binding: Account["binding"]): Account {
  return {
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
    binding,
  };
}

function binding(verification: AccountBinding["verification"]): AccountBinding {
  return {
    generation: "gen-1",
    credential_revision: 1,
    identity_revision: 1,
    verification,
    identity: verification === "verified"
      ? {
          panel_root: "https://acme.test",
          user_id: "u1",
          username: "user",
          group: "default",
          verified_at: 1_700_000_000,
          source: "test",
        }
      : null,
    reason: null,
  };
}

function snapshot(status: string, accountBinding: Account["binding"]): Snapshot {
  const provider = emptyProvider("acme", "Acme", "openai_compatible", "https://acme.test/v1");
  provider.accounts = [account(accountBinding)];
  const balance: AccountBalance = {
    provider_id: "acme",
    account_id: "main",
    status,
    remaining: null,
    total: null,
    used: null,
    unit: null,
    last_sync: 1_700_000_000,
    last_failure: null,
  };
  return {
    config: { providers: [provider], models: [] },
    keys: {},
    account_available: true,
    account_maintenance_available: false,
    api_checkin_available: false,
    token_capture_available: true,
    checkin: [],
    account_events: [],
    account_balances: [balance],
  } as unknown as Snapshot;
}

function render(status: string, accountBinding: Account["binding"]): string {
  return renderToStaticMarkup(
    createElement(Accounts, {
      snapshot: snapshot(status, accountBinding),
      run: vi.fn(async () => true),
      refresh: vi.fn(async () => {}),
      busy: false,
    }),
  );
}

describe("account row token capture action", () => {
  it("does not render the browser token button on a healthy verified account", () => {
    const html = render("active", binding("verified"));
    expect(html).not.toContain(en["token_capture.start"]);
  });

  it("renders the browser token button when authentication expired", () => {
    const html = render("authentication_expired", binding("verified"));
    expect(html).toContain(en["token_capture.start"]);
  });

  it("renders the browser token button while the binding is unverified", () => {
    for (const verification of ["pending", "rejected"] as const) {
      expect(render("active", binding(verification))).toContain(en["token_capture.start"]);
    }
    expect(render("active", null)).toContain(en["token_capture.start"]);
    expect(render("active", undefined)).toContain(en["token_capture.start"]);
  });
});
