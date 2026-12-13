<script setup lang="ts">
import { computed, ref } from "vue";
import type { AgentState, PaneId, SpaceId, SplitAxis, SplitNode } from "../lib/types";
import { readStoredNumber, startPointerResize, writeStoredNumber } from "../lib/resize";
import { flushAllVisiblePtySizes } from "../lib/terminals";
import TerminalPane from "./TerminalPane.vue";

const props = defineProps<{
  node: SplitNode;
  spaceId: SpaceId;
  treePath?: string;
  cwd: string;
  focused: PaneId;
  visible: boolean;
  canClose: boolean;
  pinned: Record<string, string>;
  paneStates: Record<number, AgentState>;
}>();

const emit = defineEmits<{
  focus: [id: PaneId];
  split: [id: PaneId, axis: SplitAxis];
  close: [id: PaneId];
  pin: [id: PaneId, command: string | null];
}>();

const pathKey = computed(() => `sb.split.${props.spaceId}.${props.treePath ?? "r"}`);
const initialRatio = readStoredNumber(pathKey.value, 50, 15, 85);
const committedRatio = ref(initialRatio);

const containerRef = ref<HTMLElement | null>(null);
const firstBranchRef = ref<HTMLElement | null>(null);
const secondBranchRef = ref<HTMLElement | null>(null);

function applyDomRatio(pct: number) {
  if (firstBranchRef.value) firstBranchRef.value.style.flexBasis = `${pct}%`;
  if (secondBranchRef.value) secondBranchRef.value.style.flexBasis = `${100 - pct}%`;
}

function beginResize(e: PointerEvent) {
  if (props.node.type !== "split" || !containerRef.value) return;
  const axis = props.node.axis;
  const rect = containerRef.value.getBoundingClientRect();
  let latest = committedRatio.value;

  startPointerResize({
    event: e,
    axis,
    onMove: (ev) => {
      const pct =
        axis === "row"
          ? ((ev.clientX - rect.left) / rect.width) * 100
          : ((ev.clientY - rect.top) / rect.height) * 100;
      latest = Math.max(15, Math.min(85, pct));
      // Write directly to DOM during drag to avoid Vue re-renders per frame.
      applyDomRatio(latest);
    },
    onEnd: () => {
      committedRatio.value = latest;
      writeStoredNumber(pathKey.value, latest);
      flushAllVisiblePtySizes();
    },
  });
}

function resetRatio() {
  committedRatio.value = 50;
  applyDomRatio(50);
  writeStoredNumber(pathKey.value, 50);
  flushAllVisiblePtySizes();
}
</script>

<template>
  <TerminalPane
    v-if="node.type === 'pane'"
    :pane-id="node.id"
    :space-id="spaceId"
    :cwd="cwd"
    :focused="node.id === focused"
    :visible="visible"
    :can-close="canClose"
    :pinned-cmd="pinned[String(node.id)]"
    :agent-state="paneStates[node.id] ?? 'idle'"
    @focus="emit('focus', $event)"
    @split="(id, axis) => emit('split', id, axis)"
    @close="emit('close', $event)"
    @pin="(id, cmd) => emit('pin', id, cmd)"
  />

  <div
    v-else
    ref="containerRef"
    class="split"
    :data-axis="node.axis"
  >
    <div ref="firstBranchRef" class="branch" :style="{ flexBasis: `${committedRatio}%` }">
      <SplitTree
        :node="node.first"
        :space-id="spaceId"
        :tree-path="`${treePath ?? 'r'}0`"
        :cwd="cwd"
        :focused="focused"
        :visible="visible"
        :can-close="true"
        :pinned="pinned"
        :pane-states="paneStates"
        @focus="emit('focus', $event)"
        @split="(id, axis) => emit('split', id, axis)"
        @close="emit('close', $event)"
        @pin="(id, cmd) => emit('pin', id, cmd)"
      />
    </div>

    <div
      class="pane-divider resize-handle"
      :data-axis="node.axis"
      title="Drag to resize · Double-click to reset"
      @pointerdown="beginResize"
      @dblclick="resetRatio"
    />

    <div ref="secondBranchRef" class="branch" :style="{ flexBasis: `${100 - committedRatio}%` }">
      <SplitTree
        :node="node.second"
        :space-id="spaceId"
        :tree-path="`${treePath ?? 'r'}1`"
        :cwd="cwd"
        :focused="focused"
        :visible="visible"
        :can-close="true"
        :pinned="pinned"
        :pane-states="paneStates"
        @focus="emit('focus', $event)"
        @split="(id, axis) => emit('split', id, axis)"
        @close="emit('close', $event)"
        @pin="(id, cmd) => emit('pin', id, cmd)"
      />
    </div>
  </div>
</template>

<style scoped>
.split {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.split[data-axis="row"] {
  flex-direction: row;
}

.split[data-axis="column"] {
  flex-direction: column;
}

.branch {
  flex-grow: 1;
  flex-shrink: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.pane-divider {
  background: oklch(100% 0 0 / 0.14);
}

.pane-divider[data-axis="row"] {
  flex: 0 0 2px;
}

.pane-divider[data-axis="column"] {
  flex: 0 0 2px;
}

.pane-divider::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: oklch(100% 0 0 / 0.28);
  opacity: 0;
  transition: opacity 140ms ease;
  pointer-events: none;
}

.pane-divider[data-axis="row"]::before {
  width: 2px;
  height: 28px;
}

.pane-divider[data-axis="column"]::before {
  width: 28px;
  height: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .pane-divider:hover::before,
  .pane-divider[data-dragging="true"]::before {
    opacity: 1;
    background: #3794ff;
  }
}
</style>
