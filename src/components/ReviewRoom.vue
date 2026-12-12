<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import ChangesPanel from "./ChangesPanel.vue";
import GitGraph from "./GitGraph.vue";
import ExplorerTree from "./ExplorerTree.vue";
import {
  mountMergeEditor,
  mountSingleEditor,
  type ActiveEditorHandle,
} from "../lib/editor";
import {
  fitTerminal,
  focusTerminal,
  mountTerminal,
  setTerminalVisibility,
} from "../lib/terminals";
import type {
  BranchInfo,
  ChangedFile,
  CommitRow,
  DocumentSnapshot,
  OpenTab,
  RepoStatus,
  SaveOutcome,
  Space,
  SyncOp,
} from "../lib/types";

const props = defineProps<{
  space: Space;
  visible: boolean;
  drawerOpen: boolean;
  status: RepoStatus | null;
  commits: CommitRow[];
  branches: BranchInfo[];
  files: string[];
}>();

const emit = defineEmits<{
  toggleDrawer: [];
  refreshAll: [];
  toast: [msg: string];
}>();

const sideTab = ref<"changes" | "explorer">("changes");
const tabs = ref<OpenTab[]>([]);
const activeTabKey = ref<string | null>(null);
const busy = ref(false);
const conflict = ref<{ diskText: string; diskHash: string } | null>(null);

const editorSlot = ref<HTMLElement | null>(null);
const drawerSlot = ref<HTMLElement | null>(null);

// Keep imperative CodeMirror instance and unsaved drafts outside Vue reactivity.
let activeEditor: ActiveEditorHandle | null = null;
let activeMeta: DocumentSnapshot | null = null;
let loadedKey: string | null = null;
let loadGen = 0;
const drafts = new Map<string, string>();

const activeTab = computed(() => tabs.value.find((t) => t.key === activeTabKey.value) ?? null);
const quickShellId = computed(() => 1_000_000 + props.space.id);

function persistCurrentDraft() {
  if (!activeEditor || !loadedKey) return;
  const tab = tabs.value.find((t) => t.key === loadedKey);
  if (tab && tab.dirty) {
    drafts.set(loadedKey, activeEditor.getText());
  } else {
    drafts.delete(loadedKey);
  }
}

function destroyEditor() {
  persistCurrentDraft();
  activeEditor?.destroy();
  activeEditor = null;
  activeMeta = null;
  loadedKey = null;
  conflict.value = null;
  if (editorSlot.value) editorSlot.value.replaceChildren();
}

async function openTab(path: string, mode: "file" | "diff" | "staged", pin: boolean, line?: number) {
  const key = `${mode}:${path}`;
  const existing = tabs.value.find((t) => t.key === key);
  if (existing) {
    if (pin) existing.preview = false;
    if (line) existing.line = line;
    activeTabKey.value = key;
    if (line && activeEditor && loadedKey === key) activeEditor.jumpToLine(line);
    return;
  }

  const nextTab: OpenTab = { key, path, mode, preview: !pin, dirty: false, line };
  if (!pin) {
    const prevIdx = tabs.value.findIndex((t) => t.preview && !t.dirty);
    if (prevIdx !== -1) tabs.value.splice(prevIdx, 1, nextTab);
    else tabs.value.push(nextTab);
  } else {
    tabs.value.push(nextTab);
  }
  activeTabKey.value = key;
}

async function closeTab(key: string) {
  const idx = tabs.value.findIndex((t) => t.key === key);
  if (idx === -1) return;
  const tab = tabs.value[idx];
  if (tab.dirty) {
    const discard = await ask(`Close "${tab.path}" and discard unsaved edits?`, {
      title: "Unsaved changes",
      kind: "warning",
    });
    if (!discard) return;
  }
  drafts.delete(key);
  if (loadedKey === key) loadedKey = null;
  tabs.value.splice(idx, 1);
  if (activeTabKey.value === key) {
    activeTabKey.value = tabs.value[Math.min(idx, tabs.value.length - 1)]?.key ?? null;
  }
}

