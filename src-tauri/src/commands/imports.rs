//! External usage history: source selection, publication and imported records.

use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::state::Desktop;

use super::Cmd;

/// The default label for a source copy: the file's stem.
///
/// The label is the importer's identity for a copy of a source database, so it
/// has to stay the same across re-imports. A stem is stable for a relocated or
/// re-copied file, and the confirmation screen shows it, which is why a person
/// can correct it rather than having a path-derived guess applied silently.
fn default_import_instance(path: &std::path::Path) -> String {
    let name = if path.is_dir() {
        path.file_name()
    } else {
        path.file_stem()
    };
    name.and_then(|name| name.to_str())
        .map(|name| name.to_string())
        .unwrap_or_else(|| "history".into())
}

/// Choose a history source: a database file, or a folder of client transcripts.
///
/// Only the path is returned. Opening and reading happen in the preview step so
/// a source the importer cannot understand produces a readable error next to the
/// confirmation screen instead of failing the file dialog.
#[tauri::command]
pub async fn pick_usage_history_source(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    window: tauri::WebviewWindow,
    kind: Option<String>,
) -> Cmd<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let folder = kind.as_deref() == Some("folder");
    // Open where this kind of source was last used, so a copy in an unusual
    // place is one confirmation away instead of a filesystem hunt.
    let start = crate::history_sources::load(&desktop.config_dir)
        .into_iter()
        .map(|entry| std::path::PathBuf::from(entry.path))
        .find(|path| {
            if folder {
                path.is_dir()
            } else {
                path.is_file()
            }
        });
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_parent(&window);
    if let Some(path) = start {
        let dir = if folder {
            path
        } else {
            path.parent()
                .map(std::path::Path::to_path_buf)
                .unwrap_or(path)
        };
        if dir.is_dir() {
            dialog = dialog.set_directory(dir);
        }
    }
    if folder {
        dialog.pick_folder(move |path| {
            let _ = send.send(path);
        });
    } else {
        dialog
            .add_filter("Source database", &["db", "sqlite", "sqlite3"])
            .pick_file(move |path| {
                let _ = send.send(path);
            });
    }
    let Some(path) = receive.await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    Ok(Some(path.display().to_string()))
}

/// History sources this machine already has, and paths used before.
///
/// Nothing is opened here: the command reports paths that exist, so the
/// dashboard can offer one without a file dialog. Reading stays the preview's
/// job, where a source that turns out to be unreadable can say why beside the
/// counts.
#[tauri::command]
pub async fn discover_usage_history_sources(
    desktop: State<'_, Arc<Desktop>>,
) -> Cmd<Vec<crate::history_sources::HistorySourceOffer>> {
    let config_dir = desktop.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let remembered = crate::history_sources::load(&config_dir);
        crate::history_sources::offers(&crate::history_sources::Discovery::from_env(), &remembered)
    })
    .await
    .map_err(|error| error.to_string())
}

