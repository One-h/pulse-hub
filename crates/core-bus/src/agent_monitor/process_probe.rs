use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Default TTL for caching `ProbeRoots::detect_from_system()` results.
pub const DEFAULT_PROBE_ROOTS_CACHE_TTL: Duration = Duration::from_secs(90);

/// Lazy TTL cache around `ProbeRoots::detect_from_system()` to avoid repeated environment and PATH
/// `fstatat` scans on every `agent_monitor` poll tick.
#[derive(Debug)]
pub struct ProbeRootsCache {
    ttl: Duration,
    cached: Option<(Instant, ProbeRoots)>,
    detect_count: u64,
}

impl Default for ProbeRootsCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ProbeRootsCache {
    pub fn new() -> Self {
        Self::with_ttl(DEFAULT_PROBE_ROOTS_CACHE_TTL)
    }

    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            ttl,
            cached: None,
            detect_count: 0,
        }
    }

    pub fn ttl(&self) -> Duration {
        self.ttl
    }

    /// Number of times the underlying detector has been executed.
    pub fn detect_count(&self) -> u64 {
        self.detect_count
    }

    /// Clear the cached roots so the next lookup performs a fresh system scan.
    pub fn invalidate(&mut self) {
        self.cached = None;
    }

    /// Return cached system `ProbeRoots`, refreshing via `ProbeRoots::detect_from_system()` once
    /// the TTL expires or after `invalidate()`.
    pub fn get_or_detect(&mut self) -> ProbeRoots {
        self.get_or_detect_with(Instant::now(), ProbeRoots::detect_from_system)
    }

    /// Return cached `ProbeRoots` at `now`, invoking `detect` only on cache miss or expiration.
    pub fn get_or_detect_with<F>(&mut self, now: Instant, detect: F) -> ProbeRoots
    where
        F: FnOnce() -> ProbeRoots,
    {
        if let Some((captured_at, roots)) = &self.cached {
            if now.saturating_duration_since(*captured_at) < self.ttl {
                return roots.clone();
            }
        }
        let roots = detect();
        self.detect_count += 1;
        self.cached = Some((now, roots.clone()));
        roots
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

/// Collect live OS process counts for local AI coding engines using a caller-owned `sysinfo::System`
/// so `UpdateKind::OnlyIfNotSet` skips re-fetching `exe` and `cmd` for unchanged resident PIDs while
/// `remove_dead_processes = true` drops exited PIDs on every refresh.
pub fn collect_process_snapshot_with(sys: &mut System) -> ProcessSnapshot {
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

/// Collect live OS process counts for local AI coding engines using `sysinfo` (zero shell calls).
pub fn collect_process_snapshot() -> ProcessSnapshot {
    let mut sys = System::new();
    collect_process_snapshot_with(&mut sys)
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
