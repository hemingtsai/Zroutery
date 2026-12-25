# UI Design System Reference

> Authority: reference · Owner: frontend · Last verified: 2026-12-20 · Verified by: `pnpm --dir ui build && pnpm --dir ui test`

This page covers the tokens, skins, primitives and gates of the dashboard. It is
a reference, not a pixel specification; the shipped values are in the stylesheet.

## Tokens and skins

- The stylesheet entry `ui/src/styles.css` imports the base tokens from the generated `ui/src/industrial.css`.
  ThemeV1 packs compile per theme and override tokens such as `--control-h` from `metrics.control_height`
  (24-40px) (`ui/src/themes/compiler.ts::compileTheme`, `ui/vite.config.ts`).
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
- At 600px and below the six navigation entries wrap above the page in both interface modes. The sidebar keeps the model count with the end of its label.
  Setting rows, route details and request rows stack, and tables can scroll
  locally (`ui/src/shell/nav.ts::NAV`, `ui/src/shell/Sidebar.tsx::Sidebar`,
  `ui/src/themes/compiler.ts::declarations`, `ui/src/industrial.css#L3690-L3708`,
  `ui/src/industrial.css#L679-L688`).
- Takeover groups actions by client. The field comparison uses three columns
  above 640px of available table width and stacks the two labelled values under each field at smaller widths, including in the setup drawer. The drawer's candidate table is captioned, scopes its column headers, and names the id written to the client beside the class; its capability source and notes are localized
  (`ui/src/pages/Takeover.tsx::AgentRow`, `ui/src/pages/Takeover.tsx::ChangesTable`, `ui/src/pages/Takeover.tsx::capabilitySourceText`, `ui/src/pages/Takeover.tsx::noteText`,
  `ui/src/industrial.css#L863-L895`). Native and declared rows draw their buttons from one helper, so a state offers the same action shape in both (`ui/src/pages/Takeover.tsx::RowActionButton`, `ui/src/pages/Takeover.tsx::ActionButtons`, `ui/src/pages/Takeover.tsx::StrategySegment`).
- Takeover states and completed cutovers use the primary badge variant. Fluent dark uses its text role for these labels over the status background
  (`ui/src/components/atoms.tsx::Badge`, `ui/src/pages/Takeover.tsx::AgentRow`,
  `ui/src/pages/Cutover.tsx::RecordRow`, `ui/src/pages/Cutover.tsx::ResultPanel`,
  `ui/src/themes/compiler.ts::selector`, `plugins/theme-fluent/theme.json::modes`).
- Compiled selection and switch transitions reuse the host motion variables (`ui/src/themes/compiler.ts::declarations`, `ui/src/industrial.css::--choice-motion`,
  `ui/src/industrial.css::--switch-motion`). The settings list and the routing picture are named parts too: `linky`, `setting.row`, `setting.left`, `setting.right`, `kv.row`, `kv.key`, `kv.val`, `empty` and the `flow.*` family map to their host classes, and the packs' recipes for them are produced by the extractor rather than typed into `theme.json`; the dead `chart` part was removed because neither the stylesheet nor a pack declared it. Both packs carry a recipe for every settings, ledger, empty and routing part: the extractor's `EXTRA_PARTS` emits each one's color roles and host-grid spacing or official radius, and the source check verifies those values against the pinned snapshots (`ui/src/themes/parts.ts::THEME_PARTS`, `scripts/plugin_theme_extract.py::EXTRA_PARTS`, `scripts/plugin_theme_source_check.py::verify_pack`, `plugins/theme-md3/theme.json`, `plugins/theme-fluent/theme.json`).
- For MD3 dynamic color, a pack's `tonal` expression re-tones the system accent hue per role. The webview resolves the emitted relative `oklch(from …)` color at paint time. A pack can also wrap
  the sidebar's active indicator around the icon slot (`ui/src/themes/compiler.ts::compileTheme`).
- Theme and skin apply independently. `applyTheme` sets `data-theme` (`ui/src/theme.ts::applyTheme`).
  `applyThemeRef` sets `data-plugin-theme` for a plugin skin and removes the legacy `data-skin`
  (`ui/src/themes/registry.ts::applyThemeRef`).
