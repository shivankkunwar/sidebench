<script setup lang="ts">
import { computed, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import { fileAccent } from "../lib/fileIcons";
import type { ChangedFile, SyncOp } from "../lib/types";

const props = defineProps<{
  files: ChangedFile[];
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  activePath: string | null;
  activeMode: "file" | "diff" | "staged" | "commit" | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  openDiff: [path: string, staged: boolean];
  openFile: [path: string];
  stage: [path: string];
  unstage: [path: string];
  discard: [file: ChangedFile];
  stageAll: [];
  unstageAll: [files: ChangedFile[]];
  discardAll: [files: ChangedFile[]];
  commit: [message: string, onSuccess: () => void];
  sync: [op: SyncOp];
  refresh: [];
}>();

const message = ref("");
const stagedOpen = ref(true);
const changesOpen = ref(true);

const stagedFiles = computed(() => props.files.filter((f) => f.staged !== null));
const unstagedFiles = computed(() => props.files.filter((f) => f.unstaged !== null || f.untracked));
const placeholder = computed(() =>
  props.branch ? `Message (Ctrl+Enter to commit on "${props.branch}")` : "Message (Ctrl+Enter to commit)"
);

/** VS Code's SCM action button: Commit, else Publish Branch, else Sync Changes. */
const action = computed<"commit" | "publish" | "sync">(() => {
  if (props.files.length) return "commit";
  if (props.branch && !props.upstream) return "publish";
  if (props.ahead || props.behind) return "sync";
  return "commit";
});

function runAction() {
  if (action.value === "commit") void submitCommit();
  else emit("sync", action.value);
}

async function submitCommit() {
  const msg = message.value.trim();
  if (props.busy || !props.files.length) return;
  if (!msg) {
    document.querySelector<HTMLTextAreaElement>(".scm-input")?.focus();
    return;
  }
  // VS Code smart commit: nothing staged -> offer to stage everything and commit.
  if (!stagedFiles.value.length) {
    const ok = await ask(
      "There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?",
      { title: "Source Control", kind: "warning", okLabel: "Yes", cancelLabel: "Cancel" }
    );
    if (!ok) return;
  }
  emit("commit", msg, () => {
    message.value = "";
  });
}

async function confirmDiscard(f: ChangedFile) {
  const label = f.untracked
    ? `Are you sure you want to DELETE ${baseName(f.path)}?\n\nThis is IRREVERSIBLE! This file will be FOREVER LOST if you proceed.`
    : `Are you sure you want to discard changes in ${baseName(f.path)}?`;
  const ok = await ask(label, {
    title: "Source Control",
    kind: "warning",
    okLabel: f.untracked ? "Delete File" : "Discard File",
    cancelLabel: "Cancel",
  });
  if (ok) emit("discard", f);
}

async function confirmDiscardAll() {
  const list = unstagedFiles.value;
  if (!list.length) return;
  const untracked = list.filter((f) => f.untracked).length;
  const extra = untracked ? `\n\n${untracked} untracked file(s) will be DELETED.` : "";
  const ok = await ask(
    `Are you sure you want to discard ALL changes in ${list.length} file(s)?${extra}\n\nThis is IRREVERSIBLE!`,
    { title: "Source Control", kind: "warning", okLabel: "Discard All", cancelLabel: "Cancel" }
  );
  if (ok) emit("discardAll", list);
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    void submitCommit();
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

/** The single git letter VS Code shows for a row. */
function letter(f: ChangedFile, staged: boolean): string {
  if (staged) return f.staged ?? "M";
  return f.untracked ? "U" : (f.unstaged ?? "M");
}
</script>

<template>
  <div class="scm">
    <div class="view-head">
      <span class="view-title">Source Control</span>
      <span class="head-actions">
        <button class="act" title="Commit (Ctrl+Enter)" :disabled="busy || !files.length" @click="submitCommit">
          <i class="codicon codicon-check" />
        </button>
        <button class="act" title="Refresh" @click="emit('refresh')">
          <i class="codicon codicon-refresh" />
        </button>
      </span>
    </div>

    <div class="scm-body">
      <div class="commit-box">
        <textarea
          v-model="message"
          class="scm-input"
          rows="1"
          :placeholder="placeholder"
          @keydown="onKeydown"
        />
        <button
          class="commit-btn"
          :disabled="busy || (action === 'commit' && !files.length)"
          :title="action === 'publish' ? `Publish ${branch} to a remote` : action === 'sync' ? 'Pull then push' : 'Commit (Ctrl+Enter)'"
          @click="runAction"
        >
          <template v-if="action === 'publish'">
            <i class="codicon codicon-cloud-upload" />
            <span>Publish Branch</span>
          </template>
          <template v-else-if="action === 'sync'">
            <i class="codicon codicon-sync" />
            <span>Sync Changes</span>
            <span class="sync-counts">{{ behind ? `${behind}↓ ` : "" }}{{ ahead ? `${ahead}↑` : "" }}</span>
          </template>
          <template v-else>
            <i class="codicon codicon-check" />
            <span>Commit</span>
          </template>
        </button>
      </div>

      <div v-if="stagedFiles.length" class="group">
        <div class="group-head" role="button" tabindex="0" @click="stagedOpen = !stagedOpen" @keydown.enter="stagedOpen = !stagedOpen">
          <i class="codicon" :class="stagedOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'" />
          <span class="group-label">Staged Changes</span>
          <span class="row-actions">
            <button class="act" title="Unstage All Changes" @click.stop="emit('unstageAll', stagedFiles)">
              <i class="codicon codicon-remove" />
            </button>
          </span>
          <span class="count">{{ stagedFiles.length }}</span>
        </div>
        <template v-if="stagedOpen">
          <div
            v-for="f in stagedFiles"
            :key="'s-' + f.path"
            class="row"
            tabindex="0"
            :data-letter="letter(f, true)"
            :data-active="activePath === f.path && activeMode === 'staged'"
            :title="`${f.path} • ${letter(f, true)}`"
            @click="emit('openDiff', f.path, true)"
            @keydown.enter="emit('openDiff', f.path, true)"
          >
            <i class="codicon codicon-file icon" :style="{ color: fileAccent(f.path) }" />
            <span class="label">
              <span class="name">{{ baseName(f.path) }}</span>
              <span v-if="dirName(f.path)" class="desc">{{ dirName(f.path) }}</span>
            </span>
            <span class="row-actions">
              <button v-if="f.staged !== 'D'" class="act" title="Open File" @click.stop="emit('openFile', f.path)">
                <i class="codicon codicon-go-to-file" />
              </button>
              <button class="act" title="Unstage Changes" @click.stop="emit('unstage', f.path)">
                <i class="codicon codicon-remove" />
              </button>
            </span>
            <span class="letter">{{ letter(f, true) }}</span>
          </div>
        </template>
      </div>

      <div class="group">
        <div class="group-head" role="button" tabindex="0" @click="changesOpen = !changesOpen" @keydown.enter="changesOpen = !changesOpen">
          <i class="codicon" :class="changesOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'" />
          <span class="group-label">Changes</span>
          <span v-if="unstagedFiles.length" class="row-actions">
            <button class="act" title="Discard All Changes" @click.stop="confirmDiscardAll">
              <i class="codicon codicon-discard" />
            </button>
            <button class="act" title="Stage All Changes" @click.stop="emit('stageAll')">
              <i class="codicon codicon-add" />
            </button>
          </span>
          <span class="count">{{ unstagedFiles.length }}</span>
        </div>
        <template v-if="changesOpen">
          <div
            v-for="f in unstagedFiles"
            :key="'u-' + f.path"
            class="row"
            tabindex="0"
            :data-letter="letter(f, false)"
            :data-active="activePath === f.path && activeMode === 'diff'"
            :title="`${f.path} • ${f.untracked ? 'Untracked' : letter(f, false)}`"
            @click="emit('openDiff', f.path, false)"
            @keydown.enter="emit('openDiff', f.path, false)"
          >
            <i class="codicon codicon-file icon" :style="{ color: fileAccent(f.path) }" />
            <span class="label">
              <span class="name">{{ baseName(f.path) }}</span>
              <span v-if="dirName(f.path)" class="desc">{{ dirName(f.path) }}</span>
            </span>
            <span class="row-actions">
              <button v-if="f.unstaged !== 'D'" class="act" title="Open File" @click.stop="emit('openFile', f.path)">
                <i class="codicon codicon-go-to-file" />
              </button>
              <button class="act" title="Discard Changes" @click.stop="confirmDiscard(f)">
                <i class="codicon codicon-discard" />
              </button>
              <button class="act" title="Stage Changes" @click.stop="emit('stage', f.path)">
                <i class="codicon codicon-add" />
              </button>
            </span>
            <span class="letter">{{ letter(f, false) }}</span>
          </div>
        </template>
      </div>

      <div v-if="!files.length" class="empty">No changes. The working tree matches HEAD.</div>
    </div>
  </div>
</template>

<style scoped>
/* VS Code Dark Modern Source Control, on Sidebench's black canvas. */
.scm {
  --row-h: 22px;
  --git-M: #e2c08d;
  --git-U: #73c991;
  --git-A: #81b88b;
  --git-D: #c74e39;
  --git-R: #73c991;
  --git-C: #e4676b;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  font-size: 13px;
  color: #cccccc;
}

.view-head {
  flex: 0 0 35px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 0 20px;
}

.view-title {
  font-size: 11px;
  font-weight: 400;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: #cccccc;
}

.head-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 120ms ease;
}

.scm:hover .head-actions,
.scm:focus-within .head-actions {
  opacity: 1;
}

.scm-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.commit-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 12px 8px 20px;
}

