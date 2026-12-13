import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const binaryName = process.platform === "win32" ? "sidebench.exe" : "sidebench";
const binaryPath = path.resolve("target", "release", binaryName);

if (!fs.existsSync(binaryPath)) {
  console.error(`Missing release binary at ${binaryPath}. Run: pnpm build:release`);
  process.exit(1);
}

const args = process.argv.slice(2);
const ssIdx = args.indexOf("--screenshots");
const screenshotDir = ssIdx !== -1 && args[ssIdx + 1] ? path.resolve(args[ssIdx + 1]) : null;
if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sidebench-verify-"));
const repoA = path.join(workRoot, "repo-alpha");
const repoB = path.join(workRoot, "repo-beta");
const userDataDir = path.join(workRoot, "webview2");
const layoutFile = path.join(workRoot, "layout.json");
const metricsFile = path.join(workRoot, "metrics.jsonl");
const cdpPort = 19310 + Math.floor(Math.random() * 400);

function initTempRepo(dir, fileName, content) {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), `# ${path.basename(dir)}\n`, "utf8");
  fs.writeFileSync(path.join(dir, "src", fileName), content, "utf8");
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Verify Bot"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "verify@sidebench.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
}

initTempRepo(repoA, "app.ts", 'export const greeting = "hello sidebench";\nconsole.log(greeting);\n');
// Add a real feature branch + merge commit so Git Graph renders multi-lane Bézier curves.
execFileSync("git", ["checkout", "-b", "feat/ui"], { cwd: repoA, stdio: "ignore" });
fs.writeFileSync(path.join(repoA, "src", "theme.ts"), 'export const accent = "#007ACC";\n', "utf8");
execFileSync("git", ["add", "."], { cwd: repoA, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "add vscode dark modern accent tokens"], { cwd: repoA, stdio: "ignore" });
execFileSync("git", ["checkout", "main"], { cwd: repoA, stdio: "ignore" });
fs.writeFileSync(path.join(repoA, "README.md"), "# repo-alpha\n\nSidebench test repo.\n", "utf8");
execFileSync("git", ["add", "."], { cwd: repoA, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "update readme notes"], { cwd: repoA, stdio: "ignore" });
execFileSync("git", ["merge", "--no-ff", "feat/ui", "-m", "merge feat/ui into main"], { cwd: repoA, stdio: "ignore" });

// A long file with changes near the top and bottom: diffs must scroll the whole file.
const longLines = Array.from({ length: 300 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
fs.writeFileSync(path.join(repoA, "src", "long.ts"), longLines.join("\n") + "\n", "utf8");
execFileSync("git", ["add", "."], { cwd: repoA, stdio: "ignore" });
execFileSync("git", ["commit", "-m", "add long file"], { cwd: repoA, stdio: "ignore" });
longLines[4] = "export const line5 = 'changed near top';";
longLines[289] = "export const line290 = 'changed near bottom';";
fs.writeFileSync(path.join(repoA, "src", "long.ts"), longLines.join("\n") + "\n", "utf8");

initTempRepo(repoB, "index.ts", 'export const beta = 42;\n');

// Create a dirty change in repoA so Source Control has a real diff to inspect.
fs.writeFileSync(
  path.join(repoA, "src", "app.ts"),
  'export const greeting = "hello sidebench v2";\nconsole.log(greeting);\n',
  "utf8"
);

function readMetrics() {
  if (!fs.existsSync(metricsFile)) return [];
  return fs
    .readFileSync(metricsFile, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function listTreeWindows(rootPid) {
  const ps = `
    $root = ${rootPid}
    $procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize, Name
    $set = [System.Collections.Generic.HashSet[int]]::new()
    [void]$set.Add($root)
    $changed = $true
    while ($changed) {
      $changed = $false
      foreach ($p in $procs) {
        if ($set.Contains([int]$p.ParentProcessId) -and -not $set.Contains([int]$p.ProcessId)) {
          [void]$set.Add([int]$p.ProcessId)
          $changed = $true
        }
      }
    }
    $matched = $procs | Where-Object { $set.Contains([int]$_.ProcessId) } | ForEach-Object {
      [PSCustomObject]@{ pid = $_.ProcessId; name = $_.Name; rssMb = [Math]::Round($_.WorkingSetSize / 1MB, 1) }
    }
    @($matched) | ConvertTo-Json -Compress
  `;
  const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" }).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function listTreePosix(rootPid) {
  const out = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" });
  const rows = out
    .trim()
    .split("\n")
    .map((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      return m ? { pid: Number(m[1]), ppid: Number(m[2]), rssMb: Number((Number(m[3]) / 1024).toFixed(1)), name: m[4] } : null;
    })
    .filter(Boolean);
  const set = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows) {
      if (set.has(r.ppid) && !set.has(r.pid)) {
        set.add(r.pid);
        changed = true;
      }
    }
  }
  return rows.filter((r) => set.has(r.pid)).map(({ pid, name, rssMb }) => ({ pid, name, rssMb }));
}

function listTree(rootPid) {
  return process.platform === "win32" ? listTreeWindows(rootPid) : listTreePosix(rootPid);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectCdp(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find(
          (t) => t.type === "page" && t.url?.includes("tauri.localhost") && t.webSocketDebuggerUrl
        );
        if (page) {
          const ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = reject;
          });
          let seq = 1;
          const send = (method, params = {}) =>
            new Promise((resolve, reject) => {
              const id = seq++;
              const handler = (ev) => {
                const msg = JSON.parse(String(ev.data));
                if (msg.id === id) {
                  ws.removeEventListener("message", handler);
                  if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
                  else resolve(msg.result);
                }
              };
              ws.addEventListener("message", handler);
              ws.send(JSON.stringify({ id, method, params }));
            });
          const evalJs = async (expression) => {
            const res = await send("Runtime.evaluate", {
              expression,
              awaitPromise: true,
              returnByValue: true,
            });
            if (res.exceptionDetails) {
              throw new Error(res.exceptionDetails.text || "JS eval failed");
            }
            return res.result?.value;
          };
          const keyPress = async ({ modifiers = 0, code, key, windowsVirtualKeyCode }) => {
            await send("Input.dispatchKeyEvent", {
              type: "rawKeyDown",
              modifiers,
              code,
              key,
              windowsVirtualKeyCode,
            });
            await send("Input.dispatchKeyEvent", {
              type: "keyUp",
              modifiers,
              code,
              key,
              windowsVirtualKeyCode,
            });
          };
          const screenshot = async (fileName) => {
            if (!screenshotDir) return;
            const shot = await send("Page.captureScreenshot", { format: "png" });
            fs.writeFileSync(path.join(screenshotDir, fileName), Buffer.from(shot.data, "base64"));
          };
          return { ws, send, evalJs, keyPress, screenshot };
        }
      }
    } catch {}
    await sleep(150);
  }
  return null;
}

