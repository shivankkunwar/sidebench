<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import SpacesRail from "./components/SpacesRail.vue";
import SplitTree from "./components/SplitTree.vue";
import QuickOpen from "./components/QuickOpen.vue";
import { matchAppAction } from "./lib/keymap";
import { installErrorMetricHooks, recordMetric } from "./lib/metrics";
import { readStoredNumber, writeStoredNumber } from "./lib/resize";
import {
  configureTerminals,
  disposeRemovedTerminals,
  flushAllVisiblePtySizes,
  getTerminalPoolStats,
} from "./lib/terminals";
import type {
  AgentState,
  BootInfo,
  BranchInfo,
  CommitRow,
  LayoutOp,
  LayoutState,
  PaneId,
  RepoStatus,
  ReviewView,
  Room,
  Space,
  SpaceId,
  SplitAxis,
  SplitNode,
} from "./lib/types";

const loadReviewRoom = () => import("./components/ReviewRoom.vue");
const ReviewRoom = defineAsyncComponent(loadReviewRoom);

interface ReviewRoomApi {
  openFileAt: (path: string, line?: number) => Promise<void>;
  saveActive: () => Promise<void>;
  closeActiveTabOrDrawer: () => void;
  showView: (view: ReviewView) => void;
  toggleSidebar: () => void;
  dropSpaceState: (spaceId: number) => void;
  hasUnsaved: (spaceId: number) => boolean;
}

const layout = ref<LayoutState | null>(null);
const bootInfo = ref<BootInfo | null>(null);
const drawerOpen = ref(false);
const quickOpenVisible = ref(false);
const toastText = ref<string | null>(null);
const firstPaintMs = ref<number | null>(null);

// Spaces rail width (persisted) + auto-minimize in Review (user can override anytime).
const railWidth = ref(readStoredNumber("sb.rail.w", 216, 140, 340));
const railExpandedInReview = ref(false);

const reviewMounted = ref(false);
const reviewRef = ref<ReviewRoomApi | null>(null);

const spaceStatuses = shallowRef<Record<number, RepoStatus>>({});
const spaceCommits = shallowRef<Record<number, CommitRow[]>>({});
const spaceBranches = shallowRef<Record<number, BranchInfo[]>>({});
const spaceFiles = shallowRef<Record<number, string[]>>({});

const paneStates = ref<Record<number, AgentState>>({});
const detectedPorts = new Map<number, Set<number>>();
const livePorts = ref<Record<number, number[]>>({});

// Single-flight git refresh guard (1s cooldown + trailing coalesce per space).
interface RefreshSlot {
  inFlight: boolean;
  pendingFull: boolean;
  pendingStatus: boolean;
  lastRun: number;
  timer: number | null;
}
const refreshSlots = new Map<number, RefreshSlot>();
const fileWalkInFlight = new Set<string>();

const isMac = computed(() => bootInfo.value?.os === "macos");
const newSpaceHint = computed(() => (isMac.value ? "⌘N" : "Alt+N"));
const roomHint = computed(() => (isMac.value ? "⌘E" : "Alt+E"));

const railCompact = computed(() => {
  if (!layout.value) return false;
  return layout.value.room === "review" && !railExpandedInReview.value;
});

const activeSpace = computed<Space | null>(() => {
  if (!layout.value) return null;
  return (
    layout.value.spaces.find((s) => s.id === layout.value!.activeSpace) ??
    layout.value.spaces[0] ??
    null
  );
});

const branchesMap = computed<Record<number, string>>(() => {
  const out: Record<number, string> = {};
  for (const [id, st] of Object.entries(spaceStatuses.value)) {
    out[Number(id)] = st.branch;
  }
  return out;
});

const dirtyCountsMap = computed<Record<number, number>>(() => {
  const out: Record<number, number> = {};
  for (const [id, st] of Object.entries(spaceStatuses.value)) {
    out[Number(id)] = st.files.length;
  }
  return out;
});

function collectPanes(node: SplitNode, out: PaneId[] = []): PaneId[] {
  if (node.type === "pane") {
    out.push(node.id);
  } else {
    collectPanes(node.first, out);
    collectPanes(node.second, out);
  }
  return out;
}

const spaceAgentStates = computed<Record<number, AgentState>>(() => {
  const result: Record<number, AgentState> = {};
  if (!layout.value) return result;
  for (const space of layout.value.spaces) {
    let best: AgentState = "idle";
    for (const pid of collectPanes(space.root)) {
      const st = paneStates.value[pid] ?? "idle";
      if (st === "waiting") {
        best = "waiting";
        break;
      }
      if (st === "working") best = "working";
    }
    result[space.id] = best;
  }
  return result;
});