- The desktop accent supplies CSS variables. A null accent leaves the skin's own accent (`ui/src/accent.ts::applySystemAccent`).
- Theme, skin, mode and accent are presentation preferences and do not change routing. Mode and theme live in the configuration document's `appearance` section; the skin and the accent keep their own storage (the accent is read from the OS). A field the document lacks is migrated once from the old local storage, after which the document is authoritative. When a selected skin is unavailable or disabled, the effective skin falls back to Industrial without changing the stored preference, and Settings shows the fallback notice (`crates/zroutery-core/src/config/app.rs::AppearanceConfig`, `ui/src/appearance.ts::resolveAppearance`, `ui/src/skin.ts::resolveSkin`, `ui/src/App.tsx::Shell`, `ui/src/pages/settings/general.tsx::GeneralPane`, `ui/src/i18n/en.ts::en`).

## Shell and primitives

- The six main navigation pages are declared once in `NAV`
  (`ui/src/shell/nav.ts::NAV`). The helper pages (`accounts`, `routing`,
  `cutover`) are tabs inside a main page, not separate pages. Each entry
  carries a static inline icon from a fixed per-page map, not a component tree
  (`ui/src/shell/navIcons.tsx::NAV_ICONS`).
- The interaction harness maps each stable helper route to its parent page, opens its tab
  (the cutover record, which is an advanced fold rather than a tab, opens through that fold) and waits for the selected panel to mount (`scripts/ui_interaction/driver.py::open_page`).
- The shell skeleton is one component: `ShellFrame` renders the `.shell` grid
  — the sidebar, the main bar, the page column — and owns the frame's
  DOM names (`.shell`, `.main`, `.mainbar`, `.content`, `.page`), which are
  compatibility boundaries rather than styling details: a pack styles the
  sidebar element through the `shell.sidebar` part, whose selector is
  `.sidebar`, and the test harnesses locate `.page-title` and `.busybar` by selector
  (`ui/src/shell/ShellFrame.tsx::ShellFrame`,
  `ui/src/themes/parts.ts::THEME_PARTS`, `scripts/ui_layout_test.py::main`,
  `scripts/ui_interaction_test.py::main`). The state behind the frame —
  navigation, the save pipeline, page routing — stays in `App.tsx`. A page's render failure is contained inside `.page` by `PageBoundary`, which keeps the sidebar and gateway menu usable and resets on navigation or retry (`ui/src/shell/PageBoundary.tsx::PageBoundary`, `ui/src/App.tsx::Shell`).
- `Tabs` is a real tablist: arrow keys, Home/End, roving tabindex, and only the
  selected panel is mounted (`ui/src/components/tabs.tsx::Tabs`).
- At 720px and below, tabs and settings choices fill each wrapped line.
  The strip drops its baseline and flat segments cap the corner radius at 18px
  (`ui/src/industrial.css#L3657-L3689`, `ui/src/themes/compiler.ts::declarations`).
  General settings space consecutive sections, including Balances, with a gap;
  Appearance mode, language and theme share Segment, and silent start shows only
  when launch on login is enabled (`ui/src/pages/settings/general.tsx::GeneralPane`, `ui/src/industrial.css#L1120`).
- The `Drawer` editing overlay traps focus while open, returns it to the opener on close, and yields Escape to IME, dirty commit inputs and pure search inputs, all decided by the one `drawerEscapeCloses` call; a danger confirmation focuses Cancel by default (`ui/src/components/drawer.tsx::Drawer`, `ui/src/components/drawer.tsx::drawerEscapeCloses`, `ui/src/components/drawer.tsx::drawerSearchInputOwnsEscape`, `ui/src/components/confirm.tsx::confirmAutoFocus`). The model drawer names every capability flag and the upstream endpoint and protocol a model resolves to (`ui/src/pages/models/ModelDrawer.tsx::ModelDrawer`). Its Used by section prints the tier-pool place, the election place when one ranked the model, the Auto Mode pool entries naming it by id or alias, and whether the vision fallback names it - all resolved by the page, never re-derived in the drawer (`ui/src/pages/models/ModelDrawer.tsx::ModelUsedBy`, `ui/src/pages/Models.tsx::Models`).
- Save feedback is carried by the save queue, not by a page-local spinner; the main bar repeats
  the drawer's saving/saved/failed line and a failed save scrolls its banner into view without a toast; a write or observation whose failure the queue reports in that banner is not repeated as an error toast by its caller, and a failed balance probe leaves its per-provider reading in place (`ui/src/saveQueue.ts::createSaveQueue`, `ui/src/shell/ShellFrame.tsx::ShellFrame`, `ui/src/shell/SaveStatusLine.tsx::SaveStatusLine`, `ui/src/saveFeedback.ts::saveStatusLabel`, `ui/src/shell/BannerStack.tsx::BannerStack`, `ui/src/pages/Providers.tsx::Providers`, `ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`, `ui/src/pages/providers/AccountSection.tsx::AccountSection`, `ui/src/saveFeedback.test.tsx#L139-L182`). A credential slot in the plugin provider drawer carries the same truth in place: it says it is saving while its write runs, locks its field and actions, and keeps a failure beside the slot as an alert, with the secret draft kept for retry (`ui/src/plugins/provider.tsx::CredentialSlot`, `ui/src/plugins/provider.tsx::credentialFeedback`).
