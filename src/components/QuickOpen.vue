<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

const props = defineProps<{
  open: boolean;
  files: string[];
}>();

const emit = defineEmits<{
  close: [];
  select: [path: string];
}>();

const query = ref("");
const activeIdx = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

// Small linear-time fuzzy scorer: rewards consecutive runs, path separators, and basename hits.
function fuzzyScore(needle: string, haystack: string): number {
  const q = needle.toLowerCase();
  const s = haystack.toLowerCase();
  if (!q) return 1;
  let qi = 0;
  let score = 0;
  let run = 0;
  const baseStart = s.lastIndexOf("/") + 1;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) {
      qi++;
      run++;
      score += 10 + run * 6;
      if (i === 0 || s[i - 1] === "/" || s[i - 1] === "-" || s[i - 1] === "_") score += 12;
      if (i >= baseStart) score += 8;
    } else {
      run = 0;
    }
  }
  return qi === q.length ? score - s.length * 0.1 : -1;
}

const results = computed(() => {
  const q = query.value.trim();
  if (!q) return props.files.slice(0, 40);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of props.files) {
    const score = fuzzyScore(q, path);
    if (score > 0) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 40).map((x) => x.path);
});

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      query.value = "";
      activeIdx.value = 0;
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

watch(results, () => {
  activeIdx.value = 0;
});

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    activeIdx.value = Math.min(results.value.length - 1, activeIdx.value + 1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    activeIdx.value = Math.max(0, activeIdx.value - 1);
  } else if (e.key === "Enter" && results.value[activeIdx.value]) {
    e.preventDefault();
    emit("select", results.value[activeIdx.value]);
    emit("close");
  }
}
</script>

<template>
  <div v-if="open" class="backdrop" @mousedown.self="emit('close')">
    <div class="palette" role="dialog" aria-label="Quick open">
      <input
        ref="inputRef"
        v-model="query"
        class="search-input mono"
        placeholder="Open file by name..."
        @keydown="onKeydown"
      />
      <div class="results">
        <button
          v-for="(path, idx) in results"
          :key="path"
          class="res-row mono"
          :data-active="idx === activeIdx"
          @mouseenter="activeIdx = idx"
          @click="emit('select', path); emit('close')"
        >
          {{ path }}
        </button>
        <div v-if="!results.length" class="empty">No matching files</div>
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
  padding-top: 72px;
}

.palette {
  width: min(560px, 90vw);
  background: var(--bg-rail);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.65);
}

.search-input {
  width: 100%;
  height: 40px;
  padding: 0 14px;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--ink-primary);
  font-size: 13px;
  outline: none;
}

.results {
  max-height: 320px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
}

.res-row {
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: var(--ink-secondary);
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.res-row[data-active="true"] {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.empty {
  padding: 14px;
  text-align: center;
  color: var(--ink-muted);
  font-size: 12px;
}
</style>
