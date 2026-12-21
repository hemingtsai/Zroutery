"""Shell state, focus, deep links, translated failures and appearance."""
from __future__ import annotations

import json
import time
import urllib.parse
from cdp_client import DevTools, ProtocolError
from .driver import open_page, unfold_page_form, seed
from .fixtures import SERVER_STATUS, CUTOVER_QUERY


def case_ui4_tray_state(devtools: DevTools) -> list[str]:
    """A tray state change reaches the page, and the button issues the right command."""
    seed(devtools, server={**SERVER_STATUS, "running": True})
    failures: list[str] = []

    # The page must be listening for the tray's announcement.
    listeners = devtools.evaluate(
        "window.__zrListenerCount('zroutery://gateway-state-changed')"
    )
    if not listeners:
        failures.append("the page never subscribed to the tray's state-change event")

    devtools.click_selector(".bar-action", 0)
    devtools.wait_for("document.querySelector('.popover') !== null", "gateway menu")
    if not devtools.evaluate("document.querySelectorAll('.popover .menu-item').length >= 3"):
        failures.append("the gateway menu did not render its actions")
    if not devtools.evaluate("Boolean(document.querySelector('.popover .dot-ok'))"):
        failures.append("the running gateway did not render a running dot")

    # The tray stops the gateway behind the page's back and announces it. The
    # dot is painted from `server.running`, so its class is the language
    # independent view of the state the page is showing.
    devtools.evaluate("window.__zrStub.setServer({running: false})")
    delivered = devtools.evaluate("window.__zrEmit('zroutery://gateway-state-changed', null)")
    if not delivered:
        failures.append("the announcement reached no listener")
    try:
        devtools.wait_for(
            "Boolean(document.querySelector('.popover .dot-danger'))",
            "the open menu to follow the tray",
            timeout=10.0,
        )
    except ProtocolError:
        failures.append(
            "the page kept the old gateway state: the menu still shows %r"
            % devtools.evaluate("document.querySelector('.popover').textContent")[:80]
        )

    # The button must now start, not stop.
    devtools.click_selector(".popover .menu-item", 2)
    devtools.wait_for(
        "window.__zrStub.log('start_proxy').length + window.__zrStub.log('stop_proxy').length >= 1",
        "a gateway command",
        timeout=15.0,
    )
    time.sleep(0.3)
    starts = devtools.evaluate("window.__zrStub.log('start_proxy').length")
    stops = devtools.evaluate("window.__zrStub.log('stop_proxy').length")
    if starts != 1 or stops != 0:
        failures.append(
            "after the tray stopped the gateway the toggle issued start=%d stop=%d" % (starts, stops)
        )
    devtools.wait_for(
        "Boolean(document.querySelector('.bar-action .dot-ok'))",
        "the main bar to follow the command",
        timeout=10.0,
    )

    # The command is chosen from the state Rust reports, not from the boolean
    # the page happens to be drawing: the menu is opened while the page still
    # believes the gateway runs, and the backend has already stopped it. No
    # event announces this one.
    seed(devtools, server={**SERVER_STATUS, "running": True}, restart=True)
    devtools.evaluate("window.__zrStub.reset(); window.__zrStub.setServer({running: false})")
    devtools.click_selector(".bar-action", 0)
    devtools.wait_for("document.querySelector('.popover') !== null", "gateway menu")
    if not devtools.evaluate("Boolean(document.querySelector('.popover .dot-ok'))"):
        failures.append("the popover did not render the state the page was holding")
    devtools.click_selector(".popover .menu-item", 2)
    devtools.wait_for(
        "window.__zrStub.log('start_proxy').length + window.__zrStub.log('stop_proxy').length >= 1",
        "a gateway command from a changed backend",
        timeout=15.0,
    )
    starts = devtools.evaluate("window.__zrStub.log('start_proxy').length")
    stops = devtools.evaluate("window.__zrStub.log('stop_proxy').length")
    if starts != 1 or stops != 0:
        failures.append(
            "with the backend already stopped the toggle issued start=%d stop=%d" % (starts, stops)
        )

    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui9_confirm_dialog_takes_focus_and_gives_it_back(devtools) -> list[str]:
    """A modal that takes focus must give it back.

    Two halves, and the second one is the one that was missing. The dialog
    focuses its confirm button so a keyboard user starts inside it, and when
    it closes the focus has to go back to the button that opened it.

    Without the second half, dismissing the dialog with Escape or with Cancel
    leaves the focus on the document body, and the next Tab starts from the
    top of the page — a long way from the control the user had just used, and
    nothing on screen says that is what happened. `Drawer` has always done
    this; the dialog now does too.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "cutover")
    devtools.wait_for(
        "Boolean(document.querySelector('[data-panel=\"cutover\"] .list-row'))", "the cutover rows"
    )

    # A real mouse click, so the button genuinely holds the focus when the
    # dialog opens. A DOM `.click()` does not move the focus, and the case
    # would then be testing a restore to whatever happened to be focused
    # before — which is the defect this is about.
    point = devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('[data-panel="cutover"] .list-row')];
          const row = rows.find((r) => r.textContent.includes('claude'));
          const button = [...row.querySelectorAll('button')]
            .find((b) => b.textContent.includes('Run this cutover'));
          if (!button) return null;
          button.scrollIntoView({block: 'center', inline: 'center'});
          const r = button.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        })()
        """
    )
    if point is None:
        failures.append("the cutover page offered no run button to press")
        return failures
    devtools.click(point)
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the confirm dialog")

    inside = devtools.evaluate(
        "document.querySelector('.confirm').contains(document.activeElement)"
    )
    if not inside:
        failures.append(
            "the dialog opened without taking the focus; a keyboard user would be typing into "
            "the page behind it"
        )

    devtools.press_key("Escape")
    devtools.wait_for("document.querySelector('.confirm') === null", "the dialog to close")

    active = devtools.evaluate(
        "document.activeElement === document.body ? 'body' : (document.activeElement.textContent || '').trim()"
    )
    if active == "body":
        failures.append(
            "the dialog closed and left the focus on the document body; the next Tab would start "
            "from the top of the page instead of where the user was"
        )
    elif "Run this cutover" not in active:
        failures.append(
            "the dialog closed and did not give the focus back to the button that opened it; "
            "it went to %r instead" % active
        )
    return failures


