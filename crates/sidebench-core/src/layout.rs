//! The layout reducer and persistence: one op in, a new valid layout out.
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::types::{LayoutState, PaneId, Room, Space, SpaceId, SplitAxis, SplitNode};
use serde::Deserialize;

/// Everything the frontend can ask the layout to do.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LayoutOp {
    AddSpace {
        name: String,
        cwd: String,
    },
    SwitchSpace {
        space_id: SpaceId,
    },
    CloseSpace {
        space_id: SpaceId,
    },
    ToggleRoom,
    SetRoom {
        room: Room,
    },
    SplitPane {
        pane_id: PaneId,
        axis: SplitAxis,
    },
    ClosePane {
        pane_id: PaneId,
    },
    FocusPane {
        pane_id: PaneId,
    },
    PinPane {
        pane_id: PaneId,
        command: Option<String>,
    },
    /// The space's shell moved to another folder; auto-named spaces take the new folder's name.
    SetSpaceCwd {
        space_id: SpaceId,
        cwd: String,
    },
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum LayoutError {
    #[error("no space with id {0:?}")]
    UnknownSpace(SpaceId),
    #[error("no pane with id {0:?} in the active space")]
    UnknownPane(PaneId),
    #[error("cannot close the last space")]
    LastSpace,
    #[error("cannot close the last pane in a space")]
    LastPane,
}

/// Applies one op. On `Err`, `state` is left exactly as it was.
pub fn apply(state: &mut LayoutState, op: LayoutOp) -> Result<(), LayoutError> {
    match op {
        LayoutOp::AddSpace { name, cwd } => {
            let clean_name = if name.trim().is_empty() {
                folder_name(&cwd)
            } else {
                name.trim().to_string()
            };
            let space = Space::new(
                SpaceId(state.fresh_id()),
                PaneId(state.fresh_id()),
                clean_name,
                cwd,
            );
            state.remember(&space.cwd);
            state.active_space = space.id;
            state.spaces.push(space);
        }
        LayoutOp::SwitchSpace { space_id } => {
            state.index_of(space_id)?;
            state.active_space = space_id;
        }
        LayoutOp::CloseSpace { space_id } => {
            let index = state.index_of(space_id)?;
            if state.spaces.len() == 1 {
                return Err(LayoutError::LastSpace);
            }
            let closed = state.spaces.remove(index);
            state.remember(&closed.cwd);
            if state.active_space == space_id {
                let neighbor = index.min(state.spaces.len() - 1);
                state.active_space = state.spaces[neighbor].id;
            }
        }
        LayoutOp::ToggleRoom => {
            state.room = match state.room {
                Room::Run => Room::Review,
                Room::Review => Room::Run,
            };
        }
        LayoutOp::SetRoom { room } => {
            state.room = room;
        }
        LayoutOp::SplitPane { pane_id, axis } => {
            state.active().require(pane_id)?;
            let new_pane = PaneId(state.fresh_id());
            let space = state.active_mut();
            space.root = space.root.with_split(pane_id, axis, new_pane);
            space.focused = new_pane;
        }
        LayoutOp::ClosePane { pane_id } => {
            let space = state.active_mut();
            space.require(pane_id)?;
            let root = space.root.without(pane_id).ok_or(LayoutError::LastPane)?;
            space.pinned.remove(&pane_id);
            if space.focused == pane_id {
                space.focused = root.first_pane();
            }
            space.root = root;
        }
        LayoutOp::FocusPane { pane_id } => {
            let space = state.active_mut();
            space.require(pane_id)?;
            space.focused = pane_id;
        }
        LayoutOp::PinPane { pane_id, command } => {
            let space = state.active_mut();
            space.require(pane_id)?;
            match command.and_then(|c| {
                let t = c.trim().to_string();
                (!t.is_empty()).then_some(t)
            }) {
                Some(cmd) => {
                    space.pinned.insert(pane_id, cmd);
                }
                None => {
                    space.pinned.remove(&pane_id);
                }
            }
        }
        LayoutOp::SetSpaceCwd { space_id, cwd } => {
            let index = state.index_of(space_id)?;
            let space = &mut state.spaces[index];
            if space.name == folder_name(&space.cwd) {
                space.name = folder_name(&cwd);
            }
            space.cwd = cwd;
            let moved_to = space.cwd.clone();
            state.remember(&moved_to);
        }
    }
    Ok(())
}

pub fn load_or_default(path: &Path, fallback_cwd: &str) -> LayoutState {
    if let Ok(raw) = fs::read_to_string(path) {
        match serde_json::from_str::<LayoutState>(&raw) {
            Ok(mut state) => {
                state.repair_after_load();
                return state;
            }
            Err(_) => {
                // Preserve unreadable layout instead of silently overwriting it on next save.
                let _ = fs::rename(path, path.with_extension("json.bad"));
            }
        }
    }
    LayoutState::with_initial_cwd(fallback_cwd)
}

