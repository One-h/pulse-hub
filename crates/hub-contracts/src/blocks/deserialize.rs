use super::{
    unescape_double_escaped_newlines, RichBarChartBlock, RichBlock, RichBlockKind,
    RichCalloutBlock, RichChecklistBlock, RichChecklistItem, RichFlowBlock, RichFlowDirection,
    RichFlowEdge, RichFlowGroup, RichFlowNode, RichFlowNodeShape, RichFlowNodeState, RichGridBlock,
    RichImageBlock, RichKpiBlock, RichKpiItem, RichLogBlock, RichMarkdownBlock,
    RichMediaCompareBlock, RichProgressBlock, RichRowAlign, RichRowBlock, RichRowGap,
    RichScalarValue, RichSketchAlign, RichSketchBlock, RichSketchColor, RichSketchLayout,
    RichSketchPoint, RichSketchShape, RichSketchShapeKind, RichSketchStyle, RichSparklineBlock,
    RichStatusGridBlock, RichTableAlign, RichTableBlock, RichTableCellObject, RichTableCellValue,
    RichTableColumn, RichTabsBlock, RichTimelineBlock, RichTimelineItemStatus, RichTone,
};
use crate::flow::{
    normalize_flow_direction, normalize_flow_shape, normalize_flow_state, MAX_FLOW_EDGES,
    MAX_FLOW_GROUPS, MAX_FLOW_ID_LEN, MAX_FLOW_LABEL_LEN, MAX_FLOW_NODES, MAX_FLOW_SUBLABEL_LEN,
};
use crate::sketch::{
    normalize_sketch_align, normalize_sketch_color, normalize_sketch_layout,
    normalize_sketch_style, DEFAULT_SKETCH_HEIGHT, DEFAULT_SKETCH_WIDTH, MAX_SKETCH_COORD,
    MAX_SKETCH_DIM, MAX_SKETCH_FONT_SIZE, MAX_SKETCH_HEIGHT, MAX_SKETCH_ID_LEN,
    MAX_SKETCH_LABEL_LEN, MAX_SKETCH_POINTS_PER_SHAPE, MAX_SKETCH_SHAPES, MAX_SKETCH_SUBTITLE_LEN,
    MAX_SKETCH_TEXT_LEN, MAX_SKETCH_TITLE_LEN, MAX_SKETCH_WIDTH, MIN_SKETCH_COORD,
    MIN_SKETCH_FONT_SIZE, MIN_SKETCH_HEIGHT, MIN_SKETCH_WIDTH, SKETCH_SHAPE_KINDS,
};
use crate::validation::contains_control_chars;
use schemars::schema::{InstanceType, ObjectValidation, Schema, SchemaObject, SubschemaValidation};
use schemars::JsonSchema;
use serde::de::{self, Deserializer};
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

fn non_empty_trimmed_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn coerce_bool_val(val: Option<&Value>) -> Option<bool> {
    let val = val?;
    if let Some(b) = val.as_bool() {
        return Some(b);
    }
    if let Some(n) = val.as_i64() {
        return Some(n != 0);
    }
    if let Some(s) = val.as_str() {
        return match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Some(true),
            "false" | "0" | "no" | "" => Some(false),
            _ => None,
        };
    }
    None
}

fn parse_opt_bool_field<E: de::Error>(
    obj: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<bool>, E> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(de::Error::custom(format!(
            "{context} '{key}' must be a boolean"
        ))),
    }
}

fn parse_opt_tone_val(val: Option<&Value>) -> Option<RichTone> {
    val.and_then(Value::as_str).and_then(RichTone::parse_alias)
}

fn parse_opt_u32_clamped(val: Option<&Value>, min: u32, max: u32) -> Option<u32> {
    let raw = val?;
    if let Some(n) = raw.as_i64() {
        let clamped = n.clamp(i64::from(min), i64::from(max));
        return Some(clamped as u32);
    }
    if let Some(n) = raw.as_f64() {
        if n.is_finite() {
            let rounded = n.round().clamp(f64::from(min), f64::from(max));
            return Some(rounded as u32);
        }
    }
    None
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

pub(super) fn serialize_clean_f64<S: Serializer>(val: &f64, s: S) -> Result<S::Ok, S::Error> {
    if val.is_finite()
        && val.fract() == 0.0
        && *val >= -9_007_199_254_740_991.0
        && *val <= 9_007_199_254_740_991.0
    {
        s.serialize_i64(*val as i64)
    } else {
        s.serialize_f64(*val)
    }
}

pub(super) fn serialize_opt_clean_f64<S: Serializer>(
    val: &Option<f64>,
    s: S,
) -> Result<S::Ok, S::Error> {
    match val {
        Some(n) => serialize_clean_f64(n, s),
        None => s.serialize_none(),
    }
}

pub(super) fn serialize_clean_f64_vec<S: Serializer>(
    vals: &[f64],
    s: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeSeq;
    let mut seq = s.serialize_seq(Some(vals.len()))?;
    for n in vals {
        if n.is_finite()
            && n.fract() == 0.0
            && *n >= -9_007_199_254_740_991.0
            && *n <= 9_007_199_254_740_991.0
        {
            seq.serialize_element(&(*n as i64))?;
        } else {
            seq.serialize_element(n)?;
        }
    }
    seq.end()
}

impl<'de> Deserialize<'de> for RichTone {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        RichTone::parse_alias(&raw)
            .ok_or_else(|| de::Error::custom(format!("unsupported rich tone '{raw}'")))
    }
}

pub(super) fn deserialize_opt_tone<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<RichTone>, D::Error> {
    let val = Option::<Value>::deserialize(deserializer)?;
    let Some(val) = val else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    match val {
        Value::String(s) => Ok(RichTone::parse_alias(&s)),
        _ => Err(de::Error::custom("tone must be a string")),
    }
}

