# UI Design System Reference

> Authority: reference · Owner: frontend · Last verified: 2026-12-13 · Verified by: `pnpm --dir ui build && pnpm --dir ui test`

This page covers the tokens, skins, primitives and gates of the dashboard. It is
a reference, not a pixel specification; the shipped values are in the stylesheet.

## Tokens and skins

- The stylesheet entry is `ui/src/styles.css`; it imports the generated
  `ui/src/industrial.css`, which carries the base tokens. ThemeV1 packs are
  compiled per theme and override tokens — for example `--control-h` comes from
  the pack's `metrics.control_height` (24-40px)
  (`ui/src/themes/compiler.ts::compileTheme`, `ui/vite.config.ts`).
- The shell skeleton is measured once, as tokens in the base `:root`, outside
  the pack surface: `--sidebar-w` is the `.shell` grid's 200px first column and
  `--sidebar-w-narrow` its 160px track below the 900px window width,
  `--mainbar-h` is the 38px top bar, `--content-pad` the content inset,
  `--page-max` the 1080px page measure and `--page-gap` the 32px page rhythm
  (`ui/src/industrial.css::--sidebar-w`,
  `ui/src/industrial.css::--sidebar-w-narrow`, `ui/src/industrial.css::--mainbar-h`,
  `ui/src/industrial.css::--content-pad`, `ui/src/industrial.css::--page-max`,
  `ui/src/industrial.css::--page-gap`). `compileTheme` emits `--font-sans` and
  `--control-h` but not these; a pack styles the sidebar element itself through
  the `shell.sidebar` part, whose selector is `.sidebar`
  (`ui/src/themes/compiler.ts::compileTheme`, `ui/src/themes/parts.ts::THEME_PARTS`).
- At 600px and below the same six navigation doors wrap above the page; setting rows,
  route details and request rows stack while tables retain local scroll containers.
  Both interface modes use these responsive rules
  (`ui/src/shell/nav.ts::NAV`, `ui/src/industrial.css#L3615-L3632`,
  `ui/src/industrial.css#L671-L680`).
- Takeover's AgentRow allows its reading area and controls to wrap, with a 240px
  flex basis for the reading area; this is not a minimum-width guarantee. At
  600px and below the later 60% basis applies, while the controls retain their
  DOM order (`ui/src/industrial.css#L855-L859`,
  `ui/src/industrial.css#L3625-L3626`, `ui/src/pages/Takeover.tsx::AgentRow`).
- A pack can express MD3 dynamic color as a `tonal` color expression — the
  system accent's hue re-toned per role, emitted as a relative `oklch(from …)`
  color the webview resolves at paint time — and a navigation-rail item
  morphology where the active indicator wraps the icon slot
  (`ui/src/themes/compiler.ts::compileTheme`).
- A theme preference is applied separately from a skin: `applyTheme` sets
  `data-theme` (`ui/src/theme.ts::applyTheme`); `applyThemeRef` sets
  `data-plugin-theme` and removes the legacy `data-skin`
  (`ui/src/themes/registry.ts::applyThemeRef`).
- The system accent is read from the desktop and applied as a CSS variable; a
  null accent leaves the skin's own accent
  (`ui/src/accent.ts::applySystemAccent`).
- Theme, skin and accent are presentation preferences. They are not part of the
  configuration document and do not change routing.

## Shell and primitives

- The six task doors are declared once in `NAV`
  (`ui/src/shell/nav.ts::NAV`). The helper pages (`accounts`, `routing`,
  `cutover`) are tabs inside a task door, not extra doors. Each door carries a
  static inline icon from a fixed per-page map, not a component tree
  (`ui/src/shell/navIcons.tsx::NAV_ICONS`).
- The interaction harness maps each helper route to its door, opens its tab and waits
  for the selected panel to mount (`scripts/ui_interaction/driver.py::open_page`).
- The shell skeleton is one component: `ShellFrame` renders the `.shell` grid
  — the sidebar door, the main bar, the page column — and owns the frame's
  DOM names (`.shell`, `.main`, `.mainbar`, `.content`, `.page`), which are
  compatibility boundaries rather than styling details: a pack styles the
  sidebar element through the `shell.sidebar` part, whose selector is
  `.sidebar`, and the harnesses drive `.page-title` and `.busybar` by selector
  (`ui/src/shell/ShellFrame.tsx::ShellFrame`,
  `ui/src/themes/parts.ts::THEME_PARTS`, `scripts/ui_layout_test.py::main`,
  `scripts/ui_interaction_test.py::main`). The state behind the frame —
  navigation, the save pipeline, page routing — stays in `App.tsx`.
