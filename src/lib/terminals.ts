import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import type { AgentState, Room, SpaceId } from "./types";
import { matchAppAction } from "./keymap";
import { recordMetric } from "./metrics";

export interface TerminalEvents {
  onAgentState: (sessionId: number, state: AgentState) => void;
  onPortDetected: (sessionId: number, port: number) => void;
  onOutputSettled: (sessionId: number) => void;
  onFileLink: (sessionId: number, path: string, line: number, col?: number) => void;
  onCwdChange: (sessionId: number, cwd: string) => void;
}

interface ManagedTerminal {
  id: number;
  spaceId: SpaceId;
  cwd: string;
  startupCmd?: string;
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
  webgl: WebglAddon | null;
  decoder: TextDecoder;
  attached: boolean;
  exited: boolean;
  visible: boolean;
  lastUsed: number;
  lastCols: number;
  lastRows: number;
  idleTimer: number | null;
  settleTimer: number | null;
  webglDropTimer: number | null;
  resizeTimer: number | null;
  recentText: string;
}

const MAX_WEBGL_CONTEXTS = 8;
const HIDDEN_WEBGL_TTL_MS = 10_000;
const PORT_RE = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/gi;
const FILE_LINK_RE = /((?:[A-Za-z]:\\|\.{0,2}\/)?[A-Za-z0-9_.\-/\\]+\.[A-Za-z0-9]{1,8}):(\d+)(?::(\d+))?/g;
const WAITING_PROMPT_RE = /(\(y\/n\)|press enter|allow once|approve\?|continue\?)/i;

const OLED_THEME = {
  background: "#121212",
  foreground: "#ececec",
  cursor: "#f2f2f2",
  cursorAccent: "#121212",
  selectionBackground: "rgba(255, 255, 255, 0.18)",
  black: "#1a1a1a",
  red: "#e06c75",
  green: "#7ec699",
  yellow: "#e5c07b",
  blue: "#7aa2f7",
  magenta: "#c678dd",
  cyan: "#66d9ef",
  white: "#d8d8d8",
  brightBlack: "#666666",
  brightRed: "#f07178",
  brightGreen: "#98d9b0",
  brightYellow: "#f0cf85",
  brightBlue: "#8db2ff",
  brightCyan: "#7ee3f7",
  brightWhite: "#ffffff",
};

const pool = new Map<number, ManagedTerminal>();
let isMacPlatform = false;
let activeRoomGetter: () => Room = () => "run";
let eventsHandler: TerminalEvents = {
  onAgentState: () => {},
  onPortDetected: () => {},
  onOutputSettled: () => {},
  onFileLink: () => {},
  onCwdChange: () => {},
};

/** `file://host/C:/x/y` (OSC 7) -> `C:\\x\\y` on Windows, `/x/y` elsewhere. */
function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim());
  if (!m) return null;
  let path = m[1];
  try {
    path = decodeURIComponent(path);
  } catch {
    // shells that do not percent-encode
  }
  if (/^\/[A-Za-z]:/.test(path)) {
    path = path.slice(1).replace(/\//g, "\\");
    if (/^[A-Za-z]:$/.test(path)) path += "\\";
  }
  return path || null;
}

export function getTerminalPoolStats() {
  let webglCount = 0;
  for (const m of pool.values()) {
    if (m.webgl) webglCount++;
  }
  return { poolSize: pool.size, webglCount };
}

export function configureTerminals(opts: {
  isMac: boolean;
  getRoom: () => Room;
  events: TerminalEvents;
}) {
  isMacPlatform = opts.isMac;
  activeRoomGetter = opts.getRoom;
  eventsHandler = opts.events;
}

function evictHiddenWebglIfNeeded() {
  let count = 0;
  let oldestHidden: ManagedTerminal | null = null;
  for (const m of pool.values()) {
    if (m.webgl) {
      count++;
      if (!m.visible && (!oldestHidden || m.lastUsed < oldestHidden.lastUsed)) {
        oldestHidden = m;
      }
    }
  }
  if (count >= MAX_WEBGL_CONTEXTS && oldestHidden) {
    disableWebgl(oldestHidden);
  }
}

function enableWebgl(m: ManagedTerminal) {
  if (m.webglDropTimer !== null) {
    window.clearTimeout(m.webglDropTimer);
    m.webglDropTimer = null;
  }
  if (m.webgl || !m.visible) return;
  evictHiddenWebglIfNeeded();
  try {
    const addon = new WebglAddon();
    addon.onContextLoss(() => {
      addon.dispose();
      m.webgl = null;
    });
    m.term.loadAddon(addon);
    m.webgl = addon;
  } catch {
    m.webgl = null;
  }
}

