<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { SearchHit } from "../lib/types";

const props = defineProps<{
  cwd: string;
  active: boolean;
}>();

const emit = defineEmits<{
  select: [path: string, line: number];
}>();

const query = ref("");
const hits = ref<SearchHit[]>([]);
const loading = ref(false);
const collapsed = ref<Set<string>>(new Set());
const inputRef = ref<HTMLInputElement | null>(null);
let debounceTimer: number | null = null;
let searchSeq = 0;

interface FileGroup {
  path: string;
  name: string;
  dir: string;
  items: SearchHit[];
}

const groups = computed<FileGroup[]>(() => {
  const map = new Map<string, FileGroup>();
  for (const h of hits.value) {
    let g = map.get(h.path);
    if (!g) {
      const idx = h.path.lastIndexOf("/");
      g = {
        path: h.path,
        name: idx === -1 ? h.path : h.path.slice(idx + 1),
        dir: idx === -1 ? "" : h.path.slice(0, idx),
        items: [],
      };
      map.set(h.path, g);
    }
    g.items.push(h);
  }
  return [...map.values()];
});

// Split a preview line into plain/match segments (case-insensitive) so matches render as text, never HTML.
function highlight(text: string): { text: string; match: boolean }[] {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return [{ text, match: false }];
  const hay = text.toLowerCase();
  const out: { text: string; match: boolean }[] = [];
  let from = 0;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, from)) {
    if (at > from) out.push({ text: text.slice(from, at), match: false });
    out.push({ text: text.slice(at, at + needle.length), match: true });
    from = at + needle.length;
  }
  if (from < text.length) out.push({ text: text.slice(from), match: false });
  return out;
}

function focusInput() {
  void nextTick(() => {
    inputRef.value?.focus();
    inputRef.value?.select();
  });
}

watch(
  () => props.active,
  (isActive) => {
    if (isActive) focusInput();
  }
);

watch(
  () => props.cwd,
  () => {
    if (query.value.trim()) runSearch(query.value.trim());
    else hits.value = [];
  }
);

function runSearch(trimmed: string) {
  const seq = ++searchSeq;
  loading.value = true;
  void invoke<SearchHit[]>("tree_search", {
    cwd: props.cwd,
    query: trimmed,
    limit: 200,
  })
    .then((next) => {
      if (seq === searchSeq) hits.value = next;
    })
    .catch(() => {
      if (seq === searchSeq) hits.value = [];
    })
    .finally(() => {
      if (seq === searchSeq) loading.value = false;
    });
}

watch(query, (q) => {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  const trimmed = q.trim();
  if (!trimmed) {
    searchSeq++;
    hits.value = [];
    loading.value = false;
    return;
  }
  debounceTimer = window.setTimeout(() => runSearch(trimmed), 120);
});

function toggleGroup(path: string) {
  const next = new Set(collapsed.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  collapsed.value = next;
}

defineExpose({ focusInput });
</script>

<template>
  <div class="search-panel">
    <div class="view-title">Search</div>

    <div class="input-wrap">
      <input
        ref="inputRef"
        v-model="query"
        class="search-input"
        placeholder="Search in files..."
        aria-label="Search in workspace"
      />
      <button v-if="query" class="clear-btn" title="Clear search" @click="query = ''">×</button>
    </div>

    <div v-if="query.trim()" class="summary mono">
      {{ loading ? "Searching…" : `${hits.length} results in ${groups.length} files` }}
    </div>

    <div class="results">
      <div v-for="g in groups" :key="g.path" class="group">
        <button class="group-head" @click="toggleGroup(g.path)">
          <svg class="chev" :data-open="!collapsed.has(g.path)" width="11" height="11" viewBox="0 0 16 16" fill="none">
            <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span class="gname">{{ g.name }}</span>
          <span v-if="g.dir" class="gdir">{{ g.dir }}</span>
          <span class="gcnt mono">{{ g.items.length }}</span>
        </button>

        <template v-if="!collapsed.has(g.path)">
          <button
            v-for="(hit, idx) in g.items"
            :key="`${hit.path}:${hit.line}:${idx}`"
            class="hit-row mono"
            @click="emit('select', hit.path, hit.line)"
          >
            <span class="hit-ln">{{ hit.line }}</span>
            <span class="hit-prev"><span
                v-for="(seg, si) in highlight(hit.preview)"
                :key="si"
                :class="{ 'hit-match': seg.match }"
              >{{ seg.text }}</span></span>
          </button>
        </template>
      </div>

      <div v-if="query.trim() && !loading && !hits.length" class="empty">
        No results found.
      </div>
    </div>
  </div>
</template>

<style scoped>
.search-panel {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.view-title {
  height: 32px;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-secondary);
}

.input-wrap {
  position: relative;
  padding: 0 10px 8px;
}

.search-input {
  width: 100%;
  height: 26px;
  padding: 0 24px 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.search-input:focus {
  border-color: var(--vscode-focus);
  box-shadow: 0 0 0 1px var(--vscode-focus);
}

.clear-btn {
  position: absolute;
  right: 14px;
  top: 3px;
  width: 18px;
  height: 20px;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
}

.summary {
  padding: 0 10px 6px;
  font-size: 10.5px;
  color: var(--ink-muted);
}

.results {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: 12px;
}

.group-head {
  width: 100%;
  height: 22px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--ink-primary);
  font: inherit;
  font-size: 11.5px;
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  text-align: left;
}

@media (hover: hover) and (pointer: fine) {
  .group-head:hover {
    background: var(--bg-elevated);
  }
}

.chev {
  color: var(--ink-muted);
  flex-shrink: 0;
  transition: transform 140ms var(--ease-out-expo);
}

.chev[data-open="true"] {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: reduce) {
  .chev {
    transition: none;
  }
}

.gname {
  font-weight: 500;
  flex-shrink: 0;
}

.gdir {
  flex: 1 1 auto;
  font-size: 10.5px;
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gcnt {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  flex-shrink: 0;
}

.hit-row {
  width: 100%;
  height: 22px;
  padding: 0 10px 0 22px;
  border: 0;
  background: transparent;
  color: var(--ink-secondary);
  font-size: 11px;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}

@media (hover: hover) and (pointer: fine) {
  .hit-row:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.hit-ln {
  width: 28px;
  flex: 0 0 28px;
  text-align: right;
  color: var(--ink-muted);
  font-size: 10px;
}

.hit-prev {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hit-match {
  background: var(--vscode-match-bg);
  box-shadow: inset 0 0 0 1px var(--vscode-match-border);
  border-radius: 2px;
  color: #ffffff;
}

.empty {
  padding: 12px;
  color: var(--ink-muted);
  font-size: 11.5px;
}
</style>