def case_ui10_the_menu_moves_with_the_arrow_keys(devtools) -> list[str]:
    """A menu role is a promise about the behaviour.

    The popover claimed `role="menu"` with `role="menuitem"` children, and a
    screen reader announced it as a menu while the arrow keys did what arrow
    keys do everywhere else: move the page. The role has to be backed by the
    behaviour, so the arrow keys move between the items, the focus starts
    inside the menu, and Escape gives the focus back to the trigger. Radix
    starts the focus on the menu's own element and moves the *highlight* with
    the arrows before the first item takes the focus, so the contract here is
    Radix's: inside the menu on open, arrows move between items.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)
    devtools.click_selector(".mainbar .bar-action")
    devtools.wait_for("Boolean(document.querySelector('.popover'))", "the menu")

    inside = devtools.evaluate(
        "document.querySelector('.popover').contains(document.activeElement)"
    )
    if not inside:
        failures.append("the menu opened without taking the focus")

    # Down has to land the focus on an item (Radix starts it on the menu's own
    # element and moves between items with the arrows).
    devtools.press_key("ArrowDown")
    on_item = devtools.evaluate(
        "document.activeElement.getAttribute('role') === 'menuitem'"
    )
    if not on_item:
        failures.append(
            "ArrowDown did not put the focus on a menu item; it was on %r"
            % (devtools.evaluate("document.activeElement.textContent.trim()"),)
        )

    # Up has to move between items rather than leave the menu.
    before = devtools.evaluate("document.activeElement.textContent.trim()")
    devtools.press_key("ArrowUp")
    back_inside = devtools.evaluate(
        "document.querySelector('.popover').contains(document.activeElement) && "
        "document.activeElement.getAttribute('role') === 'menuitem'"
    )
    if not back_inside:
        failures.append(
            "ArrowUp left the menu items; focus went to %r" % (before,)
        )

    devtools.press_key("Escape")
    devtools.wait_for("document.querySelector('.popover') === null", "the menu to close")
    return failures


def case_ui11_a_confirmation_inside_a_drawer_does_not_fight_it(devtools) -> list[str]:
    """A modal on top of a modal, which is the case that used to recurse.

    The provider drawer and the confirm dialog both pull the focus back when it
    lands outside them, and their roots are not nested: the drawer is a panel,
    the confirmation is rendered by the page. Two guards that each pull the
    focus to their own root, with roots that differ, fight each other — the
    confirmation focuses its button, the drawer pulls it back, the confirmation
    pulls it again, and the recursion only ends when the stack does.

    So a confirmation raised from inside a drawer is the case to drive, and it
    is the path to both of the app's irreversible actions.

    The second half is the same sequence: Escape there must close the
    confirmation and leave the drawer open. One keypress, one thing closed.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")

    # Open the drawer with a real click, so it holds the focus the way it does
    # for a person.
    point = devtools.evaluate(
        """
        (() => {
          const row = document.querySelector('.page .list-row');
          if (!row) return null;
          const r = row.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        })()
        """
    )
    if point is None:
        failures.append("the providers page offered no row to open")
        return failures
    devtools.click(point)
    devtools.wait_for("Boolean(document.querySelector('.drawer'))", "the provider drawer")

    # Now raise a confirmation from inside it.
    devtools.evaluate(
        """
        (() => {
          const drawer = document.querySelector('.drawer');
          const button = [...drawer.querySelectorAll('button')]
            .find((b) => b.textContent.includes('Remove provider'));
          if (button) button.click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the confirmation")

    inside = devtools.evaluate(
        "document.querySelector('.confirm').contains(document.activeElement)"
    )
    if not inside:
        failures.append(
            "the confirmation opened without taking the focus; the drawer and the confirmation are "
            "pulling it from each other"
        )
    if not devtools.evaluate("Boolean(document.querySelector('.drawer'))"):
        failures.append("the drawer closed when the confirmation opened")

    # Escape closes the confirmation, and only the confirmation.
    devtools.press_key("Escape")
    devtools.wait_for("document.querySelector('.confirm') === null", "the confirmation to close")
    if not devtools.evaluate("Boolean(document.querySelector('.drawer'))"):
        failures.append(
            "one Escape closed the confirmation AND the drawer; one keypress should close one thing"
        )
    return failures


def case_ui12_a_deep_link_opens_the_page_it_names(devtools) -> list[str]:
    """A `zroutery://` link opens the page it names.

    The desktop shell brings the window forward and hands the URL over; the
    window turns the URL into a page. A link that named a page this build does
    not have must open none, and a link in another scheme must be ignored
    entirely — the shell only emits its own, but a link is user input and the
    boundary is where that matters.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)

    delivered = devtools.evaluate(
        "window.__zrEmit('zroutery://deep-link', 'zroutery://providers')"
    )
    if not delivered:
        failures.append(
            "nothing was listening for the deep-link event, so a link could not open anything"
        )
    devtools.wait_for(
        "Boolean(document.querySelector('[data-panel=providers]'))",
        "the providers task panel",
    )
    if not devtools.evaluate(
        "Boolean(document.querySelector('[data-page=\"providers\"]')?.getAttribute('aria-current'))"
    ):
        failures.append("the link did not move the navigation to the page it named")

    # A link that names a page this build does not have opens none.
    before = devtools.evaluate(
        "document.querySelector('.nav-item.active')?.getAttribute('data-page')"
    )
    devtools.evaluate(
        "window.__zrEmit('zroutery://deep-link', 'zroutery://no-such-page')"
    )
    after = devtools.evaluate(
        "document.querySelector('.nav-item.active')?.getAttribute('data-page')"
    )
    if after != before:
        failures.append(
            "a link naming a page this build does not have moved the dashboard to %r" % after
        )

    # A link in another scheme is not ours to act on.
    devtools.evaluate(
        "window.__zrEmit('zroutery://deep-link', 'https://example.com/providers')"
    )
    other = devtools.evaluate(
        "document.querySelector('.nav-item.active')?.getAttribute('data-page')"
    )
    if other != before:
        failures.append("a link in another scheme moved the dashboard to %r" % other)
    return failures


