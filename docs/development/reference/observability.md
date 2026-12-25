# Observability Reference

> Authority: reference · Owner: backend · Last verified: 2026-12-20 · Verified by: `cargo test --workspace --all-features --locked`

This page describes the request log, the health view, the activity projection and
the sessions kept in memory. It does not describe accounting; spend is durable
and covered by [accounting.md](accounting.md).

## Request records

A request record is metadata, not content:

- `RequestRecord` carries the request id, client, resolved model/provider, the
  tier a request was escalated away from, attempts, latency, usage, cost and
  terminal status (`crates/zroutery-core/src/stats.rs::RequestRecord`);
- `RecordBuilder` gathers metadata for one in-flight request. Each
  `finish` sets the latency and returns a copy with the original id and timestamp
  (`crates/zroutery-core/src/stats.rs::record_builder`,
  `crates/zroutery-core/src/stats/record_builder.rs::RecordBuilder::new`,
  `crates/zroutery-core/src/stats/record_builder.rs::RecordBuilder::finish`).
- `OutcomeLog` keeps terminal outcomes in a separate in-memory ring and returns
  the newest first (`crates/zroutery-core/src/stats.rs::OutcomeLog::record`,
  `crates/zroutery-core/src/stats.rs::OutcomeLog::recent`).
- The stats store inserts the request record, `recent` returns the newest slice, and `summary`
  aggregates by model, request kind and client, keeping currencies separate
  (`crates/zroutery-core/src/stats.rs::Stats`,
  `crates/zroutery-core/src/stats.rs::Stats::record`,
  `crates/zroutery-core/src/stats.rs::Stats::summary`,
  `crates/zroutery-core/src/stats.rs::StatsSummary`);
- the in-memory ring is bounded by the configured `log_limit`; attaching a
  runtime store repopulates it with the newest persisted usage records up to
  that capacity
  (`crates/zroutery-core/src/stats.rs::Stats::attach_store`,
  `crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`).

The local-day usage DTO and imported-day merge stay behind the `stats` facade;
their implementation lives in `stats/days.rs`
(`crates/zroutery-core/src/stats.rs::UsageDay`,
`crates/zroutery-core/src/stats.rs::merge_imported_days`,
`crates/zroutery-core/src/stats/days.rs::UsageDay`,
`crates/zroutery-core/src/stats/days.rs::merge_imported_days`).

A prompt or response body is never stored in a record.

The ring is not the only copy of a request: when a runtime store is attached,
`Stats` adopts the store's durable usage summary — one aggregate row kept in
step with every usage write inside the same transaction and paired with the
revision it describes — and re-adds only the records that are not durable yet.
A summary that a foreign writer left behind is rebuilt from the table once and
stored back; the store serves paged history to the UI. After a restart,
attaching the store repopulates the bounded recent view from persisted usage;
records held only in memory are not recovered
(`crates/zroutery-core/src/stats.rs::Stats::attach_store`,
`crates/zroutery-core/src/stats.rs::Stats::refresh_history`,
`crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`,
`crates/zroutery-core/src/runtime_store/history.rs::query_usage`).

History pages, day charts, attempt details and exports use the runtime store's
separate read-only WAL connection; accounting writes and short stats refreshes
use the other connection. A long report therefore does not own the connection
mutex needed by settlement or by a stats refresh holding its in-memory lock
(`crates/zroutery-core/src/runtime_store.rs::RuntimeStore`,
`crates/zroutery-core/src/runtime_store/history.rs::RuntimeStore::usage_days`,
`crates/zroutery-core/src/runtime_store/attempts.rs::RuntimeStore::usage_attempts`).

