<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { SearchHit } from "../lib/types";

const props = defineProps<{
  open: boolean;
  cwd: string;
}>();

const emit = defineEmits<{
  close: [];
  select: [path: string, line: number];
}>();

const query = ref("");
const hits = ref<SearchHit[]>([]);
const loading = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);
let debounceTimer: number | null = null;
let searchSeq = 0;

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      await nextTick();
      inputRef.value?.focus();
      inputRef.value?.select();
    }
  }
);

watch(query, (q) => {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  const trimmed = q.trim();
  if (!trimmed) {
    searchSeq++;
    hits.value = [];
    loading.value = false;
    return;
  }
  const seq = ++searchSeq;
  debounceTimer = window.setTimeout(async () => {
    loading.value = true;
    try {
      const next = await invoke<SearchHit[]>("tree_search", {
        cwd: props.cwd,
        query: trimmed,
        limit: 150,
      });
      if (seq === searchSeq) hits.value = next;
    } catch {
      if (seq === searchSeq) hits.value = [];
    } finally {
      if (seq === searchSeq) loading.value = false;
    }
  }, 120);
});

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  }
}
</script>

<template>
  <div v-if="open" class="backdrop" @mousedown.self="emit('close')">
    <div class="palette" role="dialog" aria-label="Workspace search">
      <div class="head">
        <input
          ref="inputRef"
          v-model="query"
          class="search-input mono"
          placeholder="Search across workspace..."
          @keydown="onKeydown"
        />
        <span class="count mono">{{ loading ? "…" : `${hits.length} hits` }}</span>
      </div>
      <div class="results">
        <button
          v-for="(hit, idx) in hits"
          :key="`${hit.path}:${hit.line}:${idx}`"
          class="hit-row"
          @click="emit('select', hit.path, hit.line); emit('close')"
        >
          <span class="hit-loc mono">{{ hit.path }}:{{ hit.line }}</span>
          <span class="hit-prev mono">{{ hit.preview }}</span>
        </button>
        <div v-if="query.trim() && !loading && !hits.length" class="empty">No matches</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 64px;
}

.palette {
  width: min(680px, 92vw);
  background: var(--bg-rail);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.65);
}

.head {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--border-subtle);
  padding-right: 12px;
}

.search-input {
  flex: 1 1 auto;
  height: 40px;
  padding: 0 14px;
  border: 0;
  background: transparent;
  color: var(--ink-primary);
  font-size: 13px;
  outline: none;
}

.count {
  font-size: 11px;
  color: var(--ink-muted);
}

.results {
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
}

.hit-row {
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.hit-row:hover {
  background: var(--bg-elevated);
}

.hit-loc {
  font-size: 11px;
  color: var(--ink-primary);
}

.hit-prev {
  font-size: 11px;
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty {
  padding: 14px;
  text-align: center;
  color: var(--ink-muted);
  font-size: 12px;
}
</style>
