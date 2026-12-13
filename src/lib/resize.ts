/**
 * 1:1 pointer-capture resize helper (animations.dev gesture-ui track phase):
 * zero CSS transitions while dragging, direct DOM writes, single commit on release.
 */
export function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  } catch {
    return fallback;
  }
}

export function writeStoredNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(Math.round(value * 100) / 100));
  } catch {
    // ignore storage quota errors
  }
}

export function startPointerResize(opts: {
  event: PointerEvent;
  axis: "row" | "column";
  onMove: (ev: PointerEvent) => void;
  onEnd?: () => void;
}) {
  const target = opts.event.currentTarget as HTMLElement | null;
  if (!target) return;

  opts.event.preventDefault();
  target.setPointerCapture(opts.event.pointerId);
  target.dataset.dragging = "true";
  document.documentElement.dataset.resizing = opts.axis;

  const cleanup = () => {
    delete target.dataset.dragging;
    delete document.documentElement.dataset.resizing;
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
    target.removeEventListener("pointercancel", onUp);
    opts.onEnd?.();
  };

  const onMove = (ev: PointerEvent) => {
    opts.onMove(ev);
  };

  const onUp = () => {
    cleanup();
  };

  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onUp);
  target.addEventListener("pointercancel", onUp);
}
