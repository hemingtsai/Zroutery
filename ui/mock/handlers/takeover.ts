import type {
  ClientSetupOptions,
  ClientSetupPreview,
  ModelEntry,
  ModelTier,
  PluginClientPreview,
  PluginClientReleaseView,
  PluginClientView,
  Provider,
  TakeoverAgent,
  TakeoverView,
} from "../../src/api";
import type { MockHandlers } from "../../mock-runtime";

/*
 * The takeover command fixtures share one per-agent state machine. Its
 * sessionStorage phase/generation state makes adopt and release observable on
 * the page's next poll, while setup preview/apply share the fingerprint guard.
 */
const CONFIG_PATH: Record<TakeoverAgent, string> = {
  claude: "C:\\Users\\operator\\.claude\\settings.json",
  codex: "C:\\Users\\operator\\.codex\\config.toml",
  opencode: "C:\\Users\\operator\\.config\\opencode\\opencode.json",
  gemini: "C:\\Users\\operator\\.gemini\\settings.json",
};

const UNDETECTED: Partial<Record<TakeoverAgent, string[]>> = {
  opencode: [
    "C:\\Users\\operator\\.config\\opencode\\opencode.json",
    "C:\\Users\\operator\\opencode.json",
  ],
  gemini: [
    "C:\\Users\\operator\\.gemini\\settings.json",
    "C:\\Users\\operator\\AppData\\Roaming\\Gemini\\settings.json",
  ],
};

const MANAGED_FIELDS: Partial<Record<TakeoverAgent, string[]>> = {
  claude: ["env.ANTHROPIC_BASE_URL", "env.ANTHROPIC_AUTH_TOKEN"],
  codex: ["env.ANTHROPIC_BASE_URL", "env.ANTHROPIC_AUTH_TOKEN"],
};

type AgentPhase = { phase: "held" | "offerable" | "undetected"; generation: number };

const TAKEOVER_STORE_KEY = "zroutery-mock-takeover";

/** claude held (3 generations), codex offerable with the real diff, the two
 * undetectable ones undetected — four rows, four truths. */
const INITIAL_PHASES: Record<TakeoverAgent, AgentPhase> = {
  claude: { phase: "held", generation: 3 },
  codex: { phase: "offerable", generation: 0 },
  opencode: { phase: "undetected", generation: 0 },
  gemini: { phase: "undetected", generation: 0 },
};

const mockPhases = (): Record<TakeoverAgent, AgentPhase> => {
  const stored = sessionStorage.getItem(TAKEOVER_STORE_KEY);
  if (stored) {
    try {
      return { ...INITIAL_PHASES, ...(JSON.parse(stored) as Record<TakeoverAgent, AgentPhase>) };
    } catch {
      sessionStorage.removeItem(TAKEOVER_STORE_KEY);
    }
  }
  return { ...INITIAL_PHASES };
};

const saveMockPhases = (phases: Record<TakeoverAgent, AgentPhase>) =>
  sessionStorage.setItem(TAKEOVER_STORE_KEY, JSON.stringify(phases));

const mockPhase = (agent: TakeoverAgent): AgentPhase => mockPhases()[agent];

const adoptMockAgent = (agent: TakeoverAgent) => {
  const phases = mockPhases();
  const phase = phases[agent];
  if (phase.phase === "undetected") return;
  phases[agent] = { phase: "held", generation: phase.generation + 1 };
  saveMockPhases(phases);
};

const releaseMockAgent = (agent: TakeoverAgent) => {
  const phases = mockPhases();
  const phase = phases[agent];
  if (phase.phase === "undetected") return;
  phases[agent] = { phase: "offerable", generation: phase.generation + 1 };
  saveMockPhases(phases);
};

const takeoverViewFor = (agent: TakeoverAgent): TakeoverView => {
  const { phase, generation } = mockPhase(agent);
  if (phase === "undetected") {
    return {
      agent,
      status: {
        state: "not_detected",
        searched: UNDETECTED[agent] ?? [],
        reason: `no ${agent} configuration found`,
      },
    };
  }
  if (phase === "offerable") {
    return {
      agent,
      status: {
        state: "ready",
        config_path: CONFIG_PATH[agent],
        proposal: {
          managed_fields: MANAGED_FIELDS[agent] ?? [],
          changes: (MANAGED_FIELDS[agent] ?? []).map((field, index) => ({
            field_path: field,
            current: index === 0 ? "https://relay.example.com" : "sk-relay-token",
            managed: index === 0 ? "http://127.0.0.1:8787" : "zr-mock-gateway-token",
          })),
          fingerprint: "mock-takeover-1",
        },
      },
    };
  }
  return { agent, status: { state: "active", config_path: CONFIG_PATH[agent], generation } };
};

const setupFingerprint = (agent: TakeoverAgent, options: ClientSetupOptions): string =>
  `mock-setup-${agent}-${options.default_class ?? "keep"}-${options.standby ? "8788" : "8787"}`;

