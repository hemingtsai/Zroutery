"""Provider drawer, balances, check-in, capture and key ordering."""
from __future__ import annotations

import json
import time
from cdp_client import DevTools
from .driver import open_page, unfold_page_form, seed


def case_ui3_drawer_isolation(devtools: DevTools) -> list[str]:
    """A key typed for one provider must not be saved to another.

    Neither provider has a key when the app loads, which is the state the case
    needs and the state the app reads once at startup.
    """
    failures: list[str] = []
    devtools.evaluate(
        "window.__zrStub.setCatalogues({"
        "'deepseek': [{id: 'deepseek-catalogue-only', pricing: null}],"
        "'anthropic': [{id: 'claude-only', pricing: null}]})"
    )
    key_selector = ".drawer input[type='password']"

    open_page(devtools, "providers")
    devtools.wait_for("document.querySelector('.list-row') !== null", "providers list")

    # Open provider A and type a key that only A should ever see.
    devtools.click_selector(".list-row", 0)
    devtools.wait_for("document.querySelector('.drawer') !== null", "provider A drawer")
    if devtools.evaluate("document.querySelector(%s) === null" % json.dumps(key_selector)):
        return ["the first provider rendered no key field to type into"]
    devtools.click_selector(key_selector)
    devtools.insert_text("DUMMY_PROVIDER_A_ONLY")
    typed = devtools.evaluate("document.querySelector(%s).value" % json.dumps(key_selector))
    if typed != "DUMMY_PROVIDER_A_ONLY":
        failures.append("real typing did not reach the key field: %r" % typed)

    # While the drawer is open the background must not be reachable at all.
    escaped: list[str] = []
    for _ in range(30):
        devtools.press_tab(False)
        active = devtools.evaluate("window.__zrActive()")
        if not active or not active["inDrawer"]:
            escaped.append(active)
    if escaped:
        failures.append("keyboard focus left the open drawer: %r" % escaped[:2])
    # Focus landing behind the drawer — a click on the veil's edge, or a script
    # that moves it — is pulled back instead of resting on a covered control.
    landed = devtools.evaluate(
        "(() => {"
        "  const row = document.querySelectorAll('.list-row')[1];"
        "  row.focus();"
        "  return window.__zrActive();"
        "})()"
    )
    if landed and not landed["inDrawer"]:
        failures.append("focus stayed on the background row behind the drawer: %r" % landed)

    # Switch providers the way a user can once the background is unreachable:
    # close A (the veil) and open B. The drawer instance changes with it, and
    # nothing of A may travel.
    devtools.click_selector(".drawer-veil")
    devtools.wait_for("document.querySelector('.drawer') === null", "provider A drawer to close")
    devtools.click_selector(".list-row", 1)
    devtools.wait_for("document.querySelector('.drawer') !== null", "provider B drawer")

    title = devtools.evaluate("document.querySelector('.drawer-title').textContent.trim()")
    if "Anthropic" not in title:
        failures.append("expected the second provider's drawer, got %r" % title)
    draft_after = devtools.evaluate(
        "(() => { const el = document.querySelector(%s);"
        " return el ? el.value : '<no key field>'; })()" % json.dumps(key_selector)
    )
    if draft_after != "":
        failures.append("the previous provider's key draft survived the switch: %r" % draft_after)

    # Saving a key for B must carry B's id and B's own draft.
    if devtools.evaluate("document.querySelector(%s) === null" % json.dumps(key_selector)):
        failures.append("the second provider rendered no key field")
    else:
        devtools.click_selector(key_selector)
        devtools.insert_text("DUMMY_PROVIDER_B_ONLY")
        devtools.press_key("Enter")
        devtools.wait_for(
            "window.__zrStub.log('set_provider_key').length >= 1",
            "the key save",
            timeout=15.0,
        )
        call = devtools.evaluate("window.__zrStub.last('set_provider_key')")
        if call["args"]["providerId"] != "anthropic":
            failures.append("the key was saved to %r" % call["args"]["providerId"])
        if call["args"]["apiKey"] != "DUMMY_PROVIDER_B_ONLY":
            failures.append(
                "the key saved for the second provider was %r" % call["args"]["apiKey"]
            )

    # The catalogue importer lives on the Models page now, and the same hazard
    # applies to its provider switch: the answer for the provider that was
    # selected first must not land after another one is selected. The provider
    # drawer is still open, and the veil is the way back out.
    devtools.click_selector(".drawer-veil")
    devtools.wait_for("document.querySelector('.drawer') === null", "the provider drawer to close")
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the models page")
    unfold_page_form(devtools, "[data-panel=models] input[placeholder='deepseek-chat']")
    devtools.evaluate("window.__zrStub.setDelay('fetch_provider_models', 1500)")
    browse = devtools.evaluate(
        """
        (() => {
          const button = [...document.querySelectorAll('.page button')]
            .find((b) => b.textContent.includes("Browse the provider's catalogue"));
          if (!button) return null;
          const r = button.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        })()
        """
    )
    if browse is None:
        failures.append("the models page offers no catalogue browser")
        return failures
    devtools.click(browse)
    devtools.wait_for(
        "Boolean(window.__zrStub.last('fetch_provider_models'))",
        "the catalogue request",
        timeout=15.0,
    )
    # Switch providers while the first answer is still in flight.
    devtools.click_selector("[aria-label='Provider']")
    devtools.wait_for("Boolean(document.querySelector('.select-menu'))", "the provider menu")
    devtools.evaluate(
        """
        (() => {
          const item = [...document.querySelectorAll('.select-menu [role="option"]')]
            .find((o) => o.textContent.includes('Anthropic'));
          if (item) item.click();
        })()
        """
    )
    time.sleep(1.8)
    leaked = devtools.evaluate(
        "document.querySelector('.page').innerText.includes('deepseek-catalogue-only')"
    )
    if leaked:
        failures.append(
            "the catalogue A discovered was rendered under provider B on the models page"
        )

    devtools.evaluate("window.__zrStub.reset()")
    return failures


