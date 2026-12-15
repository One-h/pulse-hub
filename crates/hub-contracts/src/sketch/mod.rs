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

fn parse_hex_rgb(lower: &str) -> Option<(u8, u8, u8)> {
    let hex = lower.strip_prefix('#')?;
    let bytes = hex.as_bytes();
    match bytes.len() {
        3 => {
            if !bytes.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            let r = u8::from_str_radix(&hex[0..1], 16).ok()? * 17;
            let g = u8::from_str_radix(&hex[1..2], 16).ok()? * 17;
            let b = u8::from_str_radix(&hex[2..3], 16).ok()? * 17;
            Some((r, g, b))
        }
        6 => {
            if !bytes.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            Some((r, g, b))
        }
        _ => None,
    }
}

fn map_rgb_to_sketch_color(r: u8, g: u8, b: u8) -> &'static str {
    let max_u8 = r.max(g).max(b);
    let min_u8 = r.min(g).min(b);
    let rf = f64::from(r) / 255.0;
    let gf = f64::from(g) / 255.0;
    let bf = f64::from(b) / 255.0;
    let max_f = f64::from(max_u8) / 255.0;
    let min_f = f64::from(min_u8) / 255.0;
    let delta = max_f - min_f;
    let l = (max_f + min_f) / 2.0;

    if max_u8 == min_u8 {
        return if l <= 0.10 || l >= 0.88 {
            "default"
        } else {
            "gray"
        };
    }

    let denom = 1.0 - (2.0 * l - 1.0).abs();
    let s = if denom > 0.0 { delta / denom } else { 0.0 };
    if delta < 0.08 || s < 0.18 {
        return if l <= 0.10 || l >= 0.88 {
            "default"
        } else {
            "gray"
        };
    }

    let mut h = if max_u8 == r {
        60.0 * (((gf - bf) / delta) % 6.0)
    } else if max_u8 == g {
        60.0 * ((bf - rf) / delta + 2.0)
    } else {
        60.0 * ((rf - gf) / delta + 4.0)
    };
    if h < 0.0 {
        h += 360.0;
    }

    if !(15.0..340.0).contains(&h) {
        "red"
    } else if h < 40.0 {
        "orange"
    } else if h < 70.0 {
        "yellow"
    } else if h < 166.0 {
        "green"
    } else if h < 196.0 {
        "teal"
    } else if h < 248.0 {
        "blue"
    } else if h < 290.0 {
        "violet"
    } else {
        "pink"
    }
}

pub(crate) fn normalize_sketch_color(raw: Option<&str>) -> &'static str {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return "default";
    };
    let lower = val.to_ascii_lowercase();
    for allowed in SKETCH_COLORS {
        if *allowed == lower {
            return allowed;
        }
    }
    match lower.as_str() {
        "info" | "primary" | "active" | "sky" | "azure" => "blue",
        "success" | "ok" | "done" | "emerald" | "mint" => "green",
        "warning" | "warn" | "pending" | "amber" | "gold" => "orange",
        "danger" | "error" | "failed" | "critical" | "rose" | "crimson" => "red",
        "accent" | "purple" | "indigo" | "lavender" => "violet",
        "cyan" | "aqua" | "turquoise" => "teal",
        "magenta" | "fuchsia" => "pink",
        "muted" | "secondary" | "neutral" | "slate" | "zinc" => "gray",
        _ => parse_hex_rgb(&lower)
            .map(|(r, g, b)| map_rgb_to_sketch_color(r, g, b))
            .unwrap_or("default"),
    }
}

pub(crate) fn normalize_sketch_style(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("hand") => "hand",
        _ => "clean",
    }
}

pub(crate) fn normalize_sketch_layout(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("stack") => "stack",
        _ => "free",
    }
}

pub(crate) fn normalize_sketch_align(
    raw: Option<&str>,
    default_align: &'static str,
) -> &'static str {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("left") => "left",
        Some("center") => "center",
        Some("right") => "right",
        _ => default_align,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_sketch_color_aliases_and_hex() {
        for canonical in SKETCH_COLORS {
            assert_eq!(normalize_sketch_color(Some(canonical)), *canonical);
        }
        assert_eq!(normalize_sketch_color(Some("info")), "blue");
        assert_eq!(normalize_sketch_color(Some("success")), "green");
        assert_eq!(normalize_sketch_color(Some("warning")), "orange");
        assert_eq!(normalize_sketch_color(Some("danger")), "red");
        assert_eq!(normalize_sketch_color(Some("#3b82f6")), "blue");
        assert_eq!(normalize_sketch_color(Some("unknown-color")), "default");
        assert_eq!(normalize_sketch_color(None), "default");
    }

    #[test]
    fn normalizes_sketch_layout_defaults_to_free_and_accepts_stack() {
        assert_eq!(normalize_sketch_layout(None), "free");
        assert_eq!(normalize_sketch_layout(Some("")), "free");
        assert_eq!(normalize_sketch_layout(Some("free")), "free");
        assert_eq!(normalize_sketch_layout(Some("  STACK ")), "stack");
        assert_eq!(normalize_sketch_layout(Some("grid")), "free");
    }
}
