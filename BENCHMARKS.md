# Sidebench Benchmarks (OODA Ledger)

Every performance claim is measured on a pinned commit and recorded here. Always report the full process tree, including WebView helper processes.

## Targets

| Metric | Target | Notes |
|---|---|---|
| Cold start to first paint | `< 300 ms` | Process launch to `sidebench:first-paint` mark |
| Idle total RSS (process tree) | `< 120 MB` | Main binary + all WebView2 / WKWebView / WebKitGTK helpers |
| Space switch / room toggle (`Ctrl+\``) | `< 16 ms` | Single 60 Hz frame, zero unmount |
| Keystroke to screen (p99) | `< 10 ms` | Terminal and editor app-side latency |
| Watcher event to Changes update | `< 150 ms` | Batched `git status --porcelain=v2 -z` |
| Idle CPU / wakeups | `0.0%` / `~0` | Event-driven only, zero polling loops |
| Orphan processes after close | `0` | Win32 Job Object / Unix process group kill |

## Environment

- OS: Windows 11 (`win32 10.0.26300`, `x64`)
- Toolchain: `rustc 1.98.1`, `node v22.17.0`, `pnpm 10.33.2`, `git 2.50.0`

## Ledger

| Date | Wave | Metric | Value | Notes |
|---|---|---|---|---|
| 2026-12-12 | V1 release | Release binary size (`sidebench.exe`) | `12.07 MB` | Embedded Vue 3 + xterm.js + CodeMirror 6 + Rust core |
| 2026-12-12 | V1 release | Frontend main JS bundle (gzip) | `289.77 kB` | CodeMirror languages lazy-chunked on demand; CSS `5.52 kB` gzip |
| 2026-12-12 | V1 release | Idle process-tree RSS (5.3 s after launch, 1 live ConPTY) | `364.1 MB` | 7 procs (`sidebench.exe` + 6 `msedgewebview2.exe` with WebGL active); primary OODA hill-climb target |
| 2026-12-12 | V1 release | Rust core test suite (9 tests incl. real ConPTY & temp git repo) | `1.50 s` | 9 passed, 0 failed |
| 2026-12-12 | V1 release | Orphan processes after close | `0` | Verified via `scripts/bench-slice0.mjs` |