# The accounts-page fixture: one provider with two declared accounts, a probe
# answer covering both, one check-in view, and a balance reading. `api` turns on
# the direct check-in button, which is the command this case exists to exercise.
# The accounts-page fixture: one provider with two declared accounts, a probe
# answer covering both, one check-in view, and a balance reading. `api` turns on
# the direct check-in button, which is the command this case exists to exercise.
# The declarations ride inside the account payload and merge into the default
# configuration — see `snapshot()` in the harness; a whole-config seed would have
# to spell out every field the shell reads and would drift the moment the
# configuration grew one.
ACCOUNT_QUERY = {
    "account": {
        "api": True,
        "token": True,
        "providerAccounts": {
            "providerId": "deepseek",
            "accounts": [
                {
                    "account_id": "main",
                    "enabled": True,
                    "key_ref": "provider:deepseek:account:main",
                    "inference_keys": [],
                    "maintenance": {
                        "checkin_enabled": True,
                        "checkin_interval_secs": 86400,
                        "checkin_path": "/console/personal",
                        "checkin_trigger_selector": "button.checkin",
                        "login_path": None,
                        "browser_executable": "",
                    },
                },
                {
                    "account_id": "spare",
                    "enabled": False,
                    "key_ref": "",
                    "inference_keys": [],
                    "maintenance": {
                        "checkin_enabled": False,
                        "checkin_interval_secs": None,
                        "checkin_path": None,
                        "checkin_trigger_selector": None,
                        "login_path": None,
                        "browser_executable": "",
                    },
                },
            ],
        },
        "outcomes": [
            ["deepseek", "main", "refreshed"],
            ["deepseek", "spare", "unsupported"],
        ],
        "balances": [
            {
                "provider_id": "deepseek",
                "account_id": "main",
                "status": "active",
                "remaining": 12.5,
                "total": 100.0,
                "used": 87.5,
                "unit": "USD",
                "last_sync": 1_700_000_000,
                "last_failure": None,
            }
        ],
        "checkin": [
            {
                "provider_id": "deepseek",
                "account_id": "main",
                "phase": "idle",
                "browser_held": False,
                "awaiting_user": False,
                "failure": None,
                "reward_amount": None,
                "reward_unit": None,
                "reward_source": None,
                "last_completed_at": None,
                "schedule": {
                    "decision": "not_due",
                    "next_due_at": None,
                    "last_settled_at": None,
                },
            }
        ],
        "events": [],
    }
}


INFERENCE_ORDER_QUERY = {
    "account": {
        "api": True,
        "token": True,
        "providerAccounts": {
            "providerId": "deepseek",
            "accounts": [
                {
                    **ACCOUNT_QUERY["account"]["providerAccounts"]["accounts"][0],
                    "inference_keys": [
                        {"id": "alpha", "key_ref": "fixture:alpha", "enabled": True, "priority": 0, "note": "first"},
                        {"id": "bravo", "key_ref": "fixture:bravo", "enabled": True, "priority": 10, "note": "second"},
                        {"id": "charlie", "key_ref": "fixture:charlie", "enabled": True, "priority": 20, "note": "third"},
                    ],
                },
            ],
        },
    },
    "keys": {"fixture:alpha": True, "fixture:bravo": True, "fixture:charlie": True},
}