pub(super) fn deserialize_opt_unescaped_str<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let val = Option::<String>::deserialize(deserializer)?;
    Ok(val
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| unescape_double_escaped_newlines(&s)))
}

pub(super) fn deserialize_opt_timeline_status<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<RichTimelineItemStatus>, D::Error> {
    let val = Option::<Value>::deserialize(deserializer)?;
    let Some(val) = val else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    match val {
        Value::String(s) => Ok(Some(RichTimelineItemStatus::parse_alias(&s))),
        _ => Err(de::Error::custom("timeline status must be a string")),
    }
}

impl<'de> Deserialize<'de> for RichTimelineItemStatus {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Ok(RichTimelineItemStatus::parse_alias(&raw))
    }
}

pub(super) fn deserialize_finite_f64_vec<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<f64>, D::Error> {
    let raw = Vec::<Value>::deserialize(deserializer)?;
    Ok(raw
        .into_iter()
        .filter_map(|v| v.as_f64().filter(|n| n.is_finite()))
        .collect())
}

impl<'de> Deserialize<'de> for RichKpiItem {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("kpi item must be a JSON object"))?;
        let label = non_empty_trimmed_str(obj.get("label"))
            .or_else(|| non_empty_trimmed_str(obj.get("title")))
            .ok_or_else(|| de::Error::custom("kpi item missing non-empty 'label' (or 'title')"))?;
        let raw_val = obj
            .get("value")
            .ok_or_else(|| de::Error::custom("kpi item missing 'value'"))?;
        let value = match raw_val {
            Value::String(s) => RichScalarValue::String(s.clone()),
            Value::Number(n) => {
                let f = n
                    .as_f64()
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| de::Error::custom("kpi item 'value' must be finite"))?;
                RichScalarValue::Number(f)
            }
            _ => {
                return Err(de::Error::custom(
                    "kpi item 'value' must be a string or number",
                ))
            }
        };
        let hint =
            non_empty_trimmed_str(obj.get("hint")).map(|h| unescape_double_escaped_newlines(&h));
        Ok(RichKpiItem {
            id: non_empty_trimmed_str(obj.get("id")),
            label,
            value,
            unit: non_empty_trimmed_str(obj.get("unit")),
            delta: non_empty_trimmed_str(obj.get("delta")),
            delta_tone: parse_opt_tone_val(obj.get("deltaTone")),
            tone: parse_opt_tone_val(obj.get("tone")),
            hint,
        })
    }
}

impl<'de> Deserialize<'de> for RichKpiBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("kpi block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "kpi")?;
        let label = non_empty_trimmed_str(obj.get("label"))
            .or_else(|| non_empty_trimmed_str(obj.get("title")));
        let value = match obj.get("value") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(RichScalarValue::String(s.clone())),
            Some(Value::Number(n)) => {
                let f = n
                    .as_f64()
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| de::Error::custom("kpi 'value' must be finite"))?;
                Some(RichScalarValue::Number(f))
            }
            Some(_) => return Err(de::Error::custom("kpi 'value' must be a string or number")),
        };
        let hint =
            non_empty_trimmed_str(obj.get("hint")).map(|h| unescape_double_escaped_newlines(&h));
        let columns = parse_opt_u32_clamped(obj.get("columns"), 1, 4);
        let items = match obj.get("items") {
            None | Some(Value::Null) => None,
            Some(Value::Array(arr)) => {
                let mut parsed = Vec::with_capacity(arr.len());
                for item in arr {
                    if let Ok(entry) = serde_json::from_value::<RichKpiItem>(item.clone()) {
                        parsed.push(entry);
                    }
                }
                Some(parsed)
            }
            Some(_) => return Err(de::Error::custom("kpi 'items' must be an array")),
        };
        Ok(RichKpiBlock {
            id,
            faded,
            label,
            value,
            unit: non_empty_trimmed_str(obj.get("unit")),
            delta: non_empty_trimmed_str(obj.get("delta")),
            delta_tone: parse_opt_tone_val(obj.get("deltaTone")),
            tone: parse_opt_tone_val(obj.get("tone")),
            hint,
            columns,
            items,
        })
    }
}

pub(super) fn deserialize_table_columns<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<RichTableColumn>, D::Error> {
    let raw = Vec::<Value>::deserialize(deserializer)?;
    let mut columns = Vec::with_capacity(raw.len());
    for col in raw {
        match col {
            Value::String(s) => {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    columns.push(RichTableColumn {
                        key: trimmed.to_string(),
                        label: trimmed.to_string(),
                        align: None,
                        width: None,
                    });
                }
            }
            Value::Object(rec) => {
                let key_opt = non_empty_trimmed_str(rec.get("key"));
                let label_opt = non_empty_trimmed_str(rec.get("label"))
                    .or_else(|| non_empty_trimmed_str(rec.get("title")));
                let (key, label) = match (key_opt, label_opt) {
                    (Some(k), None) => (k.clone(), k),
                    (None, Some(l)) => (l.clone(), l),
                    (Some(k), Some(l)) => (k, l),
                    (None, None) => continue,
                };
                let align = rec.get("align").and_then(Value::as_str).and_then(|s| {
                    match s.trim().to_ascii_lowercase().as_str() {
                        "left" => Some(RichTableAlign::Left),
                        "center" => Some(RichTableAlign::Center),
                        "right" => Some(RichTableAlign::Right),
                        _ => None,
                    }
                });
                let width = non_empty_trimmed_str(rec.get("width"));
                columns.push(RichTableColumn {
                    key,
                    label,
                    align,
                    width,
                });
            }
            _ => {}
        }
    }
    Ok(columns)
}

