# Request Purpose Reference

> Authority: reference · Owner: backend · Last verified: 2026-11-28 · Verified by: `cargo test --workspace --all-features --locked`

A request has two independent dimensions: which model it asks for
(`Resolution`) and why it exists (`RequestKind`). This page covers the second.
It does not cover model resolution; see [routing-policy.md](routing-policy.md).

## Kinds

`RequestKind` is `Main` or `Side(SideQueryKind)`
(`crates/zroutery-core/src/query.rs::RequestKind`):

| Kind | Stable name | What it is |
|---|---|---|
| `Main` | `main` | the client's conversation |
| `Side(AutoMode)` | `auto_mode` | Claude Code's permission classifier |
| `Side(CodexGuardian)` | `codex_guardian` | Codex Guardian auto-review |
| `Side(CodexGuardianRisk)` | `codex_guardian_risk` | Codex Guardian risk scorer |

`SideQueryKind` also records the verdict contract: `AutoMode` uses
`<block>yes|no</block>`, `CodexGuardian` uses JSON, and `CodexGuardianRisk`
answers a bare `low`/`high` token (low allows, high blocks; anything else is
unparseable and treated as high)
(`crates/zroutery-core/src/query.rs::SideQueryKind`,
`crates/zroutery-core/src/query.rs::SideQueryKind::uses_block_verdict`,
`crates/zroutery-core/src/classifier.rs::codex_guardian_kind`).

The kind is a routing intent, not a field on the protocol IR. The same model id
can arrive as a main request or a classifier request; the model id's `[1m]`
modifier can only nudge an existing match, never carry one
(`crates/zroutery-core/src/classifier.rs::detect`).

## Detection

`detect(headers, body, config)` is the single entry point
(`crates/zroutery-core/src/classifier.rs::detect`). It is pure: it does not
mutate the request, and a detection failure is not an error; the request is
treated as `Main`.

Detection has three layers, in order of trust
(`crates/zroutery-core/src/classifier.rs::Detection`):

1. an explicit `anthropic-beta` marker (`auto-mode-classifier`);
2. built-in structural signatures;
3. operator-configured fingerprints.

Two shapes short-circuit that order: `CodexGuardian` is detected by the Responses
policy before structural scoring
(`crates/zroutery-core/src/classifier.rs::codex_guardian_kind`), and the Auto
Mode built-ins require the "security monitor for autonomous AI coding agents"
system prompt plus a verdict contract, not only a parameter shape; the
64/4,096-token signatures are the second level, not the whole decision
(`crates/zroutery-core/src/classifier.rs::DetectionConfig::builtin_signatures`).

A signature matches only when every present field matches
(`crates/zroutery-core/src/classifier.rs::ClassifierSignature`):

- `max_tokens` or `max_output_tokens`;
- `temperature`;
- `stop_sequence`;
- `system_contains` substrings, all required.

A mismatch on any present field scores zero; a signature is not a weak match for
a different request shape. More checks score higher; parameters alone cannot
cross the default confidence.

`DetectionConfig` defaults to enabled, minimum confidence `0.85`, all built-ins
on, and no custom signatures
(`crates/zroutery-core/src/classifier.rs::DetectionConfig`). The built-in
signatures are the known Auto Mode stages: 64 tokens / 0.0 temperature /
`</block>` stop, and the 4,096-token follow-up
(`crates/zroutery-core/src/classifier.rs::DetectionConfig::builtin_signatures`).

A request carrying `safeguards` is always `Main`: embedded server review belongs
to the conversation, and a beta header must not redirect it into the paid
side-query pool (`crates/zroutery-core/src/classifier.rs::detect`).

## Verdicts

An unparseable answer is **not** an Allow. The gate is fail-closed.

- `parse_verdict` scans for a `<block>`, `<block yes>` or `<block no>` tag pair
  and accepts only an exact `no` (allow) or `yes` (block) between the tags;
  surrounding prose is ignored and never mapped to a verdict
  (`crates/zroutery-core/src/classifier.rs::parse_verdict`).
