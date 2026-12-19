"""Browser lifecycle, navigation, readiness and interaction audit helpers."""
from __future__ import annotations

import ast
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import json
import subprocess
import time
from cdp_client import DevTools as SharedDevTools, ProtocolError
from .bridge import AUDIT_NAMES

DRIVER_ERRORS = (ProtocolError, OSError, ValueError, subprocess.TimeoutExpired)
_ATTEMPT_INTERRUPTION = ContextVar("interaction_attempt_interruptions", default=None)
_COMMAND_AUDIT = ContextVar("interaction_command_audit", default=None)


class CommandAudit:
    """Host-owned case evidence; page storage is only a cross-document buffer."""

    def __init__(self, case_id):
        self.case_id = case_id
        self.bound = False
        self.attempt = 1
        self.failures = []
        self.interruptions: list[tuple[str, Exception]] = []

    @contextmanager
    def scope(self):
        token = _COMMAND_AUDIT.set(self)
        try:
            yield
        finally:
            _COMMAND_AUDIT.reset(token)

    def collect(self, devtools):
        try:
            failures = unmodeled_failures(devtools, self.case_id if self.bound else None)
            self.failures += [failure for failure in failures if failure not in self.failures]
        except DRIVER_ERRORS as error:
            message = "attempt %d command-contract audit incomplete: %s" % (self.attempt, error)
            if not any(previous == message and type(cause) is type(error) for previous, cause in self.interruptions):
                self.interruptions.append((message, error))


def collect_before_navigation(devtools):
    audit = _COMMAND_AUDIT.get()
    if audit is not None:
        audit.collect(devtools)


@contextmanager
def attempt_audit():
    """Keep exceptions immediately, even if a case's finally raises another."""
    entries = []
    token = _ATTEMPT_INTERRUPTION.set(entries)
    try:
        yield entries
    finally:
        _ATTEMPT_INTERRUPTION.reset(token)


def audit_operation(operation):
    def decorate(function):
        @wraps(function)
        def audited(*args, **kwargs):
            try:
                return function(*args, **kwargs)
            except DRIVER_ERRORS as error:
                entries = _ATTEMPT_INTERRUPTION.get()
                if entries is not None and not any(previous is error for _name, previous in entries):
                    entries.append((operation, error))
                raise
        return audited
    return decorate


class DevTools(SharedDevTools):
    """Keep protocol failures even when a case handles the exception itself."""

    def close(self) -> None:
        super().close()
        if not self.ws.reader.closed or self.ws.sock.fileno() != -1:
            raise LifecycleIncomplete("DevTools reader or socket remained open after close")

    @audit_operation("CDP call")
    def call(self, method: str, params: dict | None = None, timeout: float = 30.0) -> dict:
        if method in {"Page.navigate", "Page.reload"}:
            collect_before_navigation(self)
        return super().call(method, params, timeout)

    @audit_operation("CDP evaluate")
    def evaluate(self, expression: str, await_promise: bool = False):
        if expression in (RELOAD_DOCUMENT, "window.location.reload()"):
            collect_before_navigation(self)
        return super().evaluate(expression, await_promise)

    @audit_operation("CDP readiness")
    def wait_for(self, expression: str, label: str, timeout: float = 15.0) -> None:
        return super().wait_for(expression, label, timeout)

    @audit_operation("CDP element")
    def element(self, selector: str, index: int = 0) -> dict:
        return super().element(selector, index)

    @audit_operation("CDP focus search")
    def tab_to_label(self, label: str, limit: int = 1000) -> None:
        return super().tab_to_label(label, limit)


# --------------------------------------------------------------------------
# DevTools plumbing. The same minimal WebSocket + protocol client the layout
# harness uses; see scripts/ui_layout_test.py for the long version.
# --------------------------------------------------------------------------


