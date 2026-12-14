/**
 * One figure of the KPI row: a small muted label over a display-size value,
 * the row the usage page opens with. Whether a cell is a pure readout or a
 * chart control is the row's decision, not this one's.
 */
import * as Popover from "@radix-ui/react-popover";

export function Kpi({
  label,
  value,
  title,
  help,
  selected,
  onSelect,
}: {
  label: string;
  value: string;
  /** The exact figure behind an abbreviated value, on hover. */
  title?: string;
  /** A formula note for read-only figures. */
  help?: string;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <span className="kpi-label">
        {label}
        {help && !onSelect && (
          <Popover.Root>
            <Popover.Trigger type="button" className="kpi-help" title={help} aria-label={label}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden>
                <circle cx="8" cy="8" r="7" />
                <path d="M8 4v1M8 7v5" strokeWidth="1.5" />
              </svg>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="chart-card kpi-note" aria-label={label} side="top" sideOffset={5} collisionPadding={12}>
                {help}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </span>
      <span className="kpi-value">{value}</span>
    </>
  );
  if (onSelect === undefined) {
    return (
      <div className="kpi-cell" title={title}>
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="kpi-cell kpi-trigger"
      aria-pressed={selected}
      title={title}
      onClick={onSelect}
    >
      {body}
    </button>
  );
}