async function loadActiveTab() {
  const gen = ++loadGen;
  destroyEditor();
  const tab = activeTab.value;
  if (!tab || !editorSlot.value) return;

  try {
    if (tab.mode === "file") {
      const snap = await invoke<DocumentSnapshot>("doc_open", {
        cwd: props.space.cwd,
        relPath: tab.path,
      });
      if (gen !== loadGen || !editorSlot.value) return;
      const draft = drafts.get(tab.key);
      activeMeta = snap;
      loadedKey = tab.key;
      activeEditor = mountSingleEditor({
        parent: editorSlot.value,
        path: tab.path,
        text: draft ?? snap.text,
        cleanText: snap.text,
        readonly: snap.readonly,
        line: tab.line,
        onDirty: (dirty) => {
          tab.dirty = dirty;
          if (dirty) tab.preview = false;
          else drafts.delete(tab.key);
        },
      });
      tab.dirty = draft !== undefined && draft !== snap.text;
    } else if (tab.mode === "diff") {
      const [indexBlob, workSnap] = await Promise.all([
        invoke<string | null>("git_blob", { cwd: props.space.cwd, revSpec: `:./${tab.path}` }),
        invoke<DocumentSnapshot>("doc_open", { cwd: props.space.cwd, relPath: tab.path }).catch(
          (): DocumentSnapshot => ({
            path: tab.path,
            text: "",
            hash: "",
            eol: "lf",
            hasBom: false,
            readonly: true,
          })
        ),
      ]);
      if (gen !== loadGen || !editorSlot.value) return;
      const draft = drafts.get(tab.key);
      activeMeta = workSnap;
      loadedKey = tab.key;
      activeEditor = mountMergeEditor({
        parent: editorSlot.value,
        path: tab.path,
        leftText: indexBlob ?? "",
        rightText: draft ?? workSnap.text,
        cleanRightText: workSnap.text,
        rightReadonly: workSnap.readonly,
        line: tab.line,
        onDirty: (dirty) => {
          tab.dirty = dirty;
          if (dirty) tab.preview = false;
          else drafts.delete(tab.key);
        },
      });
      tab.dirty = draft !== undefined && draft !== workSnap.text;
    } else {
      const [headBlob, indexBlob] = await Promise.all([
        invoke<string | null>("git_blob", { cwd: props.space.cwd, revSpec: `HEAD:./${tab.path}` }),
        invoke<string | null>("git_blob", { cwd: props.space.cwd, revSpec: `:./${tab.path}` }),
      ]);
      if (gen !== loadGen || !editorSlot.value) return;
      loadedKey = tab.key;
      activeEditor = mountMergeEditor({
        parent: editorSlot.value,
        path: tab.path,
        leftText: headBlob ?? "",
        rightText: indexBlob ?? "",
        rightReadonly: true,
        line: tab.line,
        onDirty: () => {},
      });
    }
  } catch (err) {
    if (gen === loadGen) {
      emit("toast", `Open failed: ${String(err)}`);
    }
  }
}

async function saveActive(force = false) {
  const tab = activeTab.value;
  if (!tab || !activeEditor || !activeMeta || activeMeta.readonly || tab.mode === "staged") return;
  try {
    const outcome = await invoke<SaveOutcome>("doc_save", {
      cwd: props.space.cwd,
      relPath: tab.path,
      text: activeEditor.getText(),
      expectedHash: force ? null : activeMeta.hash,
      eol: activeMeta.eol,
      hasBom: activeMeta.hasBom,
      format: true,
    });

    if (outcome.status === "conflict") {
      conflict.value = { diskText: outcome.diskText, diskHash: outcome.diskHash };
      return;
    }

    conflict.value = null;
    activeMeta.hash = outcome.hash;
    if (outcome.formatted && outcome.text !== activeEditor.getText()) {
      activeEditor.setRightText(outcome.text);
    }
    activeEditor.markClean(outcome.text);
    drafts.delete(tab.key);
    tab.dirty = false;
    emit("toast", outcome.formatted ? `Saved + formatted ${tab.path}` : `Saved ${tab.path}`);
    emit("refreshAll");
  } catch (err) {
    emit("toast", `Save failed: ${String(err)}`);
  }
}

function acceptDiskVersion() {
  if (!conflict.value || !activeEditor || !activeMeta || !activeTab.value) return;
  activeEditor.setRightText(conflict.value.diskText);
  activeEditor.markClean(conflict.value.diskText);
  activeMeta.hash = conflict.value.diskHash;
  drafts.delete(activeTab.value.key);
  activeTab.value.dirty = false;
  conflict.value = null;
}

async function stageCurrentHunk() {
  const tab = activeTab.value;
  if (!tab || !activeEditor || tab.mode !== "diff") return;
  const nextIndex = activeEditor.buildNextIndexAfterStageFirstHunk();
  if (nextIndex === null) return;
  try {
    await invoke("git_set_index", {
      cwd: props.space.cwd,
      relPath: tab.path,
      content: nextIndex,
    });
    activeEditor.setLeftText(nextIndex);
    emit("toast", `Staged hunk in ${tab.path}`);
    emit("refreshAll");
  } catch (err) {
    emit("toast", `Stage hunk failed: ${String(err)}`);
  }
}