- `Popover` triggers style through optional `triggerClassName` (default `bar-action`); provider, model and account rows keep their primary action on the row and put secondary actions in localized More menus whose disabled items stay listed with their reason (`ui/src/components/menu.tsx::Popover`, `ui/src/components/menu.tsx::MenuItem`, `ui/src/pages/providers/ProviderRow.tsx::ProviderRow`, `ui/src/pages/models/ModelListRow.tsx::ModelListRow`, `ui/src/pages/Accounts.tsx::AccountRow`). `ModelSummary` is the one presentation of a model entry: provider, display name, context window, capabilities, effort levels and upstream protocol, in that fixed order, with an unknown field omitted rather than dashed. `ModelPicker` wraps it in a `Select` whose trigger keeps the name alone while the menu keeps the whole entry (`ui/src/components/modelPicker.tsx::ModelSummary`, `ui/src/components/modelPicker.tsx::ModelPicker`, `ui/src/components/select.tsx::Select`); the `.model-choice*` styles live in `ui/src/industrial.css`. The models list narrows by tier and provider, can show only unclassified rows, sorts by name on request, and a cooling row announces cooling rather than enabled (`ui/src/pages/Models.tsx::Models`, `ui/src/pages/models/ModelListRow.tsx::ModelListRow`). After an import the models page opens the new model's drawer on the list's first page (`ui/src/pages/Models.tsx::Models`). Each row also carries a native multi-select checkbox, and the batch bar sets one tier, enables, disables or deletes the checked models with one save per action; a batch tier skips decision models and says how many, and a batch delete confirms once, listing every Auto Mode and vision reference it removes (`ui/src/pages/Models.tsx::Models`, `ui/src/pages/models/ModelListRow.tsx::ModelListRow`, `ui/src/pages/models/references.ts::referencesTo`, `ui/src/pages/models/references.ts::detachModelReferences`).
- The native provider form and drawer share the default URL and protocol fields in Simple and Geek modes (`ui/src/pages/providers/AddProviderForm.tsx::AddProviderForm`, `ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`,
  `ui/src/pages/providers/UpstreamUrlFields.tsx::UpstreamUrlFields`, `ui/src/pages/providers/upstreamUrls.ts::requestUrl`); each override previews its URL and explains invalid input inline.
- Providers search starts closed, matches provider name, id, base URL and its own model names;
  Escape or Clear search restores the full list, with an explicit zero-match message and clear
  action rather than an unexplained empty list (`ui/src/pages/Providers.tsx::Providers`, `ui/src/pages/providers/providerSearch.ts::filterProviders`).
- Routing inputs capture event values before enqueueing; provider decision path and
  threshold use shared commit inputs saving on commit and clamping threshold to 0.5–1;
  the four commit inputs share one draft lifecycle, so Enter, blur and Escape behave alike;
  loopback providers show green rows and omit the key field (`ui/src/pages/providers/kindMeta.ts::isLocalHost`,
  `ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`, `ui/src/components/commit-inputs.tsx::numberDraftCommit`, `ui/src/components/commit-inputs.tsx::useTextCommit`, `ui/src/components/commit-inputs.tsx::useNumberCommit`, `ui/src/pages/deferredEventRead.test.ts::change`).