@audit_operation("open_page")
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
    if page == "cutover":
        # The cutover record is the advanced fold at the foot of the takeover
        # page now: open it the way a reader does, then wait for its panel.
        # The panel element exists even while the fold is closed (the body is
        # kept mounted), so the open state is read from the head's
        # aria-expanded rather than from the panel's presence.
        head = '[data-advanced="cutover"] .disclosure-head'
        devtools.wait_for(
            "document.querySelector(%s) !== null" % json.dumps(head),
            "the advanced cutover fold",
        )
        if devtools.evaluate(
            "document.querySelector(%s)?.getAttribute('aria-expanded') !== 'true'"
            % json.dumps(head)
        ):
            devtools.click_selector(head)
        devtools.wait_for(
            "document.querySelector(%s)?.getAttribute('aria-expanded') === 'true'"
            % json.dumps(head),
            "the open cutover fold",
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


def navigation_transient(error: ProtocolError) -> bool:
    """Only an explicit CDP execution-context loss is a readiness transient."""
    prefix = "Runtime.evaluate: "
    if not str(error).startswith(prefix):
        return False
    try:
        response = ast.literal_eval(str(error)[len(prefix):])
    except (SyntaxError, ValueError):
        return False
    return isinstance(response, dict) and response.get("code") == -32000 and response.get("message") in (
        "Execution context was destroyed.",
        "Execution context was destroyed, most likely because of a navigation.",
        "Cannot find context with specified id",
    )


def consume_navigation_transient(error: ProtocolError) -> bool:
    """Consume context loss only from a readiness retry."""
    if not navigation_transient(error):
        return False
    entries = _ATTEMPT_INTERRUPTION.get()
    if entries is not None:
        entries[:] = [(operation, previous) for operation, previous in entries if previous is not error]
    return True


@audit_operation("seed")
def seed(devtools: DevTools, restart: bool = False, **patch) -> None:
    """Re-seed the fake backend and wait until the page has re-read it.

    ``restart`` waits for the harness to be ready after seeding. Other calls
    wait for the fixture's refresh counter to advance.

    A navigation can destroy a context while probing the outgoing document.
    Retry the read-only probes. Once dispatched, a seed may already have
    changed state even if its reply was lost.
    """
    seed_json = json.dumps(patch)
    armed = (
        "document.readyState === 'complete'"
        " && Boolean(window.__zrHarnessReady)"
        " && typeof window.__zrReload === 'function'"
    )
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        try:
            if devtools.evaluate(armed):
                before = devtools.evaluate("Number(document.documentElement.dataset.zrRefreshes || 0)")
                if time.monotonic() < deadline:
                    break
                raise ProtocolError("the seeded state was never accepted")
        except ProtocolError as error:
            if not consume_navigation_transient(error):
                raise
        time.sleep(0.1)
    else:
        raise ProtocolError("the seeded state was never accepted")
    devtools.evaluate(
        "window.__zrReload(%s, %s)" % (seed_json, "true" if restart else "false")
    )
    if time.monotonic() >= deadline:
        raise ProtocolError("the seeded state was never accepted")
    if restart:
        devtools.wait_for(armed, "the page to come back after seeding", timeout=25.0)
        return
    devtools.wait_for(
        "Number(document.documentElement.dataset.zrRefreshes || 0) > %d" % before,
        "the page to re-read the seeded state",
    )


# The outgoing document can still answer the first readiness poll.
RELOAD_DOCUMENT = "window.__zrHarnessReady = false; window.location.reload()"


@audit_operation("reload")
def reload(devtools: DevTools) -> None:
    """Start every case from the same freshly loaded page.

    The first load renders in the system language, so once the harness has had
    a chance to record the English preference the page is loaded again; every
    case then sees the same labels.

    Clear the old harness marker before navigation. Only the new document can
    become ready, and a missed deadline ends this attempt.
    """
    devtools.call("Page.enable")
    ready = (
        "document.readyState === 'complete'"
        " && Boolean(window.__zrHarnessReady)"
        " && typeof window.__zrReload === 'function'"
        " && document.querySelector('.nav-item') !== null"
    )
    for attempt in range(2):
        devtools.evaluate(RELOAD_DOCUMENT)
        deadline = time.monotonic() + 25.0
        while time.monotonic() < deadline:
            try:
                if devtools.evaluate(ready):
                    if time.monotonic() >= deadline:
                        raise ProtocolError("the dashboard readiness timed out after a reload")
                    break
            except ProtocolError as error:
                if not consume_navigation_transient(error):
                    raise
            time.sleep(0.1)
        else:
            raise ProtocolError("the dashboard readiness timed out after a reload")
        if attempt or not devtools.evaluate(
            "/[\\u4e00-\\u9fff]/.test(document.body.textContent)"
        ):
            return


class LifecycleIncomplete(RuntimeError):
    """An owned browser resource could not be confirmed closed."""


def stop_browser(process: subprocess.Popen) -> None:
    """Reap only this harness's child; a timeout is not a completed run."""
    failures = []
    try:
        if process.poll() is None:
            process.kill()
    except OSError as error:
        failures.append("stop: %s" % type(error).__name__)
    try:
        if not isinstance(process.wait(timeout=10), int):
            failures.append("wait returned no exit status")
    except (OSError, subprocess.TimeoutExpired) as error:
        # TimeoutExpired includes the full browser command line and fixture URL.
        failures.append("wait: %s" % type(error).__name__)
    if failures:
        raise LifecycleIncomplete("browser lifecycle incomplete: " + ", ".join(failures))


@audit_operation("case audit readiness")
def begin_case(devtools: DevTools, case_id: str, retain_document: bool = False) -> None:
    """Bind a tab-persistent audit to this case, including a fresh target load."""
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        try:
            devtools.wait_for(
                "typeof window.__zrBeginCase === 'function'", "the case command audit",
                timeout=max(0.01, deadline - time.monotonic()),
            )
            if time.monotonic() < deadline:
                break
            raise ProtocolError("the case command audit was never ready")
        except ProtocolError as error:
            if not consume_navigation_transient(error):
                raise
            time.sleep(0.1)
    else:
        raise ProtocolError("the case command audit was never ready")
    devtools.evaluate("window.__zrBeginCase(%s, %s)" % (json.dumps(case_id), json.dumps(retain_document)))
    if time.monotonic() >= deadline:
        raise ProtocolError("the case command audit was never ready")


def unmodeled_failures(devtools: DevTools, case_id: str | None = None) -> list[str]:
    commands = devtools.evaluate(
        "window.__zrUnmodeledCommands(%s)" % (json.dumps(case_id) if case_id is not None else "")
    )
    if not isinstance(commands, list) or any(not isinstance(command, str) for command in commands):
        return ["the command-contract audit was unavailable"]
    failures = []
    for command in commands:
        if command == "interaction audit storage failure":
            failures.append(command)
        else:
            name = command if command in AUDIT_NAMES else "<unknown>"
            failures.append("unmodeled interaction IPC command: %s" % name)
    return list(dict.fromkeys(failures))
