# Routing and Policy Reference

> Authority: reference · Owner: backend · Last verified: 2026-11-28 · Verified by: `cargo test --workspace --all-features --locked`

This page describes how a requested model becomes an ordered candidate plan:
resolution, policy, eligibility, the strategy and the circuit breaker. It does
not describe accounting; see [accounting.md](accounting.md).

## Resolution

A request names either a direct model id or a virtual tier:

- `Resolution::Direct(id)` resolves one configured entry;
- `Resolution::Tier(tier)` resolves the virtual `*-class` id to a tier
  (`crates/zroutery-core/src/registry.rs::Resolution`).

The registry's `resolve` method owns the mapping, including aliases and custom tier names
(`crates/zroutery-core/src/registry.rs::Registry::resolve`). A direct id does not
bypass capability or provider checks: it is planned through the same hard gate as
a tier, with one exception — a direct same-dialect request with an explicit
effort level drops only the automatic thinking requirement, never the media or
tool gates (`crates/zroutery-core/src/router/plan.rs::plan`,
`crates/zroutery-core/src/server/pipeline/effort.rs::direct_requirements`).

Before execution, changing a protocol override that moves the planned
inference endpoint invalidates the candidate, while editing an inactive
override alone leaves that endpoint eligible
(`crates/zroutery-core/src/server/pipeline/credentials.rs::validate_execution`,
`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`).

## Policy

A policy can narrow and order what a client is allowed to reach:

- `RoutingPolicy` carries matchers, preferences and requirements
  (`crates/zroutery-core/src/policy/policy.rs::RoutingPolicy`);
- an `EligibilityCheck` records why a candidate was rejected
  (`crates/zroutery-core/src/policy/eligibility.rs::EligibilityCheck`);
- a candidate decision records one candidate's eligibility, rejection reason and
  score (`crates/zroutery-core/src/policy/decision.rs::CandidateDecision`); the
  selected candidate and the planned identity live on the route decision
  (`crates/zroutery-core/src/policy/decision.rs::RouteDecision`).

Policy is a filter and an ordering input. It cannot reintroduce a candidate that
the capability or provider gate rejected.

## The plan

The router builds the ordered candidates: `plan` for a bare plan,
`plan_with_policy` and `plan_with_policy_order` when a policy applies
(`crates/zroutery-core/src/router/plan.rs::plan`,
`crates/zroutery-core/src/router/plan.rs::plan_with_policy`,
`crates/zroutery-core/src/router/mod.rs::Router`):

1. resolve the requested model;
2. reject a disabled provider;
3. apply the hard capability gate (tools, vision, thinking);
4. apply the policy's requirements, preferences and ordering
   (`crates/zroutery-core/src/router/plan.rs::plan_with_policy`);
5. drop candidates whose breaker refuses;
6. order the survivors by the configured strategy.

Planning passes capabilities derived at ingress to the router
(`crates/zroutery-core/src/server/pipeline/entry.rs::handle_chat`,
`crates/zroutery-core/src/server/pipeline/planning.rs::plan_request`), so a direct id
and a tier see the same hard gate, except that a direct same-dialect request
with an explicit effort level drops only the automatic thinking requirement
(`crates/zroutery-core/src/server/pipeline/effort.rs::direct_requirements`;
media and tool requirements are unchanged).

## Strategies

`RoutingStrategy` defines the order
(`crates/zroutery-core/src/config/routing.rs::RoutingStrategy`):

| Strategy | Order |
|---|---|
| `Priority` | priority order; equal priorities are broken by exposed id, so the order is a function of the configuration alone (`crates/zroutery-core/src/router/helpers.rs::by_priority`) |
| `WeightedRandom` | weighted across healthy candidates |
| `RoundRobin` | rotation across healthy candidates |
| `LowestLatency` | lowest observed latency first |
| `Balanced` | the order an election decided from measured latency and price |

`Balanced` falls back to `Priority` until an election has been held. An election
scores measured latency and price with `ScoringConfig` and pins the resulting
order (`crates/zroutery-core/src/election.rs::Election`,
`crates/zroutery-core/src/election.rs::ScoringConfig`).

## Circuit breaker

Each model has a breaker with three states
(`crates/zroutery-core/src/circuit_breaker.rs::CircuitBreaker`,
`crates/zroutery-core/src/circuit_breaker.rs::CircuitState`):

- closed: candidates are eligible;
- open: the candidate is skipped until the cooldown expires;
- half-open: a probe is allowed; `can_probe` decides when
  (`crates/zroutery-core/src/circuit_breaker.rs::CircuitBreaker::can_probe`).

A breaker is runtime state: it starts closed on restart. The spend ledger is the
exception; it is durable.

