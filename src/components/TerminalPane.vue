<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import type { AgentState, PaneId, SpaceId, SplitAxis } from "../lib/types";
import {
  fitTerminal,
  focusTerminal,
  mountTerminal,
  setTerminalVisibility,
} from "../lib/terminals";

const props = defineProps<{
  paneId: PaneId;
  spaceId: SpaceId;
  cwd: string;
  focused: boolean;
  visible: boolean;
  canClose: boolean;
  pinnedCmd?: string;
  agentState: AgentState;
}>();

const emit = defineEmits<{
  focus: [id: PaneId];
  split: [id: PaneId, axis: SplitAxis];
  close: [id: PaneId];
  pin: [id: PaneId, command: string | null];
}>();

const slotRef = ref<HTMLElement | null>(null);
const pinning = ref(false);
const pinDraft = ref("claude");
let observer: ResizeObserver | null = null;
let rafId: number | null = null;

function scheduleFit() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    fitTerminal(props.paneId, false);
  });
}

function togglePin() {
  if (props.pinnedCmd) {
    emit("pin", props.paneId, null);
    return;
  }
  pinDraft.value = "claude";
  pinning.value = !pinning.value;
}

function submitPin() {
  if (pinDraft.value.trim()) {
    emit("pin", props.paneId, pinDraft.value.trim());
  }
  pinning.value = false;
}

onMounted(async () => {
  if (!slotRef.value) return;
  await mountTerminal({
    id: props.paneId,
    spaceId: props.spaceId,
    cwd: props.cwd,
    slot: slotRef.value,
    visible: props.visible,
    startupCmd: props.pinnedCmd,
  });
  observer = new ResizeObserver(scheduleFit);
  observer.observe(slotRef.value);
  if (props.focused && props.visible) {
    focusTerminal(props.paneId);
  }
});

watch(
  () => props.visible,
  (vis) => {
    setTerminalVisibility(props.paneId, vis);
    if (vis && props.focused) {
      requestAnimationFrame(() => focusTerminal(props.paneId));
    }
  }
);

watch(
  () => props.focused,
  (isFocused) => {
    if (isFocused && props.visible) {
      focusTerminal(props.paneId);
    }
  }
);

onUnmounted(() => {
  observer?.disconnect();
  if (rafId !== null) cancelAnimationFrame(rafId);
});
</script>

<template>
  <section
    class="pane"
    :data-focused="focused"
    @mousedown="emit('focus', paneId)"
  >
    <header class="pane-bar">
      <div class="pane-title">
        <span class="dot" :data-state="agentState" />
        <span class="mono">shell #{{ paneId }}</span>
        <span v-if="pinnedCmd" class="pin-badge mono" :title="`Pinned: ${pinnedCmd}`">
          {{ pinnedCmd }}
        </span>
      </div>
      <div class="pane-actions">
        <input
          v-if="pinning"
          v-model="pinDraft"
          class="pin-input mono"
          autofocus
          placeholder="claude or npm run dev"
          @keydown.enter.stop="submitPin"
          @keydown.escape.stop="pinning = false"
        />
        <button class="bar-btn" title="Pin startup command" @click.stop="togglePin">
          {{ pinnedCmd ? "Unpin" : "Pin" }}
        </button>
        <button class="bar-btn" title="Split right (Alt+D / Cmd+D)" @click.stop="emit('split', paneId, 'row')">
          Split R
        </button>
        <button class="bar-btn" title="Split bottom (Alt+Shift+D / Cmd+Shift+D)" @click.stop="emit('split', paneId, 'column')">
          Split B
        </button>
        <button
          v-if="canClose"
          class="bar-btn"
          title="Close pane (Alt+W / Cmd+W)"
          @click.stop="emit('close', paneId)"
        >
          ×
        </button>
      </div>
    </header>
    <div ref="slotRef" class="pane-slot" />
  </section>
</template>

<style scoped>
.pane {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: #0e0e0e;
  overflow: hidden;
  transition: background-color 140ms ease;
}

.pane[data-focused="true"] {
  background: #121212;
}

.pane-bar {
  position: relative;
  height: 26px;
  flex: 0 0 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 9px;
  background: oklch(10.5% 0 0);
  border-bottom: 1px solid oklch(100% 0 0 / 0.08);
  user-select: none;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.pane[data-focused="true"] .pane-bar {
  background: oklch(13% 0 0);
  border-bottom-color: oklch(100% 0 0 / 0.14);
}

.pane[data-focused="true"] .pane-bar::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 1.5px;
  background: #007acc;
}

.pane-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--ink-muted);
  min-width: 0;
  transition: color 120ms ease;
}

.pane[data-focused="true"] .pane-title {
  color: var(--ink-primary);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-muted);
  opacity: 0.45;
}

.dot[data-state="working"] {
  background: var(--status-working);
  opacity: 1;
}

.dot[data-state="waiting"] {
  background: var(--status-waiting);
  opacity: 1;
}

.pin-badge {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-primary);
}

.pin-input {
  width: 130px;
  height: 19px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font-size: 10.5px;
  outline: none;
}

.pane-actions {
  display: flex;
  align-items: center;
  gap: 3px;
}

.bar-btn {
  height: 19px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 10.5px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .bar-btn:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.bar-btn:active {
  transform: scale(0.97);
}

.pane-slot {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  padding: 4px 6px;
  overflow: hidden;
}
</style>
