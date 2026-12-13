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
      color: "#D4D4D4",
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
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#AEAFAD",
    },
    ".cm-gutters": {
      backgroundColor: "#141414",
      color: "#6E7681",
      borderRight: "1px solid rgba(255, 255, 255, 0.07)",
      fontVariantNumeric: "tabular-nums",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
      color: "#E1E4E8",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(38, 79, 120, 0.72) !important",
    },
    "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": {
      backgroundColor: "rgba(0, 122, 204, 0.25)",
      outline: "1px solid rgba(136, 136, 136, 0.45)",
      borderRadius: "2px",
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
      backgroundColor: "rgba(46, 160, 67, 0.16)",
    },
    ".cm-merge-a .cm-changedLine": {
      backgroundColor: "rgba(248, 81, 73, 0.16)",
    },
    ".cm-changedText": {
      backgroundColor: "rgba(46, 160, 67, 0.34)",
    },
    ".cm-merge-a .cm-changedText": {
      backgroundColor: "rgba(248, 81, 73, 0.34)",
    },
    ".cm-deletedChunk": {
      backgroundColor: "rgba(248, 81, 73, 0.12)",
    },
    ".cm-merge-revert button": {
      backgroundColor: "#1f1f1f",
      color: "#D4D4D4",
      border: "1px solid rgba(255, 255, 255, 0.14)",
      borderRadius: "4px",
      cursor: "pointer",
    },
  },
  { dark: true }
);

const oledHighlight = HighlightStyle.define([
  { tag: [tags.controlKeyword, tags.moduleKeyword], color: "#C586C0" },
  {
    tag: [
      tags.keyword,
      tags.definitionKeyword,
      tags.operatorKeyword,
      tags.modifier,
      tags.self,
      tags.bool,
      tags.null,
      tags.atom,
    ],
    color: "#569CD6",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.docString, tags.character, tags.attributeValue],
    color: "#CE9178",
  },
  { tag: [tags.number, tags.integer, tags.float, tags.unit], color: "#B5CEA8" },
  { tag: tags.regexp, color: "#D16969" },
  { tag: tags.escape, color: "#D7BA7D" },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: "#6A9955",
    fontStyle: "italic",
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.definition(tags.variableName)),
      tags.function(tags.propertyName),
      tags.labelName,
    ],
    color: "#DCDCAA",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "#4EC9B0" },
  { tag: tags.tagName, color: "#569CD6" },
  { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: "#9CDCFE" },
  { tag: [tags.definition(tags.variableName), tags.constant(tags.variableName)], color: "#4FC1FF" },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: "#D4D4D4" },
  { tag: [tags.angleBracket, tags.meta], color: "#808080" },
  { tag: tags.heading, color: "#569CD6", fontWeight: "600" },
  { tag: tags.link, color: "#3794FF", textDecoration: "underline" },
  { tag: tags.invalid, color: "#F44747" },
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
