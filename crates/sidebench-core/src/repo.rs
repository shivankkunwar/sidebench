//! Git operations via shell-out CLI with Windows/macOS/Linux safety.
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub staged: Option<String>,
    pub unstaged: Option<String>,
    pub untracked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub is_repo: bool,
    pub branch: String,
    pub head_oid: String,
    pub ahead: u32,
    pub behind: u32,
    /// `origin/main` style upstream, or None when the branch was never published.
    pub upstream: Option<String>,
    pub files: Vec<ChangedFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRow {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub relative_time: String,
    pub refs: Vec<String>,
    pub is_head: bool,
    pub subject: String,
    pub lane: usize,
    pub incoming_lanes: Vec<usize>,
    pub pass_lanes: Vec<usize>,
    pub parent_lanes: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    pub status: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncOp {
    Fetch,
    Pull,
    Push,
    /// First push of a branch with no upstream (VS Code "Publish Branch").
    Publish,
    /// Pull then push (VS Code "Sync Changes").
    Sync,
}

/// Graph context-menu actions on one commit.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitAction {
    Message,
    CreateBranch,
    CreateTag,
    CheckoutDetached,
    CherryPick,
}

pub fn git_cmd(cwd: &str, read_only: bool) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd);
    cmd.arg("-c").arg("core.quotepath=off");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn run_git(cwd: &str, args: &[&str], read_only: bool) -> Result<Vec<u8>, String> {
    let out = git_cmd(cwd, read_only)
        .args(args)
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git {} failed", args.first().copied().unwrap_or(""))
        } else {
            stderr
        });
    }
    Ok(out.stdout)
}

fn run_git_stdin(cwd: &str, args: &[&str], stdin_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut child = git_cmd(cwd, false)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn git: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_bytes)
            .map_err(|e| format!("failed to write git stdin: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("failed to wait on git: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git command failed".into()
        } else {
            stderr
        });
    }
    Ok(out.stdout)
}

/// The repo root containing `cwd`, or `cwd` itself when it is not inside a repo.
pub fn toplevel_or_self(cwd: &str) -> String {
    match run_git(cwd, &["rev-parse", "--show-toplevel"], true) {
        Ok(out) => {
            let top = String::from_utf8_lossy(&out).trim().to_string();
            if top.is_empty() {
                cwd.to_string()
            } else if cfg!(windows) {
                top.replace('/', "\\")
            } else {
                top
            }
        }
        Err(_) => cwd.to_string(),
    }
}

pub fn status(cwd: &str) -> Result<RepoStatus, String> {
    let out = git_cmd(cwd, true)
        .args(["status", "--porcelain=v2", "-z", "--branch", "--no-renames", "-unormal"])
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;

    if !out.status.success() {
        return Ok(RepoStatus {
            is_repo: false,
            branch: String::new(),
            head_oid: String::new(),
            ahead: 0,
            behind: 0,
            upstream: None,
            files: Vec::new(),
        });
    }

    // When the Space is a subfolder inside a monorepo, strip its prefix from repo-root paths.
    let prefix = git_cmd(cwd, true)
        .args(["rev-parse", "--show-prefix"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();

    let strip_prefix = |p: &str| -> Option<String> {
        if prefix.is_empty() {
            Some(p.to_string())
        } else {
            p.strip_prefix(&prefix).map(String::from)
        }
    };

    let mut branch = String::new();
    let mut head_oid = String::new();
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut upstream = None;
    let mut files = Vec::new();

    // shortcut: renames show as delete+add (--no-renames drops the extra NUL record)
    for rec in out.stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(rec);
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            head_oid = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.head ") {
            branch = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            upstream = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            let mut parts = rest.split_whitespace();
            if let Some(a) = parts.next().and_then(|s| s.strip_prefix('+')) {
                ahead = a.parse().unwrap_or(0);
            }
            if let Some(b) = parts.next().and_then(|s| s.strip_prefix('-')) {
                behind = b.parse().unwrap_or(0);
            }
        } else if let Some(raw_path) = line.strip_prefix("? ") {
            if let Some(path) = strip_prefix(raw_path) {
                files.push(ChangedFile {
                    path,
                    staged: None,
                    unstaged: Some("?".into()),
                    untracked: true,
                });
            }
        } else if line.starts_with("1 ") || line.starts_with("u ") {
            let mut spaces = 0usize;
            let mut path_start = None;
            let bytes = line.as_bytes();
            let target_spaces = if line.starts_with("1 ") { 8 } else { 10 };
            for (i, &b) in bytes.iter().enumerate() {
                if b == b' ' {
                    spaces += 1;
                    if spaces == target_spaces {
                        path_start = Some(i + 1);
                        break;
                    }
                }
            }
            if let Some(start) = path_start {
                if let Some(path) = strip_prefix(&line[start..]) {
                    let xy = &line[2..4];
                    let x = &xy[0..1];
                    let y = &xy[1..2];
                    files.push(ChangedFile {
                        path,
                        staged: (x != ".").then(|| x.to_string()),
                        unstaged: (y != ".").then(|| y.to_string()),
                        untracked: false,
                    });
                }
            }
        }
    }

    Ok(RepoStatus {
        is_repo: true,
        branch,
        head_oid,
        ahead,
        behind,
        upstream,
        files,
    })
}

