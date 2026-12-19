import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { PermissionRequest } from "../../../docs/development/plugin-api-v1";
import type { Activity, AppConfig, BindingPreview, CcSwitchPreview, CheckinView, ClientSetupOptions, ClientSetupPreview, DiscoveredModel, ImportClearScope, ImportedHistoryPage, ImportedHistoryQuery, ImportedUsageView, MigrationPreview, MigrationResult, MigrationStatus, MlPromotionRound, MlRollback, MlStatus, MlTraceClear, MlTraceInfo, NewApiAnnouncement, NewApiPrice, PluginClientPreview, PluginClientReleaseView, PluginClientView, PluginCredentialState, PluginInspection, PluginInstallation, PluginReload, PluginTheme, PluginUiView, Provider, ReconcileReport, ResolutionReport, ShadowAnalysisStatus, Snapshot, SystemAccent, TakeoverAgent, TakeoverReleaseView, TakeoverView, TokenCaptureView, TraySnapshot, UsageAttempt, UsageDay, UsageHistoryPage, UsageHistoryQuery, UsageHistorySourceOffer, UsageImportOutcome, UsageImportPreview, UsageImportRange, UsageSourcesView } from "./types";

/** Attach each snapshot revision to the exact config document it describes. */
export function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown> | number[] | ArrayBuffer | Uint8Array,
): Promise<T> {
  return tauriInvoke<T>(command, args).then((reply) => {
    if (reply !== null && typeof reply === "object") {
      const candidate = reply as { config?: unknown; config_revision?: unknown };
      if (
        candidate.config !== null &&
        typeof candidate.config === "object" &&
        typeof candidate.config_revision === "string"
      ) {
        // Assignment creates an enumerable property, intentionally: config
        // clones and top-level spreads must carry their own concurrency token.
        (candidate.config as AppConfig).__config_revision = candidate.config_revision;
        const plugins = (reply as unknown as Snapshot).plugin_providers ?? [];
        (candidate.config as AppConfig).providers.push(...plugins.map((view) => ({ ...view.provider, plugin_origin: view.plugin_origin })));
      }
    }
    return reply;
  });
}