def case_ui14_a_select_inside_a_drawer_keeps_its_focus(devtools) -> list[str]:
    """A dropdown inside a drawer, opened and navigated with the keyboard.

    Radix portals a select's menu to the document body, which puts it outside
    the drawer's own root — and the drawer pulls the focus back whenever it
    lands outside. Two focus managers, two roots, and the menu is in neither.

    The question is whether the keyboard can still move through the options.
    This drives it: open a drawer, open a dropdown in it, press the arrow key
    that moves to the next option, and read where the focus ended up. It has to
    be on a menu item — on the drawer, the menu is open but the keyboard has
    been thrown out of it.
    """
    failures: list[str] = []
    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")
    devtools.click_selector(".page .list-row")
    devtools.wait_for("Boolean(document.querySelector('.drawer'))", "the provider drawer")

    # The provider drawer opens with the fields most providers need; the
    # select that matters for this case lives in the advanced fold, whose body
    # is mounted but inert while collapsed. Open it, then drive a dropdown that
    # is actually on screen.
    devtools.evaluate(
        """
        (() => {
          const closed = document.querySelector('.drawer .disclosure-head[aria-expanded="false"]');
          if (closed) closed.click();
        })()
        """
    )
    # Open a dropdown that lives inside the drawer.
    point = devtools.evaluate(
        """
        (() => {
          const trigger = [...document.querySelectorAll('.drawer [role="combobox"]')]
            .find((el) => !el.closest('[inert]') && el.offsetParent !== null);
          if (!trigger) return null;
          // The provider drawer is taller than the window; a coordinate
          // measured before scrolling lands on whatever the control's
          // off-screen position happens to overlap.
          trigger.scrollIntoView({block: 'center'});
          const r = trigger.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        })()
        """
    )
    if point is None:
        failures.append("the drawer offered no dropdown to open")
        return failures
    devtools.click(point)
    devtools.wait_for("Boolean(document.querySelector('.select-menu'))", "the dropdown menu")

    # The arrow key that moves to the next option.
    devtools.press_key("ArrowDown")
    landed = devtools.evaluate(
        """
        (() => {
          const active = document.activeElement;
          if (!active) return "nothing";
          const inMenu = Boolean(active.closest('.select-menu'));
          const inDrawer = Boolean(active.closest('.drawer'));
          if (inMenu) return "menu";
          if (inDrawer) return "drawer";
          return "elsewhere:" + (active.tagName || "?");
        })()
        """
    )
    if landed != "menu":
        failures.append(
            "the focus left the open dropdown and landed %r; the drawer pulled it back out of a "
            "menu that Radix had portalled outside the drawer's own root" % landed
        )
    return failures


