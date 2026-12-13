<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import ChangesPanel from "./ChangesPanel.vue";
import GitGraph from "./GitGraph.vue";
import ExplorerTree from "./ExplorerTree.vue";
import SearchSidebar from "./SearchSidebar.vue";
import {
  mountMergeEditor,
  mountSingleEditor,
  type ActiveEditorHandle,
  type DiffLayout,
} from "../lib/editor";
import { readStoredNumber, startPointerResize, writeStoredNumber } from "../lib/resize";
import {
  fitTerminal,
  flushAllVisiblePtySizes,
  focusTerminal,
  mountTerminal,
  setTerminalVisibility,
} from "../lib/terminals";
import type {
  BranchInfo,
  ChangedFile,
  CommitAction,
  CommitRow,
  DocumentSnapshot,
  OpenTab,
  RepoStatus,
  ReviewView,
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
  refreshGit: [];
  refreshFiles: [];
  ensureFiles: [];
  toast: [msg: string];
}>();

// VS Code parity: Explorer opens first by default.
const activeView = ref<ReviewView>("explorer");
const sidebarOpen = ref(true);
const sidebarWidth = ref(readStoredNumber("sb.review.sideW", 268, 180, 520));
const gitSplitPct = ref(readStoredNumber("sb.review.gitPct", 52, 22, 78));
const drawerHeight = ref(readStoredNumber("sb.review.drawerH", 220, 120, 520));

// VS Code diff preferences: whole file by default; layout + collapse persist across sessions.
function readPref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}
const diffLayout = ref<DiffLayout>(readPref("sb.diff.layout", "split") === "inline" ? "inline" : "split");
const diffCollapse = ref(readPref("sb.diff.collapse", "0") === "1");
const minimapOn = ref(readPref("sb.minimap", "1") === "1");
const minimapSlot = ref<HTMLElement | null>(null);

function toggleMinimap() {
  minimapOn.value = !minimapOn.value;
  writePref("sb.minimap", minimapOn.value ? "1" : "0");
  void loadActiveTab();
}

function toggleDiffLayout() {
  diffLayout.value = diffLayout.value === "split" ? "inline" : "split";
  writePref("sb.diff.layout", diffLayout.value);
  void loadActiveTab();
}
function toggleDiffCollapse() {
  diffCollapse.value = !diffCollapse.value;
  writePref("sb.diff.collapse", diffCollapse.value ? "1" : "0");
  void loadActiveTab();
}
function onEditorKeydown(e: KeyboardEvent) {
  // VS Code: Alt+F5 next change, Shift+Alt+F5 previous change.
  if (e.key === "F5" && e.altKey && !e.ctrlKey && !e.metaKey && activeEditor) {
    e.preventDefault();
    if (e.shiftKey) activeEditor.prevChange();
    else activeEditor.nextChange();
  }
}

/** VS Code: "name (parent) ↔ name (hash)"; a root commit has no parent side. */
function commitTabSuffix(t: OpenTab): string {
  const name = t.path.slice(t.path.lastIndexOf("/") + 1);
  return t.parentHash
    ? `(${t.parentHash.slice(0, 7)}) ↔ ${name} (${t.commitShortHash})`
    : `(${t.commitShortHash})`;
}

function commitActionLabel(action: CommitAction, c: CommitRow, name: string | null): string {
  switch (action) {
    case "createBranch":
      return `Created and switched to ${name}`;
    case "createTag":
      return `Tagged ${c.shortHash} as ${name}`;
    case "checkoutDetached":
      return `Checked out ${c.shortHash} (detached)`;
    case "cherryPick":
      return `Cherry-picked ${c.shortHash}`;
    default:
      return "Done";
  }
}

async function forEachFile(list: ChangedFile[], run: (f: ChangedFile) => Promise<unknown>) {
  for (const f of list) await run(f);
}

const tabs = ref<OpenTab[]>([]);
const activeTabKey = ref<string | null>(null);
const busy = ref(false);
const conflict = ref<{ diskText: string; diskHash: string } | null>(null);

const sideRef = ref<HTMLElement | null>(null);
const gitColRef = ref<HTMLElement | null>(null);
const changesBoxRef = ref<HTMLElement | null>(null);
const graphBoxRef = ref<HTMLElement | null>(null);
const drawerRef = ref<HTMLElement | null>(null);
const editorSlot = ref<HTMLElement | null>(null);
const drawerSlot = ref<HTMLElement | null>(null);
const searchSidebarRef = ref<InstanceType<typeof SearchSidebar> | null>(null);

