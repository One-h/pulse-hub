use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tracing::debug;
use widget_pkg::{DEFAULT_AGENT_STALE_TTL_SEC, SUPPORTED_AGENT_MONITOR_ENGINES};

pub const AGENT_PUSH_TOPIC: &str = "agent.tasks.push";
pub const AGENT_STATUS_DEFAULT_TOPIC: &str = "agent.tasks.status";
pub const ACP_SESSION_STATUS_TOPIC: &str = "agent.acp.status";
const MAX_WAITING_ITEMS: usize = 20;
const MAX_LABEL_CHARS: usize = 48;
const CODEX_TAIL_BYTES: u64 = 32 * 1024;
const MAX_PROBE_FILES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTaskState {
    Running,
    Waiting,
    Idle,
    Done,
}

impl AgentTaskState {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "running" | "busy" | "streaming" | "executing" | "active" => Some(Self::Running),
            "waiting" | "awaiting_input" | "awaiting" | "approval" | "permission"
            | "notification" | "blocked" => Some(Self::Waiting),
            "idle" | "ready" | "paused" => Some(Self::Idle),
            "done" | "completed" | "finished" | "stopped" | "closed" | "exited" => Some(Self::Done),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackedSession {
    pub engine: String,
    pub session_id: String,
    pub status: AgentTaskState,
    pub label: String,
    pub updated_at: i64,
    pub waiting_since: Option<i64>,
    pub source: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatusSummary {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub running: u32,
    pub waiting: u32,
    pub active_processes: u32,
    pub status: String,
    pub source: String,
    pub last_updated: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WaitingTaskItem {
    pub engine: String,
    pub engine_name: String,
    pub session_id: String,
    pub label: String,
    pub waiting_since: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentMonitorSnapshot {
    pub total_running: u32,
    pub total_waiting: u32,
    pub active_engines: u32,
    pub installed_engines: u32,
    pub engines: Vec<EngineStatusSummary>,
    pub waiting_items: Vec<WaitingTaskItem>,
    pub updated_at: i64,
}

/// Normalize engine identifiers and common aliases to canonical IDs.
pub fn normalize_engine_id(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" | "claude-agent-acp" => Some("claude"),
        "codex" | "codex-cli" | "codex-acp" => Some("codex"),
        "agy" | "antigravity" => Some("agy"),
        "opencode" | "open-code" | "opencode-cli" => Some("opencode"),
        "dsh" | "deepseek-harness" | "dsh-cli" => Some("dsh"),
        _ => None,
    }
}

pub fn engine_display_name(engine: &str) -> &'static str {
    match engine {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "agy" => "AGY",
        "opencode" => "OpenCode",
        "dsh" => "DSH",
        _ => "Unknown",
    }
}

/// Sanitize a short task label so control characters, newlines, and token-like secrets never leak.
pub fn sanitize_label(raw: Option<&str>, fallback: &str) -> String {
    let Some(input) = raw else {
        return fallback.to_string();
    };
    let collapsed: String = input
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    if collapsed.is_empty() {
        return fallback.to_string();
    }

    let lower = collapsed.to_ascii_lowercase();
    const SECRET_MARKERS: &[&str] = &[
        "sk-",
        "ghp_",
        "gho_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "akia",
        "aiza",
        "bearer ",
        "-----begin ",
    ];
    if SECRET_MARKERS.iter().any(|marker| lower.contains(marker)) {
        return fallback.to_string();
    }

    if collapsed.chars().count() <= MAX_LABEL_CHARS {
        return collapsed;
    }

    let truncated: String = collapsed.chars().take(MAX_LABEL_CHARS - 1).collect();
    format!("{truncated}…")
}

fn short_session_label(engine: &str, session_id: &str) -> String {
    let clean: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(8)
        .collect();
    if clean.is_empty() {
        format!("{engine}-session")
    } else {
        format!("{engine}-{clean}")
    }
}

fn normalize_ts_ms(raw: i64, now_ms: i64) -> i64 {
    let ms = if raw > 0 && raw < 10_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    };
    if ms <= 0 {
        now_ms
    } else {
        ms.min(now_ms.saturating_add(60_000))
    }
}

/// Thread-localizable in-memory registry storing exact Push hook events and Pulse Hub ACP sessions.
#[derive(Debug, Default)]
pub struct AgentMonitorRegistry {
    push_sessions: HashMap<(String, String), TrackedSession>,
    acp_sessions: HashMap<(String, String), TrackedSession>,
}

impl AgentMonitorRegistry {
    pub fn ingest_push_value(&mut self, payload: &Value, now_ms: i64) -> bool {
        let Some(obj) = payload.as_object() else {
            return false;
        };
        let Some(engine) = obj
            .get("engine")
            .and_then(Value::as_str)
            .and_then(normalize_engine_id)
        else {
            debug!("ignoring agent.tasks.push without valid engine");
            return false;
        };

        let Some(status) = obj
            .get("status")
            .and_then(Value::as_str)
            .and_then(AgentTaskState::parse)
        else {
            debug!(engine = %engine, "ignoring agent.tasks.push without valid status");
            return false;
        };

        let raw_session_id = obj
            .get("sessionId")
            .or_else(|| obj.get("session_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("default");

        let session_id = raw_session_id
            .chars()
            .filter(|c| !c.is_control())
            .take(64)
            .collect::<String>();
        let fallback_label = short_session_label(engine, &session_id);
        let label = sanitize_label(
            obj.get("label").and_then(Value::as_str),
            fallback_label.as_str(),
        );

        let updated_at = obj
            .get("updatedAt")
            .or_else(|| obj.get("updated_at"))
            .and_then(Value::as_i64)
            .map(|ts| normalize_ts_ms(ts, now_ms))
            .unwrap_or(now_ms);

        let key = (engine.to_string(), session_id.clone());
        let prev_waiting_since = self.push_sessions.get(&key).and_then(|s| s.waiting_since);
        let waiting_since = match status {
            AgentTaskState::Waiting => Some(
                obj.get("waitingSince")
                    .or_else(|| obj.get("waiting_since"))
                    .and_then(Value::as_i64)
                    .map(|ts| normalize_ts_ms(ts, now_ms))
                    .or(prev_waiting_since)
                    .unwrap_or(updated_at),
            ),
            _ => None,
        };

        self.push_sessions.insert(
            key,
            TrackedSession {
                engine: engine.to_string(),
                session_id,
                status,
                label,
                updated_at,
                waiting_since,
                source: "push",
            },
        );
        true
    }

    pub fn update_in_app_acp(
        &mut self,
        engine_hint: &str,
        session_id: &str,
        status: AgentTaskState,
        label: Option<&str>,
        now_ms: i64,
    ) {
        let Some(engine) = normalize_engine_id(engine_hint) else {
            return;
        };
        let sid = session_id.trim();
        if sid.is_empty() {
            return;
        }
        let key = (engine.to_string(), sid.to_string());
        if status == AgentTaskState::Done {
            self.acp_sessions.remove(&key);
            return;
        }
        let fallback = format!("ACP · {}", engine_display_name(engine));
        let clean_label = sanitize_label(label, &fallback);
        let prev_waiting = self.acp_sessions.get(&key).and_then(|s| s.waiting_since);
        let waiting_since = if status == AgentTaskState::Waiting {
            Some(prev_waiting.unwrap_or(now_ms))
        } else {
            None
        };
        self.acp_sessions.insert(
            key,
            TrackedSession {
                engine: engine.to_string(),
                session_id: sid.to_string(),
                status,
                label: clean_label,
                updated_at: now_ms,
                waiting_since,
                source: "acp",
            },
        );
    }

    pub fn remove_in_app_acp(&mut self, engine_hint: &str, session_id: &str) {
        let Some(engine) = normalize_engine_id(engine_hint) else {
            return;
        };
        let sid = session_id.trim();
        if sid.is_empty() {
            return;
        }
        self.acp_sessions
            .remove(&(engine.to_string(), sid.to_string()));
    }

    pub fn clear_in_app_acp(&mut self) {
        self.acp_sessions.clear();
    }

    pub fn prune_expired(&mut self, now_ms: i64, stale_ttl_ms: i64) {
        self.push_sessions
            .retain(|_, entry| now_ms.saturating_sub(entry.updated_at) <= stale_ttl_ms);
    }

    fn push_sessions_for(
        &self,
        engine: &str,
        now_ms: i64,
        stale_ttl_ms: i64,
    ) -> Vec<TrackedSession> {
        self.push_sessions
            .values()
            .filter(|s| s.engine == engine && now_ms.saturating_sub(s.updated_at) <= stale_ttl_ms)
            .cloned()
            .collect()
    }

    fn acp_sessions_for(&self, engine: &str) -> Vec<TrackedSession> {
        self.acp_sessions
            .values()
            .filter(|s| s.engine == engine)
            .cloned()
            .collect()
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProcessSnapshot {
    pub counts: HashMap<String, u32>,
    pub live_pids: HashSet<u32>,
}

#[derive(Debug, Clone)]
pub struct ProbeRoots {
    pub claude_dir: Option<PathBuf>,
    pub codex_dir: Option<PathBuf>,
    pub agy_dir: Option<PathBuf>,
    pub opencode_data_dir: Option<PathBuf>,
    pub dsh_dir: Option<PathBuf>,
    pub installed_engines: HashMap<String, bool>,
}

impl ProbeRoots {
    pub fn empty() -> Self {
        Self {
            claude_dir: None,
            codex_dir: None,
            agy_dir: None,
            opencode_data_dir: None,
            dsh_dir: None,
            installed_engines: HashMap::new(),
        }
    }

    pub fn detect_from_system() -> Self {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from);
        let xdg_data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);

        let claude_dir = home.as_ref().map(|h| h.join(".claude"));
        let codex_dir = home.as_ref().map(|h| h.join(".codex"));
        let agy_dir = home.as_ref().map(|h| h.join(".gemini").join("antigravity"));
        let opencode_data_dir = xdg_data.map(|d| d.join("opencode")).or_else(|| {
            home.as_ref()
                .map(|h| h.join(".local").join("share").join("opencode"))
        });
        let dsh_dir = home.as_ref().map(|h| h.join(".dsh"));

        let bin_dirs = collect_standard_bin_dirs(home.as_deref());
        let mut installed = HashMap::new();

        let claude_installed = has_binary_in_dirs(&bin_dirs, &["claude", "claude-agent-acp"])
            || claude_dir.as_ref().is_some_and(|p| p.is_dir())
            || has_macos_app("Claude.app");
        let codex_installed = has_binary_in_dirs(&bin_dirs, &["codex", "codex-acp"])
            || codex_dir.as_ref().is_some_and(|p| p.is_dir())
            || has_macos_app("Codex.app");
        let agy_installed = has_binary_in_dirs(&bin_dirs, &["agy", "antigravity"])
            || agy_dir.as_ref().is_some_and(|p| p.is_dir())
            || has_macos_app("Antigravity.app")
            || has_macos_app("Antigravity IDE.app");
        let opencode_installed = has_binary_in_dirs(&bin_dirs, &["opencode", "opencode-cli"])
            || opencode_data_dir.as_ref().is_some_and(|p| p.is_dir())
            || has_macos_app("OpenCode.app");
        let dsh_installed = has_binary_in_dirs(&bin_dirs, &["dsh", "dsh-cli"])
            || dsh_dir.as_ref().is_some_and(|p| p.is_dir());

        installed.insert("claude".into(), claude_installed);
        installed.insert("codex".into(), codex_installed);
        installed.insert("agy".into(), agy_installed);
        installed.insert("opencode".into(), opencode_installed);
        installed.insert("dsh".into(), dsh_installed);

        Self {
            claude_dir,
            codex_dir,
            agy_dir,
            opencode_data_dir,
            dsh_dir,
            installed_engines: installed,
        }
    }
}

fn has_macos_app(app_name: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/Applications").join(app_name).exists() {
            return true;
        }
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Applications")
                .join(app_name)
                .exists();
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app_name;
        false
    }
}

fn collect_standard_bin_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(h) = home {
        dirs.push(h.join(".opencode").join("bin"));
        dirs.push(h.join(".local").join("bin"));
        dirs.push(h.join(".cargo").join("bin"));
        let nvm = h.join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(nvm) {
            for entry in entries.filter_map(Result::ok) {
                let bin = entry.path().join("bin");
                if bin.is_dir() {
                    dirs.push(bin);
                }
            }
        }
    }
    #[cfg(windows)]
    {
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_app);
            dirs.push(base.join("Programs"));
            dirs.push(base.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(app_data) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(app_data).join("npm"));
        }
    }
    dirs.push(PathBuf::from("/opt/homebrew/bin"));
    dirs.push(PathBuf::from("/usr/local/bin"));
    if let Some(path_env) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_env));
    }
    dirs
}