.scm-input {
  width: 100%;
  min-height: 28px;
  max-height: 160px;
  field-sizing: content;
  resize: none;
  padding: 4px 6px;
  border: 1px solid #3c3c3c;
  border-radius: 2px;
  background: #1a1a1a;
  color: #cccccc;
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  outline: none;
}

.scm-input::placeholder {
  color: #989898;
}

.scm-input:focus {
  border-color: #0078d4;
}

.commit-btn {
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 0;
  border-radius: 2px;
  background: #0078d4;
  color: #ffffff;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background-color 120ms ease, transform 120ms ease;
}

.sync-counts {
  font-variant-numeric: tabular-nums;
}

.commit-btn .codicon {
  font-size: 14px;
}

@media (hover: hover) and (pointer: fine) {
  .commit-btn:hover:not(:disabled) {
    background: #026ec1;
  }
}

.commit-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.commit-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.commit-btn:focus-visible {
  outline: 1px solid #ffffff;
  outline-offset: -3px;
}

.group-head,
.row {
  height: var(--row-h);
  display: flex;
  align-items: center;
  cursor: pointer;
  user-select: none;
  outline: none;
}

.group-head {
  padding: 0 12px 0 4px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}

.group-head .codicon {
  width: 16px;
  font-size: 16px;
  margin-right: 2px;
}

