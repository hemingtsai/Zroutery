//! Zroutery desktop shell.
//!
//! Runs the aggregating proxy in-process and exposes it through a menu bar
//! item plus a dashboard window.

mod accent;
#[cfg(feature = "account")]
mod account_binding;
#[cfg(all(test, feature = "account", feature = "newapi"))]
mod account_binding_tests;
pub mod ccswitch;
#[cfg(feature = "account-maint")]
pub mod checkin;
#[cfg(feature = "account-maint")]
mod checkin_commands;
mod commands;
mod history_imports;
mod history_sources;
mod imported_usage_export;
#[cfg(feature = "account")]
mod inference_commands;
mod logs;
pub mod migration;
mod migration_commands;
#[cfg(test)]
mod migration_tests;
pub mod platform;
pub mod plugins;
mod secret_refs;
pub mod secrets;
#[cfg(desktop)]
mod shell;
pub mod state;
pub mod store;
pub mod takeover_commands;
#[cfg(all(feature = "account-maint", feature = "account"))]
mod token_capture;
mod tray;
mod tray_commands;
mod tray_panel;
mod usage_export;

use std::sync::Arc;

use tauri::{Manager, RunEvent, WindowEvent};

use crate::logs::LogBuffer;
use crate::secrets::KeychainSecrets;
use crate::state::Desktop;

/// Sender half of the shutdown signal; dropping it or sending `true` tells the
/// ledger-flushing loop to exit cleanly.
struct ShutdownSignal(tokio::sync::watch::Sender<bool>);

