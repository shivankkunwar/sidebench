//! Cross-platform PTY host with non-blocking write queues and kill-on-close containment.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

pub type OutputSink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;

struct LiveSession {
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    input_tx: Sender<Vec<u8>>,
    sink: Arc<Mutex<Option<OutputSink>>>,
    guard: ProcessGuard,
}

impl LiveSession {
    fn is_alive(&self) -> bool {
        self.master.lock().unwrap().is_some()
    }

    fn kill(mut self) {
        *self.sink.lock().unwrap() = None;
        #[cfg(unix)]
        let fg_pgid = self
            .master
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|m| m.process_group_leader());
        *self.master.lock().unwrap() = None;
        #[cfg(unix)]
        self.guard.terminate(fg_pgid);
        #[cfg(not(unix))]
        self.guard.terminate();
    }
}

/// Manages all live PTY sessions keyed by an opaque integer ID (pane ID or quick-shell ID).
#[derive(Default)]
pub struct SessionManager {
    sessions: Mutex<HashMap<u32, LiveSession>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Idempotent attach: reuses live sessions, respawns exited ones.
    pub fn attach(
        &self,
        id: u32,
        cwd: &str,
        cols: u16,
        rows: u16,
        startup_cmd: Option<&str>,
        sink: OutputSink,
    ) -> Result<(), String> {
        {
            let mut map = self.sessions.lock().unwrap();
            if let Some(existing) = map.get(&id) {
                if existing.is_alive() {
                    *existing.sink.lock().unwrap() = Some(sink);
                    if let Some(m) = existing.master.lock().unwrap().as_ref() {
                        let _ = m.resize(PtySize {
                            rows: rows.max(2),
                            cols: cols.max(10),
                            pixel_width: 0,
                            pixel_height: 0,
                        });
                    }
                    return Ok(());
                }
                if let Some(dead) = map.remove(&id) {
                    dead.kill();
                }
            }
        }

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(2),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("openpty failed: {e}"))?;

        let mut cmd = default_shell_command();
        if Path::new(cwd).is_dir() {
            cmd.cwd(cwd);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        #[cfg(unix)]
        if std::env::var_os("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("spawn shell failed: {e}"))?;
        let pid = child.process_id();
        drop(pair.slave);

        let guard = ProcessGuard::attach(pid);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("pty reader failed: {e}"))?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("pty writer failed: {e}"))?;

        let master_arc = Arc::new(Mutex::new(Some(pair.master)));
        let sink_arc = Arc::new(Mutex::new(Some(sink)));

        // Dedicated per-session writer thread keeps pty_write non-blocking and ordered.
        let (input_tx, input_rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            while let Ok(bytes) = input_rx.recv() {
                if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
                    break;
                }
            }
        });

        // Drain PTY output continuously and coalesce burst frames (up to 64 KiB / 6ms) while keeping keystroke echo instant.
        let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out_tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });

        let sink_reader = Arc::clone(&sink_arc);
        thread::spawn(move || {
            const MAX_BATCH: usize = 65_536;
            const BURST_THRESHOLD: usize = 4_096;
            while let Ok(mut batch) = out_rx.recv() {
                while batch.len() < MAX_BATCH {
                    match out_rx.try_recv() {
                        Ok(more) => batch.extend_from_slice(&more),
                        Err(mpsc::TryRecvError::Empty) => {
                            if batch.len() >= BURST_THRESHOLD {
                                if let Ok(more) = out_rx.recv_timeout(Duration::from_millis(6)) {
                                    batch.extend_from_slice(&more);
                                    continue;
                                }
                            }
                            break;
                        }
                        Err(mpsc::TryRecvError::Disconnected) => break,
                    }
                }
                if let Some(cb) = sink_reader.lock().unwrap().as_ref() {
                    cb(batch);
                }
            }
        });

        // Wait on child exit, drop master for ConPTY EOF, and notify the frontend.
        let master_waiter = Arc::clone(&master_arc);
        let sink_waiter = Arc::clone(&sink_arc);
        thread::spawn(move || {
            let _ = child.wait();
            *master_waiter.lock().unwrap() = None;
            if let Some(cb) = sink_waiter.lock().unwrap().as_ref() {
                cb(b"\r\n\x1b[90m[process exited \xE2\x80\x94 press Enter to restart]\x1b[0m\r\n".to_vec());
            }
        });

        if let Some(raw_cmd) = startup_cmd {
            let trimmed = raw_cmd.trim();
            if !trimmed.is_empty() {
                let restored = if trimmed == "claude" {
                    "claude --continue".to_string()
                } else {
                    trimmed.to_string()
                };
                let _ = input_tx.send(format!("{restored}\r").into_bytes());
            }
        }

        let mut map = self.sessions.lock().unwrap();
        map.insert(
            id,
            LiveSession {
                master: master_arc,
                input_tx,
                sink: sink_arc,
                guard,
            },
        );
        Ok(())
    }

    /// Non-blocking enqueue onto the session's writer thread. Returns `false` if session exited.
    pub fn write(&self, id: u32, bytes: Vec<u8>) -> bool {
        let map = self.sessions.lock().unwrap();
        let Some(sess) = map.get(&id) else {
            return false;
        };
        if !sess.is_alive() {
            return false;
        }
        sess.input_tx.send(bytes).is_ok()
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let map = self.sessions.lock().unwrap();
        let Some(sess) = map.get(&id) else {
            return Ok(());
        };
        if let Some(m) = sess.master.lock().unwrap().as_ref() {
            m.resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("pty resize failed: {e}"))?;
        }
        Ok(())
    }

    pub fn kill(&self, id: u32) {
        if let Some(sess) = self.sessions.lock().unwrap().remove(&id) {
            sess.kill();
        }
    }

    pub fn kill_all(&self) {
        let drained: Vec<LiveSession> = self
            .sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, s)| s)
            .collect();
        for sess in drained {
            sess.kill();
        }
    }
}

