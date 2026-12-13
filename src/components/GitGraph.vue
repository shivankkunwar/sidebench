<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { BranchInfo, CommitRow, SyncOp } from "../lib/types";

const props = defineProps<{
  commits: CommitRow[];
  branches: BranchInfo[];
  currentBranch: string;
  ahead: number;
  behind: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  sync: [op: SyncOp];
  switchBranch: [name: string, create: boolean];
}>();

const ROW_HEIGHT = 24;
const scrollTop = ref(0);
const viewHeight = ref(240);
const listRef = ref<HTMLElement | null>(null);
const branchMenuOpen = ref(false);
const newBranchName = ref("");
let resizeObserver: ResizeObserver | null = null;

// VS Code Git Graph lane palette (Dark Modern)
const LANE_COLORS = ["#3794ff", "#73c991", "#e2c08d", "#c586c0", "#f14c4c"];

const maxLane = computed(() => {
  let max = 0;
  for (const c of props.commits) {
    if (c.lane > max) max = c.lane;
    for (const pl of c.parentLanes) {
      if (pl > max) max = pl;
    }
  }
  return max;
});

const svgWidth = computed(() => Math.max(44, 16 + (maxLane.value + 1) * 10));

onMounted(() => {
  if (!listRef.value) return;
  viewHeight.value = listRef.value.clientHeight || 240;
  resizeObserver = new ResizeObserver(() => {
    if (listRef.value) {
      viewHeight.value = listRef.value.clientHeight || 240;
    }
  });
  resizeObserver.observe(listRef.value);
});

onUnmounted(() => {
  resizeObserver?.disconnect();
});

const visibleWindow = computed(() => {
  const start = Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - 4);
  const count = Math.ceil(viewHeight.value / ROW_HEIGHT) + 8;
  const end = Math.min(props.commits.length, start + count);
  return {
    start,
    rows: props.commits.slice(start, end),
    topPad: start * ROW_HEIGHT,
    totalHeight: props.commits.length * ROW_HEIGHT,
  };
});

function onScroll() {
  if (!listRef.value) return;
  scrollTop.value = listRef.value.scrollTop;
  viewHeight.value = listRef.value.clientHeight || 240;
}

function laneColor(lane: number) {
  return LANE_COLORS[lane % LANE_COLORS.length];
}

// HEAD / main / master pills get the VS Code blue tint; other refs stay neutral.
function isPrimaryRef(ref: string) {
  return /(^|\s|\/)(HEAD|main|master)\b/.test(ref);
}

function createBranch() {
  const name = newBranchName.value.trim();
  if (!name) return;
  emit("switchBranch", name, true);
  newBranchName.value = "";
  branchMenuOpen.value = false;
}
</script>