// Per-space tabs & unsaved drafts survive space switches without data loss.
interface SpaceEditorBucket {
  tabs: OpenTab[];
  activeTabKey: string | null;
  drafts: Map<string, string>;
}
const spaceBuckets = new Map<number, SpaceEditorBucket>();

function bucketFor(spaceId: number): SpaceEditorBucket {
  let b = spaceBuckets.get(spaceId);
  if (!b) {
    b = { tabs: [], activeTabKey: null, drafts: new Map() };
    spaceBuckets.set(spaceId, b);
  }
  return b;
}

let currentSpaceId = props.space.id;
let activeEditor: ActiveEditorHandle | null = null;
let activeMeta: DocumentSnapshot | null = null;
let loadedKey: string | null = null;
let loadGen = 0;

const activeTab = computed(() => tabs.value.find((t) => t.key === activeTabKey.value) ?? null);
const quickShellId = computed(() => 1_000_000 + props.space.id);
const breadcrumbs = computed(() => (activeTab.value ? activeTab.value.path.split("/") : []));

function persistCurrentDraft(spaceId = currentSpaceId) {
  if (!activeEditor || !loadedKey) return;
  const bucket = bucketFor(spaceId);
  const tab = tabs.value.find((t) => t.key === loadedKey);
  if (tab && tab.dirty) {
    bucket.drafts.set(loadedKey, activeEditor.getText());
  } else {
    bucket.drafts.delete(loadedKey);
  }
}

function destroyEditor(spaceId = currentSpaceId) {
  persistCurrentDraft(spaceId);
  activeEditor?.destroy();
  activeEditor = null;
  activeMeta = null;
  loadedKey = null;
  conflict.value = null;
  if (editorSlot.value) editorSlot.value.replaceChildren();
}

function selectActivity(view: ReviewView) {
  if (activeView.value === view) {
    sidebarOpen.value = !sidebarOpen.value;
  } else {
    activeView.value = view;
    sidebarOpen.value = true;
  }
  if (sidebarOpen.value && activeView.value === "explorer") {
    emit("ensureFiles");
  }
  if (sidebarOpen.value && activeView.value === "search") {
    void nextTick(() => searchSidebarRef.value?.focusInput());
  }
}

function showView(view: ReviewView) {
  activeView.value = view;
  sidebarOpen.value = true;
  if (view === "explorer") emit("ensureFiles");
  if (view === "search") void nextTick(() => searchSidebarRef.value?.focusInput());
}

function toggleSidebar() {
  sidebarOpen.value = !sidebarOpen.value;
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

async function openCommitDiff(commit: CommitRow, path: string) {
  const key = `commit:${commit.shortHash}:${path}`;
  const existing = tabs.value.find((t) => t.key === key);
  if (existing) {
    activeTabKey.value = key;
    return;
  }
  const nextTab: OpenTab = {
    key,
    path,
    mode: "commit",
    preview: true,
    dirty: false,
    commitHash: commit.hash,
    commitShortHash: commit.shortHash,
    parentHash: commit.parents[0] ?? null,
  };
  const prevIdx = tabs.value.findIndex((t) => t.preview && !t.dirty);
  if (prevIdx !== -1) tabs.value.splice(prevIdx, 1, nextTab);
  else tabs.value.push(nextTab);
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
  bucketFor(props.space.id).drafts.delete(key);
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
  const drafts = bucketFor(props.space.id).drafts;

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
        minimap: minimapOn.value ? minimapSlot.value : null,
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
        minimap: minimapOn.value ? minimapSlot.value : null,
        layout: diffLayout.value,
        collapse: diffCollapse.value,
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
    } else if (tab.mode === "commit" && tab.commitHash) {
      const [parentBlob, commitBlob] = await Promise.all([
        tab.parentHash
          ? invoke<string | null>("git_blob", {
              cwd: props.space.cwd,
              revSpec: `${tab.parentHash}:./${tab.path}`,
            })
          : Promise.resolve(null),
        invoke<string | null>("git_blob", {
          cwd: props.space.cwd,
          revSpec: `${tab.commitHash}:./${tab.path}`,
        }),
      ]);
      if (gen !== loadGen || !editorSlot.value) return;
      loadedKey = tab.key;
      activeEditor = mountMergeEditor({
        parent: editorSlot.value,
        minimap: minimapOn.value ? minimapSlot.value : null,
        layout: diffLayout.value,
        collapse: diffCollapse.value,
        path: tab.path,
        leftText: parentBlob ?? "",
        rightText: commitBlob ?? "",
        rightReadonly: true,
        line: tab.line,
        onDirty: () => {},
      });
    } else {
      const [headBlob, indexBlob] = await Promise.all([
        invoke<string | null>("git_blob", { cwd: props.space.cwd, revSpec: `HEAD:./${tab.path}` }),
        invoke<string | null>("git_blob", { cwd: props.space.cwd, revSpec: `:./${tab.path}` }),
      ]);
      if (gen !== loadGen || !editorSlot.value) return;
      loadedKey = tab.key;
      activeEditor = mountMergeEditor({
        parent: editorSlot.value,
        minimap: minimapOn.value ? minimapSlot.value : null,
        layout: diffLayout.value,
        collapse: diffCollapse.value,
        path: tab.path,
        leftText: headBlob ?? "",
        rightText: indexBlob ?? "",
        rightReadonly: true,
        line: tab.line,
        onDirty: () => {},
      });
    }
  } catch (err) {
    if (gen === loadGen) emit("toast", `Open failed: ${String(err)}`);
  }
}

