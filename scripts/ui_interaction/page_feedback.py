"""Page-level recovery and failure presentation."""
from __future__ import annotations

import json
from cdp_client import DevTools
from .driver import open_page, seed
from .fixtures import BASE_CONFIG


def case_ui33_page_feedback(devtools: DevTools) -> list[str]:
    """Failed operations stay failed and a log read offers a real retry."""
    failures = []
    config = json.loads(json.dumps(BASE_CONFIG))
    for model in config["models"]:
        model["context_window"] = None
    seed(devtools, config=config, catalogues={"deepseek": [{"id": "deepseek-chat", "context_window": 16384}]})
    open_page(devtools, "models")
    devtools.evaluate("""(() => {
      window.__zrStub.rejectNext('save_config', 'fixture metadata save refused');
    })()""")
    devtools.click_selector('[data-panel=models] .controls button.btn-ghost')
    devtools.wait_for("window.__zrStub.log('save_config').some(entry => entry.rejected)", "metadata save rejection")
    devtools.wait_for("!document.querySelector('.busybar')", "metadata save to settle")
    if devtools.evaluate("[...document.querySelectorAll('.toast-ok')].some(el => /Filled missing metadata|already has its metadata/.test(el.textContent))"):
        failures.append("a rejected metadata save announced success")
    if devtools.evaluate("window.__zrStub.state.config.models.some(model => model.context_window !== null)"):
        failures.append("the rejected metadata save changed fixture configuration")

    open_page(devtools, "activity")
    devtools.wait_for("document.querySelector('[data-tab=log]') !== null", "internal log tab")
    devtools.click_selector('[data-tab=log]')
    devtools.evaluate("window.__zrStub.rejectNext('get_logs', 'fixture log read refused')")
    devtools.click_selector('[data-panel=log] button')
    devtools.wait_for("document.querySelector('[data-panel=log] [role=alert]')?.textContent.includes('fixture log read refused')", "log read failure feedback")
    devtools.click_selector('[data-panel=log] button')
    devtools.wait_for("document.querySelector('[data-panel=log] .log-view')?.textContent.includes('fixture log recovered')", "log retry")
    if devtools.evaluate("document.querySelector('[data-panel=log] [role=alert]') !== null"):
        failures.append("successful log retry left the old failure visible")
    devtools.evaluate("window.__zrStub.rejectNext('get_logs', 'fixture following read refused')")
    devtools.wait_for("document.querySelector('[data-panel=log] [role=alert]')?.textContent.includes('fixture following read refused')", "following log failure")
    stop = devtools.evaluate("[...document.querySelectorAll('[data-panel=log] button')].findIndex(el => el.textContent.includes('Stop following'))")
    if stop < 0 or not devtools.evaluate("document.querySelector('[data-panel=log] .log-view')?.textContent.includes('fixture log recovered')"):
        failures.append("following failure hid the last log or its stop action")
    else:
        # Stop while another follow read is in flight. Its delayed resolution
        # must not put the page back into following mode after the user stops.
        devtools.evaluate("""(() => {
          const invoke = window.__TAURI_INTERNALS__.invoke;
          window.__zrLogPending = 0;
          window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
            if (cmd !== 'get_logs') return invoke(cmd, args);
            window.__zrLogPending++;
            try { return await invoke(cmd, args); }
            finally { window.__zrLogPending--; }
          };
          window.__zrStub.setDelay('get_logs', 2200);
        })()""")
        devtools.wait_for("window.__zrLogPending > 0", "a delayed follow read to start")
        devtools.click_selector('[data-panel=log] button', stop)
        devtools.wait_for("document.querySelector('[data-panel=log] .log-view') === null", "stop following after failure")
        devtools.wait_for("window.__zrLogPending === 0", "the delayed follow read to settle")
        stopped_calls = devtools.evaluate("window.__zrStub.log('get_logs').length")
        devtools.evaluate("new Promise(resolve => setTimeout(resolve, 1800))", await_promise=True)
        if devtools.evaluate("window.__zrStub.log('get_logs').length") != stopped_calls:
            failures.append("stopping after failure kept polling the internal log")
        if devtools.evaluate("document.querySelector('[data-panel=log] .log-view') !== null"):
            failures.append("a delayed follow read restarted the stopped log")
        if devtools.evaluate("[...document.querySelectorAll('[data-panel=log] button')].some(el => el.textContent.includes('Stop following'))"):
            failures.append("a delayed follow read restored the stop action")

    open_page(devtools, "overview")
    devtools.evaluate("window.__zrStub.rejectNext('migration_status', 'fixture migration read refused')")
    open_page(devtools, "cutover")
    devtools.wait_for("document.querySelector('[data-panel=cutover] [role=alert]')?.textContent.includes('fixture migration read refused')", "migration read failure feedback")
    if devtools.evaluate("document.querySelector('[data-panel=cutover] .section:first-child')?.textContent.includes('Loading')"):
        failures.append("migration read failure still claimed to be loading")
    if devtools.evaluate("document.querySelectorAll('[data-panel=cutover] [role=alert]').length") != 1:
        failures.append("one migration read failure did not have one page alert")
    if devtools.evaluate("[...document.querySelectorAll('.toast-error')].some(el => el.textContent.includes('fixture migration read refused'))"):
        failures.append("migration read failure repeated the page alert in a toast")
    devtools.evaluate("window.__zrStub.reset()")
    return failures
