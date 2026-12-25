use super::types::{AcpError, AcpModeOption};
use core_bus::normalize_engine_id;
use hub_contracts::acp::{
    truncate_tool_detail_for_storage, AcpModelOption, AcpSessionStatus, AcpThoughtLevelOption,
    AcpTimelineItem, DEFAULT_TOOL_DETAIL_MAX_BYTES,
};
use hub_contracts::ipc::{AcpEvent, DetectedAcpAgent};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Resolve a CLI binary across standard user bin directories (critical for macOS/Windows GUI apps).
pub fn resolve_command_path(cmd: &str) -> String {
    let candidate = Path::new(cmd);
    if candidate.is_absolute() && candidate.exists() {
        return cmd.to_string();
    }

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let h = PathBuf::from(home);
        search_dirs.push(h.join(".opencode").join("bin"));
        search_dirs.push(h.join(".local").join("bin"));
        search_dirs.push(h.join(".cargo").join("bin"));
        // Include NVM node bin directories so macOS/Linux GUI apps find npm-installed ACP adapters
        let nvm_versions = h.join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(nvm_versions) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            dirs.sort();
            dirs.reverse();
            search_dirs.extend(dirs);
        }
    }
    search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
    search_dirs.push(PathBuf::from("/usr/local/bin"));

    if let Ok(path_env) = std::env::var("PATH") {
        search_dirs.extend(std::env::split_paths(&path_env));
    }

    for dir in search_dirs {
        let full = dir.join(cmd);
        if full.is_file() {
            return full.to_string_lossy().to_string();
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{cmd}.{ext}"));
                if with_ext.is_file() {
                    return with_ext.to_string_lossy().to_string();
                }
            }
        }
    }

    cmd.to_string()
}

/// Detect installed local ACP-compatible agents (agy, claude, codex, opencode, dsh)
/// so the UI offers working presets out of the box.
pub fn detect_available_agents() -> Vec<DetectedAcpAgent> {
    let mut out = Vec::new();

    // 1. Antigravity (agy acp)
    let agy_cmd = resolve_command_path("agy");
    out.push(DetectedAcpAgent {
        id: "agy".into(),
        label: "Antigravity (agy)".into(),
        installed: Path::new(&agy_cmd).is_file(),
        command: agy_cmd,
        args: vec!["acp".into()],
    });

    // 2. Claude Code (@agentclientprotocol/claude-agent-acp)
    let claude_bin = resolve_command_path("claude-agent-acp");
    if Path::new(&claude_bin).is_file() {
        out.push(DetectedAcpAgent {
            id: "claude".into(),
            label: "Claude Code (ACP)".into(),
            installed: true,
            command: claude_bin,
            args: vec![],
        });
    } else {
        let npx = resolve_command_path("npx");
        out.push(DetectedAcpAgent {
            id: "claude".into(),
            label: "Claude Code (ACP)".into(),
            installed: Path::new(&npx).is_file()
                && Path::new(&resolve_command_path("claude")).is_file(),
            command: npx,
            args: vec!["-y".into(), "@agentclientprotocol/claude-agent-acp".into()],
        });
    }

    // 3. Codex (@agentclientprotocol/codex-acp)
    let codex_bin = resolve_command_path("codex-acp");
    if Path::new(&codex_bin).is_file() {
        out.push(DetectedAcpAgent {
            id: "codex".into(),
            label: "Codex (ACP)".into(),
            installed: true,
            command: codex_bin,
            args: vec![],
        });
    } else {
        let npx = resolve_command_path("npx");
        out.push(DetectedAcpAgent {
            id: "codex".into(),
            label: "Codex (ACP)".into(),
            installed: Path::new(&npx).is_file()
                && Path::new(&resolve_command_path("codex")).is_file(),
            command: npx,
            args: vec!["-y".into(), "@agentclientprotocol/codex-acp".into()],
        });
    }

    // 4. OpenCode (opencode acp)
    let opencode_cmd = resolve_command_path("opencode");
    out.push(DetectedAcpAgent {
        id: "opencode".into(),
        label: "OpenCode (ACP)".into(),
        installed: Path::new(&opencode_cmd).is_file(),
        command: opencode_cmd,
        args: vec!["acp".into()],
    });

    // 5. DeepSeek Harness (dsh --profile acp)
    let dsh_cmd = resolve_command_path("dsh");
    out.push(DetectedAcpAgent {
        id: "dsh".into(),
        label: "DeepSeek Harness (dsh)".into(),
        installed: Path::new(&dsh_cmd).is_file(),
        command: dsh_cmd,
        args: vec!["--profile".into(), "acp".into()],
    });

    out
}

