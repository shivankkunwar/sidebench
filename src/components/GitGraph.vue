<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { BranchInfo, CommitFile, CommitRow, SyncOp } from "../lib/types";

const props = defineProps<{
  cwd: string;
  commits: CommitRow[];
  branches: BranchInfo[];
  currentBranch: string;
  ahead: number;
  behind: number;
  dirtyCount: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  sync: [op: SyncOp];
  switchBranch: [name: string, create: boolean];
  openCommitDiff: [commit: CommitRow, path: string];
  toast: [msg: string];
}>();

const ROW_HEIGHT = 24;
const LANE_STEP = 12;
const LANE_PAD = 10;
const LANE_COLORS = ["#3794FF", "#73C991", "#E2C08D", "#C586C0", "#F14C4C"];

const graphOpen = ref(true);
const filterOpen = ref(false);
const filterQuery = ref("");
const branchMenuOpen = ref(false);
const newBranchName = ref("");

const selectedHash = ref<string | null>(null);
const commitFilesCache = new Map<string, CommitFile[]>();
const selectedFiles = ref<CommitFile[]>([]);
const loadingFiles = ref(false);

const scrollTop = ref(0);
const viewHeight = ref(240);
const listRef = ref<HTMLElement | null>(null);
let resizeObserver: ResizeObserver | null = null;

const filteredCommits = computed(() => {
  const q = filterQuery.value.trim().toLowerCase();
  if (!q) return props.commits;
  return props.commits.filter(
    (c) =>
      c.subject.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.shortHash.toLowerCase().includes(q) ||
      c.refs.some((r) => r.toLowerCase().includes(q))
  );
});

const selectedCommit = computed(
  () => props.commits.find((c) => c.hash === selectedHash.value) ?? null
);

const maxLane = computed(() => {
  let max = 0;
  for (const c of filteredCommits.value) {
    if (c.lane > max) max = c.lane;
    for (const l of c.incomingLanes) if (l > max) max = l;
    for (const l of c.passLanes) if (l > max) max = l;
    for (const l of c.parentLanes) if (l > max) max = l;
  }
  return max;
});

const svgWidth = computed(() => Math.max(36, LANE_PAD * 2 + maxLane.value * LANE_STEP + 6));
const headLane = computed(() => props.commits.find((c) => c.isHead)?.lane ?? 0);

onMounted(() => {
  if (!listRef.value) return;
  viewHeight.value = listRef.value.clientHeight || 240;
  resizeObserver = new ResizeObserver(() => {
    if (listRef.value) viewHeight.value = listRef.value.clientHeight || 240;
  });
  resizeObserver.observe(listRef.value);
});

onUnmounted(() => {
  resizeObserver?.disconnect();
});

watch(
  () => props.cwd,
  () => {
    selectedHash.value = null;
    selectedFiles.value = [];
    commitFilesCache.clear();
  }
);

const visibleWindow = computed(() => {
  const list = filteredCommits.value;
  const start = Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - 4);
  const count = Math.ceil(viewHeight.value / ROW_HEIGHT) + 8;
  const end = Math.min(list.length, start + count);
  return {
    start,
    rows: list.slice(start, end),
    topPad: start * ROW_HEIGHT,
    totalHeight: list.length * ROW_HEIGHT,
  };
});

function onScroll() {
  if (!listRef.value) return;
  scrollTop.value = listRef.value.scrollTop;
  viewHeight.value = listRef.value.clientHeight || 240;
}

function laneX(lane: number) {
  return LANE_PAD + lane * LANE_STEP;
}

function laneColor(lane: number) {
  return LANE_COLORS[lane % LANE_COLORS.length];
}

// Smooth cubic Bézier connector from top (y=0) into commit dot (y=12) or dot (y=12) down to bottom (y=24).
function topCurve(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  if (fromLane === toLane) return `M ${x1} 0 L ${x2} 12`;
  return `M ${x1} 0 C ${x1} 7, ${x2} 5, ${x2} 12`;
}

function bottomCurve(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  if (fromLane === toLane) return `M ${x1} 12 L ${x2} 24`;
  return `M ${x1} 12 C ${x1} 19, ${x2} 17, ${x2} 24`;
}

function refKind(refName: string): "current" | "remote" | "tag" | "local" {
  if (refName === props.currentBranch || refName === "HEAD") return "current";
  if (refName.startsWith("tag:")) return "tag";
  if (refName.includes("/")) return "remote";
  return "local";
}

function cleanRefLabel(refName: string): string {
  return refName.replace(/^tag:\s*/, "");
}