function spaceIdForPane(paneId: number): SpaceId | null {
  if (!layout.value) return null;
  for (const space of layout.value.spaces) {
    if (paneId === 1_000_000 + space.id) return space.id;
    if (collectPanes(space.root).includes(paneId as PaneId)) return space.id;
  }
  return null;
}

let toastTimer: number | null = null;
function showToast(msg: string) {
  toastText.value = msg;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastText.value = null;
  }, 2200);
}

function getSlot(spaceId: number): RefreshSlot {
  let slot = refreshSlots.get(spaceId);
  if (!slot) {
    slot = { inFlight: false, pendingFull: false, pendingStatus: false, lastRun: 0, timer: null };
    refreshSlots.set(spaceId, slot);
  }
  return slot;
}

async function executeGitRefresh(space: Space, full: boolean) {
  const slot = getSlot(space.id);
  slot.inFlight = true;
  slot.lastRun = Date.now();
  const t0 = performance.now();

  try {
    const prevOid = spaceStatuses.value[space.id]?.headOid;
    const status = await invoke<RepoStatus>("git_status", { cwd: space.cwd });
    if (!isCurrentCwd(space)) return;
    spaceStatuses.value = { ...spaceStatuses.value, [space.id]: status };

    const needHistory =
      full ||
      !spaceCommits.value[space.id] ||
      (prevOid !== undefined && prevOid !== status.headOid);

    if (needHistory && status.isRepo) {
      const [commits, branches] = await Promise.all([
        invoke<CommitRow[]>("git_log", { cwd: space.cwd, limit: 150 }),
        invoke<BranchInfo[]>("git_branches", { cwd: space.cwd }).catch(() => []),
      ]);
      if (!isCurrentCwd(space)) return;
      spaceCommits.value = { ...spaceCommits.value, [space.id]: commits };
      spaceBranches.value = { ...spaceBranches.value, [space.id]: branches };
    } else if (!status.isRepo) {
      spaceCommits.value = { ...spaceCommits.value, [space.id]: [] };
      spaceBranches.value = { ...spaceBranches.value, [space.id]: [] };
    }

    recordMetric("git_refresh", {
      spaceId: space.id,
      full: needHistory,
      isRepo: status.isRepo,
      changed: status.files.length,
      ms: Number((performance.now() - t0).toFixed(2)),
    });
  } catch {
    // non-git or unreadable folder
  } finally {
    slot.inFlight = false;
    if (slot.pendingFull || slot.pendingStatus) {
      const nextFull = slot.pendingFull;
      slot.pendingFull = false;
      slot.pendingStatus = false;
      scheduleGitRefresh(space, nextFull);
    }
  }
}

function scheduleGitRefresh(space: Space, full: boolean, immediate = false) {
  const slot = getSlot(space.id);
  if (slot.inFlight) {
    if (full) slot.pendingFull = true;
    else slot.pendingStatus = true;
    return;
  }

  const elapsed = Date.now() - slot.lastRun;
  if (immediate || elapsed >= 1000) {
    if (slot.timer !== null) {
      window.clearTimeout(slot.timer);
      slot.timer = null;
    }
    void executeGitRefresh(space, full);
    return;
  }

  if (full) slot.pendingFull = true;
  else slot.pendingStatus = true;

  if (slot.timer === null) {
    slot.timer = window.setTimeout(() => {
      slot.timer = null;
      const runFull = slot.pendingFull;
      slot.pendingFull = false;
      slot.pendingStatus = false;
      const current = layout.value?.spaces.find((s) => s.id === space.id);
      if (current) void executeGitRefresh(current, runFull);
    }, Math.max(50, 1000 - elapsed));
  }
}

async function ensureSpaceFiles(space: Space, force = false) {
  if (!force && spaceFiles.value[space.id]) return;
  const walkKey = `${space.id}:${space.cwd}`;
  if (fileWalkInFlight.has(walkKey)) return;
  fileWalkInFlight.add(walkKey);
  const t0 = performance.now();
  try {
    const files = await invoke<string[]>("tree_files", { cwd: space.cwd }).catch(() => []);
    if (!isCurrentCwd(space)) return;
    spaceFiles.value = { ...spaceFiles.value, [space.id]: files };
    recordMetric("tree_files", {
      spaceId: space.id,
      count: files.length,
      ms: Number((performance.now() - t0).toFixed(2)),
    });
  } finally {
    fileWalkInFlight.delete(walkKey);
  }
}

