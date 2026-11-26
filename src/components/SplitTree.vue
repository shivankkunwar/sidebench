<script setup lang="ts">
import { ref } from "vue";
import type { AgentState, PaneId, SpaceId, SplitAxis, SplitNode } from "../lib/types";
import TerminalPane from "./TerminalPane.vue";

const props = defineProps<{
  node: SplitNode;
  spaceId: SpaceId;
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

const ratio = ref(50);
const containerRef = ref<HTMLElement | null>(null);

function startResize(e: PointerEvent) {
  if (props.node.type !== "split" || !containerRef.value) return;
  const axis = props.node.axis;
  const rect = containerRef.value.getBoundingClientRect();
  const target = e.currentTarget as HTMLElement;
  target.setPointerCapture(e.pointerId);

  const onMove = (ev: PointerEvent) => {
    const pct =
      axis === "row"
        ? ((ev.clientX - rect.left) / rect.width) * 100
        : ((ev.clientY - rect.top) / rect.height) * 100;
    ratio.value = Math.max(15, Math.min(85, pct));
  };

  const onUp = () => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
  };

  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onUp);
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
    <div class="branch" :style="{ flexBasis: `${ratio}%` }">
      <SplitTree
        :node="node.first"
        :space-id="spaceId"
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
      class="divider"
      :data-axis="node.axis"
      @pointerdown="startResize"
    />

    <div class="branch" :style="{ flexBasis: `${100 - ratio}%` }">
      <SplitTree
        :node="node.second"
        :space-id="spaceId"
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

.divider {
  flex: 0 0 1px;
  background: var(--border-subtle);
  position: relative;
  z-index: 2;
}

.divider::after {
  content: "";
  position: absolute;
  inset: -3px;
}

.divider[data-axis="row"] {
  cursor: col-resize;
}

.divider[data-axis="column"] {
  cursor: row-resize;
}

@media (hover: hover) and (pointer: fine) {
  .divider:hover {
    background: var(--border-strong);
  }
}
</style>
