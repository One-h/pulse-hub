use super::{
    DEFAULT_SKETCH_HEIGHT, DEFAULT_SKETCH_WIDTH, MAX_SKETCH_FONT_SIZE, MAX_SKETCH_HEIGHT,
    MAX_SKETCH_WIDTH, MIN_SKETCH_FONT_SIZE, MIN_SKETCH_HEIGHT, MIN_SKETCH_WIDTH,
};
use serde_json::Value;

pub const MAX_SKETCH_LAYOUT_WARNINGS: usize = 24;
const ELLIPSE_SAFE_TEXT_WIDTH_FACTOR: f64 = 0.7;

#[derive(Debug, Clone)]
struct AuditShapeBox {
    id: String,
    kind: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    size: f64,
    text: Option<String>,
    label: Option<String>,
    is_closed: bool,
}

fn is_cjk_or_fullwidth(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x2e80..=0x2eff
            | 0x3000..=0x303f
            | 0x3040..=0x30ff
            | 0x3400..=0x4dbf
            | 0x4e00..=0x9fff
            | 0xac00..=0xd7af
            | 0xf900..=0xfaff
            | 0xff00..=0xffef
    )
}

fn estimate_char_width(ch: char, font_size: f64) -> f64 {
    if ch == ' ' {
        return font_size * 0.28;
    }
    if is_cjk_or_fullwidth(ch) {
        return font_size * 1.0;
    }
    if matches!(ch, 'M' | 'W' | '@' | '%' | '&') {
        return font_size * 0.74;
    }
    if ch.is_ascii_uppercase() {
        return font_size * 0.64;
    }
    if matches!(
        ch,
        'i' | 'l'
            | 't'
            | 'f'
            | 'j'
            | '1'
            | '.'
            | ','
            | ':'
            | ';'
            | '!'
            | '|'
            | '/'
            | '-'
            | '\''
            | '`'
            | '('
            | ')'
            | '['
            | ']'
            | '{'
            | '}'
    ) {
        return font_size * 0.34;
    }
    font_size * 0.56
}

fn measure_estimated_width(text: &str, font_size: f64) -> f64 {
    text.chars()
        .map(|ch| estimate_char_width(ch, font_size))
        .sum()
}

fn is_ascii_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | '/' | ':' | '@' | '+' | '-')
}

fn is_trailing_punct(token: &str) -> bool {
    let mut chars = token.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    chars.next().is_none()
        && matches!(
            first,
            '，' | '。'
                | '、'
                | '！'
                | '？'
                | '：'
                | '；'
                | '」'
                | '』'
                | '】'
                | '）'
                | ')'
                | ','
                | '.'
                | '!'
                | '?'
                | ':'
                | ';'
        )
}

fn tokenize_mixed_paragraph(paragraph: &str) -> Vec<String> {
    let chars: Vec<char> = paragraph.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if ch == ' ' || ch == '\t' {
            while i < chars.len() && (chars[i] == ' ' || chars[i] == '\t') {
                i += 1;
            }
            tokens.push(" ".to_string());
            continue;
        }
        if is_ascii_word_char(ch) {
            let start = i;
            i += 1;
            while i < chars.len() && is_ascii_word_char(chars[i]) {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
            continue;
        }
        tokens.push(ch.to_string());
        i += 1;
    }
    tokens
}

