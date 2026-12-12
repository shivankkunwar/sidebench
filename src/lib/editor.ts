import { basicSetup, EditorView } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { MergeView } from "@codemirror/merge";
import { HighlightStyle, syntaxHighlighting, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";

const oledTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#111111",
      color: "#ececec",
      height: "100%",
      fontSize: "12.5px",
      fontFamily: '"JetBrains Mono", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "inherit",
      lineHeight: "1.52",
    },
    ".cm-content": {
      caretColor: "#ffffff",
      padding: "8px 0",
    },
    ".cm-gutters": {
      backgroundColor: "#141414",
      color: "#666666",
      borderRight: "1px solid rgba(255,255,255,0.07)",
      fontVariantNumeric: "tabular-nums",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255,255,255,0.035)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(255,255,255,0.05)",
      color: "#bdbdbd",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
      backgroundColor: "rgba(255,255,255,0.16) !important",
    },
    ".cm-mergeView": {
      height: "100%",
    },
    ".cm-mergeViewEditors": {
      height: "100%",
    },
    ".cm-mergeViewEditor": {
      height: "100%",
      overflow: "hidden",
    },
    ".cm-changedLine": {
      backgroundColor: "rgba(126, 198, 153, 0.13)",
    },
    ".cm-merge-a .cm-changedLine": {
      backgroundColor: "rgba(224, 108, 117, 0.14)",
    },
    ".cm-changedText": {
      backgroundColor: "rgba(126, 198, 153, 0.28)",
    },
    ".cm-merge-a .cm-changedText": {
      backgroundColor: "rgba(224, 108, 117, 0.28)",
    },
    ".cm-deletedChunk": {
      backgroundColor: "rgba(224, 108, 117, 0.10)",
    },
    ".cm-merge-revert button": {
      backgroundColor: "#1f1f1f",
      color: "#d4d4d4",
      border: "1px solid rgba(255,255,255,0.14)",
      borderRadius: "4px",
      cursor: "pointer",
    },
  },
  { dark: true }
);

const oledHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "#d4d4d4", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "#a9d9b7" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#e5c589" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#6a6a6a", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.labelName], color: "#f3f3f3" },
  { tag: [tags.typeName, tags.className, tags.tagName], color: "#9dc0f5" },
  { tag: [tags.attributeName, tags.propertyName], color: "#c8c8c8" },
  { tag: [tags.punctuation, tags.bracket], color: "#888888" },
]);

export interface ActiveEditorHandle {
  getText(): string;
  setRightText(text: string): void;
  setLeftText(text: string): void;
  markClean(text: string): void;
  jumpToLine(line: number): void;
  getChunkCount(): number;
  buildNextIndexAfterStageFirstHunk(): string | null;
  destroy(): void;
}

async function loadLangExtension(filePath: string) {
  const desc = LanguageDescription.matchFilename(languages, filePath);
  if (!desc) return [];
  try {
    return [await desc.load()];
  } catch {
    return [];
  }
}

export function mountSingleEditor(opts: {
  parent: HTMLElement;
  path: string;
  text: string;
  cleanText?: string;
  readonly: boolean;
  line?: number;
  onDirty: (dirty: boolean) => void;
}): ActiveEditorHandle {
  const langCompartment = new Compartment();
  let baseText = opts.cleanText ?? opts.text;

  const view = new EditorView({
    parent: opts.parent,
    state: EditorState.create({
      doc: opts.text,
      extensions: [
        basicSetup,
        oledTheme,
        syntaxHighlighting(oledHighlight),
        langCompartment.of([]),
        EditorState.readOnly.of(opts.readonly),
        EditorView.editable.of(!opts.readonly),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            opts.onDirty(u.state.doc.toString() !== baseText);
          }
        }),
      ],
    }),
  });

  void loadLangExtension(opts.path).then((ext) => {
    if (ext.length) {
      view.dispatch({ effects: langCompartment.reconfigure(ext) });
    }
  });

  const handle: ActiveEditorHandle = {
    getText: () => view.state.doc.toString(),
    setRightText: (text: string) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    },
    setLeftText: () => {},
    markClean: (text: string) => {
      baseText = text;
      opts.onDirty(view.state.doc.toString() !== baseText);
    },
    jumpToLine: (line: number) => {
      const clamped = Math.max(1, Math.min(line, view.state.doc.lines));
      const pos = view.state.doc.line(clamped).from;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
      view.focus();
    },
    getChunkCount: () => 0,
    buildNextIndexAfterStageFirstHunk: () => null,
    destroy: () => view.destroy(),
  };

  if (opts.line) {
    requestAnimationFrame(() => handle.jumpToLine(opts.line!));
  }
  return handle;
}