fn has_binary_in_dirs(dirs: &[PathBuf], names: &[&str]) -> bool {
    for dir in dirs {
        for name in names {
            if dir.join(name).is_file() {
                return true;
            }
            #[cfg(windows)]
            {
                for ext in ["exe", "cmd", "bat"] {
                    if dir.join(format!("{name}.{ext}")).is_file() {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Collect live OS process counts for local AI coding engines using `sysinfo` (zero shell calls).
pub fn collect_process_snapshot() -> ProcessSnapshot {
    let mut sys = System::new();
    let kind = ProcessRefreshKind::nothing()
        .with_exe(UpdateKind::OnlyIfNotSet)
        .with_cmd(UpdateKind::OnlyIfNotSet);
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);

    let mut snap = ProcessSnapshot::default();
    for (pid, proc_info) in sys.processes() {
        snap.live_pids.insert(pid.as_u32());
        let name = proc_info.name().to_string_lossy().to_ascii_lowercase();
        let exe_str = proc_info
            .exe()
            .map(|p| p.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let exe_base = proc_info
            .exe()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_else(|| name.clone());
        let cmd_joined = proc_info
            .cmd()
            .iter()
            .take(6)
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .collect::<Vec<_>>()
            .join(" ");

        if let Some(engine) = classify_process(&name, &exe_base, &exe_str, &cmd_joined) {
            *snap.counts.entry(engine.to_string()).or_insert(0) += 1;
        }
    }
    snap
}

fn is_chromium_helper(name: &str, exe_str: &str, cmd_joined: &str) -> bool {
    cmd_joined.contains("--type=gpu-process")
        || cmd_joined.contains("--type=renderer")
        || cmd_joined.contains("--type=utility")
        || name.contains("crashpad")
        || exe_str.contains("crashpad")
        || exe_str.contains("shipit")
        || name.contains("helper")
}

fn strip_exe_suffix(raw: &str) -> &str {
    raw.strip_suffix(".exe").unwrap_or(raw)
}

pub fn classify_process(
    name: &str,
    exe_base: &str,
    exe_str: &str,
    cmd_joined: &str,
) -> Option<&'static str> {
    if is_chromium_helper(name, exe_str, cmd_joined) {
        return None;
    }

    let base = strip_exe_suffix(exe_base);
    let short_name = strip_exe_suffix(name);

    // Exclude Pulse Hub itself and shell/build wrappers.
    if base.contains("pulse-hub") || matches!(base, "sh" | "bash" | "zsh" | "fish" | "tmux") {
        return None;
    }

    if matches!(base, "claude" | "claude-code" | "claude-agent-acp")
        || matches!(short_name, "claude" | "claude-code" | "claude-agent-acp")
    {
        return Some("claude");
    }

    if matches!(base, "codex" | "codex-acp") || matches!(short_name, "codex" | "codex-acp") {
        return Some("codex");
    }

    if matches!(base, "opencode" | "opencode-cli")
        || matches!(short_name, "opencode" | "opencode-cli")
    {
        return Some("opencode");
    }

    if matches!(base, "dsh" | "dsh-cli") || matches!(short_name, "dsh" | "dsh-cli") {
        return Some("dsh");
    }

    if matches!(base, "agy" | "antigravity" | "language_server")
        || matches!(short_name, "agy" | "antigravity")
        || (exe_str.contains("antigravity") && base == "electron")
    {
        return Some("agy");
    }

    // Node/Bun/NPX-hosted ACP or CLI agents.
    if matches!(base, "node" | "bun" | "deno") {
        if cmd_joined.contains("claude-agent-acp")
            || cmd_joined.contains("@anthropic-ai/claude-code")
        {
            return Some("claude");
        }
        if cmd_joined.contains("codex-acp") || cmd_joined.contains("@openai/codex") {
            return Some("codex");
        }
        if cmd_joined.contains("opencode") && !cmd_joined.contains("opencode-pty") {
            return Some("opencode");
        }
        if cmd_joined.contains("@deepseek-ai/dsh")
            || cmd_joined.contains("deepseek-harness")
            || cmd_joined.split_whitespace().any(|tok| {
                let cleaned = strip_exe_suffix(tok);
                cleaned == "dsh"
                    || cleaned == "dsh-cli"
                    || cleaned.ends_with("/dsh")
                    || cleaned.ends_with("\\dsh")
                    || cleaned.ends_with("/dsh-cli")
                    || cleaned.ends_with("\\dsh-cli")
            })
        {
            return Some("dsh");
        }
    }

    None
}

fn system_time_to_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn file_mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(system_time_to_ms)
        .unwrap_or(0)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeSessionMeta {
    pid: Option<u32>,
    session_id: Option<String>,
    status: Option<String>,
    status_updated_at: Option<i64>,
    updated_at: Option<i64>,
    started_at: Option<i64>,
    cwd: Option<String>,
}

fn probe_claude_sessions(
    roots: &ProbeRoots,
    procs: &ProcessSnapshot,
    now_ms: i64,
) -> Vec<TrackedSession> {
    let Some(base_dir) = roots.claude_dir.as_ref() else {
        return Vec::new();
    };
    let sessions_dir = base_dir.join("sessions");
    let Ok(entries) = std::fs::read_dir(&sessions_dir) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entry in entries.filter_map(Result::ok).take(MAX_PROBE_FILES) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<ClaudeSessionMeta>(&raw) else {
            continue;
        };
        let Some(pid) = meta.pid else {
            continue;
        };
        if !procs.live_pids.contains(&pid) {
            continue;
        }
        let session_id = meta
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("pid-{pid}"));
        let status = meta
            .status
            .as_deref()
            .and_then(AgentTaskState::parse)
            .unwrap_or(AgentTaskState::Idle);
        let updated_at = meta
            .status_updated_at
            .or(meta.updated_at)
            .or(meta.started_at)
            .map(|ts| normalize_ts_ms(ts, now_ms))
            .unwrap_or_else(|| file_mtime_ms(&path));
        let cwd_label = meta
            .cwd
            .as_deref()
            .and_then(|c| Path::new(c).file_name())
            .and_then(|n| n.to_str());
        let fallback = short_session_label("claude", &session_id);
        let label = sanitize_label(cwd_label, &fallback);

        out.push(TrackedSession {
            engine: "claude".into(),
            session_id,
            status,
            label,
            updated_at,
            waiting_since: (status == AgentTaskState::Waiting).then_some(updated_at),
            source: "probe",
        });
    }
    out
}

#[derive(Deserialize)]
struct CodexTailLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    payload: Option<CodexTailPayload>,
}

#[derive(Deserialize)]
struct CodexTailPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
}

fn collect_recent_jsonl_files(
    dir: &Path,
    depth: usize,
    min_mtime_ms: i64,
    out: &mut Vec<(PathBuf, i64)>,
) {
    if out.len() >= MAX_PROBE_FILES || depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        if out.len() >= MAX_PROBE_FILES {
            break;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_recent_jsonl_files(&path, depth + 1, min_mtime_ms, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let mtime = meta.modified().map(system_time_to_ms).unwrap_or(0);
            if mtime >= min_mtime_ms {
                out.push((path, mtime));
            }
        }
    }
}

fn infer_codex_tail_status(path: &Path) -> Option<AgentTaskState> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let start = len.saturating_sub(CODEX_TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = String::new();
    file.read_to_string(&mut buf).ok()?;

    let mut lines = buf.lines();
    if start > 0 {
        let _ = lines.next();
    }

    let mut last_state: Option<AgentTaskState> = None;
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<CodexTailLine>(trimmed) else {
            continue;
        };
        let outer = parsed.kind.as_deref().unwrap_or_default();
        let inner = parsed
            .payload
            .as_ref()
            .and_then(|p| p.kind.as_deref())
            .unwrap_or_default();

        match (outer, inner) {
            (
                "event_msg",
                "exec_approval_request"
                | "apply_patch_approval_request"
                | "request_user_input"
                | "elicitation_request"
                | "ask_user_question",
            ) => {
                last_state = Some(AgentTaskState::Waiting);
            }
            ("event_msg", "task_complete" | "turn_aborted") => {
                last_state = Some(AgentTaskState::Idle);
            }
            ("event_msg", "task_started" | "item_completed")
            | (
                "response_item",
                "reasoning"
                | "function_call"
                | "custom_tool_call"
                | "custom_tool_call_output"
                | "function_call_output",
            ) => {
                last_state = Some(AgentTaskState::Running);
            }
            _ => {}
        }
    }
    last_state
}

