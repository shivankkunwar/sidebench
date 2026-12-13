<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import ContextMenu, { type MenuEntry } from "./ContextMenu.vue";
import QuickInput from "./QuickInput.vue";
import { fileAccent } from "../lib/fileIcons";
import type { BranchInfo, CommitAction, CommitFile, CommitRow, SyncOp } from "../lib/types";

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
  openFile: [path: string];
  commitAction: [commit: CommitRow, action: CommitAction, name: string | null];
  refresh: [];
  toast: [msg: string];
}>();

// VS Code list metrics: 22px rows, lane dots centered on the row.
const ROW_H = 22;
const MID = ROW_H / 2;
const LANE_STEP = 12;
const LANE_PAD = 10;
const LANE_COLORS = ["#3794FF", "#73C991", "#E2C08D", "#C586C0", "#F14C4C"];

const graphOpen = ref(true);
const filterOpen = ref(false);
const filterQuery = ref("");
const branchMenuOpen = ref(false);
const newBranchName = ref("");

// Several commits can be expanded at once, like VS Code's tree.
const expanded = ref(new Set<string>());
const filesByHash = shallowRef(new Map<string, CommitFile[]>());
const selectedKey = ref<string | null>(null);

const scrollTop = ref(0);
const viewHeight = ref(240);
const listRef = ref<HTMLElement | null>(null);
let resizeObserver: ResizeObserver | null = null;

type Item =
  | { kind: "commit"; key: string; c: CommitRow; open: boolean }
  | { kind: "file"; key: string; c: CommitRow; f: CommitFile; last: boolean }
  | { kind: "note"; key: string; c: CommitRow; text: string };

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

const items = computed<Item[]>(() => {
  const out: Item[] = [];
  for (const c of filteredCommits.value) {
    const open = expanded.value.has(c.hash);
    out.push({ kind: "commit", key: c.hash, c, open });
    if (!open) continue;
    const files = filesByHash.value.get(c.hash);
    if (!files) {
      out.push({ kind: "note", key: `${c.hash}:loading`, c, text: "Loading…" });
    } else if (!files.length) {
      out.push({ kind: "note", key: `${c.hash}:empty`, c, text: "No file changes" });
    } else {
      files.forEach((f, i) =>
        out.push({ kind: "file", key: `${c.hash}:${f.path}`, c, f, last: i === files.length - 1 })
      );
    }
  }
  return out;
});

const maxLane = computed(() => {
  let max = 0;
  for (const c of filteredCommits.value) {
    max = Math.max(max, c.lane, ...c.incomingLanes, ...c.passLanes, ...c.parentLanes);
  }
  return max;
});

const svgWidth = computed(() => Math.max(28, LANE_PAD * 2 + maxLane.value * LANE_STEP));
const headLane = computed(() => props.commits.find((c) => c.isHead)?.lane ?? 0);
const showWorking = computed(() => props.dirtyCount > 0 && !filterQuery.value.trim());

onMounted(() => {
  if (!listRef.value) return;
  viewHeight.value = listRef.value.clientHeight || 240;
  resizeObserver = new ResizeObserver(() => {
    if (listRef.value) viewHeight.value = listRef.value.clientHeight || 240;
  });
  resizeObserver.observe(listRef.value);
});

onUnmounted(() => resizeObserver?.disconnect());

watch(
  () => props.cwd,
  () => {
    expanded.value = new Set();
    filesByHash.value = new Map();
    selectedKey.value = null;
  }
);

const visibleWindow = computed(() => {
  const list = items.value;
  const start = Math.max(0, Math.floor(scrollTop.value / ROW_H) - 4);
  const end = Math.min(list.length, start + Math.ceil(viewHeight.value / ROW_H) + 8);
  return { rows: list.slice(start, end), topPad: start * ROW_H, totalHeight: list.length * ROW_H };
});

function onScroll() {
  if (!listRef.value) return;
  scrollTop.value = listRef.value.scrollTop;
  viewHeight.value = listRef.value.clientHeight || 240;
}

const laneX = (lane: number) => LANE_PAD + lane * LANE_STEP;
const laneColor = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length];

/** Curve from the row top into the dot. */
function topCurve(from: number, to: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  return from === to ? `M ${x1} 0 L ${x2} ${MID}` : `M ${x1} 0 C ${x1} ${MID * 0.6}, ${x2} ${MID * 0.4}, ${x2} ${MID}`;
}