pub fn save(path: &Path, state: &LayoutState) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    // Rust's fs::rename replaces existing files atomically; never delete destination before rename.
    fs::rename(&tmp, path)
}

fn folder_name(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("workspace")
        .to_string()
}

impl Default for LayoutState {
    fn default() -> Self {
        let cwd = std::env::current_dir()
            .ok()
            .and_then(|p| p.to_str().map(String::from))
            .unwrap_or_else(|| ".".to_string());
        Self::with_initial_cwd(&cwd)
    }
}

impl LayoutState {
    pub fn with_initial_cwd(cwd: &str) -> Self {
        let first = Space::new(SpaceId(1), PaneId(2), folder_name(cwd), cwd.to_string());
        LayoutState {
            active_space: first.id,
            spaces: vec![first],
            room: Room::Run,
            recent: Vec::new(),
            last_id: 2,
        }
    }

    fn remember(&mut self, cwd: &str) {
        const MAX_RECENT: usize = 20;
        self.recent.retain(|p| !p.eq_ignore_ascii_case(cwd));
        self.recent.insert(0, cwd.to_string());
        self.recent.truncate(MAX_RECENT);
    }

    fn fresh_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    fn index_of(&self, id: SpaceId) -> Result<usize, LayoutError> {
        self.spaces
            .iter()
            .position(|s| s.id == id)
            .ok_or(LayoutError::UnknownSpace(id))
    }

    fn active(&self) -> &Space {
        self.spaces
            .iter()
            .find(|s| s.id == self.active_space)
            .expect("active_space names a space")
    }

    fn active_mut(&mut self) -> &mut Space {
        let id = self.active_space;
        self.spaces
            .iter_mut()
            .find(|s| s.id == id)
            .expect("active_space names a space")
    }
}

impl Space {
    fn new(id: SpaceId, pane: PaneId, name: String, cwd: String) -> Space {
        Space {
            id,
            name,
            cwd,
            root: SplitNode::Pane { id: pane },
            focused: pane,
            pinned: BTreeMap::new(),
        }
    }

    fn require(&self, pane: PaneId) -> Result<(), LayoutError> {
        if self.root.contains(pane) {
            Ok(())
        } else {
            Err(LayoutError::UnknownPane(pane))
        }
    }
}

impl SplitNode {
    fn pair(axis: SplitAxis, first: SplitNode, second: SplitNode) -> SplitNode {
        SplitNode::Split {
            axis,
            first: Box::new(first),
            second: Box::new(second),
        }
    }

    fn contains(&self, target: PaneId) -> bool {
        match self {
            SplitNode::Pane { id } => *id == target,
            SplitNode::Split { first, second, .. } => {
                first.contains(target) || second.contains(target)
            }
        }
    }

    fn first_pane(&self) -> PaneId {
        match self {
            SplitNode::Pane { id } => *id,
            SplitNode::Split { first, .. } => first.first_pane(),
        }
    }

    fn with_split(&self, target: PaneId, axis: SplitAxis, new: PaneId) -> SplitNode {
        match self {
            SplitNode::Pane { id } if *id == target => {
                SplitNode::pair(axis, SplitNode::Pane { id: target }, SplitNode::Pane { id: new })
            }
            SplitNode::Pane { id } => SplitNode::Pane { id: *id },
            SplitNode::Split {
                axis: own_axis,
                first,
                second,
            } => SplitNode::pair(
                *own_axis,
                first.with_split(target, axis, new),
                second.with_split(target, axis, new),
            ),
        }
    }

