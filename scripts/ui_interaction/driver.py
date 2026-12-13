"""Shared navigation, backend seeding and document readiness."""
from __future__ import annotations

import json
import time
from cdp_client import DevTools, ProtocolError


# --------------------------------------------------------------------------
# DevTools plumbing. The same minimal WebSocket + protocol client the layout
# harness uses; see scripts/ui_layout_test.py for the long version.
# --------------------------------------------------------------------------


def open_page(devtools: DevTools, page: str) -> None:
    """Open an addressable area through its current six-door task shell."""
    deadline = time.monotonic() + 15.0

    def remaining() -> float:
        left = deadline - time.monotonic()
        if left <= 0:
            raise ProtocolError("timed out after 15s opening %s" % page)
        return left

    # A socket timeout is per read. Use at most one raw read per chunk and
    # charge frame headers, payloads and intervening CDP events to one budget.
    class DeadlineReader:
        def __init__(self, ws):
            self.sock = ws.sock
            self.read_chunk = getattr(ws.reader, "read1", ws.reader.read)

        def read(self, count):
            self.sock.settimeout(remaining())
            return self.read_chunk(count)

    class Navigation(DevTools):
        def __init__(self, client):
            self.client = client

        def call(self, method, params=None, timeout=15.0):
            ws = self.client.ws
            reader = ws.reader
            try:
                ws.reader = DeadlineReader(ws)
                ws.sock.settimeout(remaining())
                result = self.client.call(method, params, timeout=min(timeout, remaining()))
            except (TimeoutError, ProtocolError) as error:
                if isinstance(error, TimeoutError) or str(error).startswith("no reply to "):
                    raise ProtocolError("timed out opening %s: %s" % (page, method)) from error
                raise
            finally:
                ws.reader = reader
            remaining()
            return result

        def wait_for(self, expression, label):
            while not self.evaluate("Boolean(%s)" % expression):
                time.sleep(min(0.05, remaining()))

    devtools = Navigation(devtools)
    # The six sidebar doors keep the old stable route names as addressable
    # sub-areas; a sub-area opens through its door first, then through its
    # tab. Mirrors ui/src/navigation.ts::taskFor.
    TASK_DOORS = {
        "accounts": "providers",
        "routing": "models",
        "cutover": "takeover",
    }
    door = TASK_DOORS.get(page, page)
    door_selector = '[data-page="%s"]' % door
    # Match App.navigate's synchronous branch. On a morphing skin, observe
    # the transition in the click's bubble phase, after React starts it but
    # before its animations exist. An empty animation list is not completion.
    transition = None
    if page != door and devtools.evaluate("""Boolean(document.startViewTransition &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches && !('__zrHarnessReady' in window) &&
        getComputedStyle(document.documentElement).getPropertyValue('--nav-indicator-morph').trim())"""):
        observer = devtools.call("Runtime.evaluate", {"expression": """
            new Promise(resolve => window.addEventListener('click', async event => {
                const vt = document.activeViewTransition;
                if (!vt || !event.target.closest(%s)) return resolve(false);
                try {
                    await vt.ready;
                    const indicator = document.getAnimations().find(a =>
                        a.effect?.pseudoElement === '::view-transition-group(nav-indicator)' &&
                        a.playState === 'running');
                    if (!indicator) return resolve(false);
                    await Promise.all([indicator.finished, vt.finished]);
                    resolve(!document.activeViewTransition);
                } catch { resolve(false); }
            }, {once: true}))
        """ % json.dumps(door_selector)})
        transition = observer.get("result", {}).get("objectId")
        if not transition:
            raise ProtocolError("could not observe the %s view transition" % door)
    devtools.click_selector(door_selector)
    if transition:
        result = devtools.call("Runtime.awaitPromise", {"promiseObjectId": transition, "returnByValue": True})
        devtools.call("Runtime.releaseObject", {"objectId": transition})
        if result.get("result", {}).get("value") is not True:
            raise ProtocolError("missing or failed %s view transition" % door)
    devtools.wait_for(
        "document.querySelector(%s)?.getAttribute('aria-current') === 'page'"
        % json.dumps(door_selector),
        "the %s task door" % door,
    )
    if page == door:
        if page in {"models", "providers", "takeover"}:
            panel_selector = '[data-panel="%s"]' % page
            devtools.wait_for(
                "document.querySelector(%s) !== null" % json.dumps(panel_selector),
                "the %s task panel" % page,
            )
        return
    tab_selector = '[data-tab="%s"]' % page
    devtools.wait_for(
        "document.querySelector(%s) !== null" % json.dumps(tab_selector),
        "the %s task tab" % page,
    )
    devtools.click_selector(tab_selector)
    panel_selector = '[data-panel="%s"]' % page
    devtools.wait_for(
        """(() => {
            const tab = document.querySelector(%s), panel = document.querySelector(%s);
            return tab?.getAttribute('aria-selected') === 'true' && tab.dataset.state === 'active' &&
                panel?.dataset.state === 'active' && !panel.hidden && panel.checkVisibility({visibilityProperty:true}) &&
                tab.getAttribute('aria-controls') === panel.id && panel.getAttribute('aria-labelledby') === tab.id;
        })()""" % (json.dumps(tab_selector), json.dumps(panel_selector)),
        "the selected and mounted %s task tab" % page,
    )


