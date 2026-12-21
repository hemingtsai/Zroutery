"""Overview outcomes, standby and imported activity, and chart navigation."""
from __future__ import annotations

import json
import urllib.parse
from cdp_client import DevTools
from .driver import open_page, seed, reload


def case_ui28_standby_usage_is_read_only(devtools: DevTools) -> list[str]:
    """The standby usage source is separate, labelled and has no local actions."""
    failures: list[str] = []
    seed(devtools)
    open_page(devtools, "activity")
    devtools.wait_for(
        "document.querySelectorAll('.usage-source-row [role=radio]').length === 2",
        "local and standby usage sources",
    )
    local_actions = devtools.evaluate(
        "document.querySelectorAll('[data-panel=usage] .section-head .linky').length"
    )
    if local_actions != 2:
        failures.append("local usage did not offer both export and import actions: %d" % local_actions)
    local_clear = devtools.evaluate(
        "document.querySelectorAll('[data-panel=usage] .section table button[aria-label^=\"Clear usage history for\"]').length"
    )
    if local_clear < 1:
        failures.append("local usage did not offer its per-client clear action")
    if devtools.evaluate("document.querySelector('.kpi-row .kpi-value')?.textContent") != "1":
        failures.append("the local view did not show the local request count")

    devtools.click_selector(".usage-source-row [role=radio]", 1)
    devtools.wait_for(
        "document.querySelectorAll('.usage-source-row [role=radio]')[1]?.getAttribute('aria-checked') === 'true'",
        "the standby source to be selected",
    )
    devtools.wait_for(
        "document.querySelector('.timeline-item .timeline-provider')?.textContent?.includes('Standby fixture') === true",
        "the standby request row",
    )
    labels = devtools.evaluate(
        "document.querySelectorAll('.timeline-item .timeline-provider').length"
    )
    if labels < 2:
        failures.append("standby row did not carry an upstream and source label")
    if not devtools.evaluate("[...document.querySelectorAll('.ledger-name')].some(el => el.textContent.includes('Standby fixture'))"):
        failures.append("standby ledger omitted the client's visible keyboard filter")
    # The ledger's own cuts are disclosures now; this case is about the stray
    # client list, so the selector names that block instead of taking the
    # first disclosure head in the pane.
    devtools.click_selector('[data-panel=usage] .stray-clients .disclosure-head')
    devtools.wait_for("document.querySelector('[data-panel=usage] .stray-clients .disclosure-head')?.getAttribute('aria-expanded') === 'true'", "standby stray clients to expand")
    if not devtools.evaluate("[...document.querySelectorAll('.ledger-name')].some(el => el.textContent.includes('Standby failed client'))"):
        failures.append("standby stray client has no visible identity or keyboard filter")
    standby_actions = devtools.evaluate(
        "document.querySelectorAll('[data-panel=usage] .section-head .linky').length"
    )
    if standby_actions != 0:
        failures.append("standby usage still offered local export/import actions: %d" % standby_actions)
    standby_clear = devtools.evaluate(
        "document.querySelectorAll('[data-panel=usage] .section table button[aria-label^=\"Clear usage history for\"]').length"
    )
    if standby_clear != 0:
        failures.append("standby usage still offered a local clear action: %d" % standby_clear)
    if devtools.evaluate("document.querySelector('.kpi-row .kpi-value')?.textContent") != "2":
        failures.append("the standby view did not show the standby request count")

    devtools.click_selector(".usage-source-row .linky")
    devtools.wait_for(
        "window.__zrStub.log('choose_standby_usage_database').length === 1",
        "the standby database picker to be invoked",
    )
    # The device switch is page-level, above the pane: it chooses whose history
    # every figure below it belongs to. Its record of the chosen file is the
    # line that follows it, not a hint inside the tab panel.
    devtools.wait_for(
        "(document.querySelector('.usage-source-row').nextElementSibling?.textContent || '').includes('C:/fixture/standby/runtime.sqlite3')",
        "the selected standby database path",
    )
    devtools.click_selector(".usage-source-row [role=radio]", 0)
    devtools.wait_for(
        "document.querySelectorAll('.usage-source-row [role=radio]')[0]?.getAttribute('aria-checked') === 'true'",
        "the local source to return",
    )
    local_again = devtools.evaluate(
        "document.querySelectorAll('[data-panel=usage] .section-head .linky').length"
    )
    if local_again != 2:
        failures.append("returning to local usage did not restore export/import: %d" % local_again)
    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui30_imported_history_is_previewed_before_it_is_written(devtools: DevTools) -> list[str]:
    """Another tool's history is previewed, confirmed, reported, then clearable.

    The order matters more than the numbers: a preview that wrote, a commit
    that ran before the confirmation, or a clear that skipped its dialog would
    each be a way for a person's history to change without them agreeing to it.
    """
    failures: list[str] = []
    seed(devtools)
    open_page(devtools, "activity")
    row = '.usage-source-row[aria-label="Imported history"]'
    devtools.wait_for(
        "Boolean(document.querySelector('%s .linky'))" % row,
        "the import entry point",
    )

    devtools.click_selector("%s .linky" % row)
    devtools.wait_for(
        "Array.from(document.querySelectorAll('.drawer .controls button')).some((b) => b.textContent === 'Choose database file…')",
        "the database file picker",
    )
    offered = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer .controls button')).map((b) => b.textContent)"
    )
    if offered[:2] != ["Choose database file…", "Choose transcripts folder…"]:
        failures.append("the drawer did not offer both history sources: %r" % (offered,))
    if devtools.evaluate("window.__zrStub.log('pick_usage_history_source').length") != 0:
        failures.append("opening the drawer opened a file dialog before anyone asked")

    devtools.wait_for(
        "document.querySelectorAll('.drawer .import-source-list li').length === 2",
        "the discovered history sources",
    )
    listed = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer .import-source-list li')).map((li) => li.textContent)"
    )
    if "CC Switch" not in listed[0] or "used before" not in listed[0]:
        failures.append("the recently used source was not listed first: %r" % (listed,))
    if "Claude Code" not in listed[1]:
        failures.append("the transcripts folder was not offered: %r" % (listed,))

    devtools.click_selector(".drawer .import-source-option", 0)
    devtools.wait_for(
        "window.__zrStub.log('preview_usage_history_import').length === 1",
        "the import preview",
    )
    if devtools.evaluate("window.__zrStub.log('pick_usage_history_source').length") != 0:
        failures.append("a source found on this machine still opened a file dialog")
    chosen = devtools.evaluate(
        "(window.__zrStub.last('preview_usage_history_import')||{args:{}}).args.path"
    )
    if chosen != "C:/fixture/cc-switch.db":
        failures.append("the preview did not read the database that was listed: %r" % (chosen,))
    if "(CC Switch)" not in " ".join(
        devtools.evaluate(
            "Array.from(document.querySelectorAll('.drawer .field-hint')).map((p) => p.textContent)"
        )
    ):
        failures.append("the preview did not say which adapter read the source")
    counts = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer .import-metrics .kpi-value')).map((node) => node.textContent)"
    )
    if counts != ["412", "7", "3", "14", "0"]:
        failures.append("the preview did not report the source's own counts: %r" % (counts,))
    if devtools.evaluate("window.__zrStub.log('commit_usage_history_import').length") != 0:
        failures.append("showing a preview stored the history before anyone confirmed it")

    devtools.click_selector(".drawer .controls button", 0)
    devtools.wait_for(
        "window.__zrStub.log('commit_usage_history_import').length === 1",
        "the confirmed import",
    )
    devtools.wait_for(
        "(document.querySelector('.drawer')?.textContent || '').includes('Stored 419 new rows')",
        "the import report",
    )
    binding = devtools.evaluate("window.__zrStub.last('commit_usage_history_import').args")
    preview_args = devtools.evaluate("window.__zrStub.last('preview_usage_history_import').args")
    if binding.get("runId") != preview_args.get("runId") or binding.get("fingerprint") != "fixture-" + preview_args.get("runId", ""):
        failures.append("confirmation did not bind to the exact saved preview: %r" % binding)
    if "path" in binding:
        failures.append("confirmation reopens a path instead of the saved preview")
    devtools.wait_for(
        "(document.querySelector('%s')?.textContent || '').includes('416 of these imported')" % row,
        "the standing imported total",
    )
    # The page's period is a claim about what its totals cover. After an import
    # that is no longer only this device's ledger, so the lede names the older
    # start; the imported figures themselves stay in their own row. The fixture
    # keeps that start outside the loaded window, so reading `days[0]` would
    # name the wrong day and fail here.
    lede = devtools.evaluate("document.querySelector('.page-head .lede')?.textContent || ''")
    start = devtools.evaluate(
        "new Date(2025, 9, 31).toLocaleDateString([], {dateStyle: 'medium'})"
    )
    if "imported history starts" not in lede or start not in lede:
        failures.append(
            "the lede did not name where the imported history begins (%r): %r"
            % (start, lede)
        )
    page_text = devtools.evaluate("document.body.textContent || ''")
    if "plus imported history" not in page_text:
        failures.append("the traffic hint did not say the curve includes imported history")
    if "This split counts this device's live ledger" not in page_text:
        failures.append("the ledger did not say which cut the imported rows are missing from")

    after_commit = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer .controls button')).map((b) => b.textContent)"
    )
    if after_commit[:1] != ["Choose database file…"] or "Clear imported history" not in after_commit:
        failures.append("the drawer did not offer another source and a clear: %r" % (after_commit,))
    devtools.click_selector(".drawer .controls button", after_commit.index("Clear imported history"))
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the clear confirmation")
    if devtools.evaluate("window.__zrStub.log('clear_imported_usage').length") != 0:
        failures.append("the imported history was cleared before the confirmation")
    devtools.click_selector(".confirm-actions button", 1)
    devtools.wait_for(
        "window.__zrStub.log('clear_imported_usage').length === 1",
        "the confirmed clear",
    )
    devtools.wait_for(
        "!(document.querySelector('%s')?.textContent || '').includes('416 of these imported')" % row,
        "the imported total to disappear",
    )
    lede = devtools.evaluate("document.querySelector('.page-head .lede')?.textContent || ''")
    if "imported history starts" in lede:
        failures.append("the lede kept claiming imported coverage after the clear: %r" % (lede,))

    # The folder button asks the backend for a directory, and the transcripts
    # adapter is the one that answers: the counts and the label both change, so
    # a wiring mistake between the two entry points would show here.
    devtools.click_selector(".drawer .controls button", 1)
    devtools.wait_for(
        "window.__zrStub.log('preview_usage_history_import').length === 2",
        "the transcripts preview",
    )
    folder_kind = devtools.evaluate(
        "(window.__zrStub.last('pick_usage_history_source')||{args:{}}).args.kind"
    )
    if folder_kind != "folder":
        failures.append("the folder button did not ask for a directory: %r" % (folder_kind,))
    folder_path = devtools.evaluate(
        "(window.__zrStub.last('preview_usage_history_import')||{args:{}}).args.path"
    )
    if folder_path != "C:/fixture/.claude/projects":
        failures.append("the preview did not read the folder that was chosen: %r" % (folder_path,))
    folder_counts = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer .import-metrics .kpi-value')).map((node) => node.textContent)"
    )
    if folder_counts != ["86", "0", "0", "86", "0"]:
        failures.append("the transcripts preview reported the wrong counts: %r" % (folder_counts,))
    if "(Claude Code)" not in " ".join(
        devtools.evaluate(
            "Array.from(document.querySelectorAll('.drawer .field-hint')).map((p) => p.textContent)"
        )
    ):
        failures.append("the transcripts preview did not say which adapter read the source")
    if devtools.evaluate("window.__zrStub.log('commit_usage_history_import').length") != 1:
        failures.append("the second preview stored history before anyone confirmed it")

    devtools.click_selector(".drawer .controls button", 1)
    devtools.wait_for(
        "Array.from(document.querySelectorAll('.drawer .controls button')).some((b) => b.textContent === 'Choose database file…')",
        "the drawer to return to its picker",
    )
    if devtools.evaluate("window.__zrStub.log('cancel_usage_history_import').length") != 1:
        failures.append("cancel dismissed the preview without discarding its stage")
    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui32_overview_outcomes(devtools: DevTools) -> list[str]:
    """Recent outcomes are readable in words and keep their Activity door."""
    failures = []
    boundary = urllib.parse.urlsplit(devtools.evaluate("location.href"))
    boundary_query = urllib.parse.parse_qs(boundary.query, keep_blank_values=True)
    for name in ("mode", "recent"):
        boundary_query.pop(name, None)
    boundary_url = urllib.parse.urlunsplit(boundary._replace(query=urllib.parse.urlencode(boundary_query, doseq=True)))
    try:
        for mode in ("geek", "simple"):
            url = urllib.parse.urlsplit(devtools.evaluate("location.href"))
            query = urllib.parse.parse_qs(url.query)
            query["mode"] = [mode]
            devtools.call("Page.navigate", {"url": urllib.parse.urlunsplit(url._replace(query=urllib.parse.urlencode(query, doseq=True)))})
            devtools.wait_for(
                "Boolean(window.__zrStub) && window.__zrStub.state.config.appearance?.mode === %s"
                " && document.readyState === 'complete'" % json.dumps(mode),
                "the requested Overview mode",
            )
            reload(devtools)
            devtools.wait_for("document.querySelectorAll('.timeline-item').length === 2", "Overview recent requests")
            provider_rows = devtools.evaluate("document.querySelectorAll('.page .list-row').length")
            if (provider_rows > 0) != (mode == "simple"):
                failures.append("Overview did not render the requested %s mode" % mode)
            outcomes = devtools.evaluate("""[...document.querySelectorAll('.timeline-outcome .dot-label')].map(el => ({
              text: el.textContent.trim(), hidden: !!el.querySelector('.visually-hidden'),
              width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height
            }))""")
            if [item["text"] for item in outcomes] != ["Succeeded", "Failed"] or any(
                item["hidden"] or item["width"] <= 0 or item["height"] <= 0 for item in outcomes
            ):
                failures.append("%s Overview outcomes are not visible words: %r" % (mode, outcomes))
            if devtools.evaluate("window.__zrStub.log('save_config').length"):
                failures.append("reading Overview wrote configuration")
        devtools.click_selector(".section:last-child .section-head button.linky")
        devtools.wait_for("document.querySelector('[data-page=activity]')?.getAttribute('aria-current') === 'page'", "All activity destination")
        devtools.wait_for("document.querySelectorAll('.timeline-time time[datetime]').length === 2", "Activity dated request rows after the lazy page mounts")
        outcomes = devtools.evaluate("[...document.querySelectorAll('.timeline-outcome .dot-label')].map(el => ({text: el.textContent.trim(), hidden: !!el.querySelector('.visually-hidden')}))")
        if [item["text"] for item in outcomes] != ["Succeeded", "Failed"] or any(item["hidden"] for item in outcomes):
            failures.append("Activity did not preserve visible outcomes for an HTTP 200 stream failure: %r" % outcomes)
        if devtools.evaluate("document.querySelectorAll('.timeline-time time[datetime]').length") != 2:
            failures.append("Activity request rows do not expose their dates")
    finally:
        # The harness pins the mode from the query on every load. Remove this
        # case's fixture before restoring the shared Geek boundary, including on
        # a failed case.
        devtools.evaluate('history.replaceState(null, "", %s)' % json.dumps(boundary_url))
        reload(devtools)
    return failures