The Activity page shares in-flight report reads across navigation remounts and
keeps completed results for ten seconds. It schedules its next refresh ten
seconds after both reports finish, pauses while hidden, and invalidates the
shared results after an import, clear or standby selection
(`ui/src/pages/activity/usageReports.ts::createReportReader`,
`ui/src/pages/activity/usageReports.ts::USAGE_REFRESH_MS`,
`ui/src/pages/Activity.tsx::Activity`).
Its imported-history scoped clear previews the backend-supported source,
instance and client scope and count before confirmation; provider, model, date
and the other browse facets use shared Field/Select controls and the result
table uses the shared table class; those facets do not narrow that deletion
(`ui/src/pages/activity/importClear.ts::importedClearConfirmation`,
`crates/zroutery-core/src/history_import/mod.rs::ImportClearScope`); their labels resolve through the shared interface key set (`ui/src/i18n/en.ts::en`). Unreferenced interface keys, including the retired credential and balance error-toast copy, are dropped from all three dictionaries (`ui/src/i18n/en.ts::en`, `ui/src/saveFeedback.test.tsx#L139-L182`).

## Health and latency

- `StatsStore` holds the EWMA, percentile rings and per-provider/model failure
  counts (`crates/zroutery-core/src/stats_ext.rs::StatsStore`).
- `Ewma` smooths latency; `PercentileEstimator` keeps a bounded distribution
  and ranks its samples with the `total_cmp` total order rather than
  `partial_cmp`, so a NaN sample sorts instead of panicking a routing-path read
  (`crates/zroutery-core/src/stats_ext.rs::Ewma`,
  `crates/zroutery-core/src/stats_ext.rs::PercentileEstimator::percentile`).
- `ObservationStore` holds the runtime observations the router reads
  (`crates/zroutery-core/src/observation.rs::ObservationStore`,
  `crates/zroutery-core/src/observation.rs::RuntimeObservation`,
  `crates/zroutery-core/src/observation.rs::HealthState`).

This state is process-local. A restart starts with an empty health view: scores
return to their no-sample default and a cooling model is eligible again. That is
not the same as "every model healthy"; it means there are no samples yet.

## Activity projection

The dashboard's Activity view is assembled from the live health snapshot, the
stats summary and the newest 200 records; it is a read, not a second store
(`src-tauri/src/state/budget.rs::Desktop::activity`). The accounting projection
log is a separate mechanism and is not the Activity feed
(`crates/zroutery-core/src/server/projection_log.rs::ProjectionLog`).

The interaction fixture's standby summary, model and clients agree on two requests
and one failure (`scripts/ui_interaction/bridge.py::standbySummary`,
`scripts/ui_interaction_harness_test.py::test_standby_failures_agree_across_projections`).
Rejected names survive log resets, and the default branch rejects unsupported IPC
without recording arguments (`scripts/ui_interaction/bridge.py::recordRejection`,
`scripts/ui_interaction/bridge.py#L926-L933`, `scripts/ui_interaction/bridge.py#L1052-L1058`).
The page and host mask names outside the registered handlers, event commands and
named probe (`scripts/command_surface_test.py::registered_handlers`, `scripts/ui_interaction/bridge.py::AUDIT_NAMES`,
`scripts/ui_interaction/bridge.py::auditName`, `scripts/ui_interaction/driver.py::unmodeled_failures`).

The in-page command log records fixture choices and unexpected fields without
copying raw IPC payloads (`scripts/ui_interaction/bridge.py::fixtureChoices`,
`scripts/ui_interaction_harness_test.py::test_modeled_commands_do_not_log_raw_arguments_or_hide_extra_fields`).
For the latest accepted save, the test reads the configuration from the simulated
backend on demand (`scripts/ui_interaction/bridge.py#L726-L729`, `scripts/ui_interaction/bridge.py#L1044-L1051`).

The tab buffers a case ID, sanitized unsupported names and a storage failure flag
across reloads (`scripts/ui_interaction/bridge.py::storeCommandAudit`, `scripts/ui_interaction/bridge.py#L144-L168`).
The host assigns startup evidence to the first selected case, collects before controlled
navigation and keeps outgoing evidence with its case across browser replacement
(`scripts/ui_interaction_test.py::main`, `scripts/ui_interaction_test.py::collect_outgoing_audit`,
`scripts/ui_interaction/driver.py::DevTools`, `scripts/ui_interaction/driver.py::CommandAudit`). The ordered case registry includes the takeover prerequisites case (`scripts/ui_interaction_test.py::CASES`). The Overview mode case asks for each mode through the snapshot's appearance section, which the harness pins in the served configuration (`scripts/ui_interaction/activity.py::case_ui32_overview_outcomes`, `scripts/ui_interaction/bridge.py::HARNESS`).
Navigation through `open_page` is audited like any other controlled navigation,
including the cutover record's advanced fold (`scripts/ui_interaction/driver.py::open_page`).
Delayed calls from a prior case cannot add unsupported names to the new case
(`scripts/ui_interaction_harness_test.py::test_delayed_promises_follow_startup_but_cannot_cross_case_boundary`).