async function saveActive(force = false) {
  const tab = activeTab.value;
  if (
    !tab ||
    !activeEditor ||
    !activeMeta ||
    activeMeta.readonly ||
    tab.mode === "staged" ||
    tab.mode === "commit"
  ) {
    return;
  }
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
    bucketFor(props.space.id).drafts.delete(tab.key);
    tab.dirty = false;
    emit("toast", outcome.formatted ? `Saved + formatted ${tab.path}` : `Saved ${tab.path}`);
    emit("refreshGit");
  } catch (err) {
    emit("toast", `Save failed: ${String(err)}`);
  }
}

function acceptDiskVersion() {
  if (!conflict.value || !activeEditor || !activeMeta || !activeTab.value) return;
  activeEditor.setRightText(conflict.value.diskText);
  activeEditor.markClean(conflict.value.diskText);
  activeMeta.hash = conflict.value.diskHash;
  bucketFor(props.space.id).drafts.delete(activeTab.value.key);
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
    emit("refreshGit");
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
    emit("refreshGit");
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
    emit("refreshFiles");
    emit("refreshGit");
    if (!isDir) await openTab(relPath, "file", true);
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
    fitTerminal(quickShellId.value, true);
    focusTerminal(quickShellId.value);
  }, 160);
}

// --- 1:1 Pointer Resize Handlers (zero Vue re-render per move) ---
function beginSidebarResize(e: PointerEvent) {
  const startX = e.clientX;
  const startW = sidebarWidth.value;
  let latest = startW;

  startPointerResize({
    event: e,
    axis: "row",
    onMove: (ev) => {
      latest = Math.max(180, Math.min(520, startW + (ev.clientX - startX)));
      if (sideRef.value) {
        sideRef.value.style.width = `${latest}px`;
        sideRef.value.style.flexBasis = `${latest}px`;
      }
    },
    onEnd: () => {
      sidebarWidth.value = latest;
      writeStoredNumber("sb.review.sideW", latest);
    },
  });
}

function resetSidebarWidth() {
  sidebarWidth.value = 268;
  writeStoredNumber("sb.review.sideW", 268);
}

function beginGitSplitResize(e: PointerEvent) {
  if (!gitColRef.value) return;
  const rect = gitColRef.value.getBoundingClientRect();
  let latest = gitSplitPct.value;

  startPointerResize({
    event: e,
    axis: "column",
    onMove: (ev) => {
      latest = Math.max(22, Math.min(78, ((ev.clientY - rect.top) / rect.height) * 100));
      if (changesBoxRef.value) changesBoxRef.value.style.flexBasis = `${latest}%`;
      if (graphBoxRef.value) graphBoxRef.value.style.flexBasis = `${100 - latest}%`;
    },
    onEnd: () => {
      gitSplitPct.value = latest;
      writeStoredNumber("sb.review.gitPct", latest);
    },
  });
}