- `Tabs` is a real tablist: arrow keys, Home/End, roving tabindex, and only the
  selected panel is mounted (`ui/src/components/tabs.tsx::Tabs`).
- `Drawer` is the overlay for editing; it restores focus to its opener and keeps
  the focus inside itself while open
  (`ui/src/components/drawer.tsx::Drawer`).
- Save feedback is carried by the save queue, not by a page-local spinner
  (`ui/src/saveQueue.ts::createSaveQueue`).
- Provider and routing inputs capture values before enqueueing writes; the regression clears
  the event target before running queued edits (`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`,
  `ui/src/pages/routing/RoutingPage.tsx::Routing`, `ui/src/pages/deferredEventRead.test.ts::change`,
  `ui/src/pages/deferredEventRead.test.ts#L121-L162`).
- Overview's recent requests show the outcome as localized words below the
  request kind, using the shared `StatusDot` label; both modes derive success
  or failure from `ok`, including a failed stream with HTTP 200
  (`ui/src/pages/Overview.tsx::Overview`,
  `ui/src/components/atoms.tsx::StatusDot`,
  `scripts/ui_interaction/activity.py::case_ui32_overview_outcomes`).
- Activity adds a local timestamp and outcome words. Its chart has one keyboard stop;
  arrows move by day and Home/End select endpoints. The live caption follows the current
  report; removing the figure clears pointer and keyboard state
  (`ui/src/pages/activity/TimelineRow.tsx::TimelineRow`, `ui/src/pages/UsageCharts.tsx::UsageCharts`,
  `ui/src/pages/UsageCharts.tsx#L213-L221`, `ui/src/pages/UsageCharts.tsx#L310-L355`, `scripts/ui_interaction/activity.py::case_ui34_chart_keyboard`).
- Imported-history clearing previews the source, instance, client and estimated count,
  and identifies filters that cannot narrow deletion (`ui/src/pages/Activity.tsx::Activity`, `ui/src/pages/activity/importClear.ts::importedClearConfirmation`).
- Startup, takeover and migration distinguish loading from a failed read. Models reports
  synchronization only after the save succeeds (`ui/src/App.tsx::Shell`, `ui/src/pages/Takeover.tsx::Takeover`,
  `ui/src/pages/Cutover.tsx::Cutover`, `ui/src/pages/Models.tsx::Models`, `scripts/ui_interaction/page_feedback.py::case_ui33_page_feedback`).
- The accounts page refreshes snapshots while check-ins are running or waiting
  for the operator, then stops polling after they settle
  (`ui/src/pages/Accounts.tsx::Accounts`, `ui/src/accountCheckin.ts::hasLiveCheckin`);
  its browser regression changes only the fake backend and checks completion
  without a focus event (`scripts/checkin_status_test.py::completed_without_focus`).
- Plugin-contributed UI is data-only: the host renders declared components, and
  privileged prompts are isolated under `[data-host-security]`
  (`ui/src/styles.css`, `ui/src/components/confirm.tsx`,
  `ui/src/plugins/renderer.tsx`).

## Language

The account editor's Sub2API choice, check-in toggle and dashboard-token hint
use the same three locale dictionaries and existing Select/Toggle/TextField
controls (`ui/src/pages/providers/AccountSection.tsx::AccountSection`).

The Auto review drawer uses the shared Toggle/NumberField controls for embedded
review and its total timeout, with localized labels, explicit data-sharing/cost
text and stable accessible names. Layout coverage requires both number inputs;
interaction coverage saves both settings without changing the model pool
(`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`,
`scripts/ui_layout_test.py::SURFACES`,
`scripts/ui_interaction/config_models.py::case_ui2_candidate_priority`).

- English, Simplified Chinese and Traditional Chinese dictionaries are separate
  modules (`ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`,
  `ui/src/i18n.zhTW.ts::zhTW`). A unit gate reconciles the placeholder
  variables every key interpolates across the three dictionaries; a missing or
  extra one renders literal braces to the user
  (`ui/src/i18n.placeholder.test.ts::variables`).
