<script setup lang="ts">
import { computed, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import type { ChangedFile } from "../lib/types";

const props = defineProps<{
  files: ChangedFile[];
  activePath: string | null;
  activeMode: "file" | "diff" | "staged" | "commit" | null;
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
const stagedOpen = ref(true);
const changesOpen = ref(true);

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

// Git status letter -> row kind for VS Code SCM colors: M modified, U/A added, D deleted.
function rowKind(f: ChangedFile, staged: boolean) {
  if (staged) return f.staged === "D" ? "D" : "staged";
  return f.untracked ? "U" : (f.unstaged ?? "M");
}

function dirName(p: string) {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "" : p.slice(0, idx);
}
</script>

<template>
  <div class="changes-panel">
    <div class="view-head">
      <span class="view-title">Source Control</span>
      <button class="head-icon" title="Refresh Source Control" @click="emit('refresh')">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
          <path d="M12.5 8A4.5 4.5 0 1 1 11.2 4.8M12.5 2.8V5.2H10.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>

    <div class="commit-box">
      <textarea
        v-model="message"
        class="commit-input"
        rows="2"
        placeholder="Message (Ctrl+Enter to commit)"
        @keydown="onKeydown"
      />
      <button
        class="commit-btn"
        :disabled="!message.trim() || !files.length || busy"
        @click="submitCommit"
      >
        Commit{{ stagedFiles.length ? ` (${stagedFiles.length} staged)` : "" }}
      </button>
    </div>

    <div class="lists">
      <div v-if="stagedFiles.length" class="section">
        <button class="sec-head" @click="stagedOpen = !stagedOpen">
          <span class="sec-left">
            <svg class="chev" :data-open="stagedOpen" width="11" height="11" viewBox="0 0 16 16" fill="none">
              <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>Staged Changes</span>
          </span>
          <span class="sec-cnt mono">{{ stagedFiles.length }}</span>
        </button>

        <template v-if="stagedOpen">
          <div
            v-for="f in stagedFiles"
            :key="'s-' + f.path"
            class="file-row"
            :data-kind="rowKind(f, true)"
            :data-active="activePath === f.path && activeMode === 'staged'"
            @click="emit('openDiff', f.path, true)"
          >
            <span class="fname" :title="f.path">
              {{ baseName(f.path) }}
              <span v-if="dirName(f.path)" class="fdir">{{ dirName(f.path) }}</span>
            </span>
            <span class="row-actions">
              <button class="mini-btn" title="Unstage changes" @click.stop="emit('unstage', f.path)">−</button>
              <span class="badge mono">{{ f.staged }}</span>
            </span>
          </div>
        </template>
      </div>

      <div class="section">
        <button class="sec-head" @click="changesOpen = !changesOpen">
          <span class="sec-left">
            <svg class="chev" :data-open="changesOpen" width="11" height="11" viewBox="0 0 16 16" fill="none">
              <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>Changes</span>
          </span>
          <span class="sec-cnt mono">{{ unstagedFiles.length }}</span>
        </button>

        <template v-if="changesOpen">
          <div
            v-for="f in unstagedFiles"
            :key="'u-' + f.path"
            class="file-row"
            :data-kind="rowKind(f, false)"
            :data-active="activePath === f.path && activeMode === 'diff'"
            @click="emit('openDiff', f.path, false)"
          >
            <span class="fname" :title="f.path">
              {{ baseName(f.path) }}
              <span v-if="dirName(f.path)" class="fdir">{{ dirName(f.path) }}</span>
            </span>
            <span class="row-actions">
              <button class="mini-btn" title="Discard changes" @click.stop="confirmDiscard(f)">↩</button>
              <button class="mini-btn" title="Stage changes" @click.stop="emit('stage', f.path)">+</button>
              <span class="badge mono">{{ f.untracked ? "U" : f.unstaged }}</span>
            </span>
          </div>
          <div v-if="!unstagedFiles.length && !stagedFiles.length" class="empty">
            Working tree clean.
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.changes-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.view-head {
  height: 32px;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 12px;
}

.view-title {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-secondary);
}

.head-icon {
  width: 22px;
  height: 22px;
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
  .head-icon:hover {
    background: var(--bg-elevated);
    color: var(--ink-primary);
  }
}

.head-icon:active {
  transform: scale(0.97);
}

.commit-box {
  padding: 0 10px 8px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.commit-input {
  width: 100%;
  resize: none;
  padding: 6px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.commit-input:focus {
  border-color: var(--vscode-focus);
  box-shadow: 0 0 0 1px var(--vscode-focus);
}

.commit-btn {
  width: 100%;
  height: 26px;
  border: 0;
  border-radius: 4px;
  background: var(--vscode-accent);
  color: #ffffff;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: transform var(--dur-press) var(--ease-out-quad), background-color 120ms ease, opacity 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .commit-btn:hover:not(:disabled) {
    background: var(--vscode-accent-hover);
  }
}

.commit-btn:focus-visible {
  outline: 1px solid var(--vscode-focus);
  outline-offset: 2px;
}

.commit-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.commit-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.lists {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sec-head {
  width: 100%;
  height: 22px;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px 0 6px;
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-secondary);
  cursor: pointer;
}

.sec-left {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sec-cnt {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--ink-secondary);
}

.chev {
  color: var(--ink-muted);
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

.file-row {
  --git-ink: var(--vscode-git-modified);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 22px;
  padding: 0 10px 0 18px;
  cursor: pointer;
}

.file-row[data-kind="U"],
.file-row[data-kind="A"] {
  --git-ink: var(--vscode-git-untracked);
}

.file-row[data-kind="staged"] {
  --git-ink: var(--vscode-git-staged);
}

.file-row[data-kind="D"] {
  --git-ink: var(--vscode-git-deleted);
}

.file-row[data-kind="D"] .fname {
  text-decoration: line-through;
}

@media (hover: hover) and (pointer: fine) {
  .file-row:hover {
    background: var(--bg-elevated);
  }
  .file-row:hover .mini-btn {
    opacity: 1;
  }
}

.file-row[data-active="true"] {
  background: var(--vscode-selection);
}

.fname {
  color: var(--git-ink);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
}

.fdir {
  color: var(--vscode-fg-muted);
  margin-left: 5px;
  font-size: 10.5px;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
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
  transition: opacity 100ms ease, background-color 120ms ease;
}

.mini-btn:focus-visible {
  opacity: 1;
}

@media (hover: hover) and (pointer: fine) {
  .mini-btn:hover {
    background: var(--bg-hover);
    color: var(--ink-primary);
  }
}

.badge {
  width: 14px;
  text-align: center;
  font-size: 10px;
  font-weight: 700;
  color: var(--git-ink);
}

.empty {
  padding: 8px 18px;
  color: var(--ink-muted);
  font-size: 11.5px;
}
</style>