function resetGitSplit() {
  gitSplitPct.value = 52;
  writeStoredNumber("sb.review.gitPct", 52);
}

function beginDrawerResize(e: PointerEvent) {
  const startY = e.clientY;
  const startH = drawerHeight.value;
  let latest = startH;

  startPointerResize({
    event: e,
    axis: "column",
    onMove: (ev) => {
      const maxH = Math.min(520, Math.floor(window.innerHeight * 0.65));
      latest = Math.max(120, Math.min(maxH, startH - (ev.clientY - startY)));
      if (drawerRef.value) {
        drawerRef.value.style.height = `${latest}px`;
      }
    },
    onEnd: () => {
      drawerHeight.value = latest;
      writeStoredNumber("sb.review.drawerH", latest);
      flushAllVisiblePtySizes();
    },
  });
}

function resetDrawerHeight() {
  drawerHeight.value = 220;
  writeStoredNumber("sb.review.drawerH", 220);
  flushAllVisiblePtySizes();
}

watch(activeTabKey, () => void loadActiveTab());

watch(
  () => props.space.id,
  (nextId, prevId) => {
    // Save outgoing space's tabs + unsaved draft before switching.
    if (prevId !== undefined) {
      persistCurrentDraft(prevId);
      const prevBucket = bucketFor(prevId);
      prevBucket.tabs = [...tabs.value];
      prevBucket.activeTabKey = activeTabKey.value;
      destroyEditor(prevId);
    }

    currentSpaceId = nextId;
    const nextBucket = bucketFor(nextId);
    tabs.value = [...nextBucket.tabs];
    activeTabKey.value = nextBucket.activeTabKey;
    void loadActiveTab();
    void syncDrawerTerminal();
  }
);

watch(
  () => [props.space.id, props.space.cwd] as const,
  ([id, cwd], [prevId, prevCwd]) => {
    if (id !== prevId || cwd === prevCwd) return;
    // Same space, new folder: open tabs belonged to the old root.
    destroyEditor();
    bucketFor(id).drafts.clear();
    tabs.value = [];
    activeTabKey.value = null;
  }
);

watch([() => props.drawerOpen, () => props.visible], () => void syncDrawerTerminal());
watch(
  () => props.visible,
  (vis) => {
    if (vis && sidebarOpen.value && activeView.value === "explorer") {
      emit("ensureFiles");
    }
  }
);

defineExpose({
  openFileAt: (path: string, line?: number) => openTab(path, "file", true, line),
  saveActive: () => saveActive(false),
  closeActiveTabOrDrawer: () => {
    if (props.drawerOpen && drawerRef.value?.contains(document.activeElement)) {
      emit("toggleDrawer");
      return;
    }
    if (activeTabKey.value) void closeTab(activeTabKey.value);
  },
  showView,
  toggleSidebar,
  dropSpaceState: (spaceId: number) => {
    spaceBuckets.delete(spaceId);
  },
  hasUnsaved: (spaceId: number) =>
    spaceId === currentSpaceId
      ? tabs.value.some((t) => t.dirty)
      : (spaceBuckets.get(spaceId)?.drafts.size ?? 0) > 0,
});

onMounted(() => {
  if (props.visible && sidebarOpen.value && activeView.value === "explorer") {
    emit("ensureFiles");
  }
  if (props.drawerOpen && props.visible) void syncDrawerTerminal();
});

onUnmounted(() => {
  destroyEditor();
});
</script>