fn probe_codex_sessions(
    roots: &ProbeRoots,
    procs: &ProcessSnapshot,
    now_ms: i64,
    stale_ttl_ms: i64,
) -> Vec<TrackedSession> {
    let active_procs = procs.counts.get("codex").copied().unwrap_or(0);
    if active_procs == 0 {
        return Vec::new();
    }
    let Some(base_dir) = roots.codex_dir.as_ref() else {
        return Vec::new();
    };
    let sessions_dir = base_dir.join("sessions");
    if !sessions_dir.is_dir() {
        return Vec::new();
    }

    let min_mtime_ms = now_ms.saturating_sub(stale_ttl_ms);
    let mut files = Vec::new();
    collect_recent_jsonl_files(&sessions_dir, 0, min_mtime_ms, &mut files);
    files.sort_by_key(|(_, mtime)| std::cmp::Reverse(*mtime));

    let mut out = Vec::new();
    for (path, mtime) in files.into_iter().take(20) {
        let Some(status) = infer_codex_tail_status(&path) else {
            continue;
        };
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("codex");
        let session_id = stem.strip_prefix("rollout-").unwrap_or(stem).to_string();
        let label = short_session_label("codex", &session_id);
        out.push(TrackedSession {
            engine: "codex".into(),
            session_id,
            status,
            label,
            updated_at: mtime,
            waiting_since: (status == AgentTaskState::Waiting).then_some(mtime),
            source: "probe",
        });
    }
    out
}