async function runGitAction(fn: () => Promise<unknown>, okMsg: string, onSuccess?: () => void) {
  busy.value = true;
  try {
    await fn();
    onSuccess?.();
    emit("toast", okMsg);
    emit("refreshAll");
    if (activeTab.value && activeTab.value.mode !== "file" && !activeTab.value.dirty) {
      await loadActiveTab();
    }
  } catch (err) {
    emit("toast", String(err));
  } finally {
    busy.value = false;
  }
}

async function handleCreateEntry(relPath: string, isDir: boolean) {
  try {
    await invoke("doc_create", { cwd: props.space.cwd, relPath, isDir });
    emit("refreshAll");
    if (!isDir) {
      await openTab(relPath, "file", true);
    }
  } catch (err) {
    emit("toast", `Create failed: ${String(err)}`);
  }
}

async function syncDrawerTerminal() {
  if (!props.drawerOpen || !props.visible) {
    setTerminalVisibility(quickShellId.value, false);
    return;
  }
  await nextTick();
  if (!drawerSlot.value) return;
  await mountTerminal({
    id: quickShellId.value,
    spaceId: props.space.id,
    cwd: props.space.cwd,
    slot: drawerSlot.value,
    visible: true,
  });
  setTimeout(() => {
    fitTerminal(quickShellId.value);
    focusTerminal(quickShellId.value);
  }, 240);
}

watch(activeTabKey, () => void loadActiveTab());
watch(() => props.space.id, () => {
  drafts.clear();
  tabs.value = [];
  activeTabKey.value = null;
  destroyEditor();
  void syncDrawerTerminal();
});
watch([() => props.drawerOpen, () => props.visible], () => void syncDrawerTerminal());

defineExpose({
  openFileAt: (path: string, line?: number) => openTab(path, "file", true, line),
  saveActive: () => saveActive(false),
  closeActiveTab: () => {
    if (activeTabKey.value) void closeTab(activeTabKey.value);
  },
});

onMounted(() => {
  if (props.drawerOpen && props.visible) void syncDrawerTerminal();
});

onUnmounted(() => {
  destroyEditor();
});
</script>

<template>
  <div class="review-room">
    <div class="review-body">
      <aside class="side">
        <div class="side-tabs">
          <button
            class="side-tab"
            :data-active="sideTab === 'changes'"
            @click="sideTab = 'changes'"
          >
            Changes
            <span v-if="status?.files.length" class="cnt mono">{{ status.files.length }}</span>
          </button>
          <button
            class="side-tab"
            :data-active="sideTab === 'explorer'"
            @click="sideTab = 'explorer'"
          >
            Explorer
          </button>
        </div>

        <template v-if="sideTab === 'changes'">
          <ChangesPanel
            :files="status?.files ?? []"
            :active-path="activeTab?.path ?? null"
            :active-mode="activeTab?.mode ?? null"
            :busy="busy"
            @open-diff="(p, staged) => openTab(p, staged ? 'staged' : 'diff', false)"
            @stage="(p) => runGitAction(() => invoke('git_stage', { cwd: space.cwd, relPath: p }), `Staged ${p}`)"
            @unstage="(p) => runGitAction(() => invoke('git_unstage', { cwd: space.cwd, relPath: p }), `Unstaged ${p}`)"
            @discard="(f: ChangedFile) => runGitAction(() => invoke('git_discard', { cwd: space.cwd, relPath: f.path, untracked: f.untracked }), `Discarded ${f.path}`)"
            @commit="(msg, onOk) => runGitAction(() => invoke('git_commit', { cwd: space.cwd, message: msg }), 'Committed', onOk)"
            @refresh="emit('refreshAll')"
          />
          <GitGraph
            :commits="commits"
            :branches="branches"
            :current-branch="status?.branch ?? ''"
            :ahead="status?.ahead ?? 0"
            :behind="status?.behind ?? 0"
            :busy="busy"
            @sync="(op: SyncOp) => runGitAction(() => invoke('git_sync', { cwd: space.cwd, op }), `git ${op} done`)"
            @switch-branch="(name, create) => runGitAction(() => invoke('git_switch_branch', { cwd: space.cwd, name, create }), `Switched to ${name}`)"
          />
        </template>

        <ExplorerTree
          v-else
          :files="files"
          :changed-files="status?.files ?? []"
          :active-path="activeTab?.path ?? null"
          @open-file="(p, pin) => openTab(p, 'file', pin)"
          @create-entry="handleCreateEntry"
          @refresh="emit('refreshAll')"
        />
      </aside>

      <section class="editor-col">
        <div class="tabbar">
          <div class="tabs-scroll">
            <div
              v-for="t in tabs"
              :key="t.key"
              class="tab mono"
              :data-active="t.key === activeTabKey"
              :data-preview="t.preview"
              @click="activeTabKey = t.key"
              @dblclick="t.preview = false"
            >
              <span>{{ t.path.slice(t.path.lastIndexOf("/") + 1) }}</span>
              <span v-if="t.mode === 'diff'" class="tab-tag">diff</span>
              <span v-else-if="t.mode === 'staged'" class="tab-tag">staged</span>
              <span v-if="t.dirty" class="dirty-dot" />
              <button class="tab-x" @click.stop="closeTab(t.key)">×</button>
            </div>
          </div>

          <div class="editor-tools">
            <button
              v-if="activeTab?.mode === 'diff'"
              class="tool-btn"
              @click="stageCurrentHunk"
            >
              + Stage Hunk
            </button>
            <button
              v-if="activeTab && activeTab.mode !== 'staged'"
              class="tool-btn"
              title="Mod+S"
              @click="saveActive(false)"
            >
              Save
            </button>
            <button class="tool-btn" title="Mod+J" @click="emit('toggleDrawer')">
              {{ drawerOpen ? "Hide Shell" : "Shell" }}
            </button>
          </div>
        </div>

        <div v-if="conflict" class="conflict-bar">
          <span>File changed on disk while you had unsaved edits.</span>
          <div class="conflict-actions">
            <button class="tool-btn" @click="saveActive(true)">Keep Mine</button>
            <button class="tool-btn" @click="acceptDiskVersion">Load Disk</button>
          </div>
        </div>

        <div class="editor-host">
          <div v-if="!activeTab" class="empty-editor">
            <div class="empty-title">No file open</div>
            <p class="muted">Click any file in Changes to review its editable diff, or press Mod+P to open a file.</p>
          </div>
          <div ref="editorSlot" class="cm-slot" :style="{ display: activeTab ? 'block' : 'none' }" />
        </div>
      </section>
    </div>

    <div class="drawer" :data-open="drawerOpen">
      <div class="drawer-head">
        <span class="mono">Quick Shell · {{ space.name }}</span>
        <button class="tool-btn" @click="emit('toggleDrawer')">Close</button>
      </div>
      <div ref="drawerSlot" class="drawer-slot" />
    </div>
  </div>