- Overview's routing, providers and recent blocks use the shared `Section`
  (h2 heading + `aria-labelledby` region); recent outcomes stay localized words below the request kind, and each recent request is a button that opens Activity; the setup path checks enabled provider/model and observed traffic and disappears when all three are done (`ui/src/pages/Overview.tsx::Overview`, `ui/src/pages/Overview.tsx::RecentRow`,
  `ui/src/components/atoms.tsx::Section`, `ui/src/components/atoms.tsx::StatusDot`,
  `scripts/ui_interaction/activity.py::case_ui32_overview_outcomes`).
- Activity adds a local timestamp and outcome words. Its chart has one keyboard stop;
  arrows move by day and Home/End select endpoints. The live caption follows the current
  report; removing the figure clears pointer and keyboard state
  (`ui/src/pages/activity/TimelineRow.tsx::TimelineRow`, `ui/src/pages/UsageCharts.tsx::UsageCharts`,
  `ui/src/pages/UsageCharts.tsx::HoverColumns`, `ui/src/pages/UsageCharts.tsx::plotGeometry`, `ui/src/pages/UsageCharts.tsx#L213-L221`, `ui/src/pages/UsageCharts.tsx#L310-L355`, `scripts/ui_interaction/activity.py::case_ui34_chart_keyboard`).
- Activity labels the chart type, metric and optional range separately. Metric
  and range use a selection fill. The cache-hit info button opens a formula
  note without changing the chart metric (`ui/src/pages/UsageCharts.tsx::ChartChoice`,
  `ui/src/industrial.css#L2877-L2892`, `ui/src/pages/Activity.tsx#L1349-L1358`,
  `ui/src/pages/activity/Kpi.tsx::Kpi`).
- Imported-history clearing previews the source, instance, client and estimated count, and identifies filters that cannot narrow deletion; its browse filters use shared Field/Select controls whose option lists and query mapping live in one module, its data-source hint is a dictionary sentence while the accepted identifiers stay datalist values, results use the shared table class, and its tab row is counted in the layout surface. Activity's long blocks fold independently and remember it: each ledger cut, the imported-history rows and the budget table are disclosures whose state lives in local storage under the `zroutery-activity-fold:` prefix, and a first visit expands them; a folded body stays mounted but inert (`ui/src/pages/Activity.tsx::Activity`, `ui/src/pages/activity/importClear.ts::importedClearConfirmation`, `ui/src/pages/activity/importFilters.ts::filterOptions`, `ui/src/pages/activity/importFilters.ts::DATA_SOURCE_PLACEHOLDER`, `ui/src/pages/activity/Fold.tsx::Fold`, `ui/src/pages/activity/folds.ts::foldOpen`, `ui/src/pages/activity/Ledger.tsx::ActivityLedger`, `ui/src/pages/activity/Ledger.tsx::ClientRow`, `ui/src/pages/Budgets.tsx::Budgets`).
- Shared Loading, Failure and EmptyState primitives own page feedback: Loading is a status line, Failure is an alert by default with optional retry, and EmptyState carries title, description and optional action; Cutover keeps one page alert and puts the re-read action on it, and the catalogue panel's failed fetch renders the same Failure with its retry (`ui/src/components/states.tsx::Loading`, `ui/src/components/states.tsx::Failure`, `ui/src/components/states.tsx::EmptyState`, `ui/src/pages/Cutover.tsx::Cutover`, `ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`). Startup, takeover and migration distinguish loading from a failed read, and Models reports synchronization only after the save succeeds (`ui/src/App.tsx::Shell`, `ui/src/pages/Takeover.tsx::Takeover`, `ui/src/pages/Cutover.tsx::Cutover`, `ui/src/pages/Models.tsx::Models`, `scripts/ui_interaction/page_feedback.py::case_ui33_page_feedback`).
- The accounts page refreshes snapshots while check-ins are running or waiting
  for the operator, then stops polling after they settle; its token-capture
  button renders only for `authentication_expired` balances or unverified bindings
  (`ui/src/pages/Accounts.tsx::Accounts`, `ui/src/pages/Accounts.tsx::AccountRow`, `ui/src/accountCheckin.ts::hasLiveCheckin`); its browser regression changes only the fake backend and checks completion without a focus event (`scripts/checkin_status_test.py::completed_without_focus`).
- Activity and takeover polls compare replies structurally and skip unchanged
  updates, leaving the Overview snapshot and a drag untouched (`ui/src/App.tsx::Shell`,
  `ui/src/contentEqual.ts::sameContent`, `ui/src/pages/Takeover.tsx::Takeover`).
