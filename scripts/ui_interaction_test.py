"""Interaction regression test for the dashboard.

Renders the *real* built UI in headless Chromium with a stubbed Tauri bridge,
drives that browser over the DevTools protocol, and reports the state the fake
backend ended up with. Cases use the CDP Input domain and, where indicated,
synthetic DOM helpers. Runtime evaluation reads the DOM and drives the isolated
fixture. No case assigns React state.

The findings this guards against:

* Two nested edits in a row, with the first save delayed, must both survive:
  the second save rebases onto the config the first one committed.
* Moving a candidate in the Auto Mode pool must renumber `priority`, because
  that is what Rust sorts by; the page must not claim an order the router
  would not use.
* The provider drawer must isolate its key draft and its catalogue per
  provider, and keep the background unreachable while it is open.
* A tray-driven gateway state change must reach the page, and the start/stop
  command must be chosen from the state the backend reports now.

Usage: python3 scripts/ui_interaction_test.py [--only=UI-19]
Requires: `pnpm --dir ui build` (dist/) and a Chromium based browser.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import uuid
from cdp_client import ProtocolError, free_port, page_target, serve
from ui_interaction.activity import (
    case_ui28_standby_usage_is_read_only,
    case_ui30_imported_history_is_previewed_before_it_is_written,
    case_ui32_overview_outcomes,
    OVERVIEW_RECENT,
    case_ui34_chart_keyboard,
    CHART_DAYS,
    case_ui36_chart_date_returns,
    case_ui37_chart_range_cycle,
    case_ui38_chart_quiet_recovery,
    CHART_RANGE_DAYS,
)
from ui_interaction.bridge import HARNESS, NO_ANIMATION
from ui_interaction.config_models import (
    case_ui1_nested_rebase,
    case_ui2_candidate_priority,
    case_ui13_a_catalogue_row_says_no_tier_rather_than_a_dash,
    DECISION_PROVIDER,
    DECISION_MODEL,
    case_ui19_a_decision_provider_offers_its_own_settings,
    case_ui20_the_auto_mode_editor_names_the_decision_answer,
    case_ui21_the_auto_mode_pool_marks_a_decision_candidate,
    case_ui22_one_click_adds_the_zen_jev_preset,
    case_ui23_rename_moves_the_references_it_changed,
    case_ui24_catalogue_import_adds_several_models,
    case_ui31_the_add_form_lands_in_view_and_takes_focus,
    case_ui39_the_batch_bar_disables_several_models,
    case_ui40_the_batch_bar_sets_one_tier_and_skips_decision_models,
    case_ui41_batch_delete_lists_and_clears_references,
)
from ui_interaction.driver import (
    DRIVER_ERRORS,
    DevTools,
    open_page,
    unfold_page_form,
    seed,
    reload,
    LifecycleIncomplete,
    stop_browser,
    begin_case,
    attempt_audit,
    CommandAudit,
    unmodeled_failures,
)
from ui_interaction.fixtures import (
    BASE_CONFIG,
    SERVER_STATUS,
    KEYS,
    _cutover_query,
    PROVIDER_CATALOGUE_QUERY,
    CUTOVER_QUERY,
    CUTOVER_FAILED_QUERY,
)
from ui_interaction.learning import (
    ml_status,
    ML_TRACES,
    ML_ROUND,
    ML_QUERY,
    case_ui5_refused_round_shows_its_criteria,
)
from ui_interaction.page_feedback import (
    case_ui33_page_feedback,
)
from ui_interaction.providers_accounts import (
    case_ui3_drawer_isolation,
    ACCOUNT_QUERY,
    INFERENCE_ORDER_QUERY,
    case_ui6_accounts_direct_checkin,
    case_ui17_a_panel_backed_balance_is_shown_and_askable,
    case_ui25_the_browser_token_capture_runs_and_cancels,
    case_ui27_inference_keys_reorder,
)
from ui_interaction.shell import (
    case_ui4_tray_state,
    case_ui9_confirm_dialog_takes_focus_and_gives_it_back,
    case_ui10_the_menu_moves_with_the_arrow_keys,
    case_ui11_a_confirmation_inside_a_drawer_does_not_fight_it,
    case_ui12_a_deep_link_opens_the_page_it_names,
    case_ui14_a_select_inside_a_drawer_keeps_its_focus,
    case_ui15_the_link_that_started_the_application_opens_its_page,
    case_ui16_a_build_without_the_opencode_stack_offers_its_kinds,
    BACKEND_ERRORS,
    case_ui18_a_backend_failure_is_restated_in_chinese,
    case_ui29_appearance_persists_through_reload,
    case_ui43_legacy_appearance_migrates_once,
)
from ui_interaction.takeover import (
    case_ui7_cutover_confirmation_and_honest_rollback,
    case_ui8_cutover_reports_a_bare_rollback_honestly,
    case_ui26_client_menu_preview_and_apply,
    case_ui35_takeover_release_uses_current_strategy,
    case_ui42_takeover_prerequisites_are_shared_and_linkable,
)


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


DIST = os.path.join(ROOT, "ui", "dist")


CHROMIUM_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Helium.app/Contents/MacOS/Helium",
]


def chromium_candidates() -> list[str]:
    candidates = list(CHROMIUM_CANDIDATES)
    if os.name == "nt":
        roots = [
            os.environ.get("ProgramFiles"),
            os.environ.get("ProgramFiles(x86)"),
            os.environ.get("LOCALAPPDATA"),
        ]
        for root in roots:
            if not root:
                continue
            candidates.extend(
                [
                    os.path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
                    os.path.join(root, "Chromium", "Application", "chrome.exe"),
                    os.path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
                    os.path.join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                ]
            )
    return candidates


def find_chromium() -> str | None:
    for name in (
        "google-chrome",
        "google-chrome-stable",
        "chrome",
        "chromium",
        "chromium-browser",
        "microsoft-edge",
        "msedge",
        "brave-browser",
    ):
        found = shutil.which(name)
        if found:
            return found
    for path in chromium_candidates():
        if os.path.isfile(path):
            return path
    return None


def launch(profile: str, debugging_port: int, url: str) -> subprocess.Popen:
    """Start the browser on a URL, which is how a case picks the state the app
    reads at load time (see the harness's `query`)."""
    return subprocess.Popen(
        [
            find_chromium(),
            "--headless=old",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-software-rasterizer",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-sync",
            "--hide-scrollbars",
            "--window-size=1200,1000",
            "--remote-debugging-port=%d" % debugging_port,
            f"--user-data-dir={profile}",
            url,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def stage_page(stage: str) -> None:
    """Copy dist/ and inject the harness into index.html."""
    shutil.copytree(DIST, stage, dirs_exist_ok=True)
    index = os.path.join(stage, "index.html")
    with open(index, encoding="utf-8") as fh:
        page = fh.read()
    harness = (
        NO_ANIMATION
        + HARNESS.replace("__SAVE_DELAY__", "0")
        .replace("__GATEWAY_EVENT__", json.dumps("zroutery://gateway-state-changed"))
        .replace("__CONFIG__", json.dumps(BASE_CONFIG))
        .replace("__SERVER__", json.dumps(SERVER_STATUS))
        .replace("__KEYS__", json.dumps(KEYS))
    )
    page = page.replace("</body>", harness + "</body>")
    with open(index, "w", encoding="utf-8") as fh:
        fh.write(page)


def connect(debugging_port: int, url: str) -> DevTools:
    """Attach to the page the browser opened, retrying while it starts."""
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        socket_url = page_target(debugging_port, url, timeout=5.0)
        if socket_url:
            return DevTools(socket_url)
        time.sleep(0.2)
    raise ProtocolError("the browser exposed no DevTools page target")


CASES = (
    {"label": "UI-32 Overview shows recent outcomes in words", "run": case_ui32_overview_outcomes, "query": {"recent": OVERVIEW_RECENT}},
    {"label": "UI-1 two nested edits in sequence (first save delayed)", "run": case_ui1_nested_rebase},
    {"label": "UI-2 moved candidate renumbers priority", "run": case_ui2_candidate_priority},
    {
        "label": "UI-3 provider drawer isolates key draft and background",
        "run": case_ui3_drawer_isolation,
        "query": {"keys": {}},
    },
    {"label": "UI-4 tray state change updates page and command", "run": case_ui4_tray_state},
    {
        "label": "UI-5 refused promotion names the criterion that refused it",
        "run": case_ui5_refused_round_shows_its_criteria,
        "query": {"ml": ML_QUERY},
    },
    {
        "label": "UI-6 accounts page shows readings and direct check-in acts",
        "run": case_ui6_accounts_direct_checkin,
        "query": ACCOUNT_QUERY,
    },
    {
        "label": "UI-27 inference keys reorder by drag and keyboard with serial writes",
        "run": case_ui27_inference_keys_reorder,
        "query": INFERENCE_ORDER_QUERY,
    },
    {"label": "UI-28 standby usage is separate and read-only", "run": case_ui28_standby_usage_is_read_only},
    {"label": "UI-29 theme, skin and accent survive reload", "run": case_ui29_appearance_persists_through_reload},
    {
        "label": "UI-30 imported history is previewed before it is written",
        "run": case_ui30_imported_history_is_previewed_before_it_is_written,
    },
    {
        "label": "UI-7 cutover confirms a run behind the preview's fingerprint",
        "run": case_ui7_cutover_confirmation_and_honest_rollback,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-8 a rollback that restored nothing says so",
        "run": case_ui8_cutover_reports_a_bare_rollback_honestly,
        "query": CUTOVER_FAILED_QUERY,
    },
    {
        "label": "UI-9 a confirm dialog takes the focus and gives it back",
        "run": case_ui9_confirm_dialog_takes_focus_and_gives_it_back,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-10 a menu moves with the arrow keys",
        "run": case_ui10_the_menu_moves_with_the_arrow_keys,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-11 a confirmation inside a drawer does not fight it",
        "run": case_ui11_a_confirmation_inside_a_drawer_does_not_fight_it,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-12 a deep link opens the page it names",
        "run": case_ui12_a_deep_link_opens_the_page_it_names,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-13 a catalogue row says no tier rather than a dash",
        "run": case_ui13_a_catalogue_row_says_no_tier_rather_than_a_dash,
        "query": PROVIDER_CATALOGUE_QUERY,
    },
    {
        "label": "UI-14 a select inside a drawer keeps its focus",
        "run": case_ui14_a_select_inside_a_drawer_keeps_its_focus,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-15 the link that started the application opens its page",
        "run": case_ui15_the_link_that_started_the_application_opens_its_page,
        "query": {**CUTOVER_QUERY, "deepLink": "zroutery://providers"},
    },
    {
        "label": "UI-16 a build without the opencode stack offers its kinds",
        "run": case_ui16_a_build_without_the_opencode_stack_offers_its_kinds,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-17 a panel backed balance is shown and askable",
        "run": case_ui17_a_panel_backed_balance_is_shown_and_askable,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-18 a backend failure is restated in chinese",
        "run": case_ui18_a_backend_failure_is_restated_in_chinese,
        "query": {**CUTOVER_QUERY, "lang": "zh"},
    },
    {
        "label": "UI-19 a decision provider offers its own settings",
        "run": case_ui19_a_decision_provider_offers_its_own_settings,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-20 the auto mode editor names the decision answer",
        "run": case_ui20_the_auto_mode_editor_names_the_decision_answer,
        "query": CUTOVER_QUERY,
    },
    {
        "label": "UI-21 the auto mode pool marks a decision candidate",
        "run": case_ui21_the_auto_mode_pool_marks_a_decision_candidate,
    },
    {
        "label": "UI-22 one click adds the Zen Jev preset",
        "run": case_ui22_one_click_adds_the_zen_jev_preset,
    },
    {
        "label": "UI-23 rename moves the references it changed",
        "run": case_ui23_rename_moves_the_references_it_changed,
    },
    {
        "label": "UI-24 catalogue import adds several models in one save",
        "run": case_ui24_catalogue_import_adds_several_models,
        "query": {"catalogues": {"deepseek": []}},
    },
    {
        "label": "UI-25 the browser token capture runs and cancels",
        "run": case_ui25_the_browser_token_capture_runs_and_cancels,
        "query": ACCOUNT_QUERY,
    },
    {"label": "UI-26 client menu preview, confirmation and stale reply isolation", "run": case_ui26_client_menu_preview_and_apply},
    {"label": "UI-35 takeover release confirms the current strategy", "run": case_ui35_takeover_release_uses_current_strategy},
    {"label": "UI-42 takeover prerequisites are shared and linkable", "run": case_ui42_takeover_prerequisites_are_shared_and_linkable},
    {
        "label": "UI-31 the add form lands in view and takes focus",
        "run": case_ui31_the_add_form_lands_in_view_and_takes_focus,
        "query": {"stress": 600},
    },
    {
        "label": "UI-39 the batch bar disables several models in one save",
        "run": case_ui39_the_batch_bar_disables_several_models,
    },
    {
        "label": "UI-40 the batch bar sets one tier and skips decision models",
        "run": case_ui40_the_batch_bar_sets_one_tier_and_skips_decision_models,
    },
    {
        "label": "UI-41 batch delete lists and clears Auto Mode and vision references",
        "run": case_ui41_batch_delete_lists_and_clears_references,
    },
    {"label": "UI-33 failed page operations keep honest feedback", "run": case_ui33_page_feedback},
    {"label": "UI-34 chart keyboard reads current daily reports", "run": case_ui34_chart_keyboard, "query": {"usageDays": CHART_DAYS}},
    {"label": "UI-43 legacy appearance migrates into the document once", "run": case_ui43_legacy_appearance_migrates_once},
    {"label": "UI-36 chart date removal and return keeps normalized selection", "run": case_ui36_chart_date_returns, "query": {"usageDays": CHART_DAYS}},
    {"label": "UI-37 chart ranges shrink and expand in bars and line", "run": case_ui37_chart_range_cycle, "query": {"usageDays": CHART_RANGE_DAYS}},
    {"label": "UI-38 chart recovers from quiet data and zero Tokens", "run": case_ui38_chart_quiet_recovery, "query": {"usageDays": CHART_DAYS}},
)


def select_cases(cases, argv) -> list[dict]:
    if not argv:
        return list(cases)
    flag, _, pattern = argv[0].partition("=")
    if len(argv) != 1 or flag != "--only" or not pattern.strip():
        raise ValueError("use one nonempty --only= filter")
    return [spec for spec in cases if pattern in spec["label"]]


def timed_out(error: Exception) -> bool:
    # CDP and open_page signal deadlines as ProtocolError, unlike socket reads.
    if isinstance(error, urllib.error.URLError):
        error = error.reason
    message = str(error)
    return isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) or (isinstance(error, ProtocolError) and (
        message.startswith(("no reply to ", "timed out after ", "timed out opening "))
        or message in {
            "the browser exposed no DevTools page target",
            "the seeded state was never accepted",
            "the dashboard never came back after a reload",
            "the dashboard readiness timed out after a reload",
            "the case command audit was never ready",
        }
        or (message.endswith(" timed out") and not message.startswith("the page raised:"))
    ))


def report_problems(label, failures, interruptions) -> int:
    if not failures and not interruptions:
        return 0
    timeout = any(timed_out(error) for _, error in interruptions)
    print("%s %s" % ("UNRUN:" if timeout else "FAIL", label))
    for problem in failures:
        print("       %s" % problem)
    for problem, _ in interruptions:
        print("       %s" % problem)
    return 2 if timeout else 1


def collect_outgoing_audit(devtools, audit, label) -> int:
    """Attribute late target evidence to the case that owned that target."""
    known_failures = len(audit.failures)
    known_interruptions = len(audit.interruptions)
    audit.collect(devtools)
    return report_problems(
        label + " (outgoing target audit)", audit.failures[known_failures:],
        audit.interruptions[known_interruptions:],
    )


def drive_attempt(devtools, spec, audit, fresh) -> bool:
    """Only a thrown driver error triggers a fresh diagnostic attempt."""
    with audit.scope(), attempt_audit() as observed:
        try:
            begin_case(devtools, audit.case_id, retain_document=fresh)
            audit.bound = True
            reload(devtools)
            audit.failures.extend(spec["run"](devtools))
            return True
        except DRIVER_ERRORS as error:
            audit.interruptions.append(("attempt %d incomplete: %s" % (audit.attempt, error), error))
            return False
        finally:
            # A reused tab still belongs to the preceding case if binding failed.
            if fresh or audit.bound:
                audit.collect(devtools)
            for operation, error in observed:
                if not any(previous is error for _, previous in audit.interruptions):
                    message = "attempt %d incomplete in %s: %s" % (audit.attempt, operation, error)
                    audit.interruptions.append((message, error))


def main() -> int:
    # The console has to be able to print what the gate found.
    #
    # A failure message that names a Chinese sentence cannot be reported on a
    # console that cannot encode it, and the encoding error hides the finding
    # behind a crash: the gate reports a crash instead of a failure, which is
    # a report about the harness rather than about the product. This case
    # reads the page in Chinese on purpose, so it needs this.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass

    try:
        selected = select_cases(CASES, sys.argv[1:])
    except ValueError as error:
        print("UNRUN interaction selection: %s" % error)
        return 2
    if not selected:
        print("UNRUN interaction selection: no cases matched --only")
        return 2

    if not os.path.exists(os.path.join(DIST, "index.html")):
        print("UNRUN: ui/dist is missing. Run `pnpm --dir ui build` first")
        return 2
    browser = find_chromium()
    if not browser:
        print("UNRUN: no Chromium based browser found")
        return 2

    stage = profile = None
    server = browser_proc = devtools = None
    exit_code = 0
    completed = 0
    lifecycle_complete = True
    run_id = uuid.uuid4().hex

    def cleanup(name, action):
        nonlocal exit_code
        try:
            action()
        except Exception as error:
            print("UNRUN interaction completion: %s: %s" % (name, error))
            exit_code = max(exit_code, 2)
            return False
        return True

    def release_target():
        nonlocal devtools, browser_proc, lifecycle_complete
        closed = devtools is None or cleanup("DevTools.close", devtools.close)
        devtools = None
        if browser_proc is not None:
            lifecycle_complete = cleanup("browser", lambda: stop_browser(browser_proc))
            browser_proc = None
        return closed and lifecycle_complete

    try:
        stage = tempfile.mkdtemp(prefix="zr-interaction-")
        stage_page(stage)
        server, port = serve(stage)
        profile = tempfile.mkdtemp(prefix="zr-interaction-profile-")
        debugging_port = free_port()
        url = "http://127.0.0.1:%d/" % port
        browser_proc = launch(profile, debugging_port, url)
        devtools = connect(debugging_port, url)
        for index, spec in enumerate(selected):
            label = spec["label"]
            audit = CommandAudit("%s:%d" % (run_id, index))
            query = spec.get("query") or {}
            params = urllib.parse.urlencode({name: json.dumps(value) for name, value in query.items()},
                                            quote_via=urllib.parse.quote)
            case_url = "%s?%s" % (url, params) if params else url
            try:
                # A first query case replaces the bootstrap target before its
                # assertions. Preserve that target's startup evidence too.
                if index == 0 and query:
                    try:
                        begin_case(devtools, audit.case_id, retain_document=True)
                        audit.bound = True
                    except DRIVER_ERRORS as error:
                        audit.interruptions.append(("bootstrap audit incomplete: %s" % error, error))
                    audit.collect(devtools)
                for attempt in range(1, 4):
                    replace = bool(query) or attempt > 1
                    if replace:
                        if not release_target():
                            raise LifecycleIncomplete("could not release the outgoing target")
                        audit.bound = False
                        browser_proc = launch(profile, debugging_port, case_url)
                        devtools = connect(debugging_port, case_url)
                    audit.attempt = attempt
                    if drive_attempt(devtools, spec, audit, fresh=index == 0 or replace):
                        completed += 1
                        break
            finally:
                # Even a failed reconnect must report every earlier attempt.
                result = report_problems(label, audit.failures, audit.interruptions)
                if devtools is not None and audit.bound:
                    result = max(result, collect_outgoing_audit(devtools, audit, label))
                exit_code = max(exit_code, result)
            if not result:
                print("PASS %s" % label)
    except LifecycleIncomplete as error:
        print("UNRUN interaction completion: %s" % error)
        exit_code = max(exit_code, 2)
    except DRIVER_ERRORS as error:
        timeout = timed_out(error)
        print("%s the interaction test could not run: %s" % ("UNRUN:" if timeout else "FAIL", error))
        exit_code = max(exit_code, 2 if timeout else 1)
    finally:
        release_target()
        if server is not None:
            cleanup("server.shutdown", server.shutdown)
            cleanup("server.server_close", server.server_close)
        if lifecycle_complete:
            if profile is not None:
                cleanup("profile.remove", lambda: shutil.rmtree(profile))
            if stage is not None:
                cleanup("stage.remove", lambda: shutil.rmtree(stage))
        else:
            print("retained browser profile and staged page for diagnosis: %s, %s" % (profile, stage))

    if completed != len(selected):
        print("UNRUN interaction cases: completed %d of %d selected" % (completed, len(selected)))
        exit_code = exit_code or 2

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