<template>
  <div class="review-room">
    <div class="review-body">
      <!-- VS Code Activity Bar -->
      <nav class="activity-bar" aria-label="Review views">
        <button
          class="act-btn"
          :data-active="sidebarOpen && activeView === 'explorer'"
          title="Explorer (Alt+Shift+E)"
          aria-label="Explorer"
          @click="selectActivity('explorer')"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M5 4H12L15 7V19H5V4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
            <path d="M15 9H19V21H9V19" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
          </svg>
        </button>

        <button
          class="act-btn"
          :data-active="sidebarOpen && activeView === 'search'"
          title="Search (Alt+Shift+F)"
          aria-label="Search"
          @click="selectActivity('search')"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <circle cx="10.5" cy="10.5" r="6" stroke="currentColor" stroke-width="1.6" />
            <path d="M15.2 15.2L20 20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
        </button>

        <button
          class="act-btn"
          :data-active="sidebarOpen && activeView === 'git'"
          title="Source Control (Alt+Shift+G)"
          aria-label="Source Control"
          @click="selectActivity('git')"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <circle cx="7" cy="6" r="2.2" stroke="currentColor" stroke-width="1.5" />
            <circle cx="7" cy="18" r="2.2" stroke="currentColor" stroke-width="1.5" />
            <circle cx="17" cy="10" r="2.2" stroke="currentColor" stroke-width="1.5" />
            <path d="M7 8.2V15.8M7 13.5C7 11.5 17 14 17 12.2" stroke="currentColor" stroke-width="1.5" />
          </svg>
          <span v-if="status?.files.length" class="act-badge mono">
            {{ status.files.length > 99 ? "99+" : status.files.length }}
          </span>
        </button>
      </nav>

      <!-- VS Code Resizable Primary Sidebar -->
      <template v-if="sidebarOpen">
        <aside
          ref="sideRef"
          class="side"
          :style="{ width: `${sidebarWidth}px`, flexBasis: `${sidebarWidth}px` }"
        >
          <ExplorerTree
            v-if="activeView === 'explorer'"
            :workspace-name="space.name"
            :files="files"
            :changed-files="status?.files ?? []"
            :active-path="activeTab?.path ?? null"
            @open-file="(p, pin) => openTab(p, 'file', pin)"
            @create-entry="handleCreateEntry"
            @refresh="emit('refreshFiles')"
          />

          <SearchSidebar
            v-else-if="activeView === 'search'"
            ref="searchSidebarRef"
            :cwd="space.cwd"
            :active="visible && sidebarOpen && activeView === 'search'"
            @select="(p, line) => openTab(p, 'file', true, line)"
          />

          <div v-else ref="gitColRef" class="git-col">
            <div ref="changesBoxRef" class="git-pane" :style="{ flexBasis: `${gitSplitPct}%` }">
              <ChangesPanel
                :files="status?.files ?? []"
                :branch="status?.branch ?? ''"
                :upstream="status?.upstream ?? null"
                :ahead="status?.ahead ?? 0"
                :behind="status?.behind ?? 0"
                @sync="(op: SyncOp) => runGitAction(() => invoke('git_sync', { cwd: space.cwd, op }), op === 'publish' ? 'Branch published' : 'Synced')"
                :active-path="activeTab?.path ?? null"
                :active-mode="activeTab?.mode ?? null"
                :busy="busy"
                @open-diff="(p, staged) => openTab(p, staged ? 'staged' : 'diff', false)"
                @open-file="(p) => openTab(p, 'file', true)"
                @stage-all="runGitAction(() => invoke('git_stage', { cwd: space.cwd, relPath: '.' }), 'Staged all changes')"
                @unstage-all="(list: ChangedFile[]) => runGitAction(() => forEachFile(list, (f) => invoke('git_unstage', { cwd: space.cwd, relPath: f.path })), `Unstaged ${list.length} file(s)`)"
                @discard-all="(list: ChangedFile[]) => runGitAction(() => forEachFile(list, (f) => invoke('git_discard', { cwd: space.cwd, relPath: f.path, untracked: f.untracked })), `Discarded ${list.length} file(s)`)"
                @stage="(p) => runGitAction(() => invoke('git_stage', { cwd: space.cwd, relPath: p }), `Staged ${p}`)"
                @unstage="(p) => runGitAction(() => invoke('git_unstage', { cwd: space.cwd, relPath: p }), `Unstaged ${p}`)"
                @discard="(f: ChangedFile) => runGitAction(() => invoke('git_discard', { cwd: space.cwd, relPath: f.path, untracked: f.untracked }), `Discarded ${f.path}`)"
                @commit="(msg, onOk) => runGitAction(() => invoke('git_commit', { cwd: space.cwd, message: msg }), 'Committed', onOk)"
                @refresh="emit('refreshGit')"
              />
            </div>

            <div
              class="resize-handle"
              data-axis="column"
              title="Drag to resize Changes & Graph · Double-click to reset"
              @pointerdown="beginGitSplitResize"
              @dblclick="resetGitSplit"
            />

            <div ref="graphBoxRef" class="git-pane" :style="{ flexBasis: `${100 - gitSplitPct}%` }">
              <GitGraph
                :cwd="space.cwd"
                :commits="commits"
                :branches="branches"
                :current-branch="status?.branch ?? ''"
                :ahead="status?.ahead ?? 0"
                :behind="status?.behind ?? 0"
                :dirty-count="status?.files.length ?? 0"
                :busy="busy"
                @sync="(op: SyncOp) => runGitAction(() => invoke('git_sync', { cwd: space.cwd, op }), `git ${op} done`)"
                @switch-branch="(name, create) => runGitAction(() => invoke('git_switch_branch', { cwd: space.cwd, name, create }), `Switched to ${name}`)"
                @open-commit-diff="openCommitDiff"
                @open-file="(p) => openTab(p, 'file', true)"
                @commit-action="(c: CommitRow, action: CommitAction, name: string | null) => runGitAction(() => invoke('git_commit_action', { cwd: space.cwd, hash: c.hash, action, name }), commitActionLabel(action, c, name))"
                @refresh="emit('refreshGit')"
                @toast="(m) => emit('toast', m)"
              />
            </div>
          </div>
        </aside>

        <div
          class="resize-handle"
          data-axis="row"
          title="Drag to resize sidebar · Double-click to reset"
          @pointerdown="beginSidebarResize"
          @dblclick="resetSidebarWidth"
        />
      </template>

      <!-- VS Code Editor + Tabs + Breadcrumbs -->
      <section class="editor-col" @keydown.capture="onEditorKeydown">
        <div class="tabbar">
          <div class="tabs-scroll" role="tablist">
            <div
              v-for="t in tabs"
              :key="t.key"
              class="tab"
              role="tab"
              :aria-selected="t.key === activeTabKey"
              :data-active="t.key === activeTabKey"
              :data-preview="t.preview"
              :data-modified="t.dirty || t.mode !== 'file'"
              @click="activeTabKey = t.key"
              @dblclick="t.preview = false"
            >
              <span class="tab-name">{{ t.path.slice(t.path.lastIndexOf("/") + 1) }}</span>
              <span v-if="t.mode === 'diff'" class="tab-tag">(Working Tree)</span>
              <span v-else-if="t.mode === 'staged'" class="tab-tag">(Index)</span>
              <span v-else-if="t.mode === 'commit'" class="tab-tag">{{ commitTabSuffix(t) }}</span>
              <i v-if="t.mode === 'commit' || t.mode === 'staged'" class="codicon codicon-lock tab-lock" title="Read-only" />
              <span v-if="t.dirty" class="dirty-dot" />
              <button class="tab-x" title="Close tab" @click.stop="closeTab(t.key)">×</button>
            </div>
          </div>

          <div class="editor-tools">
            <template v-if="activeTab && activeTab.mode !== 'file'">
              <button class="ed-act" title="Previous Change (Shift+Alt+F5)" @click="activeEditor?.prevChange()">
                <i class="codicon codicon-arrow-up" />
              </button>
              <button class="ed-act" title="Next Change (Alt+F5)" @click="activeEditor?.nextChange()">
                <i class="codicon codicon-arrow-down" />
              </button>
              <button
                class="ed-act"
                :data-on="diffCollapse"
                :title="diffCollapse ? 'Show Unchanged Regions' : 'Collapse Unchanged Regions'"
                @click="toggleDiffCollapse"
              >
                <i class="codicon" :class="diffCollapse ? 'codicon-unfold' : 'codicon-fold'" />
              </button>
              <button
                class="ed-act"
                :title="diffLayout === 'split' ? 'Toggle Inline View' : 'Toggle Side-by-Side View'"
                @click="toggleDiffLayout"
              >
                <i class="codicon" :class="diffLayout === 'split' ? 'codicon-diff-single' : 'codicon-diff-sidebyside'" />
              </button>
              <button
                v-if="activeTab.mode === 'diff'"
                class="ed-act"
                title="Stage Change at Cursor"
                @click="stageCurrentHunk"
              >
                <i class="codicon codicon-add" />
              </button>
              <button
                v-if="activeTab.mode !== 'commit'"
                class="ed-act"
                title="Open File"
                @click="openTab(activeTab.path, 'file', true)"
              >
                <i class="codicon codicon-go-to-file" />
              </button>
            </template>
            <button
              v-if="activeTab"
              class="ed-act"
              :data-on="minimapOn"
              title="Toggle Minimap"
              @click="toggleMinimap"
            >
              <i class="codicon codicon-map" />
            </button>
            <button class="ed-act" :data-on="drawerOpen" title="Toggle Terminal (Alt+J)" @click="emit('toggleDrawer')">
              <i class="codicon codicon-terminal" />
            </button>
          </div>
        </div>

        <div v-if="activeTab" class="breadcrumbs mono">
          <template v-for="(seg, idx) in breadcrumbs" :key="idx">
            <svg v-if="idx > 0" class="crumb-sep" width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 4L10 8L6 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span :class="idx === breadcrumbs.length - 1 ? 'crumb-leaf' : 'crumb-seg'">{{ seg }}</span>
          </template>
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
            <div class="empty-title">{{ space.name }}</div>
            <dl class="empty-keys">
              <dt>Quick Open</dt><dd><span class="kbd mono">Alt+P</span></dd>
              <dt>Source Control</dt><dd><span class="kbd mono">Alt+Shift+G</span></dd>
              <dt>Search in Files</dt><dd><span class="kbd mono">Alt+Shift+F</span></dd>
              <dt>Toggle Terminal</dt><dd><span class="kbd mono">Alt+J</span></dd>
            </dl>
          </div>
          <div ref="editorSlot" class="cm-slot" :style="{ display: activeTab ? 'block' : 'none' }" />
          <div
            v-show="activeTab && minimapOn"
            ref="minimapSlot"
            class="minimap-slot"
            :data-overview="activeTab ? activeTab.mode !== 'file' : false"
          />
        </div>
      </section>
    </div>

    <!-- Resizable VS Code Bottom Panel (Quick Shell) -->
    <template v-if="drawerOpen">
      <div
        class="resize-handle"
        data-axis="column"
        title="Drag to resize Quick Shell · Double-click to reset"
        @pointerdown="beginDrawerResize"
        @dblclick="resetDrawerHeight"
      />
      <div
        ref="drawerRef"
        class="drawer"
        :style="{ height: `${drawerHeight}px` }"
      >
        <div class="drawer-head">
          <span class="mono">TERMINAL · {{ space.name }}</span>
          <button class="tool-btn" @click="emit('toggleDrawer')">Close</button>
        </div>
        <div ref="drawerSlot" class="drawer-slot" />
      </div>
    </template>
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

