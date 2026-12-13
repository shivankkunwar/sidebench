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

const metricsFile = path.join(os.tmpdir(), `sidebench-metrics-${Date.now()}.jsonl`);
if (fs.existsSync(metricsFile)) fs.unlinkSync(metricsFile);

function readMetrics() {
  if (!fs.existsSync(metricsFile)) return [];
  return fs
    .readFileSync(metricsFile, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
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

const startedAt = Date.now();
const child = spawn(binaryPath, [], {
  stdio: "ignore",
  env: { ...process.env, SIDEBENCH_METRICS_FILE: metricsFile },
});

const timeoutMs = 12000;
const poll = setInterval(() => {
  const events = readMetrics();
  const hasBoot = events.some((e) => e.event === "boot_ready");
  const hasPty = events.some((e) => e.event === "pty_first_byte");
  const elapsed = Date.now() - startedAt;

  if ((hasBoot && hasPty && elapsed >= 2500) || elapsed >= timeoutMs) {
    clearInterval(poll);
    const tree = listTree(child.pid);
    const byName = {};
    let totalRssMb = 0;
    for (const p of tree) {
      totalRssMb += p.rssMb;
      byName[p.name] = Number(((byName[p.name] ?? 0) + p.rssMb).toFixed(1));
    }

    child.kill();

    setTimeout(() => {
      const orphans = listTree(child.pid).filter((p) => p.pid !== child.pid);
      const jsErrors = events.filter((e) => e.event === "js_error");
      const firstPaint = events.find((e) => e.event === "first_paint");
      const boot = events.find((e) => e.event === "boot_ready");
      const pty = events.find((e) => e.event === "pty_first_byte");
      const gitRefresh = events.find((e) => e.event === "git_refresh");
      const binaryMb = Number((fs.statSync(binaryPath).size / (1024 * 1024)).toFixed(2));

      const report = {
        ok: hasBoot && hasPty && jsErrors.length === 0 && orphans.length === 0,
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        binaryMb,
        wallBootToReadyMs: boot ? boot.tsMs - startedAt : null,
        wallBootToPtyMs: pty ? pty.tsMs - startedAt : null,
        webviewFirstPaintMs: firstPaint?.payload?.ms ?? null,
        ptyWebglActive: pty?.payload?.webgl ?? null,
        gitRefreshMs: gitRefresh?.payload?.ms ?? null,
        processCount: tree.length,
        totalRssMb: Number(totalRssMb.toFixed(1)),
        rssByProcessNameMb: byName,
        orphanCountAfterClose: orphans.length,
        jsErrors,
      };

      console.log(JSON.stringify(report, null, 2));
      try {
        fs.unlinkSync(metricsFile);
      } catch {}
      process.exit(report.ok ? 0 : 1);
    }, 800);
  }
}, 250);