/** Curve from the dot down to the row bottom. */
function bottomCurve(from: number, to: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  return from === to
    ? `M ${x1} ${MID} L ${x2} ${ROW_H}`
    : `M ${x1} ${MID} C ${x1} ${MID * 1.6}, ${x2} ${MID * 1.4}, ${x2} ${ROW_H}`;
}

/** Full-height curve used on the last expanded file row, where the branch finally bends. */
function throughCurve(from: number, to: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  return from === to ? `M ${x1} 0 L ${x2} ${ROW_H}` : `M ${x1} 0 C ${x1} ${MID}, ${x2} ${MID}, ${x2} ${ROW_H}`;
}

function refKind(name: string): "head" | "remote" | "tag" | "local" {
  if (name === props.currentBranch || name === "HEAD") return "head";
  if (name.startsWith("tag:")) return "tag";
  // Local branches may contain "/" (feat/ui); only names not in the local list are remote.
  if (props.branches.some((b) => b.name === name)) return "local";
  return name.includes("/") ? "remote" : "local";
}

const refIcon: Record<string, string> = {
  head: "codicon-target",
  remote: "codicon-cloud",
  tag: "codicon-tag",
  local: "codicon-git-branch",
};

const cleanRef = (name: string) => name.replace(/^tag:\s*/, "");

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function tooltip(c: CommitRow): string {
  const refs = c.refs.length ? `\n${c.refs.map(cleanRef).join(", ")}` : "";
  return `${c.author}, ${c.relativeTime}\n\n${c.subject}\n\n${c.shortHash}${refs}`;
}

async function toggleCommit(c: CommitRow) {
  selectedKey.value = c.hash;
  const next = new Set(expanded.value);
  if (next.has(c.hash)) {
    next.delete(c.hash);
    expanded.value = next;
    return;
  }
  next.add(c.hash);
  expanded.value = next;
  await ensureFiles(c);
}

async function ensureFiles(c: CommitRow): Promise<CommitFile[]> {
  const cached = filesByHash.value.get(c.hash);
  if (cached) return cached;
  let files: CommitFile[] = [];
  try {
    files = await invoke<CommitFile[]>("git_commit_files", { cwd: props.cwd, hash: c.hash });
  } catch {
    files = [];
  }
  const map = new Map(filesByHash.value);
  map.set(c.hash, files);
  filesByHash.value = map;
  return files;
}

function openFileDiff(c: CommitRow, f: CommitFile) {
  selectedKey.value = `${c.hash}:${f.path}`;
  emit("openCommitDiff", c, f.path);
}

function scrollToHead() {
  const idx = items.value.findIndex((it) => it.kind === "commit" && it.c.isHead);
  if (idx >= 0 && listRef.value) {
    listRef.value.scrollTop = Math.max(0, idx * ROW_H - listRef.value.clientHeight / 3);
    selectedKey.value = items.value[idx].key;
  }
}

function createBranchFromPicker() {
  const name = newBranchName.value.trim();
  if (!name) return;
  emit("switchBranch", name, true);
  newBranchName.value = "";
  branchMenuOpen.value = false;
}

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    emit("toast", `Copied ${label}`);
  } catch {
    emit("toast", "Clipboard unavailable");
  }
}

// --- Context menus (VS Code Graph) ---

const menu = ref<{ x: number; y: number; items: MenuEntry[]; run: (id: string) => void } | null>(null);
const prompt = ref<{ placeholder: string; text: string; run: (v: string) => void } | null>(null);

function openCommitMenu(e: MouseEvent, c: CommitRow) {
  selectedKey.value = c.hash;
  menu.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { id: "open", label: "Open Changes" },
      "-",
      { id: "checkout", label: "Checkout (Detached)" },
      { id: "branch", label: "Create Branch..." },
      { id: "tag", label: "Create Tag..." },
      { id: "cherry", label: "Cherry Pick", disabled: c.isHead },
      "-",
      { id: "copyId", label: "Copy Commit ID" },
      { id: "copyMsg", label: "Copy Commit Message" },
    ],
    run: (id) => void runCommitMenu(id, c),
  };
}

