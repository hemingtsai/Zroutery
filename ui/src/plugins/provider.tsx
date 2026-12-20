import { useEffect, useState } from "react";
import { api, errorText, type Snapshot, type PluginInstallation } from "../api";
import { Button, Drawer, Failure, Section, Select, ConfirmDialog, type ConfirmRequest } from "../components";
import { describeBackendError, useI18n } from "../i18n";
import { useSaveStatus, type SaveStatus } from "../saveQueue";

export function PluginProviderPicker({ run }: { run: (task: () => Promise<Snapshot>) => Promise<boolean> }) {
  const { t, lang } = useI18n();
  const [installed, setInstalled] = useState<PluginInstallation[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { let active = true; void api.plugins().then((rows) => { if (active) setInstalled(rows.filter((p) => p.enabled)); }).catch((e) => { if (active) setError(errorText(e)); }); return () => { active = false; }; }, []);
  const locale = lang === "zh" ? "zh-CN" : lang;
  const options = installed.flatMap((plugin) => (plugin.manifest.contributions.providers ?? []).map((provider) => ({
    value: `${plugin.installation_id}/${provider.id}`, label: `${provider.name[locale]} · ${plugin.manifest.name[locale]}`,
  })));
  if (!options.length) return null;
  return <Section title={t("plugins.provider_add")} hint={t("plugins.provider_static")}>
    <div className="controls"><Select ariaLabel={t("plugins.provider_add")} value={selected || options[0].value} options={options} onChange={setSelected} />
      <Button disabled={busy} onClick={async () => {
        const [installation, contribution] = (selected || options[0].value).split("/");
        const label = options.find((o) => o.value === (selected || options[0].value))!.label;
        setBusy(true);
        try { await run(() => api.instantiatePluginProvider(installation, contribution, label)); }
        finally { setBusy(false); }
      }}>{t("plugins.provider_create")}</Button></div>
    {error && <Failure>{error}</Failure>}
  </Section>;
}

/** One credential slot's last write, recorded beside the slot that made it. */
export type CredentialAttempt =
  | { slot: string; phase: "saving" }
  | { slot: string; phase: "failed"; message?: string };

/**
 * What one credential slot says under itself about its last write.
 *
 * The save queue already owns the verdict, so this borrows it instead of
 * keeping a second one: an in-flight write is "saving", and a failure carries
 * either the cause the slot caught or - when the write was dropped behind
 * another failed save and never ran - the queue's own message. A "saved"
 * stamp is deliberately not repeated per slot: the drawer's foot speaks it
 * once, and a slot that merely stayed mounted must not wear it.
 */
export function credentialFeedback(
  attempt: CredentialAttempt | null,
  status: SaveStatus,
): { slot: string; saving: boolean; error: string | null } | null {
  if (!attempt) return null;
  if (attempt.phase === "saving") return { slot: attempt.slot, saving: true, error: null };
  return {
    slot: attempt.slot,
    saving: false,
    error: attempt.message ?? (status.phase === "error" ? status.message : null),
  };
}

/**
 * One credential slot: the secret field and its two writes.
 *
 * The feedback is passed in rather than read from the queue here because it
 * is about this slot's attempt, not about the drawer at large; the drawer
 * owns the attempt and this only draws it.
 */