def case_ui15_the_link_that_started_the_application_opens_its_page(devtools) -> list[str]:
    """A link that *started* the application, which is a different path.

    A link that arrives while the application is already running is delivered
    as an event, and the dashboard is listening. A link that started the
    application was announced before the dashboard had finished loading, so
    there was no listener and the event went to nobody — the shell keeps the
    link, and the dashboard asks for it when it mounts.

    The case drives the second path: the application is already on the
    overview, and the link says the providers page.
    """
    failures: list[str] = []
    # The harness has already loaded the page with this case's query, which
    # carries the link. That is the path: the application came up because of
    # the link, so the dashboard asked for it as it mounted.
    devtools.wait_for("Boolean(document.querySelector('.nav-item'))", "the shell")
    devtools.wait_for(
        "document.querySelector('.nav-item.active') && "
        "document.querySelector('.nav-item.active').getAttribute('data-page') === 'providers'",
        "the providers page",
        timeout=15.0,
    )
    active = devtools.evaluate(
        "document.querySelector('.nav-item.active')?.getAttribute('data-page')"
    )
    if active != "providers":
        failures.append(
            "the link that started the application did not open its page; the navigation says %r"
            % active
        )
    return failures


def case_ui16_a_build_without_the_opencode_stack_offers_its_kinds(devtools) -> list[str]:
    """A build that cannot talk to OpenCode must not offer OpenCode.

    The two OpenCode provider kinds and the `opencode_cli` client profile are
    configuration rather than code, so they survive every build — but the
    request shaping that makes OpenCode's gateway accept a request does not, and
    the gateway checks a fixed fingerprint and rejects anything else. A provider
    of those kinds in a build without the shaping is a provider whose every
    request is refused.

    So the kinds and the profile are offered only where they work. The case
    reads the dropdown in both builds.
    """
    failures: list[str] = []

    def kinds_on_screen() -> str:
        return devtools.evaluate(
            """
            (() => {
              const section = [...document.querySelectorAll('section')]
                .find((s) => s.textContent.includes('API'));
              if (!section) return '';
              const items = [...section.querySelectorAll('[role="radio"]')];
              return items.map((i) => i.textContent.trim()).join('|');
            })()
            """
        )

    # The build with the stack offers the kinds.
    seed(devtools, **{**CUTOVER_QUERY})
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")
    unfold_page_form(devtools, '[data-panel="providers"] .field-actions button')
    with_stack = kinds_on_screen()
    if "OpenCode" not in with_stack:
        failures.append(
            "a build with the OpenCode stack does not offer its kinds: %r" % with_stack
        )

    # The build without it does not.
    seed(devtools, **{**CUTOVER_QUERY, "opencode": False})
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")
    unfold_page_form(devtools, '[data-panel="providers"] .field-actions button')
    without_stack = kinds_on_screen()
    if "OpenCode" in without_stack:
        failures.append(
            "a build without the OpenCode stack still offers its kinds: %r" % without_stack
        )
    return failures