impl<'de> Deserialize<'de> for RichTableCellObject {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("table cell object must be an object"))?;
        let raw_text = obj
            .get("text")
            .ok_or_else(|| de::Error::custom("table cell object missing 'text'"))?;
        let text = match raw_text {
            Value::String(s) => RichScalarValue::String(unescape_double_escaped_newlines(s)),
            Value::Number(n) => {
                let f = n
                    .as_f64()
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| de::Error::custom("table cell 'text' number must be finite"))?;
                RichScalarValue::Number(f)
            }
            Value::Bool(b) => RichScalarValue::String(b.to_string()),
            _ => {
                return Err(de::Error::custom(
                    "table cell 'text' must be a string or number",
                ))
            }
        };
        let badge = parse_opt_bool_field(obj, "badge", "table cell")?;
        Ok(RichTableCellObject {
            text,
            tone: parse_opt_tone_val(obj.get("tone")),
            badge,
        })
    }
}

impl<'de> Deserialize<'de> for RichTableCellValue {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        match val {
            Value::Bool(b) => Ok(RichTableCellValue::Bool(b)),
            Value::Number(n) => {
                let f = n
                    .as_f64()
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| de::Error::custom("table cell number must be finite"))?;
                Ok(RichTableCellValue::Number(f))
            }
            Value::String(s) => Ok(RichTableCellValue::String(
                unescape_double_escaped_newlines(&s),
            )),
            Value::Object(_) => {
                let cell_obj: RichTableCellObject =
                    serde_json::from_value(val).map_err(de::Error::custom)?;
                Ok(RichTableCellValue::Object(cell_obj))
            }
            Value::Array(_) | Value::Null => Err(de::Error::custom(
                "table cell value must be string, number, boolean, or { text, ... }",
            )),
        }
    }
}

impl<'de> Deserialize<'de> for RichChecklistItem {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        match val {
            Value::String(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(de::Error::custom("checklist string item cannot be empty"));
                }
                Ok(RichChecklistItem {
                    id: None,
                    label: unescape_double_escaped_newlines(trimmed),
                    checked: false,
                    meta: None,
                    tone: None,
                })
            }
            Value::Object(rec) => {
                let raw_label = non_empty_trimmed_str(rec.get("label"))
                    .or_else(|| non_empty_trimmed_str(rec.get("text")))
                    .or_else(|| non_empty_trimmed_str(rec.get("title")))
                    .ok_or_else(|| {
                        de::Error::custom(
                            "checklist item missing non-empty 'label' (or 'text'/'title')",
                        )
                    })?;
                let checked = coerce_bool_val(rec.get("checked"))
                    .or_else(|| coerce_bool_val(rec.get("done")))
                    .unwrap_or(false);
                let meta = non_empty_trimmed_str(rec.get("meta"))
                    .map(|m| unescape_double_escaped_newlines(&m));
                Ok(RichChecklistItem {
                    id: non_empty_trimmed_str(rec.get("id")),
                    label: unescape_double_escaped_newlines(&raw_label),
                    checked,
                    meta,
                    tone: parse_opt_tone_val(rec.get("tone")),
                })
            }
            _ => Err(de::Error::custom(
                "checklist item must be a string or JSON object",
            )),
        }
    }
}

pub(super) fn deserialize_checklist_items<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<RichChecklistItem>, D::Error> {
    let raw = Vec::<Value>::deserialize(deserializer)?;
    let mut items = Vec::with_capacity(raw.len());
    for entry in raw {
        match entry {
            Value::String(ref s) if s.trim().is_empty() => continue,
            Value::Object(ref rec)
                if non_empty_trimmed_str(rec.get("label"))
                    .or_else(|| non_empty_trimmed_str(rec.get("text")))
                    .or_else(|| non_empty_trimmed_str(rec.get("title")))
                    .is_none() =>
            {
                continue;
            }
            Value::String(_) | Value::Object(_) => {
                let parsed: RichChecklistItem =
                    serde_json::from_value(entry).map_err(de::Error::custom)?;
                items.push(parsed);
            }
            _ => {}
        }
    }
    Ok(items)
}

impl<'de> Deserialize<'de> for RichRowBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("row block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "row")?;
        let gap: Option<RichRowGap> = match obj.get("gap") {
            None | Some(Value::Null) => None,
            Some(v) => Some(serde_json::from_value(v.clone()).map_err(de::Error::custom)?),
        };
        let align: Option<RichRowAlign> = match obj.get("align") {
            None | Some(Value::Null) => None,
            Some(v) => Some(serde_json::from_value(v.clone()).map_err(de::Error::custom)?),
        };
        let children = deserialize_container_children(obj, "row")?;
        Ok(RichRowBlock {
            id,
            faded,
            gap,
            align,
            children,
        })
    }
}

impl<'de> Deserialize<'de> for RichGridBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("grid block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "grid")?;
        let columns: Option<u32> = match obj.get("columns") {
            None | Some(Value::Null) => None,
            Some(v) => Some(serde_json::from_value(v.clone()).map_err(de::Error::custom)?),
        };
        let gap: Option<RichRowGap> = match obj.get("gap") {
            None | Some(Value::Null) => None,
            Some(v) => Some(serde_json::from_value(v.clone()).map_err(de::Error::custom)?),
        };
        let children = deserialize_container_children(obj, "grid")?;
        Ok(RichGridBlock {
            id,
            faded,
            columns,
            gap,
            children,
        })
    }
}

fn deserialize_container_children<E: de::Error>(
    obj: &Map<String, Value>,
    kind: &str,
) -> Result<Vec<RichBlock>, E> {
    let raw_children = match obj.get("children").filter(|v| !v.is_null()) {
        Some(v) => Some(v),
        None => obj.get("blocks").filter(|v| !v.is_null()),
    };
    let Some(arr_val) = raw_children else {
        return Ok(Vec::new());
    };
    let arr = arr_val
        .as_array()
        .ok_or_else(|| de::Error::custom(format!("{kind} children/blocks must be an array")))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let child: RichBlock = serde_json::from_value(item.clone()).map_err(de::Error::custom)?;
        out.push(child);
    }
    Ok(out)
}