/* VS Code Activity Bar */
.activity-bar {
  width: 44px;
  flex: 0 0 44px;
  background: var(--bg-activity);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 4px;
  gap: 2px;
  user-select: none;
}

.act-btn {
  position: relative;
  width: 44px;
  height: 42px;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 140ms ease, transform var(--dur-press) var(--ease-out-quad);
}

.act-btn[data-active="true"] {
  color: #ffffff;
}

.act-btn[data-active="true"]::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--vscode-focus);
}

@media (hover: hover) and (pointer: fine) {
  .act-btn:hover {
    color: #ffffff;
  }
}

.act-btn:active {
  transform: scale(0.97);
}

.act-btn:focus-visible {
  outline: 1px solid var(--vscode-focus);
  outline-offset: -1px;
}

.act-badge {
  position: absolute;
  bottom: 6px;
  right: 5px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--vscode-accent);
  color: #ffffff;
  font-size: 9px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.side {
  flex: 0 0 auto;
  background: var(--bg-rail);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  user-select: none;
}

.git-col {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.git-pane {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.editor-col {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
}

.tabbar {
  height: 34px;
  flex: 0 0 34px;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  background: var(--bg-rail);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
}

.tabs-scroll {
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  min-width: 0;
  flex: 1 1 auto;
}

.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px 0 12px;
  border-right: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--ink-muted);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.tab[data-preview="true"] .tab-name {
  font-style: italic;
}

.tab[data-active="true"] {
  background: var(--bg-canvas);
  color: #ffffff;
}

.tab[data-active="true"]::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 1.5px;
  background: var(--vscode-accent);
}