def case_ui6_accounts_direct_checkin(devtools: DevTools) -> list[str]:
    """The accounts page renders declarations as readings, and direct check-in acts.

    Three things the page owes the operator, all asserted out of rendered text:
    a probed account shows its status and balance rather than nothing (the old
    data layer hid single-account providers entirely, which is how a probe could
    run and the panel stay empty); the direct check-in button calls the backend
    with the right account and renders the phase and reward that came back; and
    the probe's report distinguishes an unsupported account from a refreshed one
    instead of merging them into one verdict.
    """
    failures: list[str] = []
    seed(devtools, **ACCOUNT_QUERY)
    open_page(devtools, "accounts")
    devtools.wait_for(
        "Boolean(document.querySelector('.account-maint'))", "the accounts page rows"
    )

    # Two declared accounts, rendered regardless of how many the provider has.
    # The single-account blackout is the defect that motivated the page.
    rows = devtools.evaluate("document.querySelectorAll('.account-maint').length")
    if rows != 2:
        failures.append("expected 2 account rows, saw %d" % rows)

    # The probe reading: status and balance in the row's own text. The balance
    # is the panel's own sentence now, not the wire vocabulary's.
    body = devtools.evaluate("document.querySelector('.page').innerText")
    for needle in ("active", "12.5 USD left of 100"):
        if needle not in body:
            failures.append("the probed reading %r is not rendered" % needle)

    # The direct check-in: a real press on the button the operator would use,
    # then the phase and reward the backend answered, rendered in the row.
    devtools.evaluate(
        """
        (() => {
          const buttons = [...document.querySelectorAll('.account-maint .controls button')];
          const direct = buttons.find((b) => b.textContent.includes('Check in (direct)'));
          direct.click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.state.commandLog.some("
        "(e) => e.cmd === 'api_checkin' && e.args.providerId === 'deepseek'"
        " && e.args.accountId === 'main')",
        "the direct check-in command",
    )
    devtools.wait_for(
        "document.querySelector('.page').innerText.includes('checked in')",
        "the answered phase",
    )
    if "reward 25 USD" not in devtools.evaluate("document.querySelector('.page').innerText"):
        failures.append("the observed reward is not rendered after the check-in")

    # The probe report, with its four-way outcome kept apart.
    devtools.evaluate(
        """
        (() => {
          const buttons = [...document.querySelectorAll('.page button')];
          const probe = buttons.find((b) => b.textContent.includes('Probe every account'));
          probe.click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.state.commandLog.some((e) => e.cmd === 'reconcile_accounts')",
        "the reconcile command",
    )
    body = devtools.evaluate("document.querySelector('.page').innerText")
    # The two outcomes render as two different sentences — the refreshed row
    # says "Probed", the unsupported one says no backend could ask it — which is
    # the distinction the report exists to preserve.
    if "Probed" not in body or "not probed" not in body:
        failures.append(
            "the probe report does not keep the refreshed and unsupported rows apart"
        )
    return failures


def case_ui17_a_panel_backed_balance_is_shown_and_askable(devtools: DevTools) -> list[str]:
    """A relay whose balance comes from its panel shows the figure, and can be asked.

    This is the NewAPI case, and it is the one the balance work was for. The
    relay serves `/v1` and publishes no balance there, so the figure lives in
    the panel that owns the wallet — and only the account's own credential can
    read it. A dashboard that hid that provider's balance, or that disabled
    the button that fetches it, would be a dashboard telling the operator the
    relay has nothing to report when the relay never claimed to.

    Two readings, and both are about what the operator is shown:

    * the chip carries the figure the panel reported, and
    * the button that asks the panel is enabled, because there is something to
      ask.
    """
    failures: list[str] = []

    # The accounts-page fixture already declares two accounts on the DeepSeek
    # provider, and a provider with an account of its own is a provider whose
    # balance comes from a panel. Reusing it rather than spelling out a third
    # declaration is deliberate: the fixture convention is that an account
    # carries its maintenance block, and a hand-written one that left it out
    # would crash the drawer for a reason that has nothing to do with this case.
    seed(
        devtools,
        **ACCOUNT_QUERY,
        balances={
            "deepseek": {
                "checked_at": "2026-10-21T00:00:00Z",
                "balance": {
                    "currency": "USD",
                    "remaining": 12.5,
                    "total": 100.0,
                    "used": 87.5,
                },
                "error": None,
            }
        },
    )
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")

    body = devtools.evaluate("document.querySelector('.page').innerText")
    if "12.50 USD" not in body:
        failures.append("the panel's figure is not rendered on the provider row: %r" % body)

    # The button that asks the panel is enabled. A disabled button here would
    # be the exact defect the balance work fixed, and it would look like a
    # provider that simply has nothing to report. It lives in the provider's
    # own drawer, so the drawer is opened first — by name, because the row
    # that carries the panel's reading is the one under test and an index
    # would be an accident waiting to happen.
    devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('.list-row')];
          const row = rows.find((r) => r.textContent.includes('DeepSeek'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the provider drawer")
    enabled = devtools.evaluate(
        """
        (() => {
          const drawer = document.querySelector('.drawer');
          if (!drawer) return null;
          const buttons = [...drawer.querySelectorAll('button')];
          const check = buttons.find((b) => b.textContent.includes('Check now'));
          return check ? !check.disabled : null;
        })()
        """
    )
    if enabled is None:
        failures.append("there is no button that asks for the balance")
    elif not enabled:
        failures.append("the button that asks the panel for the balance is disabled")

    return failures


def case_ui25_the_browser_token_capture_runs_and_cancels(devtools) -> list[str]:
    """The account row can ask the browser for a panel token, and stop it.

    Nothing secret is involved in this harness: it proves the control exists on
    an account row, starts the command with the account's ids, shows the phase
    the backend reports, and lets the operator cancel. The token itself never
    reaches the page — there is no field for it — so the case also checks that
    the view text does not grow a token-shaped string.
    """
    failures: list[str] = []

    seed(devtools, **ACCOUNT_QUERY)
    open_page(devtools, "accounts")
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('button')]"
        ".find((b) => b.textContent.includes('Get token in browser')))",
        "the capture button",
    )
    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.includes('Get token in browser'));
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "Boolean(window.__zrStub.log('start_token_capture').length)",
        "the capture command",
        timeout=15.0,
    )
    call = devtools.evaluate("window.__zrStub.last('start_token_capture')")
    if not call or call["args"]["providerId"] != "deepseek" or call["args"]["accountId"] != "main":
        failures.append("the capture was not asked for the account that owns the button: %r" % (call,))

    devtools.wait_for(
        "Boolean([...document.querySelectorAll('*')]"
        ".find((e) => e.childElementCount === 0"
        " && e.textContent.includes('Sign in in the browser window')))",
        "the waiting phase",
        timeout=15.0,
    )
    body = devtools.evaluate("document.body.innerText")
    if "panel-token" in body or "eyJ" in body:
        failures.append("a token-shaped string reached the page")

    # Cancel: the backend reports `cancelled`, and the start control returns.
    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.trim() === 'Cancel');
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "Boolean(window.__zrStub.log('cancel_token_capture').length)",
        "the cancel command",
        timeout=15.0,
    )
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('button')]"
        ".find((b) => b.textContent.includes('Get token in browser')))",
        "the start control to come back",
        timeout=15.0,
    )
    return failures


