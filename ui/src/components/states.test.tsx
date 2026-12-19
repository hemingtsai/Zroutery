import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./atoms";
import { EmptyState, Failure, Loading } from "./states";

function markup(node: ReactElement): string {
  return renderToStaticMarkup(node);
}

describe("Loading", () => {
  it("renders its text as a polite status line", () => {
    expect(markup(<Loading>Loading data</Loading>)).toBe(
      '<p class="empty" role="status">Loading data</p>',
    );
  });

  it("keeps the status role even without text", () => {
    expect(markup(<Loading />)).toBe('<p class="empty" role="status"></p>');
  });
});

describe("Failure", () => {
  it("announces a failure as an alert by default and can be made a status", () => {
    const alert = markup(<Failure>Read failed</Failure>);
    expect(alert).toContain('role="alert"');
    expect(alert).toContain("Read failed");
    expect(alert).not.toContain('role="status"');

    const status = markup(<Failure role="status">Read failed</Failure>);
    expect(status).toContain('role="status"');
    expect(status).not.toContain('role="alert"');
  });

  it("renders an optional retry button wired to the callback", () => {
    const retry = vi.fn();
    const tree = Failure({
      children: "Read failed",
      retry: { label: "Try again", onClick: retry },
    });
    const button = Children.toArray(tree.props.children as ReactNode)
      .filter((child): child is ReactElement<{ children?: ReactNode; onClick?: () => void }> =>
        isValidElement(child) && child.type === Button,
      )[0];
    expect(button).toBeDefined();
    expect(button.props.children).toBe("Try again");
    button.props.onClick?.();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(markup(<Failure retry={{ label: "Try again", onClick: retry }}>Read failed</Failure>))
      .toContain("Try again");
  });
});

describe("EmptyState", () => {
  it("renders a quiet one-line empty state without description or action", () => {
    expect(markup(<EmptyState title="Nothing here" />)).toBe('<p class="empty">Nothing here</p>');
  });

  it("renders title, description and action together in the rich empty state", () => {
    const html = markup(
      <EmptyState
        title="No providers"
        description="Add one to begin"
        action={<Button kind="ghost">Add provider</Button>}
      />,
    );
    expect(html).toContain('class="empty-state"');
    expect(html).toContain("<p>No providers</p>");
    expect(html).toContain('<p class="muted">Add one to begin</p>');
    expect(html).toContain("Add provider");
  });

  it("keeps an explicit status role for a live zero-match result", () => {
    const html = markup(
      <EmptyState
        title="No match"
        action={<Button>Clear</Button>}
        role="status"
      />,
    );
    expect(html).toContain('class="empty-state" role="status"');
  });
});

describe("page feedback composition", () => {
  it("keeps exactly one alert when one read failure is repeated as status and alert", () => {
    const html = markup(
      <div>
        <Loading>Loading</Loading>
        <Failure role="status">Migration read failed</Failure>
        <Failure>Migration read failed</Failure>
        <EmptyState title="No plans" />
      </div>,
    );
    expect(html.match(/role="alert"/g) ?? []).toHaveLength(1);
    expect(html.match(/role="status"/g) ?? []).toHaveLength(2);
    expect(html).toContain("Migration read failed");
  });
});