.tab[data-modified="true"] .tab-name {
  color: var(--vscode-git-modified);
}

@media (hover: hover) and (pointer: fine) {
  .tab:hover:not([data-active="true"]) {
    background: var(--bg-elevated);
    color: var(--vscode-fg);
  }
}

.tab-tag {
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--vscode-fg-muted);
  opacity: 0.8;
}

.dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--vscode-git-modified);
}

.tab-x {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

@media (hover: hover) and (pointer: fine) {
  .tab-x:hover {
    background: var(--bg-hover);
    color: var(--ink-primary);
  }
}

.editor-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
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
  transition: background-color 120ms ease, color 120ms ease, transform var(--dur-press) var(--ease-out-quad);
}

@media (hover: hover) and (pointer: fine) {
  .tool-btn:hover {
    background: var(--bg-hover);
    color: var(--ink-primary);
  }
}

.tool-btn:active {
  transform: scale(0.97);
}

.breadcrumbs {
  height: 22px;
  flex: 0 0 22px;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 12px;
  background: var(--bg-canvas);
  border-bottom: 1px solid var(--border-subtle);
  font-family: var(--font-ui);
  font-size: 12px;
  color: var(--vscode-fg-muted);
  overflow: hidden;
  white-space: nowrap;
}

.crumb-sep {
  flex-shrink: 0;
  opacity: 0.6;
}

