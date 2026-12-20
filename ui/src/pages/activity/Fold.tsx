/**
 * A disclosure whose open state is remembered per block.
 *
 * The shared Disclosure owns the accessible shape (a real button with
 * `aria-expanded`, and a body kept mounted but inert while folded). This
 * wrapper only adds persistence: the state is read once on mount from the
 * block's own storage key and written back on every toggle, so a folded block
 * stays folded across the page's two-second polling and across visits.
 *
 * It is expanded on a first visit, and a caller that switches which block it
 * shows under the same position must pass a `key`, or React keeps the previous
 * block's remembered state for the new one.
 */
import { useState, type ReactNode } from "react";
import { Disclosure } from "../../components";
import { foldOpen, storeFold } from "./folds";

/** The page's storage, or none where there is no page (server rendering). */
function browserStorage(): Storage | null {
  // The browser's storage hangs off window. Node also defines an
  // experimental localStorage global, and merely reading it warns unless it
  // was started with a backing file; a unit environment has no page to
  // remember, so it gets none. Tests that exercise a fold install window
  // themselves.
  return typeof window === "undefined" ? null : window.localStorage;
}

export function Fold({
  id,
  title,
  count,
  children,
}: {
  /** The block's identity in storage; stable across renders and visits. */
  id: string;
  title: ReactNode;
  /** Optional trailing count, shown on the header rather than in the body. */
  count?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => foldOpen(browserStorage(), id));
  return (
    <Disclosure
      title={title}
      count={count}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        storeFold(browserStorage(), id, next);
      }}
    >
      {children}
    </Disclosure>
  );
}
