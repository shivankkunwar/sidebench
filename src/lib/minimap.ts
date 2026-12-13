import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { highlightTree, type Highlighter } from "@lezer/highlight";
import type { Chunk } from "@codemirror/merge";

/** What the minimap draws: one document, the element that scrolls it, and its diff hunks. */
export interface MinimapSource {
  view: EditorView;
  scroller: HTMLElement;
  /** Hunks in `view`'s coordinates (the "b" side); empty for a plain file. */
  chunks: () => readonly Chunk[];
  /** Maps syntax tags to CSS colors (the `class` it returns is a color). */
  colors: Highlighter;
  /**
   * VS Code diff overview ruler instead of a text minimap: the whole file fits the
   * height, removed lines red on the left half, added lines green on the right.
   */
  overview?: boolean;
}

const LINE_H = 2;
const CHAR_W = 1;
const GUTTER_W = 3;
const TEXT_X = GUTTER_W + 3;
const DEFAULT_INK = "#D4D4D4";
const ADDED = "rgba(46, 160, 67, 0.55)";
const ADDED_GUTTER = "#2EA043";
const DELETED_GUTTER = "#F85149";
const CONFLICT = "rgba(0, 120, 212, 0.45)";
const SLIDER = "rgba(121, 121, 121, 0.2)";
const SLIDER_HOVER = "rgba(100, 100, 100, 0.35)";
const SLIDER_ACTIVE = "rgba(191, 191, 191, 0.2)";

