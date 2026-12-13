"""Exercise Sub2API account selection and direct check-in in the built UI."""

from __future__ import annotations

import copy

import ui_interaction_test as harness
from cdp_client import DevTools


def case_sub2api_account(devtools: DevTools) -> list[str]:
    config = copy.deepcopy(harness.BASE_CONFIG)
    provider = next(provider for provider in config["providers"] if provider["id"] == "deepseek")
    account = copy.deepcopy(harness.ACCOUNT_QUERY["account"]["providerAccounts"]["accounts"][0])
    account["probe_kind"] = "new_api"
    account["maintenance"].update({
        "checkin_enabled": False,
        "checkin_path": None,
        "checkin_trigger_selector": None,
        "panel_url": None,
        "new_api_user": None,
    })
    provider["accounts"] = [account]
    harness.seed(devtools, config=config, account={"api": True, "token": True, "events": [], "checkin": []})
    harness.open_page(devtools, "providers")
    devtools.click_selector('[aria-label^="Open DeepSeek"]')
    devtools.wait_for("Boolean(document.querySelector('[aria-label=\"Account observation\"]'))", "account panel choice")
    devtools.click_selector('[aria-label="Account observation"]')
    devtools.press_key("End")
    devtools.press_key("Enter")
    saved_account = "window.__zrStub.last('save_config')?.args.config.providers.find(p => p.id === 'deepseek').accounts[0]"
    devtools.wait_for(saved_account + "?.probe_kind === 'sub2api'", "saved Sub2API selection")
    devtools.wait_for("[...document.querySelectorAll('.drawer label.toggle')].some(label => label.textContent.trim() === 'Sub2API check-in')", "Sub2API toggle label")
    toggle = devtools.evaluate("""(() => {
      const label = [...document.querySelectorAll('.drawer label.toggle')]
        .find(label => label.textContent.trim() === 'Sub2API check-in');
      label.scrollIntoView({block: 'center'});
      const r = label.getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()""")
    devtools.click(toggle)
    devtools.wait_for(saved_account + "?.maintenance.checkin_enabled === true", "enabled Sub2API check-in")
    maintenance = devtools.evaluate(saved_account + ".maintenance")
    failures = []
    if maintenance["checkin_path"] or maintenance["checkin_trigger_selector"]:
        failures.append("enabling Sub2API check-in inserted NewAPI browser defaults")
    devtools.press_key("Escape")
    harness.open_page(devtools, "accounts")
    devtools.wait_for("Boolean(document.querySelector('.account-maint'))", "Sub2API account row")
    button = devtools.evaluate("""(() => {
      const button = [...document.querySelectorAll('.account-maint button')]
        .find(button => button.textContent.includes('Check in (direct)'));
      if (!button || button.disabled) return null;
      const r = button.getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()""")
    if button is None:
        return failures + ["Sub2API account has no enabled direct check-in action"]
    devtools.click(button)
    devtools.wait_for("window.__zrStub.last('api_checkin')?.args.accountId === 'main'", "Sub2API direct check-in command")
    call = devtools.evaluate("window.__zrStub.last('api_checkin').args")
    if call != {"providerId": "deepseek", "accountId": "main"}:
        failures.append("direct check-in sent the wrong account or unexpected arguments: %r" % call)
    return failures


if __name__ == "__main__":
    harness.CASES = ({"label": "Sub2API selection, HTTP-only enable and direct check-in", "run": case_sub2api_account},)
    raise SystemExit(harness.main())