function isCurrentCwd(space: Space): boolean {
  return layout.value?.spaces.find((s) => s.id === space.id)?.cwd === space.cwd;
}

// Live shell directory per terminal (reported by the prompt hook via OSC 7).
const paneCwds = new Map<number, string>();
const followSeq = new Map<number, number>();

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const t = p.length > 3 ? p.replace(/[\\/]+$/, "") : p;
    return /^[A-Za-z]:/.test(t) ? t.toLowerCase() : t;
  };
  return norm(a) === norm(b);
}

/** Point the space (and so Review) at the repo the focused shell is standing in. */
async function followPaneCwd(paneId: number) {
  const cwd = paneCwds.get(paneId);
  const sid = spaceIdForPane(paneId);
  if (!cwd || sid === null) return;
  const isFocused = () => {
    const s = layout.value?.spaces.find((x) => x.id === sid);
    return !!s && (s.focused === paneId || paneId === 1_000_000 + sid);
  };
  if (!isFocused()) return;

  const seq = (followSeq.get(sid) ?? 0) + 1;
  followSeq.set(sid, seq);
  const root = await invoke<string>("repo_root", { cwd }).catch(() => cwd);
  if (followSeq.get(sid) !== seq || !isFocused()) return;

  const space = layout.value?.spaces.find((s) => s.id === sid);
  if (!space || samePath(root, space.cwd)) return;
  if (reviewRef.value?.hasUnsaved(sid)) {
    showToast("Save or close edited files to follow cd");
    return;
  }

  await dispatch({ type: "setSpaceCwd", spaceId: sid, cwd: root });
  const drop = <T,>(rec: Record<number, T>) => {
    const next = { ...rec };
    delete next[sid];
    return next;
  };
  spaceStatuses.value = drop(spaceStatuses.value);
  spaceCommits.value = drop(spaceCommits.value);
  spaceBranches.value = drop(spaceBranches.value);
  spaceFiles.value = drop(spaceFiles.value);
  recordMetric("space_follow_cwd", { spaceId: sid, cwd: root });

  const moved = layout.value?.spaces.find((s) => s.id === sid);
  if (!moved || !layout.value) return;
  const reviewing = layout.value.room === "review" && sid === layout.value.activeSpace;
  scheduleGitRefresh(moved, reviewing, true);
  if (reviewing) void ensureSpaceFiles(moved, true);
}

async function dispatch(op: LayoutOp) {
  const prevSpaceIds = new Set(layout.value?.spaces.map((s) => s.id) ?? []);
  const next = await invoke<LayoutState>("layout_apply", { op });
  layout.value = next;

  if (next.room === "review") {
    reviewMounted.value = true;
  }

  const livePanes = new Set<number>();
  const liveSpaces = new Set<number>();
  for (const s of next.spaces) {
    liveSpaces.add(s.id);
    for (const p of collectPanes(s.root)) livePanes.add(p);
  }
  disposeRemovedTerminals(livePanes, liveSpaces);

  for (const sid of prevSpaceIds) {
    if (!liveSpaces.has(sid)) {
      reviewRef.value?.dropSpaceState(sid);
      detectedPorts.delete(sid);
      const slot = refreshSlots.get(sid);
      if (slot?.timer !== null && slot?.timer !== undefined) window.clearTimeout(slot.timer);
      refreshSlots.delete(sid);
      const nextFiles = { ...spaceFiles.value };
      delete nextFiles[sid];
      spaceFiles.value = nextFiles;
    }
  }

  if (op.type === "focusPane") {
    void followPaneCwd(op.paneId);
  }

  if (op.type === "toggleRoom" || op.type === "setRoom" || op.type === "switchSpace" || op.type === "addSpace") {
    if (activeSpace.value) {
      scheduleGitRefresh(activeSpace.value, next.room === "review", true);
    }
  }
}

/** Like Herdr: a new Space opens where the focused shell currently is. */
function addNewSpace() {
  const s = activeSpace.value;
  const cwd = (s && paneCwds.get(s.focused)) || s?.cwd || "";
  void dispatch({ type: "addSpace", name: "", cwd });
}

async function openFolderAsSpace() {
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select project folder",
  });
  if (typeof selected === "string" && selected.trim()) {
    await dispatch({ type: "addSpace", name: "", cwd: selected });
  }
}

