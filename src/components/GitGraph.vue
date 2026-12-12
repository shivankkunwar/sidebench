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
const viewHeight = ref(260);
const listRef = ref<HTMLElement | null>(null);
const branchMenuOpen = ref(false);
const newBranchName = ref("");
let resizeObserver: ResizeObserver | null = null;

const LANE_COLORS = ["#ececec", "#7ec699", "#e5c07b", "#7aa2f7", "#e06c75"];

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
  viewHeight.value = listRef.value.clientHeight || 260;
  resizeObserver = new ResizeObserver(() => {
    if (listRef.value) {
      viewHeight.value = listRef.value.clientHeight || 260;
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
  viewHeight.value = listRef.value.clientHeight || 260;
}

function laneColor(lane: number) {
  return LANE_COLORS[lane % LANE_COLORS.length];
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
    <div class="graph-head">
      <button class="branch-btn mono" @click="branchMenuOpen = !branchMenuOpen">
        <span>{{ currentBranch || "no repo" }}</span>
        <span v-if="ahead || behind" class="ab">
          <template v-if="ahead">↑{{ ahead }}</template>
          <template v-if="behind">↓{{ behind }}</template>
        </span>
      </button>

      <div class="sync-btns">
        <button class="sync-btn" :disabled="busy" title="git fetch" @click="emit('sync', 'fetch')">Fetch</button>
        <button class="sync-btn" :disabled="busy" title="git pull --ff-only" @click="emit('sync', 'pull')">Pull</button>
        <button class="sync-btn" :disabled="busy" title="git push" @click="emit('sync', 'push')">Push</button>
      </div>
    </div>

    <div v-if="branchMenuOpen" class="branch-pop">
      <div class="new-branch-row">
        <input
          v-model="newBranchName"
          class="branch-input mono"
          placeholder="new-branch-name"
          @keydown.enter="createBranch"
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
                :cx="8 + c.lane * 10"
                cy="12"
                r="3.2"
                :fill="laneColor(c.lane)"
                stroke="#141414"
                stroke-width="1.2"
              />
            </svg>
            <span class="subj">{{ c.subject }}</span>
            <span v-if="c.refs.length" class="ref-tag mono">{{ c.refs[0] }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.graph-wrap {
  flex: 1 1 48%;
  min-height: 0;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  position: relative;
}

.graph-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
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
  padding: 2px 6px;
  font-size: 10.5px;
  cursor: pointer;
  max-width: 118px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ab {
  color: var(--status-port);
}

.sync-btns {
  display: flex;
  gap: 3px;
}

.sync-btn {
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--ink-secondary);
  font-size: 10px;
  cursor: pointer;
  transition: transform 140ms var(--ease-out);
}

.sync-btn:hover:not(:disabled) {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.sync-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.branch-pop {
  position: absolute;
  top: 32px;
  left: 8px;
  right: 8px;
  z-index: 10;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  padding: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  gap: 6px;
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

.branch-item:hover,
.branch-item[data-current="true"] {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.graph-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 6px;
}

.commit-row {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ink-secondary);
}

.lane-svg {
  flex: 0 0 44px;
}

.subj {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-tag {
  font-size: 9.5px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  color: var(--ink-primary);
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
