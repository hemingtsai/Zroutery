/**
 * The page-level save feedback rules shared by the main bar and the shell.
 *
 * The words are the drawer's save vocabulary, reused without new copy: only a
 * configuration write earns "saving"/"saved"/"save failed", and a failed
 * write is announced through the page banner rather than a toast. The banner
 * scrolls into view so a failure below the fold is seen; reduced-motion users
 * get an instant jump instead of smooth scrolling.
 */
import type { TKey } from "./i18n";
import type { SaveStatus } from "./saveQueue";

type Translate = (key: TKey, params?: Record<string, string | number>) => string;

export function saveStatusLabel(status: SaveStatus, t: Translate): string | null {
  if (status.phase === "idle") return null;
  if (status.phase === "saving") return t("drawer.saving");
  if (status.phase === "saved") {
    return t("drawer.saved", {
      time: new Date(status.at).toLocaleTimeString([], { hour12: false }),
    });
  }
  return t("drawer.save_failed", { err: status.message });
}

/** One banner line carries the cause and, when present, the dropped-queue note. */
export function saveFailureBannerText(cause: string, dropped: number, queuedNote: string): string {
  return dropped > 0 ? `${cause} · ${queuedNote}` : cause;
}

export function revealFailureBanner(
  banner: HTMLElement | null,
  prefersReducedMotion: boolean,
): void {
  if (!banner) return;
  banner.scrollIntoView({
    block: "nearest",
    behavior: prefersReducedMotion ? "auto" : "smooth",
  });
}
