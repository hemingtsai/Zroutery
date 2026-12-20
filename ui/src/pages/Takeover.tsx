/**
 * The takeover page: which external agents point at Zroutery, and who owns
 * the fields that say so.
 *
 * # What a takeover is, in one paragraph
 *
 * Zroutery writes its local gateway address and token into a client's own
 * configuration file (Claude Code's `~/.claude/settings.json`, Codex's
 * `~/.codex/config.toml`, OpenCode's `opencode.json`), records what it
 * replaced, and restores those values on release. The client keeps its own
 * model choice; only the fields Zroutery wrote are managed.
 *
 * # Why every backend state gets its own rendering
 *
 * The nine states are nine different truths, and four of them need a decision
 * from this page: `ready` shows the field-level diff and adopts in one click
 * (the diff on the row *is* the preview — confirming the same two fields a
 * second time taught the reader to click through), `conflict` offers the way
 * back to managed values and — on release — asks which side of each
 * divergent field wins, `degraded` explains what is not yet proven, and
 * `released` offers the way back in. Only release, the destructive act,
 * confirms. Collapsing the states into held/not-held would hide exactly the
 * moments a user must decide something, which is the failure mode this
 * subsystem exists to prevent.
 */
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n, describeBackendError, type TKey } from "../i18n";
import { Badge, Button, ConfirmDialog, Disclosure, Drawer, EmptyState, Failure, Field, Loading, ModelPicker, ModelSummary, Section, Segment, Toggle, pathText, useToast } from "../components";
import { setupClassChoice } from "../modelChoices";
import type { ConfirmRequest } from "../components";
import {
  api,
  errorText,
  type ProposedChange,
  type ResolutionReport,
  type TakeoverAgent,
  type TakeoverStatus,
  type TakeoverView,
  type ClientSetupOptions,
  type ClientSetupPreview,
  type Snapshot,
  type PluginClientPreview,
  type PluginClientView,
} from "../api";
import type { Page } from "../navigation";
import { Prerequisites } from "./takeover/Prerequisites";
import { SaveFeedbackReset } from "../saveQueue";
import { sameContent } from "../contentEqual";
import { takeoverBand, visibleActions, type TakeoverAction } from "./takeover/bands";
import {
  declaredActions,
  declaredBand,
  declaredClientKey,
  declaredClientName,
  declaredClientsUnion,
  declaredRowKey,
  declaredState,
  declaredTone,
} from "./takeover/declared";

// The cutover record is a separate concern and stays its own chunk: it is
// mounted only once the advanced fold has been opened, and it asks the backend
// for two records the moment it mounts.
const Cutover = lazy(() => import("./Cutover"));

const AGENTS: TakeoverAgent[] = ["claude", "codex", "opencode", "gemini"];
const MENU_AGENTS: TakeoverAgent[] = ["claude", "codex", "opencode"];

/** What a setup drawer manages: one built-in agent or one declared client. */
type SetupTarget =
  | { kind: "agent"; agent: TakeoverAgent }
  | { kind: "plugin"; client: PluginClientView };

/**
 * The in-flight key of one row.
 *
 * Native rows and declared rows share one `acting` slot so exactly one write
 * runs at a time while the rest of the page stays readable; the prefix keeps an
 * agent name from colliding with a plugin's contribution id.
 */
const agentRowKey = (agent: TakeoverAgent) => `agent:${agent}`;

/** The setup drawer's own key, or null when it is closed. */
function setupKey(target: SetupTarget | null): string | null {
  if (!target) return null;
  return target.kind === "agent" ? agentRowKey(target.agent) : declaredRowKey(target.client);
}

/** One declared state word in the reader's language; unknown words as sent. */
function declaredStateLabel(t: Translate, state: string): string {
  switch (state) {
    case "verified":
      return t("takeover.plugin_state.verified");
    case "adopted":
      return t("takeover.plugin_state.adopted");
    case "releasing":
      return t("takeover.plugin_state.releasing");
    case "released":
      return t("takeover.plugin_state.released");
    case "error":
      return t("takeover.plugin_state.error");
    default:
      return state;
  }
}

/** One declared state's band pill; an unknown state stays as sent. */
function declaredBandLabel(t: Translate, state: string): string {
  const band = declaredBand(state);
  return band.startsWith("takeover.band.") ? t(band as TKey) : band;
}

type Translate = (key: TKey, params?: Record<string, string | number>) => string;

/**
 * The backend's capability-source sentence, in the reader's language.
 *
 * A class is either a usage pool or one exact model, and the backend says
 * which in a long English sentence. The two shapes are matched by their
 * opening words; anything else (a new source this build does not know) is
 * shown as sent rather than guessed at.
 */
function capabilitySourceText(t: Translate, source: string): string {
  if (source.startsWith("configured enabled members") || source === "configured shared pool") {
    return t("client_setup.source.pool");
  }
  if (source.startsWith("configured exact provider/model")) return t("client_setup.source.exact");
  return source;
}

/**
 * A setup note, in the reader's language.
 *
 * Notes are backend sentences, some with a path or a variable name inside.
 * The known shapes are matched and re-stated with their captured value;
 * an unknown note stays exactly as the backend sent it, English included,
 * because dropping it would hide a warning.
 */
