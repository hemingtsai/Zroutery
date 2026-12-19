/**
 * One model, presented the same way wherever it is offered.
 *
 * Five places choose a model today and each used to answer a different subset
 * of the same six questions: who serves it (供应商), what it is called
 * (显示名), how much it can read (上下文窗口), what it can do (能力), which
 * effort levels it accepts, and which protocol the upstream is spoken in
 * (上游协议). The answers lived in five different shapes, so the same model
 * read differently depending on the page.
 *
 * This module is the one shape. A caller maps its own data into `ModelChoice`
 * and renders `ModelSummary` (in a row or a table) or `ModelPicker` (in a
 * select); nothing here reads a snapshot, a catalogue or a preview. The data
 * source stays the caller's business - the takeover drawer in particular keeps
 * feeding the backend's aggregated tier intersection, which this file never
 * recomputes.
 */
import type { ReactNode } from "react";
import type { ModelCapabilities } from "../api";
import { contextText } from "../api";
import { Select } from "./select";

/** Everything a place may know about one model. Unset fields are unknown. */
export interface ModelChoice {
  /** What `onChange` reports for this entry. */
  value: string;
  /** 供应商: the provider (or pool) that serves the model. */
  provider?: string | null;
  /** 显示名: the name a reader recognizes. */
  name: string;
  /** 上下文窗口, in tokens. */
  contextWindow?: number | null;
  /** 能力: the capability flags the model declares. */
  capabilities?: ModelCapabilities | null;
  /** effort: reasoning-effort levels, in picker order. */
  effortLevels?: readonly string[];
  /** 上游协议: the protocol the upstream is spoken in. */
  protocol?: string | null;
  /** Caller-owned marks beside the name (free, added, decision, unconfigured). */
  badges?: ReactNode;
}

/** Capability flags in one fixed order, so two places never disagree. */
const CAPABILITY_ORDER = [
  "vision",
  "tools",
  "thinking",
  "structured_output",
  "audio",
  "video",
  "files",
] as const;

/** The capability keys a model declares, in that fixed order. */
export function capabilityNames(
  capabilities: ModelCapabilities | null | undefined,
): string[] {
  if (!capabilities) return [];
  return CAPABILITY_ORDER.filter((key) => capabilities[key]);
}

/**
 * The six fields as plain values.
 *
 * Every place maps through this one function, so "the same model shows the
 * same fields" is checked against a single answer rather than five renderings.
 */
export function modelChoiceFields(choice: ModelChoice) {
  return {
    provider: choice.provider ?? null,
    name: choice.name,
    contextWindow: choice.contextWindow ?? null,
    capabilities: capabilityNames(choice.capabilities),
    effortLevels: [...(choice.effortLevels ?? [])],
    protocol: choice.protocol ?? null,
  };
}

/** One model entry: name and marks, then the known facts in a fixed order. */
export function ModelSummary({ choice }: { choice: ModelChoice }) {
  const fields = modelChoiceFields(choice);
  const facts = [
    fields.provider,
    fields.contextWindow !== null ? contextText(fields.contextWindow) : null,
    fields.effortLevels.length ? fields.effortLevels.join(" / ") : null,
    fields.protocol,
  ].filter((fact): fact is string => Boolean(fact));
  return (
    <span className="model-choice">
      <span className="model-choice-name">
        <span className="truncate">{fields.name}</span>
        {choice.badges}
      </span>
      {facts.length > 0 && <span className="model-choice-facts">{facts.join(" · ")}</span>}
      {fields.capabilities.length > 0 && (
        <span className="model-choice-facts mono">
          {fields.capabilities.join(" · ")}
        </span>
      )}
    </span>
  );
}

/**
 * A select over model choices.
 *
 * The menu item carries the whole entry; the closed trigger carries the name
 * alone, because the trigger is one fixed-height line and the entry is not.
 */
export function ModelPicker<T extends string = string>({
  value,
  onChange,
  choices,
  ariaLabel,
  placeholder,
  disabled,
  wide,
}: {
  value: T | null;
  onChange: (value: T) => void;
  choices: ModelChoice[];
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  wide?: boolean;
}) {
  const selected = choices.find((choice) => choice.value === value);
  return (
    <Select<T>
      value={value}
      onChange={onChange}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
      disabled={disabled}
      wide={wide}
      triggerLabel={selected ? <span className="truncate">{selected.name}</span> : undefined}
      options={choices.map((choice) => ({
        value: choice.value as T,
        label: <ModelSummary choice={choice} />,
      }))}
    />
  );
}