OVERVIEW_RECENT = [
    {
        "id": "overview-success" if ok else "overview-failure",
        "at": "2026-12-04T10:24:58Z",
        "ingress": "anthropic",
        "kind": "main",
        "requested_model": "standard",
        "resolved_model": "deepseek-deepseek-chat",
        "model_name": "DeepSeek Chat",
        "provider_name": "DeepSeek",
        "stream": True,
        "status": 200,
        "ok": ok,
        "error": None if ok else "stream interrupted",
        "latency_ms": 940,
        "ttft_ms": 210,
        "usage": {"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0, "reasoning_tokens": 0},
        "cost": None,
        "attempts": 1,
    }
    for ok in (True, False)
]


def case_ui34_chart_keyboard(devtools: DevTools) -> list[str]:
    """One keyboard stop reads current daily data after report polling."""
    failures = []
    open_page(devtools, "activity")
    devtools.wait_for("document.querySelector('.chart-figure[tabindex=\"0\"]') !== null", "chart keyboard stop")
    # Use the shared native-order walker, as all existing keyboard cases do.
    devtools.click_selector('.chart-toolbar [role=radio]', 3)
    for _ in range(8):
        devtools.press_tab()
        if devtools.evaluate("document.activeElement?.matches('.chart-figure')"):
            break
    if not devtools.evaluate("document.activeElement?.matches('.chart-figure')"):
        return ["the chart was not reachable through keyboard Tab"]
    devtools.key("Home", "Home", 36)
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-01')", "first day")
    devtools.key("End", "End", 35)
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-03')", "last day")
    devtools.key("ArrowLeft", "ArrowLeft", 37)
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-02')", "previous day")
    devtools.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 1, "y": 1})
    if not devtools.evaluate("document.querySelector('figcaption')?.textContent.includes('2026-01-02')"):
        failures.append("leaving with the pointer cleared the keyboard reading")
    devtools.evaluate("window.__zrStub.state.usageDays[1].requests = 30")
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('30')", "selected day's refreshed report", timeout=25)
    if not devtools.evaluate("document.querySelector('.chart-card')?.textContent.includes('30')"):
        failures.append("the focused chart card retained the old report's day")
    devtools.evaluate("window.__zrStub.state.usageDays = window.__zrStub.state.usageDays.slice(2)")
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-03')", "selection after its date leaves the report", timeout=25)
    devtools.key("ArrowLeft", "ArrowLeft", 37)
    if not devtools.evaluate("document.querySelector('figcaption')?.textContent.includes('2026-01-03')"):
        failures.append("day navigation used an expired selection after the report shrank")
    devtools.evaluate("window.__zrStub.reset()")
    return failures


