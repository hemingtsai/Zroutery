#!/usr/bin/env python3
"""Narrow-window overflow test: no sideways page scroll at 600, 720 and 820.

The desktop window is resizable down to 820x560, and the stylesheet has
breakpoints of its own below that (900 px, 720 px and a 600 px block that
stacks the shell), so a rule can overflow at one width while the next one
looks fine. A horizontal scrollbar on the whole window is the one layout
defect that cannot be seen at 1200px, which is the window size the other two
harnesses use.

This test renders the real built UI at each width with the same stubbed
Tauri bridge as ``ui_layout_test.py``, walks every page by ``data-page``,
and fails on any document wider than the viewport. Tables are allowed to
scroll; the document is not. Only a real scroll container
(``overflow-x: auto`` or ``scroll``) is accepted as the answer for a wide
child: an element clipped by ``overflow-x: hidden`` is reported, because
clipping does not let the reader reach the rest. The Providers page is also
measured with its search open, with a zero-match search, and with the
provider drawer open -- the states ``ui_layout_test.py`` declares for layout,
measured here for width.

Usage: python3 scripts/ui_overflow_test.py [--width N] [--height N]
       (--width limits the run to one width; default 600, 720 and 820)
Requires: `pnpm --dir ui build` (dist/) and any Chromium based browser.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ui_layout_test as layout  # noqa: E402  (the harness is shared on purpose)

WIDTHS = (600, 720, 820)
DEFAULT_HEIGHT = 560

PAGES = (
    "overview",
    "providers",
    "models",
    "routing",
    "accounts",
    "activity",
    "takeover",
    "cutover",
    "settings",
)

PAGE_DOORS = {
    "routing": "models",
    "accounts": "providers",
    "cutover": "takeover",
}

# One pixel of rounding is not a defect; a page wider than the window is.
TOLERANCE = 1

MEASURE = """
(() => {
  const width = window.innerWidth;
  const doc = document.documentElement;
  const content = document.querySelector(".content");
  const page = document.querySelector(".page");
  const drawer = document.querySelector(".drawer");
  const offenders = [];
  for (const el of document.querySelectorAll(".page *, .drawer *")) {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.right > width + %d) {
      // A wide table inside its own scroller is the intended answer, not an
      // overflow. Only `auto`/`scroll` actually let the reader reach the rest:
      // `hidden` clips the paint, so an element clipped by it is reported.
      let parent = el.parentElement;
      let scrolled = false;
      while (parent && parent !== document.body) {
        const overflow = getComputedStyle(parent).overflowX;
        if (overflow === "auto" || overflow === "scroll") {
          scrolled = true;
          break;
        }
        if (overflow === "hidden" || overflow === "clip") break;
        parent = parent.parentElement;
      }
      if (scrolled) continue;
      const name = el.tagName.toLowerCase();
      const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).join(".") : "";
      offenders.push(name + (cls ? "." + cls : "") + " right=" + Math.round(box.right));
    }
  }
  return {
    innerWidth: width,
    documentWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
    // `overflow-x: hidden` does not reduce `scrollWidth`: it clips the paint
    // and leaves the full content width reported here. So comparing these two
    // is how the harness tells "the table scrolls" from "the table is cut off".
    contentWidth: content ? content.scrollWidth : 0,
    contentBox: content ? content.clientWidth : 0,
    pageWidth: page ? page.scrollWidth : 0,
    pageBox: page ? page.clientWidth : 0,
    drawerWidth: drawer ? drawer.scrollWidth : 0,
    drawerBox: drawer ? drawer.clientWidth : 0,
    offenders: offenders.slice(0, 8),
  };
})()
""" % TOLERANCE

# A table wider than the window must be absorbed by a scrolling ancestor, not
# clipped by `.content`'s `overflow-x: hidden`.
#
# The fixture's tables happen to fit the content column at 820x560, so measuring
# them proves the page is fine today but not that the containment rule works. The
# probe widens the page's first table to 1200px and re-measures: `scrollWidth` is
# reported for clipped content too, so if no ancestor scrolls, `.content` grows.
# The table's own width is returned as well, so a probe that did nothing cannot
# be read as a pass.
PROBE = """
(() => {
  const table = document.querySelector(".page table");
  if (!table) return { skipped: true };
  const content = document.querySelector(".content");
  const before = content.scrollWidth;
  const previous = table.style.minWidth;
  table.style.minWidth = "1200px";
  const forced = table.getBoundingClientRect().width;
  const after = content.scrollWidth;
  table.style.minWidth = previous;
  return {
    skipped: false,
    before: before,
    after: after,
    forcedWidth: Math.round(forced),
    box: content.clientWidth,
  };
})()
"""


def launch(
    profile: str, debugging_port: int, browser: str, url: str, width: int, height: int
) -> subprocess.Popen:
    return subprocess.Popen(
        [
            browser,
            "--headless=old",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-software-rasterizer",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-sync",
            "--hide-scrollbars",
            "--window-size=%d,%d" % (width, height),
            "--remote-debugging-port=%d" % debugging_port,
            "--user-data-dir=%s" % profile,
            url,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def open_page(devtools: layout.DevTools, name: str) -> None:
    """Select the task door (and sub-page tab) that holds ``name``."""
    door = PAGE_DOORS.get(name, name)
    selector = '[data-page="%s"]' % door
    devtools.click(devtools.element(selector))
    devtools.wait_for(
        "document.querySelector(%s)?.getAttribute('aria-current') === 'page'"
        % json.dumps(selector),
        "the %s page door" % door,
    )
    if name == "cutover":
        # The cutover record is the advanced fold at the foot of the takeover
        # page; its body stays mounted while folded, so openness is the head's
        # aria-expanded.
        head = '[data-advanced="cutover"] .disclosure-head'
        devtools.wait_for(
            "document.querySelector(%s) !== null" % json.dumps(head),
            "the advanced cutover fold",
        )
        if devtools.evaluate(
            "document.querySelector(%s)?.getAttribute('aria-expanded') !== 'true'"
            % json.dumps(head)
        ):
            devtools.click(devtools.element(head))
        devtools.wait_for(
            "document.querySelector(%s)?.getAttribute('aria-expanded') === 'true'"
            % json.dumps(head),
            "the open cutover fold",
        )
    elif door != name:
        tab = '[data-tab="%s"]' % name
        devtools.wait_for(
            "document.querySelector(%s) !== null" % json.dumps(tab),
            "the %s page tab" % name,
        )
        devtools.click(devtools.element(tab))
        devtools.wait_for(
            "document.querySelector(%s)?.getAttribute('aria-selected') === 'true'"
            % json.dumps(tab),
            "the selected %s page tab" % name,
        )


def check(devtools: layout.DevTools, name: str) -> int:
    """Measure one state, print it, and return 1 when it overflows."""
    result = devtools.evaluate(MEASURE)
    over = result["documentWidth"] - result["innerWidth"]
    clipped = result["contentWidth"] - result["contentBox"]
    drawer = result["drawerWidth"] - result["drawerBox"]
    if over > TOLERANCE or clipped > TOLERANCE or drawer > TOLERANCE:
        detail = (
            "  FAIL %-20s document %dpx in a %dpx window (+%dpx), "
            "content %dpx wide in %dpx (+%dpx)"
            % (
                name,
                result["documentWidth"],
                result["innerWidth"],
                over,
                result["contentWidth"],
                result["contentBox"],
                clipped,
            )
        )
        if result["drawerBox"]:
            detail += ", drawer %dpx in %dpx (+%dpx)" % (
                result["drawerWidth"],
                result["drawerBox"],
                drawer,
            )
        print(detail)
        for offender in result["offenders"]:
            print("         %s" % offender)
        return 1
    print(
        "  ok   %-20s document %dpx in a %dpx window, content fits %dpx"
        % (name, result["documentWidth"], result["innerWidth"], result["contentBox"])
    )
    return 0


def check_providers(devtools: layout.DevTools) -> int:
    """Measure the Providers search and drawer states at the current width.

    The selectors come from the declared surfaces rather than from a private
    copy, so a layout fixture that moves cannot leave this harness measuring a
    stale selector: ``providers-search`` is the unfold entry, and the drawer is
    the page's own provider detail, opened by the row button a reader clicks.
    """
    failures = 0
    search = next(surface for surface in layout.SURFACES if surface.id == "providers-search")
    if search.unfold is None:
        raise layout.ProtocolError("providers-search declares no unfold action")
    devtools.wait_for(
        "document.querySelector(%s) !== null" % json.dumps(search.unfold_selector),
        "provider search toggle",
    )
    devtools.click(devtools.element(search.unfold_selector, search.unfold))
    devtools.wait_for(
        "document.querySelector(%s) !== null"
        % json.dumps(search.unfold_anchor or ".controls"),
        "provider search input",
    )
    time.sleep(0.05)
    failures += check(devtools, "providers search")
    devtools.click_selector("#providers-search input")
    devtools.insert_text("no-such-provider")
    devtools.wait_for(
        "document.querySelector('.empty-state[role=status]') !== null",
        "provider search zero-match state",
    )
    time.sleep(0.05)
    failures += check(devtools, "providers search empty")
    devtools.click_selector(".provider-search-toggle")
    devtools.wait_for(
        "document.querySelector('#providers-search') === null",
        "provider search to close",
    )

    devtools.click_selector(".page .list-row > button")
    devtools.wait_for("document.querySelector('.drawer') !== null", "the provider drawer")
    time.sleep(0.1)
    failures += check(devtools, "providers drawer")
    devtools.click(devtools.element(".drawer-head button"))
    devtools.wait_for(
        "document.querySelector('.drawer') === null", "the provider drawer to close"
    )
    return failures


def run_width(devtools: layout.DevTools, width: int, height: int) -> int:
    """Walk every page and provider state at one width and return failures."""
    print("== %dx%d" % (width, height))
    devtools.call(
        "Emulation.setDeviceMetricsOverride",
        {
            "width": width,
            "height": height,
            "deviceScaleFactor": 1,
            "mobile": False,
        },
    )
    failures = 0
    for name in PAGES:
        open_page(devtools, name)
        # Let the page's entrance animation finish so a transform is not
        # measured mid-flight.
        time.sleep(0.2)
        failures += check(devtools, name)
        if name == "providers":
            failures += check_providers(devtools)
    return failures


def containment_probe(devtools: layout.DevTools) -> int:
    """Force a table wider than the window and prove a scroller absorbs it."""
    for name in PAGES:
        open_page(devtools, name)
        time.sleep(0.15)
        if not devtools.evaluate("document.querySelector('.page table') !== null"):
            continue
        probe = devtools.evaluate(PROBE)
        print("  ..   probe on the %s page" % name)
        if probe["forcedWidth"] < 1000:
            print(
                "  FAIL the probe did not widen the table (%dpx): the "
                "containment check proved nothing" % probe["forcedWidth"]
            )
            return 1
        if probe["after"] > probe["box"] + TOLERANCE:
            print(
                "  FAIL a 1200px table widened .content to %dpx in a %dpx "
                "column, so it is clipped rather than scrolled"
                % (probe["after"], probe["box"])
            )
            return 1
        print(
            "  ok   a 1200px table is contained: .content stayed %dpx"
            % probe["box"]
        )
        return 0
    print("  FAIL no page rendered a table to probe with")
    return 1


def main() -> int:
    height = DEFAULT_HEIGHT
    widths = list(WIDTHS)
    arguments = sys.argv[1:]
    for index, argument in enumerate(arguments):
        if argument == "--width" and index + 1 < len(arguments):
            widths = [int(arguments[index + 1])]
        if argument == "--height" and index + 1 < len(arguments):
            height = int(arguments[index + 1])

    if not os.path.exists(os.path.join(layout.DIST, "index.html")):
        print("ui/dist is missing; run `pnpm --dir ui build` first")
        return 2
    browser = layout.find_chromium()
    if not browser:
        print("no Chromium based browser found; the overflow test did not run")
        return 2

    stage = tempfile.mkdtemp(prefix="zr-overflow-")
    shutil.copytree(layout.DIST, stage, dirs_exist_ok=True)
    index = os.path.join(stage, "index.html")
    with open(index, encoding="utf-8") as handle:
        page = handle.read()
    page = page.replace(
        "</body>",
        layout.HARNESS.replace("__SNAPSHOT__", json.dumps(layout.SNAPSHOT)).replace(
            "__SKIN__",
            'localStorage.setItem("zroutery-theme-ref", "industrial"); localStorage.setItem("zroutery-theme", "light");',
        ) + "</body>",
    )
    with open(index, "w", encoding="utf-8") as handle:
        handle.write(page)

    server, port = layout.serve(stage)
    profile = tempfile.mkdtemp(prefix="zr-overflow-profile-")
    debugging_port = layout.free_port()
    url = "http://127.0.0.1:%d/" % port
    browser_proc = launch(profile, debugging_port, browser, url, max(widths), height)
    failures = 0
    try:
        socket_url = layout.page_target(debugging_port, url)
        if not socket_url:
            print("the browser never exposed its page; the test did not run")
            return 2
        devtools = layout.DevTools(socket_url)
        try:
            devtools.wait_for(
                "document.querySelector('.nav-item') !== null", "the dashboard shell"
            )
            for width in widths:
                failures += run_width(devtools, width, height)
            # The containment probe stays on the widest width, where it has the
            # same meaning it had when 820 was the only one measured.
            devtools.call(
                "Emulation.setDeviceMetricsOverride",
                {
                    "width": widths[-1],
                    "height": height,
                    "deviceScaleFactor": 1,
                    "mobile": False,
                },
            )
            failures += containment_probe(devtools)
        finally:
            devtools.close()
    finally:
        browser_proc.kill()
        try:
            browser_proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            browser_proc.kill()
        server.shutdown()
        shutil.rmtree(profile, ignore_errors=True)
        shutil.rmtree(stage, ignore_errors=True)

    print()
    if failures:
        print(
            "%d check(s) failed at %s"
            % (failures, ", ".join("%dx%d" % (width, height) for width in widths))
        )
        return 1
    print(
        "all %d pages fit %s with no horizontal page scroll"
        % (len(PAGES), ", ".join("%dx%d" % (width, height) for width in widths))
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