function setRoom(room: Room) {
  if (!layout.value || layout.value.room === room) return;
  void dispatch({ type: "setRoom", room });
}

async function openReviewView(view: ReviewView) {
  reviewMounted.value = true;
  if (layout.value && layout.value.room !== "review") {
    await dispatch({ type: "setRoom", room: "review" });
  }
  await nextTick();
  reviewRef.value?.showView(view);
}

async function openFileInReview(relPath: string, line?: number) {
  reviewMounted.value = true;
  if (layout.value && layout.value.room !== "review") {
    await dispatch({ type: "setRoom", room: "review" });
  }
  await nextTick();
  void reviewRef.value?.openFileAt(relPath, line);
}

function normalizeLinkPath(rawPath: string, spaceCwd: string): string {
  const cleanRaw = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const cleanCwd = spaceCwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (cleanRaw.toLowerCase().startsWith(cleanCwd.toLowerCase() + "/")) {
    return cleanRaw.slice(cleanCwd.length + 1);
  }
  return cleanRaw;
}

function onRailWidthCommit(width: number) {
  railWidth.value = width;
  document.documentElement.style.setProperty("--rail-w", `${width}px`);
  writeStoredNumber("sb.rail.w", width);
  flushAllVisiblePtySizes();
}

function resetRailWidth() {
  onRailWidthCommit(216);
}

function onKeydownCapture(e: KeyboardEvent) {
  if (e.repeat || !layout.value || !activeSpace.value) return;
  const target = e.target;
  const inTerminal = target instanceof Element && Boolean(target.closest(".xterm"));
  const action = matchAppAction(e, isMac.value, layout.value.room, inTerminal);
  if (!action) return;

  e.preventDefault();
  e.stopPropagation();

  const focused = activeSpace.value.focused;
  if (action === "toggleRoom") {
    void dispatch({ type: "toggleRoom" });
  } else if (action === "setRunRoom") {
    setRoom("run");
  } else if (action === "setReviewRoom") {
    setRoom("review");
  } else if (action === "newSpace") {
    addNewSpace();
  } else if (action === "openFolder") {
    void openFolderAsSpace();
  } else if (action === "splitRight") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "row" });
  } else if (action === "splitBottom") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "column" });
  } else if (action === "closePane") {
    if (layout.value.room === "run") {
      void dispatch({ type: "closePane", paneId: focused });
    } else {
      reviewRef.value?.closeActiveTabOrDrawer();
    }
  } else if (action === "toggleSidebar") {
    reviewRef.value?.toggleSidebar();
  } else if (action === "showExplorer") {
    void openReviewView("explorer");
  } else if (action === "showSearch") {
    void openReviewView("search");
  } else if (action === "showGit") {
    void openReviewView("git");
  } else if (action === "toggleDrawer") {
    drawerOpen.value = !drawerOpen.value;
  } else if (action === "saveFile") {
    void reviewRef.value?.saveActive();
  } else if (action === "quickOpen") {
    if (!quickOpenVisible.value) {
      void ensureSpaceFiles(activeSpace.value);
    }
    quickOpenVisible.value = !quickOpenVisible.value;
  }
}

let portTimer: number | null = null;
let pollingPorts = false;

async function pollDetectedPorts() {
  if (pollingPorts) return;
  pollingPorts = true;
  try {
    for (const [sid, set] of detectedPorts.entries()) {
      const alive: number[] = [];
      for (const port of set) {
        const ok = await invoke<boolean>("port_open", { port });
        if (ok) alive.push(port);
      }
      livePorts.value = { ...livePorts.value, [sid]: alive.sort((a, b) => a - b) };
    }
  } finally {
    pollingPorts = false;
  }
}

function onWindowFocus() {
  if (activeSpace.value) {
    scheduleGitRefresh(activeSpace.value, layout.value?.room === "review");
  }
}