impl Drop for SessionManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

pub fn port_open(port: u16) -> bool {
    let timeout = Duration::from_millis(60);
    let addrs = [
        SocketAddr::from(([127, 0, 0, 1], port)),
        SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)),
    ];
    addrs
        .iter()
        .any(|addr| TcpStream::connect_timeout(addr, timeout).is_ok())
}

/// On macOS GUI bundles, inherit login-shell PATH via `/usr/bin/printenv PATH` (works on zsh, bash, and fish).
pub fn hydrate_macos_path() {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        if let Ok(out) = Command::new(shell)
            .args(["-ilc", "/usr/bin/printenv PATH"])
            .output()
        {
            if let Ok(text) = String::from_utf8(out.stdout) {
                if let Some(path_line) = text.lines().rev().find(|l| !l.trim().is_empty()) {
                    unsafe { std::env::set_var("PATH", path_line.trim()) };
                }
            }
        }
    }
}

#[cfg(windows)]
const PWSH_CWD_HOOK: &str = "$global:__sbPrompt = $function:prompt; function global:prompt { $l = $executionContext.SessionState.Path.CurrentLocation; if ($l.Provider.Name -eq 'FileSystem') { [Console]::Write([string][char]27 + ']7;file://localhost/' + ($l.ProviderPath -replace '\\\\','/') + [char]7) }; & $global:__sbPrompt }";

fn default_shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        let shell = if command_exists("pwsh.exe") {
            "pwsh.exe"
        } else {
            "powershell.exe"
        };
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-NoLogo");
        // Wrap the user's prompt (after their profile loads) so every prompt reports
        // the live directory as OSC 7. Review follows it, so `cd` into a repo just works.
        cmd.arg("-NoExit");
        cmd.arg("-Command");
        cmd.arg(PWSH_CWD_HOOK);
        cmd
    }
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        let mut cmd = CommandBuilder::new(&shell);
        cmd.arg("-l");
        // Report the live directory (OSC 7) at every prompt so Review follows `cd`.
        if shell.ends_with("zsh") {
            if let Some(dir) = zsh_hook_dir() {
                cmd.env("ZDOTDIR", dir);
            }
        } else if shell.ends_with("bash") {
            cmd.env("PROMPT_COMMAND", r#"printf '\e]7;file://%s%s\a' "$HOSTNAME" "$PWD""#);
        }
        cmd
    }
}

/// zsh startup files that load the user's own files, then add an OSC 7 precmd hook.
#[cfg(unix)]
fn zsh_hook_dir() -> Option<std::path::PathBuf> {
    let dir = std::env::temp_dir().join("sidebench-zsh");
    std::fs::create_dir_all(&dir).ok()?;
    for name in [".zshenv", ".zprofile", ".zshrc", ".zlogin"] {
        let mut body = format!(
            "_sb=$ZDOTDIR; ZDOTDIR=${{SIDEBENCH_USER_ZDOTDIR:-$HOME}}; [ -f \"$ZDOTDIR/{name}\" ] && . \"$ZDOTDIR/{name}\"; SIDEBENCH_USER_ZDOTDIR=$ZDOTDIR; ZDOTDIR=$_sb\n"
        );
        if name == ".zshrc" {
            body.push_str("__sb_osc7() { printf '\\e]7;file://%s%s\\a' \"${HOST:-localhost}\" \"$PWD\"; }\nautoload -Uz add-zsh-hook && add-zsh-hook precmd __sb_osc7\n");
        }
        if name == ".zlogin" {
            body.push_str("ZDOTDIR=$SIDEBENCH_USER_ZDOTDIR\n");
        }
        std::fs::write(dir.join(name), body).ok()?;
    }
    Some(dir)
}