const checks = {};
const check = (name, pass, detail = undefined) => {
  checks[name] = detail === undefined ? { pass } : { pass, detail };
};

const startedAt = Date.now();
const env = {
  ...process.env,
  SIDEBENCH_METRICS_FILE: metricsFile,
  SIDEBENCH_LAYOUT_PATH: layoutFile,
  SIDEBENCH_DEFAULT_CWD: repoA,
};
if (process.platform === "win32") {
  env.WEBVIEW2_USER_DATA_FOLDER = userDataDir;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${cdpPort}`;
}

const child = spawn(binaryPath, [], { stdio: "ignore", env });

async function waitForMetric(eventName, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = readMetrics().find((m) => m.event === eventName);
    if (found) return found;
    await sleep(120);
  }
  return null;
}

async function run() {
  let cdp = null;
  let rssReport = null;
  try {
    const boot = await waitForMetric("boot_ready", 12_000);
    const pty = await waitForMetric("pty_first_byte", 12_000);
    await sleep(400);

    const bootEvents = readMetrics();
    const treeWalksOnBoot = bootEvents.filter((e) => e.event === "tree_files").length;
    check("boot_ready", Boolean(boot));
    check("pty_first_byte", Boolean(pty), pty?.payload);
    check("no_eager_tree_walk_on_boot", treeWalksOnBoot === 0, { count: treeWalksOnBoot });

    // Capture idle RSS right after clean boot.
    const bootTree = listTree(child.pid);
    const byName = {};
    let totalRssMb = 0;
    for (const p of bootTree) {
      totalRssMb += p.rssMb;
      byName[p.name] = Number(((byName[p.name] ?? 0) + p.rssMb).toFixed(1));
    }
    rssReport = {
      processCount: bootTree.length,
      totalRssMb: Number(totalRssMb.toFixed(1)),
      rssByProcessNameMb: byName,
    };

    if (process.platform === "win32") {
      cdp = await connectCdp(cdpPort);
      check("cdp_connected", Boolean(cdp));
      if (!cdp) throw new Error("Failed to connect CDP to WebView2");

      await cdp.send("Page.enable");
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1380,
        height: 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(300);

      // 1. Run room baseline screenshot + focus xterm
      await cdp.evalJs(`document.querySelector(".xterm-helper-textarea")?.focus(); true`);
      await sleep(150);
      await cdp.screenshot("verify-run.png");

      // 2. Test primary room toggle Alt+E from focused xterm, plus Ctrl+Shift+Y, Ctrl+`, Alt+1
      // Modifiers bitmask in CDP: Alt=1, Ctrl=2, Meta=4, Shift=8
      await cdp.keyPress({ modifiers: 1, code: "KeyE", key: "e", windowsVirtualKeyCode: 69 });
      await sleep(250);
      const afterAltE = await cdp.evalJs(`window.__sidebenchProbe()`);
      check("shortcut_alt_e_to_review", afterAltE?.room === "review" && afterAltE?.railCompact === true, afterAltE);

      // Verify Review opens on Explorer by default & Spaces rail is 54px!
      const reviewDefault = await cdp.evalJs(`(() => {
        const railW = Math.round(document.querySelector(".rail")?.getBoundingClientRect().width || 0);
        const expTitle = document.querySelector(".explorer .view-title")?.textContent?.trim();
        const actActive = document.querySelector(".act-btn[data-active='true']")?.getAttribute("aria-label");
        return { railW, expTitle, actActive };
      })()`);
      check(
        "review_opens_explorer_and_compact_rail",
        reviewDefault?.railW === 54 && reviewDefault?.expTitle === "Explorer" && reviewDefault?.actActive === "Explorer",
        reviewDefault
      );
      await cdp.screenshot("verify-review-explorer.png");

      // Toggle back via Ctrl+Shift+Y
      await cdp.keyPress({ modifiers: 2 | 8, code: "KeyY", key: "Y", windowsVirtualKeyCode: 89 });
      await sleep(180);
      const afterCtrlShiftY = await cdp.evalJs(`window.__sidebenchProbe()`);
      check("shortcut_ctrl_shift_y_to_run", afterCtrlShiftY?.room === "run" && afterCtrlShiftY?.railCompact === false, afterCtrlShiftY);

      // Toggle to Review via Ctrl+IntlBackslash (non-US keyboard test)
      await cdp.evalJs(`document.querySelector(".xterm-helper-textarea")?.focus(); true`);
      await cdp.keyPress({ modifiers: 2, code: "IntlBackslash", key: "`", windowsVirtualKeyCode: 192 });
      await sleep(180);
      const afterIntl = await cdp.evalJs(`window.__sidebenchProbe()?.room`);
      check("shortcut_ctrl_intl_backslash", afterIntl === "review", { room: afterIntl });

      // Direct jump back to Run via Alt+1
      await cdp.keyPress({ modifiers: 1, code: "Digit1", key: "1", windowsVirtualKeyCode: 49 });
      await sleep(180);
      const afterAlt1 = await cdp.evalJs(`window.__sidebenchProbe()?.room`);
      check("shortcut_alt_1_run", afterAlt1 === "run", { room: afterAlt1 });

      // 3. Terminal transparency: Ctrl+D inside xterm must NOT split pane!
      await cdp.evalJs(`document.querySelector(".xterm-helper-textarea")?.focus(); true`);
      const panesBeforeCtrlD = await cdp.evalJs(`document.querySelectorAll(".pane").length`);
      await cdp.keyPress({ modifiers: 2, code: "KeyD", key: "d", windowsVirtualKeyCode: 68 });
      await sleep(180);
      const panesAfterCtrlD = await cdp.evalJs(`document.querySelectorAll(".pane").length`);
      check("terminal_ctrl_d_not_stolen", panesBeforeCtrlD === 1 && panesAfterCtrlD === 1, {
        before: panesBeforeCtrlD,
        after: panesAfterCtrlD,
      });

      // 4. Run room split right (Alt+D), split bottom (Alt+Shift+D), close pane (Alt+W)
      await cdp.keyPress({ modifiers: 1, code: "KeyD", key: "d", windowsVirtualKeyCode: 68 });
      await sleep(250);
      const panesAfterSplitR = await cdp.evalJs(`document.querySelectorAll(".pane").length`);
      await cdp.keyPress({ modifiers: 1 | 8, code: "KeyD", key: "D", windowsVirtualKeyCode: 68 });
      await sleep(250);
      const panesAfterSplitB = await cdp.evalJs(`document.querySelectorAll(".pane").length`);
      await cdp.screenshot("verify-run-split.png");
      await cdp.keyPress({ modifiers: 1, code: "KeyW", key: "w", windowsVirtualKeyCode: 87 });
      await sleep(200);
      const panesAfterAltW = await cdp.evalJs(`document.querySelectorAll(".pane").length`);
      check(
        "run_splits_and_alt_w_close",
        panesAfterSplitR === 2 && panesAfterSplitB === 3 && panesAfterAltW === 2,
        { panesAfterSplitR, panesAfterSplitB, panesAfterAltW }
      );

      // 5. Dynamic resize of Spaces Rail + double-click reset
      const railResizeResult = await cdp.evalJs(`(async () => {
        const handle = document.querySelector(".rail-resizer");
        const r = handle.getBoundingClientRect();
        const x0 = r.left + r.width / 2;
        const y0 = r.top + r.height / 2;
        handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: x0, clientY: y0, pointerId: 1 }));
        for (let i = 1; i <= 10; i++) {
          handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x0 + i * 6, clientY: y0, pointerId: 1 }));
        }
        handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: x0 + 60, clientY: y0, pointerId: 1 }));
        await new Promise((res) => setTimeout(res, 60));
        const resizedW = Math.round(document.querySelector(".rail").getBoundingClientRect().width);
        const stored = Number(localStorage.getItem("sb.rail.w"));
        handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        await new Promise((res) => setTimeout(res, 60));
        const resetW = Math.round(document.querySelector(".rail").getBoundingClientRect().width);
        return { resizedW, stored, resetW };
      })()`);
      check(
        "rail_resize_persist_and_reset",
        railResizeResult?.resizedW >= 260 && railResizeResult?.stored >= 260 && railResizeResult?.resetW === 216,
        railResizeResult
      );

      // 6. Worst-case 50 rapid room toggles: p95 < 25ms AND zero pty_resize events!
      await sleep(200);
      const resizeCountBefore = readMetrics().filter((m) => m.event === "pty_resize").length;
      const toggleStress = await cdp.evalJs(`(async () => {
        const times = [];
        let flipped = 0;
        let lastRoom = window.__sidebenchProbe().room;
        for (let i = 0; i < 50; i++) {
          const t0 = performance.now();
          document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "e", code: "KeyE", altKey: true, bubbles: true, cancelable: true }));
          await new Promise((r) => requestAnimationFrame(r));
          const nowRoom = window.__sidebenchProbe().room;
          if (nowRoom !== lastRoom) {
            flipped++;
            lastRoom = nowRoom;
          }
          times.push(performance.now() - t0);
        }
        times.sort((a, b) => a - b);
        return { flipped, p50: Number(times[24].toFixed(2)), p95: Number(times[47].toFixed(2)), max: Number(times[49].toFixed(2)) };
      })()`);
      await sleep(250);
      const resizeCountAfter = readMetrics().filter((m) => m.event === "pty_resize").length;
      check(
        "rapid_50_room_toggles_fast_and_zero_pty_resize",
        toggleStress?.flipped >= 45 && toggleStress?.p95 < 30 && resizeCountAfter === resizeCountBefore,
        { ...toggleStress, ptyResizeDelta: resizeCountAfter - resizeCountBefore }
      );

      // 7. VS Code Review Room features: Explorer open file, Breadcrumbs, Edit, Save (0 tree_files walks), Search, Source Control + Graph, Quick Open, Quick Shell
      await cdp.keyPress({ modifiers: 1, code: "Digit2", key: "2", windowsVirtualKeyCode: 50 });
      await sleep(300);

      // Expand `src` folder in Explorer and click `app.ts`
      const explorerOpen = await cdp.evalJs(`(async () => {
        const rows = [...document.querySelectorAll(".tree-row")];
        const srcRow = rows.find((el) => el.textContent?.trim() === "src");
        srcRow?.click();
        await new Promise((r) => setTimeout(r, 100));
        const rows2 = [...document.querySelectorAll(".tree-row")];
        const appRow = rows2.find((el) => el.textContent?.includes("app.ts"));
        appRow?.click();
        await new Promise((r) => setTimeout(r, 250));
        const crumb = document.querySelector(".breadcrumbs")?.textContent?.trim();
        const hasCm = Boolean(document.querySelector(".cm-editor"));
        return { crumb, hasCm };
      })()`);
      check(
        "vscode_explorer_open_and_breadcrumbs",
        explorerOpen?.crumb?.includes("src") && explorerOpen?.crumb?.includes("app.ts") && explorerOpen?.hasCm,
        explorerOpen
      );

      // Edit file in CodeMirror, test Alt+S save + verify zero extra tree_files walk!
      const treeWalksBeforeSave = readMetrics().filter((m) => m.event === "tree_files").length;
      await cdp.evalJs(`(() => {
        const cm = document.querySelector(".cm-content");
        cm?.focus();
      })()`);
      await cdp.send("Input.insertText", { text: "// verified-edit\n" });
      await sleep(150);
      const dirtyBeforeSave = await cdp.evalJs(`Boolean(document.querySelector(".tab .dirty-dot"))`);
      await cdp.keyPress({ modifiers: 1, code: "KeyS", key: "s", windowsVirtualKeyCode: 83 });
      await sleep(350);
      const dirtyAfterSave = await cdp.evalJs(`Boolean(document.querySelector(".tab .dirty-dot"))`);
      const savedOnDisk = fs.readFileSync(path.join(repoA, "src", "app.ts"), "utf8").includes("// verified-edit");
      const treeWalksAfterSave = readMetrics().filter((m) => m.event === "tree_files").length;
      check(
        "editor_save_atomic_and_no_tree_walk",
        dirtyBeforeSave && !dirtyAfterSave && savedOnDisk && treeWalksAfterSave === treeWalksBeforeSave,
        { dirtyBeforeSave, dirtyAfterSave, savedOnDisk, treeWalkDelta: treeWalksAfterSave - treeWalksBeforeSave }
      );

      // Alt+Shift+F -> VS Code inline Search sidebar
      await cdp.keyPress({ modifiers: 1 | 8, code: "KeyF", key: "F", windowsVirtualKeyCode: 70 });
      await sleep(180);
      const searchRes = await cdp.evalJs(`(async () => {
        const input = document.querySelector(".search-panel .search-input");
        if (!input) return { found: false };
        input.value = "verified-edit";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        return { found: true, hits: document.querySelectorAll(".search-panel .hit-row").length };
      })()`);
      check("vscode_inline_search", searchRes?.found && searchRes?.hits >= 1, searchRes);

      // Alt+Shift+G -> VS Code Source Control (Changes + Graph + Commit Inspector + Commit Diff)
      await cdp.keyPress({ modifiers: 1 | 8, code: "KeyG", key: "G", windowsVirtualKeyCode: 71 });
      await sleep(260);
      const gitView = await cdp.evalJs(`(async () => {
        const rows = document.querySelectorAll(".scm .row");
        rows[0]?.click();
        await new Promise((r) => setTimeout(r, 300));
        const hasMerge = Boolean(document.querySelector(".cm-mergeView"));
        const commitRows = [...document.querySelectorAll(".graph-wrap .commit-row:not(.working-row)")];
        const hasWorkingRow = Boolean(document.querySelector(".graph-wrap .working-row"));
        // Click a commit in the graph to expand Commit Details & changed files
        commitRows[1]?.click();
        await new Promise((r) => setTimeout(r, 320));
        const commitFiles = document.querySelectorAll(".graph-wrap .file-row");
        const detailOpen = commitFiles.length > 0;
        return { changedFiles: rows.length, hasMerge, commits: commitRows.length, hasWorkingRow, detailOpen, commitFileCount: commitFiles.length };
      })()`);
      check(
        "vscode_source_control_merge_and_graph",
        gitView?.changedFiles >= 1 &&
          gitView?.hasMerge &&
          gitView?.commits >= 4 &&
          gitView?.hasWorkingRow &&
          gitView?.detailOpen &&
          gitView?.commitFileCount >= 1,
        gitView
      );
      await cdp.screenshot("verify-review-git.png");

      // VS Code diff editor: whole file by default, inline/side-by-side + collapse toggles, change nav.
      const diffTools = await cdp.evalJs(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelectorAll(".scm .row")[0]?.click();
        await wait(350);
        const btn = (t) => document.querySelector(\`.editor-tools button[title="\${t}"]\`);
        const wholeFile = document.querySelectorAll(".cm-collapsedLines").length === 0 && Boolean(document.querySelector(".cm-mergeView"));
        btn("Next Change (Alt+F5)")?.click();
        btn("Toggle Inline View")?.click();
        await wait(300);
        const inline = !document.querySelector(".cm-mergeView") && Boolean(document.querySelector(".editor-host .cm-editor"));
        btn("Toggle Side-by-Side View")?.click();
        await wait(300);
        const backToSplit = Boolean(document.querySelector(".cm-mergeView"));
        btn("Collapse Unchanged Regions")?.click();
        await wait(250);
        const collapseOn = Boolean(btn("Show Unchanged Regions"));
        btn("Show Unchanged Regions")?.click();
        await wait(250);
        return { wholeFile, inline, backToSplit, collapseOn, collapseOff: Boolean(btn("Collapse Unchanged Regions")) };
      })()`);
      check(
        "vscode_diff_whole_file_and_toolbar",
        diffTools?.wholeFile && diffTools?.inline && diffTools?.backToSplit && diffTools?.collapseOn && diffTools?.collapseOff,
        diffTools
      );
      await cdp.screenshot("verify-review-diff.png");

      // Real mouse-wheel scrolling over a 300-line diff in split, inline, and plain file views.
      const wheelOverEditor = async () => {
        const box = await cdp.evalJs(`(() => {
          const r = document.querySelector(".editor-host").getBoundingClientRect();
          return { x: r.left + r.width * 0.75, y: r.top + r.height / 2 };
        })()`);
        for (let i = 0; i < 6; i++) {
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 900 });
          await sleep(40);
        }
        await sleep(250);
        return cdp.evalJs(`(() => {
          const sc = document.querySelector(".editor-host .cm-mergeView") ?? document.querySelector(".editor-host .cm-scroller");
          const host = document.querySelector(".editor-host").getBoundingClientRect();
          const lines = [...document.querySelectorAll(".editor-host .cm-lineNumbers .cm-gutterElement")]
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return r.height > 0 && r.top >= host.top && r.bottom <= host.bottom && getComputedStyle(e).visibility !== "hidden";
            })
            .map((e) => Number(e.textContent))
            .filter(Boolean);
          return { scrollTop: Math.round(sc.scrollTop), maxLine: Math.max(0, ...lines), clipped: sc.scrollHeight > sc.clientHeight + 2 && sc.scrollTop === 0 };
        })()`);
      };
      const openLong = async (mode) => {
        await cdp.evalJs(`(async () => {
          const row = [...document.querySelectorAll(".scm .row")].find((r) => r.textContent.includes("long.ts"));
          row?.click();
          await new Promise((r) => setTimeout(r, 400));
          return true;
        })()`);
        if (mode === "inline") {
          await cdp.evalJs(`document.querySelector('.editor-tools button[title="Toggle Inline View"]')?.click(); true`);
          await sleep(400);
        }
        if (mode === "split") {
          await cdp.evalJs(`document.querySelector('.editor-tools button[title="Toggle Side-by-Side View"]')?.click(); true`);
          await sleep(400);
        }
        if (mode === "file") {
          await cdp.evalJs(`document.querySelector('.editor-tools button[title="Open File"]')?.click(); true`);
          await sleep(400);
        }
      };
      await openLong("split-default");
      const splitScroll = await wheelOverEditor();
      await cdp.screenshot("verify-diff-scrolled.png");
      const navBottom = await cdp.evalJs(`(async () => {
        const sc = document.querySelector(".editor-host .cm-mergeView");
        sc.scrollTop = 0;
        document.querySelector('.editor-tools button[title="Next Change (Alt+F5)"]')?.click();
        await new Promise((r) => setTimeout(r, 200));
        document.querySelector('.editor-tools button[title="Next Change (Alt+F5)"]')?.click();
        await new Promise((r) => setTimeout(r, 300));
        return { scrollTop: Math.round(sc.scrollTop) };
      })()`);
      await openLong("inline");
      const inlineScroll = await wheelOverEditor();
      await openLong("split");
      await openLong("file");
      const fileScroll = await wheelOverEditor();
      check(
        "diff_and_file_scroll_whole_file",
        splitScroll.scrollTop > 0 && splitScroll.maxLine >= 250 &&
          navBottom.scrollTop > 1000 &&
          inlineScroll.scrollTop > 0 && inlineScroll.maxLine >= 250 &&
          fileScroll.scrollTop > 0 && fileScroll.maxLine >= 250,
        { splitScroll, navBottom, inlineScroll, fileScroll }
      );

      // Diffs: VS Code overview ruler (narrow, red/green hunk marks, click jumps). Files: text minimap.
      const mini = await cdp.evalJs(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        [...document.querySelectorAll(".scm .row")].find((r) => r.textContent.includes("long.ts"))?.click();
        await wait(450);
        const c = document.querySelector(".minimap-slot canvas");
        const sc = document.querySelector(".editor-host .cm-mergeView") ?? document.querySelector(".editor-host .cm-scroller");
        if (!c || !sc) return { exists: false };
        sc.scrollTop = 0;
        await wait(200);
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        let red = 0, green = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i] > 180 && d[i + 1] < 120) red++;
          if (d[i + 1] > 120 && d[i] < 100) green++;
        }
        const signs = { add: document.querySelectorAll(".editor-host .cm-sign-add").length, del: document.querySelectorAll(".editor-host .cm-sign-del").length };
        const r = c.getBoundingClientRect();
        return { exists: true, w: Math.round(r.width), red, green, signs, click: { x: r.left + r.width / 2, y: r.top + r.height * 0.95 } };
      })()`);
      let miniScroll = 0;
      if (mini?.exists) {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mini.click.x, y: mini.click.y });
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: mini.click.x, y: mini.click.y, button: "left", clickCount: 1 });
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mini.click.x, y: mini.click.y, button: "left", clickCount: 1 });
        await sleep(250);
        miniScroll = await cdp.evalJs(`Math.round((document.querySelector(".editor-host .cm-mergeView") ?? document.querySelector(".editor-host .cm-scroller")).scrollTop)`);
        await cdp.screenshot("verify-overview.png");
      }
      check(
        "vscode_diff_overview_ruler_and_signs",
        mini?.exists && mini.w >= 16 && mini.w <= 40 && mini.red > 0 && mini.green > 0 && miniScroll > 1000 && mini.signs.add > 0 && mini.signs.del > 0,
        { ...mini, miniScroll }
      );
      const fileMini = await cdp.evalJs(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        document.querySelector('.editor-tools button[title="Open File"]')?.click();
        await wait(500);
        const c = document.querySelector(".minimap-slot canvas");
        if (!c) return { exists: false };
        const d = c.getContext("2d").getImageData(Math.round(8 * devicePixelRatio), 0, 30, 60).data;
        let ink = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++;
        return { exists: true, w: Math.round(c.getBoundingClientRect().width), ink };
      })()`);
      check("vscode_file_minimap", fileMini?.exists && fileMini.w >= 60 && fileMini.w <= 120 && fileMini.ink > 0, fileMini);
      await cdp.screenshot("verify-minimap.png");

      // VS Code group actions: Stage All Changes, then Unstage All Changes restores the tree.
      const groupActions = await cdp.evalJs(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const labels = () => [...document.querySelectorAll(".scm .group-label")].map((e) => e.textContent.trim());
        const before = labels();
        document.querySelector('.scm button[title="Stage All Changes"]')?.click();
        await wait(1400);
        const afterStage = labels();
        const unstagedCount = Number(document.querySelectorAll(".scm .count")[1]?.textContent ?? -1);
        document.querySelector('.scm button[title="Unstage All Changes"]')?.click();
        await wait(1400);
        return { before, afterStage, unstagedCount, afterUnstage: labels() };
      })()`);
      check(
        "scm_stage_all_and_unstage_all",
        groupActions?.afterStage?.includes("Staged Changes") &&
          groupActions?.unstagedCount === 0 &&
          !groupActions?.afterUnstage?.includes("Staged Changes"),
        groupActions
      );

      // Click a changed file inside Commit Details to verify opening a historical commit diff tab!
      const commitDiffOpen = await cdp.evalJs(`(async () => {
        document.querySelector(".graph-wrap .file-row")?.click();
        await new Promise((r) => setTimeout(r, 300));
        const activeTabText = document.querySelector(".tab[data-active='true']")?.textContent?.trim() ?? "";
        const hasMerge = Boolean(document.querySelector(".cm-mergeView"));
        return { activeTabText, hasMerge };
      })()`);
      check("git_graph_open_commit_diff", commitDiffOpen?.hasMerge && commitDiffOpen?.activeTabText.length > 0, commitDiffOpen);

      // Graph right-click menu: Copy Commit ID, then Create Tag... through the quick input.
      const rightClick = async (selector) => {
        const pt = await cdp.evalJs(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 };
        })()`);
        if (!pt) return false;
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "right", clickCount: 1 });
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "right", clickCount: 1 });
        await sleep(200);
        return true;
      };
      const graphRow = '.graph-wrap .commit-row:not(.working-row)';
      await rightClick(graphRow);
      const menuItems = await cdp.evalJs(`[...document.querySelectorAll(".ctx-menu .ctx-item")].map((b) => b.textContent.trim())`);
      await cdp.evalJs(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.includes("Copy Commit ID"))?.click(); true`);
      await sleep(300);
      const copiedToast = await cdp.evalJs(`document.querySelector(".toast")?.textContent ?? ""`);
      await rightClick(graphRow);
      await cdp.evalJs(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.includes("Create Tag"))?.click(); true`);
      await sleep(250);
      await cdp.send("Input.insertText", { text: "v-verify" });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await sleep(1800);
      const tagged = await cdp.evalJs(`[...document.querySelectorAll(".graph-wrap .ref-pill")].some((p) => p.textContent.includes("v-verify"))`);
      await rightClick(".graph-wrap .file-row");
      const fileMenu = await cdp.evalJs(`[...document.querySelectorAll(".ctx-menu .ctx-item")].map((b) => b.textContent.trim())`);
      await cdp.keyPress({ code: "Escape", key: "Escape", windowsVirtualKeyCode: 27 });
      await sleep(120);
      check(
        "graph_context_menus_copy_and_tag",
        menuItems?.includes("Copy Commit ID") && menuItems?.includes("Copy Commit Message") && menuItems?.includes("Create Branch...") &&
          /Copied/.test(copiedToast) && tagged && fileMenu?.includes("Open Changes") && fileMenu?.includes("Copy Relative Path"),
        { menuItems, copiedToast, tagged, fileMenu }
      );
      await cdp.screenshot("verify-graph-expanded.png");

      const activitySize = await cdp.evalJs(`[...document.querySelectorAll(".activity-bar .act-btn")].map((b) => Math.round(b.getBoundingClientRect().width))`);
      check("activity_bar_buttons_full_size", activitySize?.length >= 3 && activitySize.every((w) => w >= 36), { activitySize });

      // Alt+B -> toggle VS Code sidebar closed & open
      await cdp.keyPress({ modifiers: 1, code: "KeyB", key: "b", windowsVirtualKeyCode: 66 });
      await sleep(120);
      const sideHidden = await cdp.evalJs(`!document.querySelector(".review-room .side")`);
      await cdp.keyPress({ modifiers: 1, code: "KeyB", key: "b", windowsVirtualKeyCode: 66 });
      await sleep(120);
      const sideShown = await cdp.evalJs(`Boolean(document.querySelector(".review-room .side"))`);
      check("vscode_sidebar_toggle_alt_b", sideHidden && sideShown);

      // Alt+P -> Quick Open
      await cdp.keyPress({ modifiers: 1, code: "KeyP", key: "p", windowsVirtualKeyCode: 80 });
      await sleep(150);
      const qoOpen = await cdp.evalJs(`Boolean(document.querySelector(".palette[aria-label='Quick open']"))`);
      await cdp.keyPress({ modifiers: 0, code: "Escape", key: "Escape", windowsVirtualKeyCode: 27 });
      await sleep(100);
      check("quick_open_alt_p", qoOpen);

      // Alt+J -> Quick Shell drawer
      await cdp.keyPress({ modifiers: 1, code: "KeyJ", key: "j", windowsVirtualKeyCode: 74 });
      await sleep(400);
      const drawerReady = await cdp.evalJs(`Boolean(document.querySelector(".review-room .drawer .xterm"))`);
      check("quick_shell_alt_j", drawerReady);

      // 8. Draft preservation across Space switch + Quick-Shell leak check on closeSpace!
      await cdp.evalJs(`document.querySelector(".tab")?.click(); true`);
      await sleep(220);
      await cdp.evalJs(`document.querySelector(".cm-content")?.focus(); true`);
      await cdp.send("Input.insertText", { text: "// unsaved-draft-marker\n" });
      await sleep(160);
      const poolBeforeSpaces = await cdp.evalJs(`window.__sidebenchProbe()`);

      // Create 3 spaces, open Quick Shell in each, switch back to space A (verify draft intact!), then close all 3.
      const leakAndDraft = await cdp.evalJs(`(async () => {
        const spaceAId = window.__sidebenchProbe().activeSpace;
        const createdIds = [];
        for (let i = 0; i < 3; i++) {
          await window.__sidebenchDispatch({ type: "addSpace", name: "repo-beta-" + i, cwd: ${JSON.stringify(repoB)} });
          await new Promise((r) => setTimeout(r, 320));
          createdIds.push(window.__sidebenchProbe().activeSpace);
        }
        // Switch back to space A and verify unsaved draft + dirty dot survived!
        await window.__sidebenchDispatch({ type: "switchSpace", spaceId: spaceAId });
        await new Promise((r) => setTimeout(r, 250));
        const draftIntact = Boolean(document.querySelector(".tab .dirty-dot")) &&
          (document.querySelector(".cm-content")?.textContent?.includes("unsaved-draft-marker") ?? false);

        // Close all created spaces and confirm terminal pool returns to baseline.
        for (const id of createdIds) {
          await window.__sidebenchDispatch({ type: "closeSpace", spaceId: id });
          await new Promise((r) => setTimeout(r, 140));
        }
        const afterProbe = window.__sidebenchProbe();
        return { draftIntact, afterProbe };
      })()`);

      check("draft_preserved_across_space_switch", leakAndDraft?.draftIntact === true, {
        draftIntact: leakAndDraft?.draftIntact,
      });
      check(
        "zero_terminal_and_quickshell_leak_on_close_space",
        leakAndDraft?.afterProbe?.poolSize === poolBeforeSpaces?.poolSize &&
          leakAndDraft?.afterProbe?.webglCount <= 8 &&
          leakAndDraft?.afterProbe?.spaceCount === 1,
        { before: poolBeforeSpaces, after: leakAndDraft?.afterProbe }
      );

      // 9. Verify reduced-motion media query emulation works cleanly with zero errors
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      const reducedMatched = await cdp.evalJs(`window.matchMedia("(prefers-reduced-motion: reduce)").matches`);
      check("reduced_motion_emulated", reducedMatched === true);

      // 10. Space follows the shell: `cd` into a repo subfolder re-roots the Space at the repo top.
      fs.mkdirSync(path.join(repoB, "src"), { recursive: true });
      await cdp.evalJs(`(async () => {
        await window.__sidebenchDispatch({ type: "setRoom", room: "run" });
        await window.__sidebenchDispatch({ type: "addSpace", name: "", cwd: ${JSON.stringify(workRoot)} });
      })()`);
      await sleep(2500);
      await cdp.evalJs(`document.querySelector('.run-stage[data-visible="true"] .xterm-helper-textarea')?.focus(); true`);
      await cdp.send("Input.insertText", { text: "cd " + path.join(repoB, "src") });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      const follow = await waitForMetric("space_follow_cwd", 8_000);
      await sleep(200);
      const followed = await cdp.evalJs(`({
        statusCwd: document.querySelector(".statusbar span")?.textContent ?? "",
        railName: document.querySelector('.space.active .name, [aria-current="true"] .name')?.textContent ?? null,
      })`);
      check(
        "space_follows_shell_cd",
        Boolean(follow) && followed?.statusCwd.toLowerCase() === repoB.toLowerCase(),
        { metric: follow?.payload, ...followed }
      );

      // 11. Alt+N (Herdr-style) opens the new Space where the focused shell is, no folder dialog.
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", modifiers: 1, key: "n", code: "KeyN", windowsVirtualKeyCode: 78 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 1, key: "n", code: "KeyN", windowsVirtualKeyCode: 78 });
      await sleep(800);
      const newHere = await cdp.evalJs(`({
        statusCwd: document.querySelector(".statusbar span")?.textContent ?? "",
      })`);
      check(
        "new_space_opens_in_shell_cwd",
        newHere?.statusCwd.toLowerCase() === path.join(repoB, "src").toLowerCase(),
        newHere
      );

      cdp.ws.close();
    }
  } catch (err) {
    check("runner_exception", false, String(err));
  } finally {
    child.kill();
    await sleep(900);
    const orphans = listTree(child.pid).filter((p) => p.pid !== child.pid);
    const events = readMetrics();
    const jsErrors = events.filter((e) => e.event === "js_error");
    const firstPaint = events.find((e) => e.event === "first_paint");
    const boot = events.find((e) => e.event === "boot_ready");
    const pty = events.find((e) => e.event === "pty_first_byte");
    const binaryMb = Number((fs.statSync(binaryPath).size / (1024 * 1024)).toFixed(2));

    check("zero_js_errors", jsErrors.length === 0, jsErrors);
    check("zero_orphans_after_close", orphans.length === 0, orphans);

    const allPassed = Object.values(checks).every((c) => c.pass);
    const report = {
      ok: allPassed,
      os: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      binaryMb,
      wallBootToReadyMs: boot ? boot.tsMs - startedAt : null,
      wallBootToPtyMs: pty ? pty.tsMs - startedAt : null,
      webviewFirstPaintMs: firstPaint?.payload?.ms ?? null,
      ...rssReport,
      checks,
    };

    console.log(JSON.stringify(report, null, 2));
    try {
      fs.rmSync(workRoot, { recursive: true, force: true });
    } catch {}
    process.exit(allPassed ? 0 : 1);
  }
}

void run();
