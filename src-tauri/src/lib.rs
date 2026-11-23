use std::sync::Mutex;

use serde::Serialize;
use sidebench_core::layout::{self, LayoutOp};
use sidebench_core::types::LayoutState;
use tauri::State;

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
    layout::apply(&mut guard, op).map_err(|e| e.to_string())?;
    Ok(guard.clone())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            layout: Mutex::new(LayoutState::default()),
        })
        .invoke_handler(tauri::generate_handler![boot_info, layout_state, layout_apply])
        .run(tauri::generate_context!())
        .expect("error while running Sidebench");
}
