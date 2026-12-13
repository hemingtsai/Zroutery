# ADR-0011: Retain unresolved flaky reviews with an evidence deadline

Status: accepted
Date: 2026-12-13
Supersedes: none

## Context

Decided 2026-12-04; recorded on first dev commit 2026-12-13.

The state validator rejects expired flaky review dates
(`scripts/state_check.py::validate`), and the generated current-state view
includes each entry's reason, owner and deadline
(`scripts/current_state.py::render`). The 2026-12-04 review did not establish
that either issue was fixed in its original environment.

## Decision

Retain both unresolved flaky entries and require original-environment evidence by 2026-12-07.

- Preserve each name, owner and original reason; append the dated review and its
  limits to the reason.
- Keep the Helium modulepreload scenario and the suspected Linux cancellation
  issue unresolved. Chrome or Windows results must not clear either issue.
- Treat 2026-12-07 as a limited evidence-collection deadline, with no automatic
  renewal. Record unavailable runs as UNRUN and distinguish historical job
  metadata from test logs that could not be read.
- Keep the existing tests, CI, state validator and thresholds unchanged.

## Consequences

The deadline gives the owners a bounded opportunity to collect evidence; it does
not claim a repair or a full green result. Expiry continues to fail validation
under the existing rule (`scripts/state_check.py::validate`). Run counts and
log locations remain in the owners' execution evidence rather than becoming
source-code claims in this decision.

## Sources

- `scripts/state_check.py::validate`
- `scripts/current_state.py::render`
