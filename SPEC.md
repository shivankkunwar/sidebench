# Sidebench Specification

Sidebench combines multi-project split terminals for CLI AI agents with a fast file explorer, editable side-by-side diff, and git commit workbench in one minimal desktop app.

## Product Contract

- **Layout:** Two Rooms per Space (`Run` and `Review`), switched with `Mod+\`` in `0 ms` (both rooms stay mounted; never unmount).
- **Spaces rail:** Fixed on the far left in both rooms. Shows project name, git branch, active port pill, dirty count, and agent state (`idle`, `working`, `waiting`).
- **Run room:** Binary split terminal grid (`Mod+D` right, `Mod+Shift+D` bottom) running CLI agents, dev servers, and tests.
- **Review room:** Left sidebar (`Changes` + `Graph`, or `Explorer` tab), main pane with VS Code-style preview/pinned tabs, and a collapsible `Mod+J` quick-shell drawer at the bottom.
- **Editing boundary (permanent):** Syntax in, semantics out. Files from Explorer open editable. Files from Changes open side-by-side (`HEAD` read-only left, Working Tree editable right). Atomic save preserves BOM and line endings, then runs the project's own formatter (`biome`, `prettier`, `rustfmt`, `gofmt`) as a diff. No LSP, no debugger, no extension host.
- **Git V1 scope:** Stage/unstage by file and by hunk, commit with message, read-only Git Graph with branch pills, switch/create branch, fetch, pull, push.
- **Close and reopen:** Closing Sidebench kills every child process and descendant with zero orphans. Reopening restores Spaces, split layouts, working directories, `claude --continue` panes, and explicitly pinned dev servers.
- **Visual design:** Pure OLED Monochrome + High-Contrast Ink in OKLCH. Color is earned strictly by diff additions/deletions, agent status, and active ports. `0 ms` on 100+/day actions; `150–220 ms` ease-out only on drawers and popovers.

## Architecture (Deep Modules)

`crates/sidebench-core` is a pure UI-agnostic Rust library. It never imports Tauri. `src-tauri` is a thin adapter that maps IPC calls to core operations.

1. **`layout`** (Slice 0): Pure data model and reducer for Spaces, rooms, binary split trees, tabs, and restore policy.
2. **`session`** (Slices 1–2): Cross-platform PTY host (`portable-pty`), bundled Windows `conpty.dll`/`OpenConsole.exe`, kill-on-close OS adapter (Windows Job Object, Linux `PR_SET_PDEATHSIG` + `killpg`, macOS `killpg` + `kqueue`), port discovery, agent-state detection, raw binary backpressure.
3. **`repo`** (Slices 4, 6): Batched shell-out `git` (`status --porcelain=v2 -z --branch`, `apply --cached`, `log -z`), lock retry, dirty-ancestor bubbling, commit graph lane layout.
4. **`diff`** (Slice 4): Pure diff engine (`imara-diff`) with intraline change ranges.
5. **`document`** (Slice 4): Disk truth, encoding/BOM/EOL preservation, atomic writes (`ReplaceFileW` / POSIX `rename`), mtime+hash external-change reconciliation, project formatter runner.
6. **`tree`** (Slice 5): Bounded parallel workspace walk (`ignore`), live file watcher (`notify`), fuzzy open (`nucleo`), workspace search (`grep-searcher`).

## Frontend Stack

- Plain Vue 3 + Vite + TypeScript (no Nuxt).
- Imperative widget islands (`xterm.js` + WebGL pool with DOM/Canvas fallback; `CodeMirror 6` + `@codemirror/merge`) kept outside Vue reactivity via `markRaw` and `shallowRef`.
- Active WebGL contexts attached only to visible terminals to stay under the ~16-context browser limit.

## Build Slices

| Slice | Goal | Gate |
|---|---|---|
| 0 | Workspace scaffold, `sidebench-core` types + `layout`, Tauri + Vue OLED shell, 3-OS CI, benchmark harness | `cargo test`, `pnpm build`, Slice 0 cold start + RSS logged |
| 1 | Live PTY pane running `claude` via raw binary Tauri Channel | Keystroke p99, 50 MB throughput, dropped frames logged |
| 2 | Cross-platform kill-on-close OS adapter | CI asserts 0 orphan processes and 0 open ports after exit |
| 3 | Binary splits (`Mod+D`/`Mod+Shift+D`), Spaces rail, waiting dots, `Mod+\`` toggle | Space/room switch `< 16 ms`, RSS per pane logged |
| 4 | Review room: Changes, editable CM6 side-by-side diff, atomic save + formatter, file/hunk staging, commit | 5k-line diff first paint, external-edit conflict test |
| 5 | Explorer, preview/pinned tabs, `Mod+P` fuzzy open, `Mod+F`, `Mod+Shift+F` search | 100k-file fuzzy latency logged |
| 6 | Read-only Git Graph (virtualized + Canvas lanes), branch switch/create, fetch/pull/push | 10k-commit scroll at 60 fps |
| 7 | Session restore (`claude --continue` + pinned dev servers) | Restore-to-interactive latency logged |
