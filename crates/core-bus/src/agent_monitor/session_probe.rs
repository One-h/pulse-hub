use super::process_probe::{ProbeRoots, ProcessSnapshot};
use super::{normalize_ts_ms, sanitize_label, short_session_label, AgentTaskState, TrackedSession};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CODEX_TAIL_BYTES: u64 = 32 * 1024;
const MAX_PROBE_FILES: usize = 200;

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

pub(super) fn probe_claude_sessions(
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

pub(super) fn probe_codex_sessions(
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

pub(super) fn probe_agy_sessions(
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

pub(super) fn probe_opencode_sessions(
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
