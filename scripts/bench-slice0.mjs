import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const binaryName = process.platform === "win32" ? "sidebench.exe" : "sidebench";
const binaryPath = path.resolve("target", "release", binaryName);

if (!fs.existsSync(binaryPath)) {
  console.error(`Missing release binary at ${binaryPath}. Run: cargo build --release`);
  process.exit(1);
}

function getTreeRssBytesWindows(rootPid) {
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
    $matched = $procs | Where-Object { $set.Contains([int]$_.ProcessId) }
    $sum = ($matched | Measure-Object -Property WorkingSetSize -Sum).Sum
    [PSCustomObject]@{ count = @($matched).Count; bytes = [int64]$sum; names = ($matched | ForEach-Object { $_.Name }) -join "," } | ConvertTo-Json -Compress
  `;
  const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" }).trim();
  return JSON.parse(out);
}

function getTreeRssBytesPosix(rootPid) {
  const out = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" });
  const rows = out
    .trim()
    .split("\n")
    .map((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      return m ? { pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), name: m[4] } : null;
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
  const matched = rows.filter((r) => set.has(r.pid));
  const bytes = matched.reduce((acc, r) => acc + r.rssKb * 1024, 0);
  return { count: matched.length, bytes, names: matched.map((r) => r.name).join(",") };
}

const settleMs = Number(process.argv[2] || 4000);
const child = spawn(binaryPath, [], { stdio: "ignore" });
const startedAt = Date.now();

setTimeout(() => {
  try {
    const snap =
      process.platform === "win32"
        ? getTreeRssBytesWindows(child.pid)
        : getTreeRssBytesPosix(child.pid);
    const mb = (snap.bytes / (1024 * 1024)).toFixed(1);
    console.log(
      JSON.stringify(
        {
          os: `${os.platform()} ${os.release()}`,
          arch: os.arch(),
          settleMs: Date.now() - startedAt,
          processCount: snap.count,
          totalRssMb: Number(mb),
          processes: snap.names,
        },
        null,
        2
      )
    );
  } finally {
    child.kill();
  }
}, settleMs);
