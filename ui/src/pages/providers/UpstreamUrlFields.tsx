import { useRef, useState } from "react";
import type { Provider, ProviderKind, ProviderUpstreamUrls } from "../../api";
import { commitInputKeys, Disclosure, Field, Segment } from "../../components";
import { useI18n } from "../../i18n";
import { decisionUrl, defaultBaseUrl } from "./kindMeta";
import { activeProtocol, protocols, requestUrl, validUpstreamUrl, type Protocol, type UrlField } from "./upstreamUrls";

type Props = {
  kind: ProviderKind;
  baseUrl: string;
  urls?: ProviderUpstreamUrls;
  surface: Provider["api_surface"];
  onSurface: (surface: Provider["api_surface"]) => void;
} & (
  | { onDraft: (field: UrlField, value: string) => void; onAdd: () => void }
  | { onCommit: (field: UrlField, value: string) => Promise<boolean> | void; decisionPath: string }
);

/** Adding owns the entire draft. In the drawer, each valid field commits on
 * Enter or blur and only a successful save retires that particular draft. */
export function UpstreamUrlFields(props: Props) {
  const { t } = useI18n();
  const { kind, surface, baseUrl, urls } = props;
  const [edits, setEdits] = useState<Partial<Record<UrlField, string>>>({});
  const pending = useRef<Partial<Record<UrlField, { url: string }>>>({});
  const adding = "onDraft" in props;
  const active = activeProtocol(kind, surface);
  const saved = (key: UrlField) => key === "base_url" ? baseUrl : urls?.[key] ?? "";
  const draft = (key: UrlField) => edits[key] ?? saved(key);
  const fallback = adding ? defaultBaseUrl(kind) : "";
  const base = draft("base_url").trim() || fallback;
  const preview = (key: Protocol) => requestUrl(draft(key).trim() || base, key);
  const endpoint = active ? preview(active) : validUpstreamUrl(base)
    ? decisionUrl(base, adding ? "/v1/systemone" : props.decisionPath) : "";

  function field(key: UrlField, label: string, hint: string) {
    const value = draft(key);
    const url = value.trim();
    const invalid = url ? !validUpstreamUrl(url) : key === "base_url" && !adding;
    const restore = () => setEdits((current) => {
      if (current[key] !== value) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    return (
      <UrlInput
        key={key}
        label={label}
        value={value}
        placeholder={key === "base_url" ? fallback : t("providers.url_inherit")}
        invalid={invalid}
        hint={invalid ? t("providers.url_invalid") : hint}
        onChange={(raw) => adding ? props.onDraft(key, raw) : setEdits((current) => ({ ...current, [key]: raw }))}
        onAdd={adding ? props.onAdd : undefined}
        dirty={!adding && value !== saved(key)}
        restore={restore}
        commit={async () => {
          if (adding || invalid || edits[key] === undefined) return;
          // Clearing a just-submitted override can equal the old snapshot.
          // Compare with the queued value until that write has settled.
          const previous = pending.current[key];
          if (previous?.url === url) return;
          if (!previous && url === saved(key)) return restore();
          const write = { url };
          pending.current[key] = write;
          const ok = await props.onCommit(key, url);
          if (pending.current[key] !== write) return;
          delete pending.current[key];
          if (ok) restore();
        }}
      />
    );
  }

  return (
    <div style={{ overflowWrap: "anywhere" }}>
      {active && kind !== "anthropic" && (
        <Field label={t("providers.api_surface")} hint={t("providers.api_surface_hint")}>
          <Segment
            ariaLabel={t("providers.api_surface")}
            value={surface ?? "chat"}
            onChange={props.onSurface}
            options={[
              { value: "chat", label: t("providers.surface_chat") },
              { value: "responses", label: t("providers.surface_responses") },
            ]}
          />
        </Field>
      )}
      <div className="controls">
        {field("base_url", t("field.base_url"), active ? t("field.base_url_hint") : "")}
      </div>
      {endpoint && <div className="field-hint">{t("providers.url_request")} · <span className="mono">{endpoint}</span></div>}
      {active && (
        <Disclosure title={t("providers.protocol_urls")} defaultOpen={Boolean(urls)}>
          <div className="section">
            <p className="section-hint">{t("providers.url_hint")}</p>
            {protocols.map(({ key, name }) => {
              const status = draft(key).trim() ? t("providers.url_override") : t("providers.url_inherit");
              const hint = [key === active && t("providers.url_active"), status, preview(key)].filter(Boolean).join(" · ");
              return <div key={key} className="controls">{field(key, name, hint)}</div>;
            })}
          </div>
        </Disclosure>
      )}
    </div>
  );
}

function UrlInput({ label, value, placeholder, invalid, hint, onChange, onAdd, dirty, restore, commit }: {
  label: string;
  value: string;
  placeholder: string;
  invalid: boolean;
  hint: string;
  onChange: (raw: string) => void;
  onAdd?: () => void;
  dirty: boolean;
  restore: () => void;
  commit: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const skipNextBlur = useRef(false);
  const keys = commitInputKeys({ dirty, restore, commit, blur: () => ref.current?.blur(), skipNextBlur });
  return (
    <Field label={label} hint={hint} danger={invalid} wide>
      <input
        ref={ref}
        type="text"
        inputMode="url"
        spellCheck={false}
        autoComplete="off"
        aria-invalid={invalid}
        className={invalid ? "input-error" : undefined}
        data-commit-dirty={dirty ? "" : undefined}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onFocus={keys.onFocus}
        onBlur={keys.onBlur}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (onAdd && event.key === "Enter") onAdd();
          else keys.onKeyDown(event);
        }}
      />
    </Field>
  );
}