async function runCommitMenu(id: string, c: CommitRow) {
  if (id === "open") {
    if (!expanded.value.has(c.hash)) await toggleCommit(c);
    const files = await ensureFiles(c);
    if (files[0]) openFileDiff(c, files[0]);
  } else if (id === "copyId") {
    await copy(c.hash, c.shortHash);
  } else if (id === "copyMsg") {
    const body = await invoke<string>("git_commit_action", {
      cwd: props.cwd,
      hash: c.hash,
      action: "message",
      name: null,
    }).catch(() => c.subject);
    await copy(body || c.subject, "commit message");
  } else if (id === "branch") {
    prompt.value = {
      placeholder: "Branch name",
      text: `Please provide a new branch name (from ${c.shortHash})`,
      run: (name) => emit("commitAction", c, "createBranch", name),
    };
  } else if (id === "tag") {
    prompt.value = {
      placeholder: "Tag name",
      text: `Please provide a tag name (at ${c.shortHash})`,
      run: (name) => emit("commitAction", c, "createTag", name),
    };
  } else if (id === "checkout") {
    const ok = await ask(
      `Checkout ${c.shortHash} in detached HEAD state?\n\nCommits made here won't belong to any branch.`,
      { title: "Source Control", kind: "warning", okLabel: "Checkout", cancelLabel: "Cancel" }
    );
    if (ok) emit("commitAction", c, "checkoutDetached", null);
  } else if (id === "cherry") {
    const ok = await ask(`Cherry-pick ${c.shortHash} "${c.subject}" onto ${props.currentBranch || "HEAD"}?`, {
      title: "Source Control",
      kind: "info",
      okLabel: "Cherry Pick",
      cancelLabel: "Cancel",
    });
    if (ok) emit("commitAction", c, "cherryPick", null);
  }
}

function openFileMenu(e: MouseEvent, c: CommitRow, f: CommitFile) {
  selectedKey.value = `${c.hash}:${f.path}`;
  menu.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { id: "open", label: "Open Changes" },
      { id: "file", label: "Open File", disabled: f.status === "D" },
      "-",
      { id: "copyPath", label: "Copy Path" },
      { id: "copyRel", label: "Copy Relative Path" },
    ],
    run: (id) => {
      if (id === "open") openFileDiff(c, f);
      else if (id === "file") emit("openFile", f.path);
      else if (id === "copyRel") void copy(f.path, f.path);
      else if (id === "copyPath") {
        const sep = props.cwd.includes("\\") ? "\\" : "/";
        void copy(`${props.cwd.replace(/[\\/]+$/, "")}${sep}${f.path.replaceAll("/", sep)}`, "path");
      }
    },
  };
}
</script>

