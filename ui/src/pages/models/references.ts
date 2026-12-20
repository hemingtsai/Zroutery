/**
 * What names a model from outside its own entry, and how those references are
 * dropped when the entry goes.
 *
 * The Auto Mode pool names a model by its exposed id *or* one of its aliases,
 * and the vision fallback names one by id. Both are references a deletion used
 * to leave dangling: a stale candidate blocked every save until it was hunted
 * down by hand, and a stale vision model silently degraded the image path to
 * the placeholder. The confirmation a reader answers and the cleanup the save
 * performs both read this file, so the list shown cannot disagree with what is
 * removed.
 */
import type { AppConfig, ClassifierCandidate, ModelRow } from "../../api";

/** Every name a model answers to: its exposed id and its aliases. */
export function namesOf(row: ModelRow): string[] {
  return [row.id, ...row.model.aliases];
}

/** The references outside a model entry that name one of a set of models. */
export interface ModelReferences {
  /** Auto Mode pool entries naming an affected model, in stored order. */
  autoMode: ClassifierCandidate[];
  /** The vision fallback's model name when it names an affected model. */
  vision: string | null;
}

/**
 * Everything outside the model entries that names one of `names`.
 *
 * `names` is a set of the names a model answers to (see `namesOf`), not just
 * exposed ids: a pool candidate may name an alias, and a confirmation that
 * listed only the id would promise a clean delete and leave that candidate
 * behind.
 */
export function referencesTo(
  config: AppConfig,
  names: ReadonlySet<string>,
): ModelReferences {
  return {
    autoMode: config.classifier.candidates.filter((candidate) =>
      names.has(candidate.model),
    ),
    vision:
      config.vision.model !== null && names.has(config.vision.model)
        ? config.vision.model
        : null,
  };
}

/**
 * Drop every reference to the names being deleted.
 *
 * Mutates the config it is given (a clone the caller already owns), exactly as
 * the single-model removal always did. `gone` is the deleted models' names: an
 * exposed id plus every alias.
 */
export function detachModelReferences(
  config: AppConfig,
  gone: readonly string[],
): void {
  const names = new Set(gone);
  config.classifier.candidates = config.classifier.candidates.filter(
    (candidate) => !names.has(candidate.model),
  );
  if (config.vision.model !== null && names.has(config.vision.model)) {
    config.vision.model = null;
  }
}