The fixture uses import lookup tables without a prototype, rejects missing or stale commits,
logs local aliases for preview bindings and omits arguments for cancelled attempts
(`scripts/ui_interaction/bridge.py::resetImportRuns`, `scripts/ui_interaction/bridge.py#L549-L579`,
`scripts/ui_interaction/bridge.py#L585-L609`, `scripts/ui_interaction_harness_test.py::test_import_log_distinguishes_previews_and_omits_raw_paths_and_bindings`).
The mock's `copy_text` checks the string argument and returns a simulated unit
reply without clipboard access or text retention
(`scripts/ui_interaction/bridge.py#L918-L925`, `ui/src/api/commands.ts#L536`, `src-tauri/src/commands/desktop.rs::copy_text`).

A plugin client apply or release announces the config change, and the interaction fixture models that group over a seeded list - preview fingerprints the option set, apply refuses a stale one, release requires adoption (`src-tauri/src/plugins/client_commands.rs::plugin_client_apply`, `src-tauri/src/plugins/client_commands.rs::plugin_client_release`, `src-tauri/src/commands/mod.rs::announce_config`, `scripts/ui_interaction/bridge.py::pluginPreview`).

The Activity ledger keeps client identity and its keyboard filter visible for
both local and standby sources; clear actions exist only for the local source,
including the collapsed minor-client rows, and each ledger cut, the imported-history rows and the budget table fold separately, expanded by default and remembered in local storage; the major and minor client tables draw the same row
(`ui/src/pages/activity/Ledger.tsx::ActivityLedger`, `ui/src/pages/activity/Ledger.tsx::ClientRow`, `ui/src/pages/activity/Fold.tsx::Fold`, `ui/src/pages/activity/folds.ts::foldOpen`,
`scripts/ui_interaction/activity.py::case_ui28_standby_usage_is_read_only`). History
read errors and empty lists use the shared Failure and EmptyState primitives. Request
rows show a local date and time and localized success/failure words derived from
`ok`, so an HTTP 200 stream failure remains visibly failed
(`ui/src/pages/activity/TimelineRow.tsx::TimelineRow`,
`scripts/ui_interaction/activity.py::case_ui32_overview_outcomes`). A failed following
read keeps the last lines, retry and Stop actions through the shared Failure primitive. Each read increments a generation,
so only the latest-started read can publish lines or an error; Stop and unmount
invalidate pending reads. While following, a 1500 ms interval skips an automatic
read when the current generation is pending; explicit Show or retry can supersede
it, and only the owning read clears its pending marker
(`ui/src/pages/Activity.tsx::Activity`, `ui/src/pages/Activity.tsx::loadLogs`,
`ui/src/pages/Activity.tsx::logPane`). UI-33 checks retry and Stop with a delayed
read (`scripts/ui_interaction/page_feedback.py::case_ui33_page_feedback`).

## Sessions and response retention

- `SessionStore` keeps routing sessions
  (`crates/zroutery-core/src/session.rs::SessionStore`); upstream continuation
  bindings live in `UpstreamSessions`
  (`crates/zroutery-core/src/server/pipeline/session_binding.rs::UpstreamSessions`).
- The Responses API store is in memory and bounded by count
  (`crates/zroutery-core/src/ir/response.rs::ResponseStore`); a stored response
  can be retrieved or continued until it is evicted or the process exits.

## Request projection

`observability.rs` is a read-only correlation view over accepted Core types:

- `project_request(outcome, decision)` returns a `Projection`: a
  `RequestProjection` or a `ProjectionRefusal`
  (`crates/zroutery-core/src/observability.rs::project_request`,
  `crates/zroutery-core/src/observability.rs::Projection`);