/*
 * The plugin-declared client fixtures mirror the four IPC commands. One
 * installed client is listed; its preview carries a fingerprint derived from
 * the installation, contribution and options, so the apply's stale-preview
 * guard is real in the mock too. Adopt and release flip one shared flag, since
 * the mock has no per-client ownership store.
 */
const PLUGIN_CLIENTS = [
  {
    installation_id: "installation-relay",
    plugin_id: "com.example.relay",
    contribution_id: "client",
    name: { en: "Relay client", "zh-CN": "中转客户端", "zh-TW": "中轉客戶端" },
    config_path: "C:\\Users\\operator\\.relay\\config.json",
    managed_fields: ["base_url", "api_key"],
  },
];

let pluginClientAdopted = false;

const pluginClientView = (client: (typeof PLUGIN_CLIENTS)[number]): PluginClientView => ({
  ...client,
  detected: true,
  state: pluginClientAdopted ? "adopted" : "verified",
  conflicts: 0,
  plugin_present: true,
});

const pluginClientFingerprint = (
  installationId: string,
  contributionId: string,
  options: ClientSetupOptions,
): string =>
  `mock-plugin-client-${installationId}-${contributionId}-${options.default_class ?? "keep"}-${options.standby ? "8788" : "8787"}`;

const findPluginClient = (key: "installation_id" | "plugin_id", value: string) =>
  PLUGIN_CLIENTS.find((client) => client[key] === value);

/** The menu offers conservative usage pools and exact enabled model ids. */
const setupPreviewFor = (
  agent: TakeoverAgent,
  options: ClientSetupOptions,
  models: ModelEntry[],
  providers: Provider[],
): ClientSetupPreview => {
  const port = options.standby ? 8788 : 8787;
  const url = `http://127.0.0.1:${port}`;
  const tiers: ModelTier[] = ["fast", "standard", "reasoning", "frontier"];
  const available = models.filter((model) => model.enabled && providers.some(
    (provider) => provider.id === model.provider_id && provider.enabled && provider.kind !== "decision",
  ));
  const classes: ClientSetupPreview["classes"] = tiers.flatMap((tier) => {
    const members = available.filter((model) => model.tier === tier);
    const first = members[0];
    if (!first) return [];
    const capabilities = { ...first.capabilities };
    for (const key of Object.keys(capabilities) as (keyof typeof capabilities)[]) {
      capabilities[key] = members.every((model) => model.capabilities[key]);
    }
    const sharedLimit = (key: "context_window" | "max_output_tokens") =>
      members.every((model) => model[key] !== null)
        ? Math.min(...members.map((model) => model[key]!)) : null;
    return [{
      model: `${tier}-class`, display_name: `Zroutery · ${tier}`,
      effort_levels: first.effort_levels.filter((level) => members.every((model) => model.effort_levels.includes(level))),
      capabilities, context_window: sharedLimit("context_window"),
      max_output_tokens: sharedLimit("max_output_tokens"), capability_source: "configured shared pool",
    }];
  });
  for (const model of available) {
    const id = `${model.provider_id.trim()}-${model.upstream_model.trim()}`.replace(/[^a-zA-Z0-9._-]/g, "-");
    if ((agent === "opencode" && id.includes(".")) || classes.some((entry) => entry.model === id)) continue;
    classes.push({
      model: id, display_name: `${providers.find((provider) => provider.id === model.provider_id)!.name} · ${model.display_name ?? model.upstream_model}`,
      effort_levels: model.effort_levels, capabilities: model.capabilities,
      context_window: model.context_window, max_output_tokens: model.max_output_tokens,
      capability_source: "configured exact provider/model",
    });
  }
  if (options.default_class !== null && !classes.some((entry) => entry.model === options.default_class)) {
    throw new Error("default model is not offered by the gateway");
  }
  const proposal = {
    managed_fields: MANAGED_FIELDS[agent] ?? [],
    changes: (MANAGED_FIELDS[agent] ?? []).map((field, index) => ({
      field_path: field,
      current: index === 0 ? "https://relay.example.com" : "sk-relay-token",
      managed: index === 0 ? url : "zr-mock-gateway-token",
    })),
    fingerprint: setupFingerprint(agent, options),
  };
  if (options.default_class !== null) {
    proposal.managed_fields = [...proposal.managed_fields, "model"];
    proposal.changes.push({ field_path: "model", current: "previous-model",
      managed: agent === "opencode" ? `zroutery/${options.default_class}` : options.default_class });
  }
  return {
    agent,
    classes,
    unavailable_classes: tiers.filter((tier) => !classes.some((entry) => entry.model === `${tier}-class`)).map((tier) => `${tier}-class`),
    catalogue_fingerprint: "mock-catalogue-1",
    proposal,
    config_path: CONFIG_PATH[agent],
    gateway_url: url,
    notes: [],
  };
};