The tunables are global (`routing.circuit_breaker`), and a model can override
two of them per field: `breaker_failure_threshold` (failures before the breaker
opens) and `breaker_cooldown_secs` (the open window, and the window a 429 opens
on the model's default credential). Resolution merges the overrides into the
global defaults per field, and the evidence settings — success threshold and the
error-rate window — are not per-model
(`crates/zroutery-core/src/config/registry.rs::ModelEntry::effective_breaker`).
The resolved tunables reach the health rows when the configuration is swapped
(`crates/zroutery-core/src/router/reporting.rs::Router::set_model_breaker_overrides`)
and at every report, so a newly saved override applies to a model that has already
been seen.

An operator can also trip a model by hand: `trip_model` opens a bounded window
during which eligibility filtering and the send-time gate both refuse the model,
and `reset` releases it early. A manual trip is a decision, not an observation:
it does not change failure counters, error-rate totals or the half-open permit, and
it expires back to the health the model already had
(`crates/zroutery-core/src/router/cooldown.rs::Router::trip_model`,
`crates/zroutery-core/src/router/reporting.rs::Router::is_circuit_blocked`,
`crates/zroutery-core/src/router/reporting.rs::Router::reset`).

## Failover

Messages-native requirements filter the request-local registry before scoring;
direct IDs cannot escape the protocol bridge gate. Server-only contexts keep
their native route instead of acquiring a lossy fallback
(`crates/zroutery-core/src/server/pipeline/anthropic_native.rs::validate_scope`,
`crates/zroutery-core/src/server/pipeline/anthropic_native.rs::registry_for`).
Thread continuation narrows to the original model/key before attempt capping,
so a priority change cannot hide its valid credential or switch its server
context (`crates/zroutery-core/src/server/pipeline/session_binding.rs::UpstreamSessions::thread_registry`,
`crates/zroutery-core/src/server/pipeline/session_binding.rs::UpstreamSessions::thread_plan`).
Embedded auto review uses the configured purpose pool and a separate
lifecycle, never the generator's tier selection or an invented permission
(`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::classify`).

The plan is the failover order. An attempt fails, the failure is classified, and
the loop decides whether to retry the same candidate or move to the next one;
the order comes from the router, not from the caller. An empty candidate set is
the `NoCandidate` error, never an empty plan served by a rejected fallback
(`crates/zroutery-core/src/router/selection.rs::plan_candidates`). The weighted
shuffle that orders those candidates uses the random-range API
(`crates/zroutery-core/src/router/selection.rs::weighted_shuffle`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| the plan is empty | every candidate rejected | return no candidate; never invent one (`crates/zroutery-core/src/router/plan.rs::plan`) |
| a cooling model is skipped | breaker open | wait for the cooldown or probe (`crates/zroutery-core/src/circuit_breaker.rs::CircuitState`) |
| a manually tripped model is skipped | operator window | restore with `reset` or wait out the window (`crates/zroutery-core/src/router/cooldown.rs::Router::trip_model`) |
| the elected order is unavailable | no election held | fall back to priority (`crates/zroutery-core/src/election.rs::Election`) |

## Not implemented

- No speculative execution across candidates; one attempt at a time.
- No global load balancer across instances.
- No policy that can widen the hard capability gate.

## Sources

- `crates/zroutery-core/src/registry.rs::Resolution`
- `crates/zroutery-core/src/registry.rs::Registry::resolve`
- `crates/zroutery-core/src/router/plan.rs::plan`
- `crates/zroutery-core/src/router/mod.rs::Router`
- `crates/zroutery-core/src/policy/policy.rs::RoutingPolicy`
- `crates/zroutery-core/src/policy/eligibility.rs::EligibilityCheck`
- `crates/zroutery-core/src/policy/decision.rs::CandidateDecision`
- `crates/zroutery-core/src/router/selection.rs::plan_candidates`
- `crates/zroutery-core/src/router/helpers.rs::by_priority`
- `crates/zroutery-core/src/router/plan.rs::plan_with_policy`
- `crates/zroutery-core/src/policy/decision.rs::CandidateDecision`
- `crates/zroutery-core/src/policy/decision.rs::RouteDecision`
- `crates/zroutery-core/src/config/routing.rs::RoutingStrategy`
- `crates/zroutery-core/src/election.rs::Election`
- `crates/zroutery-core/src/election.rs::ScoringConfig`
- `crates/zroutery-core/src/circuit_breaker.rs::CircuitBreaker`
- `crates/zroutery-core/src/circuit_breaker.rs::CircuitState`
- `crates/zroutery-core/src/circuit_breaker.rs::CircuitBreaker::can_probe`
- `crates/zroutery-core/src/config/registry.rs::ModelEntry::effective_breaker`
- `crates/zroutery-core/src/router/reporting.rs::Router::set_model_breaker_overrides`
- `crates/zroutery-core/src/router/cooldown.rs::Router::trip_model`
- `crates/zroutery-core/src/router/reporting.rs::Router::is_circuit_blocked`
- `crates/zroutery-core/src/router/reporting.rs::Router::reset`
- `crates/zroutery-core/src/server/pipeline/entry.rs::handle_chat`
- `crates/zroutery-core/src/server/pipeline/planning.rs::plan_request`
- `crates/zroutery-core/src/server/pipeline/planning.rs::resolve_policy`
