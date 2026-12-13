import { basicSetup, EditorView } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { gutter, GutterMarker } from "@codemirror/view";
import {
  MergeView,
  getChunks,
  getOriginalDoc,
  goToNextChunk,
  goToPreviousChunk,
  unifiedMergeView,
} from "@codemirror/merge";
import { HighlightStyle, syntaxHighlighting, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tagHighlighter, tags } from "@lezer/highlight";
import { attachMinimap } from "./minimap";

const oledTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "transparent",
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
      backgroundColor: "transparent",
      color: "#6E7681",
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
    // Diff tints kept low so syntax colours (green comments especially) stay readable on black.
    "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": {
      backgroundColor: "rgba(248, 81, 73, 0.15)",
    },
    "&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine": {
      backgroundColor: "rgba(46, 160, 67, 0.12)",
    },
    // `background` (not -color) so the library's 2px gradient underline is replaced.
    "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText, .cm-deletedLine del": {
      background: "rgba(248, 81, 73, 0.22) !important",
      textDecoration: "none",
    },
    "&.cm-merge-b .cm-changedText, .cm-insertedLine": {
      background: "rgba(46, 160, 67, 0.18) !important",
      textDecoration: "none",
    },
    // VS Code diagonal fill where one side has lines the other does not.
    ".cm-mergeSpacer": {
      backgroundImage:
        "repeating-linear-gradient(-45deg, rgba(204, 204, 204, 0.08) 0 1px, transparent 1px 8px)",
    },
    ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
    "&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter": { background: "#F85149" },
    "&.cm-merge-b .cm-changedLineGutter, .cm-inlineChangedLineGutter": { background: "#2EA043" },
    ".cm-collapsedLines": {
      backgroundColor: "#161616",
      color: "#8B949E",
      fontSize: "11.5px",
      padding: "3px 12px",
      borderTop: "1px solid rgba(255, 255, 255, 0.06)",
      borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
      cursor: "pointer",
    },
    ".cm-collapsedLines:hover": { color: "#D4D4D4", backgroundColor: "#1c1c1c" },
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

const SYNTAX_SPECS = [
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
];
const oledHighlight = HighlightStyle.define(SYNTAX_SPECS);
/** Same palette for the minimap: the "class" it yields is the color itself. */
const minimapColors = tagHighlighter(SYNTAX_SPECS.map((spec) => ({ tag: spec.tag, class: spec.color })));

/** VS Code "renderIndicators": + / − beside the line numbers of changed lines. */
class SignMarker extends GutterMarker {
  constructor(readonly sign: "+" | "−") {
    super();
  }
  eq(other: SignMarker) {
    return other.sign === this.sign;
  }
  toDOM() {
    const el = document.createElement("span");
    el.textContent = this.sign;
    el.className = this.sign === "+" ? "cm-sign-add" : "cm-sign-del";
    return el;
  }
}
const PLUS = new SignMarker("+");
const MINUS = new SignMarker("−");

const diffSigns = gutter({
  class: "cm-diffSigns",
  lineMarker(view, line) {
    const found = getChunks(view.state);
    if (!found) return null;
    const isA = found.side === "a";
    for (const c of found.chunks) {
      const from = isA ? c.fromA : c.fromB;
      const to = isA ? c.toA : c.toB;
      if (from > line.to) break;
      if (to > from && line.from >= from && line.from < to) return isA ? MINUS : PLUS;
    }
    return null;
  },
  lineMarkerChange: (u) => u.docChanged || u.viewportChanged || u.transactions.some((t) => t.effects.length > 0),
  initialSpacer: () => PLUS,
});

const diffSignTheme = EditorView.theme({
  ".cm-diffSigns .cm-gutterElement": { width: "12px", textAlign: "center", padding: "0" },
  ".cm-sign-add": { color: "#2EA043" },
  ".cm-sign-del": { color: "#F85149" },
});

/** VS Code wraps prose files by default ("[markdown]": { "editor.wordWrap": "on" }). */
function wrapFor(path: string): Extension {
  return /\.(md|markdown|mdx|txt|rst)$/i.test(path) ? EditorView.lineWrapping : [];
}

export interface ActiveEditorHandle {
  getText(): string;
  setRightText(text: string): void;
  setLeftText(text: string): void;
  markClean(text: string): void;
  jumpToLine(line: number): void;
  getChunkCount(): number;
  nextChange(): void;
  prevChange(): void;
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
  minimap?: HTMLElement | null;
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
        wrapFor(opts.path),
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
  const detachMinimap = opts.minimap
    ? attachMinimap(opts.minimap, { view, scroller: view.scrollDOM, chunks: () => [], colors: minimapColors })
    : null;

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
    nextChange: () => {},
    prevChange: () => {},
    buildNextIndexAfterStageFirstHunk: () => null,
    destroy: () => {
      detachMinimap?.();
      view.destroy();
    },
  };

  if (opts.line) {
    requestAnimationFrame(() => handle.jumpToLine(opts.line!));
  }
  return handle;
}

export type DiffLayout = "split" | "inline";

/**
 * VS Code-style diff: the whole file by default (`collapse` hides unchanged runs),
 * side-by-side or inline. Left/original is read-only; right is editable unless `rightReadonly`.
 */
