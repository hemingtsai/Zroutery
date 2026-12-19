/**
 * The right-hand detail surface. Clicking a row opens its whole story here
 * instead of navigating — the interaction model of a desktop application
 * rather than a page-based admin tool.
 *
 * The modal behaviour is Radix's (@radix-ui/react-dialog): portal, veil,
 * focus trap, focus restore to whatever opened the drawer, and Escape
 * layering — a confirmation raised from inside the drawer is a nested layer
 * and only the top one answers Escape. What this file owns is the surface's
 * own classes, the save-status foot, and the escape yields that Radix's
 * capture-phase keydown would otherwise swallow: an IME composition owns its
 * keys, a dirty commit input restores its draft before the layer closes, and a
 * pure search input clears or exits its search without closing the layer.
 */
import { useRef, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useI18n } from "../i18n";
import { saveStatusLabel } from "../saveFeedback";
import { useSaveStatus } from "../saveQueue";

/** The focused element, as far as the Escape rules read it. */
export type EscapeOwner = {
  matches?: (selector: string) => boolean;
  hasAttribute?: (name: string) => boolean;
};

/**
 * Whether this drawer answers an Escape itself, or yields.
 *
 * Three owners yield, and the order is the contract:
 * - an IME composition owns its keys (`isComposing`, or the 229 keyCode some
 *   browsers send instead) — the Escape that cancels a candidate must not
 *   close the layer the composer is typing into;
 * - a pure search input owns Escape to clear or leave its search;
 * - a dirty commit input owns the first Escape: it restores its draft and
 *   marks itself with `data-commit-dirty`, so the next Escape, finding the
 *   draft clean, closes from here.
 *
 * A nested layer that is not on top never closes from here either, and an
 * event another handler already marked is left marked.
 *
 * Exported because the contract is worth asserting directly; the drawer's
 * `onEscapeKeyDown` is a thin wrapper over this one call.
 */
export function drawerEscapeCloses(
  e: { key: string; defaultPrevented: boolean; isComposing?: boolean; keyCode?: number | undefined },
  isTop: boolean,
  active: EscapeOwner | null = null,
): boolean {
  if (e.key !== "Escape") return false;
  if (!isTop || e.isComposing || e.keyCode === 229) return false;
  if (e.defaultPrevented) return false;
  if (drawerSearchInputOwnsEscape(active)) return false;
  if (active?.hasAttribute?.("data-commit-dirty")) return false;
  return true;
}

/**
 * Whether the focused control is a pure search input.
 *
 * A search box owns Escape to clear or leave its search; the drawer yields to
 * it instead of closing the layer. `type="search"` and the explicit
 * `role="searchbox"`/`data-search-input` forms are accepted so a styled search
 * field does not have to depend on native browser decoration.
 */
export function drawerSearchInputOwnsEscape(active: EscapeOwner | null): boolean {
  return Boolean(
    active?.matches?.('input[type="search"], [role="searchbox"], [data-search-input]'),
  );
}

export function Drawer({
  title,
  onClose,
  children,
  showSaveStatus = true,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  showSaveStatus?: boolean;
}) {
  /*
   * Focus comes back to whatever held it when the drawer opened. Captured
   * during the mount render — before Radix's FocusScope moves the focus in,
   * because effects run after the focus has already moved.
   */
  const restoreTo = useRef<Element | null>(null);
  if (restoreTo.current === null) {
    restoreTo.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  const { t } = useI18n();
  /*
   * Every drawer edits the one configuration, so every drawer carries the
   * same save truth at its foot — the surface the edits just happened on,
   * where "did it land?" is asked. The top busybar keeps answering for the
   * window at large and for screen readers; this line answers locally, and
   * says nothing at all until a first save gives it something to say.
   */
  const saveStatus = useSaveStatus();
  const saveLabel = saveStatusLabel(saveStatus, t);

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="drawer-veil" aria-hidden />
        <DialogPrimitive.Content
          className="drawer"
          tabIndex={-1}
          onCloseAutoFocus={(event) => {
            const target = restoreTo.current;
            restoreTo.current = null;
            if (target instanceof HTMLElement && target.isConnected) target.focus();
            event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            // Radix answers Escape in the capture phase on the document, so
            // this runs before a field's own keydown. One call decides every
            // yield: IME composition, pure search input, and a dirty commit
            // input that restores its draft first. When it yields, the layer
            // stays open and the focused control's own handler runs next.
            if (!drawerEscapeCloses(event, true, document.activeElement)) {
              event.preventDefault();
            }
          }}
        >
          <header className="drawer-head">
            <DialogPrimitive.Title className="drawer-title">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close
              className="linky"
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              ×
            </DialogPrimitive.Close>
          </header>
          <div className="drawer-body">{children}</div>
          {showSaveStatus && saveLabel !== null && (
            <footer
              className={`drawer-foot${
                saveStatus.phase === "error" ? " drawer-foot-error" : ""
              }`}
              role="status"
            >
              {saveLabel}
            </footer>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