- `parse_verdict_for` dispatches to the JSON contract for Guardian: only
  `{"outcome":"allow"}` or `{"outcome":"deny"}` count
  (`crates/zroutery-core/src/classifier.rs::parse_verdict_for`).
- `ClassifierVerdict` is `Allow`, `Block` or `Unparseable`; the last one never
  approves (`crates/zroutery-core/src/classifier.rs::ClassifierVerdict`).
- A declared `</severity>` contract is answered with `0` or `100`, not a
  fabricated probability (`crates/zroutery-core/src/classifier.rs::decision_text_for_request`).
- A decision model's probability is thresholded; the uncertain band is
  `Unparseable`, not Allow
  (`crates/zroutery-core/src/classifier.rs::verdict_from_decision`).

## Routing

`ClassifierConfig` has its own pool, strategy, failover switch and attempt cap
(`crates/zroutery-core/src/config/routing.rs::ClassifierConfig`):

- `enabled` is off by default; when off every request is `Main`;
- `max_attempts` defaults to 2;
- `candidates` is the shared review pool; the strategy orders it;
- `detection` is the `DetectionConfig` above.

## Embedded Claude Code auto review

The preservation and gateway-owned review boundary is recorded in
[ADR-0010](../decisions/0010-native-messages-and-gateway-owned-auto-review.md).

When classifier routing is enabled, `server_review` defaults to true and its
total deadline defaults to 30 seconds; the generator remains `Main`
(`crates/zroutery-core/src/config/routing.rs::ClassifierConfig::default`,
`crates/zroutery-core/src/classifier.rs::detect`). The Auto review drawer exposes
both controls and warns that the configured reviewer receives the conversation
and tool inputs; its empty candidate pool uses shared EmptyState (`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`). Its candidate rows and add menu present each model through the shared summary, with the stored id or alias beside the readable name, and its labels resolve through the shared interface key set (`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`, `ui/src/components/modelPicker.tsx::ModelSummary`, `ui/src/i18n/en.ts::en`). Unreferenced interface keys, including the retired credential and balance error-toast copy, are dropped from all three dictionaries (`ui/src/i18n/en.ts::en`, `ui/src/saveFeedback.test.tsx#L139-L182`).

A `dangerous_tool_use` safeguard with context version 1 and permission mode
`auto` or `plan` is reviewed when the upstream supplies no result; native
results, including an explicit unsupported status, are retained rather than
overridden (`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext::for_request`,
`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext::stamp_response`).
The transient transcript retains all user turns, system context, tool
definitions, prior calls/results and client policy; thinking signatures and
opaque base64 media are omitted with no inferred authorization
(`crates/zroutery-core/src/server/pipeline/safeguards/context.rs::review_payload`).

A chat reviewer returns exact-ID, typed per-tool JSON; duplicated/unknown IDs,
prose, malformed JSON and unconfirmed or truncated output cannot approve.
SystemOne judges one pending action per probability, rejects an answer with an
explicit non-binary type, and its uncertain band produces unavailable, not a
shared batch approval
(`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::parse_response`,
`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::UniqueVerdicts`,
`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::classify`,
`crates/zroutery-core/src/upstream/decision.rs::parse_answer`). A Responses
reviewer additionally requires the wire status to be `completed`; an absent,
in-progress or unknown status cannot approve
(`crates/zroutery-core/src/protocol/responses/response.rs::decode_response`,
`crates/zroutery-core/tests/gateway_safeguards_test.rs::responses_reviewer_requires_a_completed_wire_status`).
Chat-bridged tool calls keep missing, empty or non-string arguments invalid so
a bridge cannot invent the `{}` the upstream never sent
(`crates/zroutery-core/tests/gateway_safeguards_test.rs::chat_bridge_never_approves_missing_empty_or_null_arguments`).

