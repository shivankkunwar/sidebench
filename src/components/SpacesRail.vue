<script setup lang="ts">
import type { AgentState, Space, SpaceId } from "../lib/types";
import { openUrl } from "@tauri-apps/plugin-opener";

defineProps<{
  spaces: Space[];
  activeSpace: SpaceId;
  branches: Record<number, string>;
  dirtyCounts: Record<number, number>;
  agentStates: Record<number, AgentState>;
  ports: Record<number, number[]>;
  newSpaceHint: string;
}>();

const emit = defineEmits<{
  switchSpace: [id: SpaceId];
  addSpace: [];
  closeSpace: [id: SpaceId];
}>();

function openPort(e: MouseEvent, port: number) {
  e.stopPropagation();
  void openUrl(`http://localhost:${port}`);
}
</script>

<template>
  <aside class="rail" aria-label="Spaces">
    <div class="rail-head">
      <span>Spaces</span>
      <span class="kbd mono">{{ newSpaceHint }}</span>
    </div>

    <div class="rail-list">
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
    </div>

    <div class="rail-foot">
      <button class="add-btn" @click="emit('addSpace')">+ New Space</button>
    </div>
  </aside>
</template>

<style scoped>
.rail {
  width: 210px;
  flex: 0 0 210px;
  display: flex;
  flex-direction: column;
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  min-height: 0;
  user-select: none;
}

.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 10px 6px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-muted);
}

.kbd {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}

.rail-list {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.space-row {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .space-row:hover {
    background: var(--bg-elevated);
  }
  .space-row:hover .close-btn {
    opacity: 1;
  }
}

.space-row[data-active="true"] {
  background: var(--bg-elevated);
  border-color: var(--border-strong);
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
}

.close-btn:hover {
  color: var(--ink-primary);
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
  height: 26px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: transform 150ms var(--ease-out);
}

@media (hover: hover) and (pointer: fine) {
  .add-btn:hover {
    background: var(--bg-hover);
    color: var(--ink-primary);
  }
}

.add-btn:active {
  transform: scale(0.96);
}
</style>
