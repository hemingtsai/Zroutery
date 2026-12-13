//! Dashboard state, settings, and desktop lifecycle commands.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use zroutery_core::config::AppConfig;

use crate::state::{Desktop, Snapshot};
use crate::{store, tray};

use super::{announce_config, refreshed, Cmd};

#[tauri::command]
pub async fn get_snapshot(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    Ok(refreshed(&app, &desktop).await)
}

/// AppKit must be read on the UI thread; slow Linux desktop settings are read
/// off it. No OS preference or application configuration is changed.
#[tauri::command]
pub async fn get_system_accent(app: AppHandle) -> Cmd<Option<crate::accent::SystemAccent>> {
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(crate::accent::current());
        })
        .map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(crate::accent::current)
            .await
            .map_err(|error| error.to_string())
    }
}

/// The token in plain text, for the dashboard's explicit "Reveal" action. Every
/// other path only ever sees the hint.
#[tauri::command]
pub fn reveal_token(desktop: State<'_, Arc<Desktop>>) -> Cmd<String> {
    Ok(desktop.auth_token())
}

/// Put the token on the clipboard without it entering the webview at all.
#[tauri::command]
pub fn copy_token(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<()> {
    app.clipboard()
        .write_text(desktop.auth_token())
        .map_err(|e| e.to_string())
}

/// Replace the whole configuration document.
///
/// The dashboard always sends the full config, which keeps conflict handling
/// trivial for a single user desktop app.
#[tauri::command]
pub async fn save_config(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    config: AppConfig,
    expected_revision: Option<String>,
) -> Cmd<Snapshot> {
    let launch_on_login = config.window.launch_on_login;
    desktop
        .apply_config_versioned(config, expected_revision.as_deref())
        .await?;
    announce_config(&app);
    desktop.set_warning(None);
    // Login launch is an OS registration, not a document field: converge the
    // registry towards the setting now that the document carrying it is saved.
    #[cfg(desktop)]
    sync_autostart(&app, launch_on_login);
    Ok(refreshed(&app, &desktop).await)
}

/// Bring the OS login registration in line with the setting.
///
/// Mirrors the startup-time sync in lib.rs; kept here as well because a save
/// is the only other moment the setting can change. Failures are warnings —
/// a machine whose policy blocks autostart still gets a working gateway.
#[cfg(desktop)]
pub(crate) fn sync_autostart_public(app: &AppHandle, enable: bool) {
    sync_autostart(app, enable);
}

#[cfg(desktop)]
fn sync_autostart(app: &AppHandle, enable: bool) {
    use tauri_plugin_autostart::ManagerExt;

    let current = app.autolaunch().is_enabled().unwrap_or(false);
    if current == enable {
        return;
    }
    let result = if enable {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    if let Err(e) = result {
        tracing::warn!(
            "cannot {} login launch: {e}",
            if enable { "register" } else { "unregister" }
        );
    }
}

#[tauri::command]
pub async fn start_proxy(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    desktop.start().await?;
    let _ = app.emit(tray::GATEWAY_STATE_EVENT, ());
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn stop_proxy(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    desktop.stop().await;
    let _ = app.emit(tray::GATEWAY_STATE_EVENT, ());
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn regenerate_token(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    let mut config = (*desktop.core.config()).clone();
    config.server.auth_token = store::generate_token();
    desktop.apply_config(config).await?;
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub fn copy_text(app: AppHandle, text: String) -> Cmd<()> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn hide_window(app: AppHandle) -> Cmd<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn tray_panel_ready(app: AppHandle, window: tauri::WebviewWindow) -> Cmd<()> {
    if window.label() != crate::tray_panel::LABEL {
        return Err("only the tray panel can acknowledge readiness".into());
    }
    crate::tray_panel::ready(&app)
}

#[tauri::command]
pub fn hide_tray_panel(app: AppHandle) -> Cmd<()> {
    crate::tray_panel::hide(&app)
}

#[tauri::command]
pub fn show_dashboard(app: AppHandle) -> Cmd<()> {
    tray::show_dashboard(&app);
    Ok(())
}

/// Same path as the tray's Quit item: stop the proxy, then end the process.
#[tauri::command]
pub fn quit_app(app: AppHandle) -> Cmd<()> {
    tray::quit(&app);
    Ok(())
}