pub const KEYCHAIN_SERVICE: &str = platform::APP_ID;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log_buffer = LogBuffer::new(2000);
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("ZROUTERY_LOG")
                .unwrap_or_else(|_| "info,zroutery_core=info".into()),
        )
        .with_target(false)
        .with_writer(log_buffer.clone())
        .init();

    let mut builder = tauri::Builder::default();

    // The single-instance plugin is registered before every other plugin on
    // purpose. A second launch has to be seen before anything else starts,
    // or the second process would carry on into the setup below and fight
    // the first one for the gateway port. Its callback runs on the main
    // thread of the *first* instance, and its job is to bring that window
    // forward.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            shell::on_second_launch(app, &argv);
        }));
    }

    builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    builder = builder.plugin(tauri_plugin_dialog::init());

    // The notification plugin carries the failures nobody is looking at, and
    // the deep-link plugin owns the `zroutery://` scheme. The global
    // shortcut plugin is registered later, in the setup, because a desktop
    // that refuses global shortcuts must not stop the application.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_notification::init());
        builder = builder.plugin(tauri_plugin_deep_link::init());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::get_activity,
            commands::get_system_accent,
            plugins::commands::list_plugins,
            plugins::commands::reload_plugins,
            plugins::commands::inspect_plugin_package,
            plugins::commands::install_plugin_package,
            plugins::commands::activate_plugin,
            plugins::commands::disable_plugin,
            plugins::commands::remove_plugin,
            plugins::commands::update_plugin,
            plugins::commands::rollback_plugin,
            plugins::commands::reset_plugin_options,
            plugins::commands::get_plugin_themes,
            plugins::commands::render_plugin_ui,
            plugins::commands::invoke_plugin_ui_action,
            plugins::commands::enter_safe_appearance,
            #[cfg(feature = "plugin")]
            plugins::client_commands::plugin_client_list,
            #[cfg(feature = "plugin")]
            plugins::client_commands::plugin_client_preview,
            #[cfg(feature = "plugin")]
            plugins::client_commands::plugin_client_apply,
            #[cfg(feature = "plugin")]
            plugins::client_commands::plugin_client_release,
            plugins::credentials::instantiate_plugin_provider,
            plugins::credentials::store_plugin_credential,
            plugins::credentials::clear_plugin_credential,
            plugins::credentials::get_plugin_credential_status,
            tray_commands::get_tray_snapshot,
            tray_commands::tray_set_provider_enabled,
            tray_commands::tray_set_gateway_running,
            commands::get_usage_days,
            commands::query_usage_history,
            commands::get_usage_attempts,
            commands::get_usage_sources,
            commands::choose_standby_usage_database,
            commands::discover_usage_history_sources,
            commands::pick_usage_history_source,
            commands::preview_usage_history_import,
            commands::commit_usage_history_import,
            commands::cancel_usage_history_import,
            commands::pending_usage_history_imports,
            commands::get_imported_usage,
            commands::clear_imported_usage,
            commands::clear_imported_usage_scoped,
            commands::query_imported_history,
            commands::export_imported_history,
            commands::export_imported_history_file,
            commands::get_logs,
            #[cfg(feature = "ml")]
            commands::get_ml_status,
            #[cfg(feature = "account")]
            commands::reconcile_accounts,
            #[cfg(feature = "account")]
            commands::set_account_key,
            #[cfg(feature = "account")]
            commands::stage_account_key,
            #[cfg(feature = "account")]
            commands::publish_account_key,
            #[cfg(feature = "account")]
            commands::discard_account_key,
            #[cfg(feature = "account")]
            commands::clear_account_key,
            #[cfg(feature = "account")]
            commands::remove_account,
            #[cfg(feature = "account")]
            inference_commands::set_account_inference_key,
            #[cfg(feature = "account")]
            inference_commands::remove_account_inference_key,
            #[cfg(feature = "ml")]
            commands::get_ml_shadow,
            #[cfg(feature = "ml")]
            commands::rollback_ml_model,
            #[cfg(feature = "ml")]
            commands::run_ml_promotion_round,
            #[cfg(feature = "ml")]
            commands::get_ml_traces,
            #[cfg(feature = "ml")]
            commands::clear_ml_traces,
            commands::reveal_token,
            commands::copy_token,
            commands::save_config,
            commands::set_provider_enabled,
            commands::set_provider_key,
            commands::clear_provider_key,
            commands::remove_provider,
            commands::fetch_provider_models,
            commands::refresh_balance,
            commands::refresh_balances,
            #[cfg(feature = "newapi")]
            commands::fetch_newapi_announcements,
            #[cfg(feature = "newapi")]
            commands::preview_newapi_pricing,
            #[cfg(feature = "newapi")]
            commands::import_newapi_pricing,
            commands::run_election,
            commands::start_proxy,
            commands::stop_proxy,
            commands::regenerate_token,
            commands::clear_stats,
            commands::export_usage_history,
            commands::export_usage_history_file,
            commands::import_usage_history,
            commands::clear_client_usage,
            commands::release_wallet_hold,
            commands::reset_model_health,
            commands::trip_model_health,
            commands::copy_text,
            commands::hide_window,
            commands::tray_panel_ready,
            commands::hide_tray_panel,
            commands::show_dashboard,
            commands::quit_app,
            commands::ccswitch_preview,
            commands::ccswitch_import,
            takeover_commands::takeover_status,
            takeover_commands::client_setup_preview,
            takeover_commands::client_setup_apply,
            takeover_commands::takeover_adopt,
            takeover_commands::takeover_release,
            migration_commands::migration_status,
            migration_commands::migration_previews,
            migration_commands::migration_apply,
            migration_commands::migration_rollback,
            // The link that started this process, for a dashboard that was not
            // listening yet when it arrived. Desktop only: the scheme is a
            // property of the installed application.
            #[cfg(desktop)]
            shell::deep_link_current,
            #[cfg(feature = "account-maint")]
            checkin_commands::start_checkin,
            #[cfg(all(feature = "account-maint", feature = "newapi"))]
            checkin_commands::api_checkin,
            #[cfg(feature = "account-maint")]
            checkin_commands::resume_checkin,
            #[cfg(feature = "account-maint")]
            checkin_commands::cancel_checkin,
            #[cfg(feature = "account-maint")]
            checkin_commands::get_checkin_status,
            #[cfg(all(feature = "account-maint", feature = "account"))]
            token_capture::start_token_capture,
            #[cfg(all(feature = "account-maint", feature = "account"))]
            token_capture::get_token_capture_status,
            #[cfg(all(feature = "account-maint", feature = "account"))]
            token_capture::cancel_token_capture,
            #[cfg(all(feature = "account-maint", feature = "account"))]
            token_capture::complete_token_capture,
        ])
        .setup(move |app| {
            // Menu bar only: no dock icon, no app switcher entry.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // Autostart is an OS registration, so the plugin owns it; no
            // arguments — a login launch should behave exactly like a manual
            // one, including silent-start handling.
            #[cfg(desktop)]
            {
                use tauri_plugin_autostart::MacosLauncher;
                app.handle().plugin(tauri_plugin_autostart::init(
                    MacosLauncher::LaunchAgent,
                    None,
                ))?;
            }

            // ZROUTERY_CONFIG_DIR wins; otherwise Tauri's own resolution,
            // which agrees with platform::default_config_dir on every
            // platform we ship.
            let config_dir = platform::default_config_dir();
            std::fs::create_dir_all(&config_dir)?;

            // The document is written back only when startup read it whole or
            // created it. A corrupt file whose backup could not be made is left
            // alone: the app runs on defaults in memory, and the only copy of
            // the user's provider list is still there to repair.
            let (config, warning) = match store::startup_load(&config_dir) {
                Ok(startup) => {
                    if startup.token_to_write.is_some() {
                        store::save(&config_dir, &startup.config)?;
                    }
                    (startup.config, startup.warning)
                }
                Err(e) => {
                    tracing::error!("{e}");
                    (
                        store::with_defaults(zroutery_core::config::AppConfig::default()),
                        Some(e),
                    )
                }
            };

            // Sync the OS registration with the setting, so a manual config
            // edit (or an uninstaller that removed the entry) converges back
            // to what the user asked for.
            #[cfg(desktop)]
            crate::commands::sync_autostart_public(app.handle(), config.window.launch_on_login);

            // The window opens on launch unless silent start is asked for —
            // and always on macOS, where the app is a menu bar accessory:
            // there "the window never opens by itself" is the platform
            // convention, not a hidden process.
            let show_window = if cfg!(target_os = "macos") {
                false
            } else {
                !config.window.silent_start
            };
            if show_window {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }

            let autostart = config.server.autostart;
            let secrets = Arc::new(KeychainSecrets::new(KEYCHAIN_SERVICE));
            let desktop = Arc::new(Desktop::new(config_dir, config, secrets));
            if let Some(warning) = warning {
                let warning = match desktop.warning() {
                    Some(startup) => format!("{warning}\n{startup}"),
                    None => warning,
                };
                desktop.set_warning(Some(warning));
            }
            app.manage(Arc::clone(&desktop));
            app.manage(log_buffer.clone());
            // The capture's reports outlive the browser session they describe;
            // the browser itself lives in the check-in registry, so shutdown
            // already closes it.
            #[cfg(all(feature = "account-maint", feature = "account"))]
            app.manage(token_capture::TokenCaptureRuntime::default());

            tray::build(app.handle())?;

            // The desktop shell: the chord that summons this window from
            // another application, and the `zroutery://` scheme that opens
            // it. Registered after the tray so a link that starts the
            // application finds a window that is already there.
            #[cfg(desktop)]
            shell::install(app.handle());
            // Debug-only hook so the quit path can be exercised without a
            // pointer: it runs exactly the code the tray item runs.
            #[cfg(debug_assertions)]
            if let Ok(delay) = std::env::var("ZROUTERY_SELFTEST_QUIT") {
                let handle = app.handle().clone();
                let secs: u64 = delay.parse().unwrap_or(5);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(secs)).await;
                    tracing::info!("selftest: quitting");
                    tray::quit(&handle);
                });
            }

            let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
            app.manage(ShutdownSignal(shutdown_tx));

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if autostart {
                    if let Err(e) = desktop.start().await {
                        tracing::error!("autostart failed: {e}");
                        desktop.set_warning(Some(format!("The proxy could not start: {e}")));
                        // That warning is a banner in the dashboard, so a
                        // notification would repeat it — but only while
                        // that window is on screen. A login launch usually
                        // has no window at all, and then this is the only
                        // report the operator will get that their gateway
                        // is not running.
                        #[cfg(desktop)]
                        shell::notify_startup_failure(&handle, &e);
                    }
                }
                tray::refresh(&handle, &desktop).await;
                // After the listener is up, so a slow round of probes cannot delay
                // the port being ready.
                desktop.elect_if_configured().await;

                // Spend is flushed on a timer as well as at shutdown, so a hard kill
                // loses seconds of history rather than the whole run.
                let ledger_keeper = Arc::clone(&desktop);
                let mut ledger_shutdown = shutdown_rx.clone();
                tauri::async_runtime::spawn(async move {
                    let mut tick = tokio::time::interval(std::time::Duration::from_secs(10));
                    loop {
                        tokio::select! {
                            _ = tick.tick() => {
                                ledger_keeper.flush_ledger();
                            }
                            _ = ledger_shutdown.changed() => {
                                ledger_keeper.flush_ledger();
                                break;
                            }
                        }
                    }
                });

                // Wallet checks are a network call per provider/account. They run
                // on the configured interval, and the last figure stays visible
                // (and on disk) when an attempt fails.
                let wallet_keeper = Arc::clone(&desktop);
                let mut wallet_shutdown = shutdown_rx.clone();
                tauri::async_runtime::spawn(async move {
                    let mut last: Option<std::time::Instant> = None;
                    loop {
                        tokio::select! {
                            _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => {
                                let config = wallet_keeper.core.config();
                                let settings = config.balances.clone();
                                drop(config);
                                if !settings.enabled {
                                    last = Some(std::time::Instant::now());
                                    continue;
                                }
                                let interval = std::time::Duration::from_secs(settings.interval_secs.clamp(60, 86_400));
                                if last.is_some_and(|at| at.elapsed() < interval) {
                                    continue;
                                }
                                last = Some(std::time::Instant::now());
                                let problems = wallet_keeper.refresh_all_balances().await;
                                if !problems.is_empty() {
                                    tracing::warn!(problems = ?problems, "automatic balance check finished with failures");
                                }
                            }
                            _ = wallet_shutdown.changed() => break,
                        }
                    }
                });

                // Accounts whose check-in interval has elapsed are started from a
                // timer, behind an opt-in feature. Separate from the ledger tick
                // above because it does a different kind of thing: that one writes
                // local history, this one can open a visible browser window on a
                // remote panel, and it must be skippable without stopping anything
                // else. Kept-in-tray and quit both reach here, and neither leaves a
                // browser running behind a closed window — the runtime shuts every
                // held session down on the shutdown signal.
                #[cfg(feature = "account-maint")]
                {
                    let scheduler = Arc::clone(&desktop);
                    let mut shutdown_rx = shutdown_rx;
                    tauri::async_runtime::spawn(async move {
                        // The first tick fires immediately, and that is deliberate:
                        // an account that settled before a restart is due the moment
                        // the application comes back, and waiting a minute would only
                        // delay it. It cannot start a browser by itself, because an
                        // account with no recorded settlement is refused until a
                        // person starts its first attempt.
                        let mut tick = tokio::time::interval(checkin::scheduler::SCAN_INTERVAL);
                        loop {
                            tokio::select! {
                                _ = tick.tick() => {
                                    let outcome = checkin::scheduler::run(
                                        &scheduler,
                                        chrono::Utc::now().timestamp(),
                                    )
                                    .await;
                                    if outcome.started > 0 || outcome.refused > 0 {
                                        tracing::debug!(
                                            considered = outcome.considered,
                                            due = outcome.due,
                                            started = outcome.started,
                                            skipped_busy = outcome.skipped_busy,
                                            refused = outcome.refused,
                                            "check-in scan finished"
                                        );
                                    }
                                }
                                _ = shutdown_rx.changed() => {
                                    scheduler.checkin.shutdown_all().await;
                                    break;
                                }
                            }
                        }
                    });
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == tray_panel::LABEL {
                    api.prevent_close();
                    let _ = tray_panel::hide(window.app_handle());
                    return;
                }
                // The close button is a window action; what it does to the
                // process is the user's setting. Keep-in-tray hides the
                // window and everything keeps running; otherwise closing
                // quits through the same path the tray's Quit item uses, so
                // the gateway stops and the ledger is flushed either way.
                let desktop = window
                    .app_handle()
                    .try_state::<Arc<Desktop>>()
                    .map(|s| s.inner().clone());
                let keep_in_tray = desktop
                    .as_ref()
                    .map(|d| d.window_rules().keep_in_tray)
                    .unwrap_or(true);
                if keep_in_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    crate::tray::quit(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!());

    // A panic here would surface as a crash report; a message plus a non-zero
    // exit code is more use to whoever has to fix it.
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            tracing::error!("Zroutery cannot start: {e}");
            eprintln!("Zroutery cannot start: {e}");
            std::process::exit(1);
        }
    };

    app.run(|app, event| {
        if let RunEvent::ExitRequested { code, api, .. } = event {
            // `code` is None when the request comes from user interaction, i.e.
            // the last window was closed: stay alive in the menu bar. An explicit
            // quit goes through `AppHandle::exit`, which carries a code, and has
            // to be honoured.
            if should_stay_resident(code) {
                api.prevent_exit();
            } else if let Some(signal) = app.try_state::<ShutdownSignal>() {
                let _ = signal.0.send(true);
            }
        }
    });
}

/// Whether an exit request should be ignored so the app keeps living in the menu
/// bar.
fn should_stay_resident(exit_code: Option<i32>) -> bool {
    exit_code.is_none()
}

#[cfg(test)]
mod tests {
    use super::should_stay_resident;

    #[test]
    fn closing_the_window_keeps_the_app_alive_but_quitting_does_not() {
        // Last window closed: Tauri reports no exit code.
        assert!(should_stay_resident(None));
        // Tray "Quit" and the dashboard button both call AppHandle::exit(0).
        assert!(!should_stay_resident(Some(0)));
        assert!(!should_stay_resident(Some(1)));
    }
}