function disableWebgl(m: ManagedTerminal) {
  if (m.webglDropTimer !== null) {
    window.clearTimeout(m.webglDropTimer);
    m.webglDropTimer = null;
  }
  if (!m.webgl) return;
  try {
    m.webgl.dispose();
  } catch {
    // ignore disposal races
  }
  m.webgl = null;
}

function stripAnsi(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, "");
}

function scanOutput(m: ManagedTerminal, chunk: Uint8Array) {
  const decoded = stripAnsi(m.decoder.decode(chunk, { stream: true }));
  if (!decoded) return;

  if (decoded.includes("[process exited")) {
    m.exited = true;
    eventsHandler.onAgentState(m.id, "idle");
    return;
  }

  m.recentText = (m.recentText + decoded).slice(-1200);

  PORT_RE.lastIndex = 0;
  let pm: RegExpExecArray | null;
  while ((pm = PORT_RE.exec(decoded)) !== null) {
    const port = Number(pm[1]);
    if (port >= 80 && port <= 65535) {
      eventsHandler.onPortDetected(m.id, port);
    }
  }

  if (decoded.length > 3) {
    eventsHandler.onAgentState(m.id, "working");
  }

  if (m.settleTimer !== null) window.clearTimeout(m.settleTimer);
  m.settleTimer = window.setTimeout(() => {
    eventsHandler.onOutputSettled(m.id);
  }, 500);

  if (m.idleTimer !== null) window.clearTimeout(m.idleTimer);
  m.idleTimer = window.setTimeout(() => {
    const lastLine = m.recentText.trimEnd().split(/\r?\n/).pop() ?? "";
    if (WAITING_PROMPT_RE.test(lastLine)) {
      eventsHandler.onAgentState(m.id, "waiting");
    } else {
      eventsHandler.onAgentState(m.id, "idle");
    }
  }, 1500);
}

async function attachPty(m: ManagedTerminal, startupCmd?: string) {
  m.attached = true;
  m.exited = false;
  let sawFirstByte = false;
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buf) => {
    const bytes = new Uint8Array(buf);
    if (!sawFirstByte && bytes.length > 0) {
      sawFirstByte = true;
      recordMetric("pty_first_byte", {
        sessionId: m.id,
        ms: Number(performance.now().toFixed(2)),
        webgl: m.webgl !== null,
      });
    }
    m.term.write(bytes);
    scanOutput(m, bytes);
  };
  const cols = m.term.cols || 80;
  const rows = m.term.rows || 24;
  m.lastCols = cols;
  m.lastRows = rows;
  try {
    await invoke("pty_attach", {
      sessionId: m.id,
      cwd: m.cwd,
      cols,
      rows,
      startupCmd: startupCmd ?? null,
      onData: channel,
    });
  } catch (err) {
    m.term.writeln(`\r\n[sidebench] PTY unavailable: ${String(err)}`);
  }
}

async function createManaged(
  id: number,
  spaceId: SpaceId,
  cwd: string,
  startupCmd?: string
): Promise<ManagedTerminal> {
  const host = document.createElement("div");
  host.className = "xterm-host";
  host.style.width = "100%";
  host.style.height = "100%";

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace',
    fontSize: 12.5,
    lineHeight: 1.32,
    scrollback: 5000,
    theme: OLED_THEME,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    return matchAppAction(e, isMacPlatform, activeRoomGetter(), true) === null;
  });

  term.registerLinkProvider({
    provideLinks(lineNumber, callback) {
      const line = term.buffer.active.getLine(lineNumber - 1);
      if (!line) return callback(undefined);
      const text = line.translateToString(true);
      const links: Array<{
        range: { start: { x: number; y: number }; end: { x: number; y: number } };
        text: string;
        activate: () => void;
      }> = [];
      FILE_LINK_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = FILE_LINK_RE.exec(text)) !== null) {
        const rawPath = match[1];
        const ln = Number(match[2]);
        const col = match[3] ? Number(match[3]) : undefined;
        const startX = match.index + 1;
        const endX = match.index + match[0].length;
        links.push({
          range: { start: { x: startX, y: lineNumber }, end: { x: endX, y: lineNumber } },
          text: match[0],
          activate: () => eventsHandler.onFileLink(id, rawPath, ln, col),
        });
      }
      callback(links.length ? links : undefined);
    },
  });

  const m: ManagedTerminal = {
    id,
    spaceId,
    cwd,
    startupCmd,
    term,
    fit,
    host,
    webgl: null,
    decoder: new TextDecoder("utf-8", { fatal: false }),
    attached: false,
    exited: false,
    visible: false,
    lastUsed: Date.now(),
    lastCols: 80,
    lastRows: 24,
    idleTimer: null,
    settleTimer: null,
    webglDropTimer: null,
    resizeTimer: null,
    recentText: "",
  };

  term.parser.registerOscHandler(7, (data) => {
    const path = parseOsc7(data);
    if (path && path !== m.cwd) {
      m.cwd = path;
      eventsHandler.onCwdChange(id, path);
    }
    return true;
  });

  term.onBell(() => {
    eventsHandler.onAgentState(id, "waiting");
  });

  // Wire input BEFORE pty_attach so Windows ConPTY cursor queries get answered immediately.
  const encoder = new TextEncoder();
  term.onData((data) => {
    if (m.exited) {
      if (data === "\r" || data === "\n") {
        void attachPty(m);
      }
      return;
    }
    const bytes = Array.from(encoder.encode(data));
    void invoke<boolean>("pty_write", { sessionId: id, data: bytes }).then((ok) => {
      if (!ok) m.exited = true;
    });
  });

  pool.set(id, m);

  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  return m;
}