#[cfg(windows)]
fn command_exists(exe: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(exe).is_file()))
        .unwrap_or(false)
}

// --- OS kill-on-close adapter ---

#[cfg(windows)]
struct ProcessGuard {
    job: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for ProcessGuard {}

#[cfg(windows)]
impl ProcessGuard {
    fn attach(pid: Option<u32>) -> Self {
        use std::mem::{size_of, zeroed};
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };

        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if !job.is_null() {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if let Some(pid) = pid {
                    let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                    if !proc.is_null() {
                        AssignProcessToJobObject(job, proc);
                        CloseHandle(proc);
                    }
                }
            }
            ProcessGuard { job }
        }
    }

    fn terminate(&mut self) {
        if !self.job.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.job);
            }
            self.job = std::ptr::null_mut();
        }
    }
}

#[cfg(windows)]
impl Drop for ProcessGuard {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(unix)]
struct ProcessGuard {
    pid: Option<i32>,
}

#[cfg(unix)]
impl ProcessGuard {
    fn attach(pid: Option<u32>) -> Self {
        // shortcut: processes that setsid/disown escape, upgrade if users report orphans
        ProcessGuard {
            pid: pid.map(|p| p as i32),
        }
    }

    fn terminate(&mut self, fg_pgid: Option<i32>) {
        let mut groups = Vec::new();
        if let Some(pgid) = self.pid.take() {
            groups.push(pgid);
        }
        if let Some(fg) = fg_pgid {
            if fg > 0 && !groups.contains(&fg) {
                groups.push(fg);
            }
        }
        for &g in &groups {
            unsafe {
                libc::killpg(g, libc::SIGHUP);
            }
        }
        if !groups.is_empty() {
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(2));
                for g in groups {
                    unsafe {
                        libc::killpg(g, libc::SIGKILL);
                    }
                }
            });
        }
    }
}

#[cfg(unix)]
impl Drop for ProcessGuard {
    fn drop(&mut self) {
        self.terminate(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn real_pty_runs_echo_and_cleans_up() {
        let mgr = SessionManager::new();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let sink: OutputSink = Arc::new(move |bytes| {
            let _ = tx.send(bytes);
        });
        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        mgr.attach(101, &cwd, 80, 24, None, sink).unwrap();

        let mut collected = String::new();
        let mut sent_echo = false;
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(150)) {
                let text = String::from_utf8_lossy(&chunk);
                if text.contains("\x1b[6n") {
                    let _ = mgr.write(101, b"\x1b[1;1R".to_vec());
                }
                collected.push_str(&text);
                if !sent_echo
                    && (collected.contains('>')
                        || collected.contains('$')
                        || collected.contains('%')
                        || collected.contains('#'))
                {
                    sent_echo = true;
                    let _ = mgr.write(101, b"echo SIDEBENCH_OK\r".to_vec());
                }
                if collected.contains("SIDEBENCH_OK") {
                    break;
                }
            } else if !sent_echo && collected.len() > 4 {
                sent_echo = true;
                let _ = mgr.write(101, b"echo SIDEBENCH_OK\r".to_vec());
            }
        }
        mgr.kill(101);
        assert!(
            collected.contains("SIDEBENCH_OK"),
            "expected SIDEBENCH_OK in PTY output, got: {collected:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn zsh_hook_reports_cwd_as_osc7() {
        use std::process::{Command, Stdio};
        if Command::new("zsh").arg("--version").output().is_err() {
            return; // no zsh on this machine
        }
        let mut child = Command::new("zsh")
            .args(["-l", "-i"])
            .env("ZDOTDIR", zsh_hook_dir().expect("hook dir"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn zsh");
        child.stdin.take().unwrap().write_all(b"exit\n").unwrap();
        let out = child.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
        assert!(text.contains("\x1b]7;file://"), "no OSC 7 in zsh output: {text:?}");
    }
}