impl<'de> Deserialize<'de> for RichCalloutBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("callout block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "callout")?;
        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .ok_or_else(|| de::Error::custom("callout block missing string 'title'"))?
            .to_string();
        let raw_detail = non_empty_trimmed_str(obj.get("detail"))
            .or_else(|| non_empty_trimmed_str(obj.get("text")))
            .or_else(|| non_empty_trimmed_str(obj.get("content")))
            .or_else(|| non_empty_trimmed_str(obj.get("body")));
        let detail = raw_detail.map(|d| unescape_double_escaped_newlines(&d));
        let badge = non_empty_trimmed_str(obj.get("badge"));
        let tone = parse_opt_tone_val(obj.get("tone"));
        Ok(RichCalloutBlock {
            id,
            faded,
            title,
            detail,
            badge,
            tone,
        })
    }
}

impl<'de> Deserialize<'de> for RichFlowDirection {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(match normalize_flow_direction(raw.as_deref()) {
            "TB" => Self::Tb,
            _ => Self::Lr,
        })
    }
}

impl<'de> Deserialize<'de> for RichFlowNodeShape {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(match normalize_flow_shape(raw.as_deref()) {
            "ellipse" => Self::Ellipse,
            "diamond" => Self::Diamond,
            _ => Self::Rect,
        })
    }
}

impl<'de> Deserialize<'de> for RichFlowNodeState {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        match normalize_flow_state(Some(&raw)) {
            Some("todo") => Ok(Self::Todo),
            Some("doing") => Ok(Self::Doing),
            Some("done") => Ok(Self::Done),
            Some("failed") => Ok(Self::Failed),
            Some("dim") => Ok(Self::Dim),
            _ => Err(de::Error::custom(format!("unsupported flow state '{raw}'"))),
        }
    }
}

impl<'de> Deserialize<'de> for RichSketchStyle {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(match normalize_sketch_style(raw.as_deref()) {
            "hand" => Self::Hand,
            _ => Self::Clean,
        })
    }
}

impl<'de> Deserialize<'de> for RichSketchLayout {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(match normalize_sketch_layout(raw.as_deref()) {
            "stack" => Self::Stack,
            _ => Self::Free,
        })
    }
}

impl<'de> Deserialize<'de> for RichSketchAlign {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(match normalize_sketch_align(raw.as_deref(), "center") {
            "left" => Self::Left,
            "right" => Self::Right,
            _ => Self::Center,
        })
    }
}

impl<'de> Deserialize<'de> for RichSketchShapeKind {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        let norm = raw.trim().to_ascii_lowercase();
        match norm.as_str() {
            "rect" => Ok(Self::Rect),
            "ellipse" => Ok(Self::Ellipse),
            "line" => Ok(Self::Line),
            "arrow" => Ok(Self::Arrow),
            "text" => Ok(Self::Text),
            "polygon" => Ok(Self::Polygon),
            "curve" => Ok(Self::Curve),
            _ => Err(de::Error::custom(format!(
                "unsupported sketch shape kind '{norm}' (allowed: {})",
                SKETCH_SHAPE_KINDS.join(", ")
            ))),
        }
    }
}

fn parse_sketch_color(raw: Option<&str>) -> RichSketchColor {
    match normalize_sketch_color(raw) {
        "gray" => RichSketchColor::Gray,
        "red" => RichSketchColor::Red,
        "orange" => RichSketchColor::Orange,
        "yellow" => RichSketchColor::Yellow,
        "green" => RichSketchColor::Green,
        "teal" => RichSketchColor::Teal,
        "blue" => RichSketchColor::Blue,
        "violet" => RichSketchColor::Violet,
        "pink" => RichSketchColor::Pink,
        _ => RichSketchColor::Default,
    }
}

impl<'de> Deserialize<'de> for RichSketchColor {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Option::<String>::deserialize(deserializer)?;
        Ok(parse_sketch_color(raw.as_deref()))
    }
}

fn parse_flow_group<E: de::Error>(raw: &Value, idx: usize) -> Result<RichFlowGroup, E> {
    let obj = raw
        .as_object()
        .ok_or_else(|| de::Error::custom(format!("flow.groups[{idx}] must be a JSON object")))?;
    let raw_id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            de::Error::custom(format!("flow.groups[{idx}] missing non-empty string 'id'"))
        })?;
    if raw_id.len() > MAX_FLOW_ID_LEN || contains_control_chars(raw_id) {
        return Err(de::Error::custom(format!(
            "flow.groups[{idx}] 'id' exceeds {MAX_FLOW_ID_LEN} chars or contains control characters"
        )));
    }
    let label = obj
        .get("label")
        .or_else(|| obj.get("title"))
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_LABEL_LEN));
    let color = obj
        .get("color")
        .and_then(Value::as_str)
        .map(|raw_c| parse_sketch_color(Some(raw_c)));
    Ok(RichFlowGroup {
        id: raw_id.to_string(),
        label,
        color,
    })
}

impl<'de> Deserialize<'de> for RichFlowGroup {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        parse_flow_group(&val, 0)
    }
}

