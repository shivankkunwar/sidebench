<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import SpacesRail from "./components/SpacesRail.vue";
import SplitTree from "./components/SplitTree.vue";
import { matchAppAction, modLabel } from "./lib/keymap";
import { configureTerminals, disposeRemovedTerminals } from "./lib/terminals";
import type {
  AgentState,
  BootInfo,
  LayoutOp,
  LayoutState,
  PaneId,
  Room,
  Space,
  SpaceId,
  SplitAxis,
  SplitNode,
} from "./lib/types";

const layout = ref<LayoutState | null>(null);
const bootInfo = ref<BootInfo | null>(null);
const drawerOpen = ref(false);
const firstPaintMs = ref<number | null>(null);
const lastToggleMs = ref<number | null>(null);

const branches = ref<Record<number, string>>({});
const dirtyCounts = ref<Record<number, number>>({});
const paneStates = ref<Record<number, AgentState>>({});
const detectedPorts = ref<Record<number, Set<number>>>({});
const livePorts = ref<Record<number, number[]>>({});

const isMac = computed(() => bootInfo.value?.os === "macos");
const newSpaceHint = computed(() => (isMac.value ? "⌘N" : "Ctrl+Shift+N"));
const roomHint = computed(() => `${modLabel(isMac.value)}\``);

const activeSpace = computed<Space | null>(() => {
  if (!layout.value) return null;
  return (
    layout.value.spaces.find((s) => s.id === layout.value!.activeSpace) ??
    layout.value.spaces[0] ??
    null
  );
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
    if (collectPanes(space.root).includes(paneId as PaneId)) {
      return space.id;
    }
  }
  return null;
}

async function dispatch(op: LayoutOp) {
  const t0 = performance.now();
  const next = await invoke<LayoutState>("layout_apply", { op });
  layout.value = next;

  const live = new Set<number>();
  for (const s of next.spaces) {
    for (const p of collectPanes(s.root)) live.add(p);
  }
  disposeRemovedTerminals(live);

  if (op.type === "toggleRoom" || op.type === "setRoom" || op.type === "switchSpace") {
    requestAnimationFrame(() => {
      lastToggleMs.value = Number((performance.now() - t0).toFixed(2));
    });
  }
}

async function addNewSpace() {
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select project folder",
  });
  if (typeof selected === "string" && selected.trim()) {
    const parts = selected.replace(/[\\/]+$/, "").split(/[\\/]/);
    const name = parts[parts.length - 1] || "workspace";
    await dispatch({ type: "addSpace", name, cwd: selected });
  }
}

function setRoom(room: Room) {
  if (!layout.value || layout.value.room === room) return;
  void dispatch({ type: "setRoom", room });
}

function onKeydownCapture(e: KeyboardEvent) {
  if (!layout.value || !activeSpace.value) return;
  const action = matchAppAction(e, isMac.value, layout.value.room);
  if (!action) return;

  e.preventDefault();
  e.stopPropagation();

  const focused = activeSpace.value.focused;
  if (action === "toggleRoom") {
    void dispatch({ type: "toggleRoom" });
  } else if (action === "newSpace") {
    void addNewSpace();
  } else if (action === "splitRight" && layout.value.room === "run") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "row" });
  } else if (action === "splitBottom" && layout.value.room === "run") {
    void dispatch({ type: "splitPane", paneId: focused, axis: "column" });
  } else if (action === "closePane" && layout.value.room === "run") {
    void dispatch({ type: "closePane", paneId: focused });
  } else if (action === "toggleDrawer" && layout.value.room === "review") {
    drawerOpen.value = !drawerOpen.value;
  }
}

let portTimer: number | null = null;

async function pollDetectedPorts() {
  const entries = Object.entries(detectedPorts.value);
  for (const [sidStr, set] of entries) {
    const sid = Number(sidStr);
    const alive: number[] = [];
    for (const port of set) {
      const ok = await invoke<boolean>("port_open", { port });
      if (ok) alive.push(port);
      else set.delete(port);
    }
    livePorts.value = { ...livePorts.value, [sid]: alive.sort((a, b) => a - b) };
  }
}

onMounted(async () => {
  requestAnimationFrame(() => {
    firstPaintMs.value = Number(performance.now().toFixed(2));
  });

  bootInfo.value = await invoke<BootInfo>("boot_info");
  layout.value = await invoke<LayoutState>("layout_state");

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
        const set = detectedPorts.value[sid] ?? new Set<number>();
        set.add(port);
        detectedPorts.value[sid] = set;
        void pollDetectedPorts();
      },
      onOutputSettled: () => {},
      onFileLink: () => {
        if (layout.value?.room !== "review") {
          void dispatch({ type: "setRoom", room: "review" });
        }
      },
    },
  });

  window.addEventListener("keydown", onKeydownCapture, { capture: true });
  portTimer = window.setInterval(() => void pollDetectedPorts(), 3000);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydownCapture, { capture: true });
  if (portTimer !== null) window.clearInterval(portTimer);
});
</script>

<template>
  <div v-if="layout" class="shell">
    <header class="topbar">
      <div class="group">
        <span class="wordmark">Sidebench</span>
        <span v-if="activeSpace" class="muted mono">{{ activeSpace.name }}</span>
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
              v-if="activeSpace && (dirtyCounts[activeSpace.id] ?? 0) > 0"
              class="dirty-count mono"
            >
              {{ dirtyCounts[activeSpace.id] }}
            </span>
          </button>
        </div>
        <span class="kbd mono">{{ roomHint }}</span>
      </div>

      <div class="group mono muted">
        <span v-if="bootInfo">{{ bootInfo.os }}/{{ bootInfo.arch }}</span>
      </div>
    </header>

    <div class="workspace">
      <SpacesRail
        :spaces="layout.spaces"
        :active-space="layout.activeSpace"
        :branches="branches"
        :dirty-counts="dirtyCounts"
        :agent-states="spaceAgentStates"
        :ports="livePorts"
        :new-space-hint="newSpaceHint"
        @switch-space="dispatch({ type: 'switchSpace', spaceId: $event })"
        @add-space="addNewSpace"
        @close-space="dispatch({ type: 'closeSpace', spaceId: $event })"
      />

      <main class="stage">
        <!-- Every Space stays mounted; visibility switching gives 0 ms toggle without losing PTYs -->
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
          <div class="placeholder">
            <div class="title">Review Room</div>
            <p class="muted">Changes, Git Graph, Explorer, and editable side-by-side diff arrive in Wave 3.</p>
          </div>
        </section>
      </main>
    </div>

    <footer class="statusbar mono">
      <span>{{ activeSpace?.cwd }}</span>
      <span>
        first paint {{ firstPaintMs ?? "—" }} ms
        <template v-if="lastToggleMs !== null"> · switch {{ lastToggleMs }} ms</template>
      </span>
    </footer>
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

.placeholder {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.title {
  font-size: 14px;
  font-weight: 600;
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
