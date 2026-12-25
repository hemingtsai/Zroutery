import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "./api";
import { en, type Dict, type TKey } from "./i18n/en";
import { zh } from "./i18n/zh";
import { SaveStatusContext, type SaveStatus } from "./saveQueue";
import {
  revealFailureBanner,
  saveFailureBannerText,
  saveStatusLabel,
} from "./saveFeedback";
import { SaveStatusLine } from "./shell/SaveStatusLine";
import { ShellFrame } from "./shell/ShellFrame";

let dictionary: Dict = en;
vi.mock("./i18n", async (original) => {
  const actual = await original<typeof import("./i18n")>();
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
      plural: (n: number, key: TKey) => String(dictionary[key] ?? key).replaceAll("{n}", String(n)),
    }),
  };
});

function inStatus(status: SaveStatus): string {
  return renderToStaticMarkup(
    <SaveStatusContext.Provider value={status}>
      <SaveStatusLine />
    </SaveStatusContext.Provider>,
  );
}

function shell(status: SaveStatus): string {
  const snapshot = {
    config: { providers: [], models: [] },
    server: { running: true, host: "127.0.0.1", port: 8787, exposed: false, require_auth: true },
    issues: [],
    version: "1.0.0",
  } as unknown as Snapshot;
  return renderToStaticMarkup(
    <SaveStatusContext.Provider value={status}>
      <ShellFrame
        snapshot={snapshot}
        taskPage="settings"
        unclassified={[]}
        onNavigate={vi.fn()}
        busy={false}
        headingRef={createRef<HTMLHeadingElement>()}
        onGatewayToggle={vi.fn()}
        themePref="system"
        onThemePref={vi.fn()}
      >
        <div>page body</div>
      </ShellFrame>
    </SaveStatusContext.Provider>,
  );
}

describe("page-level save status", () => {
  it("shows the saved state beside the main bar title", () => {
    dictionary = en;
    const time = new Date(1_700_000_000_000).toLocaleTimeString([], { hour12: false });
    const html = shell({ phase: "saved", at: 1_700_000_000_000 });
    expect(html).toContain('class="mainbar"');
    expect(html).toContain(`Saved · ${time}`);
    expect(html).toContain('role="status"');
  });

  it("shows the failed state in the main bar with danger ink", () => {
    dictionary = en;
    const html = shell({ phase: "error", message: "disk full" });
    expect(html).toContain("Save failed: disk full");
    expect(html).toContain("field-hint-danger");
  });

  it("reuses the drawer save vocabulary in all three languages", () => {
    const time = new Date(1_700_000_000_000).toLocaleTimeString([], { hour12: false });
    expect(saveStatusLabel({ phase: "idle" }, (key) => en[key])).toBeNull();
    expect(saveStatusLabel({ phase: "saving" }, (key) => en[key])).toBe("Saving…");
    expect(saveStatusLabel({ phase: "saved", at: 1_700_000_000_000 }, (key, params) =>
      String(en[key]).replace("{time}", String(params?.time ?? "")),
    )).toBe(`Saved · ${time}`);
    expect(saveStatusLabel({ phase: "error", message: "disk full" }, (key, params) =>
      String(en[key]).replace("{err}", String(params?.err ?? "")),
    )).toBe("Save failed: disk full");

    dictionary = zh;
    const zhSaved = inStatus({ phase: "saved", at: 1_700_000_000_000 });
    expect(zhSaved).toContain(`已保存 · ${time}`);
    const zhFailed = inStatus({ phase: "error", message: "disk full" });
    expect(zhFailed).toContain("保存失败：disk full");
  });

  it("renders nothing while idle", () => {
    dictionary = en;
    expect(inStatus({ phase: "idle" })).toBe("");
  });
});

describe("failure banner reveal", () => {
  it("scrolls the failure banner into view, honouring reduced motion", () => {
    const scrollIntoView = vi.fn();
    const banner = { scrollIntoView } as unknown as HTMLElement;

    revealFailureBanner(banner, false);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", behavior: "smooth" });

    revealFailureBanner(banner, true);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", behavior: "auto" });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("is a no-op when the banner has not mounted", () => {
    expect(() => revealFailureBanner(null, false)).not.toThrow();
  });
});

describe("save failure feedback", () => {
  it("folds dropped-queue details into the one banner line", () => {
    expect(saveFailureBannerText("disk full", 0, "queued edits dropped")).toBe("disk full");
    expect(saveFailureBannerText("disk full", 2, "queued edits dropped")).toBe(
      "disk full · queued edits dropped",
    );
  });

  it("does not repeat save failures as error toasts", () => {
    const app = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");
    expect(app).not.toContain('notify("error"');
    expect(app).toContain("saveFailureBannerText");

    // Commands that run through the save queue already surface their failure
    // in the global banner; they must not repeat it as an error toast. The
    // remaining `notify("error"` calls in these files sit in validation or
    // try/catch paths outside `run()`, so assert on the removed feedback keys
    // and the removed queue branches instead of the whole file.
    const accountSection = readFileSync(
      resolve(process.cwd(), "src/pages/providers/AccountSection.tsx"),
      "utf8",
    );
    expect(accountSection).not.toContain("accounts.key_store_failed");
    expect(accountSection).not.toContain("accounts.inference_store_failed");
    expect(accountSection).not.toContain('if (!stored) notify("error"');
    expect(accountSection).not.toContain('if (!ok) notify("error"');
    expect(accountSection).toContain("return ok;");

    const providers = readFileSync(resolve(process.cwd(), "src/pages/Providers.tsx"), "utf8");
    expect(providers).not.toContain("toast.balances_refresh_failed");
    expect(providers).not.toContain('if (!ok) notify("error"');
    expect(providers).not.toContain('else notify("error"');
    expect(providers).toContain('if (ok) notify("ok", t("toast.balances_refreshed"))');

    const drawer = readFileSync(
      resolve(process.cwd(), "src/pages/providers/ProviderDrawer.tsx"),
      "utf8",
    );
    expect(drawer).not.toContain("toast.balances_refresh_failed");
    expect(drawer).not.toContain('notify("error"');
    expect(drawer).toContain("setCheckingBalance(false)");
  });

  it("drops the retired balance and credential error-toast copy from all dictionaries", () => {
    for (const file of ["src/i18n/en.ts", "src/i18n/zh.ts", "src/i18n.zhTW.ts"]) {
      const dictionary = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(dictionary).not.toContain("key_store_failed");
      expect(dictionary).not.toContain("inference_store_failed");
      expect(dictionary).not.toContain("balances_refresh_failed");
    }
  });
});