fn parse_flow_node<E: de::Error>(
    raw: &Value,
    idx: usize,
    seen_ids: &mut HashSet<String>,
) -> Result<Option<RichFlowNode>, E> {
    let obj = raw
        .as_object()
        .ok_or_else(|| de::Error::custom(format!("flow.nodes[{idx}] must be a JSON object")))?;
    let id = match obj.get("id").and_then(Value::as_str) {
        Some(raw_id) => {
            let trimmed = raw_id.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if contains_control_chars(trimmed) {
                return Err(de::Error::custom(format!(
                    "flow.nodes[{idx}] 'id' contains control characters"
                )));
            }
            trimmed.chars().take(MAX_FLOW_ID_LEN).collect::<String>()
        }
        None => format!("node-{idx}"),
    };
    if !seen_ids.insert(id.clone()) {
        return Ok(None);
    }
    let label = obj
        .get("label")
        .or_else(|| obj.get("text"))
        .or_else(|| obj.get("title"))
        .and_then(Value::as_str)
        .and_then(|s| {
            let unescaped = unescape_double_escaped_newlines(s);
            sanitize_multiline_text(&unescaped, MAX_FLOW_LABEL_LEN)
        })
        .unwrap_or_else(|| id.clone());
    let sublabel = obj
        .get("sublabel")
        .and_then(Value::as_str)
        .and_then(|s| {
            let unescaped = unescape_double_escaped_newlines(s);
            sanitize_multiline_text(&unescaped, MAX_FLOW_SUBLABEL_LEN)
        })
        .or_else(|| {
            obj.get("sub").and_then(Value::as_str).and_then(|s| {
                let unescaped = unescape_double_escaped_newlines(s);
                sanitize_multiline_text(&unescaped, MAX_FLOW_SUBLABEL_LEN)
            })
        });
    let shape =
        obj.get("shape")
            .and_then(Value::as_str)
            .map(|s| match normalize_flow_shape(Some(s)) {
                "ellipse" => RichFlowNodeShape::Ellipse,
                "diamond" => RichFlowNodeShape::Diamond,
                _ => RichFlowNodeShape::Rect,
            });
    let color = obj
        .get("color")
        .and_then(Value::as_str)
        .map(|s| parse_sketch_color(Some(s)));
    let state = obj.get("state").and_then(Value::as_str).and_then(|s| {
        match normalize_flow_state(Some(s)) {
            Some("todo") => Some(RichFlowNodeState::Todo),
            Some("doing") => Some(RichFlowNodeState::Doing),
            Some("done") => Some(RichFlowNodeState::Done),
            Some("failed") => Some(RichFlowNodeState::Failed),
            Some("dim") => Some(RichFlowNodeState::Dim),
            _ => None,
        }
    });
    let tone = parse_opt_tone_val(obj.get("tone"));
    let group = obj
        .get("group")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_ID_LEN));
    let target_tab = obj
        .get("targetTab")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_ID_LEN));
    Ok(Some(RichFlowNode {
        id,
        label,
        sublabel,
        shape,
        color,
        state,
        tone,
        group,
        target_tab,
    }))
}

impl<'de> Deserialize<'de> for RichFlowNode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let mut seen = HashSet::new();
        parse_flow_node(&val, 0, &mut seen)?
            .ok_or_else(|| de::Error::custom("flow node has empty id"))
    }
}

fn parse_flow_edge<E: de::Error>(raw: &Value, idx: usize) -> Result<Option<RichFlowEdge>, E> {
    let obj = raw
        .as_object()
        .ok_or_else(|| de::Error::custom(format!("flow.edges[{idx}] must be a JSON object")))?;
    let Some(from) = obj
        .get("from")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_ID_LEN))
    else {
        return Ok(None);
    };
    let Some(to) = obj
        .get("to")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_ID_LEN))
    else {
        return Ok(None);
    };
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_ID_LEN));
    let label = obj
        .get("label")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_LABEL_LEN));
    let dashed = (obj.get("dashed").and_then(Value::as_bool) == Some(true)).then_some(true);
    let tone = parse_opt_tone_val(obj.get("tone"));
    let color = obj
        .get("color")
        .and_then(Value::as_str)
        .map(|s| parse_sketch_color(Some(s)));
    Ok(Some(RichFlowEdge {
        id,
        from,
        to,
        label,
        dashed,
        tone,
        color,
    }))
}

impl<'de> Deserialize<'de> for RichFlowEdge {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        parse_flow_edge(&val, 0)?
            .ok_or_else(|| de::Error::custom("flow edge missing 'from' or 'to'"))
    }
}

impl<'de> Deserialize<'de> for RichFlowBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("flow block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "flow")?;
        let label = obj
            .get("label")
            .or_else(|| obj.get("title"))
            .and_then(Value::as_str)
            .and_then(|s| sanitize_single_line_str(s, MAX_FLOW_LABEL_LEN));
        let direction = match normalize_flow_direction(obj.get("direction").and_then(Value::as_str))
        {
            "TB" => RichFlowDirection::Tb,
            _ => RichFlowDirection::Lr,
        };
        let style = obj
            .get("style")
            .and_then(Value::as_str)
            .map(|s| match normalize_sketch_style(Some(s)) {
                "hand" => RichSketchStyle::Hand,
                _ => RichSketchStyle::Clean,
            });

        let groups = match obj.get("groups").filter(|v| !v.is_null()) {
            None => None,
            Some(raw_groups) => {
                let arr = raw_groups
                    .as_array()
                    .ok_or_else(|| de::Error::custom("flow 'groups' must be an array"))?;
                let mut norm_groups = Vec::with_capacity(arr.len().min(MAX_FLOW_GROUPS));
                let mut seen_group_ids = HashSet::new();
                for (idx, g) in arr.iter().take(MAX_FLOW_GROUPS).enumerate() {
                    let clean_g = parse_flow_group(g, idx)?;
                    if seen_group_ids.insert(clean_g.id.clone()) {
                        norm_groups.push(clean_g);
                    }
                }
                Some(norm_groups)
            }
        };

        let nodes = match obj.get("nodes") {
            None | Some(Value::Null) => Vec::new(),
            Some(raw_nodes) => {
                let arr = raw_nodes
                    .as_array()
                    .ok_or_else(|| de::Error::custom("flow 'nodes' must be an array"))?;
                let mut seen_node_ids = HashSet::new();
                let mut out = Vec::with_capacity(arr.len().min(MAX_FLOW_NODES));
                for (idx, n) in arr.iter().take(MAX_FLOW_NODES).enumerate() {
                    if let Some(clean_n) = parse_flow_node(n, idx, &mut seen_node_ids)? {
                        out.push(clean_n);
                    }
                }
                out
            }
        };

        let edges = match obj.get("edges") {
            None | Some(Value::Null) => Vec::new(),
            Some(raw_edges) => {
                let arr = raw_edges
                    .as_array()
                    .ok_or_else(|| de::Error::custom("flow 'edges' must be an array"))?;
                let mut out = Vec::with_capacity(arr.len().min(MAX_FLOW_EDGES));
                for (idx, e) in arr.iter().take(MAX_FLOW_EDGES).enumerate() {
                    if let Some(clean_e) = parse_flow_edge(e, idx)? {
                        out.push(clean_e);
                    }
                }
                out
            }
        };

        Ok(RichFlowBlock {
            id,
            faded,
            label,
            style,
            direction,
            groups,
            nodes,
            edges,
        })
    }
}