- Contiguous locale sections expand through a typed namespace helper, retaining
  full lookup keys, entry order, values and placeholders; the helper's unit tests
  check ordinary property descriptors and literal key/value types
  (`ui/src/i18n/namespace.ts::namespace`, `ui/src/i18n/namespace.test.ts`).
- The provider falls back to English for a missing key
  (`ui/src/i18n.tsx::I18nProvider`). A key added to one dictionary must be added
  to the other two; a missing key renders English, which is a silent regression
  for a Chinese reader.
- The budget editor displays pricing and currency requirements above the enable
  switches, including rejection below the limit when either requirement is unmet;
  its expanded creation form states that saving enables the budget immediately
  with rejection as the default action (`ui/src/pages/Budgets.tsx::Budgets`,
  `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`,
  `ui/src/i18n.zhTW.ts::zhTW`). The admission requirements are defined by
  `crates/zroutery-core/src/server/pipeline/credentials.rs::validate_budget_price`.
- Plugin-contributed UI follows the system language, not the webview's: the
  worker locale maps the OS UI language to en, zh-CN or zh-TW and stays English
  for anything else until the composition layer passes an explicit per-view
  locale (`src-tauri/src/plugins/commands.rs::default_locale`).
- A plugin options proposal is validated by the host schema before storage; a
  refused save returns bounded field error codes to the plugin's own UI, which
  renders them — the host never displays raw option values
  (`src-tauri/src/plugins/commands.rs::invoke_plugin_ui_action`).
- A host without the restricted process answers a plugin worker call with
  `sandbox_unavailable`; the call is never run unsandboxed
  (`src-tauri/src/plugins/commands.rs::run_sandboxed_process`).
- Every worker launch runs under a fresh AppContainer profile deleted at exit;
  the reload command re-runs worker discovery, the sandbox probe and one
  ledger sweep without a restart
  (`src-tauri/src/plugins/commands.rs::reload_plugins`).

## Gates

- After `pnpm --dir ui build`, the budget gate measures total JavaScript, total CSS and
  the largest chunk (`scripts/ui_budget_test.py::Budget`, `scripts/ui_budget_test.py::measure`).
- The layout harness measures control height and row alignment per control kind
  (`scripts/ui_layout_test.py::main`). It is a local gate, not a CI gate; see
  [verification.md](../verification.md).
- The entry point owns the ordered registry and runner (`scripts/ui_interaction_test.py::CASES`,
  `scripts/ui_interaction_test.py::main`). Behavior modules share navigation and
  seed helpers (`scripts/ui_interaction/driver.py::open_page`, `scripts/ui_interaction/driver.py::seed`)
  and the browser fixture (`scripts/ui_interaction/bridge.py::HARNESS`).
- UI-35 checks the selected release strategy across cancellation and confirmation
  (`scripts/ui_interaction/takeover.py::case_ui35_takeover_release_uses_current_strategy`).
  UI-34 uses a DOM focus walker, so its results do not establish native Tab or
  screen-reader behavior (`scripts/ui_interaction/bridge.py#L1007-L1026`, `scripts/ui_interaction/activity.py::case_ui34_chart_keyboard`).
- UI-36–38 send Tab through CDP and check that the chart receives focus after
  trusted keydown events (`scripts/ui_interaction/activity.py::chart_keyboard_entry`, `scripts/cdp_client.py::key`).
  UI-36 checks that a restored date requires explicit reselection (`scripts/ui_interaction/activity.py::case_ui36_chart_date_returns`).
  UI-37 cycles the bar and line ranges with pointer input, then uses scripted clicks
  to check selection while the figure retains focus (`scripts/ui_interaction/activity.py::case_ui37_chart_range_cycle`).
  UI-38 checks that a zero report clears the reading and that switching from zero
  Tokens back to Requests restores the chart (`scripts/ui_interaction/activity.py::case_ui38_chart_quiet_recovery`).