function noteText(t: Translate, note: string): string {
  if (note.startsWith("Gemini CLI must be reopened") || note.startsWith("Codex applies model_catalog_json")) {
    return t("client_setup.note.reopen");
  }
  const launchEnv = note.match(/^the Zroutery launch environment contains (\S+);/);
  if (launchEnv) return t("client_setup.note.launch_env", { name: launchEnv[1] });
  const nearer = note.match(/^(?:Gemini system settings at|the launch directory selects|trusted workspace settings at) (.+?)(?: may|;| can)/);
  if (nearer) return t("client_setup.note.nearer", { path: nearer[1] });
  if (note.startsWith("ANTHROPIC_MODEL in the client settings")) return t("client_setup.note.anthropic_model");
  if (note.startsWith("Exact model ids containing dots")) return t("client_setup.note.opencode_dots");
  if (note.startsWith("some shared context/output limits are unknown")) return t("client_setup.note.unknown_limits");
  return note;
}

/** The location fields need their full suffix. Keep opaque values bounded. */
function valueText(field: string, value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" && (
    /(?:^|[._])(?:path|model_catalog_json)$/i.test(field) ||
    (/(?:^|[._])base_?url$/i.test(field) && !/[?#@]/.test(value))
  )) return pathText(value);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 48 ? `${text.slice(0, 45)}…` : text;
}

/** Badge tone per state; the neutral default keeps unknown states visible. */
function stateTone(status: TakeoverStatus) {
  switch (status.state) {
    case "active":
      return "ok" as const;
    case "ready":
      return "standard" as const;
    case "conflict":
    case "error":
      return "danger" as const;
    case "degraded":
    case "available":
      return "warn" as const;
    default:
      return "neutral" as const;
  }
}