- Plugin-contributed UI is data-only: the host renders declared components, and
  privileged prompts are isolated under `[data-host-security]`
  (`ui/src/styles.css`, `ui/src/components/confirm.tsx`,
  `ui/src/plugins/renderer.tsx`).

## Language

The account editor's Sub2API choice, check-in toggle and dashboard-token hint
use the same three locale dictionaries and existing Select/Toggle/TextField
controls; its inference-key note uses the shared native input style without a dead class
(`ui/src/pages/providers/AccountSection.tsx::AccountSection`).

The Auto review drawer uses the shared Toggle/NumberField controls for embedded
review and its total timeout, with localized labels, explicit data-sharing/cost
text and stable accessible names. Layout coverage requires both number inputs;
interaction coverage saves both settings without changing the model pool
(`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`,
`scripts/ui_layout_test.py::SURFACES`,
`scripts/ui_interaction/config_models.py::case_ui2_candidate_priority`).

- English, Simplified Chinese and Traditional Chinese share one key set; a string identical to the
  language it builds on is inherited, and a text that reads the same in every language keeps one
  key instead of a synonym per context (`ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`,
  `ui/src/i18n.zhTW.ts::zhTW`). Entries are laid out along the key tree, so one prefix is written
  once per namespace instead of once per key. A unit gate checks each key's placeholder variables
  (`ui/src/i18n.placeholder.test.ts::variables`). An omitted placeholder is missing from the output; a template keeps braces only without a matching argument (`ui/src/i18n.tsx::interpolate`).
- Locale sections expand through a typed namespace helper, retaining
  full lookup keys, entry order, values and placeholders; the helper's unit tests
  check ordinary property descriptors and literal key/value types
  (`ui/src/i18n/namespace.ts::namespace`, `ui/src/i18n/namespace.test.ts`).
- Add every key to English. A translation may inherit it; a key no translation carries falls back to English (`ui/src/i18n.tsx::I18nProvider`).
- The Models warning and sidebar count tooltip use the number of non-decision models without a tier
  to select the English singular or plural (`ui/src/pages/Models.tsx::Models`, `ui/src/App.tsx::Shell`,
  `ui/src/shell/Sidebar.tsx::Sidebar`, `ui/src/i18n.tsx::I18nProvider`, `ui/src/i18n/en.ts::en`).
- The budget editor displays pricing and currency requirements above the enable switches, including rejection below the limit when either requirement is unmet;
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
  the reload command re-runs worker discovery, the sandbox check and one
  ledger cleanup without a restart
  (`src-tauri/src/plugins/commands.rs::reload_plugins`).

## Gates

- After `pnpm --dir ui build`, the budget gate measures total JavaScript, total CSS and
  the largest chunk, with `@font-face`-only CSS listed apart; each ceiling is a named constant raised only with its measured justification beside it (`scripts/ui_budget_test.py::measure`, `scripts/ui_budget_test.py::font_only_css`, `scripts/ui_budget_test.py::JS_TOTAL_MAX`, `scripts/ui_budget_test.py::CSS_TOTAL_MAX`).
- The layout harness measures control height and row alignment per control kind, including the open Providers search (`scripts/ui_layout_test.py::main`, `scripts/ui_layout_test.py::SURFACES`). It is a local gate, not a CI gate; see
  [verification.md](../verification.md).
- The entry point owns the ordered case registry and runner (`scripts/ui_interaction_test.py::CASES`,
  `scripts/ui_interaction_test.py::main`). Behavior modules share navigation and
  seed helpers (`scripts/ui_interaction/driver.py::open_page`, `scripts/ui_interaction/driver.py::seed`)
  and the browser fixture (`scripts/ui_interaction/bridge.py::HARNESS`), which models the declared-client group over a seeded list (`scripts/ui_interaction/bridge.py::pluginPreview`).
- UI-35 checks the selected release strategy across cancellation and confirmation
  (`scripts/ui_interaction/takeover.py::case_ui35_takeover_release_uses_current_strategy`). UI-42 checks that an available row and its setup drawer show the same three prerequisite links, and that the client one surfaces the configuration path (`scripts/ui_interaction/takeover.py::case_ui42_takeover_prerequisites_are_shared_and_linkable`).
  UI-34 uses a DOM focus walker, so its results do not establish native Tab or
  screen-reader behavior (`scripts/ui_interaction/bridge.py#L1095-L1114`, `scripts/ui_interaction/activity.py::case_ui34_chart_keyboard`).
