<script setup lang="ts">
import { ref } from "vue";
import { openUrl } from "@tauri-apps/plugin-opener";
import { startPointerResize } from "../lib/resize";
import type { AgentState, Space, SpaceId } from "../lib/types";

const props = defineProps<{
  spaces: Space[];
  activeSpace: SpaceId;
  branches: Record<number, string>;
  dirtyCounts: Record<number, number>;
  agentStates: Record<number, AgentState>;
  ports: Record<number, number[]>;
  newSpaceHint: string;
  compact: boolean;
  width: number;
  allowCompactToggle: boolean;
}>();

const emit = defineEmits<{
  switchSpace: [id: SpaceId];
  addSpace: [];
  closeSpace: [id: SpaceId];
  resizeWidth: [width: number];
  resetWidth: [];
  toggleCompact: [];
}>();

const railRef = ref<HTMLElement | null>(null);

function openPort(e: MouseEvent, port: number) {
  e.stopPropagation();
  void openUrl(`http://localhost:${port}`);
}

function initials(name: string): string {
  const parts = name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase() || "SP";
}

function beginResize(e: PointerEvent) {
  const startX = e.clientX;
  const startW = props.compact ? 54 : props.width;
  let latest = startW;

  startPointerResize({
    event: e,
    axis: "row",
    onMove: (ev) => {
      const next = Math.max(140, Math.min(340, startW + (ev.clientX - startX)));
      latest = next;
      if (props.compact && ev.clientX - startX > 36) {
        emit("toggleCompact");
      }
      if (railRef.value && !props.compact) {
        railRef.value.style.width = `${next}px`;
        railRef.value.style.flexBasis = `${next}px`;
        document.documentElement.style.setProperty("--rail-w", `${next}px`);
      }
    },
    onEnd: () => {
      if (!props.compact && latest >= 140) {
        emit("resizeWidth", latest);
      }
    },
  });
}
</script>

<template>
  <aside
    ref="railRef"
    class="rail"
    :data-compact="compact"
    :style="{ width: compact ? '54px' : `${width}px`, flexBasis: compact ? '54px' : `${width}px` }"
    aria-label="Spaces"
  >
    <div class="rail-head">
      <template v-if="!compact">
        <span class="head-label">Spaces</span>
        <div class="head-right">
          <span class="kbd mono">{{ newSpaceHint }}</span>
          <button
            v-if="allowCompactToggle"
            class="collapse-btn"
            title="Minimize spaces rail"
            @click="emit('toggleCompact')"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </template>
      <button
        v-else
        class="collapse-btn expand-btn"
        title="Expand spaces rail"
        @click="emit('toggleCompact')"
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
          <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>

    <div class="rail-list">
      <template v-if="compact">
        <button
          v-for="space in spaces"
          :key="space.id"
          class="space-tile"
          :data-active="space.id === activeSpace"
          :title="`${space.name}${branches[space.id] ? ' · ' + branches[space.id] : ''}\n${space.cwd}`"
          @click="emit('switchSpace', space.id)"
        >
          <span class="tile-mono mono">{{ initials(space.name) }}</span>
          <span class="tile-dot" :data-state="agentStates[space.id] ?? 'idle'" />
          <span v-if="(dirtyCounts[space.id] ?? 0) > 0" class="tile-badge mono">
            {{ dirtyCounts[space.id] > 9 ? "9+" : dirtyCounts[space.id] }}
          </span>
        </button>
      </template>

      <template v-else>
        <div
          v-for="space in spaces"
          :key="space.id"
          class="space-row"
          :data-active="space.id === activeSpace"
          role="button"
          tabindex="0"
          @click="emit('switchSpace', space.id)"
          @keydown.enter="emit('switchSpace', space.id)"
        >
          <div class="row-top">
            <span
              class="dot"
              :data-state="agentStates[space.id] ?? 'idle'"
              :title="agentStates[space.id] ?? 'idle'"
            />
            <span class="name" :title="space.cwd">{{ space.name }}</span>
            <span v-if="(dirtyCounts[space.id] ?? 0) > 0" class="dirty mono">
              {{ dirtyCounts[space.id] }}
            </span>
            <button
              v-if="spaces.length > 1"
              class="close-btn"
              title="Close space"
              @click.stop="emit('closeSpace', space.id)"
            >
              ×
            </button>
          </div>

          <div class="row-meta">
            <span class="branch mono">{{ branches[space.id] || "—" }}</span>
            <span class="ports">
              <button
                v-for="p in ports[space.id] ?? []"
                :key="p"
                class="port-pill mono"
                :title="`Open http://localhost:${p}`"
                @click="openPort($event, p)"
              >
                :{{ p }}
              </button>
            </span>
          </div>
        </div>
      </template>
    </div>

    <div class="rail-foot">
      <button
        class="add-btn"
        :title="`New Space in terminal folder (${newSpaceHint}) · Open Folder… (Shift+${newSpaceHint})`"
        @click="emit('addSpace')"
      >
        {{ compact ? "+" : "+ New Space" }}
      </button>
    </div>

    <div
      class="rail-resizer resize-handle"
      data-axis="row"
      title="Drag to resize · Double-click to reset"
      @pointerdown="beginResize"
      @dblclick="emit('resetWidth')"
    />
  </aside>