CHART_DAYS = [
    {"day": "2026-01-0%d" % day, "requests": day, "failures": 0,
     "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0,
     "cache_write_tokens": 0, "unpriced_requests": 0, "cost": {}}
    for day in (1, 2, 3)
]


def chart_keyboard_entry(devtools: DevTools) -> list[str]:
    """Enter from Requests with native Tab and observe trusted key delivery."""
    devtools.click_selector('.chart-toolbar [role=radio]', 3)
    devtools.evaluate("""(() => {
        window.__zrNativeTabs = [];
        document.addEventListener('keydown', function observe(event) {
            if (event.key === 'Tab') window.__zrNativeTabs.push(event.isTrusted);
            else document.removeEventListener('keydown', observe, true);
        }, true);
    })()""")
    for _ in range(8):
        devtools.key("Tab", "Tab", 9)
        if devtools.evaluate("document.activeElement?.matches('.chart-figure')"):
            break
    if not devtools.evaluate("document.activeElement?.matches('.chart-figure')"):
        return ["the chart was not reachable by native CDP Tab"]
    if not devtools.evaluate("window.__zrNativeTabs.length > 0 && window.__zrNativeTabs.every(Boolean)"):
        return ["chart entry did not deliver trusted native Tab keydown events"]
    return []


def case_ui36_chart_date_returns(devtools: DevTools) -> list[str]:
    """A report may remove a date and later restore it without reviving selection."""
    open_page(devtools, "activity")
    devtools.wait_for("document.querySelector('.chart-figure') !== null", "chart before date cycle")
    failures = chart_keyboard_entry(devtools)
    if failures:
        return failures
    devtools.key("Home", "Home", 36)
    devtools.key("ArrowRight", "ArrowRight", 39)
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-02')", "selected middle date")
    devtools.evaluate("window.__zrStub.state.usageDays = window.__zrStub.state.usageDays.filter(day => day.day !== '2026-01-02')")
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-03')", "removed date falls back to latest", timeout=25)
    devtools.evaluate("window.__zrStub.state.usageDays = %s" % json.dumps(CHART_DAYS))
    # Wait for the restored report itself, not a stale caption from before polling.
    devtools.wait_for("document.querySelectorAll('.usage-chart rect[data-level]').length === 3", "removed date returns to report", timeout=25)
    if not devtools.evaluate(
        "document.querySelector('figcaption')?.textContent.includes('2026-01-03') && "
        "document.querySelector('.chart-card-day')?.textContent === '2026-01-03'"
    ):
        failures.append("restoring a report date resurrected its expired selection")
    devtools.key("ArrowLeft", "ArrowLeft", 37)
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-02')", "restored date is explicitly navigable")
    return failures


