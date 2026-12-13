import type { Room } from "./types";

/**
 * Thumb-ergonomic cross-platform keymap (Mod = Alt on Windows/Linux, Cmd on macOS):
 * Keeps Ctrl+D/W/C/P/J/B/S completely free for shells, vim, and Claude Code.
 *
 * Action          | macOS           | Windows / Linux
 * ----------------|-----------------|-------------------------
 * Toggle room     | Cmd+E           | Alt+E (also Ctrl+Shift+Y / Ctrl+`)
 * Direct room     | Cmd+1 / Cmd+2   | Alt+1 / Alt+2
 * New space       | Cmd+N           | Alt+N (or Ctrl+Shift+N)
 * Split right     | Cmd+D           | Alt+D (Run room)
 * Split bottom    | Cmd+Shift+D     | Alt+Shift+D (Run room)
 * Close pane/tab  | Cmd+W           | Alt+W
 * Toggle sidebar  | Cmd+B           | Alt+B (Review room)
 * Explorer view   | Cmd+Shift+E     | Alt+Shift+E
 * Search view     | Cmd+Shift+F     | Alt+Shift+F
 * Source Control  | Cmd+Shift+G     | Alt+Shift+G
 * Quick open      | Cmd+P           | Alt+P
 * Quick shell     | Cmd+J           | Alt+J (Review room)
 * Save file       | Cmd+S           | Alt+S (or Ctrl+S outside terminal)
 */
export type AppAction =
  | "toggleRoom"
  | "setRunRoom"
  | "setReviewRoom"
  | "newSpace"
  | "splitRight"
  | "splitBottom"
  | "closePane"
  | "toggleSidebar"
  | "showExplorer"
  | "showSearch"
  | "showGit"
  | "toggleDrawer"
  | "quickOpen"
  | "saveFile";

function isBackquoteKey(e: KeyboardEvent): boolean {
  return (
    e.code === "Backquote" ||
    e.code === "IntlBackslash" ||
    e.key === "`" ||
    e.key === "~" ||
    e.keyCode === 192
  );
}

function keyLetter(e: KeyboardEvent): string {
  if (e.code.startsWith("Key") && e.code.length === 4) {
    return e.code[3].toLowerCase();
  }
  return e.key.toLowerCase();
}

export function matchAppAction(
  e: KeyboardEvent,
  isMac: boolean,
  room: Room,
  inTerminal = false
): AppAction | null {
  // Secondary room toggles: Ctrl+` fallback and zero-conflict Ctrl+Shift+Y.
  if (isBackquoteKey(e) && e.ctrlKey && !e.metaKey && !e.altKey) {
    return "toggleRoom";
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && keyLetter(e) === "y") {
    return "toggleRoom";
  }

  // Secondary Windows/Linux Ctrl+Shift+N for New Space & Ctrl+S in editor outside terminals.
  if (!isMac && e.ctrlKey && !e.altKey && !e.metaKey) {
    const k = keyLetter(e);
    if (e.shiftKey && k === "n") return "newSpace";
    if (!e.shiftKey && !inTerminal && room === "review" && k === "s") return "saveFile";
    return null;
  }

  // Primary Mod: Cmd on macOS, Alt on Windows/Linux (AltGr has ctrlKey+altKey, so !e.ctrlKey excludes it).
  const mod = isMac
    ? e.metaKey && !e.ctrlKey && !e.altKey
    : e.altKey && !e.ctrlKey && !e.metaKey;
  if (!mod) return null;

  if (!e.shiftKey && (e.code === "Digit1" || e.key === "1")) return "setRunRoom";
  if (!e.shiftKey && (e.code === "Digit2" || e.key === "2")) return "setReviewRoom";

  const k = keyLetter(e);

  // Primary ergonomic room toggle: Alt+E (Windows/Linux) / Cmd+E (macOS).
  if (k === "e" && !e.shiftKey) return "toggleRoom";

  if (k === "n" && !e.shiftKey) return "newSpace";
  if (k === "d" && !e.shiftKey && room === "run") return "splitRight";
  if (k === "d" && e.shiftKey && room === "run") return "splitBottom";
  if (k === "w" && !e.shiftKey) return "closePane";
  if (k === "p" && !e.shiftKey) return "quickOpen";

  // VS Code Review views (work from either room — jump straight into Review)
  if (k === "e" && e.shiftKey) return "showExplorer";
  if (k === "f" && e.shiftKey) return "showSearch";
  if (k === "g" && e.shiftKey) return "showGit";

  if (room === "review") {
    if (k === "b" && !e.shiftKey) return "toggleSidebar";
    if (k === "j" && !e.shiftKey) return "toggleDrawer";
    if (k === "s" && !e.shiftKey) return "saveFile";
  }

  return null;
}