fn normalize_point(raw: &Value) -> Option<RichSketchPoint> {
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

fn parse_sketch_shape<E: de::Error>(raw: &Value, idx: usize) -> Result<RichSketchShape, E> {
    let obj = raw
        .as_object()
        .ok_or_else(|| de::Error::custom(format!("sketch.shapes[{idx}] must be a JSON object")))?;
    let raw_kind = obj
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| de::Error::custom(format!("sketch.shapes[{idx}] missing string 'kind'")))?;
    let kind = match raw_kind.as_str() {
        "rect" => RichSketchShapeKind::Rect,
        "ellipse" => RichSketchShapeKind::Ellipse,
        "line" => RichSketchShapeKind::Line,
        "arrow" => RichSketchShapeKind::Arrow,
        "text" => RichSketchShapeKind::Text,
        "polygon" => RichSketchShapeKind::Polygon,
        "curve" => RichSketchShapeKind::Curve,
        _ => {
            return Err(de::Error::custom(format!(
                "sketch.shapes[{idx}] has unsupported kind '{raw_kind}' (allowed: {})",
                SKETCH_SHAPE_KINDS.join(", ")
            )))
        }
    };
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
    let x = obj
        .get("x")
        .and_then(|v| clamp_finite_f64(v, MIN_SKETCH_COORD, MAX_SKETCH_COORD));
    let y = obj
        .get("y")
        .and_then(|v| clamp_finite_f64(v, MIN_SKETCH_COORD, MAX_SKETCH_COORD));
    let w = obj
        .get("w")
        .and_then(|v| clamp_finite_f64(v, 0.0, MAX_SKETCH_DIM))
        .or_else(|| {
            obj.get("width")
                .and_then(|v| clamp_finite_f64(v, 0.0, MAX_SKETCH_DIM))
        });
    let h = obj
        .get("h")
        .and_then(|v| clamp_finite_f64(v, 0.0, MAX_SKETCH_DIM))
        .or_else(|| {
            obj.get("height")
                .and_then(|v| clamp_finite_f64(v, 0.0, MAX_SKETCH_DIM))
        });
    let points = obj.get("points").and_then(Value::as_array).and_then(|arr| {
        let pts: Vec<RichSketchPoint> = arr
            .iter()
            .take(MAX_SKETCH_POINTS_PER_SHAPE)
            .filter_map(normalize_point)
            .collect();
        (!pts.is_empty()).then_some(pts)
    });
    let from = obj
        .get("from")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_SKETCH_ID_LEN));
    let to = obj
        .get("to")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_SKETCH_ID_LEN));
    let group = obj
        .get("group")
        .and_then(Value::as_str)
        .and_then(|s| sanitize_single_line_str(s, MAX_SKETCH_ID_LEN));
    let columns = parse_opt_u32_clamped(obj.get("columns"), 1, 2);
    let text = obj
        .get("text")
        .and_then(Value::as_str)
        .and_then(|s| {
            let unescaped = unescape_double_escaped_newlines(s);
            sanitize_multiline_text(&unescaped, MAX_SKETCH_TEXT_LEN)
        })
        .or_else(|| {
            obj.get("content").and_then(Value::as_str).and_then(|s| {
                let unescaped = unescape_double_escaped_newlines(s);
                sanitize_multiline_text(&unescaped, MAX_SKETCH_TEXT_LEN)
            })
        });
    let label = obj.get("label").and_then(Value::as_str).and_then(|s| {
        let unescaped = unescape_double_escaped_newlines(s);
        sanitize_multiline_text(&unescaped, MAX_SKETCH_LABEL_LEN)
    });
    let size = obj
        .get("size")
        .and_then(|v| clamp_finite_f64(v, MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE));
    let align = obj.get("align").and_then(Value::as_str).map(|raw_align| {
        let default_align = if kind == RichSketchShapeKind::Text
            || (kind == RichSketchShapeKind::Rect && label.is_some() && text.is_some())
        {
            "left"
        } else {
            "center"
        };
        match normalize_sketch_align(Some(raw_align), default_align) {
            "left" => RichSketchAlign::Left,
            "right" => RichSketchAlign::Right,
            _ => RichSketchAlign::Center,
        }
    });
    let color = parse_sketch_color(obj.get("color").and_then(Value::as_str));
    let fill = (obj.get("fill").and_then(Value::as_bool) == Some(true)).then_some(true);
    let dashed = (obj.get("dashed").and_then(Value::as_bool) == Some(true)).then_some(true);

    Ok(RichSketchShape {
        id,
        kind,
        x,
        y,
        w,
        h,
        points,
        from,
        to,
        group,
        columns,
        text,
        label,
        size,
        align,
        color,
        fill,
        dashed,
    })
}

