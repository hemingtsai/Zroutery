import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BindingPreview, RemoteIdentity } from "./api";
import { AccountBindingReview } from "./AccountBindingReview";
import { I18nProvider } from "./i18n";

vi.mock("./components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./components")>();
  return {
    ...actual,
    // The real drawer is a Radix portal and needs a DOM; the review's body is
    // what these cases read.
    Drawer: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
      <div className="drawer">
        <div className="drawer-title">{title}</div>
        {children}
      </div>
    ),
  };
});

afterEach(() => vi.unstubAllGlobals());

const current: RemoteIdentity = {
  panel_root: "https://panel.example.com",
  user_id: "202",
  username: "new-user",
  group: "vip",
  verified_at: 1_700_000_000,
  source: "verified_effective",
};

const previous: RemoteIdentity = {
  panel_root: "https://old.example.com",
  user_id: "101",
  username: "old-user",
  group: "default",
  verified_at: 1_600_000_000,
  source: "verified_effective",
};

function preview(overrides: Partial<BindingPreview> = {}): BindingPreview {
  return {
    publication_id: "publication-1",
    identity: current,
    verification: "verified",
    identity_changed: true,
    previous_identity: previous,
    reason: null,
    ...overrides,
  };
}

function render(value: BindingPreview): string {
  vi.stubGlobal("localStorage", { getItem: () => "en" });
  return renderToStaticMarkup(
    <I18nProvider>
      <AccountBindingReview preview={value} busy={false} publish={vi.fn()} discard={vi.fn()} />
    </I18nProvider>,
  );
}

describe("account binding review", () => {
  it("shows the identity being replaced beside the identity that will replace it", () => {
    const html = render(preview());
    expect(html).toContain("Previous identity");
    expect(html).toContain("101 · old-user");
    expect(html).toContain("https://old.example.com");
    expect(html).toContain("202 · new-user");
    expect(html).toContain("This token belongs to a different remote identity.");
  });

  it("omits the previous identity entirely when the backend has none", () => {
    const html = render(preview({ previous_identity: null, identity_changed: false }));
    expect(html).not.toContain("Previous identity");
    expect(html).not.toContain("undefined");
    expect(html).toContain("202 · new-user");
  });

  it("still reviews a pending identity with no remote facts", () => {
    const html = render(
      preview({
        identity: null,
        verification: "pending",
        identity_changed: false,
        previous_identity: null,
        reason: "no identity probe declared; credential remains pending verification",
      }),
    );
    expect(html).toContain("Pending verification");
    expect(html).not.toContain("Previous identity");
    expect(html).toContain("no identity probe declared");
  });
});