pub fn wrap_sketch_text(text: &str, max_width: f64, font_size: f64) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let safe_max_w = max_width.max(font_size * 1.2);
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();

    for para in normalized.split('\n') {
        let trimmed = para.trim();
        if trimmed.is_empty() {
            if !lines.is_empty() {
                lines.push(String::new());
            }
            continue;
        }

        let tokens = tokenize_mixed_paragraph(trimmed);
        let mut current_line = String::new();
        let mut current_w = 0.0;

        for token in tokens {
            if token == " " {
                if current_line.is_empty() {
                    continue;
                }
                let space_w = estimate_char_width(' ', font_size);
                if current_w + space_w <= safe_max_w {
                    current_line.push(' ');
                    current_w += space_w;
                } else {
                    lines.push(current_line.trim_end().to_string());
                    current_line.clear();
                    current_w = 0.0;
                }
                continue;
            }

            let token_w = measure_estimated_width(&token, font_size);
            if !current_line.is_empty() && current_w + token_w <= safe_max_w {
                current_line.push_str(&token);
                current_w += token_w;
                continue;
            }

            if !current_line.is_empty()
                && is_trailing_punct(&token)
                && current_w + token_w <= safe_max_w + font_size * 0.4
            {
                current_line.push_str(&token);
                current_w += token_w;
                continue;
            }

            if !current_line.is_empty() {
                lines.push(current_line.trim_end().to_string());
                current_line.clear();
                current_w = 0.0;
            }

            if token_w <= safe_max_w {
                current_line = token;
                current_w = token_w;
            } else {
                for ch in token.chars() {
                    let ch_w = estimate_char_width(ch, font_size);
                    if !current_line.is_empty() && current_w + ch_w > safe_max_w {
                        lines.push(current_line.clone());
                        current_line.clear();
                        current_line.push(ch);
                        current_w = ch_w;
                    } else {
                        current_line.push(ch);
                        current_w += ch_w;
                    }
                }
            }
        }

        if !current_line.trim_end().is_empty() {
            lines.push(current_line.trim_end().to_string());
        }
    }

    lines
}

fn natural_max_line_width(text: Option<&str>, font_size: f64) -> f64 {
    let Some(t) = text else {
        return 0.0;
    };
    t.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(|line| measure_estimated_width(line.trim(), font_size))
        .fold(0.0_f64, f64::max)
}

struct AutoClosedDimsInput<'a> {
    kind: &'a str,
    x: f64,
    canvas_w: f64,
    size: f64,
    text: Option<&'a str>,
    label: Option<&'a str>,
    raw_w: Option<f64>,
    raw_h: Option<f64>,
}