def case_ui27_inference_keys_reorder(devtools: DevTools) -> list[str]:
    """Inference-key drag and keyboard moves persist in sequence without losing refs."""
    failures: list[str] = []
    seed(devtools, **INFERENCE_ORDER_QUERY)
    open_page(devtools, "providers")
    provider_row = '[aria-label^="Open DeepSeek"]'
    devtools.wait_for("document.querySelector(%s) !== null" % json.dumps(provider_row), "DeepSeek provider row")
    devtools.click_selector(provider_row)
    devtools.wait_for(
        "document.querySelector(%s) !== null" % json.dumps('.key-row[data-inference-key-id="alpha"]'),
        "inference key rows",
    )

    def wait_for_order(expected: list[str]) -> None:
        devtools.wait_for(
            "JSON.stringify([...document.querySelectorAll('.key-row')].map((row) => row.dataset.inferenceKeyId)) === %s"
            % json.dumps(json.dumps(expected, separators=(",", ":"))),
            "inference key order %s" % expected,
        )

    # Drag alpha past both following rows. Every key changes its spaced priority,
    # so the fake delays each command to catch overlapping IPC.
    seed(devtools, delays={"set_account_inference_key": 80}, **INFERENCE_ORDER_QUERY)
    devtools.element('.key-row[data-inference-key-id="alpha"] .inference-drag-handle')
    devtools.element('.key-row[data-inference-key-id="charlie"]')
    first, last = devtools.evaluate(
        "(() => { const a=document.querySelector('.key-row[data-inference-key-id=alpha] .inference-drag-handle').getBoundingClientRect(); const c=document.querySelector('.key-row[data-inference-key-id=charlie]').getBoundingClientRect(); return [{x:a.x+a.width/2,y:a.y+a.height/2},{x:c.x+c.width/2,y:c.y+c.height/2}]; })()"
    )
    devtools.drag(first, {"x": first["x"], "y": last["y"] + 30})
    wait_for_order(["bravo", "charlie", "alpha"])
    devtools.wait_for(
        "window.__zrStub.log('set_account_inference_key').length === 3",
        "three sequential priority updates for a drag",
    )
    writes = devtools.evaluate(
        "window.__zrStub.log('set_account_inference_key').map((entry) => ({id: entry.args.keyId, priority: entry.args.priority, apiKey: entry.args.apiKey}))"
    )
    keys = devtools.evaluate(
        "window.__zrStub.state.account.providerAccounts.accounts[0].inference_keys.map((key) => ({id: key.id, key_ref: key.key_ref, priority: key.priority}))"
    )
    if [(entry["id"], entry["priority"]) for entry in writes] != [("bravo", 0), ("charlie", 10), ("alpha", 20)]:
        failures.append("drag reorder did not issue ordered priority updates: %r" % writes)
    if any(entry["apiKey"] is not None for entry in writes):
        failures.append("drag reorder included an inference secret")
    if [entry["id"] for entry in sorted(keys, key=lambda key: key["priority"])] != ["bravo", "charlie", "alpha"]:
        failures.append("drag reorder did not persist the expected key order: %r" % keys)
    if {entry["id"]: entry["key_ref"] for entry in keys} != {
        "alpha": "fixture:alpha",
        "bravo": "fixture:bravo",
        "charlie": "fixture:charlie",
    }:
        failures.append("drag reorder changed an inference key reference")
    if devtools.evaluate("window.__zrStub.inferenceWriteOverlap"):
        failures.append("drag reorder overlapped inference key configuration writes")

    # Exercise the keyboard path from a fresh order. Tab follows the browser's
    # native order; Enter activates the labelled move-up button.
    seed(devtools, delays={"set_account_inference_key": 80}, **INFERENCE_ORDER_QUERY)
    devtools.click_selector('.key-row[data-inference-key-id="alpha"] .inference-drag-handle')
    devtools.tab_to_label("Move bravo up")
    devtools.enter()
    wait_for_order(["bravo", "alpha", "charlie"])
    devtools.wait_for(
        "window.__zrStub.log('set_account_inference_key').length === 3",
        "keyboard-equivalent move's serialized priority updates",
    )
    keyboard_writes = devtools.evaluate(
        "window.__zrStub.log('set_account_inference_key').map((entry) => ({id: entry.args.keyId, priority: entry.args.priority, apiKey: entry.args.apiKey}))"
    )
    keyboard_keys = devtools.evaluate(
        "window.__zrStub.state.account.providerAccounts.accounts[0].inference_keys.map((key) => ({id: key.id, key_ref: key.key_ref, priority: key.priority}))"
    )
    if [(entry["id"], entry["priority"]) for entry in keyboard_writes] != [("bravo", 0), ("alpha", 10), ("charlie", 20)]:
        failures.append("keyboard reorder did not issue ordered priority updates: %r" % keyboard_writes)
    if any(entry["apiKey"] is not None for entry in keyboard_writes):
        failures.append("keyboard reorder included an inference secret")
    if [entry["id"] for entry in sorted(keyboard_keys, key=lambda key: key["priority"])] != ["bravo", "alpha", "charlie"]:
        failures.append("keyboard reorder did not persist priority order: %r" % keyboard_keys)
    if {entry["id"]: entry["key_ref"] for entry in keyboard_keys} != {
        "alpha": "fixture:alpha",
        "bravo": "fixture:bravo",
        "charlie": "fixture:charlie",
    }:
        failures.append("keyboard reorder changed an inference key reference")
    if devtools.evaluate("window.__zrStub.inferenceWriteOverlap"):
        failures.append("keyboard reorder overlapped inference key writes")
    devtools.evaluate("window.__zrStub.reset()")
    return failures
