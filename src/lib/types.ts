export type SpaceId = number & { readonly __brand: "SpaceId" };
export type PaneId = number & { readonly __brand: "PaneId" };

export type Room = "run" | "review";
export type SplitAxis = "row" | "column";
export type AgentState = "idle" | "working" | "waiting";

export type SplitNode =
  | { type: "pane"; id: PaneId }
  | { type: "split"; axis: SplitAxis; first: SplitNode; second: SplitNode };

export interface Space {
  id: SpaceId;
  name: string;
  cwd: string;
  root: SplitNode;
  focused: PaneId;
  pinned: Record<string, string>;
}

export interface LayoutState {
  spaces: Space[];
  activeSpace: SpaceId;
  room: Room;
}

export type LayoutOp =
  | { type: "addSpace"; name: string; cwd: string }
  | { type: "switchSpace"; spaceId: SpaceId }
  | { type: "closeSpace"; spaceId: SpaceId }
  | { type: "toggleRoom" }
  | { type: "setRoom"; room: Room }
  | { type: "splitPane"; paneId: PaneId; axis: SplitAxis }
  | { type: "closePane"; paneId: PaneId }
  | { type: "focusPane"; paneId: PaneId }
  | { type: "pinPane"; paneId: PaneId; command: string | null };

export interface BootInfo {
  appVersion: string;
  os: string;
  arch: string;
  pid: number;
}

export interface FileLinkTarget {
  spaceId: SpaceId;
  path: string;
  line: number;
  col?: number;
}