def unfold_page_form(devtools: DevTools, form_selector: str) -> None:
    """Open the selected task tab's folded page-head form with real input."""
    if devtools.evaluate("document.querySelector(%s) !== null" % json.dumps(form_selector)):
        return
    selector = '.tab-panel .page-head-actions button.linky'
    devtools.wait_for(
        "document.querySelector(%s) !== null" % json.dumps(selector),
        "the folded page form action",
    )
    devtools.click_selector(selector)
    devtools.wait_for(
        "document.querySelector(%s) !== null" % json.dumps(form_selector),
        "the unfolded page form",
    )


def seed(devtools: DevTools, restart: bool = False, **patch) -> None:
    """Re-seed the fake backend and wait until the page has re-read it.

    ``restart`` loads the page again instead of announcing the change, which is
    how a case sets up a page that holds a state the backend no longer has.

    A reload swaps the document under the protocol: a call made in the instant
    between the new shell appearing and the harness running would reach the
    document on its way out, so the seed is retried until the harness answers.
    """
    seed_json = json.dumps(patch)
    armed = (
        "document.readyState === 'complete'"
        " && Boolean(window.__zrHarnessReady)"
        " && typeof window.__zrReload === 'function'"
    )
    before = 0
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        try:
            if not devtools.evaluate(armed):
                time.sleep(0.1)
                continue
            before = devtools.evaluate("Number(document.documentElement.dataset.zrRefreshes || 0)")
            devtools.evaluate(
                "window.__zrReload(%s, %s)" % (seed_json, "true" if restart else "false")
            )
            break
        except (ProtocolError, OSError):
            time.sleep(0.1)
    else:
        raise ProtocolError("the seeded state was never accepted")
    if restart:
        devtools.wait_for(armed, "the page to come back after seeding", timeout=25.0)
        return
    devtools.wait_for(
        "Number(document.documentElement.dataset.zrRefreshes || 0) > %d" % before,
        "the page to re-read the seeded state",
    )


def reload(devtools: DevTools) -> None:
    """Start every case from the same freshly loaded page.

    The first load renders in the system language, so once the harness has had
    a chance to record the English preference the page is loaded again; every
    case then sees the same labels.

    Waiting for the shell is not enough: the previous document satisfies the
    same query until the new one commits, and a case run against the document
    that is on its way out would have no harness. Readiness therefore also
    requires a harness marker, and a reload that loses it is retried.
    """
    devtools.call("Page.enable")
    ready = (
        "document.readyState === 'complete'"
        " && Boolean(window.__zrHarnessReady)"
        " && typeof window.__zrReload === 'function'"
        " && document.querySelector('.nav-item') !== null"
    )
    # At most three loads: the first may still be in the system language, which
    # the harness rewrites for the second, and a load that somehow misses the
    # harness is retried rather than run without it.
    loaded = False
    for attempt in range(3):
        devtools.evaluate("window.location.reload()")
        deadline = time.monotonic() + 25.0
        loaded = False
        while time.monotonic() < deadline:
            try:
                if devtools.evaluate(ready):
                    loaded = True
                    break
            except (ProtocolError, OSError):
                pass
            time.sleep(0.1)
        if not loaded:
            continue
        if attempt == 0 and not devtools.evaluate(
            "/[\\u4e00-\\u9fff]/.test(document.body.textContent)"
        ):
            return
        if attempt > 0:
            return
    raise ProtocolError("the dashboard never came back after a reload")