pub fn infer_acp_engine(command: &str, args: &[String]) -> Option<&'static str> {
    let base = Path::new(command)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(command);
    let base_stem = base
        .strip_suffix(".exe")
        .or_else(|| base.strip_suffix(".cmd"))
        .or_else(|| base.strip_suffix(".bat"))
        .unwrap_or(base);
    if let Some(engine) = normalize_engine_id(base_stem) {
        return Some(engine);
    }
    for arg in args {
        let lower = arg.to_ascii_lowercase();
        if lower.contains("claude") {
            return Some("claude");
        }
        if lower.contains("codex") {
            return Some("codex");
        }
        if lower.contains("opencode") {
            return Some("opencode");
        }
        if lower.contains("agy") || lower.contains("antigravity") {
            return Some("agy");
        }
        if lower.contains("@deepseek-ai/dsh")
            || lower.contains("deepseek-harness")
            || lower == "dsh"
            || lower == "dsh-cli"
            || lower.ends_with("/dsh")
            || lower.ends_with("\\dsh")
        {
            return Some("dsh");
        }
    }
    None
}

pub fn resolve_agent_command_for_engine(
    engine: &str,
    custom_command: Option<&str>,
    custom_args: Option<&[String]>,
) -> Result<(String, Vec<String>), AcpError> {
    if let Some(cmd) = custom_command.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok((cmd.to_string(), custom_args.unwrap_or(&[]).to_vec()));
    }
    let normalized = normalize_engine_id(engine).unwrap_or(engine.trim());
    let detected = detect_available_agents();
    if let Some(found) = detected.into_iter().find(|a| a.id == normalized) {
        return Ok((found.command, found.args));
    }
    Err(AcpError::Rpc(format!("unknown ACP engine '{engine}'")))
}

const MAX_ACP_SESSION_TITLE_CHARS: usize = 200;

/// Normalize an ACP protocol or user-supplied session title into a non-empty single-line string.
/// Collapses whitespace/newlines/control characters and rejects blank values.
pub fn sanitize_acp_session_title(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut prev_ws = true;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return None;
    }
    let truncated: String = trimmed.chars().take(MAX_ACP_SESSION_TITLE_CHARS).collect();
    let final_title = truncated.trim();
    if final_title.is_empty() {
        None
    } else {
        Some(final_title.to_string())
    }
}

/// Extract a sanitized conversation title from an ACP `session_info_update` payload
/// or `session/new` / `session/load` / `session/resume` response object.
pub fn extract_session_title_from_value(value: &Value) -> Option<String> {
    let raw = value
        .get("title")
        .or_else(|| value.pointer("/sessionInfo/title"))
        .or_else(|| value.pointer("/session_info/title"))
        .and_then(Value::as_str)?;
    sanitize_acp_session_title(raw)
}

