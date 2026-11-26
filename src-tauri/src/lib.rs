use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use sidebench_core::layout::{self, LayoutOp};
use sidebench_core::session::{self, SessionManager};
use sidebench_core::types::LayoutState;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, State, WindowEvent};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootInfo {
    pub app_version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
    pub pid: u32,
}

struct AppState {
    layout: Mutex<LayoutState>,
    layout_path: PathBuf,
    sessions: Arc<SessionManager>,
}

#[tauri::command]
fn boot_info() -> BootInfo {
    BootInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        pid: std::process::id(),
    }
}

#[tauri::command]
fn layout_state(app: State<'_, AppState>) -> Result<LayoutState, String> {
    let guard = app.layout.lock().map_err(|e| e.to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn layout_apply(app: State<'_, AppState>, op: LayoutOp) -> Result<LayoutState, String> {
    let mut guard = app.layout.lock().map_err(|e| e.to_string())?;
    let before = guard.all_pane_ids();
    layout::apply(&mut guard, op).map_err(|e| e.to_string())?;
    let after = guard.all_pane_ids();

    for removed in before.difference(&after) {
        app.sessions.kill(removed.raw());
    }

    let snapshot = guard.clone();
    drop(guard);
    let _ = layout::save(&app.layout_path, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
fn pty_attach(
    app: State<'_, AppState>,
    session_id: u32,
    cwd: String,
    cols: u16,
    rows: u16,
    startup_cmd: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let sink = Arc::new(move |bytes: Vec<u8>| {
        let _ = on_data.send(InvokeResponseBody::Raw(bytes));
    });
    app.sessions
        .attach(session_id, &cwd, cols, rows, startup_cmd.as_deref(), sink)
}

#[tauri::command]
fn pty_write(app: State<'_, AppState>, session_id: u32, data: Vec<u8>) -> Result<(), String> {
    app.sessions.write(session_id, &data)
}

#[tauri::command]
fn pty_resize(
    app: State<'_, AppState>,
    session_id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    app.sessions.resize(session_id, cols, rows)
}

#[tauri::command]
async fn port_open(port: u16) -> bool {
    tauri::async_runtime::spawn_blocking(move || session::port_open(port))
        .await
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
    let app_menu = Submenu::with_items(
        app,
        "Sidebench",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    // Keep Edit menu so Cmd+C/V/X/A work in WKWebView, omit CloseWindow so Cmd+W stays in-app.
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    session::hydrate_macos_path();

    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Ok(menu) = build_macos_menu(app.handle()) {
                let _ = app.set_menu(menu);
            }

            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("sidebench"));
            let layout_path = config_dir.join("layout.json");
            let fallback_cwd = std::env::current_dir()
                .ok()
                .and_then(|p| p.to_str().map(String::from))
                .unwrap_or_else(|| ".".to_string());
            let initial = layout::load_or_default(&layout_path, &fallback_cwd);

            app.manage(AppState {
                layout: Mutex::new(initial),
                layout_path,
                sessions: Arc::new(SessionManager::new()),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                if let Some(state) = window.try_state::<AppState>() {
                    state.sessions.kill_all();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            boot_info,
            layout_state,
            layout_apply,
            pty_attach,
            pty_write,
            pty_resize,
            port_open,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sidebench");
}
