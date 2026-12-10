import type { Room } from "./types";

/**
 * Cross-platform keymap (uses e.code for Backquote so non-US keyboards work):
 * Action          | macOS        | Windows / Linux
 * ----------------|--------------|-------------------------
 * Toggle room     | Ctrl+`       | Ctrl+`
 * New space       | Cmd+N        | Ctrl+Shift+N
 * Split right     | Cmd+D        | Ctrl+D (Run room only)
 * Split bottom    | Cmd+Shift+D  | Ctrl+Shift+D (Run room)
 * Close pane/tab  | Cmd+W        | Ctrl+Shift+W
 * Quick shell     | Cmd+J        | Ctrl+J (Review room only)
 * Fuzzy open      | Cmd+P        | Ctrl+Shift+P (or Ctrl+P in Review)
 * Workspace find  | Cmd+Shift+F  | Ctrl+Shift+F
 * Save file       | Cmd+S        | Ctrl+S (Review room only)
 */
export type AppAction =
  | "toggleRoom"
  | "newSpace"
  | "splitRight"
  | "splitBottom"
  | "closePane"
  | "toggleDrawer"
  | "quickOpen"
  | "searchWorkspace"
  | "saveFile";

export function matchAppAction(
  e: KeyboardEvent,
  isMac: boolean,
  room: Room
): AppAction | null {
  if (e.altKey) return null;

  // Ctrl+` toggles rooms on every OS (avoids macOS Cmd+` window cycle & dead-key issues).
  if (e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "Backquote") {
    return "toggleRoom";
  }

  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return null;

  const key = e.key.toLowerCase();

  if (key === "f" && e.shiftKey) return "searchWorkspace";
  if (key === "s" && !e.shiftKey && room === "review") return "saveFile";

  if (isMac) {
    if (key === "n" && !e.shiftKey) return "newSpace";
    if (key === "d" && !e.shiftKey && room === "run") return "splitRight";
    if (key === "d" && e.shiftKey && room === "run") return "splitBottom";
    if (key === "w" && !e.shiftKey) return "closePane";
    if (key === "j" && !e.shiftKey && room === "review") return "toggleDrawer";
    if (key === "p" && !e.shiftKey) return "quickOpen";
  } else {
    if (key === "n" && e.shiftKey) return "newSpace";
    if (key === "d" && !e.shiftKey && room === "run") return "splitRight";
    if (key === "d" && e.shiftKey && room === "run") return "splitBottom";
    if (key === "w" && e.shiftKey) return "closePane";
    if (key === "j" && !e.shiftKey && room === "review") return "toggleDrawer";
    if (key === "p" && (e.shiftKey || room === "review")) return "quickOpen";
  }

  return null;
}