def case_ui37_chart_range_cycle(devtools: DevTools) -> list[str]:
    """Real range controls change visible days in bars and line views."""
    failures = []
    open_page(devtools, "activity")
    devtools.wait_for("document.querySelector('.chart-figure') !== null", "chart before range cycle")
    for style_index, marker in ((1, ".chart-bar"), (2, ".chart-line")):
        devtools.click_selector('.chart-toolbar [role=radio]', style_index)
        devtools.wait_for("document.querySelector(%s) !== null" % json.dumps(marker), "selected chart style")
        for range_index, first_day in ((1, "2026-01-01"), (0, "2026-01-08"), (1, "2026-01-01")):
            devtools.click_selector('.chart-toolbar [role=radio]', 5 + range_index)
            devtools.wait_for(
                "document.querySelectorAll('.chart-toolbar [role=radio]')[%d]?.getAttribute('aria-checked') === 'true'" % (5 + range_index),
                "range control selected",
            )
            if devtools.evaluate("document.querySelector('.chart-card') !== null"):
                failures.append("changing range left a stale keyboard card visible")
            failures += chart_keyboard_entry(devtools)
            if failures:
                return failures
            devtools.key("Home", "Home", 36)
            devtools.wait_for("document.querySelector('figcaption')?.textContent.includes(%s)" % json.dumps(first_day), "first day in selected range")
            devtools.key("End", "End", 35)
            devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-14')", "last day in selected range")
        devtools.key("Home", "Home", 36)
        devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-01')", "oldest focused date before range expiry")
        # This synthetic click invokes the actual range handler while preserving
        # chart focus, which is needed to observe stale-selection normalization.
        devtools.evaluate("document.querySelectorAll('.chart-toolbar [role=radio]')[5].click()")
        devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-14')", "focused date normalizes after range shrinks")
        if not devtools.evaluate("document.activeElement?.matches('.chart-figure')"):
            failures.append("the focused range-normalization probe unexpectedly blurred the chart")
        devtools.evaluate("document.querySelectorAll('.chart-toolbar [role=radio]')[6].click()")
        shape = ".chart-bar" if style_index == 1 else '.usage-chart rect[fill="transparent"]'
        devtools.wait_for("document.querySelectorAll(%s).length === 14" % json.dumps(shape), "expanded range rendered fourteen days")
        if not devtools.evaluate(
            "document.querySelector('figcaption')?.textContent.includes('2026-01-14') && "
            "document.querySelector('.chart-card-day')?.textContent === '2026-01-14'"
        ):
            failures.append("expanding the range resurrected a focused date that had expired")
    return failures