</template>

<style scoped>
.rail {
  position: relative;
  z-index: 12;
  display: flex;
  flex-direction: column;
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  min-height: 0;
  flex-shrink: 0;
  user-select: none;
}

.rail-resizer {
  position: absolute;
  top: 0;
  right: -1px;
  bottom: 0;
  width: 1px;
  background: transparent;
}

.rail-head {
  height: 32px;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-muted);
}

.rail[data-compact="true"] .rail-head {
  justify-content: center;
  padding: 0;
}

.head-label {
  animation: label-fade 120ms ease;
}

@keyframes label-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.head-right {
  display: flex;
  align-items: center;
  gap: 4px;
}

.kbd {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}

.collapse-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .collapse-btn:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.collapse-btn:active {
  transform: scale(0.97);
}

.rail-list {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rail[data-compact="true"] .rail-list {
  align-items: center;
  padding: 4px 0 8px;
  gap: 6px;
}

/* Compact tile (Review room default) */
.space-tile {
  position: relative;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ink-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform var(--dur-press) var(--ease-out-quad);
}

.space-tile[data-active="true"] {
  background: var(--bg-elevated);
  border-color: var(--border-strong);
  color: var(--ink-primary);
}

.space-tile[data-active="true"]::before {
  content: "";
  position: absolute;
  left: -9px;
  top: 8px;
  bottom: 8px;
  width: 2px;
  border-radius: 2px;
  background: var(--accent-bar);
}

@media (hover: hover) and (pointer: fine) {
  .space-tile:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.space-tile:active {
  transform: scale(0.97);
}

.tile-mono {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.tile-dot {
  position: absolute;
  bottom: 4px;
  right: 4px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink-muted);
  opacity: 0.4;
}

.tile-dot[data-state="working"] {
  background: var(--status-working);
  opacity: 1;
}

.tile-dot[data-state="waiting"] {
  background: var(--status-waiting);
  opacity: 1;
}

.tile-badge {
  position: absolute;
  top: -2px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-strong);
  color: var(--status-waiting);
  font-size: 9px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* Expanded row */
.space-row {
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: background-color 140ms ease;
  animation: label-fade 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .space-row:hover {
    background: oklch(100% 0 0 / 0.045);
  }
  .space-row:hover .close-btn {
    opacity: 1;
  }
}

.space-row:focus-visible {
  outline: 1px solid var(--border-strong);
  background: oklch(100% 0 0 / 0.06);
}

.space-row[data-active="true"] {
  background: oklch(100% 0 0 / 0.085);
  border-color: oklch(100% 0 0 / 0.06);
}

.row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--ink-muted);
  opacity: 0.5;
}

.dot[data-state="working"] {
  background: var(--status-working);
  opacity: 1;
}

.dot[data-state="waiting"] {
  background: var(--status-waiting);
  opacity: 1;
}

.name {
  flex: 1 1 auto;
  font-weight: 500;
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dirty {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--status-waiting);
  flex-shrink: 0;
}

.close-btn {
  opacity: 0;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  padding: 0 3px;
  font-size: 13px;
  line-height: 1;
  transition: opacity 120ms ease, color 120ms ease;
}

.close-btn:focus-visible {
  opacity: 1;
}

@media (hover: hover) and (pointer: fine) {
  .close-btn:hover {
    color: var(--ink-primary);
  }
}

.row-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding-left: 12px;
  min-width: 0;
}

.branch {
  font-size: 10.5px;
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ports {
  display: flex;
  gap: 3px;
  flex-shrink: 0;
}

.port-pill {
  border: 0;
  padding: 0 4px;
  border-radius: 3px;
  background: oklch(76% 0.12 230 / 0.14);
  color: var(--status-port);
  font-size: 10px;
  cursor: pointer;
}

.rail-foot {
  padding: 6px;
  border-top: 1px solid var(--border-subtle);
}

.add-btn {
  width: 100%;
  height: 28px;
  border-radius: 7px;
  border: 1px solid oklch(100% 0 0 / 0.08);
  background: oklch(100% 0 0 / 0.05);
  color: var(--ink-secondary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .add-btn:hover {
    background: oklch(100% 0 0 / 0.1);
    color: var(--ink-primary);
  }
}

.add-btn:active {
  transform: scale(0.97);
}
</style>