fn estimate_auto_closed_dims(input: AutoClosedDimsInput<'_>) -> (f64, f64) {
    let AutoClosedDimsInput {
        kind,
        x,
        canvas_w,
        size,
        text,
        label,
        raw_w,
        raw_h,
    } = input;
    let is_ellipse = kind == "ellipse";
    let has_both = label.is_some() && text.is_some();
    let body_text = text.or(label);
    let label_font = (size - 1.0).clamp(10.0, 12.0);

    let w = if let Some(explicit_w) = raw_w {
        explicit_w.max(8.0)
    } else if body_text.is_none() && label.is_none() {
        140.0
    } else {
        let body_nat = natural_max_line_width(body_text, size);
        let label_nat = if has_both {
            natural_max_line_width(label, label_font)
        } else {
            0.0
        };
        let max_nat = body_nat.max(label_nat);
        let avail_canvas_w = (canvas_w - x.max(0.0) - 16.0).max(180.0);
        let max_auto_w = avail_canvas_w.min(280.0);
        let min_auto_w = if is_ellipse {
            max_auto_w.min(160.0)
        } else {
            140.0
        };
        let nat_box_w = if is_ellipse {
            ((max_nat + 12.0) / ELLIPSE_SAFE_TEXT_WIDTH_FACTOR).ceil()
        } else {
            (max_nat + 24.0).ceil()
        };
        nat_box_w.clamp(min_auto_w, max_auto_w)
    };

    let h = if let Some(explicit_h) = raw_h {
        explicit_h.max(8.0)
    } else if body_text.is_none() && label.is_none() {
        64.0
    } else {
        let safe_text_w = if is_ellipse {
            (w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR).max(24.0)
        } else {
            (w - 24.0).max(24.0)
        };
        let label_avail_w = if is_ellipse {
            (w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR).max(24.0)
        } else {
            (w - 20.0).max(24.0)
        };
        let label_lines = if has_both {
            label
                .map(|l| wrap_sketch_text(l, label_avail_w, label_font))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let body_lines = body_text
            .map(|b| wrap_sketch_text(b, safe_text_w, size))
            .unwrap_or_default();
        let label_h = if label_lines.is_empty() {
            0.0
        } else {
            label_lines.len() as f64 * (label_font * 1.3).round() + 6.0
        };
        let body_h = body_lines.len() as f64 * (size * 1.38).round();
        let content_h = label_h + body_h;
        let raw_auto_h = if is_ellipse {
            (content_h + 28.0).max(content_h / 0.72).ceil()
        } else {
            (content_h + 18.0).ceil()
        };
        raw_auto_h.max(64.0)
    };

    (w, h)
}

fn parse_points_bbox(shape: &serde_json::Map<String, Value>) -> Option<(f64, f64, f64, f64)> {
    let pts = shape.get("points").and_then(Value::as_array)?;
    if pts.is_empty() {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut count = 0usize;
    for pt in pts {
        let (px, py) = if let Some(arr) = pt.as_array() {
            if arr.len() < 2 {
                continue;
            }
            let (Some(x), Some(y)) = (arr[0].as_f64(), arr[1].as_f64()) else {
                continue;
            };
            (x, y)
        } else if let Some(obj) = pt.as_object() {
            let (Some(x), Some(y)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
            ) else {
                continue;
            };
            (x, y)
        } else {
            continue;
        };
        if !px.is_finite() || !py.is_finite() {
            continue;
        }
        min_x = min_x.min(px);
        min_y = min_y.min(py);
        max_x = max_x.max(px);
        max_y = max_y.max(py);
        count += 1;
    }
    if count == 0 {
        return None;
    }
    Some((
        min_x,
        min_y,
        (max_x - min_x).max(8.0),
        (max_y - min_y).max(8.0),
    ))
}

fn read_dim(shape: &serde_json::Map<String, Value>, primary: &str, alias: &str) -> Option<f64> {
    shape
        .get(primary)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .or_else(|| {
            shape
                .get(alias)
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        })
}

fn strictly_inside(inner: &AuditShapeBox, outer: &AuditShapeBox) -> bool {
    let inner_area = inner.w * inner.h;
    let outer_area = outer.w * outer.h;
    if outer_area <= inner_area * 1.05 {
        return false;
    }
    inner.x >= outer.x - 1.0
        && inner.y >= outer.y - 1.0
        && inner.x + inner.w <= outer.x + outer.w + 1.0
        && inner.y + inner.h <= outer.y + outer.h + 1.0
}

fn push_warning(warnings: &mut Vec<String>, msg: String) {
    if warnings.len() < MAX_SKETCH_LAYOUT_WARNINGS {
        warnings.push(msg);
    }
}

/// Audit a normalized (or raw) `type: "sketch"` block for geometry defects without blocking writes:
/// - Missing `w`/`h` on free-layout closed boxes (`rect`/`ellipse`)
/// - Non-parent-child sibling box overlaps (`!inside(a, b) && !inside(b, a) && overlaps(a, b)`)
/// - Text overflow beyond safe writing area (`rect: 1.0x`, `ellipse: 0.7x`)
/// - Shapes extending outside `[0..width, 0..height]` canvas bounds
pub fn audit_sketch_block(block: &Value) -> Vec<String> {
    let mut warnings = Vec::new();
    let Some(obj) = block.as_object() else {
        return warnings;
    };
    if obj
        .get("layout")
        .and_then(Value::as_str)
        .is_some_and(|l| l.trim().eq_ignore_ascii_case("stack"))
    {
        return warnings;
    }
    let canvas_w = obj
        .get("width")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(DEFAULT_SKETCH_WIDTH)
        .clamp(MIN_SKETCH_WIDTH, MAX_SKETCH_WIDTH);
    let canvas_h = obj
        .get("height")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(DEFAULT_SKETCH_HEIGHT)
        .clamp(MIN_SKETCH_HEIGHT, MAX_SKETCH_HEIGHT);

    let Some(raw_shapes) = obj.get("shapes").and_then(Value::as_array) else {
        return warnings;
    };

    let mut boxes: Vec<AuditShapeBox> = Vec::with_capacity(raw_shapes.len());

    for (idx, raw_shape) in raw_shapes.iter().enumerate() {
        let Some(s) = raw_shape.as_object() else {
            continue;
        };
        let kind = s
            .get("kind")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if kind.is_empty() {
            continue;
        }
        let id = s
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("shape-{idx}"));

        let size = s
            .get("size")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(13.0)
            .clamp(MIN_SKETCH_FONT_SIZE, MAX_SKETCH_FONT_SIZE);
        let text = s
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| s.get("content").and_then(Value::as_str))
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToString::to_string);
        let label = s
            .get("label")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToString::to_string);

        let is_closed = matches!(kind.as_str(), "rect" | "ellipse" | "polygon");

        if matches!(kind.as_str(), "line" | "arrow" | "curve" | "polygon") {
            if let Some((px, py, pw, ph)) = parse_points_bbox(s) {
                boxes.push(AuditShapeBox {
                    id,
                    kind,
                    x: px,
                    y: py,
                    w: pw,
                    h: ph,
                    size,
                    text,
                    label,
                    is_closed,
                });
                continue;
            }
            if matches!(kind.as_str(), "line" | "arrow")
                && (s.get("from").and_then(Value::as_str).is_some()
                    || s.get("to").and_then(Value::as_str).is_some())
            {
                // Connected line/arrow endpoints snap to referenced shape boxes.
                continue;
            }
        }

        let x = s
            .get("x")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(16.0);
        let y = s
            .get("y")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(16.0);
        let raw_w = read_dim(s, "w", "width");
        let raw_h = read_dim(s, "h", "height");

        if matches!(kind.as_str(), "rect" | "ellipse") {
            let (eff_w, eff_h) = estimate_auto_closed_dims(AutoClosedDimsInput {
                kind: &kind,
                x,
                canvas_w,
                size,
                text: text.as_deref(),
                label: label.as_deref(),
                raw_w,
                raw_h,
            });
            match (raw_w.is_none(), raw_h.is_none()) {
                (true, true) => push_warning(
                    &mut warnings,
                    format!(
                        "sketch shape '{id}' ({kind}) is missing 'w' and 'h'; auto-sized fallback ({eff_w:.0}x{eff_h:.0}) applied — provide explicit w/h."
                    ),
                ),
                (true, false) => push_warning(
                    &mut warnings,
                    format!(
                        "sketch shape '{id}' ({kind}) is missing 'w'; auto-sized fallback (w={eff_w:.0}) applied — provide explicit w."
                    ),
                ),
                (false, true) => push_warning(
                    &mut warnings,
                    format!(
                        "sketch shape '{id}' ({kind}) is missing 'h'; auto-sized fallback (h={eff_h:.0}) applied — provide explicit h."
                    ),
                ),
                (false, false) => {}
            }
            boxes.push(AuditShapeBox {
                id,
                kind,
                x,
                y,
                w: eff_w,
                h: eff_h,
                size,
                text,
                label,
                is_closed: true,
            });
        } else if kind == "text" {
            let w = raw_w
                .unwrap_or_else(|| (canvas_w - x - 16.0).max(80.0))
                .max(40.0);
            let body = text.as_deref().or(label.as_deref()).unwrap_or("");
            let line_count = if body.is_empty() {
                1
            } else {
                wrap_sketch_text(body, w, size).len().max(1)
            };
            let h = raw_h.unwrap_or_else(|| (line_count as f64) * (size * 1.38).round());
            boxes.push(AuditShapeBox {
                id,
                kind,
                x,
                y,
                w,
                h,
                size,
                text,
                label,
                is_closed: false,
            });
        } else {
            let w = raw_w.unwrap_or(80.0).max(8.0);
            let h = raw_h.unwrap_or(64.0).max(8.0);
            boxes.push(AuditShapeBox {
                id,
                kind,
                x,
                y,
                w,
                h,
                size,
                text,
                label,
                is_closed,
            });
        }
    }

    // 1. Bounds check against [0..canvas_w, 0..canvas_h]
    for b in &boxes {
        if b.x < -1.0 || b.y < -1.0 || b.x + b.w > canvas_w + 1.0 || b.y + b.h > canvas_h + 1.0 {
            push_warning(
                &mut warnings,
                format!(
                    "sketch shape '{}' ({}) exceeds canvas bounds [0..{:.0}, 0..{:.0}] (actual [{:.0}..{:.0}, {:.0}..{:.0}]).",
                    b.id,
                    b.kind,
                    canvas_w,
                    canvas_h,
                    b.x,
                    b.x + b.w,
                    b.y,
                    b.y + b.h
                ),
            );
        }
    }

    let mut overlap_warnings: Vec<String> = Vec::new();
    let mut severe_overlap_ids: Vec<String> = Vec::new();
    let mut severe_pair_count: usize = 0;

    // 2. Non-parent-child sibling overlap check on closed shapes
    let closed: Vec<&AuditShapeBox> = boxes.iter().filter(|b| b.is_closed).collect();
    for i in 0..closed.len() {
        for j in (i + 1)..closed.len() {
            let a = closed[i];
            let b = closed[j];
            if strictly_inside(a, b) || strictly_inside(b, a) {
                continue;
            }
            let intersect_w = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
            let intersect_h = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
            if intersect_w > 2.0 && intersect_h > 2.0 {
                let overlap_area = intersect_w * intersect_h;
                let min_area = (a.w * a.h).min(b.w * b.h).max(1.0);
                let overlap_ratio = (overlap_area / min_area).clamp(0.0, 1.0);
                let overlap_pct = (overlap_ratio * 100.0).round() as u32;

                let a_cx = a.x + a.w / 2.0;
                let a_cy = a.y + a.h / 2.0;
                let b_cx = b.x + b.w / 2.0;
                let b_cy = b.y + b.h / 2.0;
                let center_close = (a_cx - b_cx).abs() <= a.w.min(b.w) * 0.25
                    && (a_cy - b_cy).abs() <= a.h.min(b.h) * 0.25;
                let is_severe = overlap_ratio >= 0.40 || center_close;

                let down_x = b.x.ceil();
                let down_y = (a.y + a.h + 16.0).ceil();
                let right_x = (a.x + a.w + 20.0).ceil();
                let right_y = b.y.ceil();
                let dy = (down_y - b.y).max(0.0);
                let dx = (right_x - b.x).max(0.0);
                let (suggested_x, suggested_y) =
                    if right_x + b.w <= canvas_w && (a.x - b.x).abs() > 16.0 && dx < dy {
                        (right_x, right_y)
                    } else {
                        (down_x, down_y)
                    };

                if is_severe {
                    severe_pair_count += 1;
                    if !severe_overlap_ids.iter().any(|id| id == &a.id) {
                        severe_overlap_ids.push(a.id.clone());
                    }
                    if !severe_overlap_ids.iter().any(|id| id == &b.id) {
                        severe_overlap_ids.push(b.id.clone());
                    }
                }

                push_warning(
                    &mut overlap_warnings,
                    format!(
                        "sketch shapes '{}' and '{}' overlap ({:.0}x{:.0}px, {overlap_pct}% overlap); move '{}' to (suggestedX={:.0}, suggestedY={:.0}) [x>={:.0} or y>={:.0}].",
                        a.id,
                        b.id,
                        intersect_w,
                        intersect_h,
                        b.id,
                        suggested_x,
                        suggested_y,
                        right_x,
                        down_y
                    ),
                );
            }
        }
    }

    if severe_pair_count >= 1 && severe_overlap_ids.len() >= 2 {
        let mut prioritized = Vec::with_capacity(warnings.len() + overlap_warnings.len() + 1);
        prioritized.push(format!(
            "SEVERE SKETCH OVERLAP: {} sibling closed shapes ({}) are heavily stacked (overlap >= 40% or overlapping centers) — use type: \"flow\" (auto-topology without manual coordinates) or sketch(layout: \"stack\"), or apply the suggestedX/suggestedY coordinates below.",
            severe_overlap_ids.len(),
            severe_overlap_ids.join(", ")
        ));
        prioritized.extend(overlap_warnings);
        prioritized.extend(warnings);
        prioritized.truncate(MAX_SKETCH_LAYOUT_WARNINGS);
        warnings = prioritized;
    } else {
        for w in overlap_warnings {
            push_warning(&mut warnings, w);
        }
    }

    // 3. Text overflow check inside closed containers (rect: 1.0x, ellipse: 0.7x)
    for b in &closed {
        let is_ellipse = b.kind == "ellipse";
        let has_both = b.label.is_some() && b.text.is_some();
        let avail_w = if is_ellipse {
            (b.w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR).max(24.0)
        } else {
            (b.w - 24.0).max(24.0)
        };
        let line_h = (b.size * 1.38).round();

        let (total_h, max_line_w) = if has_both {
            let label = b.label.as_deref().unwrap_or("");
            let text = b.text.as_deref().unwrap_or("");
            let label_font = (b.size - 1.0).clamp(10.0, 12.0);
            let label_avail = if is_ellipse {
                (b.w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR).max(24.0)
            } else {
                (b.w - 20.0).max(24.0)
            };
            let label_lines = wrap_sketch_text(label, label_avail, label_font);
            let text_lines = wrap_sketch_text(text, avail_w, b.size);
            let top_offset = if is_ellipse {
                (b.h * 0.14).max(10.0)
            } else {
                8.0
            };
            let h_needed = top_offset
                + label_lines.len() as f64 * (label_font * 1.3).round()
                + 4.0
                + text_lines.len() as f64 * line_h
                + 8.0;
            let lw_label = label_lines
                .iter()
                .map(|l| measure_estimated_width(l, label_font))
                .fold(0.0_f64, f64::max);
            let lw_text = text_lines
                .iter()
                .map(|l| measure_estimated_width(l, b.size))
                .fold(0.0_f64, f64::max);
            (h_needed, lw_label.max(lw_text))
        } else if let Some(body) = b.text.as_deref().or(b.label.as_deref()) {
            let lines = wrap_sketch_text(body, avail_w, b.size);
            let h_needed = lines.len() as f64 * line_h + if is_ellipse { 12.0 } else { 14.0 };
            let lw = lines
                .iter()
                .map(|l| measure_estimated_width(l, b.size))
                .fold(0.0_f64, f64::max);
            (h_needed, lw)
        } else {
            continue;
        };

        let safe_h = if is_ellipse { b.h * 0.78 } else { b.h };
        let safe_w = if is_ellipse {
            b.w * ELLIPSE_SAFE_TEXT_WIDTH_FACTOR + 4.0
        } else {
            b.w - 8.0
        };

        if total_h > safe_h + 2.0 || max_line_w > safe_w {
            let rec_w = if is_ellipse {
                (max_line_w / ELLIPSE_SAFE_TEXT_WIDTH_FACTOR + 12.0).ceil()
            } else {
                (max_line_w + 24.0).ceil()
            }
            .max(b.w);
            let rec_h = if is_ellipse {
                (total_h / 0.72).ceil()
            } else {
                total_h.ceil()
            }
            .max(b.h);
            push_warning(
                &mut warnings,
                format!(
                    "sketch shape '{}' ({}) text overflows container ({:.0}x{:.0}); increase w>={:.0}, h>={:.0} or shorten text.",
                    b.id, b.kind, b.w, b.h, rec_w, rec_h
                ),
            );
        }
    }

    warnings
}

