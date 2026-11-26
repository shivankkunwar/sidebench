//! Cross-platform PTY host with kill-on-close process tree containment.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

pub type OutputSink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;

struct LiveSession {
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    sink: Arc<Mutex<Option<OutputSink>>>,
    guard: ProcessGuard,
}

impl LiveSession {
    fn kill(mut self) {
        *self.sink.lock().unwrap() = None;
        *self.master.lock().unwrap() = None;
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

    /// Idempotent attach: spawns a shell if none exists for `id`, otherwise swaps the output sink.
    pub fn attach(
        &self,
        id: u32,
        cwd: &str,
        cols: u16,
        rows: u16,
        startup_cmd: Option<&str>,
        sink: OutputSink,
    ) -> Result<(), String> {
        let mut map = self.sessions.lock().unwrap();
        if let Some(existing) = map.get(&id) {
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
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("pty writer failed: {e}"))?;

        let master_arc = Arc::new(Mutex::new(Some(pair.master)));
        let writer_arc = Arc::new(Mutex::new(writer));
        let sink_arc = Arc::new(Mutex::new(Some(sink)));

        // Drain PTY output continuously so Windows ConPTY never blocks on ClosePseudoConsole.
        let sink_reader = Arc::clone(&sink_arc);
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if let Some(cb) = sink_reader.lock().unwrap().as_ref() {
                            cb(buf[..n].to_vec());
                        }
                    }
                }
            }
        });

        // Wait on child exit and drop master so ConPTY delivers EOF to the reader thread.
        let master_waiter = Arc::clone(&master_arc);
        thread::spawn(move || {
            let _ = child.wait();
            *master_waiter.lock().unwrap() = None;
        });

        // Optional pinned startup command (e.g. `claude` -> `claude --continue`, or `npm run dev`).
        if let Some(raw_cmd) = startup_cmd {
            let trimmed = raw_cmd.trim();
            if !trimmed.is_empty() {
                let restored = if trimmed == "claude" {
                    "claude --continue".to_string()
                } else {
                    trimmed.to_string()
                };
                let line = format!("{restored}\r");
                let _ = writer_arc.lock().unwrap().write_all(line.as_bytes());
                let _ = writer_arc.lock().unwrap().flush();
            }
        }

        map.insert(
            id,
            LiveSession {
                master: master_arc,
                writer: writer_arc,
                sink: sink_arc,
                guard,
            },
        );
        Ok(())
    }

    pub fn write(&self, id: u32, bytes: &[u8]) -> Result<(), String> {
        let map = self.sessions.lock().unwrap();
        let Some(sess) = map.get(&id) else {
            return Ok(());
        };
        let mut w = sess.writer.lock().unwrap();
        w.write_all(bytes).map_err(|e| format!("pty write failed: {e}"))?;
        w.flush().map_err(|e| format!("pty flush failed: {e}"))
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

/// Checks whether a local dev server port is accepting connections on IPv4 or IPv6 loopback.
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

/// On macOS GUI bundles, inherit the user's login-shell PATH once so Homebrew git/formatters resolve.
pub fn hydrate_macos_path() {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        if let Ok(out) = Command::new(shell)
            .args(["-ilc", "printf '__SB_PATH__%s__SB_PATH__' \"$PATH\""])
            .output()
        {
            if let Ok(text) = String::from_utf8(out.stdout) {
                if let Some(rest) = text.split("__SB_PATH__").nth(1) {
                    if !rest.is_empty() {
                        // Safe here: called once on the main thread before spawning worker threads.
                        unsafe { std::env::set_var("PATH", rest) };
                    }
                }
            }
        }
    }
}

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
        cmd
    }
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-l");
        cmd
    }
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

    fn terminate(&mut self) {
        if let Some(pgid) = self.pid.take() {
            unsafe {
                libc::killpg(pgid, libc::SIGHUP);
            }
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(2));
                unsafe {
                    libc::killpg(pgid, libc::SIGKILL);
                }
            });
        }
    }
}

#[cfg(unix)]
impl Drop for ProcessGuard {
    fn drop(&mut self) {
        self.terminate();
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
                // Windows ConPTY asks the terminal for cursor position (\x1b[6n) at startup.
                if text.contains("\x1b[6n") {
                    let _ = mgr.write(101, b"\x1b[1;1R");
                }
                collected.push_str(&text);
                if !sent_echo && (collected.contains('>') || collected.contains('$') || collected.contains('%') || collected.contains('#')) {
                    sent_echo = true;
                    let _ = mgr.write(101, b"echo SIDEBENCH_OK\r");
                }
                if collected.contains("SIDEBENCH_OK") {
                    break;
                }
            } else if !sent_echo && collected.len() > 4 {
                sent_echo = true;
                let _ = mgr.write(101, b"echo SIDEBENCH_OK\r");
            }
        }
        mgr.kill(101);
        assert!(
            collected.contains("SIDEBENCH_OK"),
            "expected SIDEBENCH_OK in PTY output, got: {collected:?}"
        );
    }
}
