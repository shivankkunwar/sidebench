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
  workspaceName: string;
  files: string[];
  changedFiles: ChangedFile[];
  activePath: string | null;
}>();

const emit = defineEmits<{
  openFile: [path: string, pin: boolean];
  createEntry: [relPath: string, isDir: boolean];
  refresh: [];
}>();

const rootOpen = ref(true);
const expanded = ref<Set<string>>(new Set());
const createMode = ref<"file" | "dir" | null>(null);
const createPath = ref("");

const changedMap = computed(() => {
  const m = new Map<string, string>();
  for (const f of props.changedFiles) {
    m.set(f.path, f.untracked ? "U" : f.unstaged ?? f.staged ?? "M");
  }
  return m;
});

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

const visibleRows = computed<TreeNode[]>(() => {
  if (!rootOpen.value) return [];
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
    const dirNames = [...bucket.dirs.keys()].sort((a, b) => a.localeCompare(b));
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

const FILE_ACCENTS: Record<string, string> = {
  ts: "#3178C6",
  tsx: "#3178C6",
  js: "#E8D44D",
  jsx: "#E8D44D",
  mjs: "#E8D44D",
  cjs: "#E8D44D",
  vue: "#41B883",
  rs: "#DEA584",
  json: "#CBCB41",
  css: "#569CD6",
  scss: "#569CD6",
  html: "#E44D26",
  md: "#519ABA",
  toml: "#A074C4",
  yaml: "#A074C4",
  yml: "#A074C4",
  sh: "#73C991",
  ps1: "#73C991",
};

function fileAccent(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "#8B949E";
  return FILE_ACCENTS[name.slice(dot + 1).toLowerCase()] ?? "#8B949E";
}

function folderAccent(path: string): string {
  return expanded.value.has(path) ? "#C09553" : "#90A4AE";
}

function toggleDir(path: string) {
  const next = new Set(expanded.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expanded.value = next;
}

function startCreate(mode: "file" | "dir") {
  rootOpen.value = true;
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
    <div class="view-title">Explorer</div>

    <div class="root-bar" @click="rootOpen = !rootOpen">
      <div class="root-left">
        <svg class="chev" :data-open="rootOpen" width="12" height="12" viewBox="0 0 16 16" fill="none">
          <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span class="root-name">{{ workspaceName }}</span>
      </div>
      <div class="root-actions" @click.stop>
        <button class="exp-icon" title="New File" @click="startCreate('file')">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M4 2.5H9.5L12.5 5.5V13.5H4V2.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            <path d="M8 7.5V11.5M6 9.5H10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
          </svg>
        </button>
        <button class="exp-icon" title="New Folder" @click="startCreate('dir')">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M2.5 4H6.5L8 5.5H13.5V12.5H2.5V4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            <path d="M8 7.5V10.5M6.5 9H9.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
          </svg>
        </button>
        <button class="exp-icon" title="Refresh Explorer" @click="emit('refresh')">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M12.5 8A4.5 4.5 0 1 1 11.2 4.8M12.5 2.8V5.2H10.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <button class="exp-icon" title="Collapse Folders" @click="expanded = new Set()">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M4 5.5H12M4 10.5H12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
          </svg>
        </button>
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
      <button class="create-ok" @click="submitCreate">Add</button>
    </div>

    <div class="exp-list" role="tree" aria-label="Workspace files">
      <div
        v-for="row in visibleRows"
        :key="row.path"
        class="tree-row"
        role="treeitem"
        :style="{ paddingLeft: `${10 + row.depth * 14}px`, '--depth': String(row.depth) }"
        :data-active="!row.isDir && row.path === activePath"
        :data-dirty="!row.isDir && changedMap.has(row.path)"
        :data-git="!row.isDir ? changedMap.get(row.path) : undefined"
        @click="row.isDir ? toggleDir(row.path) : emit('openFile', row.path, false)"
        @dblclick="!row.isDir && emit('openFile', row.path, true)"
      >
        <span class="chev-slot">
          <svg
            v-if="row.isDir"
            class="chev"
            :data-open="expanded.has(row.path)"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
          >
            <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>

        <span class="glyph" :style="{ color: row.isDir ? folderAccent(row.path) : fileAccent(row.name) }">
          <svg v-if="row.isDir && expanded.has(row.path)" width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M2 4.2H6L7.3 5.5H13.5V7H3.6L2.4 12.2H2V4.2Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
            <path d="M3.4 7H14.2L12.9 12.5H2.1L3.4 7Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
          </svg>
          <svg v-else-if="row.isDir" width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M2 4.2H6.2L7.6 5.6H14V12.5H2V4.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
          </svg>
          <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path d="M4 2.5H9.5L12 5V13.5H4V2.5Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
            <path d="M9.5 2.5V5H12" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
          </svg>
        </span>

        <span class="tname">{{ row.name }}</span>

        <span v-if="!row.isDir && changedMap.has(row.path)" class="git-badge mono" :data-kind="changedMap.get(row.path)">
          {{ changedMap.get(row.path) }}
        </span>
        <span v-else-if="row.isDir && dirtyDirSet.has(row.path)" class="dirty-dot" />
      </div>

      <div v-if="rootOpen && !visibleRows.length" class="empty">
        No files indexed yet.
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
  background: var(--bg-rail);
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

.root-bar {
  height: 24px;
  flex: 0 0 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
}

.root-left {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.root-name {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.root-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  opacity: 0.72;
  transition: opacity 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .root-bar:hover .root-actions {
    opacity: 1;
  }
}

.exp-icon {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-secondary);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .exp-icon:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.exp-icon:active {
  transform: scale(0.97);
}

.chev {
  color: var(--ink-muted);
  flex-shrink: 0;
  transition: transform 140ms var(--ease-out-expo);
}

.chev[data-open="true"] {
  transform: rotate(90deg);
}

.create-row {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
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

.create-ok {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-size: 11px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .create-ok:hover {
    background: var(--bg-selected);
  }
}

.create-ok:active {
  transform: scale(0.97);
}

.exp-list {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0 12px;
}

.tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding-right: 10px;
  font-size: 12px;
  color: var(--ink-secondary);
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}

.tree-row::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 16px;
  width: calc(var(--depth, 0) * 14px);
  background-image: repeating-linear-gradient(
    to right,
    rgba(255, 255, 255, 0.06) 0,
    rgba(255, 255, 255, 0.06) 1px,
    transparent 1px,
    transparent 14px
  );
  pointer-events: none;
}

@media (hover: hover) and (pointer: fine) {
  .tree-row:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }

  .tree-row[data-active="true"]:hover {
    background: rgba(0, 122, 204, 0.28);
    color: #FFFFFF;
  }
}

.tree-row[data-active="true"] {
  background: rgba(0, 122, 204, 0.22);
  color: #FFFFFF;
}

.tree-row[data-dirty="true"] .tname {
  color: #E2C08D;
}

.tree-row[data-git="U"] .tname,
.tree-row[data-git="A"] .tname {
  color: #73C991;
}

.tree-row[data-git="D"] .tname {
  color: #F14C4C;
}

.chev-slot {
  width: 12px;
  flex: 0 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.glyph {
  width: 14px;
  flex: 0 0 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #8B949E;
}

.tname {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.git-badge {
  font-size: 10px;
  font-weight: 700;
  color: #E2C08D;
  flex-shrink: 0;
}

.git-badge[data-kind="U"],
.git-badge[data-kind="A"] {
  color: #73C991;
}

.git-badge[data-kind="D"] {
  color: #F14C4C;
}

.dirty-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #E2C08D;
  flex-shrink: 0;
}

.empty {
  padding: 12px;
  font-size: 11.5px;
  color: var(--ink-muted);
}

@media (prefers-reduced-motion: reduce) {
  .chev,
  .exp-icon,
  .create-ok,
  .root-actions,
  .tree-row {
    transition: none;
  }
}
</style>