impl<'de> Deserialize<'de> for RichSketchShape {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        parse_sketch_shape(&val, 0)
    }
}

fn should_auto_stack_sketch_shapes(shapes: &[RichSketchShape]) -> bool {
    let mut has_spatial = false;
    for shape in shapes {
        if matches!(
            shape.kind,
            RichSketchShapeKind::Arrow | RichSketchShapeKind::Line | RichSketchShapeKind::Curve
        ) {
            continue;
        }
        has_spatial = true;
        let has_coords = shape.x.is_some()
            || shape.y.is_some()
            || shape.points.as_ref().is_some_and(|pts| !pts.is_empty());
        if has_coords {
            return false;
        }
    }
    has_spatial
}

impl<'de> Deserialize<'de> for RichSketchBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("sketch block must be a JSON object"))?;
        let id = non_empty_trimmed_str(obj.get("id"));
        let faded = parse_opt_bool_field(obj, "faded", "sketch")?;
        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .and_then(|s| sanitize_single_line_str(s, MAX_SKETCH_TITLE_LEN));
        let subtitle = obj
            .get("subtitle")
            .and_then(Value::as_str)
            .and_then(|s| sanitize_single_line_str(s, MAX_SKETCH_SUBTITLE_LEN));
        let raw_shapes = obj
            .get("shapes")
            .and_then(Value::as_array)
            .ok_or_else(|| de::Error::custom("sketch block missing required 'shapes' array"))?;
        let mut shapes = Vec::with_capacity(raw_shapes.len().min(MAX_SKETCH_SHAPES));
        for (idx, raw_shape) in raw_shapes.iter().take(MAX_SKETCH_SHAPES).enumerate() {
            shapes.push(parse_sketch_shape(raw_shape, idx)?);
        }
        let auto_stack = should_auto_stack_sketch_shapes(&shapes);
        let layout = match normalize_sketch_layout(obj.get("layout").and_then(Value::as_str)) {
            "stack" => RichSketchLayout::Stack,
            _ if auto_stack => RichSketchLayout::Stack,
            _ => RichSketchLayout::Free,
        };
        let columns = parse_opt_u32_clamped(obj.get("columns"), 1, 2);
        let width = match obj.get("width") {
            None | Some(Value::Null) => None,
            Some(raw_w) => Some(
                clamp_finite_f64(raw_w, MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH)
                    .unwrap_or(DEFAULT_SKETCH_WIDTH),
            ),
        };
        let max_h = if layout == RichSketchLayout::Stack {
            MAX_SKETCH_DIM
        } else {
            MAX_SKETCH_HEIGHT
        };
        let height = match obj.get("height") {
            None | Some(Value::Null) => None,
            Some(raw_h) => match clamp_finite_f64(raw_h, MIN_SKETCH_HEIGHT, max_h) {
                Some(clamped) => Some(clamped),
                None if layout == RichSketchLayout::Free => Some(DEFAULT_SKETCH_HEIGHT),
                None => None,
            },
        };
        let style = match normalize_sketch_style(obj.get("style").and_then(Value::as_str)) {
            "hand" => RichSketchStyle::Hand,
            _ => RichSketchStyle::Clean,
        };
        Ok(RichSketchBlock {
            id,
            faded,
            title,
            subtitle,
            width,
            height,
            style,
            layout,
            columns,
            shapes,
        })
    }
}

#[derive(Serialize)]
struct TaggedRichBlock<'a, T> {
    #[serde(rename = "type")]
    block_type: &'static str,
    #[serde(flatten)]
    body: &'a T,
}