<template>
  <section class="graph-wrap">
    <div class="graph-title-bar">
      <span class="graph-title">Graph</span>
      <div class="sync-btns">
        <button class="sync-btn" :disabled="busy" title="git fetch" @click="emit('sync', 'fetch')">Fetch</button>
        <button class="sync-btn" :disabled="busy" title="git pull --ff-only" @click="emit('sync', 'pull')">Pull</button>
        <button class="sync-btn" :disabled="busy" title="git push" @click="emit('sync', 'push')">Push</button>
      </div>
    </div>

    <div class="graph-head">
      <button class="branch-btn mono" @click="branchMenuOpen = !branchMenuOpen">
        <span>{{ currentBranch || "no repo" }}</span>
        <span v-if="ahead || behind" class="ab">
          <template v-if="ahead">↑{{ ahead }}</template>
          <template v-if="behind">↓{{ behind }}</template>
        </span>
      </button>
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
        <button class="sync-btn" @click="createBranch">+</button>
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
      <div :style="{ height: `${visibleWindow.totalHeight}px`, position: 'relative' }">
        <div :style="{ transform: `translateY(${visibleWindow.topPad}px)` }">
          <div
            v-for="c in visibleWindow.rows"
            :key="c.hash"
            class="commit-row"
            :style="{ height: `${ROW_HEIGHT}px` }"
            :title="`${c.shortHash} · ${c.author} · ${c.relativeTime}\n${c.subject}`"
          >
            <svg
              class="lane-svg"
              :width="svgWidth"
              :height="ROW_HEIGHT"
              :style="{ flex: `0 0 ${svgWidth}px` }"
              :viewBox="`0 0 ${svgWidth} 24`"
            >
              <line
                v-for="(pl, idx) in c.parentLanes"
                :key="idx"
                :x1="8 + c.lane * 10"
                y1="12"
                :x2="8 + pl * 10"
                y2="24"
                :stroke="laneColor(pl)"
                stroke-width="1.5"
                stroke-opacity="0.55"
              />
              <line
                :x1="8 + c.lane * 10"
                y1="0"
                :x2="8 + c.lane * 10"
                y2="12"
                :stroke="laneColor(c.lane)"
                stroke-width="1.5"
                stroke-opacity="0.55"
              />
              <circle
                class="lane-dot"
                :cx="8 + c.lane * 10"
                cy="12"
                r="3.2"
                :fill="laneColor(c.lane)"
                stroke-width="1.2"
              />
            </svg>
            <span class="subj">{{ c.subject }}</span>
            <span
              v-if="c.refs.length"
              class="ref-tag mono"
              :data-primary="isPrimaryRef(c.refs[0])"
              :title="c.refs.join(', ')"
            >{{ c.refs[0] }}</span>
            <span class="meta mono">{{ c.shortHash }} · {{ c.relativeTime }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.graph-wrap {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}

.graph-title-bar {
  height: 24px;
  flex: 0 0 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.graph-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-secondary);
}

.graph-head {
  display: flex;
  align-items: center;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.branch-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 10.5px;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: transform var(--dur-press) var(--ease-out-quad), background-color 120ms ease;
}

.branch-btn:active {
  transform: scale(0.97);
}

.branch-btn:focus-visible,
.sync-btn:focus-visible,
.branch-item:focus-visible {
  outline: 1px solid var(--vscode-focus);
  outline-offset: -1px;
}

.ab {
  color: var(--vscode-focus);
}

.sync-btns {
  display: flex;
  gap: 3px;
}

.sync-btn {
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--ink-secondary);
  font-size: 10px;
  cursor: pointer;
  transition: transform var(--dur-press) var(--ease-out-quad), background-color 120ms ease, color 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .sync-btn:hover:not(:disabled) {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.sync-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.branch-pop {
  position: absolute;
  top: 56px;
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
  color: var(--ink-primary);
  font-size: 11px;
  outline: none;
}

.branch-input:focus {
  border-color: var(--vscode-focus);
  box-shadow: 0 0 0 1px var(--vscode-focus);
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
  color: var(--ink-secondary);
  text-align: left;
  padding: 3px 6px;
  border-radius: 4px;
  font-size: 11px;
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .branch-item:hover {
    background: var(--bg-hover);
    color: var(--ink-primary);
  }
}

.branch-item[data-current="true"] {
  background: var(--vscode-selection);
  color: #ffffff;
}

.graph-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 6px;
  container-type: inline-size;
}

.commit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--vscode-fg);
}

.lane-dot {
  stroke: var(--bg-rail);
}

.subj {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-tag {
  flex-shrink: 0;
  font-size: 9.5px;
  line-height: 14px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  color: var(--vscode-fg);
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-tag[data-primary="true"] {
  background: rgba(0, 122, 204, 0.18);
  border-color: rgba(0, 122, 204, 0.6);
  color: #ffffff;
}

.meta {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--vscode-fg-muted);
  opacity: 0.75;
}

@container (max-width: 260px) {
  .meta {
    display: none;
  }
}
</style>