/// Reads a blob through git's smudge/EOL filters, stripping any UTF-8 BOM to match `document::open`.
pub fn read_blob(cwd: &str, rev_spec: &str) -> Result<Option<String>, String> {
    let out = git_cmd(cwd, true)
        .args(["cat-file", "--filters", rev_spec])
        .output()
        .map_err(|e| format!("failed to run git cat-file: {e}"))?;
    if !out.status.success() {
        return Ok(None);
    }
    let body = out.stdout.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&out.stdout);
    let text = String::from_utf8(body.to_vec())
        .map_err(|_| "binary or non-UTF-8 file in git object".to_string())?;
    Ok(Some(text.replace("\r\n", "\n")))
}

/// Replaces the staged index blob for `rel_path`, preserving existing index CRLF and UTF-8 BOM.
pub fn set_index(cwd: &str, rel_path: &str, content: &str) -> Result<(), String> {
    // Check raw index blob bytes so hunk staging never rewrites line endings or strips a BOM.
    let raw_spec = format!(":./{rel_path}");
    let raw_index = git_cmd(cwd, true)
        .args(["cat-file", "blob", &raw_spec])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| o.stdout)
        .unwrap_or_default();

    let has_bom = raw_index.starts_with(&[0xEF, 0xBB, 0xBF]);
    let has_crlf = raw_index.windows(2).any(|w| w == b"\r\n");

    let normalized_lf = content.replace("\r\n", "\n");
    let encoded_body = if has_crlf {
        normalized_lf.replace('\n', "\r\n")
    } else {
        normalized_lf
    };
    let mut payload = Vec::with_capacity(encoded_body.len() + 3);
    if has_bom {
        payload.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    payload.extend_from_slice(encoded_body.as_bytes());

    let path_arg = format!("--path={rel_path}");
    let sha_bytes = run_git_stdin(cwd, &["hash-object", "-w", "--stdin", &path_arg], &payload)?;
    let sha = String::from_utf8_lossy(&sha_bytes).trim().to_string();

    let ls_out = run_git(cwd, &["ls-files", "-s", "--", rel_path], true).unwrap_or_default();
    let mode = String::from_utf8_lossy(&ls_out)
        .split_whitespace()
        .next()
        .filter(|m| *m == "100755" || *m == "100644" || *m == "120000")
        .unwrap_or("100644")
        .to_string();

    let prefix = git_cmd(cwd, true)
        .args(["rev-parse", "--show-prefix"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    let repo_path = format!("{prefix}{rel_path}");

    let cacheinfo = format!("{mode},{sha},{repo_path}");
    run_git(cwd, &["update-index", "--add", "--cacheinfo", &cacheinfo], false)?;
    Ok(())
}

pub fn stage_file(cwd: &str, rel_path: &str) -> Result<(), String> {
    run_git(cwd, &["add", "--", rel_path], false)?;
    Ok(())
}

pub fn unstage_file(cwd: &str, rel_path: &str) -> Result<(), String> {
    let has_head = git_cmd(cwd, true)
        .args(["rev-parse", "--verify", "HEAD"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if has_head {
        run_git(cwd, &["reset", "HEAD", "--", rel_path], false)?;
    } else {
        run_git(cwd, &["rm", "--cached", "--", rel_path], false)?;
    }
    Ok(())
}

pub fn discard_file(cwd: &str, rel_path: &str, untracked: bool) -> Result<(), String> {
    if untracked {
        let full = Path::new(cwd).join(rel_path);
        fs::remove_file(&full).map_err(|e| format!("failed to remove {rel_path}: {e}"))?;
    } else {
        run_git(cwd, &["checkout", "--", rel_path], false)?;
    }
    Ok(())
}

pub fn commit(cwd: &str, message: &str, stage_all_if_none: bool) -> Result<String, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("commit message is empty".into());
    }
    if stage_all_if_none {
        let st = status(cwd)?;
        if !st.files.iter().any(|f| f.staged.is_some()) {
            run_git(cwd, &["add", "-A"], false)?;
        }
    }
    let out = run_git_stdin(cwd, &["commit", "-F", "-"], trimmed.as_bytes())?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

pub fn log_graph(cwd: &str, limit: usize) -> Result<Vec<CommitRow>, String> {
    let n = limit.clamp(1, 500).to_string();
    let out = git_cmd(cwd, true)
        .args([
            "log",
            "-n",
            &n,
            "--all",
            "--topo-order",
            "-z",
            "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ar%x1f%D%x1f%s",
        ])
        .output()
        .map_err(|e| format!("failed to run git log: {e}"))?;

    if !out.status.success() {
        return Ok(Vec::new());
    }

    let mut rows = Vec::new();
    let mut active_lanes: Vec<Option<String>> = Vec::new();

    for rec in out.stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(rec);
        let parts: Vec<&str> = text.split('\x1f').collect();
        if parts.len() < 7 {
            continue;
        }
        let hash = parts[0].to_string();
        let short_hash = parts[1].to_string();
        let parents: Vec<String> = parts[2]
            .split_whitespace()
            .map(String::from)
            .collect();
        let author = parts[3].to_string();
        let relative_time = parts[4].to_string();
        let raw_refs = parts[5];
        let is_head = raw_refs
            .split(',')
            .map(|r| r.trim())
            .any(|r| r == "HEAD" || r.starts_with("HEAD -> "));
        let refs: Vec<String> = raw_refs
            .split(',')
            .map(|r| r.trim())
            .filter(|r| !r.is_empty())
            .map(|r| r.strip_prefix("HEAD -> ").unwrap_or(r).to_string())
            .collect();
        let subject = parts[6].to_string();

        // Record every active lane already pointing to this commit (incoming rails from above).
        let incoming_lanes: Vec<usize> = active_lanes
            .iter()
            .enumerate()
            .filter_map(|(i, slot)| (slot.as_deref() == Some(&hash)).then_some(i))
            .collect();

        // Assign commit lane and route parent lanes for clean continuous Bézier graph rendering.
        let lane = match incoming_lanes.first().copied() {
            Some(idx) => idx,
            None => match active_lanes.iter().position(|slot| slot.is_none()) {
                Some(free) => {
                    active_lanes[free] = Some(hash.clone());
                    free
                }
                None => {
                    active_lanes.push(Some(hash.clone()));
                    active_lanes.len() - 1
                }
            },
        };

        // Other active lanes continue straight through this row.
        let pass_lanes: Vec<usize> = active_lanes
            .iter()
            .enumerate()
            .filter_map(|(i, slot)| {
                if i != lane && slot.is_some() && slot.as_deref() != Some(&hash) {
                    Some(i)
                } else {
                    None
                }
            })
            .collect();

        // Clear any duplicate slots pointing to the same merged commit.
        for (i, slot) in active_lanes.iter_mut().enumerate() {
            if i != lane && slot.as_deref() == Some(&hash) {
                *slot = None;
            }
        }

        let mut parent_lanes = Vec::new();
        if let Some(first_parent) = parents.first() {
            active_lanes[lane] = Some(first_parent.clone());
            parent_lanes.push(lane);
            for p in parents.iter().skip(1) {
                let p_lane = match active_lanes
                    .iter()
                    .position(|slot| slot.as_deref() == Some(p.as_str()))
                {
                    Some(idx) => idx,
                    None => match active_lanes.iter().position(|slot| slot.is_none()) {
                        Some(free) => {
                            active_lanes[free] = Some(p.clone());
                            free
                        }
                        None => {
                            active_lanes.push(Some(p.clone()));
                            active_lanes.len() - 1
                        }
                    },
                };
                parent_lanes.push(p_lane);
            }
        } else {
            active_lanes[lane] = None;
        }

        // Trim trailing empty slots so lane width shrinks back after merges.
        while matches!(active_lanes.last(), Some(None)) {
            active_lanes.pop();
        }

        rows.push(CommitRow {
            hash,
            short_hash,
            parents,
            author,
            relative_time,
            refs,
            is_head,
            subject,
            lane,
            incoming_lanes,
            pass_lanes,
            parent_lanes,
        });
    }

    Ok(rows)
}

/// Lists files changed in a single commit (used when expanding a commit in Git Graph).
pub fn commit_files(cwd: &str, hash: &str) -> Result<Vec<CommitFile>, String> {
    let trimmed = hash.trim();
    if trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid commit hash".into());
    }

    let prefix = git_cmd(cwd, true)
        .args(["rev-parse", "--show-prefix"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();

    let out = run_git(
        cwd,
        &["show", "--first-parent", "--pretty=", "--name-status", "--no-renames", "-z", trimmed],
        true,
    )?;

    let mut files = Vec::new();
    let mut parts = out.split(|&b| b == 0).filter(|s| !s.is_empty());
    while let Some(status_raw) = parts.next() {
        let Some(path_raw) = parts.next() else {
            break;
        };
        let status = String::from_utf8_lossy(status_raw).trim().chars().next().unwrap_or('M').to_string();
        let full_path = String::from_utf8_lossy(path_raw).to_string();
        let rel = if prefix.is_empty() {
            Some(full_path)
        } else {
            full_path.strip_prefix(&prefix).map(String::from)
        };
        if let Some(path) = rel {
            files.push(CommitFile { status, path });
        }
    }
    Ok(files)
}

pub fn branches(cwd: &str) -> Result<Vec<BranchInfo>, String> {
    let out = run_git(
        cwd,
        &["for-each-ref", "--format=%(HEAD)%09%(refname:short)", "refs/heads"],
        true,
    )?;
    let mut list = Vec::new();
    for line in String::from_utf8_lossy(&out).lines() {
        let mut parts = line.split('\t');
        let head = parts.next().unwrap_or("");
        if let Some(name) = parts.next() {
            list.push(BranchInfo {
                name: name.to_string(),
                current: head.trim() == "*",
            });
        }
    }
    Ok(list)
}

pub fn switch_branch(cwd: &str, name: &str, create: bool) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("branch name is empty".into());
    }
    if create {
        run_git(cwd, &["checkout", "-b", trimmed], false)?;
    } else {
        run_git(cwd, &["checkout", trimmed], false)?;
    }
    Ok(())
}

pub fn sync(cwd: &str, op: SyncOp) -> Result<String, String> {
    let out = match op {
        SyncOp::Fetch => run_git(cwd, &["fetch", "--prune"], false)?,
        SyncOp::Pull => run_git(cwd, &["pull", "--ff-only"], false)?,
        SyncOp::Push => run_git(cwd, &["push"], false)?,
        SyncOp::Publish => {
            let remotes = String::from_utf8_lossy(&run_git(cwd, &["remote"], true)?).to_string();
            let remote = remotes
                .lines()
                .find(|r| r.trim() == "origin")
                .or_else(|| remotes.lines().next())
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .ok_or("no git remote to publish to; add one with `git remote add origin <url>`")?
                .to_string();
            run_git(cwd, &["push", "-u", &remote, "HEAD"], false)?
        }
        SyncOp::Sync => {
            run_git(cwd, &["pull", "--ff-only"], false)?;
            run_git(cwd, &["push"], false)?
        }
    };
    let text = String::from_utf8_lossy(&out).trim().to_string();
    Ok(if text.is_empty() { "done".into() } else { text })
}

fn valid_hash(hash: &str) -> bool {
    (4..=64).contains(&hash.len()) && hash.chars().all(|c| c.is_ascii_hexdigit())
}

/// Runs a Graph context-menu action on `hash`. `name` is the new branch/tag name.
pub fn commit_action(cwd: &str, hash: &str, action: CommitAction, name: Option<&str>) -> Result<String, String> {
    if !valid_hash(hash) {
        return Err(format!("not a commit id: {hash}"));
    }
    let ref_name = || -> Result<String, String> {
        let n = name.map(str::trim).unwrap_or("");
        if n.is_empty() || n.starts_with('-') {
            return Err("enter a valid name".into());
        }
        run_git(cwd, &["check-ref-format", "--allow-onelevel", n], true)
            .map_err(|_| format!("'{n}' is not a valid name"))?;
        Ok(n.to_string())
    };
    let out = match action {
        CommitAction::Message => run_git(cwd, &["log", "-1", "--format=%B", hash], true)?,
        CommitAction::CreateBranch => run_git(cwd, &["switch", "-c", &ref_name()?, hash], false)?,
        CommitAction::CreateTag => run_git(cwd, &["tag", &ref_name()?, hash], false)?,
        CommitAction::CheckoutDetached => run_git(cwd, &["switch", "--detach", hash], false)?,
        CommitAction::CherryPick => run_git(cwd, &["cherry-pick", hash], false)?,
    };
    Ok(String::from_utf8_lossy(&out).trim_end().to_string())
}

pub fn dirty_ancestors(paths: &[String]) -> HashMap<String, usize> {
    let mut counts = HashMap::new();
    for p in paths {
        let mut cur = Path::new(p);
        while let Some(parent) = cur.parent() {
            let key = parent.to_string_lossy().replace('\\', "/");
            if key.is_empty() {
                break;
            }
            *counts.entry(key).or_insert(0) += 1;
            cur = parent;
        }
    }
    counts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        run_git(cwd, &["init", "-b", "main"], false).unwrap();
        run_git(cwd, &["config", "user.name", "Test User"], false).unwrap();
        run_git(cwd, &["config", "user.email", "test@example.com"], false).unwrap();
        fs::write(dir.path().join("hello.txt"), "line1\nline2\nline3\n").unwrap();
        stage_file(cwd, "hello.txt").unwrap();
        commit(cwd, "initial commit", false).unwrap();
        dir
    }

    #[test]
    fn status_set_index_commit_and_graph_work() {
        let dir = init_repo();
        let cwd = dir.path().to_str().unwrap();

        fs::write(dir.path().join("hello.txt"), "line1\nchanged\nline3\nextra\n").unwrap();
        let st = status(cwd).unwrap();
        assert!(st.is_repo);
        assert_eq!(st.branch, "main");
        assert_eq!(st.files.len(), 1);
        assert_eq!(st.files[0].unstaged.as_deref(), Some("M"));

        // Partial hunk stage via set_index (stage only line2 change, leave extra unstaged).
        set_index(cwd, "hello.txt", "line1\nchanged\nline3\n").unwrap();
        let st2 = status(cwd).unwrap();
        assert_eq!(st2.files[0].staged.as_deref(), Some("M"));
        assert_eq!(st2.files[0].unstaged.as_deref(), Some("M"));

        let staged_blob = read_blob(cwd, ":hello.txt").unwrap().unwrap();
        assert_eq!(staged_blob, "line1\nchanged\nline3\n");

        commit(cwd, "stage partial hunk", false).unwrap();
        let graph = log_graph(cwd, 10).unwrap();
        assert_eq!(graph.len(), 2);
        assert_eq!(graph[0].subject, "stage partial hunk");

        switch_branch(cwd, "feat/test", true).unwrap();
        let bs = branches(cwd).unwrap();
        assert!(bs.iter().any(|b| b.name == "feat/test" && b.current));
    }

    #[test]
    fn set_index_preserves_crlf_and_bom_and_handles_monorepo_subfolders() {
        let dir = init_repo();
        let root = dir.path();
        let root_str = root.to_str().unwrap();
        run_git(root_str, &["config", "core.autocrlf", "false"], false).unwrap();

        let pkg = root.join("pkg");
        fs::create_dir(&pkg).unwrap();
        let mut raw = vec![0xEF, 0xBB, 0xBF];
        raw.extend_from_slice(b"one\r\ntwo\r\nthree\r\n");
        fs::write(pkg.join("win.txt"), &raw).unwrap();
        stage_file(root_str, "pkg/win.txt").unwrap();
        commit(root_str, "add bom crlf file", false).unwrap();

        let pkg_str = pkg.to_str().unwrap();
        fs::write(pkg.join("win.txt"), [0xEF, 0xBB, 0xBF].iter().copied().chain(b"one\r\nTWO\r\nthree\r\n".iter().copied()).collect::<Vec<u8>>()).unwrap();

        let st = status(pkg_str).unwrap();
        assert_eq!(st.files.len(), 1);
        assert_eq!(st.files[0].path, "win.txt");

        set_index(pkg_str, "win.txt", "one\nTWO\nthree\n").unwrap();
        let raw_idx = run_git(pkg_str, &["cat-file", "blob", ":./win.txt"], true).unwrap();
        assert!(raw_idx.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(&raw_idx[3..], b"one\r\nTWO\r\nthree\r\n");
    }
}
