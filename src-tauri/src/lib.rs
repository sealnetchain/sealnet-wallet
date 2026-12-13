mod gpu;
mod http;
mod keychain;
mod miner;
mod miner_installer;

use miner::{shutdown_miner_sync, MinerManagerState};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WindowEvent,
};
use tauri_plugin_autostart::MacosLauncher;

pub struct TrayControllerState {
    pub close_behavior: Mutex<String>,
    pub status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

impl Default for TrayControllerState {
    fn default() -> Self {
        Self {
            close_behavior: Mutex::new("ask".to_string()),
            status_item: Mutex::new(None),
            toggle_item: Mutex::new(None),
        }
    }
}

fn hide_main_window_to_tray(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    let _ = app.emit("sealnet://window-hidden", true);
}

fn full_exit_app(app: &AppHandle) {
    let miner_state = app.state::<MinerManagerState>();
    shutdown_miner_sync(&miner_state);
    let _ = app.remove_tray_by_id("sealnet-tray");
    app.exit(0);
}

mod tray_cmds {
    use super::{full_exit_app, hide_main_window_to_tray, TrayControllerState};
    use tauri::{AppHandle, State};

    #[tauri::command]
    pub fn set_close_behavior(
        tray_state: State<'_, TrayControllerState>,
        close_behavior: String,
    ) -> Result<(), String> {
        let normalized = match close_behavior.trim() {
            "tray" => "tray",
            "exit" => "exit",
            _ => "ask",
        };
        if let Ok(mut guard) = tray_state.close_behavior.lock() {
            *guard = normalized.to_string();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn confirm_hide_to_tray(app: AppHandle) -> Result<(), String> {
        hide_main_window_to_tray(&app);
        Ok(())
    }

    #[tauri::command]
    pub fn confirm_full_exit(app: AppHandle) -> Result<(), String> {
        full_exit_app(&app);
        Ok(())
    }

    #[tauri::command]
    pub fn update_tray_status(
        tray_state: State<'_, TrayControllerState>,
        is_mining: bool,
        is_paused: bool,
        hashrate_mh: f64,
        balance_slnt: f64,
    ) -> Result<(), String> {
        if let Ok(guard) = tray_state.status_item.lock() {
            if let Some(item) = guard.as_ref() {
                let label = if is_paused {
                    format!("Status: Paused · {:.2} SLNT", balance_slnt)
                } else if is_mining {
                    format!(
                        "Status: Mining {:.2} MH/s · {:.2} SLNT",
                        hashrate_mh, balance_slnt
                    )
                } else {
                    format!("Status: Idle · {:.2} SLNT", balance_slnt)
                };
                let _ = item.set_text(label);
            }
        }

        if let Ok(guard) = tray_state.toggle_item.lock() {
            if let Some(item) = guard.as_ref() {
                let label = if is_mining {
                    "Pause Mining"
                } else {
                    "Start Mining"
                };
                let _ = item.set_text(label);
            }
        }

        Ok(())
    }
}

fn complete_splash_transition(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
    if let Some(splash_win) = app.get_webview_window("splashscreen") {
        let _ = splash_win.destroy();
    }
}

#[tauri::command]
fn complete_splash(app: AppHandle) -> Result<(), String> {
    complete_splash_transition(&app);
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    complete_splash_transition(app);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    let _ = app.emit("sealnet://window-hidden", false);
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http(s) URLs are supported.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '\'')
    {
        return Err("Invalid characters in URL.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }));
    }

    let app = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .manage(MinerManagerState::default())
        .manage(TrayControllerState::default())
        .invoke_handler(tauri::generate_handler![
            gpu::detect_gpus,
            gpu::poll_gpu_telemetry,
            http::http_request,
            miner::start_miner,
            miner::stop_miner,
            miner::set_game_guard,
            miner::get_miner_status,
            miner::restart_as_admin,
            miner_installer::ensure_miner_binary,
            miner_installer::get_miners_folder,
            keychain::save_encrypted_vault,
            keychain::load_encrypted_vault,
            keychain::delete_encrypted_vault,
            keychain::keychain_set_unlock_secret,
            keychain::keychain_get_unlock_secret,
            keychain::keychain_delete_unlock_secret,
            keychain::export_encrypted_backup_file,
            tray_cmds::set_close_behavior,
            tray_cmds::confirm_hide_to_tray,
            tray_cmds::confirm_full_exit,
            tray_cmds::update_tray_status,
            complete_splash,
            open_external_url,
        ])
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_maximizable(false);
                let _ = win.set_resizable(false);
            }
            let splash_watchdog_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(6));
                if splash_watchdog_handle
                    .get_webview_window("splashscreen")
                    .is_some()
                {
                    complete_splash_transition(&splash_watchdog_handle);
                }
            });
            let open_item =
                MenuItem::with_id(app, "open", "Open SealNet Desktop", true, None::<&str>)?;
            let toggle_item = MenuItem::with_id(
                app,
                "toggle_mine",
                "Start / Pause Mining",
                true,
                None::<&str>,
            )?;
            let status_item = MenuItem::with_id(
                app,
                "status",
                "Show Live Status (Idle · 0.00 SLNT)",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Completely", true, None::<&str>)?;

            {
                let tray_state = app.state::<TrayControllerState>();
                if let Ok(mut s) = tray_state.status_item.lock() {
                    *s = Some(status_item.clone());
                }
                if let Ok(mut t) = tray_state.toggle_item.lock() {
                    *t = Some(toggle_item.clone());
                };
            }

            let menu =
                Menu::with_items(app, &[&open_item, &toggle_item, &status_item, &quit_item])?;

            let mut builder = TrayIconBuilder::with_id("sealnet-tray")
                .menu(&menu)
                .tooltip("SealNet Desktop — Wallet & Easy Miner")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" | "status" => {
                        show_main_window(app);
                    }
                    "toggle_mine" => {
                        let _ = app.emit("sealnet://tray-toggle-mining", ());
                    }
                    "quit" => {
                        full_exit_app(app);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }

            builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let mode = app
                    .state::<TrayControllerState>()
                    .close_behavior
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_else(|_| "ask".to_string());

                api.prevent_close();
                match mode.as_str() {
                    "tray" => {
                        hide_main_window_to_tray(&app);
                    }
                    "exit" => {
                        full_exit_app(&app);
                    }
                    _ => {
                        show_main_window(&app);
                        let _ = app.emit("sealnet://close-requested", ());
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building SealNet Desktop");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            let miner_state = app_handle.state::<MinerManagerState>();
            shutdown_miner_sync(&miner_state);
        }
    });
}