def case_ui38_chart_quiet_recovery(devtools: DevTools) -> list[str]:
    """Zero reports clear selection; restored data needs a new keyboard entry."""
    open_page(devtools, "activity")
    devtools.wait_for("document.querySelector('.chart-figure') !== null", "chart before quiet cycle")
    failures = chart_keyboard_entry(devtools)
    if failures:
        return failures
    devtools.key("Home", "Home", 36)
    devtools.wait_for("document.querySelector('.chart-card-day')?.textContent === '2026-01-01'", "keyboard card before quiet")
    devtools.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 1, "y": 1})
    devtools.evaluate("window.__zrStub.state.usageDays = window.__zrStub.state.usageDays.map(day => ({...day, requests: 0}))")
    devtools.wait_for(
        "document.querySelector('.chart-figure') === null && document.querySelector('.usage-charts .empty') !== null",
        "quiet report hides the chart", timeout=25,
    )
    if devtools.evaluate("document.querySelector('.chart-card') !== null"):
        failures.append("quiet report retained a stale chart card")
    devtools.evaluate("window.__zrStub.state.usageDays = %s" % json.dumps(CHART_DAYS))
    devtools.wait_for("document.querySelector('.chart-figure') !== null", "chart restores after quiet report", timeout=25)
    if devtools.evaluate("document.querySelector('.chart-card') !== null || /2026-01-/.test(document.querySelector('figcaption')?.textContent || '')"):
        failures.append("restoring quiet data resurrected a cleared keyboard reading")
    failures += chart_keyboard_entry(devtools)
    if failures:
        return failures
    devtools.wait_for("document.querySelector('figcaption')?.textContent.includes('2026-01-03')", "new focus reads latest restored day")
    devtools.click_selector('.chart-toolbar [role=radio]', 4)
    devtools.wait_for("document.querySelector('.chart-figure') === null", "zero Tokens is quiet")
    devtools.click_selector('.chart-toolbar [role=radio]', 3)
    devtools.wait_for("document.querySelector('.chart-figure') !== null", "Requests restores chart")
    return failures


CHART_RANGE_DAYS = [
    {**CHART_DAYS[0], "day": "2026-01-%02d" % day, "requests": day}
    for day in range(1, 15)
]
