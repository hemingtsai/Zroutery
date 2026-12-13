import { afterEach, describe, expect, it, vi } from "vitest";
import baseline from "./mockMigration.baseline.json";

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
  "migration_status",
  "migration_previews",
  "migration_apply",
  "migration_rollback",
] as const;

describe("migration fixtures through the real mock bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves the baseline responses, ignored inputs, and fresh values", async () => {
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
    const { createMigrationHandlers } = await import("../mock/handlers/migration");
    const runtime = (window as any).__TAURI_INTERNALS__;
    const trace: Array<{ command: string; args: Record<string, unknown>; outcome: "resolved" | "rejected"; value: any }> = [];
    const call = async (command: string, args: Record<string, unknown> = {}) => {
      try {
        const value = await runtime.invoke(command, args);
        trace.push({ command, args, outcome: "resolved", value: structuredClone(value) });
        return value;
      } catch (error) {
        trace.push({ command, args, outcome: "rejected", value: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    };
    const fixtureCommands = Object.keys(registeredHandlers.current ?? {}).filter((key) => key.startsWith("migration_")).sort();
    expect(fixtureCommands).toEqual([...FIXTURE_COMMANDS].sort());
    expect(Object.keys(createMigrationHandlers()).sort()).toEqual([...FIXTURE_COMMANDS].sort());
    const status = await call("migration_status");
    const previews = await call("migration_previews");
    const applied = await call("migration_apply", { agent: "claude", expectedFingerprint: previews[0].fingerprint });
    await call("migration_status");
    await call("migration_apply", { agent: "claude", expectedFingerprint: "stale-fingerprint" });
    await call("migration_apply", { agent: "gemini", expectedFingerprint: previews[1].fingerprint });
    await call("migration_apply", { agent: "codex", expectedFingerprint: null });
    const rolledBack = await call("migration_rollback");
    await call("migration_status");
    await call("migration_previews");
    const repeatedStatus = await call("migration_status");
    const repeatedPreviews = await call("migration_previews");
    const repeatedApplied = await call("migration_apply", { agent: "opencode", expectedFingerprint: "ignored" });
    const repeatedRollback = await call("migration_rollback");
    await expect(call("not_a_migration_fixture")).rejects.toThrow("mock-bridge: no fixture for not_a_migration_fixture");
    const freshValues: Record<string, boolean> = {};
    const fresh = (left: unknown, right: unknown, path: string) => {
      if (left === null || typeof left !== "object") return;
      freshValues[path] = left !== right;
      for (const [key, child] of Object.entries(left)) fresh(child, (right as Record<string, unknown>)[key], `${path}.${key}`);
    };
    fresh(status, repeatedStatus, "migration_status");
    fresh(previews, repeatedPreviews, "migration_previews");
    fresh(applied, repeatedApplied, "migration_apply");
    fresh(rolledBack, repeatedRollback, "migration_rollback");
    expect(trace).toHaveLength(15);
    expect(Object.values(freshValues).every(Boolean)).toBe(true);
    expect({ fixtureCommands, trace, freshValues }).toEqual(baseline);
    const proofMode = (globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }).process?.env?.MOCK_BRIDGE_PROOF === "1";
    if (proofMode) {
      console.log(`MOCK_MIGRATION_TRACE=${JSON.stringify({ fixtureCommands, trace, freshValues })}`);
    }
  });
});
