import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { en, type Dict, type TKey } from "../i18n/en";
import { PageBoundary } from "./PageBoundary";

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
      plural: (n: number, key: TKey) => String(dictionary[key] ?? key).replaceAll("{n}", String(n)),
    }),
  };
});

const child = createElement("p", null, "page body");

function failed(resetKey = "overview"): PageBoundary {
  const boundary = new PageBoundary({ children: child, resetKey });
  boundary.state = {
    ...boundary.state,
    ...PageBoundary.getDerivedStateFromError(new Error("boom")),
  };
  return boundary;
}

describe("PageBoundary", () => {
  it("replaces the failed page with a failure and its retry, not the page", () => {
    const boundary = failed();
    const html = renderToStaticMarkup(boundary.render() as ReactElement);
    expect(html).toContain("This page failed to render (boom).");
    expect(html).toContain(en["common.try_again"]);
    expect(html).not.toContain("page body");
  });

  it("renders its children again after the retry", () => {
    const boundary = failed();
    boundary.setState = ((update: { error: null }) => {
      Object.assign(boundary.state, update);
    }) as typeof boundary.setState;

    const fallback = boundary.render() as ReactElement<{ onRetry: () => void }>;
    fallback.props.onRetry();

    expect(boundary.state.error).toBeNull();
    expect(renderToStaticMarkup(boundary.render() as ReactElement)).toContain("page body");
  });

  it("clears the failure when navigation changes the reset key", () => {
    const boundary = failed("overview");
    expect(
      PageBoundary.getDerivedStateFromProps({ ...boundary.props, resetKey: "activity" }, boundary.state),
    ).toEqual({ error: null, resetKey: "activity" });
    expect(PageBoundary.getDerivedStateFromProps(boundary.props, boundary.state)).toBeNull();
  });
});