/** VS Code-style minimap. Redraws only on scroll, edit, or resize. Returns a cleanup function. */
export function attachMinimap(host: HTMLElement, src: MinimapSource): () => void {
  const canvas = document.createElement("canvas");
  canvas.className = "sb-minimap";
  canvas.setAttribute("aria-hidden", "true");
  host.replaceChildren(canvas);
  const ctx = canvas.getContext("2d")!;

  let frame = 0;
  let hover = false;
  let drag: { startY: number; startScroll: number; perPx: number } | null = null;
  let geom = { offset: 0, contentH: 0, sliderTop: 0, sliderH: 0, h: 0 };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  function draw() {
    frame = 0;
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const { state } = src.view;
    const doc = state.doc;
    const sc = src.scroller;
    if (src.overview) {
      drawOverview(w, h);
      return;
    }
    const contentH = doc.lines * LINE_H;
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const ratio = maxScroll > 0 ? sc.scrollTop / maxScroll : 0;
    const offset = contentH > h ? ratio * (contentH - h) : 0;
    const first = Math.max(1, Math.floor(offset / LINE_H) + 1);
    const last = Math.min(doc.lines, Math.ceil((offset + h) / LINE_H) + 1);
    const yOf = (line: number) => (line - 1) * LINE_H - offset;

    // Diff hunks: tinted band + gutter strip; pure deletions get a red tick.
    for (const c of src.chunks()) {
      if (c.fromB === c.toB) {
        const line = doc.lineAt(Math.min(c.fromB, doc.length)).number;
        ctx.fillStyle = DELETED_GUTTER;
        ctx.fillRect(0, yOf(line) - 1, w, 2);
        continue;
      }
      const a = doc.lineAt(Math.min(c.fromB, doc.length)).number;
      const b = doc.lineAt(Math.min(Math.max(c.fromB, c.toB - 1), doc.length)).number;
      if (b < first || a > last) continue;
      const y = yOf(a);
      const hh = (b - a + 1) * LINE_H;
      ctx.fillStyle = ADDED;
      ctx.fillRect(GUTTER_W, y, w - GUTTER_W, hh);
      ctx.fillStyle = c.fromA === c.toA ? ADDED_GUTTER : "#0078D4";
      ctx.fillRect(0, y, GUTTER_W, hh);
    }

    // Text, colored by the same syntax palette as the editor.
    const from = doc.line(first).from;
    const to = doc.line(last).to;
    const ink: (string | undefined)[] = new Array(to - from);
    highlightTree(
      // Parse ahead (bounded) so off-screen regions are colored, not plain grey.
      ensureSyntaxTree(state, to, 20) ?? syntaxTree(state),
      src.colors,
      (f, t, color) => {
        for (let i = Math.max(f, from); i < Math.min(t, to); i++) ink[i - from] = color;
      },
      from,
      to
    );
    const maxCols = Math.floor((w - TEXT_X) / CHAR_W);
    ctx.globalAlpha = 0.7;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      const text = line.text;
      const y = yOf(n);
      if (/^(<{7}|={7}|>{7})(\s|$)/.test(text)) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = CONFLICT;
        ctx.fillRect(0, y, w, LINE_H);
        ctx.globalAlpha = 0.7;
      }
      let col = 0;
      let runStart = -1;
      let runColor = "";
      const flush = (end: number) => {
        if (runStart >= 0) {
          ctx.fillStyle = runColor;
          ctx.fillRect(TEXT_X + runStart * CHAR_W, y, (end - runStart) * CHAR_W, LINE_H - 0.5);
          runStart = -1;
        }
      };
      for (let i = 0; i < text.length && col < maxCols; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 9) {
          flush(col);
          col += 4 - (col % 4);
          continue;
        }
        if (ch === 32) {
          flush(col);
          col++;
          continue;
        }
        const color = ink[line.from - from + i] ?? DEFAULT_INK;
        if (runStart >= 0 && color !== runColor) flush(col);
        if (runStart < 0) {
          runStart = col;
          runColor = color;
        }
        col++;
      }
      flush(col);
    }
    ctx.globalAlpha = 1;

    // Viewport slider (VS Code shows it on hover or while dragging).
    const scrollH = Math.max(1, sc.scrollHeight);
    const shown = Math.min(contentH, h);
    const sliderH = Math.max(8, (sc.clientHeight / scrollH) * Math.max(contentH, 1));
    const sliderTop = Math.min(shown - sliderH, (sc.scrollTop / scrollH) * contentH - offset);
    geom = { offset, contentH, sliderTop: Math.max(0, sliderTop), sliderH, h };
    if (hover || drag) {
      ctx.fillStyle = drag ? SLIDER_ACTIVE : hover ? SLIDER_HOVER : SLIDER;
      ctx.fillRect(0, geom.sliderTop, w, sliderH);
    }
  }

  /** Diff overview ruler. Positions come from rendered line heights, so spacers and wraps line up. */
  function drawOverview(w: number, h: number) {
    const view = src.view;
    const doc = view.state.doc;
    const sc = src.scroller;
    const scale = h / Math.max(1, view.contentHeight);
    const yAt = (pos: number) => view.lineBlockAt(Math.min(pos, doc.length)).top * scale;
    const half = Math.floor(w / 2);
    for (const c of src.chunks()) {
      const y = yAt(c.fromB);
      const endPos = Math.max(c.fromB, c.toB - 1);
      const block = view.lineBlockAt(Math.min(endPos, doc.length));
      const hh = Math.max(2, (block.bottom * scale) - y);
      if (c.fromA !== c.toA) {
        ctx.fillStyle = "rgba(248, 81, 73, 0.85)";
        ctx.fillRect(0, y, half, c.fromB === c.toB ? 2 : hh);
      }
      if (c.fromB !== c.toB) {
        ctx.fillStyle = "rgba(46, 160, 67, 0.9)";
        ctx.fillRect(half, y, w - half, hh);
      }
    }
    const scrollH = Math.max(1, sc.scrollHeight);
    const sliderTop = (sc.scrollTop / scrollH) * h;
    const sliderH = Math.max(10, (sc.clientHeight / scrollH) * h);
    geom = { offset: 0, contentH: h, sliderTop, sliderH, h };
    ctx.fillStyle = drag ? SLIDER_ACTIVE : hover ? SLIDER_HOVER : SLIDER;
    ctx.fillRect(0, sliderTop, w, sliderH);
  }

  const onPointerDown = (e: PointerEvent) => {
    const sc = src.scroller;
    const y = e.offsetY;
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const track = Math.max(1, Math.min(geom.contentH, geom.h) - geom.sliderH);
    if (y < geom.sliderTop || y > geom.sliderTop + geom.sliderH) {
      // Click outside the slider: center that spot of the file in the editor.
      const frac = Math.min(1, Math.max(0, (y + geom.offset) / Math.max(1, geom.contentH)));
      sc.scrollTop = frac * sc.scrollHeight - sc.clientHeight / 2;
    }
    drag = { startY: e.clientY, startScroll: sc.scrollTop, perPx: maxScroll / track };
    canvas.setPointerCapture(e.pointerId);
    schedule();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!drag) return;
    src.scroller.scrollTop = drag.startScroll + (e.clientY - drag.startY) * drag.perPx;
  };
  const onPointerUp = () => {
    drag = null;
    schedule();
  };
  const onEnter = () => {
    hover = true;
    schedule();
  };
  const onLeave = () => {
    hover = false;
    schedule();
  };
  const onWheel = (e: WheelEvent) => {
    src.scroller.scrollTop += e.deltaY;
    e.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerenter", onEnter);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  src.scroller.addEventListener("scroll", schedule, { passive: true });
  const resize = new ResizeObserver(schedule);
  resize.observe(host);
  resize.observe(src.scroller);
  src.view.dispatch({
    effects: StateEffect.appendConfig.of(EditorView.updateListener.of(schedule)),
  });
  schedule();

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    src.scroller.removeEventListener("scroll", schedule);
    canvas.remove();
  };
}
