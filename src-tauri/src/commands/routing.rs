//! Operator controls for routing, model health and the learning stack.

use std::sync::Arc;

use tauri::{AppHandle, State};
#[cfg(feature = "ml")]
use zroutery_core::{MlStatus, ReloadOutcome, ShadowAnalysisStatus};

use crate::state::{Desktop, Snapshot};
#[cfg(feature = "ml")]
use crate::state::{MlTraceClear, MlTraceInfo};

use super::{refreshed, Cmd};

/// What the learned model is doing, for the Routing tab.
///
/// Read-only and cheap: it reads live counters and the stored pointer, and
/// installs nothing. The same document is served over HTTP at `/ml/status`, so
/// an operator without the dashboard can answer the same question.
///
/// Registered only in an ML build, which is why the dashboard must consult
/// [`Snapshot::ml_available`] rather than discovering the absence by calling
/// this and reading an error: to the webview a command that does not exist and
/// a command that failed look identical, and "this build has no learning stack"
/// is a fact worth stating instead of a failure worth guessing at.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn get_ml_status(desktop: State<'_, Arc<Desktop>>) -> Cmd<MlStatus> {
    Ok(desktop.ml_status())
}

/// Replay the serving model over recorded history.
///
/// Bounded by `limit` and capped again inside, so this is safe to call from a
/// button press rather than only from a batch job.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn get_ml_shadow(
    desktop: State<'_, Arc<Desktop>>,
    limit: Option<usize>,
) -> Cmd<ShadowAnalysisStatus> {
    Ok(desktop.ml_shadow_analysis(limit.unwrap_or(5_000)))
}

/// Roll back to the previously promoted model.
///
/// The freshly read status travels with the outcome so the dashboard cannot
/// render a state the process is not in, which is the entire failure mode a
/// cosmetic rollback would have.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn rollback_ml_model(desktop: State<'_, Arc<Desktop>>) -> Cmd<MlRollback> {
    let outcome = desktop.rollback_active_model();
    Ok(MlRollback {
        outcome,
        status: desktop.ml_status(),
    })
}

/// What a rollback did, and the status that resulted.
#[cfg(feature = "ml")]
#[derive(serde::Serialize)]
pub(crate) struct MlRollback {
    outcome: ReloadOutcome,
    status: MlStatus,
}

/// What one promotion round decided, and the status it left behind.
///
/// The two travel together for the same reason a rollback carries its own: a
/// round that installed a model has moved the pointer and reloaded the router,
/// so the dashboard has to read the status after that happened rather than
/// render the one it had before.
///
/// `install` defaults to false and the default is load-bearing. Judging a model
/// and installing it are separate acts, and only the second changes what every
/// later request is served by — so a dashboard that asks once to "see what the
/// gate would decide" cannot promote by accident.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn run_ml_promotion_round(
    desktop: State<'_, Arc<Desktop>>,
    install: Option<bool>,
    baseline: Option<String>,
) -> Cmd<MlPromotionRound> {
    let round = desktop.ml_run_promotion_round(install.unwrap_or(false), baseline);
    Ok(MlPromotionRound {
        round,
        status: desktop.ml_status(),
    })
}

/// The gate's verdict for one round, plus the routing state it produced.
#[cfg(feature = "ml")]
#[derive(serde::Serialize)]
pub(crate) struct MlPromotionRound {
    round: zroutery_core::ml::status::PromotionRoundStatus,
    status: MlStatus,
}

/// How much durable history exists, without reading it into memory.
///
/// `count` streams the file, so the number is a record count rather than a
/// claim that the whole log was loaded — which matters because the promotion
/// round trains from all of it.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn get_ml_traces(desktop: State<'_, Arc<Desktop>>) -> Cmd<MlTraceInfo> {
    Ok(desktop.ml_traces())
}

/// Discard the operator's own history.
///
/// Operator-initiated only, and that is a deliberate absence rather than a
/// missing feature: the promotion round trains from the whole log, so a
/// retention policy that fired on its own would change what the next model
/// learns from without anyone having asked. The caller is told what was removed
/// *and* what it affects, because the second part is the one that is not
/// obvious — see `MlTraceClear`'s use in the dashboard.
#[cfg(feature = "ml")]
#[tauri::command]
pub fn clear_ml_traces(desktop: State<'_, Arc<Desktop>>) -> Cmd<MlTraceClear> {
    Ok(desktop.ml_clear_traces())
}

/// Hold an election now and pin the outcome. Costs one tiny request per model.
#[tauri::command]
pub async fn run_election(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    desktop.hold_election().await;
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn reset_model_health(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    model_id: String,
) -> Cmd<Snapshot> {
    desktop.core.router().reset(&model_id);
    Ok(refreshed(&app, &desktop).await)
}

/// Operator-requested trip: stop sending to one model for a bounded window.
///
/// The window is bounded because this latches without any upstream evidence —
/// shorter than a minute is indistinguishable from a transient breaker
/// cooldown, longer than a week is an operator error the router would
/// otherwise serve. [`reset_model_health`] releases it early.
#[tauri::command]
pub async fn trip_model_health(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    model_id: String,
    cooldown_secs: u64,
) -> Cmd<Snapshot> {
    if !(60..=7 * 24 * 3600).contains(&cooldown_secs) {
        return Err(format!("cooldown_secs {cooldown_secs} outside 60..=604800"));
    }
    desktop.core.router().trip_model(&model_id, cooldown_secs);
    Ok(refreshed(&app, &desktop).await)
}