pub(super) fn format_tool_detail(update: &Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(raw_input) = update.get("rawInput").filter(|v| !v.is_null()) {
        if let Some(s) = raw_input.as_str() {
            let clean = s.trim();
            if !clean.is_empty() {
                parts.push(clean.to_string());
            }
        } else if let Ok(pretty) = serde_json::to_string_pretty(raw_input) {
            if pretty != "{}" && pretty != "[]" {
                parts.push(pretty);
            }
        }
    }
    if let Some(raw_output) = update.get("rawOutput").filter(|v| !v.is_null()) {
        if let Some(s) = raw_output.as_str() {
            let clean = s.trim();
            if !clean.is_empty() {
                parts.push(clean.to_string());
            }
        } else if let Ok(pretty) = serde_json::to_string_pretty(raw_output) {
            if pretty != "{}" && pretty != "[]" {
                parts.push(pretty);
            }
        }
    } else if let Some(content) = update.get("content").and_then(Value::as_array) {
        for block in content {
            if let Some(txt) = block
                .pointer("/content/text")
                .or_else(|| block.get("text"))
                .and_then(Value::as_str)
            {
                let clean = txt.trim();
                if !clean.is_empty() {
                    parts.push(clean.to_string());
                }
            }
        }
    }
    if let Some(locs) = update.get("locations").and_then(Value::as_array) {
        let loc_strs: Vec<String> = locs
            .iter()
            .filter_map(|l| {
                l.get("path")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .collect();
        if !loc_strs.is_empty() {
            parts.push(loc_strs.join("\n"));
        }
    }
    if parts.is_empty() {
        return None;
    }
    let joined = parts.join("\n---\n");
    Some(truncate_tool_detail_for_storage(&joined, DEFAULT_TOOL_DETAIL_MAX_BYTES).unwrap_or(joined))
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

pub(super) fn extract_model_from_value(value: &Value) -> Option<String> {
    if let Some(opts) = value.get("configOptions").and_then(Value::as_array) {
        for opt in opts {
            let category = opt
                .get("category")
                .or_else(|| opt.get("id"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_ascii_lowercase();
            if category == "model" {
                if let Some(m) = non_empty_str(
                    opt.get("currentValue")
                        .or_else(|| opt.get("value"))
                        .or_else(|| opt.get("current")),
                ) {
                    return Some(m);
                }
            }
        }
    }
    for ptr in [
        "/modelId",
        "/currentModelId",
        "/model/id",
        "/model/modelId",
        "/model/name",
        "/model",
        "/models/currentModelId",
        "/agentInfo/model",
    ] {
        if let Some(m) = non_empty_str(value.pointer(ptr)) {
            return Some(m);
        }
    }
    None
}

pub fn infer_turn_finished_status(stop_reason: &str, assistant_text: &str) -> AcpSessionStatus {
    let reason = stop_reason.trim().to_ascii_lowercase();
    if reason == "cancelled" || reason == "canceled" {
        return AcpSessionStatus::Idle;
    }
    if matches!(
        reason.as_str(),
        "waiting" | "pause_turn" | "requires_action" | "input_required"
    ) {
        return AcpSessionStatus::Waiting;
    }

    let trimmed = assistant_text.trim();
    if trimmed.is_empty() {
        return AcpSessionStatus::Done;
    }
    let last_line = trimmed
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(trimmed)
        .trim();
    if last_line.ends_with('?') || last_line.ends_with('？') {
        return AcpSessionStatus::Waiting;
    }

    let tail_lower = trimmed
        .chars()
        .rev()
        .take(240)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>()
        .to_ascii_lowercase();
    const QUESTION_CUES: &[&str] = &[
        "请确认",
        "请选择",
        "请告诉我",
        "请回复",
        "是否继续",
        "是否需要",
        "接下来想",
        "would you like",
        "do you want",
        "should i",
        "please confirm",
        "let me know",
        "waiting for your",
    ];
    if QUESTION_CUES.iter().any(|cue| tail_lower.contains(cue)) {
        AcpSessionStatus::Waiting
    } else {
        AcpSessionStatus::Done
    }
}

fn parse_model_option_value(item: &Value) -> Option<AcpModelOption> {
    let model_id = item
        .get("modelId")
        .or_else(|| item.get("id"))
        .or_else(|| item.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let name = item
        .get("name")
        .or_else(|| item.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&model_id)
        .to_string();
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(AcpModelOption {
        model_id,
        name,
        description,
    })
}

fn flatten_config_option_entries(options_val: &Value) -> Vec<&Value> {
    let mut out = Vec::new();
    let Some(arr) = options_val.as_array() else {
        return out;
    };
    for item in arr {
        if let Some(sub) = item.get("options").and_then(Value::as_array) {
            out.extend(sub.iter());
        } else {
            out.push(item);
        }
    }
    out
}

fn find_config_option<'a>(root: &'a Value, category_name: &str) -> Option<&'a Value> {
    let candidates: Vec<&'a Value> =
        if let Some(arr) = root.get("configOptions").and_then(Value::as_array) {
            arr.iter().collect()
        } else if root.get("category").is_some() && root.get("id").is_some() {
            vec![root]
        } else if let Some(single) = root.get("configOption") {
            vec![single]
        } else {
            Vec::new()
        };

    candidates.into_iter().find(|opt| {
        opt.get("category")
            .and_then(Value::as_str)
            .is_some_and(|c| c.eq_ignore_ascii_case(category_name))
    })
}

#[derive(Debug, Default)]
pub(super) struct ParsedModelSnapshot {
    pub(super) current_model_id: Option<String>,
    pub(super) available_models: Option<Vec<AcpModelOption>>,
    pub(super) model_config_id: Option<String>,
}

pub(super) fn parse_models_snapshot(val: &Value) -> Option<ParsedModelSnapshot> {
    let mut snapshot = ParsedModelSnapshot::default();
    let mut found = false;
    let model_root = val.get("models").unwrap_or(val);
    let has_legacy_available = model_root
        .get("availableModels")
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty());

    // Prefer modern `configOptions` (category = "model") over legacy `models` when both are
    // returned (e.g. engines that keep legacy flattened `<model>-<thought>` IDs in `models` for
    // older clients while advertising canonical model + thought_level in `configOptions`).
    if let Some(cfg) = find_config_option(val, "model") {
        found = true;
        if let Some(id) = cfg
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.model_config_id = Some(id.to_string());
        }
        if let Some(cur) = cfg
            .get("currentValue")
            .or_else(|| cfg.get("value"))
            .or_else(|| cfg.get("current"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_model_id = Some(cur.to_string());
        }
        if let Some(opts) = cfg.get("options") {
            let mut parsed = Vec::new();
            for item in flatten_config_option_entries(opts) {
                if let Some(opt) = parse_model_option_value(item) {
                    if !parsed
                        .iter()
                        .any(|existing: &AcpModelOption| existing.model_id == opt.model_id)
                    {
                        parsed.push(opt);
                    }
                }
            }
            if !parsed.is_empty() || !has_legacy_available {
                snapshot.available_models = Some(parsed);
            }
        }
    }

    if snapshot.current_model_id.is_none() {
        if let Some(cur) = model_root
            .get("currentModelId")
            .or_else(|| model_root.get("modelId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_model_id = Some(cur.to_string());
            found = true;
        }
    }

    if snapshot.available_models.is_none() {
        if let Some(arr) = model_root.get("availableModels").and_then(Value::as_array) {
            let mut parsed = Vec::new();
            for item in arr {
                if let Some(opt) = parse_model_option_value(item) {
                    if !parsed
                        .iter()
                        .any(|existing: &AcpModelOption| existing.model_id == opt.model_id)
                    {
                        parsed.push(opt);
                    }
                }
            }
            snapshot.available_models = Some(parsed);
            found = true;
        }
    }

    found.then_some(snapshot)
}

#[derive(Debug, Default)]
pub(super) struct ParsedModeSnapshot {
    pub(super) current_mode_id: Option<String>,
    pub(super) available_modes: Option<Vec<AcpModeOption>>,
    pub(super) mode_config_id: Option<String>,
}

fn parse_mode_option_value(item: &Value) -> Option<AcpModeOption> {
    let mode_id = item
        .get("id")
        .or_else(|| item.get("modeId"))
        .or_else(|| item.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let name = item
        .get("name")
        .or_else(|| item.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&mode_id)
        .to_string();
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(AcpModeOption {
        mode_id,
        name,
        description,
    })
}

pub(super) fn parse_modes_snapshot(val: &Value) -> Option<ParsedModeSnapshot> {
    let mut snapshot = ParsedModeSnapshot::default();
    let mut found = false;
    let mode_root = val.get("modes").unwrap_or(val);
    let has_legacy_available = mode_root
        .get("availableModes")
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty());

    if let Some(cfg) = find_config_option(val, "mode") {
        found = true;
        if let Some(id) = cfg
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.mode_config_id = Some(id.to_string());
        }
        if let Some(cur) = cfg
            .get("currentValue")
            .or_else(|| cfg.get("value"))
            .or_else(|| cfg.get("current"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_mode_id = Some(cur.to_string());
        }
        if let Some(opts) = cfg.get("options") {
            let mut parsed = Vec::new();
            for item in flatten_config_option_entries(opts) {
                if let Some(opt) = parse_mode_option_value(item) {
                    if !parsed
                        .iter()
                        .any(|existing: &AcpModeOption| existing.mode_id == opt.mode_id)
                    {
                        parsed.push(opt);
                    }
                }
            }
            if !parsed.is_empty() || !has_legacy_available {
                snapshot.available_modes = Some(parsed);
            }
        }
    }

    if snapshot.current_mode_id.is_none() {
        if let Some(cur) = mode_root
            .get("currentModeId")
            .or_else(|| mode_root.get("modeId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_mode_id = Some(cur.to_string());
            found = true;
        }
    }

    if snapshot.available_modes.is_none() {
        if let Some(arr) = mode_root.get("availableModes").and_then(Value::as_array) {
            let mut parsed = Vec::new();
            for item in arr {
                if let Some(opt) = parse_mode_option_value(item) {
                    if !parsed
                        .iter()
                        .any(|existing: &AcpModeOption| existing.mode_id == opt.mode_id)
                    {
                        parsed.push(opt);
                    }
                }
            }
            snapshot.available_modes = Some(parsed);
            found = true;
        }
    }

    found.then_some(snapshot)
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ParsedThoughtLevelSnapshot {
    pub current_thought_level: Option<String>,
    pub available_thought_levels: Option<Vec<AcpThoughtLevelOption>>,
    pub thought_level_config_id: Option<String>,
}

fn parse_thought_level_option_value(item: &Value) -> Option<AcpThoughtLevelOption> {
    let value = item
        .get("value")
        .or_else(|| item.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let name = item
        .get("name")
        .or_else(|| item.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&value)
        .to_string();
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(AcpThoughtLevelOption {
        value,
        name,
        description,
    })
}

fn is_thought_level_alias_id(id: &str) -> bool {
    matches!(
        id.trim().to_ascii_lowercase().as_str(),
        "thought_level"
            | "reasoning_effort"
            | "reasoningeffort"
            | "thinking_effort"
            | "thinking"
            | "effort"
            | "thinking_level"
    )
}

fn find_thought_level_config_option<'a>(root: &'a Value) -> Option<&'a Value> {
    let candidates: Vec<&'a Value> =
        if let Some(arr) = root.get("configOptions").and_then(Value::as_array) {
            arr.iter().collect()
        } else if let Some(single) = root.get("configOption") {
            vec![single]
        } else if root.get("id").is_some()
            && (root.get("category").is_some()
                || root.get("options").is_some()
                || root.get("currentValue").is_some()
                || root.get("value").is_some())
        {
            vec![root]
        } else {
            Vec::new()
        };

    if let Some(exact) = candidates.iter().copied().find(|opt| {
        opt.get("category")
            .and_then(Value::as_str)
            .is_some_and(|c| c.trim().eq_ignore_ascii_case("thought_level"))
    }) {
        return Some(exact);
    }

    candidates.into_iter().find(|opt| {
        let category = opt
            .get("category")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if category
            .is_some_and(|c| c.eq_ignore_ascii_case("model") || c.eq_ignore_ascii_case("mode"))
        {
            return false;
        }
        opt.get("id")
            .and_then(Value::as_str)
            .is_some_and(is_thought_level_alias_id)
    })
}

pub fn parse_thought_level_snapshot(val: &Value) -> Option<ParsedThoughtLevelSnapshot> {
    let mut snapshot = ParsedThoughtLevelSnapshot::default();
    let mut found = false;

    if let Some(cfg) = find_thought_level_config_option(val) {
        found = true;
        if let Some(id) = cfg
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.thought_level_config_id = Some(id.to_string());
        }
        if let Some(cur) = cfg
            .get("currentValue")
            .or_else(|| cfg.get("value"))
            .or_else(|| cfg.get("current"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_thought_level = Some(cur.to_string());
        }
        if let Some(opts) = cfg.get("options") {
            let mut parsed = Vec::new();
            for item in flatten_config_option_entries(opts) {
                if let Some(opt) = parse_thought_level_option_value(item) {
                    if !parsed
                        .iter()
                        .any(|existing: &AcpThoughtLevelOption| existing.value == opt.value)
                    {
                        parsed.push(opt);
                    }
                }
            }
            snapshot.available_thought_levels = Some(parsed);
        }
    }

    if snapshot.current_thought_level.is_none() {
        if let Some(cur) = val
            .get("currentThoughtLevel")
            .or_else(|| val.get("thoughtLevel"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.current_thought_level = Some(cur.to_string());
            found = true;
        }
    }

    found.then_some(snapshot)
}

pub(super) fn is_method_unsupported_error(err: &AcpError) -> bool {
    match err {
        AcpError::Rpc(msg) => {
            let lower = msg.to_ascii_lowercase();
            lower.contains("-32601")
                || lower.contains("method not found")
                || lower.contains("unknown method")
                || lower.contains("not supported")
                || lower.contains("unsupported")
                || lower.contains("not implemented")
        }
        _ => false,
    }
}

pub(super) const MAX_TIMELINE_ITEMS: usize = 200;

pub(super) fn push_timeline_item(timeline: &mut Vec<AcpTimelineItem>, item: AcpTimelineItem) {
    timeline.push(item);
    if timeline.len() > MAX_TIMELINE_ITEMS {
        let excess = timeline.len() - MAX_TIMELINE_ITEMS;
        timeline.drain(..excess);
    }
}

fn summarize_raw_input(raw_input: Option<&Value>) -> Option<String> {
    let val = raw_input?;
    if val.is_null() {
        return None;
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        return (!trimmed.is_empty()).then(|| trimmed.chars().take(160).collect());
    }
    if let Some(cmd) = val.get("command").and_then(Value::as_str) {
        return Some(cmd.chars().take(160).collect());
    }
    serde_json::to_string(val)
        .ok()
        .filter(|s| s != "{}" && s != "[]")
        .map(|s| s.chars().take(160).collect())
}

pub(super) fn apply_event_to_timeline(
    timeline: &mut Vec<AcpTimelineItem>,
    session_id: &str,
    evt: &AcpEvent,
    seq: u64,
    ts: i64,
) {
    match evt {
        AcpEvent::TextChunk { text } => {
            if let Some(AcpTimelineItem::Assistant { text: prev, .. }) = timeline.last_mut() {
                prev.push_str(text);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Assistant {
                    id: format!("{session_id}-msg-{seq}"),
                    text: text.clone(),
                    ts,
                },
            );
        }
        AcpEvent::ThoughtChunk { text } => {
            if let Some(AcpTimelineItem::Thought { text: prev, .. }) = timeline.last_mut() {
                prev.push_str(text);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Thought {
                    id: format!("{session_id}-thought-{seq}"),
                    text: text.clone(),
                    ts,
                },
            );
        }
        AcpEvent::ToolCall {
            tool_call_id,
            title,
            status,
            tool_kind,
            detail,
            ..
        } => {
            if let Some(tcid) = tool_call_id.as_deref() {
                if let Some(AcpTimelineItem::Tool {
                    title: cur_title,
                    status: cur_status,
                    tool_kind: cur_kind,
                    detail: cur_detail,
                    ..
                }) = timeline.iter_mut().rev().find(|item| {
                    matches!(item, AcpTimelineItem::Tool { tool_call_id: Some(id), .. } if id == tcid)
                }) {
                    *cur_title = title.clone();
                    *cur_status = status.clone();
                    if tool_kind.is_some() {
                        *cur_kind = tool_kind.clone();
                    }
                    if let Some(d) = detail {
                        let bounded =
                            truncate_tool_detail_for_storage(d, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                                .unwrap_or_else(|| d.clone());
                        *cur_detail = Some(bounded);
                    }
                    return;
                }
            }
            let bounded_detail = detail.as_deref().map(|d| {
                truncate_tool_detail_for_storage(d, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                    .unwrap_or_else(|| d.to_string())
            });
            push_timeline_item(
                timeline,
                AcpTimelineItem::Tool {
                    id: format!("{session_id}-tool-{seq}"),
                    tool_call_id: tool_call_id.clone(),
                    title: title.clone(),
                    status: status.clone(),
                    tool_kind: tool_kind.clone(),
                    detail: bounded_detail,
                    ts,
                },
            );
        }
        AcpEvent::PermissionRequest {
            request_id,
            title,
            tool_kind,
            raw_input,
            options,
            ..
        } => {
            push_timeline_item(
                timeline,
                AcpTimelineItem::Permission {
                    id: format!("{session_id}-perm-{request_id}"),
                    request_id: request_id.clone(),
                    title: title.clone(),
                    tool_kind: tool_kind.clone(),
                    raw_input_summary: summarize_raw_input(raw_input.as_ref()),
                    options: options.clone(),
                    resolution: None,
                    ts,
                },
            );
        }
        AcpEvent::PermissionResolved {
            request_id,
            decision,
            title,
        } => {
            if let Some(AcpTimelineItem::Permission { resolution, .. }) =
                timeline.iter_mut().rev().find(|item| {
                    matches!(item, AcpTimelineItem::Permission { request_id: id, .. } if id == request_id)
                })
            {
                *resolution = Some(*decision);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Permission {
                    id: format!("{session_id}-perm-{seq}"),
                    request_id: request_id.clone(),
                    title: title.clone(),
                    tool_kind: None,
                    raw_input_summary: None,
                    options: Vec::new(),
                    resolution: Some(*decision),
                    ts,
                },
            );
        }
        AcpEvent::Error { message } => {
            push_timeline_item(
                timeline,
                AcpTimelineItem::Error {
                    id: format!("{session_id}-err-{seq}"),
                    summary: message.clone(),
                    hint: String::new(),
                    detail: message.clone(),
                    ts,
                },
            );
        }
        AcpEvent::PermissionApproved { .. }
        | AcpEvent::TurnFinished { .. }
        | AcpEvent::SessionMetaUpdated { .. }
        | AcpEvent::ModelUpdated { .. }
        | AcpEvent::TitleUpdated { .. }
        | AcpEvent::StatusChanged { .. }
        | AcpEvent::UserPrompt { .. }
        | AcpEvent::QueueUpdated { .. }
        | AcpEvent::ObserverStatusChanged { .. } => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::permissions::{
        permission_mode_for_acp_mode_id, resolve_acp_mode_id_for_permission,
    };
    use hub_contracts::acp::AcpPermissionMode;
    use serde_json::json;

    #[test]
    fn parses_models_modes_and_config_options_snapshots() {
        let legacy = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "claude-sonnet-4-5",
                "availableModels": [
                    { "modelId": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5" },
                    { "modelId": "claude-opus-4-1", "name": "Claude Opus 4.1", "description": "Deep reasoning" }
                ]
            },
            "modes": {
                "currentModeId": "default",
                "availableModes": [
                    { "id": "default", "name": "Ask permissions" },
                    { "id": "acceptEdits", "name": "Auto accept edits" },
                    { "id": "plan", "name": "Plan (read-only)" }
                ]
            }
        });
        let ms = parse_models_snapshot(&legacy).expect("models");
        assert_eq!(ms.current_model_id.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(ms.available_models.as_ref().map(|v| v.len()), Some(2));

        let md = parse_modes_snapshot(&legacy).expect("modes");
        assert_eq!(md.current_mode_id.as_deref(), Some("default"));
        let modes = md.available_modes.expect("availableModes");
        assert_eq!(
            resolve_acp_mode_id_for_permission(AcpPermissionMode::AutoSession, &modes),
            "acceptEdits"
        );
        assert_eq!(
            resolve_acp_mode_id_for_permission(AcpPermissionMode::ReadOnly, &modes),
            "plan"
        );

        let grouped_cfg = json!({
            "configOptions": [
                {
                    "id": "model",
                    "category": "model",
                    "currentValue": "gpt-5.4",
                    "options": [
                        {
                            "group": "Recommended",
                            "options": [
                                { "value": "gpt-5.4", "name": "GPT-5.4" },
                                { "value": "gpt-5.4-mini", "name": "GPT-5.4 Mini" }
                            ]
                        }
                    ]
                },
                {
                    "id": "mode",
                    "category": "mode",
                    "currentValue": "read-only",
                    "options": [
                        { "value": "read-only", "name": "Read Only" },
                        { "value": "agent-full-access", "name": "Full Access" }
                    ]
                }
            ]
        });
        let cfg_ms = parse_models_snapshot(&grouped_cfg).expect("cfg models");
        assert_eq!(cfg_ms.model_config_id.as_deref(), Some("model"));
        assert_eq!(cfg_ms.current_model_id.as_deref(), Some("gpt-5.4"));
        assert_eq!(cfg_ms.available_models.as_ref().map(|v| v.len()), Some(2));

        let cfg_md = parse_modes_snapshot(&grouped_cfg).expect("cfg modes");
        assert_eq!(cfg_md.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(
            permission_mode_for_acp_mode_id("read-only"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(
            permission_mode_for_acp_mode_id("agent-full-access"),
            Some(AcpPermissionMode::AutoSession)
        );
    }

    #[test]
    fn parse_models_snapshot_prefers_config_options_over_legacy_flattened_models() {
        let dual_payload = json!({
            "sessionId": "s-dual",
            "models": {
                "currentModelId": "gemini-4-neon-high",
                "availableModels": [
                    { "modelId": "gemini-4-neon-high", "name": "Gemini Neon (High)" },
                    { "modelId": "gemini-helium-high", "name": "Gemini Helium (High)" },
                    { "modelId": "gemini-helium-xhigh", "name": "Gemini Helium (XHigh)" }
                ]
            },
            "configOptions": [
                {
                    "id": "model",
                    "category": "model",
                    "currentValue": "gemini-4-neon",
                    "options": [
                        { "value": "gemini-4-neon", "name": "Gemini Neon" },
                        { "value": "gemini-helium", "name": "Gemini Helium" }
                    ]
                },
                {
                    "id": "thought_level",
                    "category": "thought_level",
                    "currentValue": "high",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "high", "name": "High" },
                        { "value": "xhigh", "name": "Extra" }
                    ]
                }
            ]
        });

        let parsed = parse_models_snapshot(&dual_payload).expect("models snapshot");
        assert_eq!(parsed.model_config_id.as_deref(), Some("model"));
        assert_eq!(parsed.current_model_id.as_deref(), Some("gemini-4-neon"));
        let ids: Vec<&str> = parsed
            .available_models
            .as_ref()
            .expect("available models")
            .iter()
            .map(|m| m.model_id.as_str())
            .collect();
        assert_eq!(ids, vec!["gemini-4-neon", "gemini-helium"]);
        assert_eq!(
            extract_model_from_value(&dual_payload).as_deref(),
            Some("gemini-4-neon")
        );
    }

    #[test]
    fn format_tool_detail_and_apply_event_bound_only_tool_items() {
        let huge_output = format!("BEGIN_{}_END", "日志".repeat(20_000));
        let formatted = format_tool_detail(&json!({
            "rawInput": { "cmd": "cargo test" },
            "rawOutput": huge_output,
        }))
        .expect("formatted tool detail");
        assert!(formatted.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        assert!(formatted.contains("cargo test"));
        assert!(formatted.contains("已省略中间"));
        assert!(formatted.ends_with("_END"));

        let mut timeline = Vec::new();
        let huge_detail_1 = format!("TOOL1_HEAD_{}_TOOL1_TAIL", "a".repeat(30_000));
        apply_event_to_timeline(
            &mut timeline,
            "s1",
            &AcpEvent::ToolCall {
                tool_call_id: Some("tc-1".into()),
                title: "Build".into(),
                status: "running".into(),
                tool_kind: Some("execute".into()),
                detail: Some(huge_detail_1),
                raw_input: None,
                raw_output: None,
                locations: Vec::new(),
            },
            1,
            100,
        );
        let huge_detail_2 = format!("TOOL2_HEAD_{}_TOOL2_TAIL", "中".repeat(15_000));
        apply_event_to_timeline(
            &mut timeline,
            "s1",
            &AcpEvent::ToolCall {
                tool_call_id: Some("tc-1".into()),
                title: "Build".into(),
                status: "completed".into(),
                tool_kind: Some("execute".into()),
                detail: Some(huge_detail_2),
                raw_input: None,
                raw_output: None,
                locations: Vec::new(),
            },
            2,
            200,
        );
        let huge_assistant = format!("ASSISTANT_{}_DONE", "x".repeat(30_000));
        apply_event_to_timeline(
            &mut timeline,
            "s1",
            &AcpEvent::TextChunk {
                text: huge_assistant.clone(),
            },
            3,
            300,
        );
        let huge_thought = format!("THOUGHT_{}_DONE", "y".repeat(25_000));
        apply_event_to_timeline(
            &mut timeline,
            "s1",
            &AcpEvent::ThoughtChunk {
                text: huge_thought.clone(),
            },
            4,
            400,
        );
        let huge_error = format!("ERROR_{}_DONE", "z".repeat(25_000));
        apply_event_to_timeline(
            &mut timeline,
            "s1",
            &AcpEvent::Error {
                message: huge_error.clone(),
            },
            5,
            500,
        );

        assert_eq!(timeline.len(), 4);
        match &timeline[0] {
            AcpTimelineItem::Tool { status, detail, .. } => {
                assert_eq!(status, "completed");
                let d = detail.as_deref().expect("tool detail present");
                assert!(d.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
                assert!(d.starts_with("TOOL2_HEAD_"));
                assert!(d.ends_with("_TOOL2_TAIL"));
                assert!(d.contains("已省略中间"));
            }
            other => panic!("expected Tool, got {other:?}"),
        }
        match &timeline[1] {
            AcpTimelineItem::Assistant { text, .. } => assert_eq!(text, &huge_assistant),
            other => panic!("expected Assistant, got {other:?}"),
        }
        match &timeline[2] {
            AcpTimelineItem::Thought { text, .. } => assert_eq!(text, &huge_thought),
            other => panic!("expected Thought, got {other:?}"),
        }
        match &timeline[3] {
            AcpTimelineItem::Error { detail, .. } => assert_eq!(detail, &huge_error),
            other => panic!("expected Error, got {other:?}"),
        }
    }
}
