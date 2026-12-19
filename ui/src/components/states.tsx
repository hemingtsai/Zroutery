/**
 * The three feedback states every page shares: loading, failure and empty.
 *
 * They own the ARIA role so a page cannot accidentally announce a loading line
 * as an alert or render a failed read as an ordinary empty line. Failure's
 * default alert is what page-level recovery checks rely on; a caller that
 * already owns the live region (or repeats a read failure inside a section
 * that has its own alert) can pass role="status" explicitly. Field-level
 * validation stays with Field/TextField, where the control's description is
 * the right place for it.
 */
import type { ReactNode } from "react";
import { Button } from "./atoms";

export function Loading({ children }: { children?: ReactNode }) {
  return (
    <p
      className="empty"
      role="status"
    >
      {children}
    </p>
  );
}

export function Failure({
  children,
  role = "alert",
  retry,
}: {
  children: ReactNode;
  role?: "alert" | "status";
  retry?: { label: ReactNode; onClick: () => void; disabled?: boolean };
}) {
  return (
    <>
      <p className="field-hint field-hint-danger" role={role}>
        {children}
      </p>
      {retry && (
        <Button kind="ghost" disabled={retry.disabled} onClick={retry.onClick}>
          {retry.label}
        </Button>
      )}
    </>
  );
}

export function EmptyState({
  title,
  description,
  action,
  role,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
}) {
  if (description === undefined && action === undefined) {
    return (
      <p
        className="empty"
        role={role}
      >
        {title}
      </p>
    );
  }
  return (
    <div className="empty-state" role={role}>
      <p>{title}</p>
      {description !== undefined && <p className="muted">{description}</p>}
      {action}
    </div>
  );
}
