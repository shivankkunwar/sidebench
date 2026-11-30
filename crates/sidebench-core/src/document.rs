//! Disk truth: BOM/EOL-preserving atomic saves, byte-hash conflict detection, and project formatters.
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Eol {
    Lf,
    Crlf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSnapshot {
    pub path: String,
    pub text: String,
    pub hash: String,
    pub eol: Eol,
    pub has_bom: bool,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveOutcome {
    Saved {
        text: String,
        hash: String,
        formatted: bool,
    },
    Conflict {
        disk_text: String,
        disk_hash: String,
    },
}

fn fnv1a_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn strip_win_prefix(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let s = p.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    p
}

fn resolve_inside(root: &str, rel_path: &str) -> Result<PathBuf, String> {
    let root_canon = strip_win_prefix(
        fs::canonicalize(root).map_err(|e| format!("invalid workspace root: {e}"))?,
    );
    let candidate = root_canon.join(rel_path);
    if candidate.exists() {
        let canon = strip_win_prefix(
            fs::canonicalize(&candidate).map_err(|e| format!("cannot resolve {rel_path}: {e}"))?,
        );
        if !canon.starts_with(&root_canon) {
            return Err("path escapes workspace root".into());
        }
        Ok(canon)
    } else {
        // New file: validate its existing ancestor does not escape workspace root.
        let mut cur = candidate.as_path();
        while let Some(parent) = cur.parent() {
            if parent.exists() {
                let canon_parent = strip_win_prefix(
                    fs::canonicalize(parent).map_err(|e| format!("invalid parent: {e}"))?,
                );
                if !canon_parent.starts_with(&root_canon) {
                    return Err("path escapes workspace root".into());
                }
                break;
            }
            cur = parent;
        }
        Ok(candidate)
    }
}

pub fn open(root: &str, rel_path: &str) -> Result<DocumentSnapshot, String> {
    let full = resolve_inside(root, rel_path)?;
    let bytes = fs::read(&full).map_err(|e| format!("read failed for {rel_path}: {e}"))?;
    let hash = fnv1a_hex(&bytes);

    let (has_bom, body_bytes) = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (true, &bytes[3..])
    } else {
        (false, bytes.as_slice())
    };

    // shortcut: non-UTF-8 files open read-only instead of guessing legacy encodings
    let Ok(raw_text) = std::str::from_utf8(body_bytes) else {
        return Ok(DocumentSnapshot {
            path: rel_path.to_string(),
            text: "[binary or non-UTF-8 file — read-only]".into(),
            hash,
            eol: Eol::Lf,
            has_bom: false,
            readonly: true,
        });
    };

    let eol = if raw_text.contains("\r\n") {
        Eol::Crlf
    } else {
        Eol::Lf
    };
    let text = raw_text.replace("\r\n", "\n");

    Ok(DocumentSnapshot {
        path: rel_path.to_string(),
        text,
        hash,
        eol,
        has_bom,
        readonly: false,
    })
}

pub fn save(
    root: &str,
    rel_path: &str,
    text: &str,
    expected_hash: Option<&str>,
    eol: Eol,
    has_bom: bool,
    run_formatter: bool,
) -> Result<SaveOutcome, String> {
    let full = resolve_inside(root, rel_path)?;

    if let Some(expected) = expected_hash {
        if let Ok(disk_bytes) = fs::read(&full) {
            let disk_hash = fnv1a_hex(&disk_bytes);
            if disk_hash != expected {
                let body = disk_bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&disk_bytes);
                let disk_text = String::from_utf8_lossy(body).replace("\r\n", "\n");
                return Ok(SaveOutcome::Conflict {
                    disk_text,
                    disk_hash,
                });
            }
        }
    }

    let (final_lf, formatted) = if run_formatter {
        match try_format(root, rel_path, text) {
            Some(fmt) => (fmt.replace("\r\n", "\n"), true),
            None => (text.to_string(), false),
        }
    } else {
        (text.to_string(), false)
    };

    // shortcut: mixed-EOL files normalize to the file's detected EOL
    let encoded_body = match eol {
        Eol::Lf => final_lf.clone(),
        Eol::Crlf => final_lf.replace('\n', "\r\n"),
    };
    let mut out_bytes = Vec::with_capacity(encoded_body.len() + 3);
    if has_bom {
        out_bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out_bytes.extend_from_slice(encoded_body.as_bytes());
    let new_hash = fnv1a_hex(&out_bytes);

    atomic_write(&full, &out_bytes)?;

    Ok(SaveOutcome::Saved {
        text: final_lf,
        hash: new_hash,
        formatted,
    })
}

pub fn create_entry(root: &str, rel_path: &str, is_dir: bool) -> Result<(), String> {
    let full = resolve_inside(root, rel_path)?;
    if is_dir {
        fs::create_dir_all(&full).map_err(|e| format!("mkdir failed: {e}"))?;
    } else {
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        if !full.exists() {
            fs::write(&full, b"").map_err(|e| format!("create file failed: {e}"))?;
        }
    }
    Ok(())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let tmp = path.with_file_name(format!(
        ".{}.sidebench.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file")
    ));

    #[cfg(unix)]
    let existing_perms = fs::metadata(path).ok().map(|m| m.permissions());

    fs::write(&tmp, bytes).map_err(|e| format!("temp write failed: {e}"))?;

    #[cfg(unix)]
    if let Some(perms) = existing_perms {
        let _ = fs::set_permissions(&tmp, perms);
    }

    // Retry briefly on Windows where antivirus or watchers transiently lock files.
    let mut last_err = None;
    for attempt in 0..3 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                #[cfg(windows)]
                {
                    let _ = fs::remove_file(path);
                    if fs::rename(&tmp, path).is_ok() {
                        return Ok(());
                    }
                }
                last_err = Some(err);
                if attempt < 2 {
                    thread::sleep(Duration::from_millis(50));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(format!(
        "atomic save failed: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

fn try_format(root: &str, rel_path: &str, text: &str) -> Option<String> {
    let ext = Path::new(rel_path).extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "rs" => run_formatter_stdin(root, "rustfmt", &["--emit=stdout"], text),
        "go" => run_formatter_stdin(root, "gofmt", &[], text),
        "js" | "jsx" | "ts" | "tsx" | "mjs" | "cjs" | "json" | "css" | "scss" | "html" | "vue" | "md" => {
            if let Some(biome) = local_node_bin(root, "biome") {
                if let Some(out) = run_formatter_stdin(
                    root,
                    &biome,
                    &["format", "--stdin-file-path", rel_path],
                    text,
                ) {
                    return Some(out);
                }
            }
            if let Some(prettier) = local_node_bin(root, "prettier") {
                return run_formatter_stdin(
                    root,
                    &prettier,
                    &["--stdin-filepath", rel_path],
                    text,
                );
            }
            None
        }
        _ => None,
    }
}

fn local_node_bin(root: &str, name: &str) -> Option<String> {
    #[cfg(windows)]
    let bin = Path::new(root)
        .join("node_modules")
        .join(".bin")
        .join(format!("{name}.cmd"));
    #[cfg(not(windows))]
    let bin = Path::new(root).join("node_modules").join(".bin").join(name);

    bin.is_file().then(|| bin.to_string_lossy().to_string())
}

fn run_formatter_stdin(root: &str, exe: &str, args: &[&str], input: &str) -> Option<String> {
    let mut cmd = Command::new(exe);
    cmd.current_dir(root)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
    child.stdin.take()?.write_all(input.as_bytes()).ok()?;
    let out = child.wait_with_output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_bom_crlf_and_detects_external_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let mut raw = vec![0xEF, 0xBB, 0xBF];
        raw.extend_from_slice(b"hello\r\nworld\r\n");
        fs::write(dir.path().join("a.txt"), &raw).unwrap();

        let snap = open(root, "a.txt").unwrap();
        assert!(snap.has_bom);
        assert_eq!(snap.eol, Eol::Crlf);
        assert_eq!(snap.text, "hello\nworld\n");

        let outcome = save(
            root,
            "a.txt",
            "hello\nupdated\n",
            Some(&snap.hash),
            snap.eol,
            snap.has_bom,
            false,
        )
        .unwrap();
        let saved_hash = match outcome {
            SaveOutcome::Saved { hash, .. } => hash,
            SaveOutcome::Conflict { .. } => panic!("unexpected conflict"),
        };
        let on_disk = fs::read(dir.path().join("a.txt")).unwrap();
        assert!(on_disk.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(&on_disk[3..], b"hello\r\nupdated\r\n");

        // Simulate an AI agent rewriting the file while editor holds stale hash.
        fs::write(dir.path().join("a.txt"), b"agent edit\n").unwrap();
        let conflict = save(
            root,
            "a.txt",
            "my unsaved edit\n",
            Some(&saved_hash),
            Eol::Lf,
            false,
            false,
        )
        .unwrap();
        assert!(matches!(conflict, SaveOutcome::Conflict { .. }));
    }
}
