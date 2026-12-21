"""Tauri browser fixture and interaction stylesheet."""
from __future__ import annotations

import json
from command_surface_test import registered_handlers

# Both the injected bridge and its host redact names outside this set.
AUDIT_NAMES = (*registered_handlers(), "plugin:event|listen", "plugin:event|unlisten", "unmodeled_probe")


# --------------------------------------------------------------------------
# The fake Tauri bridge.
#
# `__TAURI_INTERNALS__` is the surface both `@tauri-apps/api/core` and
# `@tauri-apps/api/event` sit on, so stubbing it exercises the real client
# code: `invoke` answers from a mutable fake state,
# `transformCallback` gives the event bridge somewhere to deliver, and
# `__zrEmit` plays the part of an event the Rust side emitted.
#
# SAVE_DELAY lets a case hold the first save in flight; ANNOUNCED_EVENT names
# the event the tray publishes, so a case can prove the page is listening.
# --------------------------------------------------------------------------
HARNESS = """
<script>
  const SAVE_DELAY = __SAVE_DELAY__;
  const GATEWAY_EVENT = __GATEWAY_EVENT__;
  // Only published IPC names and the fixture's named negative probe may be echoed.
  const auditNames = new Set(__APP_COMMANDS__);
  const rejections = new Map();

  // The case labels below are English; the app follows the system language, so
  // pin the preference before the bundle reads it. A case that wants to check
  // the Chinese page asks for it — `?lang=zh` — because the claim it is
  // checking is about that page, and a case that ran on the English one would
  // pass on a translation that never happened.
  try {
    localStorage.setItem(
      "zroutery-lang",
      new URLSearchParams(location.search).get("lang") || "en",
    );
  } catch (err) {
    // A browser that refuses storage still renders; only the labels differ.
  }

  let nextCallbackId = 1;
  const callbacks = new Map();
  let nextListenerId = 1;
  const listeners = new Map();

  // A case can ask for the process to start in a particular state: the app
  // reads its snapshot once at load, and before the gateway state event exists
  // nothing else makes it read again.
  function query(name) {
    const value = new URLSearchParams(window.location.search).get(name);
    return value === null ? undefined : JSON.parse(value);
  }

  const state = {
    config: query("config") || __CONFIG__,
    server: query("server") || __SERVER__,
    keys: query("keys") || __KEYS__,
    catalogues: query("catalogues") || {},
    // A case that wants the learning panel has to ask for it. The panel is off
    // by default because every other case's page would grow a section that has
    // nothing to do with what it is testing.
    ml: query("ml") || null,
    // Same discipline for the accounts page: null keeps every other case's
    // snapshot free of account flags, so a case that wants the page has to ask
    // for it by seeding an `account` payload.
    account: query("account") || null,
    // The link that started this application, when a case wants to drive the
    // path where the dashboard was not listening yet.
    deepLink: query("deepLink") || null,
    // The balance readings the dashboard renders as chips. Seedable, because a
    // provider whose balance comes from its panel has to be shown *reading* to
    // be shown at all: a provider with no reading yet renders a dash.
    balances: query("balances") || {},
    // A decision provider, merged into the default configuration.
    decisionProvider: query("decisionProvider") || null,
    // A model on that provider.
    decisionModel: query("decisionModel") || null,
    takeover: query("takeover") || [],
    // The plugin-declared clients the takeover page unions with its native
    // rows. Empty unless a case seeds them: reading them touches client files.
    pluginClients: query("pluginClients") || [],
    commandLog: [],
    unmodeledCommands: [],
    rejectedCommands: [],
    delays: Object.create(null),
    usageDays: query("usageDays") || null,
    // Imported history starts empty; the import flow's fixture fills it when a
    // commit succeeds, because the panel's "nothing imported" and "imported"
    // states are different claims a test has to be able to reach.
    importedRequests: 0,
    importedSuspected: 0,
    pendingImports: Object.create(null),
    cancelledImports: Object.create(null),
    inferenceWriteActive: false,
    inferenceWriteOverlap: false,
  };

  // The interaction cases cover the advanced task doors. Simple is the real
  // first-launch default, so pin the mode in the document the snapshot serves:
  // `?mode=simple` asks for the narrow presentation, everything else is geek.
  // The migration case needs a document with no appearance at all, so it asks
  // for that and seeds the old storage itself.
  if (!query("appearanceMigration")) {
    state.config.appearance = {
      ...(state.config.appearance || {}),
      mode: new URLSearchParams(location.search).get("mode") || "geek",
    };
  }

  // A tab survives reloads. Keep only sanitized names, a case id and a sticky
  // storage-failure bit in its buffer. Never copy arguments or exception text.
  const COMMAND_AUDIT_KEY = "__zrInteractionCommandAudit";
  let storageFailed = false;
  function auditName(cmd) {
    return auditNames.has(cmd) ? cmd : "<unknown>";
  }
  function commandAudit() {
    try {
      const raw = sessionStorage.getItem(COMMAND_AUDIT_KEY);
      const audit = raw === null ? { caseId: null, commands: [], failed: false } : JSON.parse(raw);
      if (!audit || !(audit.caseId === null || typeof audit.caseId === "string") ||
          !Array.isArray(audit.commands) || typeof audit.failed !== "boolean") {
        throw new Error("interaction command audit is invalid");
      }
      return { caseId: audit.caseId, commands: audit.commands.map(auditName), failed: audit.failed };
    } catch {
      storageFailed = true;
      throw new Error("interaction audit storage read failed");
    }
  }
  function storeCommandAudit(caseId, commands, failed) {
    const names = [...new Set(commands.map(auditName))];
    try {
      sessionStorage.setItem(COMMAND_AUDIT_KEY, JSON.stringify({ caseId, commands: names, failed }));
    } catch {
      storageFailed = true;
      throw new Error("interaction audit storage write failed");
    }
    return names;
  }
  let commandAuditOwner = { caseId: null, startup: true };
  try {
    commandAuditOwner.caseId = commandAudit().caseId;
  } catch {
    // Let the bridge start so the host can collect the sticky failure.
  }
  window.__zrBeginCase = (caseId, retainDocument = false) => {
    const previous = commandAudit();
    const retain = previous.caseId === caseId || (retainDocument && previous.caseId === null);
    const adoptStartup = retainDocument && commandAuditOwner.startup;
    const commands = retain ? previous.commands : [];
    if (retain || adoptStartup) commands.push(...state.unmodeledCommands);
    storeCommandAudit(caseId, commands, (retain && previous.failed) || ((retain || adoptStartup) && storageFailed));
    if (adoptStartup || (retainDocument && previous.caseId === caseId)) commandAuditOwner.caseId = caseId;
    else commandAuditOwner = { caseId };
    commandAuditOwner.startup = false;
    state.unmodeledCommands.length = 0;
    storageFailed = false;
  };
  window.__zrUnmodeledCommands = (expectedCase = commandAuditOwner.caseId) => {
    const audit = commandAudit();
    if (audit.caseId !== commandAuditOwner.caseId || audit.caseId !== expectedCase) {
      throw new Error("interaction command audit boundary changed");
    }
    // Merge the local backlog after a transient storage failure. The host reads
    // this snapshot before its own destructive navigation or process teardown.
    const failed = audit.failed || storageFailed;
    const commands = storeCommandAudit(audit.caseId, [...audit.commands, ...state.unmodeledCommands], failed);
    if (failed) commands.push("interaction audit storage failure");
    return commands;
  };

  const USAGE_DAYS = [
    {
      day: "2026-01-01",
      requests: 0,
      failures: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
      unpriced_requests: 0,
      cost: {},
    },
  ];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function snapshot() {
    const config = clone(state.config);
    // The account payload may carry one provider's account declarations. They
    // merge into the default configuration rather than replacing it, because a
    // whole-config seed would have to spell out every field the shell reads and
    // would drift the moment the configuration grows one.
    if (state.account && state.account.providerAccounts) {
      const patch = state.account.providerAccounts;
      const provider = config.providers.find((p) => p.id === patch.providerId);
      if (provider) provider.accounts = clone(patch.accounts);
    }
    // A decision provider, for the case that checks what its own drawer
    // offers. It merges into the default configuration for the same reason the
    // account declarations do: a whole-config seed would have to spell out
    // every field the shell reads, and would drift the moment the
    // configuration grows one.
    if (state.decisionProvider) {
      config.providers = [...config.providers, clone(state.decisionProvider)];
    }
    // A model on the decision provider, for the case that checks the tier
    // control is not offered where a tier cannot be kept.
    if (state.decisionModel) {
      config.models = [...config.models, clone(state.decisionModel)];
    }
    return {
      config,
      config_revision: "interaction-fixture-revision",
      exposed_ids: config.models.map((m) => m.provider_id + "-" + m.upstream_model),
      issues: [],
      blocking: false,
      server: clone(state.server),
      keys: clone(state.keys),
      health: [],
      summary: {
        since: "2026-01-01T00:00:00Z",
        requests: 0,
        failures: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        unpriced_requests: 0,
        cost: {},
        per_model: [],
        per_kind: [],
        per_client: [],
      },
      recent: query("recent") || [],
      warning: null,
      config_path: "/tmp/ui_interaction/config.json",
      version: "0.8.0",
      balances: clone(state.balances || {}),
      wallet_holds: [],
      election: null,
      budgets: [],
      ml_available: Boolean(state.ml),
      // The account flags follow the same shape the Rust snapshot publishes:
      // declared, not discovered. `api` mirrors `api_checkin_available`, which
      // needs both maintenance and the panel adapter.
      account_available: Boolean(state.account),
      account_maintenance_available: Boolean(state.account),
      api_checkin_available: Boolean(state.account && state.account.api),
      token_capture_available: Boolean(state.account && state.account.token),
      // Whether this build can talk to OpenCode's gateway. On by default,
      // because a build with the stack is the ordinary case; a case that wants
      // the other one seeds `opencode: false`.
      opencode_available: state.opencode !== false,
      checkin: state.account ? clone(state.account.checkin || []) : undefined,
      account_events: state.account ? clone(state.account.events || []) : undefined,
      account_balances: state.account ? clone(state.account.balances || []) : undefined,
      newapi_available: false,
    };
  }

  function recordRejection(cmd, unmodeled = false) {
    const name = auditName(cmd);
    state.rejectedCommands.push(name);
    state.commandLog.push({ cmd: name, rejected: true, unmodeled });
    return name;
  }

  function resetImportRuns() {
    state.pendingImports = Object.create(null);
    state.cancelledImports = Object.create(null);
  }

  // The existing cases inspect a few fixture choices through `.args`. Record
  // only matches against known fixture values. Preserve shape mismatches for
  // exact comparisons without retaining arbitrary field names or values.
  function fixtureChoices(input, choices) {
    const result = {};
    for (const [key, allowed] of Object.entries(choices)) {
      if (!Object.hasOwn(input, key)) continue;
      const value = input[key];
      if (Array.isArray(allowed)) {
        const index = allowed.indexOf(value);
        result[key] = index < 0 ? "<unexpected>" : allowed[index];
      } else {
        result[key] = value && typeof value === "object" && !Array.isArray(value)
          ? fixtureChoices(value, allowed) : "<unexpected>";
      }
    }
    if (Object.keys(input).some(key => !Object.hasOwn(choices, key))) result.unexpected = true;
    return result;
  }
  const agents = ["claude", "codex", "gemini", "opencode"];
  const setupChoices = {
    agent: agents,
    options: { default_class: ["standard-class", "fixture-exact-model"], standby: [true, false] },
  };
  // One declared client's preview and its fingerprint, the same shape the
  // backend binds to the installation, contribution and option set.
  const pluginFingerprint = (options) => "plugin-preview-" + (options.standby ? "standby" : "8787");
  const pluginPreview = (client, options) => ({
    installation_id: client.installation_id,
    plugin_id: client.plugin_id,
    contribution_id: client.contribution_id,
    proposal: {
      managed_fields: ["base_url", "api_key"],
      changes: [
        {
          field_path: "base_url",
          current: "https://relay.example.com",
          managed: "http://127.0.0.1:" + (options.standby ? 8788 : 8787),
        },
        { field_path: "api_key", current: "<redacted>", managed: "<redacted>" },
      ],
      fingerprint: pluginFingerprint(options),
    },
    config_path: client.config_path,
    gateway_url: "http://127.0.0.1:" + (options.standby ? 8788 : 8787),
    classes: [{
      model: "standard-class",
      display_name: "Standard fixture",
      effort_levels: ["high"],
      capabilities: { tools: true, vision: false, thinking: true, structured_output: false, audio: false, video: false, files: false },
      context_window: null,
      max_output_tokens: null,
      capability_source: "configured fixture",
    }, {
      model: "fixture-exact-model",
      display_name: "Exact model fixture",
      effort_levels: ["medium"],
      capabilities: { tools: true, vision: false, thinking: true, structured_output: false, audio: false, video: false, files: false },
      context_window: 64000,
      max_output_tokens: 8192,
      capability_source: "configured exact fixture",
    }],
  });
  const accountChoices = { providerId: ["deepseek"], accountId: ["main", "spare"] };
  const sourcePaths = ["C:/fixture/cc-switch.db", "C:/fixture/.claude/projects"];
  // The import case compares preview identity. Log a local alias for each
  // accepted preview so the run ID and fingerprint stay out of diagnostics.
  const previewAliases = new WeakMap();
  let nextPreview = 0;

  async function handle(cmd, args, auditOwner) {
    if (rejections.has(cmd)) {
      const message = rejections.get(cmd);
      rejections.delete(cmd);
      recordRejection(cmd);
      throw new Error(message);
    }
    switch (cmd) {
      case "list_plugins":
        // UI-16 opens the provider picker with no installed plugins.
        return [];
      case "get_logs":
        state.commandLog.push({ cmd });
        return ["fixture log recovered"];
      case "get_snapshot":
      case "refresh_balances":
        return snapshot();
      case "get_activity": {
        const full = snapshot();
        return {
          health: full.health,
          summary: full.summary,
          recent: full.recent,
        };
      }
      case "get_usage_days":
        return clone(state.usageDays || USAGE_DAYS);
      case "get_system_accent":
        return {
          accent: "#0078d4",
          accent_soft: "rgba(0, 120, 212, 0.16)",
          accent_fg: "#ffffff",
        };
      case "get_usage_sources": {
        const local = snapshot();
        const localSummary = {
          ...local.summary,
          requests: 1,
          input_tokens: 4,
          output_tokens: 2,
          per_model: [{
            model_id: "local-fixture",
            requests: 1,
            failures: 0,
            input_tokens: 4,
            output_tokens: 2,
            reasoning_tokens: 0,
            cached_tokens: 0,
            cost: {},
            avg_latency_ms: 30,
          }],
          per_kind: [],
          per_client: [{
            client_id: "desktop-client",
            client_name: "Desktop fixture",
            requests: 1,
            failures: 0,
            input_tokens: 4,
            output_tokens: 2,
            cost: {},
          }],
        };
        const standbySummary = {
          ...localSummary,
          requests: 2,
          failures: 1,
          input_tokens: 9,
          output_tokens: 5,
          per_model: [{
            model_id: "standby-fixture",
            requests: 2,
            failures: 1,
            input_tokens: 9,
            output_tokens: 5,
            reasoning_tokens: 0,
            cached_tokens: 0,
            cost: {},
            avg_latency_ms: 42,
          }],
          per_client: [{
            client_id: "standby-client",
            client_name: "Standby fixture",
            requests: 1,
            failures: 0,
            input_tokens: 9,
            output_tokens: 5,
            cost: {},
          }, {
            client_id: "desktop-client",
            client_name: "Standby failed client",
            requests: 1,
            failures: 1,
            input_tokens: 0,
            output_tokens: 0,
            cost: {},
          }],
        };
        return {
          local: {
            source_name: "This device",
            revision: 1,
            summary: localSummary,
            recent: local.recent,
            days: clone(state.usageDays || USAGE_DAYS),
          },
          standby: {
            source_name: "runtime.sqlite3",
            revision: 7,
            summary: standbySummary,
            recent: [{
              id: "standby-request",
              at: "2026-01-01T00:01:00Z",
              ingress: "openai",
              kind: "main",
              requested_model: "standby-class",
              resolved_model: "standby-model",
              provider_name: "Standby fixture",
              stream: false,
              status: 200,
              ok: true,
              error: null,
              latency_ms: 42,
              ttft_ms: null,
              usage: {
                input_tokens: 9,
                output_tokens: 5,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                reasoning_tokens: 0,
              },
              cost: null,
              attempts: 1,
            }],
            days: clone(USAGE_DAYS),
          },
        };
      }
      case "choose_standby_usage_database":
        state.commandLog.push({ cmd });
        return "C:/fixture/standby/runtime.sqlite3";
      /*
       * Imported history. The four commands form one sequence, so the fixture
       * keeps the committed state instead of answering each call from a
       * constant: the panel's "nothing imported" and "imported" states have to
       * be reachable, and a commit that quietly wrote nothing would still pass
       * a test that only looked at the report.
       */
      case "get_imported_usage":
        return state.importedRequests === 0
          ? {
              totals: {
                requests: 0,
                failures: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                unpriced_requests: 0,
                suspected_requests: 0,
                aggregate_requests: 0,
                cost: {},
              },
              first_day: null,
              days: [],
            }
          : {
              totals: {
                requests: state.importedRequests,
                failures: 2,
                input_tokens: 900,
                output_tokens: 40,
                cache_read_tokens: 300,
                cache_write_tokens: 0,
                unpriced_requests: 5,
                suspected_requests: state.importedSuspected,
                aggregate_requests: 7,
                cost: { USD: 1.5 },
              },
              // `first_day` is older than the only day in the window, to prove
              // the lede reads the store's start rather than `days[0]`.
              first_day: "2025-10-31",
              days: [
                {
                  day: "2025-11-01",
                  requests: state.importedRequests,
                  failures: 2,
                  cache_read_tokens: 300,
                  cache_write_tokens: 0,
                  input_tokens: 900,
                  output_tokens: 40,
                  unpriced_requests: 5,
                  cost: { USD: 1.5 },
                },
              ],
            };
      case "discover_usage_history_sources":
        return [
          { source: "ccswitch", label: "CC Switch", path: "C:/fixture/cc-switch.db", recent: true },
          { source: "claudecode", label: "Claude Code", path: "C:/fixture/.claude/projects", recent: false },
        ];
      case "pick_usage_history_source":
        state.commandLog.push({ cmd, args: fixtureChoices(args, { kind: ["file", "folder"] }) });
        return args.kind === "folder"
          ? "C:/fixture/.claude/projects"
          : "C:/fixture/cc-switch.db";
      case "preview_usage_history_import": {
        const cancelled = state.cancelledImports[args.runId] === true;
        const folder = String(args.path || "").endsWith("projects");
        const preview = {
          source: folder ? "claudecode" : "ccswitch",
          instance: folder ? "projects" : "cc-switch",
          source_version: folder ? 0 : 21,
          requests: folder ? 86 : 412,
          aggregates: folder ? 0 : 7,
          suspected: folder ? 0 : 3,
          covered_totals: folder ? 0 : 12,
          priced: folder ? 0 : 398,
          unpriced: folder ? 86 : 14,
          failures: folder ? 0 : 6,
          days: [],
          warnings: [],
          run_id: args.runId,
          fingerprint: "fixture-" + args.runId,
          range: args.range || {},
          cancelled,
        };
        if (preview.cancelled) {
          state.commandLog.push({ cmd, cancelled });
        } else {
          state.pendingImports[args.runId] = preview;
          const runId = `preview-${++nextPreview}`;
          previewAliases.set(preview, runId);
          const { path } = fixtureChoices(args, { path: sourcePaths });
          state.commandLog.push({ cmd, args: { runId, path } });
        }
        return preview;
      }
      case "pending_usage_history_imports":
        return Object.values(state.pendingImports);
      case "get_usage_attempts":
        return [];
      case "cancel_usage_history_import":
        state.commandLog.push({ cmd });
        state.cancelledImports[args.runId] = true;
        delete state.pendingImports[args.runId];
        return true;
      case "commit_usage_history_import": {
        if (state.cancelledImports[args.runId] === true) {
          state.commandLog.push({ cmd, cancelled: true });
          return { inserted: 0, updated: 0, unchanged: 0, revision: 0, cancelled: true };
        }
        const preview = state.pendingImports[args.runId];
        if (!preview || !previewAliases.has(preview) || preview.run_id !== args.runId ||
            preview.fingerprint !== args.fingerprint || args.fingerprint !== "fixture-" + args.runId) {
          recordRejection(cmd);
          throw new Error("stale import preview");
        }
        const runId = previewAliases.get(preview);
        const binding = { runId, fingerprint: `fixture-${runId}` };
        if (Object.hasOwn(args, "path")) binding.path = "<unexpected>";
        state.commandLog.push({ cmd, args: binding });
        state.importedRequests = 416;
        state.importedSuspected = 3;
        delete state.pendingImports[args.runId];
        return { inserted: 419, updated: 0, unchanged: 0, revision: 419, cancelled: false };
      }
      case "clear_imported_usage":
        state.commandLog.push({ cmd });
        state.importedRequests = 0;
        state.importedSuspected = 0;
        resetImportRuns();
        return 419;
      case "clear_imported_usage_scoped":
        state.commandLog.push({ cmd });
        return 0;
      case "query_imported_history": {
        state.commandLog.push({ cmd });
        const q = args.query || {};
        return {
          records: [],
          page: q.page || 1,
          page_size: q.page_size || 50,
          total: 0,
          revision: 0,
        };
      }
      case "export_imported_history":
        state.commandLog.push({ cmd });
        return JSON.stringify({ schema_version: 1, revision: 0, records: [] });
      case "export_imported_history_file":
        state.commandLog.push({ cmd });
        return "C:/fixture/exported-imported-history.json";
      case "takeover_status":
        return clone(state.takeover);
      case "plugin_client_list":
        return clone(state.pluginClients);
      case "takeover_release": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          agent: agents, strategy: ["keep_external", "overwrite_with_managed", "skip"],
        }) });
        const view = state.takeover.find((entry) => entry.agent === args.agent);
        if (!view) throw new Error("unknown takeover agent");
        view.status = { state: "released", config_path: view.status.config_path, generation: 2 };
        return {
          ...clone(view),
          conflicts: [],
          report: { strategy: args.strategy, kept_external: [], overwritten: [], skipped: [] },
        };
      }
      case "client_setup_preview":
        state.commandLog.push({ cmd, args: fixtureChoices(args, setupChoices) });
        return {
          agent: args.agent,
          config_path: "C:/fixture/" + args.agent + "/settings.json",
          gateway_url: "http://127.0.0.1:" + (args.options.standby ? "8788" : "8787"),
          catalogue_fingerprint: "catalogue-fixture",
          classes: [{
            model: "standard-class", display_name: "Standard fixture", effort_levels: ["high"],
            capabilities: { tools: true, vision: false, thinking: true, structured_output: false, audio: false, video: false, files: false },
            context_window: null, max_output_tokens: null, capability_source: "configured fixture",
          }, {
            model: "fixture-exact-model", display_name: "Exact model fixture", effort_levels: ["medium"],
            capabilities: { tools: true, vision: false, thinking: true, structured_output: false, audio: false, video: false, files: false },
            context_window: 64000, max_output_tokens: 8192, capability_source: "configured exact fixture",
          }],
          unavailable_classes: ["fast-class"],
          notes: ["Fixture menu needs a client restart"],
          proposal: {
            managed_fields: ["model"],
            changes: [{ field_path: "model", current: null, managed: args.options.default_class }],
            fingerprint: "preview-" + args.agent + (args.options.standby ? "-standby" : ""),
          },
        };
      case "client_setup_apply":
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          ...setupChoices, expectedFingerprint: agents.flatMap(agent => [`preview-${agent}`, `preview-${agent}-standby`]),
        }) });
        return { agent: args.agent, status: { state: "active", config_path: "C:/fixture/settings.json", generation: 2 } };
      /*
       * The declared-client group. It mirrors the four plugin_client_* IPC
       * commands over the seeded list: preview derives a fingerprint from the
       * options, apply refuses a stale one, release refuses a client that is
       * not adopted - the same guards the backend puts on the real files.
       */
      case "plugin_client_preview": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          installationId: ["installation-relay"], contributionId: ["client"], options: setupChoices.options,
        }) });
        const client = state.pluginClients.find((entry) => entry.installation_id === args.installationId);
        if (!client || client.contribution_id !== args.contributionId) throw new Error("unknown plugin client");
        return pluginPreview(client, args.options);
      }
      case "plugin_client_apply": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          installationId: ["installation-relay"], contributionId: ["client"], options: setupChoices.options,
          expectedFingerprint: ["plugin-preview-8787", "plugin-preview-standby"],
        }) });
        const client = state.pluginClients.find((entry) => entry.installation_id === args.installationId);
        if (!client || client.contribution_id !== args.contributionId) throw new Error("unknown plugin client");
        if (args.expectedFingerprint !== pluginFingerprint(args.options)) {
          throw new Error("the client's configuration changed since the takeover was previewed");
        }
        client.state = "adopted";
        client.managed_fields = ["base_url", "api_key"];
        return clone(client);
      }
      case "plugin_client_release": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          pluginId: ["com.example.relay"], contributionId: ["client"],
          strategy: ["keep_external", "overwrite_with_managed", "skip"],
        }) });
        const client = state.pluginClients.find((entry) =>
          entry.plugin_id === args.pluginId && entry.contribution_id === args.contributionId);
        if (!client || client.state !== "adopted") throw new Error("client is not currently adopted");
        client.state = "released";
        client.managed_fields = [];
        return {
          report: { strategy: args.strategy, kept_external: ["base_url"], overwritten: ["api_key"], skipped: [] },
          conflicts: [],
          state: "released",
        };
      }
      case "save_config":
        state.config = clone(args.config);
        state.commandLog.push({ cmd });
        return snapshot();
      case "start_proxy":
        state.server = { ...state.server, running: true };
        state.commandLog.push({ cmd });
        return snapshot();
      case "stop_proxy":
        state.server = { ...state.server, running: false };
        state.commandLog.push({ cmd });
        return snapshot();
      case "set_provider_key":
        state.keys = { ...state.keys, [args.providerId]: true };
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          providerId: ["deepseek", "anthropic"], apiKey: ["DUMMY_PROVIDER_A_ONLY", "DUMMY_PROVIDER_B_ONLY"],
        }) });
        return snapshot();
      case "clear_provider_key":
        state.keys = { ...state.keys, [args.providerId]: false };
        state.commandLog.push({ cmd });
        return snapshot();
      case "set_account_inference_key": {
        const account = state.account?.providerAccounts?.providerId === args.providerId
          ? state.account.providerAccounts.accounts.find((item) => item.account_id === args.accountId)
          : null;
        if (!account) return snapshot();
        let key = account.inference_keys.find((item) => item.id === args.keyId);
        if (!key) {
          key = {
            id: args.keyId,
            key_ref: `fixture:${args.providerId}:${args.accountId}:${args.keyId}`,
            enabled: true,
            priority: account.inference_keys.length * 10,
            note: "",
          };
          account.inference_keys.push(key);
        }
        if (args.priority !== null) key.priority = args.priority;
        if (args.enabled !== null) key.enabled = args.enabled;
        if (args.note !== null) key.note = args.note;
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          keyId: ["alpha", "bravo", "charlie"], priority: [0, 10, 20], apiKey: [null],
        }) });
        return snapshot();
      }
      case "fetch_provider_models":
        state.commandLog.push({ cmd });
        return clone(state.catalogues[args.provider.id] || []);
      case "plugin:event|listen": {
        const id = nextListenerId++;
        listeners.set(id, { event: args.event, handler: args.handler });
        return id;
      }
      case "plugin:event|unlisten": {
        listeners.delete(args.eventId);
        return null;
      }
      case "get_ml_status":
        return state.ml ? clone(state.ml.status) : null;
      case "reconcile_accounts": {
        state.commandLog.push({ cmd });
        // The report is the backend's own document, one outcome per declared
        // enabled account, in probe order.
        const outcomes = state.account ? clone(state.account.outcomes || []) : [];
        return { outcomes };
      }
      case "api_checkin": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, accountChoices) });
        // A fixed succeeded answer, and — like the real backend, which records
        // the report where the next snapshot reads it — the view is written back
        // into the check-in list, so the row renders what the operation did.
        const answer = clone(
          (state.account && state.account.apiAnswer) || {
            provider_id: args.providerId,
            account_id: args.accountId,
            phase: "succeeded",
            browser_held: false,
            awaiting_user: false,
            failure: null,
            reward_amount: 25.0,
            reward_unit: "USD",
            reward_source: "provider_response",
            last_completed_at: Math.floor(Date.now() / 1000),
            schedule: { decision: "not_due", next_due_at: null, last_settled_at: null },
          },
        );
        if (state.account) {
          const views = (state.account.checkin ||= []);
          const at = views.findIndex(
            (v) =>
              v.provider_id === args.providerId && v.account_id === args.accountId,
          );
          if (at >= 0) views[at] = answer;
          else views.push(answer);
        }
        return answer;
      }
      case "start_token_capture":
      case "get_token_capture_status":
      case "cancel_token_capture":
      case "complete_token_capture": {
        state.commandLog.push(cmd === "start_token_capture" ? { cmd, args: fixtureChoices(args, accountChoices) } : { cmd });
        const key = args.providerId + "/" + args.accountId;
        const found = (state.tokenCaptures ||= {})[key];
        const idle = {
          provider_id: args.providerId,
          account_id: args.accountId,
          phase: "idle",
          message: null,
          username: null,
          browser_held: false,
        };
        if (cmd === "start_token_capture") {
          const waiting = { ...idle, phase: "waiting", browser_held: true };
          state.tokenCaptures[key] = waiting;
          return waiting;
        }
        if (cmd === "cancel_token_capture") {
          const cancelled = { ...idle, phase: "cancelled" };
          state.tokenCaptures[key] = cancelled;
          return cancelled;
        }
        if (cmd === "complete_token_capture") {
          const captured = { ...idle, phase: "captured", username: "alice" };
          state.tokenCaptures[key] = captured;
          return captured;
        }
        return found ? clone(found) : idle;
      }
      case "get_ml_traces":
        return state.ml ? clone(state.ml.traces) : null;
      case "deep_link_current":
        // The link that started this application, if one did.
        return state.deepLink || null;
      case "migration_status":
        return state.migration ? clone(state.migration.status) : null;
      case "migration_previews":
        return state.migration ? clone(state.migration.previews) : [];
      case "migration_apply": {
        state.commandLog.push({ cmd, args: fixtureChoices(args, {
          agent: agents, expectedFingerprint: agents.map(agent => `fp-${agent}`),
        }) });
        const answer = clone(
          (state.migration && state.migration.applyAnswer) || {
            state: "completed",
            steps_completed: 4,
            steps_total: 4,
            errors: [],
            warnings: [],
            duration_ms: 12,
            rolled_back: false,
            restored_files: [],
            failed_restores: [],
          },
        );
        // The record moves with the run, the way the durable store does — a
        // second read has to see the state the run produced rather than the one
        // it started from.
        if (state.migration) state.migration.status = { ...state.migration.status, ...answer };
        return answer;
      }
      case "migration_rollback": {
        state.commandLog.push({ cmd });
        const answer = clone(
          (state.migration && state.migration.rollbackAnswer) || {
            state: "rolled_back",
            steps_completed: 0,
            steps_total: 0,
            errors: [],
            warnings: [],
            duration_ms: 3,
            rolled_back: true,
            restored_files: ["C:/Users/dev/.claude/settings.json"],
            failed_restores: [],
          },
        );
        if (state.migration) {
          state.migration.status = {
            ...state.migration.status,
            state: answer.state,
            has_snapshot: answer.restored_files.length > 0,
            interrupted: false,
          };
        }
        return answer;
      }
      case "run_ml_promotion_round":
        state.commandLog.push({ cmd });
        // One answer whatever the flags: this case is about what the panel shows
        // for a refused round, and judging is the only act it performs.
        return state.ml ? clone(state.ml.round) : null;
      case "copy_text":
        // Simulate the unit reply only. Never touch the clipboard or retain the text.
        if (!args || !Object.hasOwn(args, "text") || typeof args.text !== "string") {
          recordRejection(cmd);
          throw new Error("copy_text requires a string");
        }
        state.commandLog.push({ cmd });
        return null;
      default: {
        // A delayed rejection belongs to the owner that initiated the call.
        if (auditOwner !== commandAuditOwner) throw new Error("discarded interaction command");
        const name = recordRejection(cmd, true);
        state.unmodeledCommands.push(name);
        window.__zrUnmodeledCommands(auditOwner.caseId);
        throw new Error("interaction fixture does not model command: " + name);
      }
    }
  }

  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb, once = false) => {
      const id = nextCallbackId++;
      callbacks.set(id, (payload) => {
        cb(payload);
        if (once) callbacks.delete(id);
      });
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args = {}) => {
      const auditOwner = commandAuditOwner;
      const delay = (typeof cmd === "string" && state.delays[cmd]) || (cmd === "save_config" ? SAVE_DELAY : 0);
      const inferenceWrite = cmd === "set_account_inference_key";
      if (inferenceWrite) {
        if (state.inferenceWriteActive) state.inferenceWriteOverlap = true;
        state.inferenceWriteActive = true;
      }
      try {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        return await handle(cmd, args, auditOwner);
      } finally {
        if (inferenceWrite) state.inferenceWriteActive = false;
      }
    },
  };

  // The part Rust plays: deliver an event to everything listening for it.
  window.__zrEmit = (event, payload) => {
    let delivered = 0;
    for (const entry of listeners.values()) {
      if (entry.event !== event) continue;
      const cb = callbacks.get(entry.handler);
      if (cb) {
        cb({ event, id: entry.handler, payload });
        delivered += 1;
      }
    }
    return delivered;
  };

  window.__zrListenerCount = (event) => {
    let count = 0;
    for (const entry of listeners.values()) if (entry.event === event) count += 1;
    return count;
  };

  /**
   * Re-seed the fake backend from a case and tell the page to re-read it.
   *
   * The page holds a snapshot from load time; a case that changes what the
   * backend should answer has to announce it, exactly as the tray does, or it
   * would be testing the old snapshot.
   */
  window.__zrReload = (seed) => {
    // `ml` and `migration` are here for the same reason `account` is: each is a
    // surface whose whole state arrives on its own command rather than through
    // the snapshot, so a case that seeds it has to be able to install it. A key
    // missing from this list is a seed that is silently dropped and a case that
    // times out with no explanation.
    for (const key of ["config", "server", "keys", "catalogues", "account", "ml", "migration", "deepLink", "opencode", "balances", "decisionProvider", "decisionModel", "takeover", "pluginClients"]) {
      if (seed && seed[key] !== undefined) state[key] = clone(seed[key]);
    }
    if (seed && seed.delays) state.delays = Object.assign(Object.create(null), seed.delays);
    state.commandLog.length = 0;
    state.importedRequests = 0;
    state.importedSuspected = 0;
    resetImportRuns();
    document.documentElement.dataset.zrRefreshes = String(
      Number(document.documentElement.dataset.zrRefreshes || 0) + 1
    );
    window.__zrEmit(GATEWAY_EVENT, null);
    return true;
  };

  window.addEventListener(GATEWAY_EVENT, () => {
    document.documentElement.dataset.zrRefreshes = String(
      Number(document.documentElement.dataset.zrRefreshes || 0) + 1
    );
  });

  window.__zrStub = {
    get state() {
      return state;
    },
    snapshot,
    setServer(patch) {
      state.server = { ...state.server, ...patch };
    },
    setKeys(keys) {
      state.keys = { ...keys };
    },
    setDelay(cmd, ms) {
      state.delays[cmd] = ms;
    },
    rejectNext(cmd, message) {
      rejections.set(cmd, message);
    },
    get inferenceWriteOverlap() {
      return state.inferenceWriteOverlap;
    },
    setCatalogues(catalogues) {
      state.catalogues = catalogues;
    },
    log(cmd) {
      return state.commandLog.filter((entry) => !cmd || entry.cmd === cmd);
    },
    last(cmd) {
      const entries = state.commandLog.filter((entry) => entry.cmd === cmd);
      const last = entries.at(-1) || null;
      // Read the fixture's accepted state on demand. Never duplicate a
      // configuration in the command log, including on a rejected save.
      if (cmd === "save_config" && last && !last.rejected) return { cmd, args: { config: clone(state.config) } };
      return last;
    },
    reset() {
      state.commandLog.length = 0;
      resetImportRuns();
      state.delays = Object.create(null);
      rejections.clear();
      state.inferenceWriteOverlap = false;
    },
    /**
     * Hand one key to the focused element.
     *
     * This helper dispatches synthetic key events. The chart lifecycle cases
     * use CDP Input directly to verify trusted Tab delivery.
     */
    press(key, options) {
      const opts = options || {};
      const target = document.activeElement || document.body;
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        shiftKey: Boolean(opts.shiftKey),
      });
      const handled = !target.dispatchEvent(event);
      if (!handled) {
        if (key === "Tab") {
          window.__zrTab(opts.shiftKey);
        } else if (key === "Enter" && target.tagName === "INPUT" && target.type === "checkbox") {
          target.click();
        } else {
          target.dispatchEvent(
            new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }),
          );
        }
      }
      return handled;
    },
  };

  // Legacy DOM focus walker. Skip inert subtrees when moving between stops.
  const TAB_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]),' +
    ' textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function focusable() {
    return Array.from(document.querySelectorAll(TAB_SELECTOR)).filter((el) => {
      if (el.closest("[inert]")) return false;
      if (el.offsetParent === null && el.tagName !== "BODY") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    });
  }

  window.__zrTab = (shift) => {
    const items = focusable();
    if (items.length === 0) return null;
    const current = document.activeElement;
    const index = items.indexOf(current);
    const next = shift
      ? items[(index <= 0 ? items.length : index) - 1]
      : items[index + 1] || items[0];
    if (next) next.focus();
    return next ? next.getAttribute("aria-label") || next.className : null;
  };

  window.__zrActive = () => {
    const el = document.activeElement;
    if (!el) return null;
    return {
      tag: el.tagName.toLowerCase(),
      ariaLabel: el.getAttribute("aria-label"),
      className: String(el.className || ""),
      text: (el.textContent || "").trim().slice(0, 40),
      inDrawer: Boolean(el.closest(".drawer")),
      disabled: Boolean(el.disabled),
    };
  };

  window.__zrHarnessReady = true;
</script>
""".replace("__APP_COMMANDS__", json.dumps(AUDIT_NAMES))


# The drawer and veil animate in. A browser that paints no frames leaves that
# animation on its first keyframe, where the drawer is still translated 16px and
# half transparent, so nothing inside it can be hit. Interaction is what this
# harness measures, so animation timing is taken out of the picture; the layout
# harness measures the same surfaces with the animation running.
NO_ANIMATION = """
<style>
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
  }
</style>
"""
