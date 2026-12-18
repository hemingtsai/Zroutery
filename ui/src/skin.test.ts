import { afterEach, describe, expect, it, vi } from "vitest";
import { applySkin, loadSkin, resolveSkin, selectSkin, storeSkin } from "./skin";
import { setThemeEnabled } from "./themes/registry";

describe("skin preference", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("defaults safely and persists a new choice for the next shell mount", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    expect(loadSkin()).toBe("industrial");
    storeSkin("org.zroutery.theme.fluent");
    expect(loadSkin()).toBe("org.zroutery.theme.fluent");
    values.set("zroutery-skin", "unknown");
    expect(loadSkin()).toBe("org.zroutery.theme.fluent");
  });

  it("applies the skin to the root element and removes industrial state", () => {
    const root = { dataset: {} as Record<string, string> };
    vi.stubGlobal("document", { documentElement: root, fonts: { add: vi.fn() },
      getElementById: () => null, createElement: () => ({ id: "", textContent: "" }), head: { append: vi.fn() } });
    applySkin("org.zroutery.theme.md3");
    expect(root.dataset.pluginTheme).toBe("org.zroutery.theme.md3");
    applySkin("industrial");
    expect(root.dataset.skin).toBeUndefined();
    expect(root.dataset.pluginTheme).toBeUndefined();
  });

  it("falls back to Industrial and reports the fallback when the selected skin is unavailable", () => {
    const values = new Map([["zroutery-theme-ref", "org.zroutery.theme.md3"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const root = { dataset: {} as Record<string, string> };
    vi.stubGlobal("document", { documentElement: root, fonts: { add: vi.fn() },
      getElementById: () => null, createElement: () => ({ id: "", textContent: "" }), head: { append: vi.fn() } });

    expect(resolveSkin("org.zroutery.theme.md3")).toEqual({
      skin: "org.zroutery.theme.md3",
      fallback: false,
    });
    setThemeEnabled("org.zroutery.theme.md3", false);
    try {
      const resolved = resolveSkin(loadSkin());
      expect(resolved).toEqual({ skin: "industrial", fallback: true });
      expect(root.dataset.pluginTheme).toBeUndefined();
    } finally {
      setThemeEnabled("org.zroutery.theme.md3", true);
    }
  });

  it("clears the fallback when Industrial is explicitly chosen over a disabled stored skin", () => {
    const values = new Map([["zroutery-theme-ref", "org.zroutery.theme.md3"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const root = { dataset: {} as Record<string, string> };
    vi.stubGlobal("document", { documentElement: root, fonts: { add: vi.fn() },
      getElementById: () => null, createElement: () => ({ id: "", textContent: "" }), head: { append: vi.fn() } });
    setThemeEnabled("org.zroutery.theme.md3", false);
    try {
      expect(resolveSkin(loadSkin())).toEqual({ skin: "industrial", fallback: true });
      expect(selectSkin("industrial")).toEqual({ skin: "industrial", fallback: false });
      expect(values.get("zroutery-theme-ref")).toBe("industrial");
      expect(resolveSkin(loadSkin())).toEqual({ skin: "industrial", fallback: false });
    } finally {
      setThemeEnabled("org.zroutery.theme.md3", true);
    }
  });
});
