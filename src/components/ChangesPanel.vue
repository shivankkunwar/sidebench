<script setup lang="ts">
import { computed, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import type { ChangedFile } from "../lib/types";

const props = defineProps<{
  files: ChangedFile[];
  activePath: string | null;
  activeMode: "file" | "diff" | "staged" | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  openDiff: [path: string, staged: boolean];
  stage: [path: string];
  unstage: [path: string];
  discard: [file: ChangedFile];
  commit: [message: string, onSuccess: () => void];
  refresh: [];
}>();

const message = ref("");

const stagedFiles = computed(() => props.files.filter((f) => f.staged !== null));
const unstagedFiles = computed(() => props.files.filter((f) => f.unstaged !== null || f.untracked));

function submitCommit() {
  const msg = message.value.trim();
  if (!msg || props.busy) return;
  emit("commit", msg, () => {
    message.value = "";
  });
}

async function confirmDiscard(f: ChangedFile) {
  const label = f.untracked
    ? `Permanently delete untracked file "${f.path}"? This cannot be undone.`
    : `Discard all unstaged changes in "${f.path}"?`;
  const ok = await ask(label, { title: "Discard changes", kind: "warning" });
  if (ok) emit("discard", f);
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    submitCommit();
  }
}

function baseName(p: string) {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? p : p.slice(idx + 1);
}

function dirName(p: string) {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "" : p.slice(0, idx);
}
</script>

<template>
  <div class="changes-panel">
    <div class="commit-box">
      <textarea
        v-model="message"
        class="commit-input"
        rows="2"
        placeholder="Commit message (Mod+Enter)"
        @keydown="onKeydown"
      />
      <div class="commit-row">
        <button
          class="commit-btn"
          :disabled="!message.trim() || !files.length || busy"
          @click="submitCommit"
        >
          Commit{{ stagedFiles.length ? ` (${stagedFiles.length} staged)` : "" }}
        </button>
        <button class="icon-btn" title="Refresh git status" @click="emit('refresh')">
          ↻
        </button>
      </div>
    </div>

    <div class="lists">
      <div v-if="stagedFiles.length" class="section">
        <div class="sec-head">
          <span>Staged Changes</span>
          <span class="mono">{{ stagedFiles.length }}</span>
        </div>
        <div
          v-for="f in stagedFiles"
          :key="'s-' + f.path"
          class="file-row"
          :data-active="activePath === f.path && activeMode === 'staged'"
          @click="emit('openDiff', f.path, true)"
        >
          <span class="fname mono" :title="f.path">
            {{ baseName(f.path) }}
            <span v-if="dirName(f.path)" class="fdir">{{ dirName(f.path) }}</span>
          </span>
          <span class="row-actions">
            <button class="mini-btn" title="Unstage file" @click.stop="emit('unstage', f.path)">−</button>
            <span class="badge staged mono">{{ f.staged }}</span>
          </span>
        </div>
      </div>

      <div class="section">
        <div class="sec-head">
          <span>Changes</span>
          <span class="mono">{{ unstagedFiles.length }}</span>
        </div>
        <div
          v-for="f in unstagedFiles"
          :key="'u-' + f.path"
          class="file-row"
          :data-active="activePath === f.path && activeMode === 'diff'"
          @click="emit('openDiff', f.path, false)"
        >
          <span class="fname mono" :title="f.path">
            {{ baseName(f.path) }}
            <span v-if="dirName(f.path)" class="fdir">{{ dirName(f.path) }}</span>
          </span>
          <span class="row-actions">
            <button class="mini-btn" title="Discard changes" @click.stop="confirmDiscard(f)">↩</button>
            <button class="mini-btn" title="Stage file" @click.stop="emit('stage', f.path)">+</button>
            <span class="badge mono" :data-kind="f.untracked ? 'u' : f.unstaged">
              {{ f.untracked ? "U" : f.unstaged }}
            </span>
          </span>
        </div>
        <div v-if="!unstagedFiles.length && !stagedFiles.length" class="empty">
          Working tree clean.
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.changes-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1 1 52%;
  overflow: hidden;
}

.commit-box {
  padding: 8px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.commit-input {
  width: 100%;
  resize: none;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font: inherit;
  outline: none;
}

.commit-input:focus {
  border-color: var(--ink-secondary);
}

.commit-row {
  display: flex;
  gap: 5px;
}

.commit-btn {
  flex: 1 1 auto;
  height: 26px;
  border: 0;
  border-radius: 5px;
  background: var(--ink-primary);
  color: var(--bg-canvas);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  transition: transform 150ms var(--ease-out), opacity 120ms ease;
}

.commit-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.commit-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.icon-btn {
  width: 26px;
  height: 26px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  cursor: pointer;
}

.lists {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sec-head {
  display: flex;
  justify-content: space-between;
  padding: 2px 6px 4px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.file-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 5px;
  cursor: pointer;
  color: var(--ink-secondary);
}

@media (hover: hover) and (pointer: fine) {
  .file-row:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
  .file-row:hover .mini-btn {
    opacity: 1;
  }
}

.file-row[data-active="true"] {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.fname {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
}

.fdir {
  color: var(--ink-muted);
  margin-left: 5px;
  font-size: 10.5px;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.mini-btn {
  opacity: 0;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--ink-secondary);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
}

.mini-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.badge {
  width: 14px;
  text-align: center;
  font-size: 10px;
  font-weight: 700;
  color: var(--status-waiting);
}

.badge.staged,
.badge[data-kind="u"] {
  color: var(--status-working);
}

.badge[data-kind="D"] {
  color: oklch(68% 0.17 22);
}

.empty {
  padding: 10px 6px;
  color: var(--ink-muted);
  font-size: 11px;
}
</style>
