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
| 2026-12-14 | `pnpm build:release` | Startup JS chunk / Binary size | `500.6 kB` (`139.4 kB` gz) / `12.79 MB` | Lazy-loaded `ReviewRoom` (`492 kB`) + idle prefetch (down from `971.8 kB`) |
| 2026-12-14 | `pnpm verify` | 50 rapid room toggles (CDP) | `p50 6.9 ms` / `p95 7.6 ms` / `0` `pty_resize` | Zero-reflow compact Spaces rail (`54px`) + instant room switch |
| 2026-12-14 | `pnpm verify` | Process-tree RSS & Host binary | `488.0 MB` total / `sidebench.exe` `28.8 MB` | `0` eager `tree_files` walk on boot/save; `24/24` live CDP checks passing |

## Next OODA Hill-Climb Targets (Observed Above)

1. Measure WebView2 RSS with xterm DOM renderer vs WebGL renderer to quantify GPU process memory cost (`msedgewebview2.exe` is `366.3 MB`).
2. Benchmark multi-space 5-minute soak (8 spaces × 4 panes) RSS stability after the 10s hidden WebGL disposal TTL.
