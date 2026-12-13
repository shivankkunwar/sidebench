<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import SpacesRail from "./components/SpacesRail.vue";
import SplitTree from "./components/SplitTree.vue";
import ReviewRoom from "./components/ReviewRoom.vue";
import QuickOpen from "./components/QuickOpen.vue";
import WorkspaceSearch from "./components/WorkspaceSearch.vue";
import { matchAppAction } from "./lib/keymap";
import { installErrorMetricHooks, recordMetric } from "./lib/metrics";
import { configureTerminals, disposeRemovedTerminals } from "./lib/terminals";
import type {
  AgentState,
  BootInfo,
  BranchInfo,
  CommitRow,
  LayoutOp,
  LayoutState,
  PaneId,
  RepoStatus,
  Room,
  Space,
  SpaceId,
  SplitAxis,
  SplitNode,
} from "./lib/types";

const layout = ref<LayoutState | null>(null);
const bootInfo = ref<BootInfo | null>(null);
const drawerOpen = ref(false);
const quickOpenVisible = ref(false);
const searchVisible = ref(false);
const toastText = ref<string | null>(null);
const firstPaintMs = ref<number | null>(null);

const reviewRef = ref<InstanceType<typeof ReviewRoom> | null>(null);

const spaceStatuses = shallowRef<Record<number, RepoStatus>>({});
const spaceCommits = shallowRef<Record<number, CommitRow[]>>({});
const spaceBranches = shallowRef<Record<number, BranchInfo[]>>({});
const spaceFiles = shallowRef<Record<number, string[]>>({});

const paneStates = ref<Record<number, AgentState>>({});
const detectedPorts = new Map<number, Set<number>>();
const livePorts = ref<Record<number, number[]>>({});

const isMac = computed(() => bootInfo.value?.os === "macos");
const newSpaceHint = computed(() => (isMac.value ? "⌘N" : "Ctrl+Shift+N"));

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

async function refreshSpace(space: Space, includeFiles = false) {
  const t0 = performance.now();
  try {
    const [status, commits, branches] = await Promise.all([
      invoke<RepoStatus>("git_status", { cwd: space.cwd }),
      invoke<CommitRow[]>("git_log", { cwd: space.cwd, limit: 150 }),
      invoke<BranchInfo[]>("git_branches", { cwd: space.cwd }).catch(() => []),
    ]);
    spaceStatuses.value = { ...spaceStatuses.value, [space.id]: status };
    spaceCommits.value = { ...spaceCommits.value, [space.id]: commits };
    spaceBranches.value = { ...spaceBranches.value, [space.id]: branches };

    if (includeFiles || !spaceFiles.value[space.id]) {
      const files = await invoke<string[]>("tree_files", { cwd: space.cwd }).catch(() => []);
      spaceFiles.value = { ...spaceFiles.value, [space.id]: files };
    }
    recordMetric("git_refresh", {
      spaceId: space.id,
      isRepo: status.isRepo,
      changed: status.files.length,
      commits: commits.length,
      files: spaceFiles.value[space.id]?.length ?? 0,
      ms: Number((performance.now() - t0).toFixed(2)),
    });
  } catch {
    // non-git or unreadable folder
  }
}

async function refreshAllSpacesStatus() {
  if (!layout.value) return;
  for (const s of layout.value.spaces) {
    const st = await invoke<RepoStatus>("git_status", { cwd: s.cwd }).catch(() => null);
    if (st) {
      spaceStatuses.value = { ...spaceStatuses.value, [s.id]: st };
    }
  }
  if (activeSpace.value) {
    await refreshSpace(activeSpace.value, true);
  }
}

async function dispatch(op: LayoutOp) {
  const next = await invoke<LayoutState>("layout_apply", { op });
  layout.value = next;

  const live = new Set<number>();
  for (const s of next.spaces) {
    for (const p of collectPanes(s.root)) live.add(p);
  }
  disposeRemovedTerminals(live);

  if (op.type === "toggleRoom" || op.type === "setRoom" || op.type === "switchSpace") {
    if (activeSpace.value) {
      void refreshSpace(activeSpace.value, op.type === "switchSpace");
    }
  } else if (op.type === "addSpace" && activeSpace.value) {
    void refreshSpace(activeSpace.value, true);
  }
}

