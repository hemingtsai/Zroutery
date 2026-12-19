/**
 * The application skeleton: the `.shell` grid — the sidebar door, the main
 * bar, the scrolling page column.
 *
 * The frame owns the shell's DOM names, because they are compatibility
 * boundaries rather than styling details: a theme pack restyles the sidebar
 * element through the `shell.sidebar` part, whose selector is `.sidebar`
 * (`ui/src/themes/parts.ts::THEME_PARTS`), and the harnesses drive
 * `.page-title` and `.busybar` by selector. The frame's own measurements are
 * the shell skeleton tokens (`--sidebar-w`, `--mainbar-h`, `--content-pad`,
 * `--page-max`, `--page-gap`); this file adds no CSS of its own.
 *
 * The state behind the frame — navigation, the save pipeline, page routing —
 * stays in `App.tsx`: the app composes the frame and hands it the page to
 * hold, exactly as it hands `Sidebar` the door it should light up.
 */
import type { ReactNode, Ref } from "react";
import type { Snapshot } from "../api";
import { useI18n } from "../i18n";
import type { Page, TaskPage } from "../navigation";
import type { ThemePref } from "../theme";
import { AppearanceMenu, GatewayMenu } from "./menus";
import { NAV } from "./nav";
import { SaveStatusLine } from "./SaveStatusLine";
import { Sidebar } from "./Sidebar";

export function ShellFrame({
  snapshot,
  taskPage,
  unclassified,
  onNavigate,
  busy,
  headingRef,
  onGatewayToggle,
  themePref,
  onThemePref,
  children,
}: {
  snapshot: Snapshot;
  taskPage: TaskPage;
  /** Models still without a tier, for the sidebar's count badge. */
  unclassified: unknown[];
  onNavigate: (page: Page) => void;
  busy: boolean;
  /** The title heading; App focuses it on every page change. */
  headingRef: Ref<HTMLHeadingElement>;
  onGatewayToggle: () => void;
  themePref: ThemePref;
  onThemePref: (next: ThemePref) => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="shell">
      <Sidebar snapshot={snapshot} taskPage={taskPage} unclassified={unclassified} onNavigate={onNavigate} />

      <div className="main">
        <header className="mainbar">
          {busy && (
            /*
             * A progress bar that announces itself. `aria-hidden` was the old
             * answer: the line is visible, but a screen-reader user had no way
             * to know the application was waiting on a save. `role=progressbar`
             * with an indeterminate value says "working" without claiming a
             * percentage nobody can know.
             */
            <div
              className="busybar"
              role="progressbar"
              aria-busy="true"
              aria-label={t("common.working")}
            />
          )}
          {/*
            * The page's name is a heading, so a screen-reader user can navigate
            * by it. Everything else about it — the size, the weight, the
            * uppercase — is in the stylesheet, and a heading's only other
            * difference is a margin the user agent would add.
            */}
          <h1 ref={headingRef} tabIndex={-1} className="page-title">{t(NAV.find((n) => n.id === taskPage)!.labelKey)}</h1>
          <SaveStatusLine />
          <div className="mainbar-right">
            {/* The gateway lives here, not in a bottom strip: top of the
                window is where a desktop app keeps global state. */}
            <GatewayMenu server={snapshot.server} onToggle={onGatewayToggle} />

            {/* Appearance: a half-moon reads as "Appearance", not "dark
                mode", and the three-way choice includes following the OS. */}
            <AppearanceMenu themePref={themePref} onThemePref={onThemePref} />
          </div>
        </header>

        <main className="content">
          <div className="page">{children}</div>
        </main>
      </div>
    </div>
  );
}
