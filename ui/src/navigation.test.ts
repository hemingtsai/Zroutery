import { describe, expect, it, vi } from "vitest";
import { routeForDeepLink, taskFor, TASK_PAGES, type Page } from "./navigation";
import { installAltDigitNav, openDeepLink } from "./shell/hooks";
import { NAV, pageForLink } from "./shell/nav";

describe("six task doors", () => {
  it("preserves legacy sub-area addresses", () => {
    expect(TASK_PAGES).toHaveLength(6);
    for (const [link, page] of [
      ["zroutery://accounts", "accounts"], ["zroutery://providers/accounts", "accounts"],
      ["zroutery://routing", "routing"], ["zroutery://models/routing", "routing"],
      ["zroutery://cutover", "cutover"], ["zroutery://takeover/cutover", "cutover"],
    ] as const) expect(routeForDeepLink(link)).toBe(page);
    expect(taskFor("accounts")).toBe("providers");
    expect(taskFor("routing")).toBe("models");
    expect(taskFor("cutover")).toBe("takeover");
  });
  it("does not navigate for unknown or foreign links", () => {
    for (const value of ["https://providers", "zroutery://missing", "not a URL"]) expect(routeForDeepLink(value)).toBeNull();
  });
  it("ignores an unknown sub-area instead of falling back to its host page", () => {
    for (const value of [
      "zroutery://models/typo",
      "zroutery://providers/typo",
      "zroutery://takeover/typo",
    ]) {
      expect(routeForDeepLink(value)).toBeNull();
      expect(pageForLink(value)).toBeNull();
    }
    expect(routeForDeepLink("zroutery://models")).toBe("models");
    expect(routeForDeepLink("zroutery://providers/accounts")).toBe("accounts");
  });
  it("keeps the page and open drawer when Alt+digit or a deep link arrives under a modal", () => {
    const state: { page: Page; drawer: string | null } = { page: "overview", drawer: "deepseek" };
    const navigate = (next: Page) => {
      if (next !== state.page) state.drawer = null;
      state.page = next;
    };
    let modalOpen = true;
    const doc = {
      querySelector: (selector: string) =>
        modalOpen && selector.includes('[role="dialog"]') ? ({} as Element) : null,
    };
    let keydown: ((event: KeyboardEvent) => void) | undefined;
    const win = {
      addEventListener: (_type: "keydown", listener: (event: KeyboardEvent) => void) => {
        keydown = listener;
      },
      removeEventListener: vi.fn(),
    };
    const off = installAltDigitNav(NAV, navigate, win, doc);
    const preventDefault = vi.fn();
    const event = {
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      code: "Digit2",
      preventDefault,
    } as unknown as KeyboardEvent;

    keydown?.(event);
    openDeepLink("zroutery://providers", navigate, doc);
    expect(state).toEqual({ page: "overview", drawer: "deepseek" });
    expect(preventDefault).not.toHaveBeenCalled();

    modalOpen = false;
    keydown?.(event);
    expect(state).toEqual({ page: "providers", drawer: null });
    openDeepLink("zroutery://settings", navigate, doc);
    expect(state.page).toBe("settings");
    off();
    expect(win.removeEventListener).toHaveBeenCalledWith("keydown", keydown);
  });
});
