/**
 * What the learned model is doing, mirroring `zroutery_core::ml::MlStatus`.
 *
 * Deliberately shallow about quality: this document reports what is installed
 * and what has been counted, not whether the model is any good. That claim
 * lives in a promotion decision, and a dashboard that implied otherwise would
 * be the exact confusion the ML boundary exists to prevent.
 */
export type PromotionVerdict = "promoted" | "rejected" | "blocked";

export interface PromotedModelStatus {
  model_id: string;
  commit_id: string;
  verdict: PromotionVerdict;
  dataset_fingerprint: string;
  fitted_partition_fingerprint: string;
  gate_config_identity: string;
  required_baseline: string;
  paired_requests: number;
  holdout_loss: number;
  promoted_at: number;
}

export interface PromotionHistoryEntry {
  action: "promote" | "rollback";
  commit_id: string;
  gate_identity: string;
  verdict: PromotionVerdict;
  at: number;
  note: string;
}

export interface BlindCandidate {
  /** The exposed model id, the key the router records outcomes under. */
  model_id: string;
  /** The provider that would serve it. */
  provider_id: string;
}

export interface MlStatus {
  routing_enabled: boolean;
  durable_state: boolean;
  traces_open: boolean;
  model_store_open: boolean;
  active: PromotedModelStatus | null;
  active_decision: PromotionDecision | null;
  history: PromotionHistoryEntry[];
  routing: {
    rankings: number;
    fallbacks: number;
    /** Deliberate alternatives tried with a model attached. */
    explorations: number;
    /**
     * Deliberate alternatives tried with *no* model attached, purely to gather
     * evidence about a candidate the current plan never reached.
     *
     * Counted apart from `explorations` because they are different claims. One is
     * the model choosing to try something else; the other is the router admitting
     * it knows nothing and going to find out. Showing them as one number would
     * let the second be read as the first.
     */
    blind_explorations: number;
    attached: boolean;
  };
  exploration_probability: number;
  exploration_seed: number;
  /**
   * Configured candidates the router holds no evidence about.
   *
   * `exploration_probability` ships at 0, and exploration returns `Exploit` at
   * zero before it draws, so a candidate the deterministic plan never picks can
   * never be reached. Adding a provider then looks like adding a capability and
   * is in fact inert, which is why this is reported rather than left for the
   * reader to derive from the probability above.
   */
  blind_candidates: BlindCandidate[];
  dataset: {
    ingested: number;
    samples: number;
    no_decision_time_input: number;
    rejected: number;
    evicted_by_count: number;
    evicted_by_age: number;
    faults: number;
  };
  traces: {
    appended: number;
    nothing: number;
    refused: number;
    io_errors: number;
  } | null;
  shadow: { enabled: boolean; decisions_recorded: number; faults: number };
  read_at: number;
}

/** One named gate criterion, with the number it was decided on. */
export interface PromotionCriterion {
  name: string;
  held: boolean;
  measured: number | null;
  threshold: number | null;
  reason: string;
}

export interface PromotionDecision {
  verdict: PromotionVerdict;
  candidate_commit: string;
  model_id: string;
  learning_event_count: number;
  dataset_fingerprint: string;
  fitted_partition_fingerprint: string;
  holdout_loss: number;
  gate_config_identity: string;
  criteria: PromotionCriterion[];
  baseline: string;
  paired_requests: number;
  decided_at: number;
  revision: string | null;
}

/** Why a shadow record contributed nothing to the quality measurement. */
export type ShadowGap =
  | "alternative_unmeasured"
  | "agreement"
  | "no_alternative"
  | "no_candidates";

/**
 * What the serving model would have done with the traffic already served.
 *
 * Mirrors `zroutery_core::ml::ShadowAnalysis`. The `Option`-valued means are the
 * point: a body with nothing measured reports `null` rather than zero, because a
 * zero improvement and an unmeasured one are different facts and averaging them
 * together is how a dashboard ends up claiming a model is worth exactly nothing
 * on the strength of never having been tested.
 */
export interface ShadowAnalysis {
  dataset_fingerprint: string;
  records: number;
  decision_records: number;
  prediction_only_records: number;
  agreements: number;
  disagreements: number;
  disagreements_measured: number;
  /** 0.0 to 1.0. */
  agreement_rate: number;
  measured_alternative_rate: number;
  alternative_selections: Record<string, number>;
  mean_estimated_utility_delta: number | null;
  mean_observed_utility_delta: number | null;
  mean_regret: number | null;
  harmful_alternatives: number;
  helpful_alternatives: number;
  gaps: Record<ShadowGap, number>;
  produced_at: number;
}

/**
 * The result of asking for a replay.
 *
 * `analysis` and `reason` are separate on purpose: "no model is attached" and
 * "the model disagreed with production on nothing" are different answers, and an
 * operator who reads one as the other draws the wrong conclusion from both.
 */
export interface ShadowAnalysisStatus {
  /** The bound that was applied, not a claim about all the history there is. */
  traces_read: number;
  commit_id: string | null;
  reason: string | null;
  analysis: ShadowAnalysis | null;
}

/**
 * What one promotion round decided, mirroring
 * `zroutery_core::ml::status::PromotionRoundStatus`.
 *
 * The states are kept apart rather than collapsed, because each answers a
 * different question:
 *
 * * `decision` set — the gate judged a candidate;
 * * `reason` set with no decision — no round could be run, and the reason says
 *   which precondition was missing;
 * * `installed` set — a model is serving as a result of this round.
 *
 * `installed` is deliberately not implied by an authorising decision. Judging a
 * model and installing it are separate acts, and the endpoint takes
 * `install: false` by default for exactly that reason.
 */
export interface MlPromotionRoundStatus {
  /** Traces the round read. */
  traces_read: number;
  candidate_commit: string | null;
  decision: PromotionDecision | null;
  /** What the candidate would have done with the same traffic. */
  analysis: ShadowAnalysis | null;
  /**
   * How often the learned policy named each candidate.
   *
   * A ranking that named one candidate on every request has not learned a
   * ranking, whatever the gate said, so this is the number from the round worth
   * having at a glance.
   */
  policy_choices: Record<string, number>;
  installed: string | null;
  reload: ReloadOutcome;
  reason: string | null;
  /** A fault that did not prevent the round from being reported. */
  error: string | null;
}

/** The round's verdict, and the status it left behind. */
export interface MlPromotionRound {
  round: MlPromotionRoundStatus;
  status: MlStatus;
}

/**
 * How much durable history exists, without reading it into memory.
 *
 * `records` is `null` when the log could not be counted, which is a different
 * answer from zero records: a zero renders as "nothing collected" and a null
 * renders as "could not tell", and conflating them is how an operator reads a
 * permission fault as an empty install.
 */
export interface MlTraceInfo {
  records: number | null;
  bytes_on_disk: number;
  path: string | null;
  counters: MlStatus["traces"];
  error: string | null;
}

/**
 * What discarding the durable history removed.
 *
 * `cleared: false` with no error is a real answer rather than a failure:
 * deleting an empty log did what was asked.
 */
export interface MlTraceClear {
  cleared: boolean;
  removed_bytes: number;
  error: string | null;
}

/** What re-reading the durable pointer did, and the status that resulted. */
export interface MlRollback {
  outcome: ReloadOutcome;
  status: MlStatus;
}

export interface ReloadOutcome {
  attached: boolean;
  commit_id: string | null;
  error: string | null;
}
