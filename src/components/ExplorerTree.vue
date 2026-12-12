<script setup lang="ts">
import { computed, ref } from "vue";
import type { ChangedFile } from "../lib/types";

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  depth: number;
}

const props = defineProps<{
  files: string[];
  changedFiles: ChangedFile[];
  activePath: string | null;
}>();

const emit = defineEmits<{
  openFile: [path: string, pin: boolean];
  createEntry: [relPath: string, isDir: boolean];
  refresh: [];
}>();

const expanded = ref<Set<string>>(new Set());
const createMode = ref<"file" | "dir" | null>(null);
const createPath = ref("");

const dirtyFileSet = computed(() => new Set(props.changedFiles.map((f) => f.path)));

const dirtyDirSet = computed(() => {
  const dirs = new Set<string>();
  for (const f of props.changedFiles) {
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  return dirs;
});

// Build flat visible rows from sorted relative paths.
const visibleRows = computed<TreeNode[]>(() => {
  interface DirBucket {
    dirs: Map<string, DirBucket>;
    files: string[];
  }
  const root: DirBucket = { dirs: new Map(), files: [] };

  for (const rel of props.files) {
    const parts = rel.split("/");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = cur.dirs.get(parts[i]);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        cur.dirs.set(parts[i], next);
      }
      cur = next;
    }
    cur.files.push(rel);
  }

  const out: TreeNode[] = [];
  function walk(bucket: DirBucket, prefix: string, depth: number) {
    const dirNames = [...bucket.dirs.keys()].sort();
    for (const d of dirNames) {
      const full = prefix ? `${prefix}/${d}` : d;
      out.push({ name: d, path: full, isDir: true, depth });
      if (expanded.value.has(full)) {
        walk(bucket.dirs.get(d)!, full, depth + 1);
      }
    }
    for (const f of bucket.files) {
      const name = f.slice(f.lastIndexOf("/") + 1);
      out.push({ name, path: f, isDir: false, depth });
    }
  }
  walk(root, "", 0);
  return out;
});

function toggleDir(path: string) {
  const next = new Set(expanded.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expanded.value = next;
}

function startCreate(mode: "file" | "dir") {
  createMode.value = mode;
  createPath.value = "";
}

function submitCreate() {
  const rel = createPath.value.trim().replace(/\\/g, "/");
  if (rel && createMode.value) {
    emit("createEntry", rel, createMode.value === "dir");
  }
  createMode.value = null;
  createPath.value = "";
}
</script>

<template>
  <div class="explorer">
    <div class="exp-bar">
      <span class="exp-title">Explorer</span>
      <div class="exp-actions">
        <button class="exp-btn" title="New file" @click="startCreate('file')">+F</button>
        <button class="exp-btn" title="New folder" @click="startCreate('dir')">+D</button>
        <button class="exp-btn" title="Collapse all" @click="expanded = new Set()">−</button>
        <button class="exp-btn" title="Refresh" @click="emit('refresh')">↻</button>
      </div>
    </div>

    <div v-if="createMode" class="create-row">
      <input
        v-model="createPath"
        class="create-input mono"
        autofocus
        :placeholder="createMode === 'dir' ? 'folder/path' : 'src/new-file.ts'"
        @keydown.enter="submitCreate"
        @keydown.escape="createMode = null"
      />
      <button class="exp-btn" @click="submitCreate">Add</button>
    </div>

    <div class="exp-list">
      <div
        v-for="row in visibleRows"
        :key="row.path"
        class="tree-row mono"
        :style="{ paddingLeft: `${8 + row.depth * 12}px` }"
        :data-active="!row.isDir && row.path === activePath"
        @click="row.isDir ? toggleDir(row.path) : emit('openFile', row.path, false)"
        @dblclick="!row.isDir && emit('openFile', row.path, true)"
      >
        <span class="caret">{{ row.isDir ? (expanded.has(row.path) ? "▾" : "▸") : "" }}</span>
        <span class="tname">{{ row.name }}</span>
        <span
          v-if="row.isDir ? dirtyDirSet.has(row.path) : dirtyFileSet.has(row.path)"
          class="dirty-dot"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.explorer {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.exp-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.exp-title {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.exp-actions {
  display: flex;
  gap: 2px;
}

.exp-btn {
  height: 20px;
  padding: 0 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 10.5px;
  cursor: pointer;
}

.exp-btn:hover {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.create-row {
  display: flex;
  gap: 4px;
  padding: 5px 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.create-input {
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

.exp-list {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 4px 10px;
}

.tree-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding-right: 8px;
  border-radius: 4px;
  font-size: 11.5px;
  color: var(--ink-secondary);
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .tree-row:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.tree-row[data-active="true"] {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.caret {
  width: 10px;
  flex: 0 0 10px;
  color: var(--ink-muted);
  font-size: 10px;
}

.tname {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dirty-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--status-waiting);
  flex-shrink: 0;
}
</style>