fn collect_sketch_warnings_recursive(block: &Value, depth: usize, out: &mut Vec<String>) {
    if depth >= 16 || out.len() >= MAX_SKETCH_LAYOUT_WARNINGS {
        return;
    }
    let Some(obj) = block.as_object() else {
        return;
    };
    if obj.get("type").and_then(Value::as_str) == Some("sketch") {
        for w in audit_sketch_block(block) {
            push_warning(out, w);
        }
        return;
    }
    for key in ["children", "blocks"] {
        if let Some(arr) = obj.get(key).and_then(Value::as_array) {
            for child in arr {
                collect_sketch_warnings_recursive(child, depth + 1, out);
            }
        }
    }
    if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
        for tab in tabs {
            if let Some(tab_blocks) = tab
                .as_object()
                .and_then(|t| t.get("blocks"))
                .and_then(Value::as_array)
            {
                for child in tab_blocks {
                    collect_sketch_warnings_recursive(child, depth + 1, out);
                }
            }
        }
    }
}

/// Collect `layoutWarnings` across all `sketch` blocks in a `blocks` tree (`row`/`grid`/`tabs`).
/// Severe overlap warnings are always pinned at the top so callers see them first.
pub fn collect_sketch_layout_warnings_in_blocks(blocks: &[Value]) -> Vec<String> {
    let mut warnings = Vec::new();
    for block in blocks {
        collect_sketch_warnings_recursive(block, 0, &mut warnings);
    }
    if warnings
        .iter()
        .any(|w| w.starts_with("SEVERE SKETCH OVERLAP"))
    {
        let mut severe = Vec::new();
        let mut other = Vec::new();
        for w in warnings {
            if w.starts_with("SEVERE SKETCH OVERLAP") {
                severe.push(w);
            } else {
                other.push(w);
            }
        }
        severe.extend(other);
        severe.truncate(MAX_SKETCH_LAYOUT_WARNINGS);
        return severe;
    }
    warnings
}