export function mountMergeEditor(opts: {
  parent: HTMLElement;
  path: string;
  leftText: string;
  rightText: string;
  cleanRightText?: string;
  rightReadonly: boolean;
  line?: number;
  onDirty: (dirty: boolean) => void;
}): ActiveEditorHandle {
  const langA = new Compartment();
  const langB = new Compartment();
  let initialRight = opts.cleanRightText ?? opts.rightText;

  const merge = new MergeView({
    parent: opts.parent,
    a: {
      doc: opts.leftText,
      extensions: [
        basicSetup,
        oledTheme,
        syntaxHighlighting(oledHighlight),
        langA.of([]),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ],
    },
    b: {
      doc: opts.rightText,
      extensions: [
        basicSetup,
        oledTheme,
        syntaxHighlighting(oledHighlight),
        langB.of([]),
        EditorState.readOnly.of(opts.rightReadonly),
        EditorView.editable.of(!opts.rightReadonly),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            opts.onDirty(u.state.doc.toString() !== initialRight);
          }
        }),
      ],
    },
    revertControls: opts.rightReadonly ? undefined : "a-to-b",
    highlightChanges: true,
    gutter: true,
    collapseUnchanged: { margin: 3, minSize: 4 },
    diffConfig: { scanLimit: 500, timeout: 200 },
  });

  void loadLangExtension(opts.path).then((ext) => {
    if (ext.length) {
      merge.a.dispatch({ effects: langA.reconfigure(ext) });
      merge.b.dispatch({ effects: langB.reconfigure(ext) });
    }
  });

  const handle: ActiveEditorHandle = {
    getText: () => merge.b.state.doc.toString(),
    setRightText: (text: string) => {
      merge.b.dispatch({
        changes: { from: 0, to: merge.b.state.doc.length, insert: text },
      });
    },
    setLeftText: (text: string) => {
      merge.a.dispatch({
        changes: { from: 0, to: merge.a.state.doc.length, insert: text },
      });
    },
    markClean: (text: string) => {
      initialRight = text;
      opts.onDirty(merge.b.state.doc.toString() !== initialRight);
    },
    jumpToLine: (line: number) => {
      const clamped = Math.max(1, Math.min(line, merge.b.state.doc.lines));
      const pos = merge.b.state.doc.line(clamped).from;
      merge.b.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
      merge.b.focus();
    },
    getChunkCount: () => merge.chunks.length,
    buildNextIndexAfterStageFirstHunk: () => {
      const chunks = merge.chunks;
      if (!chunks.length) return null;
      const cursor = merge.b.state.selection.main.head;
      const chunk =
        chunks.find((c) => cursor >= c.fromB && cursor <= c.toB) ?? chunks[0];
      const aDoc = merge.a.state.doc.toString();
      const bDoc = merge.b.state.doc.toString();
      // Clamp chunk endpoints because a chunk at EOF can point one past doc length.
      const fromA = Math.min(chunk.fromA, aDoc.length);
      const toA = Math.min(chunk.toA, aDoc.length);
      const fromB = Math.min(chunk.fromB, bDoc.length);
      const toB = Math.min(chunk.toB, bDoc.length);
      return aDoc.slice(0, fromA) + bDoc.slice(fromB, toB) + aDoc.slice(toA);
    },
    destroy: () => merge.destroy(),
  };

  if (opts.line) {
    requestAnimationFrame(() => handle.jumpToLine(opts.line!));
  }
  return handle;
}
