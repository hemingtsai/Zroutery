import type { PermissionRequest } from "../../../../../docs/development/plugin-api-v1";
import type { AppConfig, PluginInstallation, PluginReload, PluginUiView } from "../../../api";
import type { MockHandlers } from "../mock-runtime";

export function createPluginHandlers({
  getConfig,
  setConfig,
  snapshot,
  registry: mockPlugins = [],
  reloadState = { worker_found: false, sandbox: "unavailable", profiles: new Map<string, string>() },
}: {
  getConfig: () => AppConfig;
  setConfig: (config: AppConfig) => void;
  snapshot: () => unknown;
  registry?: PluginInstallation[];
  // Synthetic in-memory state, never native worker discovery or an OS ledger.
  reloadState?: Omit<PluginReload, "cleaned_profiles"> & { profiles: Map<string, string>; failure?: string };
}): Pick<
  MockHandlers,
  | "list_plugins"
  | "reload_plugins"
  | "instantiate_plugin_provider"
  | "store_plugin_credential"
  | "clear_plugin_credential"
  | "get_plugin_credential_status"
  | "get_plugin_themes"
  | "inspect_plugin_package"
  | "install_plugin_package"
  | "activate_plugin"
  | "disable_plugin"
  | "remove_plugin"
  | "update_plugin"
  | "rollback_plugin"
  | "render_plugin_ui"
  | "invoke_plugin_ui_action"
  | "reset_plugin_options"
  | "enter_safe_appearance"
> {
  const mockPluginActions = new Map<
    string,
    { installationId: string; contributionId: string; revision: string; actionId: string }
  >();
  return {
    list_plugins: (): PluginInstallation[] => structuredClone(mockPlugins),
    reload_plugins: (): PluginReload => {
      if (reloadState.failure) throw new Error(reloadState.failure);
      const sandbox = reloadState.worker_found ? reloadState.sandbox : "unavailable";
      const active = new Set(mockPlugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.installation_id));
      let cleaned_profiles = 0;
      for (const [profile, owner] of reloadState.profiles) {
        if (!active.has(owner)) { reloadState.profiles.delete(profile); cleaned_profiles++; }
      }
      for (const plugin of mockPlugins) {
        plugin.sandbox_available = sandbox === "verified";
        plugin.diagnostic = plugin.manifest.runtime && sandbox !== "verified" ? "sandbox_unavailable" : null;
      }
      return { worker_found: reloadState.worker_found, sandbox, cleaned_profiles };
    },
    instantiate_plugin_provider: (args: { installationId?: string; contributionId?: string; name?: string }) => {
      const installation = mockPlugins.find((p) => p.installation_id === args.installationId);
      if (!installation || !installation.enabled) throw new Error("permission_denied");
      const provider = installation.manifest.contributions.providers?.find((p) => p.id === args.contributionId);
      if (!provider) throw new Error("permission_denied");
      const id = `plugin-${Math.random().toString(36).slice(2, 10)}`;
      const next = structuredClone(getConfig());
      next.schema_version = Math.max(next.schema_version ?? 1, 2);
      next.plugin_instances = [...(next.plugin_instances ?? []), {
        id, name: args.name ?? provider.name.en, installation_id: installation.installation_id,
        contribution_id: args.contributionId ?? provider.id, package_digest: installation.package_digest,
        enabled: true, credentials: [], accounts: [],
      }];
      setConfig(next);
      return snapshot();
    },
    store_plugin_credential: () => snapshot(),
    clear_plugin_credential: () => snapshot(),
    get_plugin_credential_status: () => ({ present: false, state: "missing" }),
    get_plugin_themes: () => [],
    inspect_plugin_package: () => null,
    install_plugin_package: () => { throw new Error("invalid_manifest"); },
    activate_plugin: (args: { installationId?: string; packageDigest?: string; permissions?: PermissionRequest[] }) => {
      const plugin = mockPlugins.find((p) => p.installation_id === args.installationId);
      if (!plugin || plugin.package_digest !== args.packageDigest) throw new Error("stale_revision");
      if (plugin.manifest.runtime && !plugin.sandbox_available && !(plugin.manifest.contributions.providers?.length || plugin.manifest.contributions.themes?.length)) {
        throw new Error("sandbox_unavailable");
      }
      plugin.enabled = true;
      plugin.permissions = args.permissions ?? [...plugin.manifest.permissions];
      plugin.grant_epoch = String(Number(plugin.grant_epoch) + 1);
      return structuredClone(plugin);
    },
    disable_plugin: (args: { installationId?: string }) => {
      const plugin = mockPlugins.find((p) => p.installation_id === args.installationId);
      if (!plugin) throw new Error("permission_denied");
      plugin.enabled = false;
      plugin.grant_epoch = String(Number(plugin.grant_epoch) + 1);
      return structuredClone(plugin);
    },
    remove_plugin: (args: { installationId?: string }) => {
      const index = mockPlugins.findIndex((p) => p.installation_id === args.installationId);
      if (index < 0) throw new Error("permission_denied");
      mockPlugins.splice(index, 1);
      return null;
    },
    update_plugin: () => { throw new Error("invalid_manifest"); },
    rollback_plugin: () => { throw new Error("stale_revision"); },
    render_plugin_ui: (args: { installationId?: string; contributionId?: string }) => {
      const plugin = mockPlugins.find((p) => p.installation_id === args.installationId && p.enabled);
      if (!plugin) throw new Error("permission_denied");
      const contribution = plugin.manifest.contributions.ui?.find((u) => u.id === args.contributionId);
      if (!contribution) throw new Error("permission_denied");
      const revision = `mock:${plugin.package_digest}:${Date.now()}`;
      const token = `mock-action-${Math.random().toString(36).slice(2)}`;
      mockPluginActions.set(token, { installationId: plugin.installation_id, contributionId: contribution.id, revision, actionId: (plugin.manifest.contributions.actions?.[0] as any)?.id ?? "action" });
      return {
        installation_id: plugin.installation_id,
        contribution_id: contribution.id,
        revision,
        node: contribution.title ? { kind: "stack", children: [{ kind: "text", text: contribution.title.en }, { kind: "notice", text: "Mock plugin UI", tone: "info" }] } : { kind: "stack", children: [{ kind: "notice", text: "Mock plugin UI", tone: "info" }] },
        actions: {},
      } satisfies PluginUiView;
    },
    invoke_plugin_ui_action: (args: { installationId?: string; action?: string; revision?: string }) => {
      const pending = mockPluginActions.get(args.action ?? "");
      if (!pending || pending.installationId !== args.installationId || pending.revision !== args.revision) throw new Error("stale_revision");
      mockPluginActions.delete(args.action ?? "");
      return null;
    },
    reset_plugin_options: (args: { installationId?: string }) => {
      const plugin = mockPlugins.find((p) => p.installation_id === args.installationId);
      if (!plugin) throw new Error("permission_denied");
      if (!plugin.manifest.options_schema) throw new Error("invalid_result");
      return null;
    },
    enter_safe_appearance: () => {
      document.documentElement.dataset.safeAppearance = "true";
      document.getElementById("zroutery-plugin-theme")?.remove();
      delete document.documentElement.dataset.pluginTheme;
      return null;
    },
  };
}