# The backend's own sentences and the Chinese the interface owes for each.
#
# These are the *reassurance* class: a failure that says what is still in
# place and what to do about it. Every one of them is a message the desktop
# can put in front of an operator, and every one of them used to arrive in
# English on a Chinese page — the sentences the interface does not restate are
# technical strings that name a setting, and those are fine in English.
#
# The Chinese fragment is what must appear; the English must not.
BACKEND_ERRORS = (
    (
        "cannot preserve C:/Users/dev/.zroutery/config.json as "
        "C:/Users/dev/.zroutery/config.json.bak: access denied; it was left as "
        "it is, so fix or move it and start again",
        "配置无法另存为",
    ),
    (
        "cannot preserve C:/Users/dev/.zroutery/config.json: "
        "C:/Users/dev/.zroutery/config.json.bak already exists",
        "因为该文件已经存在",
    ),
    (
        "the copy of C:/Users/dev/.zroutery/config.json in "
        "C:/Users/dev/.zroutery/config.json.bak does not match it; "
        "C:/Users/dev/.zroutery/config.json was left as it is",
        "的副本与它不一致",
    ),
    (
        "the copy of C:/Users/dev/.zroutery/config.json in "
        "C:/Users/dev/.zroutery/config.json.bak cannot be read back (access "
        "denied); C:/Users/dev/.zroutery/config.json was left as it is",
        "的副本无法回读",
    ),
    (
        "the change to 127.0.0.1:8787 was refused and the previous "
        "configuration and gateway are still in place (access denied)",
        "之前的配置与网关仍在原位",
    ),
    (
        "cannot use the new address: access denied; the gateway is still "
        "listening on 127.0.0.1:8787 and the configuration was not changed",
        "网关仍在",
    ),
    (
        "cannot use the new address: access denied; the configuration was not changed",
        "配置未被改动",
    ),
    (
        "cannot listen on 127.0.0.1:8787: address already in use; the previous "
        "gateway was restored",
        "之前的网关已恢复",
    ),
    (
        "cannot listen on 127.0.0.1:8787: address already in use; the previous "
        "gateway could not be restored either: access denied",
        "之前的网关也未能恢复",
    ),
    (
        "no rollback snapshot could be taken of C:/Users/dev/.claude/settings.json "
        "— the file could not be read, so a cutover could not be undone. Fix the "
        "file's permissions and try again.",
        "无法为",
    ),
    (
        "no account `acct-0` on provider `deepseek`",
        "上不存在账户",
    ),
    (
        "cannot bind 127.0.0.1:8787: cannot assign requested address",
        "无法绑定",
    ),
)


