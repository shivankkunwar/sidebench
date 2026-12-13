# Sidebench Benchmarks (OODA Ledger)

Every performance claim is measured on a pinned commit using `pnpm verify` (`scripts/verify-app.mjs`) and recorded here with the full process-tree RSS breakdown.

## Targets

| Metric | Target | Notes |
|---|---|---|
| Cold start to first paint | `< 300 ms` | Process launch to `sidebench:first-paint` mark |
| Idle total RSS (process tree) | `< 120 MB` | Main binary + all WebView helpers |
| Space switch / room toggle (`Ctrl+\``) | `< 16 ms` | Single 60 Hz frame, zero unmount |
| Keystroke to screen (p99) | `< 10 ms` | Terminal and editor app-side latency |
| Watcher event to Changes update | `< 150 ms` | Batched `git status --porcelain=v2 -z` |
| Orphan processes after close | `0` | Asserted automatically by `pnpm verify` |

## Environment

- OS: Windows 11 (`win32 10.0.26300`, `x64`)
- Toolchain: `rustc 1.98.1`, `node v22.17.0`, `pnpm 10.33.2`, `git 2.50.0`

## Ledger

| Date | Build | Metric | Value | Breakdown / Notes |
|---|---|---|---|---|
| 2026-12-13 | `pnpm build:release` | Binary size (`sidebench.exe`) | `12.83 MB` | Embedded `dist/` + Rust core + Tauri 2.13 |
| 2026-12-13 | `pnpm verify` | Wall launch -> `boot_ready` | `698 ms` | WebView first paint `171.8 ms` |
| 2026-12-13 | `pnpm verify` | Wall launch -> `pty_first_byte` | `812 ms` | Live PowerShell ConPTY + WebGL active |
| 2026-12-13 | `pnpm verify` | Process-tree RSS (9 procs) | `497.8 MB` | `sidebench.exe` `43.7 MB`, `msedgewebview2.exe` `375.4 MB`, `powershell.exe` `70.5 MB`, `conhost.exe` `8.2 MB` |
| 2026-12-13 | `pnpm verify` | JS runtime errors / Orphans on close | `0` / `0` | Verified live via `SIDEBENCH_METRICS_FILE` |

## Next OODA Hill-Climb Targets (Observed Above)

1. Lazy-load `CodeMirror 6` and `@codemirror/language-data` (currently bundled in the `971 kB` main chunk parsed at Run-room startup).
2. Defer `tree_files` walk until Explorer or Quick Open is opened (currently triggered on boot even when the default Space is `$HOME`).
3. Measure WebView2 RSS with xterm DOM renderer vs WebGL renderer to quantify GPU process memory cost.
