"""Learning evidence and promotion criteria."""
from __future__ import annotations

from cdp_client import DevTools
from .driver import open_page, seed


# --------------------------------------------------------------------------
# The learning panel's fixtures
# --------------------------------------------------------------------------


def ml_status() -> dict:
    """A status document for a build whose learning stack is on and holds no model.

    Every counter is present on purpose: the panel reads them unconditionally and
    formats them as numbers, so a document missing one would crash the page rather
    than test it. The zero model is the state this case needs — a refused round is
    only interesting when nothing is serving.
    """
    return {
        "routing_enabled": True,
        "durable_state": True,
        "traces_open": True,
        "model_store_open": True,
        "active": None,
        "active_decision": None,
        "history": [],
        "routing": {
            "rankings": 0,
            "fallbacks": 0,
            "explorations": 0,
            "blind_explorations": 0,
            "attached": False,
        },
        "exploration_probability": 0.0,
        "exploration_seed": 0,
        "blind_candidates": [],
        "dataset": {
            "ingested": 34,
            "samples": 34,
            "no_decision_time_input": 0,
            "rejected": 0,
            "evicted_by_count": 0,
            "evicted_by_age": 0,
            "faults": 0,
        },
        "traces": {"appended": 34, "nothing": 0, "refused": 0, "io_errors": 0},
        "shadow": {"enabled": True, "decisions_recorded": 34, "faults": 0},
        "read_at": 1_760_000_000,
    }


ML_TRACES = {
    "records": 34,
    "bytes_on_disk": 1024,
    "path": "/tmp/zroutery/traces.jsonl",
    "counters": {"appended": 34, "nothing": 0, "refused": 0, "io_errors": 0},
    "error": None,
}


# Two criteria: one that refused and one that held. The refused one is the whole
# point of the case, and the held one proves the panel does not dump thirty rows
# of agreement on top of the answer.
ML_ROUND = {
    "round": {
        "traces_read": 34,
        "candidate_commit": "c0ffee00c0ffee00",
        "decision": {
            "verdict": "blocked",
            "candidate_commit": "c0ffee00c0ffee00",
            "model_id": "ml.candidate",
            "learning_event_count": 34,
            "dataset_fingerprint": "d00dfeed",
            "fitted_partition_fingerprint": "feedface",
            "holdout_loss": 0.4321,
            "gate_config_identity": "gate@1",
            "criteria": [
                # The names here are the ones the gate actually emits: the panel
                # translates them by id, so a fixture that invented a name would
                # test the fallback path and never the translation table.
                {
                    "name": "paired_evidence",
                    "held": False,
                    "measured": 12,
                    "threshold": 30,
                    "reason": "12 effective holdout decisions against a floor of 30",
                },
                {
                    "name": "dataset_identity",
                    "held": True,
                    "measured": None,
                    "threshold": None,
                    "reason": "34 decisions carry the fitted dataset fingerprint",
                },
            ],
            "baseline": "baseline.priority",
            "paired_requests": 12,
            "decided_at": 1_760_000_000,
            "revision": None,
        },
        "analysis": None,
        "policy_choices": {"alpha/model": 34},
        "installed": None,
        "reload": {"attached": False, "commit_id": None, "error": None},
        "reason": None,
        "error": None,
    },
    "status": ml_status(),
}


ML_QUERY = {"status": ml_status(), "traces": ML_TRACES, "round": ML_ROUND}


def case_ui5_refused_round_shows_its_criteria(devtools: DevTools) -> list[str]:
    """A refused promotion must name the criterion that refused it.

    The backend has always sent the gate's per-criterion evidence; the panel used
    to render one word, ``blocked``, which is the verdict and not the reason. An
    operator who reads "blocked" cannot tell a model that was judged and lost from
    a body that was too small to judge, and those send them to different places.

    The click is a real mouse event on the button the operator would press, and
    every assertion is read out of the rendered text rather than from component
    state, so a panel that received the data and did not draw it fails here.
    """
    failures: list[str] = []
    seed(devtools)
    # The learned panel is the first of the three routing subjects, so the path
    # to it is a page and then a tab. Clicking the page alone leaves the panel
    # unmounted and the judge button nowhere.
    open_page(devtools, "routing")
    devtools.wait_for(
        "Boolean(document.querySelector('[data-tab=ml]'))", "the learned-routing tab"
    )
    devtools.click_selector('[data-tab="ml"]')
    devtools.wait_for(
        "document.body.innerText.includes('Judge a candidate')", "the learning panel"
    )

    def box_for(expression: str) -> dict | None:
        # Scrolled into view first: the panel is taller than the viewport, and a
        # click at the coordinates of an element below the fold lands on whatever
        # is there instead.
        return devtools.evaluate(
            "(() => {"
            "  const el = %s;"
            "  if (!el) return null;"
            "  el.scrollIntoView({ block: 'center' });"
            "  const r = el.getBoundingClientRect();"
            "  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };"
            "})()" % expression
        )

    judge = box_for(
        "Array.from(document.querySelectorAll('button'))"
        ".find((b) => b.textContent.trim() === 'Judge a candidate')"
    )
    if not judge:
        return ["the round's judge button is not on the page"]
    devtools.click(judge)

    devtools.wait_for(
        "window.__zrStub.log('run_ml_promotion_round').length >= 1",
        "the round to reach the backend",
        timeout=15.0,
    )
    # The criteria sit behind a disclosure that is closed until someone asks why,
    # so the verdict is the first thing read and the evidence is one click away.
    guard = box_for(
        "Array.from(document.querySelectorAll('.disclosure-head'))"
        ".find((b) => b.textContent.includes('Gate criteria'))"
    )
    if not guard:
        return ["the refused round has no gate-criteria disclosure"]
    devtools.click(guard)
    devtools.wait_for(
        "document.body.innerText.includes('Paired evidence')",
        "the refused round's criteria",
        timeout=10.0,
    )

    body = devtools.evaluate("document.body.innerText")
    for needle in (
        "blocked",
        # The gate reports `paired_evidence`; the panel must name it in words a
        # reader recognises, from the id, not print the id.
        "Paired evidence",
        # Both numbers, and the unit the criterion is counted in. A threshold
        # rendered as "+30" would mean a delta, which this is not.
        "12 measured / 30 required",
        "12 effective holdout decisions against a floor of 30",
    ):
        if needle not in body:
            failures.append("the refused round never showed %r" % needle)

    # The criterion that held is evidence, not the answer. Its own prose would
    # restate the pass beside a refusal, so the panel drops the reason on a row
    # that held rather than printing agreement under it.
    if "34 decisions carry the fitted dataset fingerprint" in body:
        failures.append("a passing criterion printed its reason beside the refusal")

    header = devtools.evaluate(
        "(() => {"
        "  const head = Array.from(document.querySelectorAll('.disclosure-head'))"
        "    .find((b) => b.textContent.includes('Gate criteria'));"
        "  return head ? head.textContent : '';"
        "})()"
    )
    if not header or "1/2" not in header:
        failures.append("the disclosure did not count the criteria that held: %r" % header)

    devtools.evaluate("window.__zrStub.reset()")
    return failures
