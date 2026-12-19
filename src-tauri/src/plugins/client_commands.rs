//! The Tauri boundary for plugin-declared client takeover.
//!
//! Thin over [`super::clients`]' free functions: the sequence, its locks and
//! its safety argument live there; this file maps the IPC arguments, moves the
//! file work onto the blocking pool and announces the configuration change
//! after a successful write. The command names match the free functions on
//! purpose, so `generate_handler!` uses the full module path and the existing
//! callers and document anchors keep pointing at `clients.rs`.

use std::sync::Arc;

use tauri::{AppHandle, State};
use zroutery_core::agent_takeover::ConflictResolution;

use crate::state::{ClientSetupOptions, Desktop};

use super::clients::{self, PluginClientPreview, PluginClientReleaseView, PluginClientView};

/// Every declared client's takeover reading, including orphaned stores whose
/// package is gone.
#[tauri::command]
pub async fn plugin_client_list(
    desktop: State<'_, Arc<Desktop>>,
) -> Result<Vec<PluginClientView>, String> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || Ok(clients::plugin_clients(&desktop)))
        .await
        .map_err(|error| format!("plugin client list task failed: {error}"))?
}

/// Preview one declared client's takeover. Read-only and fingerprint-bound.
#[tauri::command]
pub async fn plugin_client_preview(
    desktop: State<'_, Arc<Desktop>>,
    installation_id: String,
    contribution_id: String,
    options: ClientSetupOptions,
) -> Result<PluginClientPreview, String> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        clients::plugin_client_preview(&desktop, &installation_id, &contribution_id, &options)
    })
    .await
    .map_err(|error| format!("plugin client preview task failed: {error}"))?
}

/// Take one declared client over, refusing a config that moved since the
/// preview the operator confirmed.
#[tauri::command]
pub async fn plugin_client_apply(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    installation_id: String,
    contribution_id: String,
    options: ClientSetupOptions,
    expected_fingerprint: String,
) -> Result<PluginClientView, String> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let view = clients::plugin_client_apply(
            &desktop,
            &installation_id,
            &contribution_id,
            &options,
            &expected_fingerprint,
        )?;
        crate::commands::announce_config(&app);
        Ok(view)
    })
    .await
    .map_err(|error| format!("plugin client apply task failed: {error}"))?
}

/// Give one declared client's managed fields back, deciding every detected
/// conflict with `strategy`.
#[tauri::command]
pub async fn plugin_client_release(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    plugin_id: String,
    contribution_id: String,
    strategy: ConflictResolution,
) -> Result<PluginClientReleaseView, String> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let view =
            clients::plugin_client_release(&desktop, &plugin_id, &contribution_id, strategy)?;
        crate::commands::announce_config(&app);
        Ok(view)
    })
    .await
    .map_err(|error| format!("plugin client release task failed: {error}"))?
}