onMounted(async () => {
  document.documentElement.style.setProperty("--rail-w", `${railWidth.value}px`);
  installErrorMetricHooks();
  requestAnimationFrame(() => {
    const ms = Number(performance.now().toFixed(2));
    firstPaintMs.value = ms;
    recordMetric("first_paint", { ms });
  });

  bootInfo.value = await invoke<BootInfo>("boot_info");
  layout.value = await invoke<LayoutState>("layout_state");
  if (layout.value.room === "review") {
    reviewMounted.value = true;
  }
  recordMetric("boot_ready", {
    os: bootInfo.value.os,
    arch: bootInfo.value.arch,
    pid: bootInfo.value.pid,
    spaces: layout.value.spaces.length,
    ms: Number(performance.now().toFixed(2)),
  });

  // Expose lightweight runtime probe for local verification harness (scripts/verify-app.mjs).
  (window as unknown as Record<string, unknown>).__sidebenchProbe = () => ({
    room: layout.value?.room ?? null,
    activeSpace: layout.value?.activeSpace ?? null,
    spaceCount: layout.value?.spaces.length ?? 0,
    railCompact: railCompact.value,
    railWidth: railWidth.value,
    ...getTerminalPoolStats(),
  });
  (window as unknown as Record<string, unknown>).__sidebenchDispatch = (op: LayoutOp) =>
    dispatch(op);

  configureTerminals({
    isMac: bootInfo.value.os === "macos",
    getRoom: () => layout.value?.room ?? "run",
    events: {
      onAgentState: (sessionId, state) => {
        if (paneStates.value[sessionId] !== state) {
          paneStates.value = { ...paneStates.value, [sessionId]: state };
        }
      },
      onPortDetected: (sessionId, port) => {
        const sid = spaceIdForPane(sessionId);
        if (sid === null) return;
        const set = detectedPorts.get(sid) ?? new Set<number>();
        if (!set.has(port)) {
          set.add(port);
          detectedPorts.set(sid, set);
          void pollDetectedPorts();
        }
      },
      onOutputSettled: (sessionId) => {
        const sid = spaceIdForPane(sessionId);
        if (sid === null || !layout.value) return;
        const space = layout.value.spaces.find((s) => s.id === sid);
        // Settle triggers lightweight status only; full log/branches refresh only if HEAD changed.
        if (space) scheduleGitRefresh(space, false);
      },
      onFileLink: (sessionId, rawPath, line) => {
        const sid = spaceIdForPane(sessionId);
        const space = layout.value?.spaces.find((s) => s.id === sid) ?? activeSpace.value;
        if (!space) return;
        void openFileInReview(normalizeLinkPath(rawPath, space.cwd), line);
      },
      onCwdChange: (sessionId, cwd) => {
        paneCwds.set(sessionId, cwd);
        void followPaneCwd(sessionId);
      },
    },
  });

  window.addEventListener("keydown", onKeydownCapture, { capture: true });
  window.addEventListener("focus", onWindowFocus);
  portTimer = window.setInterval(() => void pollDetectedPorts(), 3000);

  // Lightweight git status only on boot (never walk $HOME tree_files eagerly).
  for (const s of layout.value.spaces) {
    scheduleGitRefresh(s, layout.value.room === "review" && s.id === layout.value.activeSpace, true);
  }

  // Prefetch ReviewRoom chunk while idle so the first room toggle stays instant.
  window.setTimeout(() => {
    void loadReviewRoom();
  }, 350);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydownCapture, { capture: true });
  window.removeEventListener("focus", onWindowFocus);
  if (portTimer !== null) window.clearInterval(portTimer);
});
</script>