.crumb-seg {
  color: var(--vscode-fg-muted);
}

.crumb-leaf {
  color: var(--vscode-fg);
}

.conflict-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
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
  display: flex;
}

.cm-slot {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
}

/* VS Code minimap column: right of the code, left of the scrollbar edge. */
.minimap-slot {
  position: relative;
  flex: 0 0 90px;
  width: 90px;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  background: var(--bg-canvas);
  box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.05);
}

/* Diffs: VS Code's narrow overview ruler instead of the text minimap. */
.minimap-slot[data-overview="true"] {
  flex-basis: 26px;
  width: 26px;
}

/* Out of flow: a canvas's 300px intrinsic width must never size the column. */
.minimap-slot :deep(.sb-minimap) {
  position: absolute;
  inset: 0;
  display: block;
  cursor: default;
  touch-action: none;
}

/* CodeMirror mounts these outside Vue's scope. The side-by-side diff scrolls on
   .cm-mergeView itself, so it needs a bounded height or the file is clipped. */
.cm-slot :deep(> .cm-mergeView),
.cm-slot :deep(> .cm-editor) {
  height: 100%;
}

.empty-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  padding: 24px;
  color: var(--vscode-fg-muted);
}

.empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--vscode-fg);
}

.empty-keys {
  margin: 0;
  display: grid;
  grid-template-columns: auto auto;
  gap: 10px 16px;
  align-items: center;
  font-size: 12px;
}

.empty-keys dt {
  text-align: right;
  color: var(--vscode-fg-muted);
}

.empty-keys dd {
  margin: 0;
}

.kbd {
  display: inline-block;
  font-size: 11px;
  line-height: 16px;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-bottom-color: oklch(100% 0 0 / 0.24);
  color: var(--vscode-fg);
}

.drawer {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  background: #121212;
  min-height: 120px;
  animation: drawer-in var(--dur-drawer) var(--ease-drawer);
}

@keyframes drawer-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .drawer {
    animation: drawer-fade 120ms ease;
  }
  @keyframes drawer-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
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
  font-size: 10.5px;
  color: var(--ink-secondary);
  user-select: none;
}

.drawer-slot {
  flex: 1 1 auto;
  min-height: 0;
  padding: 4px 6px;
}

.ed-act {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #CCCCCC;
  cursor: pointer;
  font-size: 16px;
  transition: background-color 120ms ease, color 120ms ease;
}
.ed-act .codicon {
  font-size: 16px;
}
@media (hover: hover) and (pointer: fine) {
  .ed-act:hover {
    background: rgba(90, 93, 94, 0.31);
  }
}
.ed-act:active {
  background: rgba(90, 93, 94, 0.45);
}
.ed-act[data-on="true"] {
  background: rgba(90, 93, 94, 0.31);
  color: #FFFFFF;
}
.ed-act:focus-visible {
  outline: 1px solid #0078D4;
  outline-offset: -1px;
}

.tab-lock {
  font-size: 12px;
  opacity: 0.7;
  margin-left: 2px;
}
</style>