    fn without(&self, target: PaneId) -> Option<SplitNode> {
        match self {
            SplitNode::Pane { id } => (*id != target).then_some(SplitNode::Pane { id: *id }),
            SplitNode::Split {
                axis,
                first,
                second,
            } => match (first.without(target), second.without(target)) {
                (Some(a), Some(b)) => Some(SplitNode::pair(*axis, a, b)),
                (Some(only), None) | (None, Some(only)) => Some(only),
                (None, None) => None,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn set_space_cwd_renames_only_auto_named_spaces() {
        let mut s = LayoutState::with_initial_cwd("/home/me");
        let id = s.active_space;
        apply(&mut s, LayoutOp::SetSpaceCwd { space_id: id, cwd: "/home/me/code/sidebench".into() }).unwrap();
        assert_eq!(s.active().cwd, "/home/me/code/sidebench");
        assert_eq!(s.active().name, "sidebench");

        apply(&mut s, LayoutOp::AddSpace { name: "Work".into(), cwd: "/a".into() }).unwrap();
        let work = s.active_space;
        apply(&mut s, LayoutOp::SetSpaceCwd { space_id: work, cwd: "/b".into() }).unwrap();
        assert_eq!(s.active().name, "Work");
        assert_eq!(s.recent, vec!["/b", "/a", "/home/me/code/sidebench"]);
        assert_eq!(
            apply(&mut s, LayoutOp::SetSpaceCwd { space_id: SpaceId(999), cwd: "/c".into() }),
            Err(LayoutError::UnknownSpace(SpaceId(999)))
        );
    }

    #[test]
    fn split_then_close_returns_to_one_focused_pane() {
        let mut s = LayoutState::with_initial_cwd("/work/demo");
        let first = s.active().focused;
        apply(&mut s, LayoutOp::SplitPane { pane_id: first, axis: SplitAxis::Row }).unwrap();
        let second = s.active().focused;
        assert_ne!(first, second);

        apply(&mut s, LayoutOp::FocusPane { pane_id: first }).unwrap();
        apply(&mut s, LayoutOp::ClosePane { pane_id: first }).unwrap();
        assert_eq!(s.active().root, SplitNode::Pane { id: second });
        assert_eq!(s.active().focused, second);
    }

    #[test]
    fn rejected_ops_leave_state_unchanged() {
        let mut s = LayoutState::with_initial_cwd("/work/demo");
        let before = s.clone();
        let (space, pane) = (s.active_space, s.active().focused);

        assert_eq!(apply(&mut s, LayoutOp::ClosePane { pane_id: pane }), Err(LayoutError::LastPane));
        assert_eq!(apply(&mut s, LayoutOp::CloseSpace { space_id: space }), Err(LayoutError::LastSpace));
        assert_eq!(
            apply(&mut s, LayoutOp::SplitPane { pane_id: PaneId(99), axis: SplitAxis::Row }),
            Err(LayoutError::UnknownPane(PaneId(99)))
        );
        assert_eq!(
            apply(&mut s, LayoutOp::SwitchSpace { space_id: SpaceId(99) }),
            Err(LayoutError::UnknownSpace(SpaceId(99)))
        );
        assert_eq!(s, before);
    }

    #[test]
    fn closing_the_active_space_activates_its_neighbor() {
        let mut s = LayoutState::with_initial_cwd("/work/a");
        let a = s.active_space;
        apply(&mut s, LayoutOp::AddSpace { name: "b".into(), cwd: "/work/b".into() }).unwrap();
        let b = s.active_space;
        apply(&mut s, LayoutOp::AddSpace { name: "c".into(), cwd: "/work/c".into() }).unwrap();
        let c = s.active_space;

        apply(&mut s, LayoutOp::SwitchSpace { space_id: b }).unwrap();
        apply(&mut s, LayoutOp::CloseSpace { space_id: b }).unwrap();
        assert_eq!(s.active_space, c);

        apply(&mut s, LayoutOp::CloseSpace { space_id: c }).unwrap();
        assert_eq!(s.active_space, a);
    }

    #[test]
    fn persistence_roundtrip_repairs_id_counter() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout.json");

        let mut s = LayoutState::with_initial_cwd("/work/a");
        apply(&mut s, LayoutOp::SplitPane { pane_id: PaneId(2), axis: SplitAxis::Row }).unwrap();
        apply(&mut s, LayoutOp::PinPane { pane_id: PaneId(3), command: Some("claude".into()) }).unwrap();
        save(&path, &s).unwrap();

        let mut loaded = load_or_default(&path, "/fallback");
        assert_eq!(loaded.spaces.len(), 1);
        assert_eq!(loaded.spaces[0].pinned.get(&PaneId(3)).map(String::as_str), Some("claude"));

        // New split must not collide with PaneId(3).
        apply(&mut loaded, LayoutOp::SplitPane { pane_id: PaneId(3), axis: SplitAxis::Column }).unwrap();
        assert_eq!(loaded.active().focused, PaneId(4));
    }

    #[test]
    fn wire_format_matches_the_typescript_contract() {
        let op: LayoutOp =
            serde_json::from_value(json!({ "type": "splitPane", "paneId": 2, "axis": "row" })).unwrap();
        let mut s = LayoutState::with_initial_cwd("/work/demo");
        apply(&mut s, op).unwrap();

        assert_eq!(
            serde_json::to_value(&s).unwrap(),
            json!({
                "spaces": [{
                    "id": 1,
                    "name": "demo",
                    "cwd": "/work/demo",
                    "root": {
                        "type": "split",
                        "axis": "row",
                        "first": { "type": "pane", "id": 2 },
                        "second": { "type": "pane", "id": 3 }
                    },
                    "focused": 3,
                    "pinned": {}
                }],
                "activeSpace": 1,
                "room": "run",
                "recent": []
            })
        );
    }
}
