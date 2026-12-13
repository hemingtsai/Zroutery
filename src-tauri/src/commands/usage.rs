//! Activity, usage sources, and the local usage archive.

use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::logs::LogBuffer;
use crate::state::{Activity, Desktop, Snapshot};

use super::{refreshed, Cmd};

/// Counters and log only: what the Activity tab polls, without cloning the
/// configuration or asking the keychain about every provider.
///
/// The durable usage summary keeps the read itself O(1), but it still opens
/// the runtime database, and a command without `async` runs on the main
/// thread — the thread the window's event loop runs on. The Overview and
/// Activity tabs poll this every two seconds, so the body goes to the
/// blocking pool like the other usage database reads.
#[tauri::command]
pub async fn get_activity(desktop: State<'_, Arc<Desktop>>) -> Cmd<Activity> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || Ok(desktop.activity()))
        .await
        .map_err(|error| error.to_string())?
}

/// Daily totals for the Activity page's charts.
///
/// `days` is the size of the window ending today, and the reply always holds
/// exactly that many rows: the chart draws a quiet day as a zero rather than
/// closing the gap.
#[tauri::command]
pub async fn get_usage_days(
    desktop: State<'_, Arc<Desktop>>,
    days: u32,
) -> Cmd<Vec<zroutery_core::stats::UsageDay>> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || desktop.core.stats().usage_days(days))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn query_usage_history(
    desktop: State<'_, Arc<Desktop>>,
    query: zroutery_core::stats::UsageHistoryQuery,
) -> Cmd<zroutery_core::stats::UsageHistoryPage> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || desktop.core.stats().query_history(&query))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_usage_attempts(
    desktop: State<'_, Arc<Desktop>>,
    request_id: String,
) -> Cmd<Vec<zroutery_core::accounting::AttemptFact>> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?
            .usage_attempts(&request_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Debug, Clone, serde::Serialize)]
struct UsageSourceView {
    source_name: String,
    revision: i64,
    summary: zroutery_core::stats::StatsSummary,
    recent: Vec<zroutery_core::stats::RequestRecord>,
    days: Vec<zroutery_core::stats::UsageDay>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct UsageSourcesView {
    local: UsageSourceView,
    standby: Option<UsageSourceView>,
}

#[tauri::command]
pub async fn get_usage_sources(
    desktop: State<'_, Arc<Desktop>>,
    days: u32,
) -> Cmd<UsageSourcesView> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let stats = desktop.core.stats();
        /*
         * Imported history is part of this device's history: it was made here,
         * by another tool, and the Activity page is where a person looks for
         * it. The headline and the day series therefore carry both stores.
         *
         * What is added is only what the imported store measures. Its per-day
         * and per-request rows are already deduplicated by source, instance
         * and entity id, so a re-import cannot make the figures grow; the
         * client and model breakdowns stay the live ledger's own and are
         * labelled as such, because the imported store carries no request kind
         * or attribution evidence to build an honest split from.
         */
        let mut summary = stats.summary();
        let mut days_rows = stats.usage_days(days)?;
        if let Some(store) = desktop.runtime.as_ref() {
            let totals = store.imported_totals(None, None)?;
            let first_day = store
                .imported_first_day()?
                .as_deref()
                .and_then(|day| chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").ok());
            summary.add_imported(&totals, first_day);
            let today = chrono::Local::now().date_naive();
            let first = today - chrono::Duration::days(i64::from(days.clamp(1, 400)) - 1);
            days_rows = zroutery_core::stats::merge_imported_days(
                days_rows,
                store.imported_days(first, today)?,
            );
        }
        let local = UsageSourceView {
            source_name: "This device".into(),
            revision: 0,
            summary,
            recent: stats.recent(200),
            days: days_rows,
        };
        let reader = desktop.standby_usage_reader();
        let standby = reader
            .map(|reader| {
                let snapshot = reader.snapshot(days)?;
                Ok::<UsageSourceView, String>(UsageSourceView {
                    source_name: snapshot.source_name,
                    revision: snapshot.revision,
                    summary: snapshot.summary,
                    recent: snapshot.recent,
                    days: snapshot.days,
                })
            })
            .transpose()?;
        Ok(UsageSourcesView { local, standby })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn choose_standby_usage_database(
    app: AppHandle,
    window: tauri::WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Cmd<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .add_filter("SQLite database", &["sqlite3", "sqlite", "db"])
        .pick_file(move |path| {
            let _ = send.send(path);
        });
    let Some(path) = receive.await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    let display = path.display().to_string();
    let reader = tauri::async_runtime::spawn_blocking(move || {
        zroutery_core::runtime_store::UsageReader::open(&path).map(Arc::new)
    })
    .await
    .map_err(|error| error.to_string())??;
    desktop.set_standby_usage_reader(reader)?;
    Ok(Some(display))
}

/// Recent tracing output for the Logs tab. The buffer is capped in memory, so
/// this is a rolling window rather than the full process log.
#[tauri::command]
pub fn get_logs(logs: State<'_, LogBuffer>) -> Cmd<Vec<String>> {
    Ok(logs.lines())
}

#[tauri::command]
pub async fn clear_stats(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    let worker = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || worker.core.stats().clear_history(None))
        .await
        .map_err(|error| error.to_string())??;
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn export_usage_history(desktop: State<'_, Arc<Desktop>>) -> Cmd<String> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        serde_json::to_string_pretty(&crate::usage_export::archive(desktop.core.stats())?)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn export_usage_history_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Cmd<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_file_name(format!(
            "zroutery-usage-{}.json",
            chrono::Local::now().format("%Y%m%d-%H%M%S")
        ))
        .add_filter("JSON", &["json"])
        .save_file(move |path| {
            let _ = send.send(path);
        });
    let Some(path) = receive.await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        crate::usage_export::write_archive(desktop.core.stats(), &path)?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn import_usage_history(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    archive: String,
) -> Cmd<Snapshot> {
    if archive.len() > 32 * 1024 * 1024 {
        return Err("usage archive exceeds 32 MiB".into());
    }
    #[derive(serde::Deserialize)]
    struct Archive {
        schema_version: u32,
        records: Vec<zroutery_core::stats::RequestRecord>,
    }
    let worker = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let archive: Archive = serde_json::from_str(&archive).map_err(|e| e.to_string())?;
        if archive.schema_version != 1 {
            return Err("unsupported usage archive version".into());
        }
        worker.core.stats().import_history(archive.records)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn clear_client_usage(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    client_id: String,
) -> Cmd<Snapshot> {
    let worker = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        worker.core.stats().clear_history(Some(&client_id))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(refreshed(&app, &desktop).await)
}