<template>
  <section class="graph-wrap">
    <div class="graph-title-bar" @click="graphOpen = !graphOpen">
      <div class="title-left">
        <i class="codicon" :class="graphOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'" />
        <span class="graph-title">Graph</span>
      </div>

      <div class="toolbar" @click.stop>
        <button
          class="branch-btn"
          :title="`Branch: ${currentBranch || 'none'} (click to switch or create)`"
          @click="branchMenuOpen = !branchMenuOpen"
        >
          <i class="codicon codicon-git-branch" />
          <span class="branch-label">{{ currentBranch || "—" }}</span>
          <span v-if="behind" class="ab">{{ behind }}↓</span>
          <span v-if="ahead" class="ab">{{ ahead }}↑</span>
        </button>
        <button class="ico-btn" title="Go to Current History Item" @click="scrollToHead">
          <i class="codicon codicon-target" />
        </button>
        <button
          class="ico-btn"
          :data-active="filterOpen"
          title="Filter"
          @click="filterOpen = !filterOpen; if (!filterOpen) filterQuery = ''"
        >
          <i class="codicon codicon-search" />
        </button>
        <button class="ico-btn" :disabled="busy" title="Fetch" @click="emit('sync', 'fetch')">
          <i class="codicon codicon-repo-fetch" />
        </button>
        <button class="ico-btn" :disabled="busy" title="Pull" @click="emit('sync', 'pull')">
          <i class="codicon codicon-repo-pull" />
        </button>
        <button class="ico-btn" :disabled="busy" title="Push" @click="emit('sync', 'push')">
          <i class="codicon codicon-repo-push" />
        </button>
        <button class="ico-btn" title="Refresh" @click="emit('refresh')">
          <i class="codicon codicon-refresh" />
        </button>
      </div>
    </div>

    <template v-if="graphOpen">
      <div v-if="filterOpen" class="filter-bar">
        <input
          v-model="filterQuery"
          class="filter-input"
          autofocus
          placeholder="Filter by message, author, hash, ref"
          @keydown.escape="filterOpen = false; filterQuery = ''"
        />
      </div>

      <div v-if="branchMenuOpen" class="branch-pop">
        <div class="new-branch-row">
          <input
            v-model="newBranchName"
            class="branch-input"
            placeholder="Create new branch..."
            @keydown.enter="createBranchFromPicker"
            @keydown.escape="branchMenuOpen = false"
          />
        </div>
        <div class="branch-list">
          <button
            v-for="b in branches"
            :key="b.name"
            class="branch-item"
            :data-current="b.current"
            @click="emit('switchBranch', b.name, false); branchMenuOpen = false"
          >
            <i class="codicon" :class="b.current ? 'codicon-check' : 'codicon-git-branch'" />
            {{ b.name }}
          </button>
        </div>
      </div>

      <div ref="listRef" class="graph-scroll" @scroll="onScroll">
        <!-- VS Code "Working Changes"-style row when the tree is dirty -->
        <div v-if="showWorking" class="row working-row" :style="{ height: `${ROW_H}px` }">
          <svg class="lane-svg" :width="svgWidth" :height="ROW_H" :viewBox="`0 0 ${svgWidth} ${ROW_H}`">
            <line :x1="laneX(headLane)" :y1="MID + 4" :x2="laneX(headLane)" :y2="ROW_H" stroke="#E2C08D" stroke-width="1.4" stroke-dasharray="2 2" />
            <circle :cx="laneX(headLane)" :cy="MID" r="3.5" fill="none" stroke="#E2C08D" stroke-width="1.5" />
          </svg>
          <span class="subj working-label">Working Changes</span>
          <span class="count">{{ dirtyCount }}</span>
        </div>

        <div :style="{ height: `${visibleWindow.totalHeight}px`, position: 'relative' }">
          <div :style="{ transform: `translateY(${visibleWindow.topPad}px)` }">
            <template v-for="it in visibleWindow.rows" :key="it.key">
              <!-- Commit row -->
              <div
                v-if="it.kind === 'commit'"
                class="row commit-row"
                tabindex="0"
                :data-selected="selectedKey === it.key"
                :data-head="it.c.isHead"
                :style="{ height: `${ROW_H}px` }"
                :title="tooltip(it.c)"
                @click="toggleCommit(it.c)"
                @keydown.enter="toggleCommit(it.c)"
                @contextmenu.prevent="openCommitMenu($event, it.c)"
              >
                <svg class="lane-svg" :width="svgWidth" :height="ROW_H" :viewBox="`0 0 ${svgWidth} ${ROW_H}`">
                  <line
                    v-for="pl in it.c.passLanes"
                    :key="'p' + pl"
                    :x1="laneX(pl)" y1="0" :x2="laneX(pl)" :y2="ROW_H"
                    :stroke="laneColor(pl)" stroke-width="1.5"
                  />
                  <path
                    v-for="il in it.c.incomingLanes"
                    :key="'i' + il"
                    :d="topCurve(il, it.c.lane)"
                    fill="none" :stroke="laneColor(il)" stroke-width="1.5"
                  />
                  <line
                    v-if="it.c.isHead && showWorking && !it.c.incomingLanes.includes(it.c.lane)"
                    :x1="laneX(it.c.lane)" y1="0" :x2="laneX(it.c.lane)" :y2="MID - 4"
                    stroke="#E2C08D" stroke-width="1.4" stroke-dasharray="2 2"
                  />
                  <!-- Expanded: keep the lane straight down through the file rows. -->
                  <template v-if="it.open">
                    <line
                      v-if="it.c.parentLanes.length"
                      :x1="laneX(it.c.lane)" :y1="MID" :x2="laneX(it.c.lane)" :y2="ROW_H"
                      :stroke="laneColor(it.c.lane)" stroke-width="1.5"
                    />
                  </template>
                  <template v-else>
                    <path
                      v-for="(pl, idx) in it.c.parentLanes"
                      :key="'o' + idx"
                      :d="bottomCurve(it.c.lane, pl)"
                      fill="none" :stroke="laneColor(pl)" stroke-width="1.5"
                    />
                  </template>
                  <circle
                    v-if="it.c.isHead"
                    :cx="laneX(it.c.lane)" :cy="MID" r="4.2"
                    fill="#000" :stroke="laneColor(it.c.lane)" stroke-width="1.8"
                  />
                  <circle
                    v-else
                    :cx="laneX(it.c.lane)" :cy="MID" r="3.4"
                    :fill="it.c.parents.length > 1 ? '#000' : laneColor(it.c.lane)"
                    :stroke="laneColor(it.c.lane)" stroke-width="1.5"
                  />
                </svg>
                <span class="subj">{{ it.c.subject }}</span>
                <span class="author">{{ it.c.author }}</span>
                <span v-if="it.c.refs.length" class="refs">
                  <span
                    v-for="r in it.c.refs.slice(0, 2)"
                    :key="r"
                    class="ref-pill"
                    :data-kind="refKind(r)"
                    :style="{ '--lane': laneColor(it.c.lane) }"
                  >
                    <i class="codicon" :class="refIcon[refKind(r)]" />{{ cleanRef(r) }}
                  </span>
                </span>
              </div>

              <!-- Changed file inside an expanded commit -->
              <div
                v-else-if="it.kind === 'file'"
                class="row file-row"
                tabindex="0"
                :data-selected="selectedKey === it.key"
                :data-status="it.f.status"
                :style="{ height: `${ROW_H}px` }"
                :title="`${it.f.path} • ${it.f.status}`"
                @click="openFileDiff(it.c, it.f)"
                @keydown.enter="openFileDiff(it.c, it.f)"
                @contextmenu.prevent="openFileMenu($event, it.c, it.f)"
              >
                <svg class="lane-svg" :width="svgWidth" :height="ROW_H" :viewBox="`0 0 ${svgWidth} ${ROW_H}`">
                  <line
                    v-for="pl in it.c.passLanes"
                    :key="'p' + pl"
                    :x1="laneX(pl)" y1="0" :x2="laneX(pl)" :y2="ROW_H"
                    :stroke="laneColor(pl)" stroke-width="1.5"
                  />
                  <template v-if="!it.last">
                    <line
                      v-if="it.c.parentLanes.length"
                      :x1="laneX(it.c.lane)" y1="0" :x2="laneX(it.c.lane)" :y2="ROW_H"
                      :stroke="laneColor(it.c.lane)" stroke-width="1.5"
                    />
                  </template>
                  <template v-else>
                    <path
                      v-for="(pl, idx) in it.c.parentLanes"
                      :key="'t' + idx"
                      :d="throughCurve(it.c.lane, pl)"
                      fill="none" :stroke="laneColor(pl)" stroke-width="1.5"
                    />
                  </template>
                </svg>
                <i class="codicon codicon-file ficon" :style="{ color: fileAccent(it.f.path) }" />
                <span class="fname">{{ baseName(it.f.path) }}</span>
                <span v-if="dirName(it.f.path)" class="fdir">{{ dirName(it.f.path) }}</span>
                <span class="row-actions">
                  <button
                    v-if="it.f.status !== 'D'"
                    class="ico-btn"
                    title="Open File"
                    @click.stop="emit('openFile', it.f.path)"
                  >
                    <i class="codicon codicon-go-to-file" />
                  </button>
                </span>
                <span class="fstatus">{{ it.f.status }}</span>
              </div>

              <div v-else class="row note-row" :style="{ height: `${ROW_H}px` }">
                <svg class="lane-svg" :width="svgWidth" :height="ROW_H" :viewBox="`0 0 ${svgWidth} ${ROW_H}`">
                  <line
                    v-for="pl in it.c.parentLanes.slice(0, 1)"
                    :key="pl"
                    :x1="laneX(it.c.lane)" y1="0" :x2="laneX(pl)" :y2="ROW_H"
                    :stroke="laneColor(pl)" stroke-width="1.5"
                  />
                </svg>
                <span class="note">{{ it.text }}</span>
              </div>
            </template>
          </div>
        </div>
      </div>
    </template>

    <ContextMenu
      :open="menu !== null"
      :x="menu?.x ?? 0"
      :y="menu?.y ?? 0"
      :items="menu?.items ?? []"
      @select="(id) => menu?.run(id)"
      @close="menu = null"
    />
    <QuickInput
      :open="prompt !== null"
      :placeholder="prompt?.placeholder ?? ''"
      :prompt="prompt?.text ?? ''"
      @submit="(v) => prompt?.run(v)"
      @close="prompt = null"
    />
  </section>