/// Parse UTC timestamp strings such as `2026-12-06 11:13:43.189762+00:00` or RFC3339 into epoch ms.
fn parse_utc_timestamp_ms(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.len() < 19 || trimmed.starts_with("0001-") {
        return None;
    }
    let year: i64 = trimmed.get(0..4)?.parse().ok()?;
    let month: u32 = trimmed.get(5..7)?.parse().ok()?;
    let day: u32 = trimmed.get(8..10)?.parse().ok()?;
    let hour: i64 = trimmed.get(11..13)?.parse().ok()?;
    let min: i64 = trimmed.get(14..16)?.parse().ok()?;
    let sec: i64 = trimmed.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let total_sec = days
        .saturating_mul(86_400)
        .saturating_add(hour * 3_600 + min * 60 + sec);
    Some(total_sec.saturating_mul(1000))
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(m);
    let d = i64::from(d);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn probe_agy_sessions(
    roots: &ProbeRoots,
    procs: &ProcessSnapshot,
    now_ms: i64,
    stale_ttl_ms: i64,
) -> Vec<TrackedSession> {
    let active_procs = procs.counts.get("agy").copied().unwrap_or(0);
    if active_procs == 0 {
        return Vec::new();
    }
    let Some(base_dir) = roots.agy_dir.as_ref() else {
        return Vec::new();
    };
    let db_path = base_dir.join("conversation_summaries.db");
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(conn) = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_millis(50));

    // Privacy invariant: strictly select status & timestamps; never query title, preview, or raw_summary.
    let Ok(mut stmt) = conn.prepare(
        "SELECT conversation_id, status, not_fully_idle, last_modified_time
         FROM conversation_summaries
         WHERE killed = 0 AND (status != 'CASCADE_RUN_STATUS_IDLE' OR not_fully_idle != 0)
         LIMIT 50",
    ) else {
        return Vec::new();
    };

    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
        ))
    }) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in rows.flatten() {
        let (conv_id, status_raw, not_fully_idle, last_mod_raw) = item;
        let pb_mtime = file_mtime_ms(&base_dir.join("conversations").join(format!("{conv_id}.pb")));
        let parsed_mod = parse_utc_timestamp_ms(&last_mod_raw).unwrap_or(0);
        let updated_at = pb_mtime.max(parsed_mod);
        if updated_at == 0 || now_ms.saturating_sub(updated_at) > stale_ttl_ms {
            continue;
        }
        let upper = status_raw.to_ascii_uppercase();
        let status =
            if upper.contains("WAIT") || upper.contains("APPROV") || upper.contains("INPUT") {
                AgentTaskState::Waiting
            } else if upper.contains("RUNNING") || not_fully_idle != 0 {
                AgentTaskState::Running
            } else {
                AgentTaskState::Idle
            };

        out.push(TrackedSession {
            engine: "agy".into(),
            session_id: conv_id.clone(),
            status,
            label: short_session_label("agy", &conv_id),
            updated_at,
            waiting_since: (status == AgentTaskState::Waiting).then_some(updated_at),
            source: "probe",
        });
    }
    out
}