export function mountMergeEditor(opts: {
  parent: HTMLElement;
  path: string;
  leftText: string;
  rightText: string;
  cleanRightText?: string;
  rightReadonly: boolean;
  layout: DiffLayout;
  collapse: boolean;
  line?: number;
  minimap?: HTMLElement | null;
  onDirty: (dirty: boolean) => void;
}): ActiveEditorHandle {
  const langA = new Compartment();
  const langB = new Compartment();
  let initialRight = opts.cleanRightText ?? opts.rightText;
  const collapseUnchanged = opts.collapse ? { margin: 3, minSize: 4 } : undefined;

  const rightExtensions = [
    basicSetup,
    oledTheme,
    syntaxHighlighting(oledHighlight),
    wrapFor(opts.path),
    diffSigns,
    diffSignTheme,
    langB.of([]),
    EditorState.readOnly.of(opts.rightReadonly),
    EditorView.editable.of(!opts.rightReadonly),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        opts.onDirty(u.state.doc.toString() !== initialRight);
      }
    }),
  ];

  let merge: MergeView | null = null;
  let right: EditorView;
  let left: EditorView | null = null;

  if (opts.layout === "split") {
    merge = new MergeView({
      parent: opts.parent,
      a: {
        doc: opts.leftText,
        extensions: [
          basicSetup,
          oledTheme,
          syntaxHighlighting(oledHighlight),
          wrapFor(opts.path),
          diffSigns,
          diffSignTheme,
          langA.of([]),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
        ],
      },
      b: { doc: opts.rightText, extensions: rightExtensions },
      revertControls: opts.rightReadonly ? undefined : "a-to-b",
      highlightChanges: true,
      gutter: true,
      collapseUnchanged,
      diffConfig: { scanLimit: 5000, timeout: 500 },
    });
    right = merge.b;
    left = merge.a;
  } else {
    right = new EditorView({
      parent: opts.parent,
      state: EditorState.create({
        doc: opts.rightText,
        extensions: [
          ...rightExtensions,
          unifiedMergeView({
            original: opts.leftText,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
            syntaxHighlightDeletions: true,
            collapseUnchanged,
            diffConfig: { scanLimit: 5000, timeout: 500 },
          }),
        ],
      }),
    });
  }

  void loadLangExtension(opts.path).then((ext) => {
    if (!ext.length) return;
    left?.dispatch({ effects: langA.reconfigure(ext) });
    right.dispatch({ effects: langB.reconfigure(ext) });
  });

  const chunks = () => getChunks(right.state)?.chunks ?? [];
  const detachMinimap = opts.minimap
    ? attachMinimap(opts.minimap, {
        view: right,
        scroller: merge ? merge.dom : right.scrollDOM,
        chunks,
        colors: minimapColors,
        overview: true,
      })
    : null;
  const originalText = () =>
    left ? left.state.doc.toString() : getOriginalDoc(right.state).toString();
  const go = (cmd: typeof goToNextChunk) => {
    cmd({ state: right.state, dispatch: (tr) => right.dispatch(tr) });
    right.dispatch({
      effects: EditorView.scrollIntoView(right.state.selection.main.head, { y: "center" }),
    });
    right.focus();
  };

  const handle: ActiveEditorHandle = {
    getText: () => right.state.doc.toString(),
    setRightText: (text: string) => {
      right.dispatch({ changes: { from: 0, to: right.state.doc.length, insert: text } });
    },
    setLeftText: (text: string) => {
      if (left) {
        left.dispatch({ changes: { from: 0, to: left.state.doc.length, insert: text } });
      }
    },
    markClean: (text: string) => {
      initialRight = text;
      opts.onDirty(right.state.doc.toString() !== initialRight);
    },
    jumpToLine: (line: number) => {
      const clamped = Math.max(1, Math.min(line, right.state.doc.lines));
      const pos = right.state.doc.line(clamped).from;
      right.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
      right.focus();
    },
    getChunkCount: () => chunks().length,
    nextChange: () => go(goToNextChunk),
    prevChange: () => go(goToPreviousChunk),
    buildNextIndexAfterStageFirstHunk: () => {
      const list = chunks();
      if (!list.length) return null;
      const cursor = right.state.selection.main.head;
      const chunk = list.find((c) => cursor >= c.fromB && cursor <= c.toB) ?? list[0];
      const aDoc = originalText();
      const bDoc = right.state.doc.toString();
      // Clamp chunk endpoints because a chunk at EOF can point one past doc length.
      const fromA = Math.min(chunk.fromA, aDoc.length);
      const toA = Math.min(chunk.toA, aDoc.length);
      const fromB = Math.min(chunk.fromB, bDoc.length);
      const toB = Math.min(chunk.toB, bDoc.length);
      return aDoc.slice(0, fromA) + bDoc.slice(fromB, toB) + aDoc.slice(toA);
    },
    destroy: () => {
      detachMinimap?.();
      if (merge) merge.destroy();
      else right.destroy();
    },
  };

  if (opts.line) {
    requestAnimationFrame(() => handle.jumpToLine(opts.line!));
  }
  return handle;
}