async function addNewSpace() {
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

function openFileInReview(relPath: string, line?: number) {
  void dispatch({ type: "setRoom", room: "review" }).then(() => {
    void reviewRef.value?.openFileAt(relPath, line);
  });
}

function normalizeLinkPath(rawPath: string, spaceCwd: string): string {
  const cleanRaw = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const cleanCwd = spaceCwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (cleanRaw.toLowerCase().startsWith(cleanCwd.toLowerCase() + "/")) {
    return cleanRaw.slice(cleanCwd.length + 1);
  }
  return cleanRaw;
}

function onKeydownCapture(e: KeyboardEvent) {
  if (e.repeat || !layout.value || !activeSpace.value) return;
  const action = matchAppAction(e, isMac.value, layout.value.room);
  if (!action) return;

  e.preventDefault();
  e.stopPropagation();

  const focused = activeSpace.value.focused;
  if (action === "toggleRoom") {
    void dispatch({ type: "toggleRoom" });
  } else if (action === "newSpace") {
    void addNewSpace();
  } else if (action === "splitRight") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "row" });
  } else if (action === "splitBottom") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "column" });
  } else if (action === "closePane") {
    if (layout.value.room === "run") {
      void dispatch({ type: "closePane", paneId: focused });
    } else {
      reviewRef.value?.closeActiveTab();
    }
  } else if (action === "toggleDrawer") {
    drawerOpen.value = !drawerOpen.value;
  } else if (action === "saveFile") {
    void reviewRef.value?.saveActive();
  } else if (action === "quickOpen") {
    searchVisible.value = false;
    quickOpenVisible.value = !quickOpenVisible.value;
  } else if (action === "searchWorkspace") {
    quickOpenVisible.value = false;
    searchVisible.value = !searchVisible.value;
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
    void refreshSpace(activeSpace.value, false);
  }
}

onMounted(async () => {
  installErrorMetricHooks();
  requestAnimationFrame(() => {
    const ms = Number(performance.now().toFixed(2));
    firstPaintMs.value = ms;
    recordMetric("first_paint", { ms });
  });

  bootInfo.value = await invoke<BootInfo>("boot_info");
  layout.value = await invoke<LayoutState>("layout_state");
  recordMetric("boot_ready", {
    os: bootInfo.value.os,
    arch: bootInfo.value.arch,
    pid: bootInfo.value.pid,
    spaces: layout.value.spaces.length,
    ms: Number(performance.now().toFixed(2)),
  });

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
        if (space) void refreshSpace(space, false);
      },
      onFileLink: (sessionId, rawPath, line) => {
        const sid = spaceIdForPane(sessionId);
        const space = layout.value?.spaces.find((s) => s.id === sid) ?? activeSpace.value;
        if (!space) return;
        openFileInReview(normalizeLinkPath(rawPath, space.cwd), line);
      },
    },
  });

  window.addEventListener("keydown", onKeydownCapture, { capture: true });
  window.addEventListener("focus", onWindowFocus);
  portTimer = window.setInterval(() => void pollDetectedPorts(), 3000);

  void refreshAllSpacesStatus();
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
        <span class="kbd mono">Ctrl+`</span>
      </div>

      <div class="group">
        <button class="top-btn mono" title="Quick Open" @click="quickOpenVisible = true">Files</button>
        <button class="top-btn mono" title="Workspace Search" @click="searchVisible = true">Find</button>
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
        @switch-space="dispatch({ type: 'switchSpace', spaceId: $event })"
        @add-space="addNewSpace"
        @close-space="dispatch({ type: 'closeSpace', spaceId: $event })"
      />

      <main class="stage">
        <section
          v-for="space in layout.spaces"
          :key="space.id"
          class="room"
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

        <section
          class="room"
          :data-visible="layout.room === 'review'"
          aria-label="Review room"
        >
          <ReviewRoom
            ref="reviewRef"
            :space="activeSpace"
            :visible="layout.room === 'review'"
            :drawer-open="drawerOpen"
            :status="spaceStatuses[activeSpace.id] ?? null"
            :commits="spaceCommits[activeSpace.id] ?? []"
            :branches="spaceBranches[activeSpace.id] ?? []"
            :files="spaceFiles[activeSpace.id] ?? []"
            @toggle-drawer="drawerOpen = !drawerOpen"
            @refresh-all="refreshSpace(activeSpace, true)"
            @toast="showToast"
          />
        </section>

        <div v-if="toastText" class="toast mono">{{ toastText }}</div>
      </main>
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

    <WorkspaceSearch
      :open="searchVisible"
      :cwd="activeSpace.cwd"
      @close="searchVisible = false"
      @select="(p, line) => openFileInReview(p, line)"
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

.top-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--ink-secondary);
  font-size: 11px;
  cursor: pointer;
}

.top-btn:hover {
  background: var(--bg-elevated);
  color: var(--ink-primary);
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
  display: flex;
}

.stage {
  flex: 1 1 auto;
  position: relative;
  min-width: 0;
  min-height: 0;
}

.room {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  visibility: hidden;
  pointer-events: none;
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
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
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