</template>

<style scoped>
.review-room {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--bg-canvas);
}

.review-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.side {
  width: 268px;
  flex: 0 0 268px;
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
  user-select: none;
}

.side-tabs {
  display: flex;
  padding: 5px 6px;
  gap: 4px;
  border-bottom: 1px solid var(--border-subtle);
}

.side-tab {
  flex: 1 1 0;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-muted);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.side-tab[data-active="true"] {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.cnt {
  font-size: 10px;
  color: var(--status-waiting);
}

.editor-col {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tabbar {
  height: 32px;
  flex: 0 0 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--bg-rail);
  border-bottom: 1px solid var(--border-subtle);
  padding: 0 6px;
  gap: 8px;
  user-select: none;
}

.tabs-scroll {
  display: flex;
  align-items: center;
  gap: 3px;
  overflow-x: auto;
  min-width: 0;
  flex: 1 1 auto;
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  font-size: 11px;
  color: var(--ink-secondary);
  cursor: pointer;
  white-space: nowrap;
}

.tab[data-preview="true"] {
  font-style: italic;
}

.tab[data-active="true"] {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

.tab-tag {
  font-size: 9.5px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-canvas);
  color: var(--ink-muted);
}

.dirty-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--status-waiting);
}

.tab-x {
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  padding: 0 2px;
}

.tab-x:hover {
  color: var(--ink-primary);
}

.editor-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.tool-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: 11px;
  cursor: pointer;
  transition: transform 140ms var(--ease-out);
}

.tool-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.tool-btn:active {
  transform: scale(0.96);
}

.conflict-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: oklch(24% 0.04 78);
  border-bottom: 1px solid var(--border-strong);
  font-size: 11.5px;
}

.conflict-actions {
  display: flex;
  gap: 6px;
}

.editor-host {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  overflow: hidden;
}

.cm-slot {
  width: 100%;
  height: 100%;
}

.empty-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--ink-muted);
}

.empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-secondary);
}

.drawer {
  flex: 0 0 auto;
  max-height: 0;
  opacity: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #121212;
  border-top: 1px solid var(--border-strong);
  transition: max-height var(--dur-close) var(--ease-out), opacity var(--dur-close) ease;
}

.drawer[data-open="true"] {
  max-height: 210px;
  height: 210px;
  opacity: 1;
  transition: max-height var(--dur-open) var(--ease-out), opacity var(--dur-open) ease;
}

.drawer-head {
  height: 26px;
  flex: 0 0 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  background: var(--bg-rail);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11px;
  color: var(--ink-secondary);
}

.drawer-slot {
  flex: 1 1 auto;
  min-height: 0;
  padding: 4px 6px;
}
</style>
