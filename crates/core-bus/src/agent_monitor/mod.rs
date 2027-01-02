mod process_probe;
mod session_probe;
#[cfg(test)]
mod tests;

pub use process_probe::{
    classify_process, collect_process_snapshot, collect_process_snapshot_with, ProbeRoots,
    ProbeRootsCache, ProcessSnapshot, DEFAULT_PROBE_ROOTS_CACHE_TTL,
};
pub use session_probe::SessionProbeStats;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use session_probe::{
    probe_agy_sessions, probe_claude_sessions, probe_codex_sessions, probe_opencode_sessions,
    SessionProbeCache,
};
use std::collections::{HashMap, HashSet};
use tracing::debug;
use widget_pkg::{DEFAULT_AGENT_STALE_TTL_SEC, SUPPORTED_AGENT_MONITOR_ENGINES};

pub const AGENT_PUSH_TOPIC: &str = "agent.tasks.push";
pub const AGENT_STATUS_DEFAULT_TOPIC: &str = "agent.tasks.status";
pub const ACP_SESSION_STATUS_TOPIC: &str = "agent.acp.status";
const MAX_WAITING_ITEMS: usize = 20;
const MAX_LABEL_CHARS: usize = 48;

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

pub use hub_store::normalize_engine_id;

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

pub(super) fn short_session_label(engine: &str, session_id: &str) -> String {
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

pub(super) fn normalize_ts_ms(raw: i64, now_ms: i64) -> i64 {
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

/// Thread-localizable in-memory registry storing exact Push hook events, Pulse Hub ACP sessions,
/// and incremental `(mtime, len)` probe caches.
#[derive(Debug, Default)]
pub struct AgentMonitorRegistry {
    push_sessions: HashMap<(String, String), TrackedSession>,
    acp_sessions: HashMap<(String, String), TrackedSession>,
    session_cache: SessionProbeCache,
}

impl AgentMonitorRegistry {
    /// Cumulative file/DB reads vs. incremental cache hits across session probes.
    pub fn probe_stats(&self) -> SessionProbeStats {
        self.session_cache.stats()
    }

    /// Current cached entry counts `(claude_files, codex_files, agy_rows)` for boundedness checks.
    pub fn probe_cache_lens(&self) -> (usize, usize, usize) {
        self.session_cache.cache_lens()
    }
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
            "claude" => probe_claude_sessions(roots, procs, now_ms, &mut registry.session_cache),
            "codex" => probe_codex_sessions(
                roots,
                procs,
                now_ms,
                stale_ttl_ms,
                &mut registry.session_cache,
            ),
            "agy" => probe_agy_sessions(
                roots,
                procs,
                now_ms,
                stale_ttl_ms,
                &mut registry.session_cache,
            ),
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