</template>

<style scoped>
.graph-wrap {
  --git-M: #e2c08d;
  --git-A: #73c991;
  --git-D: #c74e39;
  --git-R: #73c991;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  font-size: 13px;
  color: #cccccc;
}

.graph-title-bar {
  flex: 0 0 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  cursor: pointer;
  user-select: none;
}

.title-left {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.title-left .codicon {
  font-size: 16px;
}

.graph-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 1px;
  min-width: 0;
}

.ico-btn {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #cccccc;
  cursor: pointer;
}

.ico-btn .codicon {
  font-size: 16px;
}

.ico-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.ico-btn[data-active="true"] {
  background: rgba(90, 93, 94, 0.31);
}

.branch-btn {
  height: 22px;
  min-width: 0;
  max-width: 120px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #cccccc;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.branch-btn .codicon {
  font-size: 14px;
}

.branch-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ab {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: #8b949e;
}

@media (hover: hover) and (pointer: fine) {
  .ico-btn:hover:not(:disabled),
  .branch-btn:hover {
    background: rgba(90, 93, 94, 0.31);
  }
}

.filter-bar {
  padding: 4px 8px 4px 20px;
}

.filter-input,
.branch-input {
  width: 100%;
  height: 24px;
  padding: 0 6px;
  border: 1px solid #3c3c3c;
  border-radius: 2px;
  background: #1a1a1a;
  color: #cccccc;
  font: inherit;
  font-size: 12px;
  outline: none;
}