fn probe_opencode_sessions(
    roots: &ProbeRoots,
    procs: &ProcessSnapshot,
    now_ms: i64,
    stale_ttl_ms: i64,
) -> Vec<TrackedSession> {
    let active_procs = procs.counts.get("opencode").copied().unwrap_or(0);
    if active_procs == 0 {
        return Vec::new();
    }
    let Some(base_dir) = roots.opencode_data_dir.as_ref() else {
        return Vec::new();
    };
    let db_path = base_dir.join("opencode.db");
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(conn) = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_millis(50));

    let min_ts = now_ms.saturating_sub(stale_ttl_ms);
    let mut by_session: HashMap<String, TrackedSession> = HashMap::new();

    // Privacy invariant: strictly select status & timestamps; never query message, part, or title.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, time_busy, time_idle, time_updated
         FROM session_v2
         WHERE time_archived IS NULL
           AND time_suspended IS NULL
           AND time_busy IS NOT NULL
           AND (time_idle IS NULL OR time_busy > time_idle)
           AND time_updated >= ?1
         LIMIT 50",
    ) {
        if let Ok(rows) = stmt.query_map([min_ts], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, i64>(3)?,
            ))
        }) {
            for row in rows.flatten() {
                let (sid, time_busy, _time_idle, time_updated) = row;
                let updated_at = normalize_ts_ms(time_busy.max(time_updated), now_ms);
                by_session.insert(
                    sid.clone(),
                    TrackedSession {
                        engine: "opencode".into(),
                        session_id: sid.clone(),
                        status: AgentTaskState::Running,
                        label: short_session_label("opencode", &sid),
                        updated_at,
                        waiting_since: None,
                        source: "probe",
                    },
                );
            }
        }
    }

    if let Ok(mut stmt) = conn.prepare(
        "SELECT session_id, kind, status, time_updated
         FROM job
         WHERE status IN ('running', 'waiting', 'pending_approval')
           AND time_updated >= ?1
         LIMIT 50",
    ) {
        if let Ok(rows) = stmt.query_map([min_ts], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        }) {
            for row in rows.flatten() {
                let (sid, kind, status_raw, time_updated) = row;
                let Some(state) = AgentTaskState::parse(&status_raw) else {
                    continue;
                };
                let updated_at = normalize_ts_ms(time_updated, now_ms);
                let label = sanitize_label(
                    Some(&format!("opencode-{kind}")),
                    &short_session_label("opencode", &sid),
                );
                by_session
                    .entry(sid.clone())
                    .and_modify(|existing| {
                        if state == AgentTaskState::Waiting {
                            existing.status = AgentTaskState::Waiting;
                            existing.waiting_since = Some(updated_at);
                        }
                        existing.updated_at = existing.updated_at.max(updated_at);
                    })
                    .or_insert_with(|| TrackedSession {
                        engine: "opencode".into(),
                        session_id: sid,
                        status: state,
                        label,
                        updated_at,
                        waiting_since: (state == AgentTaskState::Waiting).then_some(updated_at),
                        source: "probe",
                    });
            }
        }
    }

    by_session.into_values().collect()
}

