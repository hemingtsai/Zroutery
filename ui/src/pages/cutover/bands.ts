/**
 * The three bands a cutover record collapses its seven states into.
 *
 * The record row used to lead with the raw state name and a paragraph; the
 * band answers what the reader needs first - nothing ran, a run was cut off,
 * or a run ended - and the exact state stays in the row's own fold. The
 * `interrupted` flag is the backend's, not inferred from the state: the record
 * is the authority on whether a run was cut off, and the UI only reads it.
 */
import type { MigrationStateName } from "../../api";

export type CutoverBand = "detected" | "interrupted" | "done";

/**
 * One record's band.
 *
 * `detected` means nothing ran. `completed` and `rolled_back` ended. The
 * remaining states mean work started; whether it was cut off is exactly the
 * backend's `interrupted` field, so a failed run that ended normally is not
 * reported as interrupted.
 */
export function cutoverBand(
  state: MigrationStateName,
  interrupted: boolean,
): CutoverBand {
  if (state === "detected") return "detected";
  if (state === "completed" || state === "rolled_back") return "done";
  return interrupted ? "interrupted" : "done";
}
