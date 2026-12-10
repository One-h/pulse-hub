use crate::config::contains_control_chars;
use crate::error::WidgetPkgError;
use serde_json::{json, Map, Value};

pub const MAX_SKETCH_SHAPES: usize = 300;
pub const MAX_SKETCH_POINTS_PER_SHAPE: usize = 128;
pub const MAX_SKETCH_ID_LEN: usize = 128;
pub const MAX_SKETCH_TITLE_LEN: usize = 200;
pub const MAX_SKETCH_SUBTITLE_LEN: usize = 400;
pub const MAX_SKETCH_LABEL_LEN: usize = 200;
pub const MAX_SKETCH_TEXT_LEN: usize = 2000;

pub const DEFAULT_SKETCH_WIDTH: f64 = 560.0;
pub const DEFAULT_SKETCH_HEIGHT: f64 = 340.0;
pub const MIN_SKETCH_WIDTH: f64 = 120.0;
pub const MAX_SKETCH_WIDTH: f64 = 2000.0;
pub const MIN_SKETCH_HEIGHT: f64 = 80.0;
pub const MAX_SKETCH_HEIGHT: f64 = 6000.0;
pub const MIN_SKETCH_COORD: f64 = -2000.0;
pub const MAX_SKETCH_COORD: f64 = 8000.0;
pub const MAX_SKETCH_DIM: f64 = 8000.0;
pub const MIN_SKETCH_FONT_SIZE: f64 = 9.0;
pub const MAX_SKETCH_FONT_SIZE: f64 = 36.0;

pub const SKETCH_COLORS: &[&str] = &[
    "default", "gray", "red", "orange", "yellow", "green", "teal", "blue", "violet", "pink",
];

pub const SKETCH_SHAPE_KINDS: &[&str] = &[
    "rect", "ellipse", "line", "arrow", "text", "polygon", "curve",
];

pub const SKETCH_STYLES: &[&str] = &["clean", "hand"];

pub const SKETCH_LAYOUTS: &[&str] = &["free", "stack"];

pub const SKETCH_ALIGNS: &[&str] = &["left", "center", "right"];

pub fn normalize_sketch_color(raw: Option<&str>) -> &'static str {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return "default";
    };
    let lower = val.to_ascii_lowercase();
    for allowed in SKETCH_COLORS {
        if *allowed == lower {
            return allowed;
        }
    }
    "default"
}

pub fn normalize_sketch_style(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("hand") => "hand",
        _ => "clean",
    }
}

pub fn normalize_sketch_layout(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("stack") => "stack",
        _ => "free",
    }
}

fn normalize_sketch_columns(raw: Option<&Value>) -> Option<u64> {
    let num = raw.and_then(Value::as_f64)?;
    if !num.is_finite() {
        return None;
    }
    Some(num.round().clamp(1.0, 2.0) as u64)
}

pub fn normalize_sketch_align(raw: Option<&str>, default_align: &'static str) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("left") => "left",
        Some("center") => "center",
        Some("right") => "right",
        _ => default_align,
    }
}

fn clamp_finite_f64(val: &Value, min: f64, max: f64) -> Option<f64> {
    let num = val.as_f64()?;
    if !num.is_finite() {
        return None;
    }
    Some(num.clamp(min, max))
}

fn sanitize_single_line_str(raw: &str, max_len: usize) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '\r' | '\n' | '\t') {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_len).collect())
}

fn sanitize_multiline_text(raw: &str, max_len: usize) -> Option<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned: String = normalized
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_len).collect())
}

fn normalize_point(raw: &Value) -> Option<[f64; 2]> {
    if let Some(arr) = raw.as_array() {
        if arr.len() < 2 {
            return None;
        }
        let x = clamp_finite_f64(&arr[0], MIN_SKETCH_COORD, MAX_SKETCH_COORD)?;
        let y = clamp_finite_f64(&arr[1], MIN_SKETCH_COORD, MAX_SKETCH_COORD)?;
        return Some([x, y]);
    }
    if let Some(obj) = raw.as_object() {
        let x = clamp_finite_f64(obj.get("x")?, MIN_SKETCH_COORD, MAX_SKETCH_COORD)?;
        let y = clamp_finite_f64(obj.get("y")?, MIN_SKETCH_COORD, MAX_SKETCH_COORD)?;
        return Some([x, y]);
    }
    None
}

