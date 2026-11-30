//! Workspace file listing (.gitignore-aware) and fast literal workspace search.
use std::fs;
use std::path::Path;

use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Serialize;

const MAX_FILES: usize = 50_000;
const MAX_SEARCH_FILE_BYTES: u64 = 1_500_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub line: usize,
    pub col: usize,
    pub preview: String,
}

/// Lists all non-ignored relative file paths in `root` using ripgrep's `ignore` walker.
pub fn list_files(root: &str) -> Result<Vec<String>, String> {
    let base = Path::new(root);
    if !base.is_dir() {
        return Err(format!("not a directory: {root}"));
    }

    let mut files = Vec::new();
    let walker = WalkBuilder::new(base)
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build();

    // shortcut: cap at 50k files, upgrade to streaming index for huge monorepos
    for entry in walker.flatten() {
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            if let Ok(rel) = entry.path().strip_prefix(base) {
                files.push(rel.to_string_lossy().replace('\\', "/"));
                if files.len() >= MAX_FILES {
                    break;
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

/// Case-insensitive literal search across non-ignored UTF-8 files.
pub fn search(root: &str, query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let base = Path::new(root);
    if !base.is_dir() {
        return Ok(Vec::new());
    }

    let re = RegexBuilder::new(&regex::escape(trimmed))
        .case_insensitive(true)
        .build()
        .map_err(|e| format!("invalid search query: {e}"))?;

    let cap = limit.clamp(1, 500);
    let mut hits = Vec::new();
    let walker = WalkBuilder::new(base)
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build();

    for entry in walker.flatten() {
        if hits.len() >= cap {
            break;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        // Skip binary files quickly.
        if bytes.iter().take(4096).any(|&b| b == 0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if !re.is_match(text) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(base) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");

        for (idx, line) in text.lines().enumerate() {
            if let Some(m) = re.find(line) {
                hits.push(SearchHit {
                    path: rel_str.clone(),
                    line: idx + 1,
                    col: m.start() + 1,
                    preview: line.trim().chars().take(160).collect(),
                });
                if hits.len() >= cap {
                    break;
                }
            }
        }
    }

    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_and_search_respect_gitignore() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        fs::write(root.join("ignored.txt"), "needle hidden\n").unwrap();
        fs::write(root.join("src.ts"), "export const NEEDLE = 42;\n").unwrap();

        let files = list_files(root.to_str().unwrap()).unwrap();
        assert!(files.contains(&"src.ts".to_string()));
        assert!(!files.contains(&"ignored.txt".to_string()));

        let hits = search(root.to_str().unwrap(), "needle", 20).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src.ts");
        assert_eq!(hits[0].line, 1);
    }
}