.filter-input:focus,
.branch-input:focus {
  border-color: #0078d4;
}

.branch-pop {
  margin: 2px 8px 6px 20px;
  border: 1px solid #454545;
  border-radius: 6px;
  background: #1f1f1f;
  padding: 4px;
  max-height: 200px;
  display: flex;
  flex-direction: column;
}

.branch-list {
  overflow-y: auto;
  margin-top: 4px;
}

.branch-item {
  width: 100%;
  height: 22px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #cccccc;
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.branch-item:hover {
  background: #0078d4;
  color: #fff;
}

.graph-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}

.row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 8px;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
}

.lane-svg {
  flex: 0 0 auto;
  margin-left: 6px;
  overflow: visible;
}

@media (hover: hover) and (pointer: fine) {
  .row:hover {
    background: #2a2d2e;
  }
  .file-row:hover .row-actions {
    display: inline-flex;
  }
}

.row[data-selected="true"] {
  background: #37373d;
}

.row:focus-visible {
  background: #04395e;
  box-shadow: inset 0 0 0 1px #0078d4;
}

.subj {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
}

.commit-row[data-head="true"] .subj {
  font-weight: 600;
}

.author {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  opacity: 0.7;
}

.working-label {
  flex: 1;
  font-style: italic;
  color: #e2c08d;
}

.count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 11px;
  background: #616161;
  color: #f8f8f8;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.refs {
  display: inline-flex;
  gap: 3px;
  flex: 0 0 auto;
}

/* VS Code ref badges: rounded pill in the lane color, icon + name. */
.ref-pill {
  height: 18px;
  max-width: 110px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px 0 3px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--lane) 22%, transparent);
  border: 1px solid var(--lane);
  color: #ffffff;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ref-pill .codicon {
  font-size: 13px;
}

.ref-pill[data-kind="remote"] {
  --lane: #8b949e;
}

.ref-pill[data-kind="tag"] {
  --lane: #e2c08d;
}

.file-row {
  --ink: #cccccc;
}

.file-row[data-status="M"] { --ink: var(--git-M); }
.file-row[data-status="A"] { --ink: var(--git-A); }
.file-row[data-status="R"] { --ink: var(--git-R); }
.file-row[data-status="D"] { --ink: var(--git-D); }
.file-row[data-status="D"] .fname { text-decoration: line-through; }

.ficon {
  flex: 0 0 16px;
  font-size: 14px;
  margin-left: 4px;
}

.fname {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--ink);
}

.fdir {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  opacity: 0.7;
}

.row-actions {
  display: none;
}

.file-row[data-selected="true"] .row-actions {
  display: inline-flex;
}

.fstatus {
  flex: 0 0 14px;
  margin-left: auto;
  text-align: center;
  font-size: 12px;
  color: var(--ink);
}

.note {
  font-size: 12px;
  opacity: 0.7;
  margin-left: 4px;
}
</style>