export function CredentialSlot({
  name, draft, feedback, onDraft, onSave, onClear,
}: {
  name: string;
  draft: string;
  feedback: { saving: boolean; error: string | null } | null;
  onDraft: (value: string) => void;
  onSave: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  const saving = feedback?.saving ?? false;
  return <div className="plugin-stack">
    <label className="field">{name}<input
      type="password"
      autoComplete="off"
      value={draft}
      disabled={saving}
      onChange={(e) => onDraft(e.currentTarget.value)}
    /></label>
    <div className="plugin-manager-actions">
      <Button disabled={saving || !draft.trim()} onClick={onSave}>{t("providers.save_key")}</Button>
      <Button kind="danger" disabled={saving} onClick={onClear}>{t("plugins.clear_slot")}</Button>
    </div>
    {saving && <p className="field-hint" role="status">{t("drawer.saving")}</p>}
    {feedback?.error && <Failure>{feedback.error}</Failure>}
  </div>;
}

export function PluginProviderDrawer({ id, installationId, contributionId, name, snapshot, run, onClose }: {
  id: string; installationId: string; contributionId: string; name: string; snapshot: Snapshot;
  run: (task: () => Promise<Snapshot>) => Promise<boolean>; onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const locale = lang === "zh" ? "zh-CN" : lang;
  const [plugin, setPlugin] = useState<PluginInstallation | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [attempt, setAttempt] = useState<CredentialAttempt | null>(null);
  const saveStatus = useSaveStatus();
  useEffect(() => { let active = true; void api.plugins().then((rows) => { if (active) setPlugin(rows.find((p) => p.installation_id === installationId) ?? null); }).catch((e) => { if (active) setError(errorText(e)); }); return () => { active = false; }; }, [installationId]);
  const descriptor = plugin?.manifest.contributions.providers?.find((p) => p.id === contributionId);
  const feedback = credentialFeedback(attempt, saveStatus);

  /**
   * Run one credential write and keep its outcome beside the slot.
   *
   * The cause is captured inside the task before it is rethrown, so the queue
   * still owns ordering and the shared failure banner while the slot can say
   * what actually went wrong; a write dropped behind another failure never
   * ran, and reads the queue's message instead (`credentialFeedback`).
   */
  const writeCredential = async (slot: string, task: () => Promise<Snapshot>) => {
    let cause: unknown;
    setAttempt({ slot, phase: "saving" });
    const ok = await run(() => task().catch((failure) => { cause = failure; throw failure; }));
    setAttempt(ok ? null : {
      slot,
      phase: "failed",
      message: cause === undefined ? undefined : describeBackendError(t, errorText(cause)),
    });
    return ok;
  };

  const storeCredential = async (slot: string) => {
    const revision = snapshot.config.__config_revision;
    const value = drafts[slot]?.trim();
    if (!revision || !value) return;
    const ok = await writeCredential(slot, () => api.storePluginCredential(id, slot, value, revision));
    // The draft is the only copy of the secret: clear it once the store has
    // accepted it, never when the write may still fail.
    if (ok) setDrafts((current) => ({ ...current, [slot]: "" }));
  };

  const clearCredential = async (slot: string) => {
    const revision = snapshot.config.__config_revision;
    if (!revision) return;
    await writeCredential(slot, () => api.clearPluginCredential(id, slot, revision));
  };

  return <Drawer title={name} onClose={onClose}>
    <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    <p>{t("plugins.provider_static")}</p>
    {error && <Failure>{error}</Failure>}
    {descriptor?.operations.map((operation) => <div className="kv-row" key={operation.id}><code>{operation.service.id}</code><span className="kv-val mono">{operation.base_url}</span></div>)}
    <div data-host-security="true" className="plugin-stack">
      {descriptor?.credentials.filter((slot) => slot.scope === "provider_instance").map((slot) => <CredentialSlot
        key={slot.id}
        name={slot.name[locale]}
        draft={drafts[slot.id] ?? ""}
        feedback={feedback?.slot === slot.id ? feedback : null}
        onDraft={(value) => setDrafts((current) => ({ ...current, [slot.id]: value }))}
        onSave={() => void storeCredential(slot.id)}
        onClear={() => setConfirm({ title: t("plugins.clear_slot"), body: `${name} · ${slot.name[locale]}`, danger: true,
          onConfirm: () => void clearCredential(slot.id) })}
      />)}
    </div>
    {descriptor?.credentials.some((slot) => slot.scope === "account") && <p>{t("plugins.account_unavailable")}</p>}
    <Button onClick={() => void run(() => api.setProviderEnabled(id, !(snapshot.config.providers.find((p) => p.id === id)?.enabled ?? false)))}>{snapshot.config.providers.find((p) => p.id === id)?.enabled ? t("plugins.disable") : t("plugins.enable")}</Button>
  </Drawer>;
}