function createBranch() {
  const name = newBranchName.value.trim();
  if (!name) return;
  emit("switchBranch", name, true);
  newBranchName.value = "";
  branchMenuOpen.value = false;
}

async function selectCommit(c: CommitRow) {
  if (selectedHash.value === c.hash) {
    selectedHash.value = null;
    selectedFiles.value = [];
    return;
  }
  selectedHash.value = c.hash;
  const cached = commitFilesCache.get(c.hash);
  if (cached) {
    selectedFiles.value = cached;
    return;
  }
  loadingFiles.value = true;
  selectedFiles.value = [];
  try {
    const files = await invoke<CommitFile[]>("git_commit_files", {
      cwd: props.cwd,
      hash: c.hash,
    });
    commitFilesCache.set(c.hash, files);
    if (selectedHash.value === c.hash) selectedFiles.value = files;
  } catch {
    if (selectedHash.value === c.hash) selectedFiles.value = [];
  } finally {
    if (selectedHash.value === c.hash) loadingFiles.value = false;
  }
}

async function copyHash(hash: string, shortHash: string) {
  try {
    await navigator.clipboard.writeText(hash);
    emit("toast", `Copied ${shortHash}`);
  } catch {
    emit("toast", shortHash);
  }
}

function baseName(p: string) {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? p : p.slice(idx + 1);
}

function dirName(p: string) {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "" : p.slice(0, idx);
}
</script>