pub fn collect_agent_snapshot(
    registry: &mut AgentMonitorRegistry,
    engines: &[String],
    stale_ttl_sec: Option<u64>,
    roots: &ProbeRoots,
    procs: &ProcessSnapshot,
    now_ms: i64,
) -> AgentMonitorSnapshot {
    let ttl_sec = stale_ttl_sec.unwrap_or(DEFAULT_AGENT_STALE_TTL_SEC).max(1);
    let stale_ttl_ms = (ttl_sec as i64).saturating_mul(1000);
    registry.prune_expired(now_ms, stale_ttl_ms);

    let target_engines: Vec<String> = if engines.is_empty() {
        SUPPORTED_AGENT_MONITOR_ENGINES
            .iter()
            .map(|s| (*s).to_string())
            .collect()
    } else {
        engines.to_vec()
    };

    let mut engine_summaries = Vec::with_capacity(target_engines.len());
    let mut waiting_items = Vec::new();
    let mut total_running = 0u32;
    let mut total_waiting = 0u32;
    let mut active_engines = 0u32;
    let mut installed_engines = 0u32;

    for engine in &target_engines {
        let probed = match engine.as_str() {
            "claude" => probe_claude_sessions(roots, procs, now_ms),
            "codex" => probe_codex_sessions(roots, procs, now_ms, stale_ttl_ms),
            "agy" => probe_agy_sessions(roots, procs, now_ms, stale_ttl_ms),
            "opencode" => probe_opencode_sessions(roots, procs, now_ms, stale_ttl_ms),
            _ => Vec::new(),
        };
        let acp = registry.acp_sessions_for(engine);
        let pushed = registry.push_sessions_for(engine, now_ms, stale_ttl_ms);

        let mut merged: HashMap<String, TrackedSession> = HashMap::new();
        for s in probed {
            merged.insert(s.session_id.clone(), s);
        }
        for s in acp {
            merged.insert(s.session_id.clone(), s);
        }
        for s in pushed {
            merged.insert(s.session_id.clone(), s);
        }

        let mut running = 0u32;
        let mut waiting = 0u32;
        let mut idle_count = 0u32;
        let mut last_updated = 0i64;
        let mut sources_seen = HashSet::new();

        for sess in merged.values() {
            sources_seen.insert(sess.source);
            last_updated = last_updated.max(sess.updated_at);
            match sess.status {
                AgentTaskState::Running => running += 1,
                AgentTaskState::Waiting => {
                    waiting += 1;
                    waiting_items.push(WaitingTaskItem {
                        engine: engine.clone(),
                        engine_name: engine_display_name(engine).to_string(),
                        session_id: sess.session_id.clone(),
                        label: sess.label.clone(),
                        waiting_since: sess.waiting_since.unwrap_or(sess.updated_at),
                    });
                }
                AgentTaskState::Idle => idle_count += 1,
                AgentTaskState::Done => {}
            }
        }

        let active_processes = procs.counts.get(engine).copied().unwrap_or(0);
        let installed = roots
            .installed_engines
            .get(engine)
            .copied()
            .unwrap_or(false)
            || active_processes > 0
            || !merged.is_empty();

        if installed {
            installed_engines += 1;
        }
        if active_processes > 0 || running > 0 || waiting > 0 {
            active_engines += 1;
        }
        total_running += running;
        total_waiting += waiting;

        let status = if waiting > 0 {
            "waiting"
        } else if running > 0 {
            "running"
        } else if active_processes > 0 {
            if idle_count > 0 {
                "idle"
            } else {
                "detected"
            }
        } else if installed {
            "idle"
        } else {
            "not_installed"
        };

        let source = if sources_seen.len() > 1 {
            "hybrid"
        } else if let Some(only) = sources_seen.into_iter().next() {
            only
        } else if active_processes > 0 {
            "process_only"
        } else {
            "none"
        };

        if last_updated == 0 && active_processes > 0 {
            last_updated = now_ms;
        }

        engine_summaries.push(EngineStatusSummary {
            id: engine.clone(),
            name: engine_display_name(engine).to_string(),
            installed,
            running,
            waiting,
            active_processes,
            status: status.to_string(),
            source: source.to_string(),
            last_updated,
        });
    }

    waiting_items.sort_by_key(|item| item.waiting_since);
    waiting_items.truncate(MAX_WAITING_ITEMS);

    AgentMonitorSnapshot {
        total_running,
        total_waiting,
        active_engines,
        installed_engines,
        engines: engine_summaries,
        waiting_items,
        updated_at: now_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn make_temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pulse-hub-agent-monitor-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn aggregates_running_waiting_push_merge_and_ttl_expiry() {
        let mut reg = AgentMonitorRegistry::default();
        let roots = ProbeRoots::empty();
        let procs = ProcessSnapshot::default();
        let all_engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
            .iter()
            .map(|s| (*s).to_string())
            .collect();

        let t0 = 1_765_000_000_000i64;
        assert!(reg.ingest_push_value(
            &json!({
                "engine": "claude",
                "sessionId": "sess-1",
                "status": "running",
                "label": "auth refactor",
                "updatedAt": t0
            }),
            t0
        ));
        assert!(reg.ingest_push_value(
            &json!({
                "engine": "codex",
                "sessionId": "sess-2",
                "status": "waiting",
                "label": "Approve migration",
                "updatedAt": t0 - 5000
            }),
            t0
        ));

        let snap1 = collect_agent_snapshot(&mut reg, &all_engines, Some(60), &roots, &procs, t0);
        assert_eq!(snap1.total_running, 1);
        assert_eq!(snap1.total_waiting, 1);
        assert_eq!(snap1.active_engines, 2);
        assert_eq!(snap1.waiting_items.len(), 1);
        assert_eq!(snap1.waiting_items[0].engine, "codex");
        assert_eq!(snap1.waiting_items[0].label, "Approve migration");

        // Update same claude session to waiting, then mark codex done
        reg.ingest_push_value(
            &json!({
                "engine": "claude",
                "sessionId": "sess-1",
                "status": "waiting",
                "label": "Review diff",
                "updatedAt": t0 + 2000
            }),
            t0 + 2000,
        );
        reg.ingest_push_value(
            &json!({
                "engine": "codex",
                "sessionId": "sess-2",
                "status": "done",
                "updatedAt": t0 + 2000
            }),
            t0 + 2000,
        );
        let snap2 =
            collect_agent_snapshot(&mut reg, &all_engines, Some(60), &roots, &procs, t0 + 2000);
        assert_eq!(snap2.total_running, 0);
        assert_eq!(snap2.total_waiting, 1);
        assert_eq!(snap2.waiting_items[0].engine, "claude");

        // Advance past stale TTL (60s) -> expired entries drop cleanly to 0
        let snap_expired = collect_agent_snapshot(
            &mut reg,
            &all_engines,
            Some(60),
            &roots,
            &procs,
            t0 + 70_000,
        );
        assert_eq!(snap_expired.total_running, 0);
        assert_eq!(snap_expired.total_waiting, 0);
        assert!(snap_expired.waiting_items.is_empty());
    }

    #[test]
    fn gracefully_handles_missing_engines_and_process_only_detection() {
        let mut reg = AgentMonitorRegistry::default();
        let mut roots = ProbeRoots::empty();
        roots.installed_engines.insert("claude".into(), true);
        roots.installed_engines.insert("codex".into(), false);
        roots.installed_engines.insert("agy".into(), false);
        roots.installed_engines.insert("opencode".into(), false);

        let mut procs = ProcessSnapshot::default();
        procs.counts.insert("claude".into(), 2);

        let engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let snap =
            collect_agent_snapshot(&mut reg, &engines, None, &roots, &procs, 1_765_000_000_000);

        let claude = snap
            .engines
            .iter()
            .find(|e| e.id == "claude")
            .expect("claude");
        assert!(claude.installed);
        assert_eq!(claude.active_processes, 2);
        assert_eq!(claude.status, "detected");
        assert_eq!(claude.source, "process_only");

        let codex = snap
            .engines
            .iter()
            .find(|e| e.id == "codex")
            .expect("codex");
        assert!(!codex.installed);
        assert_eq!(codex.status, "not_installed");
        assert_eq!(codex.running, 0);
        assert_eq!(codex.waiting, 0);
    }

    #[test]
    fn probes_all_four_engines_read_only_without_leaking_sensitive_content_and_merges_push() {
        let root = make_temp_dir("full-probe");
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_millis() as i64;

        // 1. Claude session metadata JSON with extra secret fields that must never be emitted
        let claude_dir = root.join("claude");
        std::fs::create_dir_all(claude_dir.join("sessions")).expect("claude sessions");
        let live_pid = std::process::id();
        std::fs::write(
            claude_dir.join("sessions").join(format!("{live_pid}.json")),
            json!({
                "pid": live_pid,
                "sessionId": "claude-live-1",
                "cwd": "/tmp/workspace/pulse-hub",
                "status": "running",
                "updatedAt": now_ms,
                "prompt": "SECRET_PROMPT_DO_NOT_LEAK"
            })
            .to_string(),
        )
        .expect("write claude live");
        // Dead PID should be ignored
        std::fs::write(
            claude_dir.join("sessions").join("99999999.json"),
            json!({
                "pid": 99_999_999u32,
                "sessionId": "claude-dead",
                "status": "running",
                "updatedAt": now_ms
            })
            .to_string(),
        )
        .expect("write claude dead");

        // 2. Codex rollout JSONL tail (one waiting for approval, one idle)
        let codex_dir = root.join("codex");
        let codex_day = codex_dir.join("sessions/2026/12/06");
        std::fs::create_dir_all(&codex_day).expect("codex day");
        std::fs::write(
            codex_day.join("rollout-abc12345.jsonl"),
            concat!(
                "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"text\":\"SECRET_CODEX_PROMPT\"}}\n",
                "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
                "{\"type\":\"event_msg\",\"payload\":{\"type\":\"exec_approval_request\"}}\n"
            ),
        )
        .expect("write codex waiting");
        std::fs::write(
            codex_day.join("rollout-done9999.jsonl"),
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\"}}\n",
        )
        .expect("write codex idle");

        // 3. AGY conversation_summaries.db with running row and dummy secret title/raw_summary
        let agy_dir = root.join("agy");
        std::fs::create_dir_all(agy_dir.join("conversations")).expect("agy convs");
        std::fs::write(agy_dir.join("conversations/agyconv01.pb"), b"dummy").expect("pb");
        let agy_conn = Connection::open(agy_dir.join("conversation_summaries.db")).expect("agy db");
        agy_conn
            .execute_batch(
                "CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    title TEXT,
                    preview TEXT,
                    status TEXT,
                    not_fully_idle INTEGER,
                    killed INTEGER,
                    last_modified_time TEXT,
                    raw_summary BLOB
                );",
            )
            .expect("agy schema");
        agy_conn
            .execute(
                "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4, 1, 0, '0001-01-01 00:00:00+00:00', ?5)",
                rusqlite::params![
                    "agyconv01",
                    "SECRET_AGY_TITLE",
                    "SECRET_AGY_PREVIEW",
                    "CASCADE_RUN_STATUS_RUNNING",
                    b"SECRET_RAW_SUMMARY".to_vec(),
                ],
            )
            .expect("insert agy");

        // 4. OpenCode opencode.db with running session_v2 + waiting job + secret message table
        let opencode_dir = root.join("opencode");
        std::fs::create_dir_all(&opencode_dir).expect("opencode dir");
        let oc_conn = Connection::open(opencode_dir.join("opencode.db")).expect("oc db");
        oc_conn
            .execute_batch(
                "CREATE TABLE session_v2 (
                    id TEXT PRIMARY KEY,
                    title TEXT,
                    time_busy INTEGER,
                    time_idle INTEGER,
                    time_updated INTEGER,
                    time_archived INTEGER,
                    time_suspended INTEGER
                );
                CREATE TABLE job (
                    notification_id TEXT PRIMARY KEY,
                    id TEXT,
                    session_id TEXT,
                    kind TEXT,
                    status TEXT,
                    time_updated INTEGER
                );
                CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT);",
            )
            .expect("oc schema");
        oc_conn
            .execute(
                "INSERT INTO session_v2 VALUES ('oc_sess_1', 'SECRET_OC_TITLE', ?1, NULL, ?1, NULL, NULL)",
                [now_ms],
            )
            .expect("insert oc sess");
        oc_conn
            .execute(
                "INSERT INTO job VALUES ('n1', 'j1', 'oc_sess_2', 'shell', 'waiting', ?1)",
                [now_ms],
            )
            .expect("insert oc job");
        oc_conn
            .execute(
                "INSERT INTO message VALUES ('m1', 'SECRET_MESSAGE_BODY')",
                [],
            )
            .expect("insert oc msg");

        let mut procs = ProcessSnapshot::default();
        procs.live_pids.insert(live_pid);
        procs.counts.insert("claude".into(), 1);
        procs.counts.insert("codex".into(), 1);
        procs.counts.insert("agy".into(), 1);
        procs.counts.insert("opencode".into(), 1);

        let roots = ProbeRoots {
            claude_dir: Some(claude_dir),
            codex_dir: Some(codex_dir),
            agy_dir: Some(agy_dir),
            opencode_data_dir: Some(opencode_dir),
            dsh_dir: None,
            installed_engines: HashMap::from([
                ("claude".into(), true),
                ("codex".into(), true),
                ("agy".into(), true),
                ("opencode".into(), true),
                ("dsh".into(), false),
            ]),
        };

        let mut reg = AgentMonitorRegistry::default();
        let engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let snap = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms);

        // Expect: claude=1 running, agy=1 running, opencode=1 running + 1 waiting, codex=1 waiting
        assert_eq!(snap.total_running, 3);
        assert_eq!(snap.total_waiting, 2);
        assert_eq!(snap.active_engines, 4);

        let serialized = serde_json::to_string(&snap).expect("serialize snap");
        assert!(!serialized.contains("SECRET_PROMPT_DO_NOT_LEAK"));
        assert!(!serialized.contains("SECRET_CODEX_PROMPT"));
        assert!(!serialized.contains("SECRET_AGY_TITLE"));
        assert!(!serialized.contains("SECRET_AGY_PREVIEW"));
        assert!(!serialized.contains("SECRET_RAW_SUMMARY"));
        assert!(!serialized.contains("SECRET_OC_TITLE"));
        assert!(!serialized.contains("SECRET_MESSAGE_BODY"));

        // Push override on exact same claude session switches it from running -> waiting without double counting
        reg.ingest_push_value(
            &json!({
                "engine": "claude",
                "sessionId": "claude-live-1",
                "status": "waiting",
                "label": "Bearer sk-secret-token-should-redact",
                "updatedAt": now_ms + 100
            }),
            now_ms + 100,
        );
        let merged_snap =
            collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 100);
        assert_eq!(merged_snap.total_running, 2);
        assert_eq!(merged_snap.total_waiting, 3);
        let merged_json = serde_json::to_string(&merged_snap).expect("serialize merged");
        assert!(!merged_json.contains("sk-secret-token-should-redact"));

        // In-app ACP session adds running count cleanly and clears on Done
        reg.update_in_app_acp(
            "agy",
            "acp-session-99",
            AgentTaskState::Running,
            Some("ACP Drawer"),
            now_ms + 200,
        );
        let acp_snap =
            collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 200);
        assert_eq!(acp_snap.total_running, 3);

        reg.update_in_app_acp(
            "agy",
            "acp-session-99",
            AgentTaskState::Done,
            None,
            now_ms + 300,
        );
        let after_acp =
            collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 300);
        assert_eq!(after_acp.total_running, 2);

        let _ = std::fs::remove_dir_all(&root);
    }
}
