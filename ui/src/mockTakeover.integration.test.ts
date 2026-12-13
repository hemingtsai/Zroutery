import { afterEach, describe, expect, it, vi } from "vitest";
import baseline from "./mockTakeover.baseline.json";

const registeredHandlers = vi.hoisted(() => ({ current: null as Record<string, (...args: any[]) => unknown> | null }));

vi.mock("../mock-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mock-runtime")>();
  return {
    ...actual,
    installMockRuntime: (handlers: Record<string, (...args: any[]) => unknown>, allocateCallbackId: () => number) => {
      registeredHandlers.current = handlers;
      actual.installMockRuntime(handlers, allocateCallbackId);
    },
  };
});

const FIXTURE_COMMANDS = [
  "takeover_status",
  "takeover_adopt",
  "takeover_release",
  "client_setup_preview",
  "client_setup_apply",
] as const;

describe("takeover fixtures through the real mock bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves the command set, full wire responses, and state transitions", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", { location: { search: "" } });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("document", {
      documentElement: { dataset: {} },
      getElementById: vi.fn(() => null),
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await import("../mock-bridge");

    const runtime = (window as any).__TAURI_INTERNALS__;
    const trace: Array<{
      command: string;
      outcome: "resolved" | "rejected";
      value: unknown;
    }> = [];
    const call = async (command: string, args: Record<string, unknown> = {}) => {
      try {
        const value = await runtime.invoke(command, args);
        trace.push({ command, outcome: "resolved", value });
        return value;
      } catch (error) {
        const value = error instanceof Error ? error.message : String(error);
        trace.push({ command, outcome: "rejected", value });
        throw error;
      }
    };

    const installed = Object.keys(registeredHandlers.current ?? {})
      .filter((command) => command.startsWith("takeover_") || command.startsWith("client_setup_"))
      .sort();
    expect(installed).toEqual([...FIXTURE_COMMANDS].sort());

    await call("takeover_status");
    const options = { default_class: null, standby: false };
    const preview = await call("client_setup_preview", { agent: "codex", options });
    const fingerprint = (preview as { proposal: { fingerprint: string } }).proposal.fingerprint;

    await expect(call("client_setup_preview", {
      agent: "codex",
      options: { default_class: "not-offered", standby: false },
    })).rejects.toThrow("default model is not offered by the gateway");
    await expect(call("client_setup_apply", {
      agent: "codex",
      options,
      expectedFingerprint: "stale-fingerprint",
    })).rejects.toThrow("the client's configuration changed since the preview; preview again");
    await expect(call("client_setup_apply", {
      agent: "codex",
      options,
      expectedFingerprint: fingerprint,
    })).resolves.toMatchObject({
      agent: "codex",
      status: { state: "active", generation: 1 },
    });

    await call("takeover_status");
    await expect(call("takeover_adopt", { agent: "claude", expectedFingerprint: null }))
      .resolves.toMatchObject({ agent: "claude", status: { state: "active", generation: 4 } });
    await expect(call("takeover_adopt", { agent: "gemini", expectedFingerprint: null }))
      .resolves.toMatchObject({ agent: "gemini", status: { state: "not_detected" } });

    const menuPreview = await call("client_setup_preview", {
      agent: "opencode",
      options: { default_class: "standard-class", standby: true },
    });
    const menuFingerprint = (menuPreview as { proposal: { fingerprint: string } }).proposal.fingerprint;
    await expect(call("client_setup_apply", {
      agent: "opencode",
      options: { default_class: "standard-class", standby: true },
      expectedFingerprint: menuFingerprint,
    })).resolves.toMatchObject({ agent: "opencode", status: { state: "not_detected" } });

    for (const strategy of ["keep_external", "overwrite_with_managed", "skip"] as const) {
      await call("takeover_release", { agent: "codex", strategy });
    }
    await expect(call("takeover_release", { agent: "gemini", strategy: "skip" }))
      .resolves.toMatchObject({
        agent: "gemini",
        report: { strategy: "skip", kept_external: [], overwritten: [], skipped: [] },
        conflicts: [],
        status: { state: "not_detected" },
      });

    await expect(call("not_a_takeover_fixture")).rejects.toThrow(
      "mock-bridge: no fixture for not_a_takeover_fixture",
    );
    expect([...new Set(trace.map(({ command }) => command).filter((command) =>
      FIXTURE_COMMANDS.includes(command as (typeof FIXTURE_COMMANDS)[number]),
    ))].sort()).toEqual([...FIXTURE_COMMANDS].sort());
    expect({ fixtureCommands: FIXTURE_COMMANDS, trace }).toEqual(baseline);

    const proofMode = (globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }).process?.env?.MOCK_BRIDGE_PROOF === "1";
    if (proofMode) {
      const proof = JSON.stringify({ fixtureCommands: FIXTURE_COMMANDS, trace }).replace(
        /[^\x00-\x7f]/g,
        (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
      );
      console.log(`MOCK_TAKEOVER_TRACE=${proof}`);
    }
  });
});
