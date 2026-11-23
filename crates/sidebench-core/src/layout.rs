//! The layout reducer: one op in, a new valid layout out.
use crate::types::{LayoutState, PaneId, Room, Space, SpaceId, SplitAxis, SplitNode};
use serde::Deserialize;

/// Everything the frontend can ask the layout to do.
/// Wire shape: `{ "type": "splitPane", "paneId": 2, "axis": "row" }`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LayoutOp {
    AddSpace,
    SwitchSpace { space_id: SpaceId },
    CloseSpace { space_id: SpaceId },
    ToggleRoom,
    SplitPane { pane_id: PaneId, axis: SplitAxis },
    ClosePane { pane_id: PaneId },
    FocusPane { pane_id: PaneId },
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
        LayoutOp::AddSpace => {
            let space = Space::new(SpaceId(state.fresh_id()), PaneId(state.fresh_id()));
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
            state.spaces.remove(index);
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
    }
    Ok(())
}

impl Default for LayoutState {
    /// One space holding one pane, in the Run room.
    fn default() -> Self {
        let first = Space::new(SpaceId(1), PaneId(2));
        LayoutState { active_space: first.id, spaces: vec![first], room: Room::Run, last_id: 2 }
    }
}

impl LayoutState {
    fn fresh_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    fn index_of(&self, id: SpaceId) -> Result<usize, LayoutError> {
        self.spaces.iter().position(|s| s.id == id).ok_or(LayoutError::UnknownSpace(id))
    }

    fn active(&self) -> &Space {
        self.spaces.iter().find(|s| s.id == self.active_space).expect("active_space names a space")
    }

    fn active_mut(&mut self) -> &mut Space {
        let id = self.active_space;
        self.spaces.iter_mut().find(|s| s.id == id).expect("active_space names a space")
    }
}

impl Space {
    fn new(id: SpaceId, pane: PaneId) -> Space {
        Space { id, root: SplitNode::Pane { id: pane }, focused: pane }
    }

    fn require(&self, pane: PaneId) -> Result<(), LayoutError> {
        if self.root.contains(pane) { Ok(()) } else { Err(LayoutError::UnknownPane(pane)) }
    }
}

impl SplitNode {
    fn pair(axis: SplitAxis, first: SplitNode, second: SplitNode) -> SplitNode {
        SplitNode::Split { axis, first: Box::new(first), second: Box::new(second) }
    }

    fn contains(&self, target: PaneId) -> bool {
        match self {
            SplitNode::Pane { id } => *id == target,
            SplitNode::Split { first, second, .. } => first.contains(target) || second.contains(target),
        }
    }

    fn first_pane(&self) -> PaneId {
        match self {
            SplitNode::Pane { id } => *id,
            SplitNode::Split { first, .. } => first.first_pane(),
        }
    }

    /// A copy of this tree where pane `target` is split into `target` and `new`.
    fn with_split(&self, target: PaneId, axis: SplitAxis, new: PaneId) -> SplitNode {
        match self {
            SplitNode::Pane { id } if *id == target => {
                SplitNode::pair(axis, SplitNode::Pane { id: target }, SplitNode::Pane { id: new })
            }
            SplitNode::Pane { id } => SplitNode::Pane { id: *id },
            SplitNode::Split { axis: own_axis, first, second } => SplitNode::pair(
                *own_axis,
                first.with_split(target, axis, new),
                second.with_split(target, axis, new),
            ),
        }
    }

    /// A copy of this tree without pane `target`; its sibling takes its parent's place.
    /// Returns `None` when `target` was the only pane.
    fn without(&self, target: PaneId) -> Option<SplitNode> {
        match self {
            SplitNode::Pane { id } => (*id != target).then_some(SplitNode::Pane { id: *id }),
            SplitNode::Split { axis, first, second } => {
                match (first.without(target), second.without(target)) {
                    (Some(a), Some(b)) => Some(SplitNode::pair(*axis, a, b)),
                    (Some(only), None) | (None, Some(only)) => Some(only),
                    (None, None) => None,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn split_then_close_returns_to_one_focused_pane() {
        let mut s = LayoutState::default();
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
        let mut s = LayoutState::default();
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
        let mut s = LayoutState::default();
        let a = s.active_space;
        apply(&mut s, LayoutOp::AddSpace).unwrap();
        let b = s.active_space;
        apply(&mut s, LayoutOp::AddSpace).unwrap();
        let c = s.active_space;

        apply(&mut s, LayoutOp::SwitchSpace { space_id: b }).unwrap();
        apply(&mut s, LayoutOp::CloseSpace { space_id: b }).unwrap();
        assert_eq!(s.active_space, c);

        apply(&mut s, LayoutOp::CloseSpace { space_id: c }).unwrap();
        assert_eq!(s.active_space, a);
    }

    #[test]
    fn toggle_room_flips_between_run_and_review() {
        let mut s = LayoutState::default();
        apply(&mut s, LayoutOp::ToggleRoom).unwrap();
        assert_eq!(s.room, Room::Review);
        apply(&mut s, LayoutOp::ToggleRoom).unwrap();
        assert_eq!(s.room, Room::Run);
    }

    #[test]
    fn wire_format_matches_the_typescript_contract() {
        let op: LayoutOp =
            serde_json::from_value(json!({ "type": "splitPane", "paneId": 2, "axis": "row" })).unwrap();
        let mut s = LayoutState::default();
        apply(&mut s, op).unwrap();

        assert_eq!(
            serde_json::to_value(&s).unwrap(),
            json!({
                "spaces": [{
                    "id": 1,
                    "root": {
                        "type": "split",
                        "axis": "row",
                        "first": { "type": "pane", "id": 2 },
                        "second": { "type": "pane", "id": 3 }
                    },
                    "focused": 3
                }],
                "activeSpace": 1,
                "room": "run"
            })
        );
    }
}