- `project_batch(outcomes, decisions)` does the same for a batch
  (`crates/zroutery-core/src/observability.rs::project_batch`);
- `RequestProjection` carries identifiers, attempts in routing order, optional
  decision summary, status, failure class, planned/last-attempted/served labels,
  usage, costs and the recorded clock
  (`crates/zroutery-core/src/observability.rs::RequestProjection`);
- `CorrelationKeys` names the three request-scoped ids (`out_`, `req_`, `dec-`)
  (`crates/zroutery-core/src/observability.rs::CorrelationKeys`); the attempt id
  (`att_`) lives on the attempt projection
  (`crates/zroutery-core/src/observability.rs::AttemptProjection`).

The projection is pure: no I/O, clock read, interior state or thread. Ordering
is by identifiers through the projection's `content_order` method, never by a
timestamp (`crates/zroutery-core/src/observability.rs::RequestProjection::content_order`).
An absent decision id is a typed `ProjectionRefusal`, not a filled-in id
(`crates/zroutery-core/src/observability.rs::ProjectionRefusal`).

Failure messages and operator free text are deliberately not projected; only the
closed failure class, impact bits and HTTP status cross the boundary. The
`REQUEST_PROJECTION_FIELDS` list and its test pin the serialized field set
(`crates/zroutery-core/src/observability.rs::REQUEST_PROJECTION_FIELDS`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| health resets on restart | it is process-local | expected; not a data loss (`crates/zroutery-core/src/observation.rs::ObservationStore`) |
| a projection is refused | missing decision id | keep the refusal, do not synthesize an id (`crates/zroutery-core/src/observability.rs::ProjectionRefusal`) |
| old records disappear | bounded log | export or raise the limit (`crates/zroutery-core/src/stats.rs::Stats`) |

## Not implemented

- The recent-request ring is not durable; usage history is read from the runtime
  store through the history query and export paths.
- No health carried across restarts.
- No prompt/response content in any observation record.

## Sources

- `crates/zroutery-core/src/stats.rs::RequestRecord`
- `crates/zroutery-core/src/stats.rs::record_builder`
- `crates/zroutery-core/src/stats/record_builder.rs::RecordBuilder`
- `crates/zroutery-core/src/stats.rs::OutcomeLog`
- `crates/zroutery-core/src/stats.rs::Stats`
- `crates/zroutery-core/src/stats.rs::Stats::record`
- `crates/zroutery-core/src/stats.rs::Stats::summary`
- `crates/zroutery-core/src/stats.rs::StatsSummary`
- `crates/zroutery-core/src/stats.rs::UsageDay`
- `crates/zroutery-core/src/stats.rs::merge_imported_days`
- `crates/zroutery-core/src/stats/days.rs::UsageDay`
- `crates/zroutery-core/src/stats/days.rs::merge_imported_days`
- `crates/zroutery-core/src/stats.rs::Stats::clear_history`
- `crates/zroutery-core/src/stats.rs::Stats::attach_store`
- `crates/zroutery-core/src/stats.rs::Stats::refresh_history`
- `crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`
- `crates/zroutery-core/src/runtime_store/history.rs::query_usage`
- `crates/zroutery-core/src/stats_ext.rs::StatsStore`
- `crates/zroutery-core/src/stats_ext.rs::Ewma`
- `crates/zroutery-core/src/stats_ext.rs::PercentileEstimator`
- `crates/zroutery-core/src/observation.rs::ObservationStore`
- `crates/zroutery-core/src/observation.rs::RuntimeObservation`
- `crates/zroutery-core/src/observation.rs::HealthState`
- `crates/zroutery-core/src/server/projection_log.rs::ProjectionLog`
- `src-tauri/src/state/budget.rs::Desktop::activity`
- `ui/src/pages/activity/importClear.ts::importedClearConfirmation`
- `crates/zroutery-core/src/history_import/mod.rs::ImportClearScope`
- `crates/zroutery-core/src/observability.rs::CorrelationKeys`
- `crates/zroutery-core/src/observability.rs::AttemptProjection`
- `crates/zroutery-core/src/session.rs::SessionStore`
- `crates/zroutery-core/src/ir/response.rs::ResponseStore`
