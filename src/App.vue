<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";

interface BootInfo {
  appVersion: string;
  os: string;
  arch: string;
  pid: number;
}

type Room = "run" | "review";

const room = ref<Room>("run");
const drawerOpen = ref(false);
const bootInfo = ref<BootInfo | null>(null);
const firstPaintMs = ref<number | null>(null);
const lastToggleMs = ref<number | null>(null);

function switchRoom(next: Room) {
  if (room.value === next) return;
  const t0 = performance.now();
  room.value = next;
  requestAnimationFrame(() => {
    lastToggleMs.value = Number((performance.now() - t0).toFixed(2));
  });
}

function onKeydown(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "`") {
    e.preventDefault();
    switchRoom(room.value === "run" ? "review" : "run");
  } else if (mod && (e.key === "j" || e.key === "J") && room.value === "review") {
    e.preventDefault();
    drawerOpen.value = !drawerOpen.value;
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  requestAnimationFrame(() => {
    firstPaintMs.value = Number(performance.now().toFixed(2));
  });
  try {
    bootInfo.value = await invoke<BootInfo>("boot_info");
  } catch {
    bootInfo.value = null;
  }
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <div class="group">
        <span class="wordmark">Sidebench</span>
        <span class="muted mono">Slice 0</span>
      </div>

      <div class="seg" role="tablist" aria-label="Room">
        <button
          class="seg-btn"
          :data-active="room === 'run'"
          @click="switchRoom('run')"
        >
          Run
        </button>
        <button
          class="seg-btn"
          :data-active="room === 'review'"
          @click="switchRoom('review')"
        >
          Review
        </button>
      </div>

      <div class="group mono muted">
        <span v-if="bootInfo">{{ bootInfo.os }}/{{ bootInfo.arch }} · pid {{ bootInfo.pid }}</span>
        <span v-else>browser preview</span>
      </div>
    </header>

    <div class="workspace">
      <aside class="rail">
        <div class="rail-label">Spaces</div>
        <div class="rail-empty">Slice 3 mounts Spaces here.</div>
      </aside>

      <main class="stage">
        <!-- Both rooms stay mounted; visibility toggle keeps terminals alive at 0 ms -->
        <section class="room" :data-visible="room === 'run'" aria-label="Run room">
          <div class="placeholder">
            <div class="title">Run Room</div>
            <p class="desc">Slice 1 connects ConPTY/POSIX PTY to xterm.js here.</p>
            <p class="hint mono">Press Ctrl+` (Cmd+` on macOS) to flip rooms.</p>
          </div>
        </section>

        <section class="room room-review" :data-visible="room === 'review'" aria-label="Review room">
          <div class="placeholder">
            <div class="title">Review Room</div>
            <p class="desc">Slice 4 mounts Changes, Git Graph, and editable CodeMirror 6 diff here.</p>
            <button class="action" @click="drawerOpen = !drawerOpen">
              {{ drawerOpen ? "Close" : "Open" }} Quick Shell (Mod+J)
            </button>
          </div>
          <div class="drawer" :data-open="drawerOpen">
            <div class="drawer-inner mono muted">Quick Shell drawer (Slice 1 PTY)</div>
          </div>
        </section>
      </main>
    </div>

    <footer class="statusbar mono">
      <span>room: {{ room }}</span>
      <span>
        first paint: {{ firstPaintMs ?? "—" }} ms
        <template v-if="lastToggleMs !== null"> · last toggle: {{ lastToggleMs }} ms</template>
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

.seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-btn {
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

.workspace {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

.rail {
  width: 200px;
  flex: 0 0 200px;
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-muted);
}

.rail-empty {
  color: var(--ink-muted);
  font-size: 11px;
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
  gap: 8px;
  text-align: center;
  padding: 24px;
}

.title {
  font-size: 14px;
  font-weight: 600;
}

.desc {
  margin: 0;
  color: var(--ink-secondary);
}

.hint {
  margin: 0;
  color: var(--ink-muted);
  font-size: 11px;
}

.action {
  margin-top: 4px;
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font: inherit;
  cursor: pointer;
  transition: transform 150ms var(--ease-out);
}

.action:active {
  transform: scale(0.96);
}

.drawer {
  flex: 0 0 auto;
  max-height: 0;
  opacity: 0;
  overflow: hidden;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-rail);
  transition: max-height var(--dur-close) var(--ease-out), opacity var(--dur-close) ease;
}

.drawer[data-open="true"] {
  max-height: 160px;
  opacity: 1;
  transition: max-height var(--dur-open) var(--ease-out), opacity var(--dur-open) ease;
}

.drawer-inner {
  padding: 12px;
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
