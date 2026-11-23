//! Plain data sent to the frontend. Everything that changes it lives in `layout.rs`.
use serde::{Deserialize, Serialize};

/// Identifies a space. Sent to TypeScript as a bare number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SpaceId(pub(crate) u32);

/// Identifies a pane. Sent to TypeScript as a bare number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PaneId(pub(crate) u32);

/// Which of the two rooms the window shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Room {
    Run,
    Review,
}

/// `Row` puts the two children side by side; `Column` stacks them (as in CSS flexbox).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SplitAxis {
    Row,
    Column,
}

/// A binary tree of panes. A `Split` always has exactly two children,
/// so every tree contains at least one pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SplitNode {
    Pane { id: PaneId },
    Split { axis: SplitAxis, first: Box<SplitNode>, second: Box<SplitNode> },
}

/// One workspace. Rule: `focused` is always a pane inside `root`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub(crate) id: SpaceId,
    pub(crate) root: SplitNode,
    pub(crate) focused: PaneId,
}

/// The whole window layout. Fields are crate-private, so code outside this crate
/// can only read the state through serde and change it through `layout::apply`.
/// Rules: `spaces` is never empty, and `active_space` names one of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutState {
    pub(crate) spaces: Vec<Space>,
    pub(crate) active_space: SpaceId,
    pub(crate) room: Room,
    /// The last id handed out. Kept internal; never sent to the frontend.
    #[serde(skip)]
    pub(crate) last_id: u32,
}