<template>
  <div v-if="layout && activeSpace" class="shell">
    <header class="topbar">
      <div class="group">
        <span class="wordmark">Sidebench</span>
        <span class="muted mono">{{ activeSpace.name }}</span>
      </div>

      <div class="group">
        <div class="seg" role="tablist" aria-label="Room">
          <button
            class="seg-btn"
            :data-active="layout.room === 'run'"
            @click="setRoom('run')"
          >
            Run
          </button>
          <button
            class="seg-btn"
            :data-active="layout.room === 'review'"
            @click="setRoom('review')"
          >
            Review
            <span
              v-if="(dirtyCountsMap[activeSpace.id] ?? 0) > 0"
              class="dirty-count mono"
            >
              {{ dirtyCountsMap[activeSpace.id] }}
            </span>
          </button>
        </div>
        <span class="kbd mono" title="Toggle Run / Review (also Alt+1 / Alt+2 or Ctrl+Shift+Y)">{{ roomHint }}</span>
      </div>

      <div class="group">
        <span class="muted mono">{{ branchesMap[activeSpace.id] || "" }}</span>
      </div>
    </header>

    <div class="workspace">
      <SpacesRail
        :spaces="layout.spaces"
        :active-space="layout.activeSpace"
        :branches="branchesMap"
        :dirty-counts="dirtyCountsMap"
        :agent-states="spaceAgentStates"
        :ports="livePorts"
        :new-space-hint="newSpaceHint"
        :compact="railCompact"
        :width="railWidth"
        :allow-compact-toggle="layout.room === 'review'"
        @switch-space="dispatch({ type: 'switchSpace', spaceId: $event })"
        @add-space="addNewSpace"
        @close-space="dispatch({ type: 'closeSpace', spaceId: $event })"
        @resize-width="onRailWidthCommit"
        @reset-width="resetRailWidth"
        @toggle-compact="railExpandedInReview = !railExpandedInReview"
      />

      <!--
        Run rooms stay anchored at --rail-w so minimizing the rail in Review
        NEVER resizes or triggers SIGWINCH/pty_resize on active terminals.
      -->
      <section
        v-for="space in layout.spaces"
        :key="space.id"
        class="room run-stage"
        :data-visible="layout.room === 'run' && space.id === layout.activeSpace"
      >
        <SplitTree
          :node="space.root"
          :space-id="space.id"
          :cwd="space.cwd"
          :focused="space.focused"
          :visible="layout.room === 'run' && space.id === layout.activeSpace"
          :can-close="false"
          :pinned="space.pinned"
          :pane-states="paneStates"
          @focus="dispatch({ type: 'focusPane', paneId: $event })"
          @split="(paneId: PaneId, axis: SplitAxis) => dispatch({ type: 'splitPane', paneId, axis })"
          @close="dispatch({ type: 'closePane', paneId: $event })"
          @pin="(paneId: PaneId, command: string | null) => dispatch({ type: 'pinPane', paneId, command })"
        />
      </section>

      <!-- Review room expands cleanly to 54px right edge of the compact Spaces rail -->
      <section
        class="room review-stage"
        :data-visible="layout.room === 'review'"
        :data-compact-rail="railCompact"
        aria-label="Review room"
      >
        <ReviewRoom
          v-if="reviewMounted"
          ref="reviewRef"
          :space="activeSpace"
          :visible="layout.room === 'review'"
          :drawer-open="drawerOpen"
          :status="spaceStatuses[activeSpace.id] ?? null"
          :commits="spaceCommits[activeSpace.id] ?? []"
          :branches="spaceBranches[activeSpace.id] ?? []"
          :files="spaceFiles[activeSpace.id] ?? []"
          @toggle-drawer="drawerOpen = !drawerOpen"
          @refresh-git="scheduleGitRefresh(activeSpace, true, true)"
          @refresh-files="ensureSpaceFiles(activeSpace, true)"
          @ensure-files="ensureSpaceFiles(activeSpace, false)"
          @toast="showToast"
        />
      </section>

      <div v-if="toastText" class="toast toast-enter mono">{{ toastText }}</div>
    </div>

    <footer class="statusbar mono">
      <span>{{ activeSpace.cwd }}</span>
      <span>first paint {{ firstPaintMs ?? "—" }} ms</span>
    </footer>

    <QuickOpen
      :open="quickOpenVisible"
      :files="spaceFiles[activeSpace.id] ?? []"
      @close="quickOpenVisible = false"
      @select="(p) => openFileInReview(p)"
    />
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--bg-canvas);
}

.topbar {
  height: 36px;
  flex: 0 0 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  background: var(--bg-rail);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
}

.group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.wordmark {
  font-weight: 600;
  letter-spacing: -0.01em;
}

.muted {
  color: var(--ink-muted);
  font-size: 11px;
}

.kbd {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}

.seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 12px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-secondary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

.seg-btn:active {
  transform: scale(0.97);
}

.seg-btn[data-active="true"] {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.dirty-count {
  font-size: 10px;
  color: var(--status-waiting);
}

.workspace {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  display: flex;
  overflow: hidden;
}

.room {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  visibility: hidden;
  pointer-events: none;
}

.run-stage {
  left: var(--rail-w, 216px);
}

.review-stage {
  left: var(--rail-w, 216px);
}

.review-stage[data-compact-rail="true"] {
  left: 54px;
}

.room[data-visible="true"] {
  visibility: visible;
  pointer-events: auto;
}

.toast {
  position: absolute;
  bottom: 14px;
  right: 14px;
  z-index: 30;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  color: var(--ink-primary);
  font-size: 11px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  animation: toast-in 180ms var(--ease-out-expo);
}

@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .toast {
    animation: toast-fade 120ms ease;
  }
  @keyframes toast-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
}

.statusbar {
  height: 22px;
  flex: 0 0 22px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--bg-rail);
  border-top: 1px solid var(--border-subtle);
  color: var(--ink-muted);
  font-size: 11px;
}
</style>