<template>
  <section class="graph-wrap">
    <div class="graph-title-bar" @click="graphOpen = !graphOpen">
      <div class="title-left">
        <svg class="chev" :data-open="graphOpen" width="11" height="11" viewBox="0 0 16 16" fill="none">
          <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span class="graph-title">Graph</span>
      </div>

      <div class="toolbar" @click.stop>
        <button
          class="ico-btn"
          :data-active="filterOpen"
          title="Filter commits"
          aria-label="Filter commits"
          @click="filterOpen = !filterOpen; if (!filterOpen) filterQuery = ''"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="4.2" stroke="currentColor" stroke-width="1.3" />
            <path d="M10.4 10.4L13.5 13.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          </svg>
        </button>

        <button class="ico-btn" :disabled="busy" title="Fetch (git fetch --prune)" aria-label="Fetch" @click="emit('sync', 'fetch')">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path d="M12.5 8A4.5 4.5 0 1 1 11.2 4.8M12.5 2.8V5.2H10.1" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button class="ico-btn" :disabled="busy" title="Pull (git pull --ff-only)" aria-label="Pull" @click="emit('sync', 'pull')">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path d="M8 3V12M4.5 8.8L8 12.3L11.5 8.8" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button class="ico-btn" :disabled="busy" title="Push (git push)" aria-label="Push" @click="emit('sync', 'push')">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path d="M8 13V4M4.5 7.2L8 3.7L11.5 7.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </div>

    <template v-if="graphOpen">
      <div class="graph-head">
        <button class="branch-btn mono" title="Switch or create branch" @click="branchMenuOpen = !branchMenuOpen">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="5" cy="4" r="1.6" stroke="currentColor" stroke-width="1.3" />
            <circle cx="5" cy="12" r="1.6" stroke="currentColor" stroke-width="1.3" />
            <circle cx="11.5" cy="6.5" r="1.6" stroke="currentColor" stroke-width="1.3" />
            <path d="M5 5.6V10.4M5 9.2C5 7.8 11.5 9.2 11.5 8.1" stroke="currentColor" stroke-width="1.25" />
          </svg>
          <span class="branch-label">{{ currentBranch || "no repo" }}</span>
          <span v-if="ahead || behind" class="ab">
            <template v-if="ahead">↑{{ ahead }}</template>
            <template v-if="behind">↓{{ behind }}</template>
          </span>
        </button>

        <span v-if="commits.length" class="count-pill mono">{{ filteredCommits.length }}</span>
      </div>

      <div v-if="filterOpen" class="filter-bar">
        <input
          v-model="filterQuery"
          class="filter-input"
          autofocus
          placeholder="Filter by message, author, hash, ref..."
          @keydown.escape="filterOpen = false; filterQuery = ''"
        />
      </div>

      <div v-if="branchMenuOpen" class="branch-pop pop-enter">
        <div class="new-branch-row">
          <input
            v-model="newBranchName"
            class="branch-input mono"
            placeholder="new-branch-name"
            @keydown.enter="createBranch"
            @keydown.escape="branchMenuOpen = false"
          />
          <button class="create-btn" @click="createBranch">Create</button>
        </div>
        <div class="branch-list">
          <button
            v-for="b in branches"
            :key="b.name"
            class="branch-item mono"
            :data-current="b.current"
            @click="emit('switchBranch', b.name, false); branchMenuOpen = false"
          >
            {{ b.current ? "● " : "  " }}{{ b.name }}
          </button>
        </div>
      </div>

      <div ref="listRef" class="graph-scroll" @scroll="onScroll">
        <!-- Virtual Working Changes row (matches VS Code Source Control Graph) -->
        <div v-if="dirtyCount > 0 && !filterQuery.trim()" class="commit-row working-row">
          <svg
            class="lane-svg"
            :width="svgWidth"
            :height="ROW_HEIGHT"
            :style="{ flex: `0 0 ${svgWidth}px` }"
            :viewBox="`0 0 ${svgWidth} ${ROW_HEIGHT}`"
          >
            <line
              :x1="laneX(headLane)"
              y1="15"
              :x2="laneX(headLane)"
              y2="24"
              stroke="#E2C08D"
              stroke-width="1.4"
              stroke-dasharray="2 2"
              stroke-opacity="0.7"
            />
            <circle
              :cx="laneX(headLane)"
              cy="12"
              r="3.4"
              fill="none"
              stroke="#E2C08D"
              stroke-width="1.5"
            />
          </svg>
          <span class="subj working-label">Working Changes</span>
          <span class="working-cnt mono">{{ dirtyCount }}</span>
        </div>

        <div :style="{ height: `${visibleWindow.totalHeight}px`, position: 'relative' }">
          <div :style="{ transform: `translateY(${visibleWindow.topPad}px)` }">
            <div
              v-for="c in visibleWindow.rows"
              :key="c.hash"
              class="commit-row"
              :data-selected="c.hash === selectedHash"
              :data-head="c.isHead"
              :style="{ height: `${ROW_HEIGHT}px` }"
              :title="`${c.shortHash} · ${c.author} · ${c.relativeTime}${c.refs.length ? '\n' + c.refs.join(', ') : ''}\n${c.subject}`"
              @click="selectCommit(c)"
            >
              <svg
                class="lane-svg"
                :width="svgWidth"
                :height="ROW_HEIGHT"
                :style="{ flex: `0 0 ${svgWidth}px` }"
                :viewBox="`0 0 ${svgWidth} ${ROW_HEIGHT}`"
              >
                <!-- Pass-through vertical rails -->
                <line
                  v-for="pl in c.passLanes"
                  :key="'p-' + pl"
                  :x1="laneX(pl)"
                  y1="0"
                  :x2="laneX(pl)"
                  y2="24"
                  :stroke="laneColor(pl)"
                  stroke-width="1.5"
                  stroke-opacity="0.55"
                />

                <!-- Incoming curves from top into this commit -->
                <path
                  v-for="il in c.incomingLanes"
                  :key="'i-' + il"
                  :d="topCurve(il, c.lane)"
                  fill="none"
                  :stroke="laneColor(il)"
                  stroke-width="1.5"
                  stroke-opacity="0.72"
                />

                <!-- Dotted connector from Working Changes into HEAD -->
                <line
                  v-if="c.isHead && dirtyCount > 0 && !filterQuery.trim() && !c.incomingLanes.includes(c.lane)"
                  :x1="laneX(c.lane)"
                  y1="0"
                  :x2="laneX(c.lane)"
                  y2="8"
                  stroke="#E2C08D"
                  stroke-width="1.4"
                  stroke-dasharray="2 2"
                  stroke-opacity="0.7"
                />

                <!-- Outgoing Bézier curves to parents -->
                <path
                  v-for="(pl, idx) in c.parentLanes"
                  :key="'o-' + idx + '-' + pl"
                  :d="bottomCurve(c.lane, pl)"
                  fill="none"
                  :stroke="laneColor(pl)"
                  stroke-width="1.5"
                  stroke-opacity="0.72"
                />

                <!-- Commit dot: double-ring for HEAD, hollow-center for merge, solid for regular -->
                <circle
                  v-if="c.isHead"
                  :cx="laneX(c.lane)"
                  cy="12"
                  r="5"
                  fill="none"
                  :stroke="laneColor(c.lane)"
                  stroke-width="1.2"
                  stroke-opacity="0.7"
                />
                <circle
                  :cx="laneX(c.lane)"
                  cy="12"
                  :r="c.isHead ? 2.7 : 3.2"
                  :fill="c.parents.length > 1 ? '#121212' : laneColor(c.lane)"
                  :stroke="c.parents.length > 1 ? laneColor(c.lane) : '#121212'"
                  :stroke-width="c.parents.length > 1 ? 1.6 : 1.1"
                />
              </svg>

              <span class="subj">{{ c.subject }}</span>

              <span v-if="c.refs.length" class="refs-inline">
                <span
                  v-for="r in c.refs.slice(0, 2)"
                  :key="r"
                  class="ref-tag mono"
                  :data-kind="refKind(r)"
                >
                  {{ cleanRefLabel(r) }}
                </span>
              </span>

              <span class="commit-meta mono">{{ c.shortHash }} · {{ c.relativeTime }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Inline VS Code Commit Details Drawer -->
      <div v-if="selectedCommit" class="commit-detail">
        <div class="detail-head">
          <span class="detail-subj" :title="selectedCommit.subject">{{ selectedCommit.subject }}</span>
          <button class="detail-close" title="Close details" @click="selectedHash = null">×</button>
        </div>
        <div class="detail-meta mono">
          <span>{{ selectedCommit.author }} · {{ selectedCommit.relativeTime }}</span>
          <button
            class="sha-pill mono"
            title="Copy full commit SHA"
            @click="copyHash(selectedCommit.hash, selectedCommit.shortHash)"
          >
            {{ selectedCommit.shortHash }}
          </button>
        </div>

        <div v-if="selectedCommit.refs.length" class="detail-refs">
          <span
            v-for="r in selectedCommit.refs"
            :key="r"
            class="ref-tag mono"
            :data-kind="refKind(r)"
          >
            {{ cleanRefLabel(r) }}
          </span>
        </div>

        <div class="detail-files">
          <div v-if="loadingFiles" class="detail-empty">Loading changed files…</div>
          <div v-else-if="!selectedFiles.length" class="detail-empty">No file changes in commit.</div>
          <button
            v-for="f in selectedFiles"
            :key="f.path"
            class="cfile-row"
            :data-status="f.status"
            :title="`Inspect diff for ${f.path}`"
            @click="emit('openCommitDiff', selectedCommit, f.path)"
          >
            <span class="cfile-name">
              {{ baseName(f.path) }}
              <span v-if="dirName(f.path)" class="cfile-dir">{{ dirName(f.path) }}</span>
            </span>
            <span class="cfile-status mono">{{ f.status }}</span>
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.graph-wrap {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  container-type: inline-size;
}

.graph-title-bar {
  height: 24px;
  flex: 0 0 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px;
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
}

.title-left {
  display: flex;
  align-items: center;
  gap: 4px;
}

.chev {
  color: var(--ink-muted);
  transition: transform 140ms var(--ease-out-expo);
}

.chev[data-open="true"] {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: reduce) {
  .chev {
    transition: none;
  }
}

.graph-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--vscode-fg-muted);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
}