Buffered results are top-level `safeguard_results`; streamed results are inside
the final `message_delta.delta`. Text flows before review, pings keep the
connection alive, and the original terminal tail is held until a genuine
`message_stop` has arrived and review finishes
(`crates/zroutery-core/src/server/pipeline/safeguards/stream.rs::ReviewFrames`,
`crates/zroutery-core/src/server/pipeline/sse.rs::sse_body`). Timeout, refusal,
unknown termination, missing verdicts and invalid/truncated arguments produce
per-tool unavailable. *Unsupported* is reserved for a review that cannot be
planned at all: no enabled or plannable candidate, or every candidate refused
before a send by its budget. Rate-limited or otherwise failed sends are
*unavailable*, never unsupported, so the client can distinguish "nothing to
ask" from "the review ran and could not answer"
(`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewOutcome`,
`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::classify`,
`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::Unavailable`).

Each real review send gets a separate `auto_mode` lifecycle and its attempt
links to the generating request through `parent_request_id`; no approval
explanation or tool body is stored
(`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::send_review`,
`crates/zroutery-core/src/accounting.rs::AttemptFact`). Review scopes join the
generator's admission set once and pending known generation spend participates
in the review budget check
(`crates/zroutery-core/src/server/pipeline/budget.rs::apply_budgets_with_scopes`,
`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::budget_allows`).

This is compatible gateway review, not Anthropic's proprietary safety model,
policy calibration or billing eligibility. No-tool turns require no classifier
call; unknown context versions and upstream-only thread continuations without
local history cannot receive approval
(`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext::evaluate`).
The opt-in installed-client test exercises allow, deny and continued conversation
without a standalone fallback against loopback fixtures
(`crates/zroutery-core/tests/gateway_safeguards_test.rs::installed_claude_consumes_server_verdicts_without_local_classifier_fallback`).

The classifier pool is shared by Auto Mode, Guardian and the risk scorer: they are the same
question ("may this action run without asking?") in different protocols. The
verdict parser is told which question was asked, so a `<block>` tag in a
Guardian answer is not a verdict.

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| a main request is misread as a side query | false positive | lower confidence; the threshold is 0.85 (`crates/zroutery-core/src/classifier.rs::detect`) |
| a side query stays main | false negative | add a configured signature; detection failure is not an error |
| the verdict is prose | unparseable | fail closed (`crates/zroutery-core/src/classifier.rs::parse_verdict`) |

## Not implemented

- No detection by model name alone; the `[1m]` modifier can only nudge an
  existing structural match.
- No natural-language verdict mapping; prose is unparseable and closes the gate.
- No silent approval when detection is uncertain.

## Sources

- `crates/zroutery-core/src/query.rs::RequestKind`
- `crates/zroutery-core/src/query.rs::SideQueryKind`
- `crates/zroutery-core/src/query.rs::SideQueryKind::uses_block_verdict`
- `crates/zroutery-core/src/query.rs::SideQueryKind::CodexGuardianRisk`
- `crates/zroutery-core/src/classifier.rs::codex_guardian_kind`
- `crates/zroutery-core/src/classifier.rs::detect`
- `crates/zroutery-core/src/classifier.rs::Detection`
- `crates/zroutery-core/src/classifier.rs::ClassifierSignature`
- `crates/zroutery-core/src/classifier.rs::DetectionConfig`
- `crates/zroutery-core/src/classifier.rs::DetectionConfig::builtin_signatures`
- `crates/zroutery-core/src/classifier.rs::ClassifierVerdict`
- `crates/zroutery-core/src/classifier.rs::parse_verdict`
- `crates/zroutery-core/src/classifier.rs::parse_verdict_for`
- `crates/zroutery-core/src/classifier.rs::decision_text_for_request`
- `crates/zroutery-core/src/classifier.rs::verdict_from_decision`
- `crates/zroutery-core/src/config/routing.rs::ClassifierConfig`
- `crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext`
- `crates/zroutery-core/src/server/pipeline/safeguards/context.rs::REVIEW_POLICY`
- `crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::send_review`
- `crates/zroutery-core/src/server/pipeline/safeguards/stream.rs::ReviewFrames`