export function createTakeoverHandlers(
  models: ModelEntry[],
  providers: Provider[],
): Pick<MockHandlers, "takeover_status" | "takeover_adopt" | "takeover_release" | "client_setup_preview" | "client_setup_apply" | "plugin_client_list" | "plugin_client_preview" | "plugin_client_apply" | "plugin_client_release"> {
  return {
    takeover_status: () =>
      (["claude", "codex", "opencode", "gemini"] as TakeoverAgent[]).map((agent) =>
        takeoverViewFor(agent),
      ),

    takeover_adopt: ({ agent }: { agent: TakeoverAgent }) => {
      adoptMockAgent(agent);
      return takeoverViewFor(agent);
    },

    takeover_release: ({ agent, strategy }: { agent: TakeoverAgent; strategy: string }) => {
      const previous = mockPhase(agent);
      releaseMockAgent(agent);
      // The report splits the managed fields by what the strategy would do to
      // them; the fixture keeps the same two fields the claude/codex configs
      // carry, and an undetected agent has nothing to report.
      const fields = MANAGED_FIELDS[agent] ?? [];
      const kept = strategy === "overwrite_with_managed" ? [] : fields.slice(0, 1);
      const overwritten = strategy === "keep_external" ? fields.slice(1) : fields;
      const skipped = strategy === "skip" ? fields : [];
      return {
        agent,
        report: { strategy, kept_external: kept, overwritten, skipped },
        conflicts: [],
        status: {
          state: previous.phase === "undetected" ? "not_detected" : "released",
          ...(previous.phase === "undetected"
            ? { searched: UNDETECTED[agent] ?? [], reason: "no configuration found" }
            : { config_path: CONFIG_PATH[agent], generation: mockPhase(agent).generation }),
        },
      };
    },

    /*
     * The model-menu drawer's two calls. The preview derives its fingerprint
     * from the agent and the options, so the apply's guard is real in mock too:
     * an apply whose fingerprint does not match the current option set is
     * refused, exactly as a file that moved between preview and click is.
     */
    client_setup_preview: ({ agent, options }: { agent: TakeoverAgent; options: ClientSetupOptions }) =>
      setupPreviewFor(agent, options, models, providers),

    client_setup_apply: ({ agent, options, expectedFingerprint }: {
      agent: TakeoverAgent;
      options: ClientSetupOptions;
      expectedFingerprint: string;
    }) => {
      if (expectedFingerprint !== setupFingerprint(agent, options)) {
        throw new Error("the client's configuration changed since the preview; preview again");
      }
      adoptMockAgent(agent);
      return takeoverViewFor(agent);
    },

    plugin_client_list: () => PLUGIN_CLIENTS.map(pluginClientView),

    plugin_client_preview: ({ installationId, contributionId, options }: {
      installationId: string;
      contributionId: string;
      options: ClientSetupOptions;
    }) => {
      const client = findPluginClient("installation_id", installationId);
      if (!client || client.contribution_id !== contributionId) throw new Error("unknown plugin client");
      const port = options.standby ? 8788 : 8787;
      const preview: PluginClientPreview = {
        installation_id: client.installation_id,
        plugin_id: client.plugin_id,
        contribution_id: client.contribution_id,
        proposal: {
          managed_fields: client.managed_fields,
          changes: client.managed_fields.map((field, index) => ({
            field_path: field,
            current: index === 0 ? "https://relay.example.com" : "sk-relay-token",
            managed: index === 0 ? `http://127.0.0.1:${port}` : "zr-mock-gateway-token",
          })),
          fingerprint: pluginClientFingerprint(installationId, contributionId, options),
        },
        config_path: client.config_path,
        gateway_url: `http://127.0.0.1:${port}`,
        classes: setupPreviewFor("claude", options, models, providers).classes,
      };
      return preview;
    },

    plugin_client_apply: ({ installationId, contributionId, options, expectedFingerprint }: {
      installationId: string;
      contributionId: string;
      options: ClientSetupOptions;
      expectedFingerprint: string;
    }) => {
      const client = findPluginClient("installation_id", installationId);
      if (!client || client.contribution_id !== contributionId) throw new Error("unknown plugin client");
      if (expectedFingerprint !== pluginClientFingerprint(installationId, contributionId, options)) {
        throw new Error("the client's configuration changed since the preview; preview again");
      }
      pluginClientAdopted = true;
      return pluginClientView(client);
    },

    plugin_client_release: ({ pluginId, contributionId, strategy }: {
      pluginId: string;
      contributionId: string;
      strategy: "keep_external" | "overwrite_with_managed" | "skip";
    }) => {
      const client = findPluginClient("plugin_id", pluginId);
      if (!client || client.contribution_id !== contributionId) throw new Error("unknown plugin client");
      if (!pluginClientAdopted) throw new Error("client is not currently adopted");
      pluginClientAdopted = false;
      const fields = client.managed_fields;
      const kept = strategy === "overwrite_with_managed" ? [] : fields.slice(0, 1);
      const overwritten = strategy === "skip" ? [] : strategy === "keep_external" ? fields.slice(1) : fields;
      const skipped = strategy === "skip" ? fields : [];
      const release: PluginClientReleaseView = {
        report: { strategy, kept_external: kept, overwritten, skipped },
        conflicts: [],
        state: "released",
      };
      return release;
    },
  };
}
