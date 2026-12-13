//! Dashboard IPC commands, grouped by domain behind the handler's flat paths.

use tauri::{AppHandle, Emitter};

use crate::state::{Desktop, Snapshot};
use crate::tray;

mod accounts;
mod ccswitch;
#[cfg(feature = "account")]
mod credentials;
mod desktop;
mod imports;
#[cfg(feature = "newapi")]
mod newapi;
mod routing;
mod usage;

// Keep each function and its Tauri-generated name and dispatch macros together
// so the generate_handler! paths stay unchanged.
pub(crate) use accounts::*;
pub(crate) use ccswitch::*;
#[cfg(feature = "account")]
pub(crate) use credentials::{forget_unreferenced, write_account_secret};
pub(crate) use desktop::*;
pub(crate) use imports::*;
#[cfg(feature = "newapi")]
pub(crate) use newapi::*;
pub(crate) use routing::*;
pub(crate) use usage::*;

pub(crate) type Cmd<T> = Result<T, String>;

const CONFIG_STATE_EVENT: &str = "zroutery://config-state-changed";

pub(crate) fn announce_config(app: &AppHandle) {
    if let Err(error) = app.emit(CONFIG_STATE_EVENT, ()) {
        tracing::warn!(%error, "cannot announce configuration change");
    }
}

pub(crate) async fn refreshed(app: &AppHandle, desktop: &Desktop) -> Snapshot {
    tray::refresh(app, desktop).await;
    desktop.snapshot().await
}
