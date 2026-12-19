"""Configuration edits, decision models and catalogue import."""
from __future__ import annotations

import json
import time
from cdp_client import DevTools
from .driver import open_page, unfold_page_form, seed
from .fixtures import BASE_CONFIG, PROVIDER_CATALOGUE_QUERY, CUTOVER_QUERY


# --------------------------------------------------------------------------
# Cases. Each returns a list of failure strings; an empty list is a pass.
# --------------------------------------------------------------------------


def case_ui1_nested_rebase(devtools: DevTools) -> list[str]:
    """Two nested edits in a row, first save delayed, both must survive."""
    seed(devtools, delays={"save_config": 500})
    failures: list[str] = []

    open_page(devtools, "models")
    devtools.wait_for("document.querySelector('.list-row') !== null", "models list")
    # The model is found by its id, not by its position. The list is sorted by
    # provider name, so an ordinal row is whichever provider happens to sort
    # first, and the case asserts on the deepseek model below.
    devtools.evaluate(
        """
        (() => {
          const row = [...document.querySelectorAll('.list-row [aria-label]')]
            .find((r) => r.getAttribute('aria-label')?.startsWith('Open deepseek-chat —'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "model drawer")

    # Capability switches carry their own names, so the case does not depend on
    # the interface language.
    if not devtools.evaluate("document.querySelector(\"[aria-label='Vision']\") !== null"):
        return ["the model drawer did not render the vision toggle"]

    # Two different nested fields, back to back: the second save runs while the
    # first (delayed) one is still in flight.
    devtools.click_selector("[aria-label='Vision']")
    devtools.click_selector("[aria-label='Extended thinking']")

    devtools.wait_for(
        "window.__zrStub.log('save_config').length >= 2", "both saves to be issued", timeout=20.0
    )
    deadline = time.monotonic() + 20.0
    saved = None
    while time.monotonic() < deadline:
        last = devtools.evaluate("window.__zrStub.last('save_config')")
        if last and devtools.evaluate("!document.querySelector('.busybar')"):
            saved = last["args"]["config"]
            break
        time.sleep(0.05)
    if saved is None:
        return ["no save_config reached the fake backend"]

    model = next(
        (m for m in saved["models"] if m["provider_id"] == "deepseek" and m["upstream_model"] == "deepseek-chat"),
        None,
    )
    if model is None:
        return ["the saved config lost the model that was edited"]
    caps = model["capabilities"]
    if not caps["vision"]:
        failures.append("final save has vision=false: the second edit reverted the first")
    if not caps["thinking"]:
        failures.append("final save has thinking=false: the second edit itself was lost")

    # Nested pricing: two different fields of the same object, in sequence.
    # The model starts unpriced, so the first edit has to create the object.
    seed(devtools, delays={"save_config": 500})
    devtools.replace_text("[aria-label='Input price']", "3")
    devtools.press_key("Enter")
    devtools.replace_text("[aria-label='Currency']", "CNY")
    devtools.press_key("Enter")
    devtools.wait_for(
        "window.__zrStub.log('save_config').length >= 2", "both price saves", timeout=20.0
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the queue to drain", timeout=20.0)
    price_saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    price_model = next(
        (m for m in price_saved["models"] if m["provider_id"] == "deepseek"), None
    ) if price_saved else None
    if not price_model or not price_model["pricing"]:
        failures.append("the price edit did not land at all")
    else:
        if price_model["pricing"]["currency"] != "CNY":
            failures.append(
                "currency reverted to %r: the second price save carried a stale pricing object"
                % price_model["pricing"]["currency"]
            )
        if price_model["pricing"]["input_per_mtok"] != 3:
            failures.append("input price is %r, expected 3" % price_model["pricing"]["input_per_mtok"])

    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui2_candidate_priority(devtools: DevTools) -> list[str]:
    """Moving a candidate up must renumber priority, which is what Rust sorts by."""
    seed(devtools)
    failures: list[str] = []

    open_page(devtools, "routing")
    # The routing page splits its three subjects into tabs, so the auto-review
    # section is only mounted once its own tab is selected — and once it is, its
    # Edit button is the only `linky` on the page rather than the second.
    devtools.wait_for("Boolean(document.querySelector('[data-tab=auto]'))", "the routing tabs")
    devtools.click_selector('[data-tab="auto"]')
    devtools.wait_for("document.querySelector('.flow-row') !== null", "auto review tab")
    devtools.click_selector(".section-head button.linky", 0)
    devtools.wait_for("document.querySelector('.drawer table.table') !== null", "auto drawer")

    before = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer table.table tbody tr .model-choice-id'))"
        ".map((td) => td.textContent.trim())"
    )
    if before[:2] != ["deepseek-deepseek-chat", "anthropic-mystery"]:
        failures.append("unexpected pool order before the move: %r" % before)

    # Move the second entry up with a real click on its ↑ button.
    devtools.click_selector(
        "button[aria-label='Move anthropic-mystery up']"
    )
    devtools.wait_for(
        "window.__zrStub.log('save_config').length >= 1", "the move to be saved", timeout=15.0
    )
    time.sleep(0.4)
    saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if not saved:
        return failures + ["no save_config reached the fake backend"]

    candidates = saved["classifier"]["candidates"]
    by_model = {c["model"]: c for c in candidates}
    moved = by_model.get("anthropic-mystery")
    stayed = by_model.get("deepseek-deepseek-chat")
    if moved is None or stayed is None:
        return failures + ["the move lost a candidate: %r" % candidates]
    if not moved["priority"] < stayed["priority"]:
        failures.append(
            "Rust would still try %s first: priorities are %s"
            % (
                "deepseek-deepseek-chat",
                {c["model"]: c["priority"] for c in candidates},
            )
        )

    # The page must draw the same order it just saved, and label it with the
    # priority rule rather than the array position.
    after = devtools.evaluate(
        "Array.from(document.querySelectorAll('.drawer table.table tbody tr .model-choice-id'))"
        ".map((td) => td.textContent.trim())"
    )
    if after[:2] != ["anthropic-mystery", "deepseek-deepseek-chat"]:
        failures.append("the drawer still lists %r after the move" % after)

    # Embedded review is an explicit, saved switch and a bounded total timeout.
    # Real clicks/typing prove both edits retain the reordered pool.
    devtools.click_selector(".drawer input[type='checkbox'][aria-label='Claude Code server-side auto review']")
    devtools.wait_for(
        "window.__zrStub.last('save_config')?.args.config.classifier.server_review === false",
        "the server review switch to be saved",
    )
    timeout_selector = ".drawer input[aria-label='Total review timeout (seconds)']"
    devtools.replace_text(timeout_selector, "17")
    devtools.press_key("Enter")
    devtools.wait_for(
        "window.__zrStub.last('save_config')?.args.config.classifier.server_review_timeout_secs === 17",
        "the review timeout to be saved",
    )
    saved = devtools.evaluate("window.__zrStub.last('save_config').args.config.classifier")
    if saved["server_review"] is not False or saved["server_review_timeout_secs"] != 17:
        failures.append("server review settings did not survive both edits")
    if saved["candidates"] != candidates:
        failures.append("editing server review settings changed the candidate pool")
    devtools.evaluate("window.__zrStub.reset()")
    return failures


def case_ui13_a_catalogue_row_says_no_tier_rather_than_a_dash(devtools) -> list[str]:
    """The catalogue import's batch tier, and the empty string it used to mean.

    Radix cannot show an option whose value is the empty string *and* show its
    placeholder at the same time: the placeholder is what an empty value draws.
    So an option that meant "no tier" and carried the empty string was never
    shown — the dropdown said a generic dash while the option itself was
    marked as the chosen one.

    The fix gives that option a sentinel of its own, and the control now says
    what it means. Catalogue import lives on the Models page, so the case opens
    the import panel there and reads the batch tier.
    """
    failures: list[str] = []
    seed(devtools, **PROVIDER_CATALOGUE_QUERY)
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the model rows")
    unfold_page_form(devtools, "[data-panel=models] input[placeholder='deepseek-chat']")

    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.includes("Browse the provider's catalogue"));
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "Boolean(document.querySelector('[aria-label=\"Add selected as\"]'))",
        "the batch tier control",
        timeout=15.0,
    )
    tier = devtools.evaluate(
        "(() => { const t = document.querySelector('[aria-label=\"Add selected as\"]');"
        " return t ? t.textContent.trim() : null; })()"
    )
    if tier is None:
        failures.append("the catalogue import carried no batch tier control")
    elif "no tier" not in tier:
        failures.append(
            "the tier dropdown says %r where it should say which tier the batch is added as; an "
            "option whose value is the empty string can never be shown" % tier
        )
    return failures


# A decision provider, merged into the default configuration by the harness.
#
# A whole-configuration seed, which the harness normally avoids, because the
# configuration grows a field and the seed would drift. This is spelled out
# here because a decision provider *is* a different kind of provider, and the
# case is about what the drawer offers for one — so the seed has to be one,
# and it has to say so.
DECISION_PROVIDER = {
    "id": "jev",
    "name": "Jev",
    "kind": "decision",
    "base_url": "https://api.typesafe.ai",
    "key_ref": "provider:jev",
    "extra_headers": {},
    "client_profile": "native",
    "bearer_auth": False,
    "enabled": True,
    "timeout_secs": 600,
    "connect_timeout_secs": 15,
    "anthropic_version": None,
    "balance": {"preset": "none", "custom": None},
    "decision": {"path": "/v1/systemone", "threshold": 0.85},
    "quirks": {},
}


# A model on the decision provider.
#
# A decision model cannot serve main traffic, so the dashboard must not offer
# a tier for it: the router would exclude the model from every tier pool, and
# a tier the router silently ignores is a promise the dashboard cannot keep.
DECISION_MODEL = {
    "provider_id": "jev",
    "upstream_model": "jev",
    "tier": None,
    "priority": 0,
    "weight": 1,
    "enabled": True,
    "capabilities": {
        "vision": False,
        "tools": False,
        "thinking": False,
        "structured_output": False,
        "audio": False,
        "video": False,
        "files": False,
    },
    "display_name": None,
    "aliases": [],
    "max_output_tokens": None,
    "pricing": None,
}


def case_ui19_a_decision_provider_offers_its_own_settings(devtools) -> list[str]:
    """A decision endpoint is asked a question, so it has settings of its own.

    The provider drawer's sections are chosen by what the provider *is*: a
    relay publishes a balance, a decision endpoint answers a typed question.
    A decision provider therefore carries the path its endpoint answers on and
    the confidence the answer must carry before Auto review acts on it — and
    a relay carries neither, because neither means anything for it.

    So the drawer shows the decision section for a decision provider and not
    for a relay, and the values it shows are the ones that were saved.
    """
    failures: list[str] = []

    seed(devtools, decisionProvider=DECISION_PROVIDER)
    open_page(devtools, "providers")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the provider rows")
    devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('.page .list-row')];
          const row = rows.find((r) => r.textContent.includes('Jev'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the provider drawer")

    body = devtools.evaluate("document.querySelector('.drawer').innerText")
    if "Required confidence" not in body:
        failures.append("the decision provider's own settings are not in the drawer: %r" % body)
    if "/v1/systemone" not in body:
        failures.append("the decision path is not shown: %r" % body)
    # The summary's *Endpoint* row is where an operator checks the address, and
    # for a decision provider that address is the base url plus the path — the
    # base alone is the half of it that is not called.
    if "https://api.typesafe.ai/v1/systemone" not in body:
        failures.append(
            "the endpoint row does not say the url the decision endpoint is called at: %r"
            % body
        )
    # The model on it is not offered a tier. The router excludes a decision
    # model from every tier pool, so a tier the dashboard let the operator pick
    # would be one the router silently ignores.
    #
    # The provider's drawer is closed first: a drawer left open over the
    # models page would be the drawer the case found, and it is the wrong one.
    devtools.evaluate(
        """
        (() => {
          const close = document.querySelector('.drawer-head button');
          if (close) close.click();
        })()
        """
    )
    seed(devtools, decisionProvider=DECISION_PROVIDER, decisionModel=DECISION_MODEL)
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.page .list-row'))", "the model rows")
    devtools.evaluate(
        """
        (() => {
          const rows = [...document.querySelectorAll('.page .list-row')];
          const row = rows.find((r) => r.textContent.includes('jev'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the model drawer")
    model = devtools.evaluate("document.querySelector('.drawer').innerText")
    if "Why no tier" not in model or "cannot answer chat" not in model:
        failures.append("the decision model's tier is not explained: %r" % model)
    # A decision model can still be tripped. Only its runtime duration picker
    # may be enabled; a tier picker must be absent or disabled.
    enabled = devtools.evaluate(
        """
        (() => {
          const drawer = document.querySelector('.drawer');
          if (!drawer) return null;
          return [...drawer.querySelectorAll('[role="combobox"]')]
            .filter((t) => !t.disabled && t.getAttribute('data-disabled') !== 'true')
            .map((t) => t.getAttribute('aria-label'));
        })()
        """
    )
    if enabled != ["Trip duration"]:
        failures.append(
            "expected only Trip duration enabled in the decision model's drawer, got %r"
            % enabled
        )

    # And a relay carries neither, because neither means anything for it.
    devtools.click_selector(".drawer-head button")
    devtools.wait_for("document.querySelector('.drawer') === null", "the model drawer to close")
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
    relay = devtools.evaluate("document.querySelector('.drawer').innerText")
    if "Required confidence" in relay:
        failures.append("a relay is offered the decision settings, which mean nothing for it")

    return failures


def case_ui20_the_auto_mode_editor_names_the_decision_answer(devtools) -> list[str]:
    """The Auto Mode's editor says how a verdict arrives, and names both ways.

    The editor told the operator that a verdict is parsed *only* from
    `<block>yes|no</block>`. That was true while every candidate answered in
    prose, and it stopped being true when a decision model could answer with a
    probability instead — so the sentence the operator reads was wrong about
    the thing it describes.

    So the editor names both: the tag a language model answers with, and the
    probability a decision model answers with.
    """
    failures: list[str] = []

    seed(devtools, **CUTOVER_QUERY)
    open_page(devtools, "routing")
    devtools.wait_for("Boolean(document.querySelector('[data-tab=auto]'))", "the auto mode tab")
    devtools.click_selector('[data-tab="auto"]')
    devtools.wait_for("Boolean(document.querySelector('.page .linky'))", "the edit control")
    devtools.evaluate(
        """
        (() => {
          // The inactive tab's panel is still mounted, so the first match for
          // the edit control may be a hidden one — and clicking a hidden
          // button does nothing. `offsetParent` is null for a hidden element
          // and set for a visible one.
          //
          // The label is the harness's own language, which is English: the
          // harness pins it, and a case that looked for the Chinese label
          // would find nothing and time out.
          const edit = [...document.querySelectorAll('.page .linky')]
            .find((b) => b.textContent.includes('Edit') && b.offsetParent !== null);
          if (edit) edit.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the auto mode drawer")

    body = devtools.evaluate("document.querySelector('.drawer').innerText")
    if "<block>yes|no</block>" not in body:
        failures.append("the editor no longer says how a language model answers: %r" % body)
    if "probability" not in body:
        failures.append(
            "the editor does not say how a decision model answers: %r" % body
        )
    return failures


def case_ui21_the_auto_mode_pool_marks_a_decision_candidate(devtools) -> list[str]:
    """A decision candidate is in the pool by name, and says what it is.

    A decision model looks like any other row in the Auto Mode's pool, but it
    is asked a typed question and answers with a probability instead of a tag.
    The choice between one and a chat model is a choice between the two ways a
    verdict arrives, so the menu that offers it and the row it lands in both
    say which one it is — before and after it is added.
    """
    failures: list[str] = []

    seed(devtools, decisionProvider=DECISION_PROVIDER, decisionModel=DECISION_MODEL)
    open_page(devtools, "routing")
    devtools.wait_for("Boolean(document.querySelector('[data-tab=auto]'))", "the auto mode tab")
    devtools.click_selector('[data-tab="auto"]')
    devtools.wait_for("Boolean(document.querySelector('.page .linky'))", "the edit control")
    devtools.evaluate(
        """
        (() => {
          // The inactive tab's panel stays mounted, so click the visible edit
          // control rather than the first one in the document.
          const edit = [...document.querySelectorAll('.page .linky')]
            .find((b) => b.textContent.includes('Edit') && b.offsetParent !== null);
          if (edit) edit.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the auto mode drawer")

    # The add menu says which kind of model an entry is, before it is added.
    # The harness pins English, so the label it looks for is the English one.
    devtools.click_selector('.drawer [aria-label^="Add a model"]')
    devtools.wait_for(
        "Boolean(document.querySelector('.select-menu [role=\"option\"]'))",
        "the add-model menu",
    )
    labels = devtools.evaluate(
        """
        [...document.querySelectorAll('.select-menu [role="option"]')]
          .map((option) => option.textContent)
        """
    )
    jev = next((label for label in labels if "jev-jev" in label), None)
    if jev is None:
        failures.append("the decision model is not offered by the add menu: %r" % labels)
    elif "Decision model" not in jev:
        failures.append("the add menu does not say what the decision model is: %r" % jev)

    # Add it, through a real click on the menu item, and read the row it lands
    # in: the badge and the menu label are the same fact on either side of the
    # choice.
    point = devtools.evaluate(
        """
        (() => {
          const item = [...document.querySelectorAll('.select-menu [role="option"]')]
            .find((option) => option.textContent.includes('jev-jev'));
          if (!item) return null;
          const rect = item.getBoundingClientRect();
          return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
        })()
        """
    )
    if point is None:
        failures.append("the decision model's menu item has no place to click")
        return failures
    devtools.click(point)
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('.drawer .table tbody tr')]"
        ".find((row) => row.textContent.includes('jev-jev')))",
        "the decision candidate in the pool",
    )
    row = devtools.evaluate(
        """
        (() => {
          const row = [...document.querySelectorAll('.drawer .table tbody tr')]
            .find((candidate) => candidate.textContent.includes('jev-jev'));
          return row ? row.innerText : null;
        })()
        """
    )
    if row is None:
        failures.append("the decision model was not added to the pool")
    elif "Decision model" not in row:
        failures.append("the pool row does not say the candidate is a decision model: %r" % row)

    return failures


def case_ui22_one_click_adds_the_zen_jev_preset(devtools) -> list[str]:
    """One control, one save, and the Auto mode pool is on Zen's free Jev.

    The preset is three facts — the decision provider, the model that names it
    and the pool member that reaches it — and they are only useful together. The
    case reads the single save the button issues: the provider is keyless and
    points at the System One path, the model is declared, the candidate is first
    (priorities shifted, not overwritten) and Auto review is on. The second half
    is the idempotence: once the candidate is there, the button must be gone.
    """
    failures: list[str] = []

    open_page(devtools, "routing")
    devtools.wait_for("Boolean(document.querySelector('[data-tab=auto]'))", "the auto review tab")
    devtools.click_selector('[data-tab="auto"]')
    devtools.wait_for("Boolean(document.querySelector('.page .linky'))", "the edit control")
    devtools.evaluate(
        """
        (() => {
          const edit = [...document.querySelectorAll('.page .linky')]
            .find((b) => b.textContent.includes('Edit') && b.offsetParent !== null);
          if (edit) edit.click();
        })()
        """
    )
    devtools.wait_for("document.querySelector('.drawer') !== null", "the auto review drawer")

    button = (
        "[...document.querySelectorAll('.drawer .controls button')]"
        ".find((b) => b.textContent.includes(\"OpenCode Zen's free Jev\"))"
    )
    devtools.wait_for("Boolean(%s)" % button, "the Jev preset button")
    point = devtools.evaluate(
        """
        (() => {
          const b = %s;
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return {x: r.left + r.width / 2, y: r.top + r.height / 2};
        })()
        """
        % button
    )
    if point is None:
        return ["the Jev preset button has no place to click"]
    devtools.click(point)

    devtools.wait_for("Boolean(window.__zrStub.last('save_config'))", "the preset save")
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    config = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if config is None:
        return ["the preset issued no save_config"]

    provider = next((p for p in config["providers"] if p.get("kind") == "decision"), None)
    if provider is None:
        failures.append("the preset did not create a decision provider")
        return failures
    expected = {
        "base_url": "https://opencode.ai/inference/systemone",
        "key_ref": "",
        "client_profile": "native",
    }
    for field, value in expected.items():
        if provider.get(field) != value:
            failures.append("provider.%s is %r, expected %r" % (field, provider.get(field), value))
    if provider.get("extra_headers", {}).get("x-opencode-client") != "zroutery":
        failures.append("the provider does not identify itself to Zen: %r" % provider.get("extra_headers"))
    decision = provider.get("decision") or {}
    if decision.get("path") != "/v1/systemone":
        failures.append("decision.path is %r" % decision.get("path"))
    if decision.get("threshold") != 0.6:
        failures.append("decision.threshold is %r, expected 0.6" % decision.get("threshold"))

    model = next(
        (
            m
            for m in config["models"]
            if m["provider_id"] == provider["id"] and m["upstream_model"] == "jev-1.13-free"
        ),
        None,
    )
    if model is None:
        failures.append("the preset did not declare the jev-1.13-free model")

    candidates = config["classifier"]["candidates"]
    jev_id = "%s-jev-1.13-free" % provider["id"]
    jev = next((c for c in candidates if c["model"] == jev_id), None)
    if jev is None:
        failures.append("the preset did not add %s to the pool" % jev_id)
    else:
        if jev["priority"] != 10:
            failures.append("Jev is at priority %r, not first" % jev["priority"])
        if not jev["enabled"]:
            failures.append("the Jev candidate is disabled")
        others = [c["priority"] for c in candidates if c["model"] != jev_id]
        if any(p <= 10 for p in others):
            failures.append("existing candidates were not shifted behind Jev: %r" % others)
    if not config["classifier"]["enabled"]:
        failures.append("the preset left Auto review off")

    # Idempotence: the candidate is in the pool, so the button must be gone.
    devtools.wait_for(
        "!Boolean(%s)" % button, "the preset button to disappear once it has landed"
    )

    return failures


def case_ui23_rename_moves_the_references_it_changed(devtools) -> list[str]:
    """Renaming a model is an identity change, and the references move with it.

    The Auto review pool and the vision model name a model by its exposed id.
    Renaming used to leave both pointing at an id that no longer existed: the
    pool quietly skipped the candidate and the vision fallback silently degraded
    to the placeholder. The rename now commits the model and both references in
    one save, keeps the drawer on the renamed model, and refuses a name another
    model already answers to.
    """
    failures: list[str] = []

    config = json.loads(json.dumps(BASE_CONFIG))
    config["vision"]["model"] = "deepseek-deepseek-chat"
    # An alias on another model is the collision the name check has to see.
    for model in config["models"]:
        if model["provider_id"] == "anthropic":
            model["aliases"] = ["deepseek-chat-v2"]
    seed(devtools, config=config)

    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the models list")
    # By id, not by position: the list sorts by provider name, and the case
    # renames and then asserts on the deepseek model.
    devtools.evaluate(
        """
        (() => {
          const row = [...document.querySelectorAll('.list-row [aria-label]')]
            .find((r) => r.getAttribute('aria-label')?.startsWith('Open deepseek-chat —'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.drawer'))", "the model drawer")

    # Drive the upstream-name field inside the drawer. The add form uses
    # "Model name"; the editable identity is now labelled "Upstream model".
    devtools.replace_text(".drawer [aria-label='Upstream model']", "deepseek-chat-v3")
    devtools.press_key("Enter")
    devtools.wait_for(
        "Boolean(window.__zrStub.last('save_config'))", "the rename save", timeout=20.0
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if saved is None:
        return ["the rename issued no save_config"]

    renamed = next(
        (
            m
            for m in saved["models"]
            if m["provider_id"] == "deepseek" and m["upstream_model"] == "deepseek-chat-v3"
        ),
        None,
    )
    if renamed is None:
        failures.append("the model was not renamed")
    candidates = [c["model"] for c in saved["classifier"]["candidates"]]
    if "deepseek-deepseek-chat-v3" not in candidates:
        failures.append("the auto review candidate was not moved: %r" % candidates)
    if "deepseek-deepseek-chat" in candidates:
        failures.append("the old id is still in the pool: %r" % candidates)
    if saved["vision"]["model"] != "deepseek-deepseek-chat-v3":
        failures.append("vision.model is %r" % saved["vision"]["model"])

    # The drawer follows the new identity instead of closing on the old one.
    title = devtools.evaluate(
        "(document.querySelector('.drawer .drawer-head')||{}).innerText || ''"
    )
    if "deepseek-chat-v3" not in title:
        failures.append("the drawer did not follow the rename: %r" % title)

    # A name another model already answers to is refused before the save.
    before = devtools.evaluate("window.__zrStub.log('save_config').length")
    devtools.replace_text(".drawer [aria-label='Upstream model']", "chat-v2")
    devtools.press_key("Enter")
    devtools.wait_for(
        "Boolean(document.querySelector('.drawer .field-hint-danger'))",
        "the collision to be named",
        timeout=10.0,
    )
    hint = devtools.evaluate(
        "(document.querySelector('.drawer .field-hint-danger')||{}).innerText || ''"
    )
    if "deepseek-chat-v2" not in hint:
        failures.append("the collision hint does not name the taken id: %r" % hint)
    after = devtools.evaluate("window.__zrStub.log('save_config').length")
    if after != before:
        failures.append("a colliding rename reached the backend: %d -> %d" % (before, after))

    return failures


def case_ui24_catalogue_import_adds_several_models(devtools) -> list[str]:
    """The models page can import several catalogue entries in one save.

    The provider drawer could add one entry at a time; this is the bulk path.
    The case selects two rows, adds them in one save, and reads the fields that
    used to be dropped: the context window from the catalogue and the tier the
    batch was assigned.
    """
    failures: list[str] = []

    seed(
        devtools,
        catalogues={
            "deepseek": [
                {"id": "deepseek-reasoner", "pricing": None, "free": False, "context_window": 1000000},
                {"id": "deepseek-coder", "pricing": None, "free": True},
            ]
        },
    )
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the models list")
    unfold_page_form(devtools, "[data-panel=models] input[placeholder='deepseek-chat']")

    # The add section defaults to the first provider; open its catalogue.
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('button')]"
        ".find((b) => b.textContent.includes(\"Browse the provider's catalogue\")))",
        "the catalogue button",
    )
    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.includes("Browse the provider's catalogue"));
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "Boolean(document.querySelector(\"input[aria-label='deepseek-reasoner']\"))",
        "the catalogue rows",
        timeout=15.0,
    )
    devtools.click_selector("input[aria-label='deepseek-reasoner']")
    devtools.click_selector("input[aria-label='deepseek-coder']")
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('button')]"
        ".find((b) => b.textContent.includes('Add selected (2)')))",
        "the batch count",
    )
    removed = devtools.evaluate("window.__zrStub.log('save_config').length")
    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.includes('Add selected (2)'));
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.log('save_config').length > %d" % removed,
        "the import save",
        timeout=20.0,
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if saved is None:
        return ["the import issued no save_config"]

    by_name = {m["upstream_model"]: m for m in saved["models"]}
    reasoner = by_name.get("deepseek-reasoner")
    coder = by_name.get("deepseek-coder")
    if reasoner is None or coder is None:
        failures.append("the import did not add both models: %r" % sorted(by_name))
    else:
        if reasoner.get("context_window") != 1000000:
            failures.append(
                "the catalogue context window was dropped: %r" % reasoner.get("context_window")
            )
        if reasoner.get("tier") is not None:
            failures.append("the batch should land unclassified by default: %r" % reasoner.get("tier"))
    saves = devtools.evaluate("window.__zrStub.log('save_config').length")
    if saves != removed + 1:
        failures.append("the batch took %d saves, not one" % (saves - removed))

    return failures


def case_ui31_the_add_form_lands_in_view_and_takes_focus(devtools: DevTools) -> list[str]:
    """The header add action lands its form in view, focused, above the list.

    The add form used to mount below the whole list and its pager, so on a
    full catalogue the header click looked like a no-op: the form sat
    thousands of pixels down and the focus stayed on the trigger. The harness
    scrolls nothing after the click — the app itself must put the first field
    where the reader is, give it focus, and mount the form ahead of the list
    it edits.
    """
    failures: list[str] = []
    seed(devtools)
    open_page(devtools, "models")
    devtools.wait_for("document.querySelector('.list-row') !== null", "the models list")
    form = "[data-panel=models] input[placeholder='deepseek-chat']"
    unfold_page_form(devtools, form)
    devtools.wait_for(
        "document.activeElement === document.querySelector(%s)" % json.dumps(form),
        "the add form's first field to take focus",
    )
    seen = devtools.evaluate(
        """
        (() => {
          const input = document.activeElement;
          if (!input || input.tagName !== 'INPUT') return null;
          const rect = input.getBoundingClientRect();
          const row = document.querySelector('.list-row');
          return {
            top: rect.top,
            bottom: rect.bottom,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            beforeList: row
              ? Boolean(input.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
              : null,
          };
        })()
        """
    )
    if seen is None:
        return ["the focused element is not the add form's first input"]
    if not (0 <= seen["top"] < seen["innerHeight"] and 0 < seen["bottom"] <= seen["innerHeight"]):
        failures.append("the add form's first input is outside the viewport: %r" % seen)
    if seen["beforeList"] is not True:
        failures.append("the add form does not mount ahead of the list it edits: %r" % seen)

    # Folding again returns the reader to the trigger, and reopening lands on
    # the form once more: the action stays repeatable from where it left them.
    devtools.click_selector(".tab-panel .page-head-actions button.linky")
    devtools.wait_for(
        "document.querySelector(%s) === null" % json.dumps(form),
        "the folded add form",
    )
    devtools.click_selector(".tab-panel .page-head-actions button.linky")
    devtools.wait_for(
        "document.activeElement === document.querySelector(%s)" % json.dumps(form),
        "the reopened add form to take focus again",
    )
    return failures


# --------------------------------------------------------------------------
# Batch operations on the model list (C4).
# --------------------------------------------------------------------------


def case_ui39_the_batch_bar_disables_several_models(devtools) -> list[str]:
    """A checkbox makes the list a batch, and Disable is one save for all of it.

    The checkbox is the row's own control, so checking a row must not open the
    drawer as a side effect of the row's click. The bar appears with the count,
    and the action writes every checked model in a single save rather than one
    save per row.
    """
    failures: list[str] = []
    seed(devtools)
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the model rows")

    devtools.click_selector("input[aria-label='Select deepseek-chat']")
    devtools.click_selector("input[aria-label='Select mystery']")
    if devtools.evaluate("document.querySelector('.drawer') !== null"):
        failures.append("checking a row opened its drawer")
    devtools.wait_for(
        "Boolean([...document.querySelectorAll('button')]"
        ".find((b) => b.textContent.trim() === 'Disable'))",
        "the batch bar",
    )
    count = devtools.evaluate(
        "[...document.querySelectorAll('.muted')]"
        ".map((s) => s.textContent.trim()).find((text) => text.includes('selected'))"
    )
    if count != "2 selected":
        failures.append("the batch bar does not count the checked rows: %r" % count)

    before = devtools.evaluate("window.__zrStub.log('save_config').length")
    devtools.evaluate(
        """
        (() => {
          const b = [...document.querySelectorAll('button')]
            .find((x) => x.textContent.trim() === 'Disable');
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for(
        "window.__zrStub.log('save_config').length > %d" % before,
        "the batch save",
        timeout=20.0,
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if saved is None:
        return failures + ["the batch disable issued no save_config"]
    for exposed in ("deepseek-deepseek-chat", "anthropic-mystery"):
        model = next(
            (
                m
                for m in saved["models"]
                if "%s-%s" % (m["provider_id"], m["upstream_model"]) == exposed
            ),
            None,
        )
        if model is None:
            failures.append("the save lost %s" % exposed)
        elif model["enabled"]:
            failures.append("%s is still enabled after Disable" % exposed)
    saves = devtools.evaluate("window.__zrStub.log('save_config').length") - before
    if saves != 1:
        failures.append("the batch took %d saves, not one" % saves)
    return failures


def case_ui40_the_batch_bar_sets_one_tier_and_skips_decision_models(devtools) -> list[str]:
    """One tier for the batch, written once; a decision model is skipped and counted.

    A decision model answers typed questions and cannot serve a chat request,
    so it holds no tier. The batch must not write one to it, and must say how
    many it skipped instead of quietly doing less than the button promised.
    """
    failures: list[str] = []
    seed(
        devtools,
        decisionProvider=DECISION_PROVIDER,
        decisionModel=DECISION_MODEL,
        delays={"save_config": 200},
    )
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the model rows")
    for name in ("deepseek-chat", "mystery", "jev"):
        devtools.click_selector("input[aria-label='Select %s']" % name)
    devtools.wait_for(
        "Boolean(document.querySelector(\"[aria-label^='Set tier']\"))",
        "the batch tier picker",
    )
    devtools.click_selector("[aria-label^='Set tier']")
    devtools.wait_for(
        "Boolean(document.querySelector('.select-menu [role=\"option\"]'))",
        "the tier menu",
    )
    point = devtools.evaluate(
        """
        (() => {
          const item = [...document.querySelectorAll('.select-menu [role="option"]')]
            .find((option) => option.textContent.trim() === 'Reasoning');
          if (!item) return null;
          const rect = item.getBoundingClientRect();
          return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
        })()
        """
    )
    if point is None:
        return failures + ["the tier menu did not offer Reasoning"]
    devtools.click(point)
    devtools.wait_for(
        "Boolean(window.__zrStub.last('save_config'))", "the batch tier save", timeout=20.0
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    saved = devtools.evaluate("window.__zrStub.last('save_config').args.config")
    tiers = {
        "%s-%s" % (m["provider_id"], m["upstream_model"]): m.get("tier")
        for m in saved["models"]
    }
    if tiers.get("deepseek-deepseek-chat") != "reasoning":
        failures.append("the tier was not applied to deepseek: %r" % tiers)
    if tiers.get("anthropic-mystery") != "reasoning":
        failures.append("the tier was not applied to anthropic: %r" % tiers)
    if tiers.get("jev-jev") is not None:
        failures.append("a decision model was given a tier: %r" % tiers)
    saves = devtools.evaluate("window.__zrStub.log('save_config').length")
    if saves != 1:
        failures.append("the batch took %d saves, not one" % saves)

    deadline = time.monotonic() + 10.0
    toast = ""
    while time.monotonic() < deadline:
        toast = devtools.evaluate(
            "(document.querySelector('.toast')||{innerText:''}).innerText"
        )
        if "decision model" in toast:
            break
        time.sleep(0.05)
    if "decision model" not in toast:
        failures.append("the skipped decision model was not reported: %r" % toast)
    return failures


def case_ui41_batch_delete_lists_and_clears_references(devtools) -> list[str]:
    """The delete confirmation names every reference, and the save removes exactly those.

    A model can be named from outside its own entry by the Auto Mode pool (by
    exposed id *or* alias) and by the vision fallback. The confirmation lists
    them before anything is deleted, the save cleans them in the same write,
    and a model with no references gets a sentence instead of an empty list.
    """
    failures: list[str] = []
    config = json.loads(json.dumps(BASE_CONFIG))
    config["vision"]["model"] = "deepseek-deepseek-chat"
    for model in config["models"]:
        if model["provider_id"] == "deepseek":
            model["aliases"] = ["ds-chat"]
    config["classifier"]["candidates"] = [
        {"model": "deepseek-deepseek-chat", "priority": 10, "enabled": True},
        {"model": "ds-chat", "priority": 30, "enabled": False},
    ]
    seed(devtools, config=config)
    open_page(devtools, "models")
    devtools.wait_for("Boolean(document.querySelector('.list-row'))", "the model rows")

    devtools.click_selector("input[aria-label='Select deepseek-chat']")
    devtools.evaluate(
        """
        (() => {
          const row = [...document.querySelectorAll('.list-row [aria-label]')]
            .find((r) => r.getAttribute('aria-label')?.startsWith('Open deepseek-chat —'));
          if (row) row.click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.drawer'))", "the model drawer")
    used = devtools.evaluate("document.querySelector('.drawer').innerText")
    for wanted in (
        "Used by",
        "Tier pool",
        "Standard",
        "priority 1 of 1 enabled",
        "Auto Mode pool",
        "deepseek-deepseek-chat · priority 10",
        "ds-chat · priority 30",
        "Vision fallback",
    ):
        if wanted not in used:
            failures.append("the drawer does not show %r: %r" % (wanted, used))

    # The batch bar sits behind the drawer's veil, so the click is dispatched to
    # its button directly; the drawer stays open for the close assertion below.
    devtools.evaluate(
        """
        (() => {
          const b = document.querySelector("[aria-label='Delete selected models']");
          if (b) b.click();
        })()
        """
    )
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the delete confirmation")
    question = devtools.evaluate("document.querySelector('.confirm').innerText")
    for wanted in (
        "Delete 1 model?",
        "Auto Mode candidate · deepseek-deepseek-chat (priority 10)",
        "Auto Mode candidate · ds-chat (priority 30)",
        "Vision fallback · deepseek-deepseek-chat",
    ):
        if wanted not in question:
            failures.append("the confirmation does not name %r: %r" % (wanted, question))

    before = devtools.evaluate("window.__zrStub.log('save_config').length")
    devtools.click_selector(".confirm-actions button", 1)
    devtools.wait_for(
        "window.__zrStub.log('save_config').length > %d" % before,
        "the delete save",
        timeout=20.0,
    )
    devtools.wait_for("!document.querySelector('.busybar')", "the save to drain", timeout=20.0)
    saved = devtools.evaluate(
        "(window.__zrStub.last('save_config')||{args:{config:null}}).args.config"
    )
    if saved is None:
        return failures + ["the delete issued no save_config"]
    if any(
        m["provider_id"] == "deepseek" and m["upstream_model"] == "deepseek-chat"
        for m in saved["models"]
    ):
        failures.append("the model was not deleted")
    remaining = [c["model"] for c in saved["classifier"]["candidates"]]
    if remaining:
        failures.append("the pool was not cleaned: %r" % remaining)
    if saved["vision"]["model"] is not None:
        failures.append(
            "the vision fallback still names a deleted model: %r" % saved["vision"]["model"]
        )
    if devtools.evaluate("document.querySelector('.drawer') !== null"):
        failures.append("the drawer stayed open on a model that no longer exists")
    checked = devtools.evaluate(
        "document.querySelectorAll('.list-row input[type=checkbox]:checked').length"
    )
    if checked != 0:
        failures.append("the selection was not cleared: %d checked" % checked)

    # Nothing else names the remaining model, and the dialog says so rather than
    # listing an empty reference set.
    devtools.click_selector("input[aria-label='Select mystery']")
    devtools.wait_for(
        "Boolean(document.querySelector(\"[aria-label='Delete selected models']\"))",
        "the batch bar again",
    )
    devtools.click_selector("[aria-label='Delete selected models']")
    devtools.wait_for("Boolean(document.querySelector('.confirm'))", "the second confirmation")
    plain = devtools.evaluate("document.querySelector('.confirm').innerText")
    if "Nothing else references" not in plain:
        failures.append("the no-reference confirmation does not say only the model goes: %r" % plain)
    devtools.click_selector(".confirm-actions button", 0)
    devtools.wait_for("document.querySelector('.confirm') === null", "the cancelled confirmation")
    after = devtools.evaluate("window.__zrStub.log('save_config').length")
    if after != before + 1:
        failures.append("cancelling still saved: %d -> %d" % (before, after))
    return failures