fn normalize_sketch_shape(
    raw_shape: &Value,
    idx: usize,
    context: &str,
) -> Result<Option<Value>, WidgetPkgError> {
    let obj = raw_shape.as_object().ok_or_else(|| {
        WidgetPkgError::InvalidManifest(format!("{context}.shapes[{idx}] must be a JSON object"))
    })?;

    let raw_kind = obj
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| {
            WidgetPkgError::InvalidManifest(format!(
                "{context}.shapes[{idx}] missing string 'kind'"
            ))
        })?;

    if !SKETCH_SHAPE_KINDS.contains(&raw_kind.as_str()) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "{context}.shapes[{idx}] has unsupported kind '{raw_kind}' (allowed: {})",
            SKETCH_SHAPE_KINDS.join(", ")
        )));
    }

    let mut out = Map::new();

    let id = match obj.get("id").and_then(Value::as_str) {
        Some(raw_id) => {
            let trimmed = raw_id.trim();
            if trimmed.is_empty() || contains_control_chars(trimmed) {
                format!("shape-{idx}")
            } else {
                trimmed.chars().take(MAX_SKETCH_ID_LEN).collect()
            }
        }
        None => format!("shape-{idx}"),
    };
    out.insert("id".into(), Value::String(id));
    out.insert("kind".into(), Value::String(raw_kind.clone()));

    for coord_key in ["x", "y"] {
        if let Some(val) = obj.get(coord_key) {
            if let Some(clamped) = clamp_finite_f64(val, MIN_SKETCH_COORD, MAX_SKETCH_COORD) {
                out.insert(coord_key.into(), json!(clamped));
            }
        }
    }
    for (dim_key, alias_key) in [("w", "width"), ("h", "height")] {
        let clamped = obj
            .get(dim_key)
            .and_then(|val| clamp_finite_f64(val, 0.0, MAX_SKETCH_DIM))
            .or_else(|| {
                obj.get(alias_key)
                    .and_then(|val| clamp_finite_f64(val, 0.0, MAX_SKETCH_DIM))
            });
        if let Some(val) = clamped {
            out.insert(dim_key.into(), json!(val));
        }
    }

    if let Some(raw_points) = obj.get("points").and_then(Value::as_array) {
        let pts: Vec<Value> = raw_points
            .iter()
            .take(MAX_SKETCH_POINTS_PER_SHAPE)
            .filter_map(normalize_point)
            .map(|[px, py]| json!([px, py]))
            .collect();
        if !pts.is_empty() {
            out.insert("points".into(), Value::Array(pts));
        }
    }

    for ref_key in ["from", "to", "group"] {
        if let Some(raw_ref) = obj.get(ref_key).and_then(Value::as_str) {
            if let Some(clean_ref) = sanitize_single_line_str(raw_ref, MAX_SKETCH_ID_LEN) {
                out.insert(ref_key.into(), Value::String(clean_ref));
            }
        }
    }

    if let Some(cols) = normalize_sketch_columns(obj.get("columns")) {
        out.insert("columns".into(), json!(cols));
    }

    let clean_text = obj
        .get("text")
        .and_then(Value::as_str)
        .and_then(|raw| sanitize_multiline_text(raw, MAX_SKETCH_TEXT_LEN))
        .or_else(|| {
            obj.get("content")
                .and_then(Value::as_str)
                .and_then(|raw| sanitize_multiline_text(raw, MAX_SKETCH_TEXT_LEN))
        });
    if let Some(clean) = clean_text {
        out.insert("text".into(), Value::String(clean));
    }

    if let Some(raw_label) = obj.get("label").and_then(Value::as_str) {
        if let Some(clean_label) = sanitize_multiline_text(raw_label, MAX_SKETCH_LABEL_LEN) {
            out.insert("label".into(), Value::String(clean_label));
        }
    }

    if let Some(size_val) = obj.get("size") {
        if let Some(clamped) =
            clamp_finite_f64(size_val, MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE)
        {
            out.insert("size".into(), json!(clamped));
        }
    }

    if let Some(raw_align) = obj.get("align").and_then(Value::as_str) {
        let default_align = if raw_kind == "text" { "left" } else { "center" };
        out.insert(
            "align".into(),
            Value::String(normalize_sketch_align(Some(raw_align), default_align).into()),
        );
    }

    let color = normalize_sketch_color(obj.get("color").and_then(Value::as_str));
    out.insert("color".into(), Value::String(color.into()));

    if let Some(fill) = obj.get("fill").and_then(Value::as_bool) {
        if fill {
            out.insert("fill".into(), Value::Bool(true));
        }
    }
    if let Some(dashed) = obj.get("dashed").and_then(Value::as_bool) {
        if dashed {
            out.insert("dashed".into(), Value::Bool(true));
        }
    }

    Ok(Some(Value::Object(out)))
}