def case_ui18_a_backend_failure_is_restated_in_chinese(devtools) -> list[str]:
    """The backend's own sentences are re-stated in the reader's language.

    The interface restates a handful of the desktop's English messages and
    passes the rest through unchanged, and the ones it restates are the ones
    that carry advice: what is still in place, and what to do about it. A
    failure an operator has to act on arriving in English, on a page written
    in Chinese, is a page that reads as half-made.

    So the page is put in Chinese and each of the desktop's own sentences is
    shown to it, and what has to appear is the Chinese — and what must not
    appear is the English the backend wrote.

    The drawer is left open across the whole table: the seed re-reads the
    snapshot without remounting the page, so the drawer survives and each
    message only costs a re-read.
    """
    failures: list[str] = []

    # The page is in Chinese, because the claim is about the Chinese page.
    # The harness pins the language from `?lang=`, and this case asks for it:
    # a case that ran on the English page would pass on a translation that
    # never happened.
    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")
    devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('.page .list-row')];
          const row = rows.find((r) => r.textContent.includes('DeepSeek'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the provider drawer")

    for message, expected in BACKEND_ERRORS:
        seed(
            devtools,
            balances={
                "deepseek": {
                    "checked_at": "2026-10-21T00:00:00Z",
                    "balance": None,
                    "error": message,
                }
            },
        )
        body = devtools.evaluate("document.querySelector('.drawer').innerText")
        if expected not in body:
            failures.append(
                "the backend's sentence is not restated in Chinese: %r is missing from %r"
                % (expected, body)
            )
        if message[:28] in body:
            failures.append(
                "the backend's own English is still shown: %r" % message[:40]
            )

    return failures


def case_ui43_legacy_appearance_migrates_once(devtools: DevTools) -> list[str]:
    """Old local-storage appearance moves into the document once, then loses."""
    failures: list[str] = []
    seed(devtools)
    original_url = devtools.evaluate("location.href")
    url = urllib.parse.urlsplit(original_url)
    query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
    # The harness pins an interface mode for every other case; this one needs
    # a document that carries no appearance at all, so it asks for that.
    query["appearanceMigration"] = ["true"]
    migration_url = urllib.parse.urlunsplit(
        url._replace(query=urllib.parse.urlencode(query, doseq=True))
    )
    try:
        devtools.evaluate(
            'history.replaceState(null, "", %s); '
            'localStorage.setItem("zroutery-mode", "geek"); '
            'localStorage.setItem("zroutery-theme", "dark")'
            % json.dumps(migration_url)
        )
        devtools.call("Page.reload", {"ignoreCache": True})
        devtools.wait_for(
            "document.readyState === 'complete' && Boolean(window.__zrHarnessReady)",
            "the reloaded application",
            timeout=25.0,
        )
        devtools.wait_for(
            "window.__zrStub.state.config.appearance?.theme === 'dark'",
            "the migrated appearance to be saved",
        )
        devtools.wait_for(
            "localStorage.getItem('zroutery-mode') === null"
            " && localStorage.getItem('zroutery-theme') === null",
            "the legacy keys to be removed",
        )
        saved = devtools.evaluate(
            "JSON.stringify(window.__zrStub.state.config.appearance)"
        )
        expected = {"mode": "geek", "theme": "dark"}
        if json.loads(saved) != expected:
            failures.append("the migration did not save every legacy value: %s" % saved)
        if devtools.evaluate("document.documentElement.dataset.theme") != "dark":
            failures.append("the migrated theme was not applied")

        # A later start whose document already holds the choices ignores the
        # legacy keys, even if they were written again.
        devtools.evaluate(
            'localStorage.setItem("zroutery-mode", "simple"); '
            'localStorage.setItem("zroutery-theme", "light")'
        )
        url = urllib.parse.urlsplit(devtools.evaluate("location.href"))
        query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
        query["config"] = [devtools.evaluate("JSON.stringify(window.__zrStub.state.config)")]
        devtools.evaluate(
            'history.replaceState(null, "", %s)'
            % json.dumps(
                urllib.parse.urlunsplit(url._replace(query=urllib.parse.urlencode(query, doseq=True)))
            )
        )
        devtools.call("Page.reload", {"ignoreCache": True})
        devtools.wait_for(
            "document.readyState === 'complete' && Boolean(window.__zrHarnessReady)",
            "the reloaded application",
            timeout=25.0,
        )
        if devtools.evaluate("document.documentElement.dataset.theme") != "dark":
            failures.append("a legacy value overrode the document on the next start")
        saves = devtools.evaluate("window.__zrStub.log('save_config').length")
        if saves:
            failures.append("a complete document was migrated again (%d save)" % saves)
    finally:
        devtools.evaluate('history.replaceState(null, "", %s)' % json.dumps(original_url))
        devtools.evaluate(
            "localStorage.removeItem('zroutery-theme'); localStorage.removeItem('zroutery-skin'); "
            "localStorage.removeItem('zroutery-theme-ref'); localStorage.removeItem('zroutery-mode')"
        )
    return failures


def case_ui29_appearance_persists_through_reload(devtools: DevTools) -> list[str]:
    """Theme, skin and native accent are saved to the document and survive reload."""
    failures: list[str] = []
    seed(devtools)
    open_page(devtools, "settings")
    devtools.wait_for(
        "document.querySelectorAll('.setting-row [role=radiogroup]').length >= 3"
        " && document.querySelectorAll('.setting-row button[role=combobox]').length >= 1",
        "appearance controls",
    )
    original_url = devtools.evaluate("location.href")
    try:
        devtools.click_selector(
            '.setting-row [role=radiogroup][aria-label="Theme"] [role=radio]', 2
        )
        devtools.wait_for(
            "document.documentElement.dataset.theme === 'dark'",
            "the dark theme to apply",
        )

        devtools.click_selector(".setting-row button[role=combobox]", 0)
        devtools.wait_for("document.querySelectorAll('.select-item').length === 3", "skin options")
        devtools.click_selector(".select-item", 1)
        devtools.wait_for(
            "document.documentElement.dataset.pluginTheme === 'org.zroutery.theme.md3'",
            "the MD3 skin to apply",
        )
        devtools.wait_for(
            "getComputedStyle(document.documentElement).getPropertyValue('--system-accent').trim() === '#0078d4'",
            "the native accent CSS variable",
        )
        stored = devtools.evaluate(
            "JSON.stringify(window.__zrStub.state.config.appearance || null)"
        )
        if json.loads(stored) != {"mode": "geek", "theme": "dark"}:
            failures.append(
                "mode and theme did not reach the configuration document: %s" % stored
            )
        mirrored = devtools.evaluate(
            "JSON.stringify({theme: localStorage.getItem('zroutery-theme'), "
            "skin: localStorage.getItem('zroutery-theme-ref')})"
        )
        # The skin is a separate axis and keeps its own storage; the theme must
        # not be mirrored there any more.
        if json.loads(mirrored) != {"theme": None, "skin": "org.zroutery.theme.md3"}:
            failures.append("theme was still written to local storage: %s" % mirrored)

        # A real reload keeps the Rust document; the fake backend lives in the
        # page, so hand its saved document back through the query the harness
        # reads and reload.
        saved = devtools.evaluate("JSON.stringify(window.__zrStub.state.config)")
        url = urllib.parse.urlsplit(original_url)
        query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
        query["config"] = [saved]
        devtools.evaluate(
            'history.replaceState(null, "", %s)'
            % json.dumps(
                urllib.parse.urlunsplit(url._replace(query=urllib.parse.urlencode(query, doseq=True)))
            )
        )
        devtools.call("Page.reload", {"ignoreCache": True})
        devtools.wait_for(
            "document.readyState === 'complete' && Boolean(window.__zrHarnessReady)",
            "the reloaded application",
            timeout=25.0,
        )
        restored = devtools.evaluate(
            "JSON.stringify({theme: document.documentElement.dataset.theme, "
            "skin: document.documentElement.dataset.pluginTheme, "
            "accent: getComputedStyle(document.documentElement).getPropertyValue('--system-accent').trim()})"
        )
        if json.loads(restored) != {
            "theme": "dark",
            "skin": "org.zroutery.theme.md3",
            "accent": "#0078d4",
        }:
            failures.append("appearance did not survive reload: %s" % restored)
    finally:
        # Put the case's fixtures back even when an assertion above failed.
        devtools.evaluate('history.replaceState(null, "", %s)' % json.dumps(original_url))
        devtools.evaluate(
            "localStorage.removeItem('zroutery-theme'); localStorage.removeItem('zroutery-skin'); "
            "localStorage.removeItem('zroutery-theme-ref'); localStorage.removeItem('zroutery-mode')"
        )
    return failures