impl Serialize for RichBlock {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Kpi(b) => TaggedRichBlock {
                block_type: "kpi",
                body: b,
            }
            .serialize(serializer),
            Self::Progress(b) => TaggedRichBlock {
                block_type: "progress",
                body: b,
            }
            .serialize(serializer),
            Self::Sparkline(b) => TaggedRichBlock {
                block_type: "sparkline",
                body: b,
            }
            .serialize(serializer),
            Self::BarChart(b) => TaggedRichBlock {
                block_type: "bar_chart",
                body: b,
            }
            .serialize(serializer),
            Self::StatusGrid(b) => TaggedRichBlock {
                block_type: "status_grid",
                body: b,
            }
            .serialize(serializer),
            Self::Table(b) => TaggedRichBlock {
                block_type: "table",
                body: b,
            }
            .serialize(serializer),
            Self::Checklist(b) => TaggedRichBlock {
                block_type: "checklist",
                body: b,
            }
            .serialize(serializer),
            Self::Timeline(b) => TaggedRichBlock {
                block_type: "timeline",
                body: b,
            }
            .serialize(serializer),
            Self::Log(b) => TaggedRichBlock {
                block_type: "log",
                body: b,
            }
            .serialize(serializer),
            Self::Callout(b) => TaggedRichBlock {
                block_type: "callout",
                body: b,
            }
            .serialize(serializer),
            Self::Flow(b) => TaggedRichBlock {
                block_type: "flow",
                body: b,
            }
            .serialize(serializer),
            Self::Sketch(b) => TaggedRichBlock {
                block_type: "sketch",
                body: b,
            }
            .serialize(serializer),
            Self::MediaCompare(b) => TaggedRichBlock {
                block_type: "media_compare",
                body: b,
            }
            .serialize(serializer),
            Self::Image(b) => TaggedRichBlock {
                block_type: "image",
                body: b,
            }
            .serialize(serializer),
            Self::Markdown(b) => TaggedRichBlock {
                block_type: "markdown",
                body: b,
            }
            .serialize(serializer),
            Self::Row(b) => TaggedRichBlock {
                block_type: "row",
                body: b,
            }
            .serialize(serializer),
            Self::Grid(b) => TaggedRichBlock {
                block_type: "grid",
                body: b,
            }
            .serialize(serializer),
            Self::Tabs(b) => TaggedRichBlock {
                block_type: "tabs",
                body: b,
            }
            .serialize(serializer),
            Self::Unknown { raw } => raw.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for RichBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let val = Value::deserialize(deserializer)?;
        let obj = val
            .as_object()
            .ok_or_else(|| de::Error::custom("rich block must be a JSON object"))?;
        let raw_type = obj
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| de::Error::custom("rich block missing non-empty 'type' string"))?;
        let _ = parse_opt_bool_field(obj, "faded", "rich block")?;

        let Some(kind) = RichBlockKind::parse_alias(raw_type) else {
            return Ok(RichBlock::Unknown { raw: val });
        };

        let block = match kind {
            RichBlockKind::Kpi => {
                RichBlock::Kpi(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Progress => {
                RichBlock::Progress(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Sparkline => {
                RichBlock::Sparkline(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::BarChart => {
                RichBlock::BarChart(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::StatusGrid => {
                RichBlock::StatusGrid(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Table => {
                RichBlock::Table(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Checklist => {
                RichBlock::Checklist(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Timeline => {
                RichBlock::Timeline(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Log => {
                RichBlock::Log(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Callout => {
                RichBlock::Callout(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Flow => {
                RichBlock::Flow(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Sketch => {
                RichBlock::Sketch(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::MediaCompare => {
                RichBlock::MediaCompare(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Image => {
                RichBlock::Image(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Markdown => {
                RichBlock::Markdown(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Row => {
                RichBlock::Row(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Grid => {
                RichBlock::Grid(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
            RichBlockKind::Tabs => {
                RichBlock::Tabs(serde_json::from_value(val).map_err(de::Error::custom)?)
            }
        };
        Ok(block)
    }
}

fn tagged_variant_schema(tag: &str, inner: Schema) -> Schema {
    let mut tag_props = schemars::Map::new();
    tag_props.insert(
        "type".to_string(),
        Schema::Object(SchemaObject {
            instance_type: Some(InstanceType::String.into()),
            enum_values: Some(vec![Value::String(tag.to_string())]),
            ..Default::default()
        }),
    );
    let mut tag_required = schemars::Set::new();
    tag_required.insert("type".to_string());
    let tag_schema = Schema::Object(SchemaObject {
        instance_type: Some(InstanceType::Object.into()),
        object: Some(Box::new(ObjectValidation {
            properties: tag_props,
            required: tag_required,
            ..Default::default()
        })),
        ..Default::default()
    });
    Schema::Object(SchemaObject {
        subschemas: Some(Box::new(SubschemaValidation {
            all_of: Some(vec![tag_schema, inner]),
            ..Default::default()
        })),
        ..Default::default()
    })
}

impl JsonSchema for RichBlock {
    fn schema_name() -> String {
        "RichBlock".to_string()
    }

    fn json_schema(gen: &mut schemars::gen::SchemaGenerator) -> Schema {
        let mut unknown_props = schemars::Map::new();
        unknown_props.insert(
            "type".to_string(),
            Schema::Object(SchemaObject {
                instance_type: Some(InstanceType::String.into()),
                ..Default::default()
            }),
        );
        let mut unknown_required = schemars::Set::new();
        unknown_required.insert("type".to_string());
        let unknown_schema = Schema::Object(SchemaObject {
            instance_type: Some(InstanceType::Object.into()),
            object: Some(Box::new(ObjectValidation {
                properties: unknown_props,
                required: unknown_required,
                additional_properties: Some(Box::new(Schema::Bool(true))),
                ..Default::default()
            })),
            ..Default::default()
        });

        let variants = vec![
            tagged_variant_schema("kpi", gen.subschema_for::<RichKpiBlock>()),
            tagged_variant_schema("progress", gen.subschema_for::<RichProgressBlock>()),
            tagged_variant_schema("sparkline", gen.subschema_for::<RichSparklineBlock>()),
            tagged_variant_schema("bar_chart", gen.subschema_for::<RichBarChartBlock>()),
            tagged_variant_schema("status_grid", gen.subschema_for::<RichStatusGridBlock>()),
            tagged_variant_schema("table", gen.subschema_for::<RichTableBlock>()),
            tagged_variant_schema("checklist", gen.subschema_for::<RichChecklistBlock>()),
            tagged_variant_schema("timeline", gen.subschema_for::<RichTimelineBlock>()),
            tagged_variant_schema("log", gen.subschema_for::<RichLogBlock>()),
            tagged_variant_schema("callout", gen.subschema_for::<RichCalloutBlock>()),
            tagged_variant_schema("flow", gen.subschema_for::<RichFlowBlock>()),
            tagged_variant_schema("sketch", gen.subschema_for::<RichSketchBlock>()),
            tagged_variant_schema(
                "media_compare",
                gen.subschema_for::<RichMediaCompareBlock>(),
            ),
            tagged_variant_schema("image", gen.subschema_for::<RichImageBlock>()),
            tagged_variant_schema("markdown", gen.subschema_for::<RichMarkdownBlock>()),
            tagged_variant_schema("row", gen.subschema_for::<RichRowBlock>()),
            tagged_variant_schema("grid", gen.subschema_for::<RichGridBlock>()),
            tagged_variant_schema("tabs", gen.subschema_for::<RichTabsBlock>()),
            unknown_schema,
        ];

        Schema::Object(SchemaObject {
            subschemas: Some(Box::new(SubschemaValidation {
                one_of: Some(variants),
                ..Default::default()
            })),
            ..Default::default()
        })
    }
}
