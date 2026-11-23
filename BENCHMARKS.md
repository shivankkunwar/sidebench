# Sidebench Benchmarks (OODA Ledger)

Every performance claim is measured on a pinned commit and recorded here. Never report a number without machine spec, OS build, and process-tree scope (including all WebView helper processes).

## Targets

| Metric | Target | Notes |
|---|---|---|
| Cold start to first paint | `< 300 ms` | Process launch to `sidebench:first-paint` mark |
| Idle total RSS (process tree) | `< 120 MB` | Main binary + all WebView2 / WKWebView / WebKitGTK helpers |
| Space switch / room toggle (`Mod+\``) | `< 16 ms` | Single 60 Hz frame, zero unmount |
| Keystroke to screen (p99) | `< 10 ms` | Terminal and editor app-side latency |
| Watcher event to Changes update | `< 150 ms` | Batched `git status --porcelain=v2 -z` |
| Idle CPU / wakeups | `0.0%` / `~0` | Event-driven only, zero polling loops |
| Orphan processes after close | `0` | Asserted in CI across Windows, macOS, Linux |

## Environment

- Machine: _recorded on first Slice 0 run_
- OS / Defender / Dev Drive: _recorded on first Slice 0 run_

## Ledger

| Date | Slice | Commit | Metric | Value | Notes |
|---|---|---|---|---|---|
| _pending_ | Slice 0 | — | Cold start / Idle tree RSS | _pending_ | First baseline run after Slice 0 build |
