//! Plain data sent to the frontend. Everything that changes it lives in `layout.rs`.
use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

/// Identifies a space. Sent to TypeScript as a bare number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SpaceId(pub(crate) u32);

/// Identifies a pane. Sent to TypeScript as a bare number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PaneId(pub(crate) u32);

impl PaneId {
    pub fn raw(self) -> u32 {
        self.0
    }
}

/// Which of the two rooms the window shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SplitNode {
    Pane {
        id: PaneId,
    },
    Split {
        axis: SplitAxis,
        first: Box<SplitNode>,
        second: Box<SplitNode>,
    },
}

impl SplitNode {
    pub fn collect_panes(&self, out: &mut HashSet<PaneId>) {
        match self {
            SplitNode::Pane { id } => {
                out.insert(*id);
            }
            SplitNode::Split { first, second, .. } => {
                first.collect_panes(out);
                second.collect_panes(out);
            }
        }
    }
}

/// One workspace. Rule: `focused` is always a pane inside `root`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub(crate) id: SpaceId,
    pub(crate) name: String,
    pub(crate) cwd: String,
    pub(crate) root: SplitNode,
    pub(crate) focused: PaneId,
    /// Optional command pinned to a pane for auto-relaunch on app reopen (e.g. `claude` or `npm run dev`).
    #[serde(default)]
    pub(crate) pinned: BTreeMap<PaneId, String>,
}

/// The whole window layout. Fields are crate-private, so code outside this crate
/// can only read the state through serde and change it through `layout::apply`.
/// Rules: `spaces` is never empty, and `active_space` names one of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutState {
    pub(crate) spaces: Vec<Space>,
    pub(crate) active_space: SpaceId,
    pub(crate) room: Room,
    /// The last id handed out. Recomputed on load so persisted JSON stays clean.
    #[serde(skip)]
    pub(crate) last_id: u32,
}

impl LayoutState {
    pub fn all_pane_ids(&self) -> HashSet<PaneId> {
        let mut out = HashSet::new();
        for space in &self.spaces {
            space.root.collect_panes(&mut out);
        }
        out
    }

    pub fn space_for_pane(&self, pane_id: PaneId) -> Option<(&str, Option<&str>)> {
        for space in &self.spaces {
            let mut ids = HashSet::new();
            space.root.collect_panes(&mut ids);
            if ids.contains(&pane_id) {
                let pinned = space.pinned.get(&pane_id).map(|s| s.as_str());
                return Some((space.cwd.as_str(), pinned));
            }
        }
        None
    }

    pub fn active_cwd(&self) -> &str {
        self.spaces
            .iter()
            .find(|s| s.id == self.active_space)
            .map(|s| s.cwd.as_str())
            .unwrap_or(".")
    }

    pub fn repair_after_load(&mut self) {
        let mut max_id = 0u32;
        for space in &self.spaces {
            max_id = max_id.max(space.id.0);
            let mut ids = HashSet::new();
            space.root.collect_panes(&mut ids);
            for pid in ids {
                max_id = max_id.max(pid.0);
            }
        }
        self.last_id = max_id.max(2);
        if self.spaces.is_empty() {
            *self = LayoutState::default();
            return;
        }
        if !self.spaces.iter().any(|s| s.id == self.active_space) {
            self.active_space = self.spaces[0].id;
        }
    }
}
