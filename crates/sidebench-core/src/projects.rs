//! Finds git repos in the usual places so a new Space is a keystroke, not a folder dialog.
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_DEPTH: usize = 4;
const MAX_REPOS: usize = 400;
const MAX_DIRS_VISITED: usize = 20_000;
const SKIP: &[&str] = &[
    "node_modules", "target", "dist", "build", "vendor", "AppData", "Library",
    "Program Files", "Program Files (x86)", "Windows", "venv", "__pycache__",
];

/// Common project roots under `home` that actually exist.
pub fn default_roots(home: &Path) -> Vec<PathBuf> {
    [
        "Desktop", "Documents", "code", "Code", "projects", "Projects", "dev", "src",
        "repos", "work", "github", "GitHub", "source/repos", "workspace",
    ]
    .iter()
    .map(|r| home.join(r))
    .filter(|p| p.is_dir())
    .collect()
}

/// Breadth-first walk of `roots`; a folder holding `.git` is a repo and is not descended into.
pub fn discover_repos(roots: &[PathBuf]) -> Vec<String> {
    let mut repos = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize)> = roots.iter().map(|r| (r.clone(), 0)).collect();
    let mut visited = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        visited += 1;
        if visited > MAX_DIRS_VISITED || repos.len() >= MAX_REPOS {
            break;
        }
        if dir.join(".git").exists() {
            repos.push(dir.to_string_lossy().into_owned());
            continue;
        }
        if depth >= MAX_DEPTH {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_dir() {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || SKIP.contains(&name.as_ref()) {
                continue;
            }
            queue.push_back((entry.path(), depth + 1));
        }
    }
    repos.sort_by_key(|p| p.to_lowercase());
    repos.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    repos
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_repos_without_descending_into_them_or_skipped_dirs() {
        let root = tempfile::tempdir().unwrap();
        let mk = |p: &str| fs::create_dir_all(root.path().join(p)).unwrap();
        mk("alpha/.git");
        mk("alpha/nested/.git");
        mk("group/beta/.git");
        mk("node_modules/dep/.git");
        mk(".hidden/gamma/.git");
        mk("plain/folder");

        let found = discover_repos(&[root.path().to_path_buf()]);
        let names: Vec<_> = found
            .iter()
            .map(|p| Path::new(p).strip_prefix(root.path()).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(names, vec!["alpha", "group/beta"]);
    }
}