- Reload invalidates the outgoing document's readiness marker and ends the attempt
  on timeout (`scripts/ui_interaction/driver.py::reload`). Readiness retries may
  consume only explicit CDP context loss (`scripts/ui_interaction/driver.py::navigation_transient`,
  `scripts/ui_interaction/driver.py::consume_navigation_transient`). Only the read-only probes
  can retry during seeding and case binding (`scripts/ui_interaction/driver.py::seed`, `scripts/ui_interaction/driver.py::begin_case`).
  The runner reports cleanup failures and requires the owned browser to exit before
  replacement or removing its profile (`scripts/ui_interaction_test.py::main`, `scripts/ui_interaction/driver.py::stop_browser`).
- The headless browser harnesses share a DevTools client. The interaction driver
  adds per-attempt error tracking (`scripts/cdp_client.py::DevTools`, `scripts/ui_interaction/driver.py::DevTools`).
- The overflow gate runs at the minimum window size
  (`scripts/ui_overflow_test.py::main`).
- The theme baseline gate compares computed styles against the frozen v3.2
  baseline (`scripts/plugin_theme_test.py::main`); it is local-only and is not a
  pixel diff. Execution failures, including case/CDP timeouts, and cleanup errors
  accumulate in `result.json.errors` and return nonzero even with no style
  differences. Cleanup closes DevTools, verifies its reader/socket, kills only
  its own `Popen` if still running, waits for it, and shuts down/closes its server;
  a failed reap retains the profile, and no replacement instance is launched
  (`scripts/plugin_theme_test.py::main`).

## Invariants

1. Three locale dictionaries stay key-aligned; a missing key is a bug even though
   the fallback hides it.
2. A structural UI change updates the layout/interaction fixtures in the same
   change; a fixture that still passes after the structure changed is measuring
   the old page.
3. A new control uses the shared primitives and the `--control-h` token rather
   than a local height.
4. A change to the shipped bundle is checked against the budget, not estimated.
5. No design-system change reaches the product without a `pnpm --dir ui build`
   and the relevant local harness.
6. A runtime action is placed beside the state it governs, not in the
   configuration section: the model drawer's trip/restore controls sit with the
   health readout they change and use the shared `Button`/`Select` primitives
   (`ui/src/pages/models/ModelDrawer.tsx::ModelDrawer`). A decision model keeps
   the trip duration picker but shows an explanation in place of a tier picker
   (`ui/src/pages/models/ModelDrawer.tsx::ModelDrawer`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| a language key is missing | dictionary drift | add the key to all three dictionaries (`ui/src/i18n.tsx`) |
| a lazy page stays loading | runtime chunk not fetched | reload; the overflow harness catches it (`scripts/ui_overflow_test.py`) |
| a token is overridden locally | inline style | use the token, not a literal (`ui/src/styles.css`) |

## Not implemented

- No pixel or screenshot regression gate; the theme baseline gate compares
  computed styles, and the plugin UI renderer fails closed instead of rendering
  untrusted components (`scripts/plugin_theme_test.py::main`,
  `src-tauri/src/plugins/commands.rs::render_plugin_ui`).
- Layout and interaction are not in CI; a green CI run does not cover them.
- No plugin-extensible icon set; the shell's navigation icons are a fixed
  per-page map (`ui/src/shell/navIcons.tsx::NAV_ICONS`).

## Sources

- Tokens: `ui/src/styles.css::--control-h`, `ui/src/industrial.css`, `ui/src/themes/compiler.ts::compileTheme`
- Application: `ui/src/themes/registry.ts::applyThemeRef`, `ui/src/theme.ts::applyTheme`, `ui/src/accent.ts::applySystemAccent`
- Plugins: `ui/src/plugins/renderer.tsx`, `scripts/plugin_theme_test.py::main`
- Navigation: `ui/src/shell/nav.ts::NAV`, `ui/src/components/tabs.tsx::Tabs`, `ui/src/components/drawer.tsx::Drawer`
- Updates: `ui/src/saveQueue.ts::createSaveQueue`, `ui/src/pages/Accounts.tsx::Accounts`, `ui/src/accountCheckin.ts::hasLiveCheckin`
- Language: `ui/src/i18n.tsx::I18nProvider`, `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`
- Layout: `scripts/ui_budget_test.py::Budget`, `scripts/ui_layout_test.py::main`, `scripts/ui_overflow_test.py::main`
- Interaction: `scripts/ui_interaction_test.py::main`, `scripts/ui_interaction/driver.py::open_page`, `scripts/checkin_status_test.py::completed_without_focus`
