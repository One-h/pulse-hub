use super::{AcpSessionError, AcpSessionService};
use core_bus::EventBus;
use hub_contracts::acp::MAX_RECENT_ACP_CWDS;
use hub_store::StateStore;

pub fn normalize_cwd_for_history(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "/" || trimmed == "\\" {
        return trimmed.to_string();
    }
    // Preserve Windows drive root like `C:\` or `C:/`
    let bytes = trimmed.as_bytes();
    if bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return trimmed.to_string();
    }
    let stripped = trimmed.trim_end_matches(['/', '\\']);
    if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        return format!("{stripped}\\");
    }
    if stripped.is_empty() {
        trimmed.to_string()
    } else {
        stripped.to_string()
    }
}

fn same_cwd_history_entry(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub fn record_recent_cwd_list(existing: Vec<String>, cwd: &str, max_items: usize) -> Vec<String> {
    let normalized = normalize_cwd_for_history(cwd);
    if normalized.is_empty() || max_items == 0 {
        return existing;
    }
    let mut out = Vec::with_capacity(max_items.min(existing.len() + 1));
    out.push(normalized.clone());
    for item in existing {
        let candidate = normalize_cwd_for_history(&item);
        if candidate.is_empty() {
            continue;
        }
        if out
            .iter()
            .any(|seen| same_cwd_history_entry(seen, &candidate))
        {
            continue;
        }
        out.push(candidate);
        if out.len() >= max_items {
            break;
        }
    }
    out
}

pub fn remove_recent_cwd_list(existing: Vec<String>, cwd: &str) -> Vec<String> {
    let target = normalize_cwd_for_history(cwd);
    if target.is_empty() {
        return existing;
    }
    existing
        .into_iter()
        .map(|item| normalize_cwd_for_history(&item))
        .filter(|item| !item.is_empty() && !same_cwd_history_entry(item, &target))
        .collect()
}

pub(crate) fn record_recent_cwd_in_store(
    store: &StateStore,
    cwd: &str,
    now_ms: i64,
) -> Result<Vec<String>, AcpSessionError> {
    let existing = store.load_acp_recent_cwds()?;
    let next = record_recent_cwd_list(existing, cwd, MAX_RECENT_ACP_CWDS);
    store.save_acp_recent_cwds(&next, now_ms)?;
    Ok(next)
}

impl AcpSessionService {
    pub fn list_recent_cwds(&self) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.load_acp_recent_cwds()?)
    }

    pub fn record_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        record_recent_cwd_in_store(&self.store, cwd, EventBus::now_ms())
    }

    pub fn remove_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        let existing = self.store.load_acp_recent_cwds()?;
        let next = remove_recent_cwd_list(existing, cwd);
        self.store.save_acp_recent_cwds(&next, EventBus::now_ms())?;
        Ok(next)
    }
}