export default function Takeover({
  advanced = false,
  onAdvancedChange,
  snapshot,
  onNavigate,
}: {
  /** The cutover record's fold starts open, which is what a cutover link means. */
  advanced?: boolean;
  /** Told about every fold toggle; the shell keeps the addressable page in step. */
  onAdvancedChange?: (open: boolean) => void;
  /** The one configuration the prerequisite bar reads. */
  snapshot: Snapshot;
  /** The task door a prerequisite link opens (Settings, Models). */
  onNavigate: (page: Page) => void;
}) {
  const { t, plural, lang } = useI18n();
  const notify = useToast();

  const [views, setViews] = useState<TakeoverView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const viewsRef = useRef<TakeoverView[] | null>(null);
  const loadErrorRef = useRef<string | null>(null);
  // A per-row in-flight marker, not a page-wide lock: one client's adopt must
  // not freeze the other rows. Each button answers only for its own row; the
  // 3s poll still pauses while anything is in flight, which keeps a landing
  // response from being overwritten mid-action by a stale poll.
  const [acting, setActing] = useState<string | null>(null);
  const [declared, setDeclared] = useState<PluginClientView[]>([]);
  const [declaredError, setDeclaredError] = useState<string | null>(null);
  const declaredRef = useRef<PluginClientView[]>([]);
  const [confirmAgent, setConfirmAgent] = useState<TakeoverAgent | null>(null);
  const [confirmPlugin, setConfirmPlugin] = useState<PluginClientView | null>(null);
  const [setup, setSetup] = useState<ClientSetupOptions>({ default_class: null, standby: false });
  const [preview, setPreview] = useState<ClientSetupPreview | PluginClientPreview | null>(null);
  const [offeredModels, setOfferedModels] = useState<ClientSetupPreview["classes"]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const setupVersion = useRef(0);
  // The config path line, so the client prerequisite in the drawer can put it
  // in front of the reader (there is no open-in-file-manager command).
  const setupPathRef = useRef<HTMLParagraphElement | null>(null);
  // The native-menu sync lives in a per-client drawer now: the row is the one
  // place a client's actions live, so its menu sync opens from the row rather
  // than from a top form that made the reader pick the client all over again.
  // The drawer serves a declared client through the same flow; only the two
  // IPC calls differ.
  const [setupTarget, setSetupTarget] = useState<SetupTarget | null>(null);
  const openSetup = (target: SetupTarget) => {
    setupVersion.current += 1;
    setSetupTarget(target);
    setSetup({ default_class: null, standby: false });
    setPreview(null);
    setOfferedModels([]);
    setSetupError(null);
  };
  const closeSetup = () => {
    setupVersion.current += 1;
    setSetupTarget(null);
    setPreview(null);
    setPreviewing(false);
    setSetupError(null);
  };
  // The advanced fold, and whether its body was ever opened. The cutover
  // record mounts on the first open and stays mounted after, so folding it
  // again does not throw away a record read or a confirmation in progress.
  const [advancedOpen, setAdvancedOpen] = useState(advanced);
  const [cutoverMounted, setCutoverMounted] = useState(advanced);
  useEffect(() => {
    if (!advanced) return;
    setAdvancedOpen(true);
    setCutoverMounted(true);
  }, [advanced]);
  // The drawer previews itself. The preview call is read-only and cheap, and
  // the reference grammar (cc-switch, magpie) is one decision, not
  // preview-then-decide: the diff re-derives the moment the drawer opens and
  // whenever an option changes, instead of a mandatory "preview" button whose
  // result every option tweak silently invalidated. Each preview is
  // versioned; only the newest option set may land.
  useEffect(() => {
    if (!setupTarget) return;
    const version = ++setupVersion.current;
    setPreviewing(true);
    const timer = setTimeout(() => {
      const request = setupTarget.kind === "agent"
        ? api.clientSetupPreview(setupTarget.agent, setup)
        : api.pluginClientPreview(setupTarget.client.installation_id, setupTarget.client.contribution_id, setup);
      request
        .then((next) => {
          if (version !== setupVersion.current) return;
          setPreview(next);
          setOfferedModels(next.classes);
          setSetupError(null);
        })
        .catch((error) => {
          if (version !== setupVersion.current) return;
          setPreview(null);
          setSetupError(describeBackendError(t, errorText(error)));
        })
        .finally(() => {
          if (version === setupVersion.current) setPreviewing(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [setupTarget, setup, t]);
  const applySetup = async () => {
    const key = setupKey(setupTarget);
    if (!setupTarget || !preview || (key !== null && acting === key)) return;
    const target = setupTarget;
    const fingerprint = preview.proposal.fingerprint;
    const version = setupVersion.current;
    setActing(key);
    setSetupError(null);
    try {
      if (target.kind === "agent") {
        await api.clientSetupApply(target.agent, setup, fingerprint);
        if (version === setupVersion.current) closeSetup();
        notify("ok", `${t("client_setup.toast_applied", { agent: t(`takeover.agent.${target.agent}`) })} ${t(`takeover.restart.${target.agent}`)}`);
      } else {
        await api.pluginClientApply(target.client.installation_id, target.client.contribution_id, setup, fingerprint);
        if (version === setupVersion.current) closeSetup();
        notify("ok", `${t("takeover.plugin.toast_applied", { client: declaredClientName(lang, target.client.name) })} ${t("takeover.plugin.restart")}`);
      }
      await load();
      await loadDeclared();
    } catch (error) {
      if (version === setupVersion.current) setSetupError(describeBackendError(t, errorText(error)));
    }
    finally { setActing(null); }
  };
  // Per-agent release strategy, preselected to the safe default: a release
  // that hits a conflict keeps what the user changed unless they say otherwise.
  const [strategies, setStrategies] = useState<
    Record<string, ResolutionReport["strategy"]>
  >({});

  const load = useCallback(async (quiet = false) => {
    try {
      const next = await api.takeoverStatus();
      // Reorder to the page's fixed presentation order, whatever the backend
      // enumerated; an agent added server-side still shows up (appended).
      const order = new Map(AGENTS.map((agent, index) => [agent, index]));
      const sorted = [...next].sort((a, b) => (order.get(a.agent) ?? 99) - (order.get(b.agent) ?? 99));
      if (!sameContent(viewsRef.current, sorted)) {
        viewsRef.current = sorted;
        setViews(sorted);
      }
      if (loadErrorRef.current !== null) {
        loadErrorRef.current = null;
        setLoadError(null);
      }
    } catch (e) {
      if (quiet) return;
      notify("error", describeBackendError(t, errorText(e)));
      // The empty list is kept, but the failure is remembered as one. A page
      // that could not read the takeover record must not render as though
      // there were no external agents: "this build knows no external agent" and
      // "the call failed" are different facts, and only one of them is true.
      if (!sameContent(viewsRef.current, [])) {
        viewsRef.current = [];
        setViews([]);
      }
      const message = errorText(e);
      if (loadErrorRef.current !== message) {
        loadErrorRef.current = message;
        setLoadError(message);
      }
    }
  }, [notify, t]);

  /**
   * The declared clients, read on mount and after a declared write.
   *
   * Not part of the 3s poll: each row reads a client's config file from disk,
   * which is work a poll would repeat for nothing. A failure keeps the last
   * good rows and is remembered as one - a build without the plugin feature
   * has no such command, and the native rows are still the page's subject.
   */
  const loadDeclared = useCallback(async () => {
    try {
      const next = declaredClientsUnion(await api.pluginClients());
      if (!sameContent(declaredRef.current, next)) {
        declaredRef.current = next;
        setDeclared(next);
      }
      setDeclaredError((current) => (current === null ? current : null));
    } catch (error) {
      const message = errorText(error);
      setDeclaredError((current) => (current === message ? current : message));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadDeclared();
  }, [loadDeclared]);

  useEffect(() => {
    if (acting) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      await load(true);
      if (!cancelled) timer = setTimeout(refresh, 3000);
    };
    timer = setTimeout(refresh, 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load, acting]);

  /** Adopt in one step. The row's inline diff is the preview, and the
   * fingerprint guards the read→click gap; the reference projects confirm
   * only the destructive act (release), so adoption does not ask twice about
   * the same two fields. The toast carries the restart verb this client
   * needs — a written config is not yet an effect. */
  const adopt = async (agent: TakeoverAgent, fingerprint: string | null) => {
    setActing(agentRowKey(agent));
    try {
      await api.takeoverAdopt(agent, fingerprint);
      notify("ok", `${t("takeover.toast_adopted", { agent: t(`takeover.agent.${agent}`) })} ${t(`takeover.restart.${agent}`)}`);
      await load();
    } catch (e) {
      notify("error", describeBackendError(t, errorText(e)));
    } finally {
      setActing(null);
    }
  };

  /** Release after confirmation, then show what was decided, per field. */
  const release = async (agent: TakeoverAgent) => {
    const strategy = strategies[agent] ?? "keep_external";
    setActing(agentRowKey(agent));
    try {
      const view = await api.takeoverRelease(agent, strategy);
      const parts: string[] = [];
      if (view.report.kept_external.length > 0) {
        parts.push(t("takeover.report_kept", { n: view.report.kept_external.length }));
      }
      if (view.report.overwritten.length > 0) {
        parts.push(t("takeover.report_overwritten", { n: view.report.overwritten.length }));
      }
      if (view.report.skipped.length > 0) {
        parts.push(t("takeover.report_skipped", { n: view.report.skipped.length }));
      }
      notify("ok", [t("takeover.toast_released"), ...parts].join("\u00a0· "));
      await load();
    } catch (e) {
      notify("error", describeBackendError(t, errorText(e)));
    } finally {
      setActing(null);
    }
  };

  /** Release a declared client, then show what was decided, per field. */
  const releasePlugin = async (client: PluginClientView) => {
    const key = declaredRowKey(client);
    const strategy = strategies[key] ?? "keep_external";
    setActing(key);
    try {
      const view = await api.pluginClientRelease(client.plugin_id, client.contribution_id, strategy);
      const parts: string[] = [];
      if (view.report.kept_external.length > 0) {
        parts.push(t("takeover.report_kept", { n: view.report.kept_external.length }));
      }
      if (view.report.overwritten.length > 0) {
        parts.push(t("takeover.report_overwritten", { n: view.report.overwritten.length }));
      }
      if (view.report.skipped.length > 0) {
        parts.push(t("takeover.report_skipped", { n: view.report.skipped.length }));
      }
      notify("ok", [t("takeover.toast_released"), ...parts].join("\u00a0· "));
      await loadDeclared();
    } catch (e) {
      notify("error", describeBackendError(t, errorText(e)));
    } finally {
      setActing(null);
    }
  };

  /** Release is the one destructive act, so it is the one that confirms — and
   * the confirm carries the choice that used to be a bare unlabelled dropdown
   * on the row: what each field the client changed since should become. */
  const releaseRequest = (view: TakeoverView): ConfirmRequest => {
    const agentName = t(`takeover.agent.${view.agent}` as TKey);
    return {
      title: t("takeover.confirm_release_title", { agent: agentName }),
      body: (
        <>
          {view.status.state !== "error" && "config_path" in view.status && (
            <p className="confirm-path mono">{pathText(view.status.config_path)}</p>
          )}
          <p className="confirm-note">{t("takeover.confirm_release_body", { agent: agentName })}</p>
          <Segment<ResolutionReport["strategy"]>
            ariaLabel={t("takeover.strategy.label")}
            value={strategies[view.agent] ?? "keep_external"}
            onChange={(next) => setStrategies((current) => ({ ...current, [view.agent]: next }))}
            options={[
              { value: "keep_external", label: t("takeover.strategy.keep_external") },
              { value: "overwrite_with_managed", label: t("takeover.strategy.overwrite") },
              { value: "skip", label: t("takeover.strategy.skip") },
            ]}
          />
        </>
      ),
      confirmLabel: t("takeover.release"),
      danger: true,
      onConfirm: () => void release(view.agent),
    };
  };

  /** The declared client's release question; the strategy control and the
   * callback are rebuilt from the same current state as a native row's. */
  const pluginReleaseRequest = (client: PluginClientView): ConfirmRequest => {
    const key = declaredRowKey(client);
    const clientName = declaredClientName(lang, client.name);
    return {
      title: t("takeover.plugin.confirm_release_title", { client: clientName }),
      body: (
        <>
          {client.config_path !== "" && (
            <p className="confirm-path mono">{pathText(client.config_path)}</p>
          )}
          <p className="confirm-note">{t("takeover.plugin.confirm_release_body", { client: clientName })}</p>
          <Segment<ResolutionReport["strategy"]>
            ariaLabel={t("takeover.strategy.label")}
            value={strategies[key] ?? "keep_external"}
            onChange={(next) => setStrategies((current) => ({ ...current, [key]: next }))}
            options={[
              { value: "keep_external", label: t("takeover.strategy.keep_external") },
              { value: "overwrite_with_managed", label: t("takeover.strategy.overwrite") },
              { value: "skip", label: t("takeover.strategy.skip") },
            ]}
          />
        </>
      ),
      confirmLabel: t("takeover.release"),
      danger: true,
      onConfirm: () => void releasePlugin(client),
    };
  };

  const confirmView = views?.find((view) => view.agent === confirmAgent) ?? null;
  const confirmRequest = confirmPlugin
    ? pluginReleaseRequest(confirmPlugin)
    : confirmView
      ? releaseRequest(confirmView)
      : null;
  const activeSetupKey = setupKey(setupTarget);

  return (
    <>
      <Section title={t("takeover.section")} hint={t("takeover.section_hint")}>
        {/* The three conditions in every state, before the rows: the answer to
            "what is missing?" should not depend on a row being selected. */}
        <Prerequisites
          snapshot={snapshot}
          status={views?.map((view) => view.status) ?? null}
          context={advanced ? "cutover" : "setup"}
          onNavigate={onNavigate}
          onTarget={(target) => {
            if (target !== "client") return;
            const agent = views?.find((view) => MENU_AGENTS.includes(view.agent))?.agent;
            if (agent) openSetup({ kind: "agent", agent });
          }}
        />
        {loadError ? (
          <Failure>{t("takeover.load_failed", { err: loadError })}</Failure>
        ) : views === null ? (
          <Loading>{t("common.loading")}</Loading>
        ) : views.length === 0 && declared.length === 0 ? (
          declaredError ? (
            <Failure>{t("takeover.plugin.load_failed", { err: declaredError })}</Failure>
          ) : (
            <EmptyState title={t("takeover.none")} />
          )
        ) : (
          <>
            <div className="list">
              {views.map((view) => (
                <AgentRow
                  key={view.agent}
                  view={view}
                  snapshot={snapshot}
                  onNavigate={onNavigate}
                  acting={acting === agentRowKey(view.agent)}
                  onSetupMenu={MENU_AGENTS.includes(view.agent) ? () => openSetup({ kind: "agent", agent: view.agent }) : undefined}
                  onAdopt={(fingerprint) => void adopt(view.agent, fingerprint)}
                  onRelease={() => setConfirmAgent(view.agent)}
                  onRefresh={() => void load()}
                />
              ))}
              {declared.map((client) => (
                <PluginClientRow
                  key={declaredRowKey(client)}
                  client={client}
                  acting={acting === declaredRowKey(client)}
                  onOpenSetup={() => openSetup({ kind: "plugin", client })}
                  onRelease={() => setConfirmPlugin(client)}
                  onRefresh={() => void loadDeclared()}
                />
              ))}
            </div>
            {declaredError && (
              <Failure role="status">
                {t("takeover.plugin.load_failed", { err: declaredError })}
              </Failure>
            )}
          </>

        )}
      </Section>
      {/*
        The cutover record used to be a second tab beside takeover. It is the
        recovery detail behind the same subject, not a peer of it, so it is a
        fold at the foot of the page: closed it costs one line, open it holds
        the whole record. The body keeps `[data-panel="cutover"]` because the
        plan and record rows are addressed there by the harnesses.
      */}
      <div data-advanced="cutover">
        <Disclosure
          title={t("cutover.section")}
          open={advancedOpen}
          onOpenChange={(open) => {
            setAdvancedOpen(open);
            if (open) setCutoverMounted(true);
            onAdvancedChange?.(open);
          }}
        >
          <div data-panel="cutover">
            {cutoverMounted && (
              <Suspense fallback={<Loading>{t("common.loading")}</Loading>}>
                <Cutover />
              </Suspense>
            )}
          </div>
        </Disclosure>
      </div>
      {setupTarget && (
        <Drawer
          title={`${setupTarget.kind === "agent" ? t(`takeover.agent.${setupTarget.agent}`) : declaredClientName(lang, setupTarget.client.name)}\u00a0· ${t("takeover.setup_drawer")}`}
          onClose={closeSetup}
        >
          {/* The sync menu is a client task, not a configuration edit: it
              opens with no verdict inherited from any earlier surface. */}
          <SaveFeedbackReset />
          <p className="section-hint">{t("client_setup.hint")}</p>
          <Prerequisites
            snapshot={snapshot}
            status={setupTarget.kind === "agent" ? views?.find((view) => view.agent === setupTarget.agent)?.status ?? null : null}
            context="setup"
            onNavigate={onNavigate}
            onTarget={(target) => {
              if (target !== "client") return;
              const path = setupPathRef.current;
              if (!path) return;
              path.scrollIntoView({ block: "center" });
              path.focus();
              window.getSelection()?.selectAllChildren(path);
            }}
          />
          <div className="controls">
            <Field label={t("client_setup.default")}>
              <ModelPicker
                value={setup.default_class ?? "keep"}
                ariaLabel={t("client_setup.default")}
                disabled={acting === activeSetupKey}
                choices={[
                  { value: "keep", name: t("client_setup.keep") },
                  ...offeredModels.map(setupClassChoice),
                ]}
                onChange={(value) =>
                  setSetup({ ...setup, default_class: value === "keep" ? null : value })
                }
              />
            </Field>
          </div>
          <Toggle
            label={t("client_setup.standby")}
            checked={setup.standby}
            disabled={acting === activeSetupKey}
            onChange={(standby) => setSetup({ ...setup, standby })}
          />
          {setupError && <Failure>{setupError}</Failure>}
          {previewing && <p className="field-hint" role="status">{t("client_setup.previewing")}</p>}
          {preview && <>
            <p className="field-hint setup-paths" ref={setupPathRef} tabIndex={-1}>{pathText(preview.gateway_url)}<br />{pathText(preview.config_path)}</p>
            <div className="table-scroll">
              <table className="table">
                <caption className="table-caption">{t("client_setup.classes_caption")}</caption>
                <thead><tr>
                  <th scope="col">{t("client_setup.pool")}</th>
                  <th scope="col">{t("client_setup.id")}</th>
                  <th scope="col">{t("client_setup.evidence")}</th>
                </tr></thead>
                <tbody>{preview.classes.map((entry) => <tr key={entry.model}>
                  <td><ModelSummary choice={setupClassChoice(entry)} /></td>
                  <td className="mono">{entry.model}</td>
                  <td>{capabilitySourceText(t, entry.capability_source)}</td>
                </tr>)}</tbody>
              </table>
            </div>
            {"unavailable_classes" in preview && preview.unavailable_classes.length > 0 && (
              <p className="field-hint">{t("client_setup.unavailable", { ids: preview.unavailable_classes.join(", ") })}</p>
            )}
            {"notes" in preview && preview.notes.map((note) => <p className="field-hint" key={note}>{noteText(t, note)}</p>)}
            <Disclosure title={plural(preview.proposal.changes.length, "takeover.hint.ready")} defaultOpen>
              <ChangesTable rows={preview.proposal.changes} />
            </Disclosure>
          </>}
          {/* The sync's one press lives outside the preview block and simply
              waits, disabled, for the auto-preview to land — a control that
              appears only after a fetch would let the drawer's geometry
              depend on a request's latency, and read as nothing to press. */}
          <div className="controls">
            <Button
              disabled={!preview || previewing || acting === activeSetupKey}
              kind="primary"
              onClick={() => void applySetup()}
            >
              {acting === activeSetupKey ? t("takeover.working") : t("client_setup.apply")}
            </Button>
          </div>
        </Drawer>
      )}
      <ConfirmDialog
        request={confirmRequest}
        onClose={() => {
          setConfirmAgent(null);
          setConfirmPlugin(null);
        }}
      />
    </>
  );
}

/** One agent's whole reading, with the action its state allows.
 *
 * One action strip for every state — the sync button used to be spelled out
 * in three separate state branches and drifted copy-paste-wise. The button
 * set is derived from the state; `acting` locks only this row, so a
 * slow adopt on Codex does not freeze the other clients.
 */
function AgentRow({
  view,
  snapshot,
  onNavigate,
  acting,
  onAdopt,
  onRelease,
  onRefresh,
  onSetupMenu,
}: {
  view: TakeoverView;
  snapshot: Snapshot;
  onNavigate: (page: Page) => void;
  acting: boolean;
  onAdopt: (fingerprint: string | null) => void;
  onRelease: () => void;
  /** The way out of the dead ends: not_detected, error and available rows
   * had no action at all, and the only refresh was a hidden 3-second poll. */
  onRefresh: () => void;
  /** Present only for agents the native menu can be written to; the row is
   * the one place that client's actions live, takeover and menu alike. */
  onSetupMenu?: () => void;
}) {
  const { t, plural } = useI18n();
  const actionsId = useId();
  const status = view.status;
  const agentName = t(`takeover.agent.${view.agent}` as TKey);
  const stateLabel = t(`takeover.state.${status.state}` as TKey);
  // Every state with a path to show: where the managed config lives. For
  // not_detected the searched list replaces it — that list is the only thing
  // that lets the user fix the detection themselves.
  const paths =
    "config_path" in status
      ? [status.config_path]
      : status.state === "not_detected"
        ? status.searched
        : [];

  // A setup drawer is offered wherever the client is known: the available row
  // used to be excluded, which left the one state whose question is "what
  // now?" with no way to read its menu.
  const menuReachable =
    status.state !== "not_detected" &&
    status.state !== "error" &&
    status.state !== "unsupported";
  // Ready adopts with the previewed fingerprint; released and conflict
  // re-adopt without one (the backend recomputes). On conflict this is the
  // "apply again" pill the reference projects put on drifted state — the
  // way back to managed values that the row previously did not offer at all.
  const canAdopt =
    status.state === "ready" ||
    status.state === "released" ||
    status.state === "conflict";
  const canRelease = holdsOwnership(status);
  // Degraded is held too, and re-reading is exactly what it needs: the record
  // says the gateway cannot vouch for every reason yet.
  const canRefresh =
    status.state === "not_detected" ||
    status.state === "error" ||
    status.state === "available" ||
    status.state === "degraded";
  // Two actions stay on the row; the rest are one fold away. The row is a
  // shape, not a toolbar.
  const { visible, secondary } = visibleActions({
    adopt: canAdopt,
    release: canRelease,
    menu: Boolean(onSetupMenu && menuReachable),
    refresh: canRefresh,
  });
  // A decision state is the row's reason for existing; a healthy or empty one
  // is a line until the reader asks.
  const detailOpen =
    status.state === "ready" ||
    status.state === "conflict" ||
    status.state === "error";

  const action = (name: TakeoverAction) => {
    switch (name) {
      case "menu":
        return onSetupMenu && (
          <Button kind="ghost" disabled={acting} onClick={onSetupMenu}>
            {t("takeover.sync_menu")}
          </Button>
        );
      case "refresh":
        return (
          <Button kind="ghost" disabled={acting} onClick={onRefresh}>
            {status.state === "degraded" ? t("takeover.recheck") : t("takeover.refresh")}
          </Button>
        );
      case "adopt":
        return (
          <Button
            kind="primary"
            disabled={acting}
            onClick={() => onAdopt(status.state === "ready" ? status.proposal.fingerprint : null)}
          >
            {acting ? t("takeover.working") : status.state === "ready" ? t("takeover.adopt") : t("takeover.adopt_again")}
          </Button>
        );
      case "release":
        return (
          <Button kind="danger" disabled={acting} onClick={onRelease}>
            {acting ? t("takeover.working") : t("takeover.release")}
          </Button>
        );
    }
  };

  return (
    <div className="list-row" data-agent={view.agent} data-state={status.state}>
      <div className="row-main">
        <div className="row-title">
          <span className="mono">{agentName}</span>
          {/* The three-band pill is the row's shape; the exact state is in the fold. */}
          <Badge primary tone={stateTone(status)}>{t(takeoverBand(status.state))}</Badge>
        </div>
        {paths.map((path) => <span key={path} className="row-sub mono">{pathText(path)}</span>)}
        <Disclosure
          title={stateLabel}
          count={"generation" in status ? plural(status.generation, "takeover.generation") : undefined}
          defaultOpen={detailOpen}
        >
          <StatusDetail status={status} agentName={agentName} />
          {status.state === "available" && (
            // The same three conditions as the setup drawer, from the same
            // component: the row says what the drawer will say before it opens.
            <Prerequisites
              snapshot={snapshot}
              status={status}
              context="setup"
              onNavigate={onNavigate}
              onTarget={(target) => {
                if (target === "client") onSetupMenu?.();
              }}
            />
          )}
          {secondary.length > 0 && (
            <div
              className="field"
              role="group"
              aria-label={t("common.actions")}
            >
              <div className="controls">
                {secondary.map((name) => (
                  <Fragment key={name}>{action(name)}</Fragment>
                ))}
              </div>
            </div>
          )}
        </Disclosure>
      </div>
      {visible.length > 0 && (
        <div className="field" role="group" aria-labelledby={actionsId}>
          <span className="field-label" id={actionsId}>{t("takeover.actions", { agent: agentName })}</span>
          <div className="controls">
            {visible.map((name) => (
              <Fragment key={name}>{action(name)}</Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** One plugin-declared client's reading, with the action its state allows.
 *
 * The declared half of the page's union: it renders beside the built-in agent
 * rows with the same shape (band pill, path, fold, at most two actions) but
 * speaks in the declared client's own identity - plugin and contribution, not
 * a variant of the fixed agent enum.
 */
function PluginClientRow({
  client,
  acting,
  onOpenSetup,
  onRelease,
  onRefresh,
}: {
  client: PluginClientView;
  acting: boolean;
  onOpenSetup: () => void;
  onRelease: () => void;
  onRefresh: () => void;
}) {
  const { t, plural, lang } = useI18n();
  const actionsId = useId();
  const { state, reason } = declaredState(client);
  const name = declaredClientName(lang, client.name);
  const { visible, secondary } = visibleActions(declaredActions(client));
  const detailOpen = state === "error" || client.conflicts > 0;
  const stateLabel = declaredStateLabel(t, state);

  const action = (action: TakeoverAction) => {
    switch (action) {
      case "menu":
        return (
          <Button kind="ghost" disabled={acting} onClick={onOpenSetup}>
            {t("takeover.sync_menu")}
          </Button>
        );
      case "refresh":
        return (
          <Button kind="ghost" disabled={acting} onClick={onRefresh}>
            {t("takeover.refresh")}
          </Button>
        );
      case "adopt":
        // The declared adoption is the drawer: its preview is the diff the
        // user confirms, and the fingerprint travels from that preview.
        return (
          <Button kind="primary" disabled={acting} onClick={onOpenSetup}>
            {acting ? t("takeover.working") : t("takeover.adopt")}
          </Button>
        );
      case "release":
        return (
          <Button kind="danger" disabled={acting} onClick={onRelease}>
            {acting ? t("takeover.working") : t("takeover.release")}
          </Button>
        );
    }
  };

  return (
    <div className="list-row" data-plugin-client={declaredClientKey(client)} data-state={state}>
      <div className="row-main">
        <div className="row-title">
          <span className="mono">{name}</span>
          <Badge primary tone={declaredTone(state)}>{declaredBandLabel(t, state)}</Badge>
        </div>
        <span className="row-sub muted">
          {t("takeover.plugin.declared_by", { plugin: client.plugin_id })}
        </span>
        {client.config_path !== "" && (
          <span className="row-sub mono">{pathText(client.config_path)}</span>
        )}
        <Disclosure
          title={stateLabel}
          count={client.managed_fields.length > 0
            ? plural(client.managed_fields.length, "takeover.plugin.managed_fields")
            : undefined}
          defaultOpen={detailOpen}
        >
          {reason && <p className="row-sub warn-text">{reason}</p>}
          {!client.detected && <p className="row-sub">{t("takeover.plugin.not_detected")}</p>}
          {!client.plugin_present && (
            <p className="row-sub warn-text">{t("takeover.plugin.package_gone")}</p>
          )}
          {client.conflicts > 0 && (
            <p className="row-sub warn-text">
              {plural(client.conflicts, "takeover.plugin.conflicts")}
            </p>
          )}
          {client.managed_fields.length > 0 && (
            <ul className="row-sub mono">
              {client.managed_fields.map((field) => <li key={field}>{pathText(field)}</li>)}
            </ul>
          )}
          {secondary.length > 0 && (
            <div className="field" role="group" aria-label={t("common.actions")}>
              <div className="controls">
                {secondary.map((entry) => (
                  <Fragment key={entry}>{action(entry)}</Fragment>
                ))}
              </div>
            </div>
          )}
        </Disclosure>
      </div>
      {visible.length > 0 && (
        <div className="field" role="group" aria-labelledby={actionsId}>
          <span className="field-label" id={actionsId}>{t("takeover.actions", { agent: name })}</span>
          <div className="controls">
            {visible.map((entry) => (
              <Fragment key={entry}>{action(entry)}</Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Whether Zroutery currently holds this client's managed fields. */
function holdsOwnership(status: TakeoverStatus): boolean {
  return (
    status.state === "active" ||
    status.state === "degraded" ||
    status.state === "conflict"
  );
}

/** The state's own explanation, and its field-level detail where it has any. */
function StatusDetail({
  status,
  agentName,
}: {
  status: TakeoverStatus;
  agentName: string;
}) {
  const { t, plural } = useI18n();

  switch (status.state) {
    case "unsupported":
      // The only unsupported client is Gemini CLI, and the reason is the same
      // every time: its endpoint is an environment variable no manifest can
      // restore. Stated in the page's own words, not the backend's.
      return <p className="row-sub">{t("takeover.hint.unsupported")}</p>;

    case "not_detected":
      // The localized hint already states the finding in the page's own
      // words; the backend's raw English reason (e.g. "no OpenCode
      // configuration found") would repeat it verbatim after the
      // translation, so it rides only in the hover title.
      return (
        <p className="row-sub" title={status.reason}>
          {t("takeover.hint.not_detected", { agent: agentName })}
        </p>
      );

    case "available":
      return (
        <p className="row-sub">
          <KnownBlocker blocker={status.blocker} />
        </p>
      );

    case "ready":
      return (
        <>
          <p className="row-sub">{plural(status.proposal.changes.length, "takeover.hint.ready")}</p>
          <ChangesTable rows={status.proposal.changes} />
          <p className="row-sub muted">{t("takeover.confirm_inline", { agent: agentName })}</p>
        </>
      );

    case "active":
      return <p className="row-sub">{t("takeover.hint.active")}</p>;

    case "degraded":
      return (
        <>
          <p className="row-sub">{t("takeover.hint.degraded")}</p>
          {status.reasons.map((reason, index) => (
            <p key={index} className="row-sub warn-text">
              <KnownReason reason={reason} />
            </p>
          ))}
        </>
      );

    case "conflict":
      return (
        <>
          <p className="row-sub warn-text">{plural(status.conflicts.length, "takeover.hint.conflict")}</p>
          <ChangesTable conflict rows={status.conflicts.map(({ field_path, last_applied, current_external }) => ({
            field_path, current: current_external, managed: last_applied,
          }))} />
        </>
      );

    case "released":
      return <p className="row-sub">{t("takeover.hint.released")}</p>;

    case "error":
      // Through the same translation pass the degraded reasons take; only a
      // reason no rule knows falls back to the backend's own English.
      return <p className="row-sub warn-text"><KnownReason reason={status.reason} /></p>;

    default:
      return null;
  }
}

/** The two blockers Zroutery itself can be in, in the page's own words. */
function KnownBlocker({ blocker }: { blocker: string }) {
  const { t } = useI18n();
  if (/token/i.test(blocker)) return <>{t("takeover.blocker.no_token")}</>;
  if (/model classes|tier/i.test(blocker)) return <>{t("takeover.blocker.no_classes")}</>;
  return <>{blocker}</>;
}

/** The two honest reasons a held takeover is not `active`, translated. */
function KnownReason({ reason }: { reason: string }) {
  const { t } = useI18n();
  if (/not been verified|no request from this client/i.test(reason)) return <>{t("takeover.reason.unverified")}</>;
  if (/token has changed/i.test(reason)) return <>{t("takeover.reason.token_changed")}</>;
  return <>{reason}</>;
}

/** A single comparison for the client row, sync preview and conflict view. */
function ChangesTable({ rows, conflict = false }: { rows: ProposedChange[]; conflict?: boolean }) {
  const { t } = useI18n();
  const current = t("takeover.table.current");
  const managed = t(conflict ? "takeover.table.managed" : "takeover.table.next");
  return (
    <div className="table-scroll field-diff">
      <table className="table">
        <thead><tr>
          <th scope="col">{t("takeover.table.field")}</th>
          <th scope="col">{current}</th>
          <th scope="col">{managed}</th>
        </tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.field_path}>
              <th scope="row" className="mono">{pathText(row.field_path)}</th>
              <td className={conflict ? "warn-text" : "muted"}>
                <span className="field-label" aria-hidden>{current}</span>
                <span className="mono">{valueText(row.field_path, row.current)}</span>
              </td>
              <td>
                <span className="field-label" aria-hidden>{managed}</span>
                <span className="mono">{valueText(row.field_path, row.managed)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
