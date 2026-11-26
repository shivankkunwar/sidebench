import type { Room } from "./types";

/**
 * Cross-platform keymap:
 * Action          | macOS        | Windows / Linux
 * ----------------|--------------|-----------------
 * Toggle room     | Cmd+`        | Ctrl+`
 * New space       | Cmd+N        | Ctrl+Shift+N
 * Split right     | Cmd+D        | Ctrl+D
 * Split bottom    | Cmd+Shift+D  | Ctrl+Shift+D
 * Close pane/tab  | Cmd+W        | Ctrl+Shift+W
 * Quick shell     | Cmd+J        | Ctrl+J (Review room only)
 * Fuzzy open      | Cmd+P        | Ctrl+P
 * Workspace find  | Cmd+Shift+F  | Ctrl+Shift+F
 * Save file       | Cmd+S        | Ctrl+S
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
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;

  const key = e.key.toLowerCase();

  if (key === "`" && !e.shiftKey) return "toggleRoom";
  if (key === "d" && !e.shiftKey) return "splitRight";
  if (key === "d" && e.shiftKey) return "splitBottom";
  if (key === "p" && !e.shiftKey) return "quickOpen";
  if (key === "f" && e.shiftKey) return "searchWorkspace";
  if (key === "s" && !e.shiftKey) return "saveFile";

  if (isMac) {
    if (key === "n" && !e.shiftKey) return "newSpace";
    if (key === "w" && !e.shiftKey) return "closePane";
    if (key === "j" && !e.shiftKey) return "toggleDrawer";
  } else {
    if (key === "n" && e.shiftKey) return "newSpace";
    if (key === "w" && e.shiftKey) return "closePane";
    if (key === "j" && !e.shiftKey && room === "review") return "toggleDrawer";
  }

  return null;
}

export function modLabel(isMac: boolean): string {
  return isMac ? "⌘" : "Ctrl+";
}
