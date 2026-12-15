pub const MAX_FLOW_NODES: usize = 120;
pub const MAX_FLOW_EDGES: usize = 300;
pub const MAX_FLOW_GROUPS: usize = 40;
pub const MAX_FLOW_ID_LEN: usize = 128;
pub const MAX_FLOW_LABEL_LEN: usize = 200;
pub const MAX_FLOW_SUBLABEL_LEN: usize = 400;

pub const FLOW_SHAPES: &[&str] = &["rect", "ellipse", "diamond"];
pub const FLOW_STATES: &[&str] = &["todo", "doing", "done", "failed", "dim"];
pub const FLOW_DIRECTIONS: &[&str] = &["LR", "TB"];

/// Normalize a `flow` direction string (`"LR" | "TB"`, accepting Drawcast `"right"` / `"down"` aliases).
pub(crate) fn normalize_flow_direction(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("tb") | Some("down") => "TB",
        Some("lr") | Some("right") => "LR",
        _ => "LR",
    }
}

/// Normalize a `flow` node shape (`"rect" | "ellipse" | "diamond"`, accepting common aliases).
pub(crate) fn normalize_flow_shape(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("ellipse") | Some("circle") | Some("oval") => "ellipse",
        Some("diamond") | Some("rhombus") => "diamond",
        _ => "rect",
    }
}

/// Normalize a `flow` node lifecycle state (`"todo" | "doing" | "done" | "failed" | "dim"`).
pub(crate) fn normalize_flow_state(raw: Option<&str>) -> Option<&'static str> {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("todo") | Some("pending") | Some("queued") => Some("todo"),
        Some("doing") | Some("active") | Some("running") | Some("in_progress")
        | Some("in-progress") => Some("doing"),
        Some("done") | Some("completed") | Some("complete") | Some("success") | Some("ok") => {
            Some("done")
        }
        Some("failed") | Some("fail") | Some("error") => Some("failed"),
        Some("dim") | Some("muted") | Some("faded") | Some("skipped") => Some("dim"),
        _ => None,
    }
}
