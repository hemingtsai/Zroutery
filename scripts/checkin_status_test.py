"""Verify live check-in completion updates the built accounts page without focus.

Uses the existing isolated Chromium and fake-IPC interaction harness. No real
account, browser profile, gateway or upstream service is accessed.
"""

from __future__ import annotations

import copy
import sys

import ui_interaction_test as ui


def completed_without_focus(devtools: ui.DevTools) -> list[str]:
    account = copy.deepcopy(ui.ACCOUNT_QUERY["account"])
    account["checkin"][0].update(
        phase="waiting_for_user", browser_held=True, awaiting_user=True
    )
    ui.seed(devtools, account=account)
    ui.open_page(devtools, "accounts")
    devtools.wait_for(
        "Boolean(document.querySelector('.account-maint')) && "
        "document.querySelector('.account-maint').innerText.includes('verification')",
        "the live check-in row",
    )

    # Change only the fake backend. No focus, visibility or gateway event tells
    # React about the completion; the accounts page must observe it on its own.
    devtools.evaluate(
        """(() => {
          window.__zrSnapshotReads = 0;
          const invoke = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
            if (cmd === 'get_snapshot') window.__zrSnapshotReads += 1;
            return invoke(cmd, args);
          };
          Object.assign(window.__zrStub.state.account.checkin[0], {
            phase: 'succeeded', browser_held: false, awaiting_user: false,
            last_completed_at: Math.floor(Date.now() / 1000),
          });
        })()"""
    )
    devtools.wait_for(
        "document.querySelector('.account-maint').innerText.includes('checked in') && "
        "!document.querySelector('.account-maint').innerText.includes('verification')",
        "automatic completion without returning focus",
        timeout=8.0,
    )
    failures = []
    reads = devtools.evaluate("window.__zrSnapshotReads")
    if not reads:
        failures.append("the completed view was not observed through a snapshot refresh")
    devtools.evaluate("new Promise(resolve => setTimeout(resolve, 3200))", await_promise=True)
    if devtools.evaluate("window.__zrSnapshotReads") != reads:
        failures.append("snapshot polling continued after the check-in settled")
    if devtools.evaluate(
        "window.__zrStub.state.commandLog.some(e => e.cmd === 'save_config')"
    ):
        failures.append("observing a check-in wrote the configuration")
    return failures


if __name__ == "__main__":
    ui.CASES = (
        {"label": "check-in completion refreshes without focus and stops polling", "run": completed_without_focus},
    )
    sys.exit(ui.main())