export const api = {
  instantiatePluginProvider: (installation_id: string, contribution_id: string, name: string) =>
    invokeCommand<Snapshot>("instantiate_plugin_provider", { installationId: installation_id, contributionId: contribution_id, name }),
  storePluginCredential: (instance_id: string, slot_id: string, secret: string, expected_revision: string, account_id?: string) =>
    invokeCommand<Snapshot>("store_plugin_credential", { instanceId: instance_id, slotId: slot_id, secret, expectedRevision: expected_revision, accountId: account_id ?? null }),
  clearPluginCredential: (instance_id: string, slot_id: string, expected_revision: string, account_id?: string) =>
    invokeCommand<Snapshot>("clear_plugin_credential", { instanceId: instance_id, slotId: slot_id, expectedRevision: expected_revision, accountId: account_id ?? null }),
  pluginCredentialStatus: (instance_id: string, slot_id: string, account_id?: string) =>
    invokeCommand<PluginCredentialState>("get_plugin_credential_status", { instanceId: instance_id, slotId: slot_id, accountId: account_id ?? null }),
  reloadPlugins: () => invokeCommand<PluginReload>("reload_plugins"),
  plugins: () => invokeCommand<PluginInstallation[]>("list_plugins"),
  inspectPlugin: () => invokeCommand<PluginInspection | null>("inspect_plugin_package"),
  installPlugin: (stage_id: string, package_digest: string) =>
    invokeCommand<PluginInstallation>("install_plugin_package", { stageId: stage_id, packageDigest: package_digest }),
  activatePlugin: (installation_id: string, package_digest: string, permissions: PermissionRequest[]) =>
    invokeCommand<PluginInstallation>("activate_plugin", { installationId: installation_id, packageDigest: package_digest, permissions }),
  disablePlugin: (installation_id: string) => invokeCommand<PluginInstallation>("disable_plugin", { installationId: installation_id }),
  removePlugin: (installation_id: string) => invokeCommand<void>("remove_plugin", { installationId: installation_id }),
  updatePlugin: (installation_id: string, stage_id: string, package_digest: string) =>
    invokeCommand<PluginInstallation>("update_plugin", { installationId: installation_id, stageId: stage_id, packageDigest: package_digest }),
  rollbackPlugin: (installation_id: string) => invokeCommand<PluginInstallation>("rollback_plugin", { installationId: installation_id }),
  resetPluginOptions: (installation_id: string) => invokeCommand<void>("reset_plugin_options", { installationId: installation_id }),
  pluginThemes: () => invokeCommand<PluginTheme[]>("get_plugin_themes"),
  renderPluginUi: (installation_id: string, contribution_id: string) =>
    invokeCommand<PluginUiView>("render_plugin_ui", { installationId: installation_id, contributionId: contribution_id }),
  pluginUiAction: (installation_id: string, action: string, revision: string, fields: Record<string, string>) =>
    invokeCommand<void>("invoke_plugin_ui_action", { installationId: installation_id, action, revision, fields }),
  safeAppearance: () => invokeCommand<void>("enter_safe_appearance"),
  snapshot: () => invokeCommand<Snapshot>("get_snapshot"),
  activity: () => invokeCommand<Activity>("get_activity"),
  /** Least-privilege state for the tray-panel webview. */
  traySnapshot: () => invokeCommand<TraySnapshot>("get_tray_snapshot"),
  /** Tray-only targeted mutation; never grants the panel a full config. */
  traySetProviderEnabled: (provider_id: string, enabled: boolean) =>
    invokeCommand<TraySnapshot>("tray_set_provider_enabled", {
      providerId: provider_id,
      enabled,
    }),
  /** Tray-only gateway toggle returning a fresh narrow projection. */
  traySetGatewayRunning: (running: boolean) =>
    invokeCommand<TraySnapshot>("tray_set_gateway_running", { running }),
  /** Native OS accent, or `null` when unavailable; pages keep CSS fallbacks. */
  systemAccent: () => invokeCommand<SystemAccent | null>("get_system_accent"),
  /**
   * `days` local days ending today, oldest first, with quiet days as zeros.
   *
   * The chart is a trend, so the page loads a year once and slices it rather
   * than asking again whenever the reader changes the range.
   */
  usageDays: (days: number) => invokeCommand<UsageDay[]>("get_usage_days", { days }),
  usageSources: (days: number) => invokeCommand<UsageSourcesView>("get_usage_sources", { days }),
  chooseStandbyUsageDatabase: () => invokeCommand<string | null>("choose_standby_usage_database"),
  /**
   * History sources this machine already has, plus paths used before. The
   * backend only checks that each path exists; nothing is read here.
   */
  discoverUsageHistorySources: () =>
    invokeCommand<UsageHistorySourceOffer[]>("discover_usage_history_sources"),
  /**
   * Pick another tool's history source. The native dialog returns a path and
   * nothing else; reading it is the preview step's job, so an unreadable path
   * reports its reason beside the confirmation screen.
   *
   * `folder` selects a directory of client transcripts, anything else a
   * database file. The backend decides which adapter the path belongs to; the
   * caller never names the tool.
   */
  pickUsageHistorySource: (kind: "file" | "folder" = "file") =>
    invokeCommand<string | null>("pick_usage_history_source", { kind }),
  /**
   * Stage a read-only source snapshot without publishing history.
   * `instance` defaults to the file's stem on the backend; pass it only when
   * correcting the label a person confirmed.
   */
  previewUsageHistoryImport: (
    path: string,
    run_id: string,
    instance?: string,
    range: UsageImportRange = {},
  ) =>
    invokeCommand<UsageImportPreview>("preview_usage_history_import", {
      path,
      runId: run_id,
      instance: instance ?? null,
      range,
    }),
  /**
   * Atomically publish the exact prepared snapshot. A stale history revision
   * requires a fresh preview; a repeated confirmation returns its saved report.
   */
  commitUsageHistoryImport: (run_id: string, fingerprint: string) =>
    invokeCommand<UsageImportOutcome>("commit_usage_history_import", {
      runId: run_id,
      fingerprint,
    }),
  /** True when cancelled; false when publication already crossed its commit point. */
  cancelUsageHistoryImport: (run_id: string) =>
    invokeCommand<boolean>("cancel_usage_history_import", { runId: run_id }),
  /** Prepared snapshots survive a restart and can be confirmed without rereading. */
  pendingUsageHistoryImports: () =>
    invokeCommand<UsageImportPreview[]>("pending_usage_history_imports"),
  /** Imported history inside the same `days` window the local card uses. */
  importedUsage: (days: number) => invokeCommand<ImportedUsageView>("get_imported_usage", { days }),
  /** Query imported history facts with filters and stable revision pagination. */
  queryImportedHistory: (query: ImportedHistoryQuery = {}) =>
    invokeCommand<ImportedHistoryPage>("query_imported_history", { query }),
  /**
   * Clear imported history only. Local usage, spend, wallet and health stay.
   */
  clearImportedUsage: () => invokeCommand<number>("clear_imported_usage"),
  /** Clear imported history matching `scope`. Local usage/spend/wallet/health stay. */
  clearImportedUsageScoped: (scope: ImportClearScope = {}) =>
    invokeCommand<number>("clear_imported_usage_scoped", { scope }),
  /** Export imported history as a portable JSON archive string. */
  exportImportedHistory: (query?: ImportedHistoryQuery | null) =>
    invokeCommand<string>("export_imported_history", { query: query ?? null }),
  /** Export imported history to a user-selected file. Returns the path or null if cancelled. */
  exportImportedHistoryFile: (query?: ImportedHistoryQuery | null) =>
    invokeCommand<string | null>("export_imported_history_file", { query: query ?? null }),
  usageHistory: (query: UsageHistoryQuery = {}) =>
    invokeCommand<UsageHistoryPage>("query_usage_history", { query }),
  usageAttempts: (request_id: string) =>
    invokeCommand<UsageAttempt[]>("get_usage_attempts", { requestId: request_id }),
  logs: () => invokeCommand<string[]>("get_logs"),
  /**
   * Live counters and the stored pointer. Read-only.
   *
   * Call only when `snapshot.ml_available` is true. A missing command and a
   * failing one are indistinguishable from here, so the absence is declared in
   * the snapshot rather than discovered by catching this call.
   */
  mlStatus: () => invokeCommand<MlStatus>("get_ml_status"),
  /** Replay the serving model over recorded history. Bounded by `limit`. */
  mlShadow: (limit: number) => invokeCommand<ShadowAnalysisStatus>("get_ml_shadow", { limit }),
  /**
   * Withdraw the serving model and return to the previously promoted one.
   *
   * Returns the outcome together with the freshly read status, so the dashboard
   * cannot render a state the process is not in.
   */
  rollbackMlModel: () => invokeCommand<MlRollback>("rollback_ml_model"),
  /**
   * Run one promotion round over the recorded traffic.
   *
   * `install` defaults to false and this side passes it explicitly rather than
   * relying on that default: judging a model and installing it are separate
   * acts, and only the second changes what every later request is served by.
   * `baseline` names the comparison the gate must beat; the evidence floors are
   * not caller-controlled in either the command or the HTTP twin.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  mlPromote: (install: boolean, baseline?: string) =>
    invokeCommand<MlPromotionRound>("run_ml_promotion_round", { install, baseline }),
  /**
   * Size and record count of the durable trace log.
   *
   * Read-only and streaming inside the backend: this is a button a panel polls,
   * not a request path, so it must not load a year of traffic into memory.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  mlTraces: () => invokeCommand<MlTraceInfo>("get_ml_traces"),
  /**
   * Discard the operator's own history.
   *
   * Operator-initiated only, and the absence of a retention policy is
   * deliberate: the promotion round trains from the whole log, so a policy that
   * fired on its own would change what the next model learns from without
   * anyone asking.
   *
   * Call only when `snapshot.ml_available` is true.
   */
  clearMlTraces: () => invokeCommand<MlTraceClear>("clear_ml_traces"),
  /**
   * Open a real browser and check this account in.
   *
   * `start` and `resume` are deliberately separate calls rather than one with a
   * flag. A resume continues the browser already open — with the session that was
   * halfway through solving a challenge — and implementing it as a fresh start
   * would make the user authenticate again every time a WAF appears, which is the
   * whole thing this feature exists to avoid.
   *
   * Call only when `snapshot.account_maintenance_available` is true.
   */
  startCheckin: (provider_id: string, account_id: string) =>
    invokeCommand<CheckinView>("start_checkin", { providerId: provider_id, accountId: account_id }),
  /**
   * Check one account in over the panel's own HTTP API — no browser.
   *
   * The stored credential is the login: the panel adapter authenticates with
   * it, posts the check-in endpoint, and observes what was granted. An instance
   * that demands a Turnstile challenge answers `waiting_for_user`, which is the
   * browser path's cue — the challenge exists to be solved by a person in a
   * real page.
   *
   * Call only when `snapshot.api_checkin_available` is true.
   */
  apiCheckin: (provider_id: string, account_id: string) =>
    invokeCommand<CheckinView>("api_checkin", { providerId: provider_id, accountId: account_id }),
  /** Continue a check-in that is waiting on a human-verification challenge. */
  resumeCheckin: (provider_id: string, account_id: string) =>
    invokeCommand<CheckinView>("resume_checkin", { providerId: provider_id, accountId: account_id }),
  /** Stop a check-in and close its browser. */
  cancelCheckin: (provider_id: string, account_id: string) =>
    invokeCommand<CheckinView>("cancel_checkin", { providerId: provider_id, accountId: account_id }),
  /** Read one account's check-in state. Cheap enough to poll. */
  checkinStatus: (provider_id: string, account_id: string) =>
    invokeCommand<CheckinView>("get_checkin_status", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /**
   * Open the account's isolated browser on the panel's sign-in page and wait
   * for a durable token.
   *
   * Returns as soon as the browser is up; poll `tokenCaptureStatus` for the
   * rest. Call only when `snapshot.token_capture_available` is true.
   */
  startTokenCapture: (provider_id: string, account_id: string) =>
    invokeCommand<TokenCaptureView>("start_token_capture", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /** Read one capture's phase. Cheap enough to poll. */
  tokenCaptureStatus: (provider_id: string, account_id: string) =>
    invokeCommand<TokenCaptureView>("get_token_capture_status", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /** Stop a capture and close its browser. */
  cancelTokenCapture: (provider_id: string, account_id: string) =>
    invokeCommand<TokenCaptureView>("cancel_token_capture", {
      providerId: provider_id,
      accountId: account_id,
    }),
  /**
   * Point the account declaration at the token the capture stored.
   *
   * Called after the phase is `stored`; the driver has already written the
   * secret, and this reads the configuration as it is now rather than one the
   * UI captured while the browser was open.
   */
  completeTokenCapture: (provider_id: string, account_id: string, confirm_identity_change = false) =>
    invokeCommand<TokenCaptureView>("complete_token_capture", {
      providerId: provider_id,
      accountId: account_id,
      confirmIdentityChange: confirm_identity_change,
    }),
  /**
   * Probe every declared, enabled account and return what the reconciler did.
   *
   * One call covers every provider, so a caller that wants this per provider has
   * to filter the report itself — the backend does not probe a subset.
   *
   * Costs one network request per declared account, which is why nothing calls
   * it on a timer or at startup: this is the operation, not a policy about when.
   * The returned document is Core's own `ReconcileReport`, so what is shown and
   * what the reconciler did are the same value by construction.
   *
   * Call only when `snapshot.account_available` is true, for the same reason the
   * other gated wrappers carry: a command that was never registered and a
   * command that failed are the same event to the webview.
   */
  reconcileAccounts: () => invokeCommand<ReconcileReport>("reconcile_accounts"),
  /**
   * Store one account's own credential and point its declaration at it.
   *
   * Call only when `snapshot.account_available` is true, and only after the
   * declaration itself is saved: the command looks the account up in the
   * stored configuration, so an unsaved declaration reads as unknown.
   */
  setAccountKey: (provider_id: string, account_id: string, api_key: string) =>
    invokeCommand<Snapshot>("set_account_key", {
      providerId: provider_id,
      accountId: account_id,
      apiKey: api_key,
    }),
  /** Stage and verify only when snapshot.account_available is true. */
  stageAccountKey: (provider_id: string, account_id: string, api_key: string, user_id?: string) =>
    invokeCommand<BindingPreview>("stage_account_key", { providerId: provider_id, accountId: account_id, apiKey: api_key, userId: user_id ?? null }),
  /** Publish only when snapshot.account_available is true. */
  publishAccountKey: (publication_id: string, confirm_identity_change: boolean) =>
    invokeCommand<Snapshot>("publish_account_key", { publicationId: publication_id, confirmIdentityChange: confirm_identity_change }),
  /** Discard only when snapshot.account_available is true. */
  discardAccountKey: (publication_id: string) => invokeCommand<void>("discard_account_key", { publicationId: publication_id }),
  /** Drop one account's own credential; it resolves to the provider's key again. */
  clearAccountKey: (provider_id: string, account_id: string) =>
    invokeCommand<Snapshot>("clear_account_key", { providerId: provider_id, accountId: account_id }),
  /** Remove one account declaration, and the credential only it referenced.
   *
   * Call only when `snapshot.account_available` is true.
   */
  removeAccount: (provider_id: string, account_id: string) =>
    invokeCommand<Snapshot>("remove_account", { providerId: provider_id, accountId: account_id }),
  /**
   * Create or update one inference key on an account.
   *
   * `api_key` is omitted when only `enabled`/`priority` changes, so reordering
   * the pool never asks for a secret that is already stored. The command edits
   * the saved configuration; call it only after the account declaration exists
   * on disk, and only when `snapshot.account_available` is true.
   */
  setAccountInferenceKey: (
    provider_id: string,
    account_id: string,
    key_id: string,
    options: { api_key?: string; priority?: number; enabled?: boolean; note?: string },
  ) =>
    invokeCommand<Snapshot>("set_account_inference_key", {
      providerId: provider_id,
      accountId: account_id,
      keyId: key_id,
      apiKey: options.api_key ?? null,
      priority: options.priority ?? null,
      enabled: options.enabled ?? null,
      note: options.note ?? null,
    }),
  /** Remove one inference key; its secret goes only when nothing else names it. */
  removeAccountInferenceKey: (provider_id: string, account_id: string, key_id: string) =>
    invokeCommand<Snapshot>("remove_account_inference_key", {
      providerId: provider_id,
      accountId: account_id,
      keyId: key_id,
    }),
  /**
   * Every external agent's takeover reading, in a fixed order.
   *
   * Not part of the snapshot: it reads each client's config file from disk,
   * which is work a poll would repeat for nothing. Call on page mount and
   * after adopt/release.
   */
  takeoverStatus: () => invokeCommand<TakeoverView[]>("takeover_status"),
  clientSetupPreview: (agent: TakeoverAgent, options: ClientSetupOptions) => invokeCommand<ClientSetupPreview>("client_setup_preview", { agent, options }),
  clientSetupApply: (agent: TakeoverAgent, options: ClientSetupOptions, expected_fingerprint: string) =>
    invokeCommand<TakeoverView>("client_setup_apply", { agent, options, expectedFingerprint: expected_fingerprint }),
  /**
   * Take one agent over.
   *
   * `expected_fingerprint` is the digest of the proposal the user confirmed;
   * passing it makes the backend refuse when the agent's config moved between
   * the preview and the click, which is the whole guarantee the preview buys.
   */
  takeoverAdopt: (agent: TakeoverAgent, expected_fingerprint: string | null) =>
    invokeCommand<TakeoverView>("takeover_adopt", { agent, expectedFingerprint: expected_fingerprint }),
  /**
   * Give one agent's fields back, deciding conflicts with `strategy`.
   *
   * `keep_external` preserves what the user changed behind the takeover,
   * `overwrite_with_managed` restores Zroutery's values, `skip` leaves the
   * field exactly as it stands and stops managing it.
   */
  takeoverRelease: (agent: TakeoverAgent, strategy: ResolutionReport["strategy"]) =>
    invokeCommand<TakeoverReleaseView>("takeover_release", { agent, strategy }),
  /**
   * Every plugin-declared client's takeover reading.
   *
   * Like `takeoverStatus`, this reads each declared client's config file from
   * disk, so it is not part of the snapshot poll. Call on page mount and after
   * apply/release.
   */
  pluginClients: () => invokeCommand<PluginClientView[]>("plugin_client_list"),
  /** Preview one declared client's takeover; the proposal carries the fingerprint apply requires. */
  pluginClientPreview: (installation_id: string, contribution_id: string, options: ClientSetupOptions) =>
    invokeCommand<PluginClientPreview>("plugin_client_preview", { installationId: installation_id, contributionId: contribution_id, options }),
  /** Take one declared client over; refuses when its config moved since the preview. */
  pluginClientApply: (installation_id: string, contribution_id: string, options: ClientSetupOptions, expected_fingerprint: string) =>
    invokeCommand<PluginClientView>("plugin_client_apply", { installationId: installation_id, contributionId: contribution_id, options, expectedFingerprint: expected_fingerprint }),
  /**
   * Give one declared client's fields back, deciding conflicts with `strategy`.
   *
   * Host-owned recovery: the values restored are the ones the host wrote, so
   * it works after the package is gone and needs no live plugin grant.
   */
  pluginClientRelease: (plugin_id: string, contribution_id: string, strategy: ResolutionReport["strategy"]) =>
    invokeCommand<PluginClientReleaseView>("plugin_client_release", { pluginId: plugin_id, contributionId: contribution_id, strategy }),

  /**
   * Where the cutover record stands, and whether the way back is open.
   *
   * Not part of the snapshot: it opens a manifest on first call and reads the
   * rollback snapshot beside it. Call on page mount and after any run.
   *
   * Not capability-gated. `zroutery_core::migration` is compiled into every
   * build, so unlike `account` or `ml` there is no configuration in which these
   * commands are absent and the page has nothing to detect.
   */
  migrationStatus: () => invokeCommand<MigrationStatus>("migration_status"),
  /**
   * The cutover plan for every client this build can migrate.
   *
   * Read-only: it reads each client's config path and builds a plan without
   * writing anything, so a page may call it as often as it likes.
   */
  migrationPreviews: () => invokeCommand<MigrationPreview[]>("migration_previews"),
  /**
   * Run one client's cutover.
   *
   * `expected_fingerprint` is the digest of the plan the user confirmed;
   * passing it makes the backend refuse when the plan moved between the
   * preview and the click.
   *
   * The backend snapshots the client's config file before writing anything, so
   * a failed run can be put back. That is the guarantee worth reading before
   * offering the button: without it this call would rewrite a config with no
   * record of what was there.
   */
  migrationApply: (agent: TakeoverAgent, expected_fingerprint: string | null) =>
    invokeCommand<MigrationResult>("migration_apply", {
      agent,
      expectedFingerprint: expected_fingerprint,
    }),
  /**
   * Restore the client's config file exactly as the snapshot captured it.
   *
   * Offered only when the record is `failed`, because that is the only state
   * with a permitted transition back — a `completed` cutover has no rollback
   * the state machine will record, even though the bytes are on disk.
   */
  migrationRollback: () => invokeCommand<MigrationResult>("migration_rollback"),

  /**
   * Full replacement guarded by the revision attached to this config document.
   * The bridge marker is removed before IPC and therefore never reaches Rust or
   * disk. A legacy config without a marker remains an unguarded legacy save;
   * no unrelated later snapshot is allowed to lend it a revision.
   */
  saveConfig: (config: AppConfig) => {
    const { __config_revision: expectedRevision, ...persisted } = config;
    persisted.providers = persisted.providers.filter((provider) => !provider.plugin_origin);
    return invokeCommand<Snapshot>("save_config", {
      config: persisted,
      expectedRevision,
    });
  },
  /** Main-window targeted mutation; the tray panel uses `traySetProviderEnabled`. */
  setProviderEnabled: (provider_id: string, enabled: boolean) =>
    invokeCommand<Snapshot>("set_provider_enabled", { providerId: provider_id, enabled }),
  setKey: (provider_id: string, api_key: string) =>
    invokeCommand<Snapshot>("set_provider_key", { providerId: provider_id, apiKey: api_key }),
  clearKey: (provider_id: string) =>
    invokeCommand<Snapshot>("clear_provider_key", { providerId: provider_id }),
  /**
   * Remove a provider, its models and the credential only it used.
   *
   * One backend round trip: the key reference is read before the
   * configuration changes, so a custom `key_ref` is cleared rather than
   * guessed, and a reference another provider shares is kept.
   */
  removeProvider: (provider_id: string) =>
    invokeCommand<Snapshot>("remove_provider", { providerId: provider_id }),
  fetchModels: (provider: Provider) =>
    invokeCommand<DiscoveredModel[]>("fetch_provider_models", { provider }),
  refreshBalance: (provider_id: string) =>
    invokeCommand<Snapshot>("refresh_balance", { providerId: provider_id }),
  refreshBalances: () => invokeCommand<Snapshot>("refresh_balances"),
  /** NewAPI panel announcements; public and credential-free. Call only when
   * `snapshot.newapi_available` is true. */
  fetchNewapiAnnouncements: (provider_id: string, account_id: string | null = null) =>
    invokeCommand<NewApiAnnouncement[]>("fetch_newapi_announcements", { providerId: provider_id, accountId: account_id }),
  /** Read the panel's published prices without changing anything. Call only when
   * `snapshot.newapi_available` is true. */
  previewNewapiPricing: (provider_id: string, account_id: string | null = null) =>
    invokeCommand<NewApiPrice[]>("preview_newapi_pricing", { providerId: provider_id, accountId: account_id }),
  /** Explicitly use this public quote as an estimated fallback for one account/key. Call only when
   * `snapshot.newapi_available` is true. */
  importNewapiPricing: (provider_id: string, account_id: string, group: string, inference_key_id: string | null = null) =>
    invokeCommand<Snapshot>("import_newapi_pricing", { providerId: provider_id, accountId: account_id, group, inferenceKeyId: inference_key_id }),
  /** Probes every tier member, so it costs one tiny request each. */
  runElection: () => invokeCommand<Snapshot>("run_election"),
  start: () => invokeCommand<Snapshot>("start_proxy"),
  stop: () => invokeCommand<Snapshot>("stop_proxy"),
  regenerateToken: () => invokeCommand<Snapshot>("regenerate_token"),
  /** Explicit user action; everything else works off `token_hint`. */
  revealToken: () => invokeCommand<string>("reveal_token"),
  /** Copies in Rust so the token never enters this side. */
  copyToken: () => invokeCommand<void>("copy_token"),
  clearStats: () => invokeCommand<Snapshot>("clear_stats"),
  /** One client's durable usage history, leaving every other client alone. */
  clearClientUsage: (client_id: string) =>
    invokeCommand<Snapshot>("clear_client_usage", { clientId: client_id }),
  /**
   * The durable history as a portable JSON archive.
   *
   * The archive carries accounting metadata only; prompts, completions,
   * routing traces and failure bodies are deliberately absent.
   */
  exportUsageHistory: () => invokeCommand<string>("export_usage_history"),
  /** Opens the native save dialog; `null` means the user cancelled. */
  exportUsageHistoryFile: () => invokeCommand<string | null>("export_usage_history_file"),
  importUsageHistory: (archive: string) =>
    invokeCommand<Snapshot>("import_usage_history", { archive }),
  /** Clear a latched empty wallet after topping it up or fixing the account. */
  releaseWalletHold: (provider_id: string, account_id?: string | null, key_id?: string | null) =>
    invokeCommand<Snapshot>("release_wallet_hold", {
      providerId: provider_id,
      accountId: account_id ?? null,
      keyId: key_id ?? null,
    }),
  resetHealth: (model_id: string) =>
    invokeCommand<Snapshot>("reset_model_health", { modelId: model_id }),
  /** Operator-requested trip: refuse this model for a bounded window. */
  tripHealth: (model_id: string, cooldown_secs: number) =>
    invokeCommand<Snapshot>("trip_model_health", {
      modelId: model_id,
      cooldownSecs: cooldown_secs,
    }),
  copy: (text: string) => invokeCommand<void>("copy_text", { text }),
  trayPanelReady: () => invokeCommand<void>("tray_panel_ready"),
  hideTrayPanel: () => invokeCommand<void>("hide_tray_panel"),
  showDashboard: () => invokeCommand<void>("show_dashboard"),
  hide: () => invokeCommand<void>("hide_window"),
  quit: () => invokeCommand<void>("quit_app"),
  /** What CC Switch has on this machine, without importing anything. */
  ccswitchPreview: () => invokeCommand<CcSwitchPreview>("ccswitch_preview"),
  /** Import the selected providers; ids are CC Switch's own provider ids. */
  ccswitchImport: (ids: string[]) =>
    invokeCommand<Snapshot>("ccswitch_import", { ids }),
};
