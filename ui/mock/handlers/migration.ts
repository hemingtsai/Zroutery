import type { MockHandlers } from "../../mock-runtime";
import type { MigrationPreview, MigrationResult, MigrationStatus } from "../../src/api";

/** Canned cutover responses; these do not model Rust's guards or transitions. */
export function createMigrationHandlers(): Pick<
  MockHandlers,
  "migration_status" | "migration_previews" | "migration_apply" | "migration_rollback"
> {
  return {
    migration_status: (): MigrationStatus => ({
      state: "completed",
      interrupted: false,
      has_snapshot: true,
      snapshot_files: [
        "C:\\Users\\operator\\.zroutery\\migration\\claude.settings.json.bak",
        "C:\\Users\\operator\\.zroutery\\migration\\codex.config.toml.bak",
      ],
      durable: true,
      persist_error: null,
      owned_processes: [],
    }),
    migration_previews: (): MigrationPreview[] => [
      {
        agent: "claude",
        config_path: "C:\\Users\\operator\\.claude\\settings.json",
        steps: [
          {
            kind: "stop_external",
            description: "check whether Claude Code is still running",
            reversible: false,
            params: {
              subject: "Claude Code",
              port: null,
              path: null,
              url: null,
            },
          },
          {
            kind: "copy_config",
            description: "install the staged document over settings.json",
            reversible: true,
            params: {
              subject: null,
              port: null,
              path: "C:\\Users\\operator\\.claude\\settings.json",
              url: null,
            },
          },
          {
            kind: "verify_endpoint",
            description: "confirm http://127.0.0.1:8787 answers as Zroutery",
            reversible: false,
            params: {
              subject: null,
              port: null,
              path: null,
              url: "http://127.0.0.1:8787",
            },
          },
        ],
        fingerprint: "mock-migration-claude-1",
        blocked_reason: null,
      },
      {
        agent: "gemini",
        config_path: null,
        steps: [],
        fingerprint: "mock-migration-gemini-1",
        blocked_reason: "no Gemini CLI configuration to cut over",
      },
    ],
    migration_apply: (): MigrationResult => ({
      state: "completed",
      steps_completed: 3,
      steps_total: 3,
      errors: [],
      warnings: [],
      duration_ms: 412,
      rolled_back: false,
      restored_files: [],
      failed_restores: [],
    }),
    migration_rollback: (): MigrationResult => ({
      state: "rolled_back",
      steps_completed: 3,
      steps_total: 3,
      errors: [],
      warnings: [],
      duration_ms: 261,
      rolled_back: true,
      restored_files: [
        "C:\\Users\\operator\\.claude\\settings.json",
        "C:\\Users\\operator\\.codex\\config.toml",
      ],
      failed_restores: [],
    }),
  };
}