/// Prepare a durable, unpublished snapshot from a read-only history source.
#[tauri::command]
pub async fn preview_usage_history_import(
    desktop: State<'_, Arc<Desktop>>,
    path: String,
    instance: Option<String>,
    run_id: String,
    range: Option<zroutery_core::history_import::ImportRange>,
) -> Cmd<zroutery_core::history_import::ImportPreview> {
    let desktop = Arc::clone(desktop.inner());
    let config_dir = desktop.config_dir.clone();
    let chosen = path.clone();
    let preview = tauri::async_runtime::spawn_blocking(move || {
        let operation = desktop.history_imports.begin(&run_id)?;
        if operation.cancel.is_cancelled() {
            return Ok(zroutery_core::history_import::ImportPreview {
                cancelled: true,
                ..Default::default()
            });
        }
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        let path = std::path::PathBuf::from(path);
        let instance = instance.unwrap_or_else(|| default_import_instance(&path));
        let source = zroutery_core::history_import::Source::open_with_cancel(
            &path,
            instance,
            &operation.cancel,
        )?;
        source.stage(
            store,
            &range.unwrap_or_default(),
            &run_id,
            &operation.cancel,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    // Reading it worked, so the path is worth offering next time. Failing to
    // file that note must not turn a readable source into a refused import.
    if !preview.cancelled {
        if let Err(error) = crate::history_sources::remember(&config_dir, &chosen, &preview.source)
        {
            tracing::warn!(%error, "cannot remember the usage history source");
        }
    }
    Ok(preview)
}

/// Store the facts the preview showed.
///
/// Confirmation uses only the saved snapshot and its fingerprint. A retry after
/// a lost IPC response returns the saved outcome instead of publishing twice.
#[tauri::command]
pub async fn commit_usage_history_import(
    desktop: State<'_, Arc<Desktop>>,
    run_id: String,
    fingerprint: String,
) -> Cmd<zroutery_core::history_import::ImportOutcome> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let operation = desktop.history_imports.begin(&run_id)?;
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable, so usage history cannot be imported")?;
        match store.publish_import(&run_id, &fingerprint, &operation.cancel) {
            Err(_) if operation.cancel.is_cancelled() => {
                store.discard_import_run(&run_id)?;
                Ok(zroutery_core::history_import::ImportOutcome {
                    cancelled: true,
                    revision: store.imported_revision()?,
                    ..Default::default()
                })
            }
            result => result,
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn cancel_usage_history_import(
    desktop: State<'_, Arc<Desktop>>,
    run_id: String,
) -> Cmd<bool> {
    // Signal first: the writer may currently own the runtime database lock.
    if !desktop.history_imports.cancel(&run_id)? {
        return Ok(false);
    }
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?
            .discard_import_run(&run_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn pending_usage_history_imports(
    desktop: State<'_, Arc<Desktop>>,
) -> Cmd<Vec<zroutery_core::history_import::ImportPreview>> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?
            .pending_imports()
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Imported history, as the Activity page reports it: canonical totals over the
/// requested window plus the same per-day rows the local chart uses.
#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct ImportedUsageView {
    totals: zroutery_core::history_import::ImportTotals,
    days: Vec<zroutery_core::stats::UsageDay>,
    /// The earliest counted imported day in the whole store, `YYYY-MM-DD`.
    ///
    /// Separate from `days[0]`, which is only the first day of the requested
    /// window: an import older than the window still moves the period the page
    /// reports over, and the lede must not name the window's edge as its start.
    first_day: Option<String>,
}

/// Imported history for the Activity page: totals for the window and its days.
#[tauri::command]
pub async fn get_imported_usage(
    desktop: State<'_, Arc<Desktop>>,
    days: u32,
) -> Cmd<ImportedUsageView> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        let days = days.clamp(1, 400);
        let today = chrono::Local::now().date_naive();
        let first = today - chrono::Duration::days(i64::from(days) - 1);
        let from =
            zroutery_core::history_import::day_start_utc(&first.format("%Y-%m-%d").to_string());
        Ok::<ImportedUsageView, String>(ImportedUsageView {
            totals: store.imported_totals(from, None)?,
            days: store.imported_days(first, today)?,
            first_day: store.imported_first_day()?,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Remove every imported fact. Local usage, spend, wallet and health are
/// untouched: this clears history that came from another tool.
#[tauri::command]
pub async fn clear_imported_usage(desktop: State<'_, Arc<Desktop>>) -> Cmd<usize> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        store.clear_imported(None)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Remove imported facts matching `scope`. Local usage, spend, wallet and
/// health are never affected.
#[tauri::command]
pub async fn clear_imported_usage_scoped(
    desktop: State<'_, Arc<Desktop>>,
    scope: zroutery_core::history_import::ImportClearScope,
) -> Cmd<usize> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        store.clear_imported_scoped(&scope)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn query_imported_history(
    desktop: State<'_, Arc<Desktop>>,
    query: zroutery_core::history_import::ImportedHistoryQuery,
) -> Cmd<zroutery_core::history_import::ImportedHistoryPage> {
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        store.query_imported_history(&query)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn export_imported_history(
    desktop: State<'_, Arc<Desktop>>,
    query: Option<zroutery_core::history_import::ImportedHistoryQuery>,
) -> Cmd<String> {
    let desktop = Arc::clone(desktop.inner());
    let query = query.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        serde_json::to_string_pretty(&crate::imported_usage_export::archive(store, &query)?)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn export_imported_history_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    query: Option<zroutery_core::history_import::ImportedHistoryQuery>,
) -> Cmd<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_file_name(format!(
            "zroutery-imported-history-{}.json",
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
    let query = query.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let store = desktop
            .runtime
            .as_ref()
            .ok_or("runtime storage is unavailable")?;
        crate::imported_usage_export::write_archive(store, &query, &path)?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|error| error.to_string())?
}
