import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@radix-ui/react-dialog", () => {
  const wrap = (tag: string) =>
    function MockPrimitive({ children }: { children?: ReactNode }) {
      return createElement(tag, null, children);
    };
  return {
    Root: wrap("div"),
    Portal: wrap("div"),
    Overlay: wrap("div"),
    Content: wrap("div"),
    Title: wrap("h2"),
  };
});

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

import { ConfirmDialog } from "./confirm";

afterEach(() => vi.unstubAllGlobals());

function renderConfirm(danger?: boolean): string {
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("HTMLElement", class {});
  return renderToStaticMarkup(
    <ConfirmDialog
      request={{
        title: "Remove",
        body: "This cannot be undone.",
        confirmLabel: "Remove",
        danger,
        onConfirm: vi.fn(),
      }}
      onClose={vi.fn()}
    />,
  );
}

function autofocusLabel(html: string): string | null {
  const buttons = html.match(/<button[^>]*>.*?<\/button>/g) ?? [];
  const focused = buttons.filter((button) => /\bautofocus(?:="")?/.test(button));
  expect(focused).toHaveLength(1);
  return /<button[^>]*>([^<]*)<\/button>/.exec(focused[0])?.[1] ?? null;
}

describe("confirm dialog default focus", () => {
  it("focuses Cancel for a danger confirmation so Enter does not confirm destruction", () => {
    const html = renderConfirm(true);
    expect(autofocusLabel(html)).toBe("common.cancel");
    expect(html).toContain('class="btn btn-danger"');
  });

  it("keeps the confirm action focused for a non-danger confirmation", () => {
    const html = renderConfirm(false);
    expect(autofocusLabel(html)).toBe("Remove");
    expect(html).not.toContain('class="btn btn-danger"');
  });
});