.ico-btn {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--vscode-fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

.ico-btn[data-active="true"] {
  background: var(--vscode-selection);
  color: var(--vscode-fg);
}

@media (hover: hover) and (pointer: fine) {
  .ico-btn:hover:not(:disabled) {
    background: var(--bg-elevated);
    color: var(--vscode-fg);
  }
}

.ico-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.ico-btn:focus-visible {
  outline: 1px solid var(--vscode-focus);
  outline-offset: -1px;
}

.graph-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.branch-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--vscode-fg);
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 10.5px;
  cursor: pointer;
  min-width: 0;
  max-width: calc(100% - 36px);
  transition: transform var(--dur-press) var(--ease-out-quad), background-color 120ms ease;
}

.branch-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (hover: hover) and (pointer: fine) {
  .branch-btn:hover {
    background: var(--bg-hover);
  }
}

.branch-btn:active {
  transform: scale(0.97);
}

.branch-btn:focus-visible {
  outline: 1px solid var(--vscode-focus);
}

.ab {
  color: var(--vscode-focus);
  flex-shrink: 0;
}

.count-pill {
  font-size: 9.5px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--vscode-fg-muted);
}

.filter-bar {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.filter-input {
  width: 100%;
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--vscode-fg);
  font: inherit;
  font-size: 11px;
  outline: none;
}

.filter-input:focus {
  border-color: var(--vscode-focus);
}

.branch-pop {
  position: absolute;
  top: 54px;
  left: 8px;
  right: 8px;
  z-index: 15;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  padding: 6px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transform-origin: top left;
  animation: pop-in 160ms var(--ease-out-expo);
}