/// Validate and normalize a `type: "sketch"` SchemaCard block across `canvas_deliver`,
/// `canvas_rich_patch`, and Living Graph node `blocks`.
///
/// - Enforces safe `width`/`height` bounds (`120..=2000` x `80..=6000`)
/// - Normalizes `style` (`clean` | `hand`, defaulting to `clean`)
/// - Truncates `shapes` to `MAX_SKETCH_SHAPES` (`300`)
/// - Validates shape `kind` against the 7 allowed primitives
/// - Silently falls back unknown/hex `color` values to `"default"`
/// - Clamps coordinates, dimensions, and font sizes to safe finite bounds
pub fn validate_and_normalize_sketch_block(
    block: &mut Value,
    context: &str,
) -> Result<(), WidgetPkgError> {
    let obj = block.as_object_mut().ok_or_else(|| {
        WidgetPkgError::InvalidManifest(format!("{context} (sketch) must be a JSON object"))
    })?;

    if let Some(raw_title) = obj.get("title").and_then(Value::as_str) {
        match sanitize_single_line_str(raw_title, MAX_SKETCH_TITLE_LEN) {
            Some(clean) => {
                obj.insert("title".into(), Value::String(clean));
            }
            None => {
                obj.remove("title");
            }
        }
    } else if obj.get("title").is_some_and(|v| !v.is_null()) {
        obj.remove("title");
    }

    if let Some(raw_subtitle) = obj.get("subtitle").and_then(Value::as_str) {
        match sanitize_single_line_str(raw_subtitle, MAX_SKETCH_SUBTITLE_LEN) {
            Some(clean) => {
                obj.insert("subtitle".into(), Value::String(clean));
            }
            None => {
                obj.remove("subtitle");
            }
        }
    } else if obj.get("subtitle").is_some_and(|v| !v.is_null()) {
        obj.remove("subtitle");
    }

    let layout = normalize_sketch_layout(obj.get("layout").and_then(Value::as_str));
    obj.insert("layout".into(), Value::String(layout.into()));

    if let Some(cols) = normalize_sketch_columns(obj.get("columns")) {
        obj.insert("columns".into(), json!(cols));
    } else if obj.get("columns").is_some_and(|v| !v.is_null()) {
        obj.remove("columns");
    }

    if let Some(raw_w) = obj.get("width") {
        if let Some(clamped) = clamp_finite_f64(raw_w, MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH) {
            obj.insert("width".into(), json!(clamped));
        } else if !raw_w.is_null() {
            obj.insert("width".into(), json!(DEFAULT_SKETCH_WIDTH));
        }
    }
    let max_h = if layout == "stack" {
        MAX_SKETCH_DIM
    } else {
        MAX_SKETCH_HEIGHT
    };
    if let Some(raw_h) = obj.get("height") {
        if let Some(clamped) = clamp_finite_f64(raw_h, MIN_SKETCH_HEIGHT, max_h) {
            obj.insert("height".into(), json!(clamped));
        } else if !raw_h.is_null() && layout == "free" {
            obj.insert("height".into(), json!(DEFAULT_SKETCH_HEIGHT));
        } else if !raw_h.is_null() {
            obj.remove("height");
        }
    }

    let style = normalize_sketch_style(obj.get("style").and_then(Value::as_str));
    obj.insert("style".into(), Value::String(style.into()));

    let raw_shapes = obj.get("shapes").and_then(Value::as_array).ok_or_else(|| {
        WidgetPkgError::InvalidManifest(format!(
            "{context} (sketch) missing required 'shapes' array"
        ))
    })?;

    let mut normalized_shapes = Vec::with_capacity(raw_shapes.len().min(MAX_SKETCH_SHAPES));
    for (idx, raw_shape) in raw_shapes.iter().take(MAX_SKETCH_SHAPES).enumerate() {
        if let Some(clean_shape) = normalize_sketch_shape(raw_shape, idx, context)? {
            normalized_shapes.push(clean_shape);
        }
    }
    obj.insert("shapes".into(), Value::Array(normalized_shapes));

    Ok(())
}