- UI-36–38 send Tab through CDP and check that the chart receives focus after
  trusted keydown events (`scripts/ui_interaction/activity.py::chart_keyboard_entry`, `scripts/cdp_client.py::key`).
  UI-36 checks that a restored date requires explicit reselection (`scripts/ui_interaction/activity.py::case_ui36_chart_date_returns`).
  UI-37 cycles the bar and line ranges with pointer input, then uses scripted clicks
  to check selection while the figure retains focus (`scripts/ui_interaction/activity.py::case_ui37_chart_range_cycle`).
  UI-38 checks that a zero report clears the reading and that switching from zero
  Tokens back to Requests restores the chart (`scripts/ui_interaction/activity.py::case_ui38_chart_quiet_recovery`).
- Reload invalidates the outgoing document's readiness marker and ends the attempt
  on timeout (`scripts/ui_interaction/driver.py::reload`). Readiness retries may
  retry only on explicit CDP context loss (`scripts/ui_interaction/driver.py::navigation_transient`,
  `scripts/ui_interaction/driver.py::consume_navigation_transient`). Only the read-only probes
  can retry during seeding and case binding (`scripts/ui_interaction/driver.py::seed`, `scripts/ui_interaction/driver.py::begin_case`).
  The runner reports cleanup failures and requires the owned browser to exit before
  replacement or removing its profile (`scripts/ui_interaction_test.py::main`, `scripts/ui_interaction/driver.py::stop_browser`).
- The headless browser tests share a DevTools client. The interaction driver
  adds per-attempt error tracking (`scripts/cdp_client.py::DevTools`, `scripts/ui_interaction/driver.py::DevTools`).
- The overflow gate runs at 600, 720 and 820 px, checking every page plus the open Providers search, zero-match state and provider drawer; only `overflow-x: auto`/`scroll` ancestors excuse a wide child (`scripts/ui_overflow_test.py::main`, `scripts/ui_overflow_test.py::check`).
- The theme baseline gate compares computed styles against the frozen v3.2
  baseline (`scripts/plugin_theme_test.py::main`); it is local-only and is not a
  pixel diff. Execution failures, including case/CDP timeouts, and cleanup errors
  accumulate in `result.json.errors` and return nonzero even with no style
  differences. Cleanup closes DevTools, verifies its reader/socket, kills only
  its own `Popen` if still running, waits for it, and shuts down/closes its server;
  a browser that was not reaped retains the profile, and no replacement instance is launched
  (`scripts/plugin_theme_test.py::main`).

## Invariants

1. Three locale dictionaries stay key-aligned; a missing key is a bug even though the fallback hides it.
2. A structural UI change updates the layout/interaction fixtures in the same change; a fixture that still passes after the structure changed is measuring the old page.
3. A new control uses the shared primitives and the `--control-h` token rather than a local height.
4. A change to the shipped bundle is checked against the budget, not estimated.
5. No design-system change reaches the product without a `pnpm --dir ui build` and the relevant local harness.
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
- Application: `ui/src/themes/registry.ts::applyThemeRef`, `ui/src/theme.ts::applyTheme`, `ui/src/appearance.ts::resolveAppearance`, `ui/src/accent.ts::applySystemAccent`
- Plugins: `ui/src/plugins/renderer.tsx`, `scripts/plugin_theme_test.py::main`
- Navigation: `ui/src/shell/nav.ts::NAV`, `ui/src/components/tabs.tsx::Tabs`, `ui/src/components/drawer.tsx::Drawer`
- Updates: `ui/src/saveQueue.ts::createSaveQueue`, `ui/src/pages/Accounts.tsx::Accounts`, `ui/src/accountCheckin.ts::hasLiveCheckin`
- Language: `ui/src/i18n.tsx::I18nProvider`, `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`
- Layout: `scripts/ui_budget_test.py::Budget`, `scripts/ui_layout_test.py::main`, `scripts/ui_overflow_test.py::main`
- Interaction: `scripts/ui_interaction_test.py::main`, `scripts/ui_interaction/driver.py::open_page`, `scripts/checkin_status_test.py::completed_without_focus`