.group-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin-left: 4px;
  border-radius: 11px;
  background: #616161;
  color: #f8f8f8;
  font-size: 11px;
  font-weight: 400;
  line-height: 18px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.row {
  padding: 0 12px 0 22px;
}

.icon {
  flex: 0 0 16px;
  font-size: 14px;
  margin-right: 6px;
}

.label {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  overflow: hidden;
  white-space: nowrap;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--ink, #cccccc);
}

.desc {
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  opacity: 0.7;
}

.letter {
  flex: 0 0 auto;
  width: 14px;
  margin-left: 6px;
  text-align: center;
  font-size: 12px;
  color: var(--ink, #cccccc);
}

.row[data-letter="M"] { --ink: var(--git-M); }
.row[data-letter="U"] { --ink: var(--git-U); }
.row[data-letter="A"] { --ink: var(--git-A); }
.row[data-letter="R"] { --ink: var(--git-R); }
.row[data-letter="C"] { --ink: var(--git-C); }
.row[data-letter="D"] { --ink: var(--git-D); }
.row[data-letter="D"] .name { text-decoration: line-through; }

.row-actions {
  display: none;
  align-items: center;
  gap: 2px;
}

.act {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #cccccc;
  cursor: pointer;
}

.act .codicon {
  font-size: 16px;
}

.act:disabled {
  opacity: 0.4;
  cursor: default;
}

@media (hover: hover) and (pointer: fine) {
  .act:hover:not(:disabled) {
    background: rgba(90, 93, 94, 0.31);
  }
  .group-head:hover,
  .row:hover {
    background: #2a2d2e;
  }
  .group-head:hover .row-actions,
  .row:hover .row-actions {
    display: inline-flex;
  }
}

.group-head:focus-visible .row-actions,
.row:focus-visible .row-actions,
.row[data-active="true"] .row-actions {
  display: inline-flex;
}

.row[data-active="true"] {
  background: #37373d;
}

.row:focus-visible,
.group-head:focus-visible {
  background: #04395e;
  box-shadow: inset 0 0 0 1px #0078d4;
}

.empty {
  padding: 8px 20px;
  color: #8b949e;
  font-size: 12px;
}
</style>
