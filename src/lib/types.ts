export type SpaceId = number & { readonly __brand: "SpaceId" };
export type PaneId = number & { readonly __brand: "PaneId" };

export type Room = "run" | "review";
export type SplitAxis = "row" | "column";
export type AgentState = "idle" | "working" | "waiting";
export type Eol = "lf" | "crlf";
export type SyncOp = "fetch" | "pull" | "push" | "publish" | "sync";
export type CommitAction = "message" | "createBranch" | "createTag" | "checkoutDetached" | "cherryPick";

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
  recent: string[];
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
  | { type: "pinPane"; paneId: PaneId; command: string | null }
  | { type: "setSpaceCwd"; spaceId: SpaceId; cwd: string };

export interface BootInfo {
  appVersion: string;
  os: string;
  arch: string;
  pid: number;
}

export interface ChangedFile {
  path: string;
  staged: string | null;
  unstaged: string | null;
  untracked: boolean;
}

export type ReviewView = "explorer" | "search" | "git";

export interface RepoStatus {
  isRepo: boolean;
  branch: string;
  headOid: string;
  ahead: number;
  behind: number;
  upstream: string | null;
  files: ChangedFile[];
}

export interface CommitRow {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  relativeTime: string;
  refs: string[];
  isHead: boolean;
  subject: string;
  lane: number;
  incomingLanes: number[];
  passLanes: number[];
  parentLanes: number[];
}

export interface CommitFile {
  status: string;
  path: string;
}

export interface BranchInfo {
  name: string;
  current: boolean;
}

export interface DocumentSnapshot {
  path: string;
  text: string;
  hash: string;
  eol: Eol;
  hasBom: boolean;
  readonly: boolean;
}

export type SaveOutcome =
  | { status: "saved"; text: string; hash: string; formatted: boolean }
  | { status: "conflict"; diskText: string; diskHash: string };

export interface SearchHit {
  path: string;
  line: number;
  col: number;
  preview: string;
}

export interface OpenTab {
  key: string;
  path: string;
  mode: "file" | "diff" | "staged" | "commit";
  preview: boolean;
  dirty: boolean;
  line?: number;
  commitHash?: string;
  commitShortHash?: string;
  parentHash?: string | null;
}