@keyframes pop-in {
  from {
    opacity: 0;
    transform: scale(0.95);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .branch-pop {
    animation: pop-fade 120ms ease;
  }
  @keyframes pop-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
}

.new-branch-row {
  display: flex;
  gap: 4px;
}

.branch-input {
  flex: 1 1 auto;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--vscode-fg);
  font-size: 11px;
  outline: none;
}

.branch-input:focus {
  border-color: var(--vscode-focus);
}

.create-btn {
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: var(--vscode-accent);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
}

.branch-list {
  max-height: 140px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.branch-item {
  border: 0;
  background: transparent;
  color: var(--vscode-fg-muted);
  text-align: left;
  padding: 3px 6px;
  border-radius: 4px;
  font-size: 11px;
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .branch-item:hover {
    background: var(--bg-hover);
    color: var(--vscode-fg);
  }
}

.branch-item[data-current="true"] {
  background: var(--vscode-selection);
  color: #ffffff;
}

.graph-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 0;
}

.commit-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-right: 8px;
  font-size: 11.5px;
  color: var(--vscode-fg);
  cursor: pointer;
  transition: background-color 100ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .commit-row:hover {
    background: var(--bg-elevated);
  }
}

.commit-row[data-selected="true"] {
  background: var(--vscode-selection);
  color: #ffffff;
}

.working-row {
  height: 24px;
  cursor: default;
}

.working-label {
  color: var(--vscode-git-modified);
  font-style: italic;
}

.working-cnt {
  font-size: 9.5px;
  padding: 0 5px;
  border-radius: 8px;
  background: rgba(226, 192, 141, 0.16);
  color: var(--vscode-git-modified);
}

.subj {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.refs-inline {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.ref-tag {
  font-size: 9.5px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  color: var(--vscode-fg);
  max-width: 78px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-tag[data-kind="current"] {
  background: rgba(0, 122, 204, 0.24);
  border-color: var(--vscode-focus);
  color: #ffffff;
}

.ref-tag[data-kind="remote"] {
  background: rgba(139, 148, 158, 0.12);
  border-color: rgba(139, 148, 158, 0.3);
  color: var(--vscode-fg-muted);
}

.ref-tag[data-kind="tag"] {
  background: rgba(226, 192, 141, 0.15);
  border-color: rgba(226, 192, 141, 0.4);
  color: var(--vscode-git-modified);
}

.commit-meta {
  font-size: 10px;
  color: var(--vscode-fg-muted);
  flex-shrink: 0;
  white-space: nowrap;
}

@container (max-width: 340px) {
  .commit-meta {
    display: none;
  }
}

/* Inline Commit Details Inspector */
.commit-detail {
  flex: 0 0 auto;
  max-height: 48%;
  border-top: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px 2px;
}

.detail-subj {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--vscode-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-close {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--vscode-fg-muted);
  cursor: pointer;
  flex-shrink: 0;
}

@media (hover: hover) and (pointer: fine) {
  .detail-close:hover {
    background: var(--bg-hover);
    color: var(--vscode-fg);
  }
}

.detail-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 8px 5px;
  font-size: 10px;
  color: var(--vscode-fg-muted);
}

.sha-pill {
  border: 1px solid var(--border-strong);
  border-radius: 3px;
  background: var(--bg-elevated);
  color: var(--vscode-focus);
  padding: 0 5px;
  font-size: 10px;
  cursor: pointer;
  transition: transform var(--dur-press) var(--ease-out-quad);
}

.sha-pill:active {
  transform: scale(0.97);
}

.detail-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 8px 5px;
}

.detail-files {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--border-subtle);
  padding: 3px 0 6px;
}

.detail-empty {
  padding: 6px 8px;
  font-size: 11px;
  color: var(--vscode-fg-muted);
}

.cfile-row {
  width: 100%;
  height: 22px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  font-size: 11.5px;
  color: var(--vscode-fg);
}

.cfile-row[data-status="M"] {
  color: var(--vscode-git-modified);
}

.cfile-row[data-status="A"] {
  color: var(--vscode-git-untracked);
}

.cfile-row[data-status="D"] {
  color: var(--vscode-git-deleted);
}

@media (hover: hover) and (pointer: fine) {
  .cfile-row:hover {
    background: var(--bg-elevated);
  }
}

.cfile-name {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cfile-dir {
  margin-left: 5px;
  font-size: 10px;
  color: var(--vscode-fg-muted);
}

.cfile-status {
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}
</style>