export async function mountTerminal(opts: {
  id: number;
  spaceId: SpaceId;
  cwd: string;
  slot: HTMLElement;
  visible: boolean;
  startupCmd?: string;
}): Promise<void> {
  let m = pool.get(opts.id);
  if (!m) {
    m = await createManaged(opts.id, opts.spaceId, opts.cwd, opts.startupCmd);
  }

  if (m.host.parentElement !== opts.slot) {
    opts.slot.replaceChildren(m.host);
  }

  if (!m.term.element) {
    m.term.open(m.host);
  }

  m.visible = opts.visible;
  if (opts.visible) {
    m.lastUsed = Date.now();
    enableWebgl(m);
    fitTerminal(opts.id, true);
  }

  if (!m.attached) {
    await attachPty(m, opts.startupCmd);
  }
}

export function setTerminalVisibility(id: number, visible: boolean) {
  const m = pool.get(id);
  if (!m) return;
  m.visible = visible;
  if (visible) {
    m.lastUsed = Date.now();
    enableWebgl(m);
    requestAnimationFrame(() => fitTerminal(id, true));
  } else if (m.webgl && m.webglDropTimer === null) {
    // Release WebGL context 10s after hiding so quick room toggles stay instant while idle spaces free GPU RAM.
    m.webglDropTimer = window.setTimeout(() => {
      m.webglDropTimer = null;
      if (!m.visible) disableWebgl(m);
    }, HIDDEN_WEBGL_TTL_MS);
  }
}

function sendPtyResizeIfChanged(m: ManagedTerminal) {
  if (!m.attached) return;
  if (m.term.cols === m.lastCols && m.term.rows === m.lastRows) return;
  m.lastCols = m.term.cols;
  m.lastRows = m.term.rows;
  recordMetric("pty_resize", { sessionId: m.id, cols: m.term.cols, rows: m.term.rows });
  void invoke("pty_resize", {
    sessionId: m.id,
    cols: m.term.cols,
    rows: m.term.rows,
  });
}

export function fitTerminal(id: number, immediatePty = false) {
  const m = pool.get(id);
  if (!m || !m.visible || !m.term.element) return;
  if (m.host.clientWidth < 20 || m.host.clientHeight < 20) return;
  try {
    m.fit.fit();
    const isDragging = Boolean(document.documentElement.dataset.resizing);
    if (immediatePty && !isDragging) {
      if (m.resizeTimer !== null) {
        window.clearTimeout(m.resizeTimer);
        m.resizeTimer = null;
      }
      sendPtyResizeIfChanged(m);
    } else {
      if (m.resizeTimer !== null) window.clearTimeout(m.resizeTimer);
      m.resizeTimer = window.setTimeout(() => {
        m.resizeTimer = null;
        sendPtyResizeIfChanged(m);
      }, 120);
    }
  } catch {
    // ignore transient layout measurements
  }
}

export function focusTerminal(id: number) {
  pool.get(id)?.term.focus();
}

export function flushAllVisiblePtySizes() {
  for (const m of pool.values()) {
    if (m.visible) fitTerminal(m.id, true);
  }
}

export function disposeRemovedTerminals(livePaneIds: Set<number>, liveSpaceIds: Set<number>) {
  for (const [id, m] of pool.entries()) {
    const keep =
      id >= 1_000_000 ? liveSpaceIds.has(id - 1_000_000) : livePaneIds.has(id);
    if (!keep) {
      if (m.idleTimer !== null) window.clearTimeout(m.idleTimer);
      if (m.settleTimer !== null) window.clearTimeout(m.settleTimer);
      if (m.webglDropTimer !== null) window.clearTimeout(m.webglDropTimer);
      if (m.resizeTimer !== null) window.clearTimeout(m.resizeTimer);
      disableWebgl(m);
      m.term.dispose();
      m.host.remove();
      pool.delete(id);
    }
  }
}
