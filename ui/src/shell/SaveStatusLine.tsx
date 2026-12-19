/** The page-level save truth beside the main bar title. */
import { useI18n } from "../i18n";
import { saveStatusLabel } from "../saveFeedback";
import { useSaveStatus } from "../saveQueue";

export function SaveStatusLine() {
  const { t } = useI18n();
  const status = useSaveStatus();
  const label = saveStatusLabel(status, t);
  if (label === null) return null;
  return (
    <span
      className={`field-hint truncate${status.phase === "error" ? " field-hint-danger" : ""}`}
      role="status"
    >
      {label}
    </span>
  );
}
