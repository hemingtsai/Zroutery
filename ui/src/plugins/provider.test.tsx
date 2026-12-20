import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import type { SaveStatus } from "../saveQueue";
import { CredentialSlot, credentialFeedback } from "./provider";

afterEach(() => vi.unstubAllGlobals());

const idle: SaveStatus = { phase: "idle" };

describe("credential feedback", () => {
  it("says nothing before the slot has been used", () => {
    expect(credentialFeedback(null, idle)).toBeNull();
  });

  it("marks the slot as saving while its write is in flight", () => {
    expect(credentialFeedback({ slot: "main", phase: "saving" }, { phase: "saving" })).toEqual({
      slot: "main",
      saving: true,
      error: null,
    });
  });

  it("carries a captured failure to the slot that caused it", () => {
    expect(
      credentialFeedback(
        { slot: "main", phase: "failed", message: "the credential store is locked" },
        idle,
      ),
    ).toEqual({ slot: "main", saving: false, error: "the credential store is locked" });
  });

  it("falls back to the queue's failure when a queued write was dropped", () => {
    expect(
      credentialFeedback({ slot: "main", phase: "failed" }, { phase: "error", message: "disk full" }),
    ).toEqual({ slot: "main", saving: false, error: "disk full" });
  });

  it("never wears a verdict that is not a failure", () => {
    expect(
      credentialFeedback({ slot: "main", phase: "failed" }, { phase: "saved", at: 1 }),
    ).toEqual({ slot: "main", saving: false, error: null });
  });
});

function renderSlot(overrides: Partial<Parameters<typeof CredentialSlot>[0]> = {}): string {
  vi.stubGlobal("localStorage", { getItem: () => "en" });
  return renderToStaticMarkup(
    <I18nProvider>
      <CredentialSlot
        name="API key"
        draft="secret"
        feedback={null}
        onDraft={vi.fn()}
        onSave={vi.fn()}
        onClear={vi.fn()}
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe("credential slot", () => {
  it("offers the save and clear actions while idle", () => {
    const html = renderSlot();
    expect(html).toContain("API key");
    expect(html).toContain("Save key");
    expect(html).toContain("Clear this credential slot");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("field-hint-danger");
  });

  it("says it is saving and locks the slot while the write runs", () => {
    const html = renderSlot({ feedback: { saving: true, error: null } });
    expect(html).toContain("Saving…");
    expect(html).toContain('role="status"');
    expect(html.match(/disabled=""/g)?.length).toBe(3);
  });

  it("keeps a failure beside the field as an alert", () => {
    const html = renderSlot({
      feedback: { saving: false, error: "the credential store is locked" },
    });
    expect(html).toContain("the credential store is locked");
    expect(html).toContain("field-hint-danger");
    expect(html).toContain('role="alert"');
  });
});
