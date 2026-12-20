"""Cutover, recovery, client setup and release strategy."""
from __future__ import annotations

import json
from cdp_client import DevTools
from .driver import open_page, seed
from .fixtures import CUTOVER_QUERY, CUTOVER_FAILED_QUERY


def case_ui7_cutover_confirmation_and_honest_rollback(devtools) -> list[str]:
    """Running a cutover, driven the way an operator drives it.

    Four properties, each of which the page can get wrong in a way a rendering
    fixture would not notice:

    1. A client this build cannot migrate renders a reason and *no* button, so
       the page never offers a control it cannot honour.
    2. Running a plan goes through a confirmation that names what it replaces.
    3. Nothing runs before the confirmation is answered.
    4. The run carries the preview's fingerprint to the backend. Without that
       argument the dialog is decoration: the plan the user read and the plan
       that runs are then only assumed to be the same one.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "cutover")
    devtools.wait_for("Boolean(document.querySelector('[data-panel=\"cutover\"] .list-row'))", "the cutover rows")

    # (1) Every agent is a row; the unmigratable one explains itself and offers
    # nothing to click.
    if devtools.evaluate("document.querySelectorAll('[data-panel=\"cutover\"] .list-row').length") != 5:
        failures.append(
            "expected 4 plan rows plus the record row, saw %d"
            % devtools.evaluate("document.querySelectorAll('[data-panel=\"cutover\"] .list-row').length")
        )
    body = devtools.evaluate("document.querySelector('[data-panel=\"cutover\"]').innerText")
    if "no migration adapter for gemini" not in body:
        failures.append("the client this build cannot migrate does not say why")

    gemini_buttons = devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('[data-panel="cutover"] .list-row')];
          const row = rows.find((r) => r.textContent.includes('gemini'));
          return row ? row.querySelectorAll('button').length : -1;
        })()
        """
    )
    if gemini_buttons != 0:
        failures.append(
            "the blocked client renders %d button(s); it must render none" % gemini_buttons
        )

    # (5) The plan is worded in the reader's language, with the values the
    # backend sent. The fixture's descriptions deliberately omit those values,
    # so a page that rendered the backend's English sentence instead of its own
    # would show a sentence with no port and no file in it — which is what
    # this checks for, and why the sentences are read out of the table's cells
    # rather than out of the page: the page also shows the client's own path,
    # and a whole-page search would find it there and pass for the wrong
    # reason.
    cells = devtools.evaluate(
        """
        [...document.querySelectorAll('[data-panel="cutover"] table td')].map((td) => td.textContent.trim())
        """
    )
    for expected in (
        "claude is still running",
        "port 8787 is free",
        "install the staged document over C:/Users/dev/.claude/settings.json",
        "confirm http://127.0.0.1:8787/health answers as Zroutery",
    ):
        if not any(expected in cell for cell in cells):
            failures.append(
                "the plan does not word the step with the values the backend sent: %r is in no "
                "cell of %r" % (expected, cells)
            )
    for backend_sentence in (
        "check whether the client is still running",
        "check that the port is free",
    ):
        if any(backend_sentence in cell for cell in cells):
            failures.append(
                "the plan shows the backend's own sentence (%r) instead of wording the step"
                % backend_sentence
            )

    # (2) One live run button per migratable client, and none for the blocked one.
    # Checked before anything runs: once the stub has moved the record to
    # `completed` the page correctly retires them all, so asserting afterwards
    # would assert the opposite of what is wanted.
    enabled_now = devtools.evaluate(
        """
        [...document.querySelectorAll('[data-panel="cutover"] button')]
          .filter((b) => b.textContent.includes('Run this cutover'))
          .filter((b) => !b.disabled)
          .length
        """
    )
    if enabled_now != 3:
        failures.append(
            "a record in `detected` must offer one live run button per migratable client (three of "
            "the four agents; gemini has no adapter); saw %d" % enabled_now
        )

    # (3) and (4) The run goes through a confirmation that carries the fingerprint.
    devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('[data-panel="cutover"] .list-row')];
          const row = rows.find((r) => r.textContent.includes('claude'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent.includes('Run this cutover'))
            .click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the cutover confirmation")
    if "Replace Claude Code's configuration?" not in devtools.evaluate(
        "document.querySelector('.confirm').innerText"
    ):
        failures.append("the confirmation does not name what it is about to replace")
    if devtools.evaluate(
        "window.__zrStub.state.commandLog.some((e) => e.cmd === 'migration_apply')"
    ):
        failures.append("the run was sent before the confirmation was answered")

    devtools.evaluate(
        """
        (() => {
          [...document.querySelectorAll('.confirm-actions button')]
            .find((b) => b.textContent.includes('Run this cutover'))
            .click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.state.commandLog.some((e) => e.cmd === 'migration_apply')",
        "the cutover command",
    )
    sent = devtools.evaluate(
        "JSON.stringify(window.__zrStub.state.commandLog.filter((e) => e.cmd === 'migration_apply')[0].args)"
    )
    if "fp-claude" not in sent:
        failures.append(
            "the confirmed run did not carry the preview's fingerprint, so the plan the user read "
            "is not provably the plan that ran: %s" % sent
        )

    # (4) The record admits one run, so there is no second one to offer.
    enabled = devtools.evaluate(
        """
        [...document.querySelectorAll('[data-panel="cutover"] button')]
          .filter((b) => b.textContent.includes('Run this cutover'))
          .filter((b) => !b.disabled)
          .length
        """
    )
    if enabled != 0:
        failures.append(
            "%d run button(s) are still live after the record ran; the machine takes Detected -> "
            "Prepared once" % enabled
        )
    return failures


def case_ui8_cutover_reports_a_bare_rollback_honestly(devtools) -> list[str]:
    """The undo, driven from the only state that permits one.

    The record is seeded `failed` with a snapshot, because `Failed -> RolledBack`
    is the only transition the state machine allows and a fixture in any other
    state would let the page pass while offering no undo at all.

    The answer the stub gives back is the one that matters: the machine reached
    `RolledBack` and no byte came back. `rollback_with` ignores a refused
    transition and restores the files anyway, and `MigrationResult::rolled_back`
    exists precisely because the state machine cannot tell the two apart — so a
    panel that reads `state` tells a user their configuration was restored when
    it was not. This is the assertion the page exists for.

    Split from UI-7 because a case is seeded by its URL and a reload re-seeds
    from that URL: one case cannot hold two different records.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_FAILED_QUERY)
    open_page(devtools, "cutover")
    devtools.wait_for(
        "document.querySelector('[data-panel=\"cutover\"] [data-state=\"failed\"]') !== null", "the failed record"
    )

    # The snapshot is what makes a rollback possible, and the record row has to
    # say there is one rather than leaving the button unexplained.
    if "1 file(s) captured" not in devtools.evaluate("document.querySelector('[data-panel=\"cutover\"]').innerText"):
        failures.append("the record row does not say what the snapshot holds")

    # A record that has run offers no second run: the machine takes
    # Detected -> Prepared once, so a second run would be refused by the engine
    # only after the snapshot was taken.
    enabled = devtools.evaluate(
        """
        [...document.querySelectorAll('[data-panel="cutover"] button')]
          .filter((b) => b.textContent.includes('Run this cutover'))
          .filter((b) => !b.disabled)
          .length
        """
    )
    if enabled != 0:
        failures.append(
            "%d run button(s) are still live on a record that has already run" % enabled
        )

    # The rollback goes through a confirmation that names what it will overwrite.
    devtools.evaluate(
        """
        (() => {
          const row = document.querySelector('[data-panel="cutover"] [data-state="failed"]');
          [...row.querySelectorAll('button')].find((b) => b.textContent.includes('Roll back')).click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the rollback confirmation")
    if "Put the configuration file back?" not in devtools.evaluate(
        "document.querySelector('.confirm').innerText"
    ):
        failures.append("the rollback confirmation does not name what it will overwrite")
    if devtools.evaluate(
        "window.__zrStub.state.commandLog.some((e) => e.cmd === 'migration_rollback')"
    ):
        failures.append("the rollback was sent before the confirmation was answered")

    devtools.evaluate(
        """
        (() => {
          [...document.querySelectorAll('.confirm-actions button')]
            .find((b) => b.textContent.includes('Roll back'))
            .click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.state.commandLog.some((e) => e.cmd === 'migration_rollback')",
        "the rollback command",
    )
    devtools.wait_for(
        "document.querySelector('[data-panel=\"cutover\"]').innerText.includes('Last run')", "the run report"
    )
    body = devtools.evaluate("document.querySelector('[data-panel=\"cutover\"]').innerText")
    if "Nothing was restored" not in body:
        failures.append(
            "a rollback that restored no file is not reported as having restored none, even though "
            "the state machine says RolledBack — the page is reading state instead of rolled_back"
        )
    return failures


def case_ui26_client_menu_preview_and_apply(devtools: DevTools) -> list[str]:
    """The row owns setup; the drawer previews itself and one press applies.

    v3 of the takeover flow: the drawer re-derives its own preview on open and
    on every option change (the mandatory preview button is gone), and the
    synchronization is one press — the fingerprint guard still ties the write
    to the preview the drawer proved.
    """
    seed(devtools, takeover=[
        {"agent": agent, "status": {"state": "active", "config_path": f"C:/fixture/{agent}", "generation": 1}}
        for agent in ("claude", "codex")
    ])
    open_page(devtools, "takeover")
    action = '[data-agent="codex"] .btn-ghost'
    devtools.wait_for("document.querySelector(%s) !== null" % json.dumps(action), "Codex menu action")
    devtools.click_selector(action)
    devtools.wait_for("document.querySelector('.drawer-title')?.textContent.includes('Codex')", "Codex setup drawer")
    failures = []
    if devtools.evaluate("[...document.querySelectorAll('.drawer button')].some((b) => b.textContent.trim() === 'Preview synchronization')"):
        failures.append("the manual preview button is still on the drawer")
    devtools.wait_for("document.querySelector('.drawer')?.textContent.includes('configured fixture')", "menu preview evidence")
    first = devtools.evaluate("window.__zrStub.last('client_setup_preview')")
    if first["args"]["agent"] != "codex":
        failures.append("the row opened another client's preview")

    devtools.click_selector('.drawer [role="combobox"]')
    devtools.wait_for("[...document.querySelectorAll('[role=\"option\"]')].some((option) => option.textContent.includes('Exact model fixture'))", "exact model setup option")
    devtools.evaluate("[...document.querySelectorAll('[role=\"option\"]')].find((option) => option.textContent.includes('Exact model fixture')).click()")
    devtools.wait_for("window.__zrStub.last('client_setup_preview')?.args.options.default_class === 'fixture-exact-model'", "exact model preview selection")

    # Changing an option re-derives the preview instead of invalidating it
    # silently: the drawer answers with the standby proposal on its own.
    devtools.click_selector('.drawer input[type="checkbox"]')
    devtools.wait_for("document.querySelector('.drawer')?.textContent.includes('127.0.0.1:8788')", "standby preview")
    devtools.wait_for("!document.querySelector('.drawer .btn-primary')?.disabled", "re-previewed apply to enable")

    devtools.click_selector(".drawer .btn-primary")
    devtools.wait_for("window.__zrStub.log('client_setup_apply').length === 1", "one setup write")
    devtools.wait_for("document.querySelector('.drawer') === null", "completed setup to close")
    sent = devtools.evaluate("window.__zrStub.last('client_setup_apply').args")
    if sent != {"agent": "codex", "options": {"default_class": "fixture-exact-model", "standby": True}, "expectedFingerprint": "preview-codex-standby"}:
        failures.append("setup publication lost its client, options or preview fingerprint: %r" % sent)

    # A reply in flight when the drawer closes must not land in a drawer that
    # has moved on: with the reply delayed, Escape inside the reply window and
    # open another client's — the fresh drawer proves its own client's path,
    # never the dismissed one's.
    devtools.evaluate("window.__zrStub.setDelay('client_setup_preview', 300)")
    devtools.click_selector(action)
    devtools.wait_for("document.querySelector('.drawer-title')?.textContent.includes('Codex')", "DEBUG drawer reopened")
    devtools.wait_for("window.__zrStub.log('client_setup_preview').length === 4", "in-flight preview request")
    devtools.press_key("Escape")
    devtools.wait_for("document.querySelector('.drawer') === null", "dismissed pending setup")
    devtools.click_selector('[data-agent="claude"] .btn-ghost')
    devtools.wait_for("document.querySelector('.drawer-title')?.textContent.includes('Claude')", "fresh Claude setup")
    devtools.wait_for("window.__zrStub.log('client_setup_preview').length === 5", "fresh client preview reply")
    devtools.wait_for(
        "document.querySelector('.drawer')?.textContent.includes('C:/fixture/claude')",
        "the fresh client's own preview",
    )
    if devtools.evaluate("document.querySelector('.drawer')?.textContent.includes('C:/fixture/codex')"):
        failures.append("a dismissed client's late preview leaked into another client's drawer")
    devtools.wait_for("!document.querySelector(%s)?.disabled" % json.dumps(action), "pending setup action to settle")
    devtools.press_key("Escape")
    return failures


def case_ui39_takeover_prerequisites_are_shared_and_linkable(devtools) -> list[str]:
    """The available row and its setup drawer show the same three conditions.

    The bar answers "what is missing?" once - token, model, client
    configuration - and the row and the drawer that continues it must say the
    same thing. Each item is a text action, not a second combobox, so the
    drawer keeps its one select.
    """
    failures: list[str] = []
    seed(devtools, takeover=[{
        "agent": "codex",
        "status": {
            "state": "available",
            "config_path": "C:/fixture/codex",
            "blocker": "no gateway token",
        },
    }])
    open_page(devtools, "takeover")
    head = '[data-agent="codex"] .disclosure-head'
    devtools.wait_for("document.querySelector(%s) !== null" % json.dumps(head), "the codex row")
    devtools.click_selector(head)
    group = "[data-prerequisites=setup] button"
    row_scope = '[data-agent="codex"] '
    devtools.wait_for(
        "document.querySelectorAll(%s).length === 3" % json.dumps(row_scope + group),
        "the row's three prerequisites",
    )
    row_labels = devtools.evaluate(
        "[...document.querySelectorAll(%s)].map((b) => [b.tagName, b.textContent.trim()])"
        % json.dumps(row_scope + group)
    )

    devtools.click_selector('[data-agent="codex"] .btn-ghost')
    devtools.wait_for("document.querySelector('.drawer') !== null", "the setup drawer")
    devtools.wait_for(
        "document.querySelectorAll(%s).length === 3" % json.dumps(".drawer " + group),
        "the drawer's three prerequisites",
    )
    drawer_labels = devtools.evaluate(
        "[...document.querySelectorAll(%s)].map((b) => [b.tagName, b.textContent.trim()])"
        % json.dumps(".drawer " + group)
    )
    if row_labels != drawer_labels:
        failures.append(
            "the available row and its setup drawer disagree on the prerequisites: %r vs %r"
            % (row_labels, drawer_labels)
        )
    if any(tag != "BUTTON" for tag, _text in drawer_labels):
        failures.append("a prerequisite is not a link: %r" % drawer_labels)

    # The client item shows the configuration path; there is no file-manager
    # command, so the path itself is what the action puts in front of the reader.
    devtools.wait_for("document.querySelector('.drawer .setup-paths') !== null", "the setup paths")
    devtools.click_selector(".drawer " + group, 2)
    path_selection = devtools.evaluate("window.getSelection().toString()")
    if "codex" not in path_selection:
        failures.append("the client prerequisite did not surface the config path: %r" % path_selection)

    # The token item is a link to the page that sets it.
    devtools.click_selector(".drawer " + group, 0)
    devtools.wait_for(
        "document.querySelector('[data-page=settings]')?.getAttribute('aria-current') === 'page'",
        "the settings door after the token link",
    )
    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui35_takeover_release_uses_current_strategy(devtools: DevTools) -> list[str]:
    """The selected release strategy and the confirmed IPC must agree."""
    seed(devtools, takeover=[
        {"agent": agent, "status": {
            "state": "conflict", "config_path": f"C:/fixture/{agent}",
            "conflicts": [{"field_path": "model_provider", "last_applied": "zroutery", "current_external": "external"}],
        }}
        for agent in ("claude", "codex")
    ])
    open_page(devtools, "takeover")
    failures: list[str] = []
    release_action = '[data-agent="codex"] .btn-danger'
    dialog = '[role="alertdialog"]'
    options = f'{dialog} [role="radio"]'

    def open_release() -> None:
        devtools.wait_for("document.querySelector(%s) !== null" % json.dumps(release_action), "Codex release action")
        devtools.click_selector(release_action)
        devtools.wait_for("document.querySelectorAll(%s).length === 3" % json.dumps(options), "release strategy choices")
        # The dialog animates in. A click dispatched mid-entrance can land on
        # the geometry the dialog had a frame ago, which made the strategy
        # clicks below flaky; wait until its animations have settled.
        devtools.wait_for(
            "document.querySelector(%s)?.getAnimations({subtree:true}).every((a) => a.playState !== 'running')"
            % json.dumps(dialog),
            "the release dialog to settle",
        )

    def expect_selection(index: int) -> None:
        selected = devtools.evaluate(
            "[...document.querySelectorAll(%s)].map((option) => [option.getAttribute('aria-checked'), option.getAttribute('data-active')])"
            % json.dumps(options)
        )
        expected = [["true", "true"] if at == index else ["false", "false"] for at in range(3)]
        if selected != expected:
            failures.append("release strategy selection did not match choice %d: %r" % (index, selected))

    open_release()
    expect_selection(0)
    devtools.click_selector(options, 1)
    expect_selection(1)
    if devtools.evaluate("window.__zrStub.log('takeover_release').length") != 0:
        failures.append("changing the strategy released the client before confirmation")
    devtools.click_selector(f"{dialog} .btn-ghost")
    devtools.wait_for("document.querySelector(%s) === null" % json.dumps(dialog), "cancelled release dialog")
    if devtools.evaluate("window.__zrStub.log('takeover_release').length") != 0:
        failures.append("cancelling the release issued an IPC")

    # The dialog opens on the remembered overwrite strategy, then the user
    # changes their mind. Confirming must keep their edits, not overwrite them.
    open_release()
    expect_selection(1)
    devtools.click_selector(options, 2)
    expect_selection(2)
    devtools.click_selector(options, 0)
    expect_selection(0)
    if devtools.evaluate("document.querySelector(%s)?.getAttribute('data-host-security')" % json.dumps(dialog)) != "true":
        failures.append("the release dialog lost its security mark")
    if devtools.evaluate("document.querySelector(%s)?.textContent.trim()" % json.dumps(f"{dialog} .btn-danger")) != "Release":
        failures.append("the release confirmation lost its danger button or label")
    devtools.click_selector(f"{dialog} .btn-danger")
    devtools.wait_for("window.__zrStub.log('takeover_release').length === 1", "one confirmed release")
    sent = devtools.evaluate("window.__zrStub.last('takeover_release').args")
    if sent != {"agent": "codex", "strategy": "keep_external"}:
        failures.append("release used the dialog's old strategy or another client: %r" % sent)
    devtools.wait_for("document.querySelector(%s) === null" % json.dumps(dialog), "confirmed release dialog to close")
    return failures
