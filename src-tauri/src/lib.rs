use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sidebench_core::document::{self, DocumentSnapshot, Eol, SaveOutcome};
use sidebench_core::layout::{self, LayoutOp};
use sidebench_core::repo::{self, BranchInfo, CommitAction, CommitFile, CommitRow, RepoStatus, SyncOp};
use sidebench_core::session::{self, SessionManager};
use sidebench_core::tree::{self, SearchHit};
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

/// Local-only observability sink: no-op unless SIDEBENCH_METRICS_FILE is set by scripts/verify-app.mjs.
#[tauri::command]
fn record_metric(event: String, payload: serde_json::Value) {
    let Ok(path) = std::env::var("SIDEBENCH_METRICS_FILE") else {
        return;
    };
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let line = serde_json::json!({ "tsMs": ts_ms, "event": event, "payload": payload });
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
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
    let before_panes = guard.all_pane_ids();
    let before_spaces = guard.all_space_ids();
    layout::apply(&mut guard, op).map_err(|e| e.to_string())?;
    let after_panes = guard.all_pane_ids();
    let after_spaces = guard.all_space_ids();

    for removed in before_panes.difference(&after_panes) {
        app.sessions.kill(removed.raw());
    }
    for removed_space in before_spaces.difference(&after_spaces) {
        app.sessions.kill(1_000_000 + removed_space.raw());
    }

    let snapshot = guard.clone();
    drop(guard);
    let _ = layout::save(&app.layout_path, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
async fn pty_attach(
    app: State<'_, AppState>,
    session_id: u32,
    cwd: String,
    cols: u16,
    rows: u16,
    startup_cmd: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let sessions = Arc::clone(&app.sessions);
    let sink = Arc::new(move |bytes: Vec<u8>| {
        let _ = on_data.send(InvokeResponseBody::Raw(bytes));
    });
    tauri::async_runtime::spawn_blocking(move || {
        sessions.attach(session_id, &cwd, cols, rows, startup_cmd.as_deref(), sink)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn pty_write(app: State<'_, AppState>, session_id: u32, data: Vec<u8>) -> bool {
    app.sessions.write(session_id, data)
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

// --- Git commands (off the main thread via spawn_blocking) ---

#[tauri::command]
async fn projects_discover(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        sidebench_core::projects::discover_repos(&sidebench_core::projects::default_roots(&home))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn repo_root(cwd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || repo::toplevel_or_self(&cwd))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn git_status(cwd: String) -> Result<RepoStatus, String> {
    tauri::async_runtime::spawn_blocking(move || repo::status(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_blob(cwd: String, rev_spec: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || repo::read_blob(&cwd, &rev_spec))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_set_index(cwd: String, rel_path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || repo::set_index(&cwd, &rel_path, &content))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_stage(cwd: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || repo::stage_file(&cwd, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_unstage(cwd: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || repo::unstage_file(&cwd, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_discard(cwd: String, rel_path: String, untracked: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || repo::discard_file(&cwd, &rel_path, untracked))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_commit(cwd: String, message: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || repo::commit(&cwd, &message, true))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_log(cwd: String, limit: Option<usize>) -> Result<Vec<CommitRow>, String> {
    let lim = limit.unwrap_or(120);
    tauri::async_runtime::spawn_blocking(move || repo::log_graph(&cwd, lim))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_commit_files(cwd: String, hash: String) -> Result<Vec<CommitFile>, String> {
    tauri::async_runtime::spawn_blocking(move || repo::commit_files(&cwd, &hash))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_branches(cwd: String) -> Result<Vec<BranchInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || repo::branches(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_switch_branch(cwd: String, name: String, create: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || repo::switch_branch(&cwd, &name, create))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_commit_action(
    cwd: String,
    hash: String,
    action: CommitAction,
    name: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        repo::commit_action(&cwd, &hash, action, name.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_sync(cwd: String, op: SyncOp) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || repo::sync(&cwd, op))
        .await
        .map_err(|e| e.to_string())?
}

// --- Document & Tree commands ---

#[tauri::command]
async fn doc_open(cwd: String, rel_path: String) -> Result<DocumentSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || document::open(&cwd, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn doc_save(
    cwd: String,
    rel_path: String,
    text: String,
    expected_hash: Option<String>,
    eol: Eol,
    has_bom: bool,
    format: bool,
) -> Result<SaveOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        document::save(
            &cwd,
            &rel_path,
            &text,
            expected_hash.as_deref(),
            eol,
            has_bom,
            format,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn doc_create(cwd: String, rel_path: String, is_dir: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || document::create_entry(&cwd, &rel_path, is_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn tree_files(cwd: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || tree::list_files(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn tree_search(cwd: String, query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
    let lim = limit.unwrap_or(150);
    tauri::async_runtime::spawn_blocking(move || tree::search(&cwd, &query, lim))
        .await
        .map_err(|e| e.to_string())?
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
            let layout_path = std::env::var_os("SIDEBENCH_LAYOUT_PATH")
                .map(PathBuf::from)
                .unwrap_or_else(|| config_dir.join("layout.json"));
            let fallback_cwd = std::env::var_os("SIDEBENCH_DEFAULT_CWD")
                .map(|v| v.to_string_lossy().into_owned())
                .unwrap_or_else(|| {
                    app.path()
                        .home_dir()
                        .ok()
                        .and_then(|p| p.to_str().map(String::from))
                        .unwrap_or_else(|| ".".to_string())
                });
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
            record_metric,
            layout_state,
            layout_apply,
            pty_attach,
            pty_write,
            pty_resize,
            port_open,
            repo_root,
            projects_discover,
            git_status,
            git_blob,
            git_set_index,
            git_stage,
            git_unstage,
            git_discard,
            git_commit,
            git_log,
            git_commit_files,
            git_branches,
            git_switch_branch,
            git_sync,
            git_commit_action,
            doc_open,
            doc_save,
            doc_create,
            tree_files,
            tree_search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sidebench");
}
