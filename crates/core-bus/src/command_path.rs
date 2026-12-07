use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use widget_pkg::is_forbidden_shell;

/// Resolved executable target and enriched child `PATH` for a `local_command` data source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLocalCommand {
    pub program: PathBuf,
    pub path_env: Option<OsString>,
    pub resolved_from_search: bool,
}

/// Environment inputs used to resolve `local_command` binaries and enrich child `PATH`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalCommandEnv {
    pub base_path: Option<OsString>,
    pub home_dir: Option<PathBuf>,
    pub extra_dirs: Vec<PathBuf>,
    pub pathext: Option<OsString>,
}

impl LocalCommandEnv {
    /// Detect the current process environment and append standard platform tool directories
    /// so GUI-launched desktop apps (e.g. macOS `.app` bundles with minimal `PATH`) can still
    /// locate user-installed CLIs such as Homebrew `gh` or Cargo binaries.
    pub fn from_system() -> Self {
        let base_path = std::env::var_os("PATH");
        let home_dir = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from);
        let extra_dirs = default_extra_bin_dirs(home_dir.as_deref());
        let pathext = std::env::var_os("PATHEXT");
        Self {
            base_path,
            home_dir,
            extra_dirs,
            pathext,
        }
    }

    /// Build a custom environment configuration (primarily for deterministic unit/integration tests
    /// without mutating global process environment variables).
    pub fn custom(
        base_path: Option<OsString>,
        home_dir: Option<PathBuf>,
        extra_dirs: Vec<PathBuf>,
        pathext: Option<OsString>,
    ) -> Self {
        Self {
            base_path,
            home_dir,
            extra_dirs,
            pathext,
        }
    }

    /// Return deduplicated search directories starting with existing `PATH` entries (preserving
    /// caller/shell precedence) followed by platform/user fallback tool directories.
    pub fn search_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = Vec::new();
        let mut seen = HashSet::new();

        if let Some(ref base) = self.base_path {
            for dir in std::env::split_paths(base) {
                push_unique_dir(&mut dirs, &mut seen, dir);
            }
        }

        for dir in &self.extra_dirs {
            push_unique_dir(&mut dirs, &mut seen, dir.clone());
        }

        dirs
    }

    /// Construct the joined `PATH` environment value for a `local_command` child process.
    pub fn enriched_path_env(&self) -> Option<OsString> {
        join_path_dirs(&self.search_dirs())
    }

    /// Resolve a whitelisted command string against the enriched search directories and return
    /// both the executable path to spawn and the enriched child `PATH`.
    pub fn resolve_executable(&self, cmd: &str) -> ResolvedLocalCommand {
        let mut dirs = self.search_dirs();

        if has_path_separator(cmd) {
            let program = PathBuf::from(cmd);
            if let Some(parent) = program.parent() {
                if parent.is_absolute() && !dirs.iter().any(|d| d == parent) {
                    dirs.push(parent.to_path_buf());
                }
            }
            return ResolvedLocalCommand {
                program,
                path_env: join_path_dirs(&dirs),
                resolved_from_search: false,
            };
        }

        for dir in &dirs {
            if let Some(found) = find_executable_in_dir(dir, cmd, self.pathext.as_deref()) {
                return ResolvedLocalCommand {
                    program: found,
                    path_env: join_path_dirs(&dirs),
                    resolved_from_search: true,
                };
            }
        }

        ResolvedLocalCommand {
            program: PathBuf::from(cmd),
            path_env: join_path_dirs(&dirs),
            resolved_from_search: false,
        }
    }
}

/// Standard fallback tool directories appended after existing `PATH`.
pub fn default_extra_bin_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    #[cfg(unix)]
    {
        let mut dirs = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/opt/homebrew/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/local/sbin"),
        ];
        if let Some(h) = home {
            dirs.push(h.join(".local").join("bin"));
            dirs.push(h.join(".cargo").join("bin"));
            dirs.push(h.join(".opencode").join("bin"));
            let nvm_versions = h.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(nvm_versions) {
                let mut nvm_bins: Vec<PathBuf> = entries
                    .filter_map(Result::ok)
                    .map(|e| e.path().join("bin"))
                    .filter(|p| p.is_dir())
                    .collect();
                nvm_bins.sort();
                nvm_bins.reverse();
                dirs.extend(nvm_bins);
            }
        }
        dirs.push(PathBuf::from("/usr/bin"));
        dirs.push(PathBuf::from("/bin"));
        dirs.push(PathBuf::from("/usr/sbin"));
        dirs.push(PathBuf::from("/sbin"));
        dirs
    }
    #[cfg(windows)]
    {
        let mut dirs = Vec::new();
        if let Some(h) = home {
            dirs.push(h.join(".local").join("bin"));
            dirs.push(h.join(".cargo").join("bin"));
            dirs.push(h.join(".opencode").join("bin"));
        }
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_app);
            dirs.push(base.join("Programs"));
            dirs.push(base.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(app_data) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(app_data).join("npm"));
        }
        dirs
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = home;
        Vec::new()
    }
}

/// Defense-in-depth check ensuring neither the resolved command path nor its canonicalized symlink
/// target points to a raw forbidden shell interpreter.
pub fn is_resolved_command_forbidden_shell(program: &Path) -> bool {
    if is_forbidden_shell(&program.to_string_lossy()) {
        return true;
    }
    if let Ok(canonical) = std::fs::canonicalize(program) {
        if is_forbidden_shell(&canonical.to_string_lossy()) {
            return true;
        }
    }
    false
}

fn push_unique_dir(dirs: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, dir: PathBuf) {
    if dir.as_os_str().is_empty() {
        return;
    }
    if seen.insert(dir.clone()) {
        dirs.push(dir);
    }
}

fn join_path_dirs(dirs: &[PathBuf]) -> Option<OsString> {
    if dirs.is_empty() {
        return None;
    }
    std::env::join_paths(dirs).ok()
}

fn has_path_separator(cmd: &str) -> bool {
    cmd.contains('/') || (cfg!(windows) && cmd.contains('\\'))
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_pathext_extensions(pathext: Option<&OsStr>) -> Vec<String> {
    const DEFAULT_PATHEXT: &[&str] = &[".COM", ".EXE", ".BAT", ".CMD"];
    let Some(raw) = pathext.and_then(OsStr::to_str) else {
        return DEFAULT_PATHEXT.iter().map(|s| (*s).to_string()).collect();
    };
    let parsed: Vec<String> = raw
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|ext| {
            if ext.starts_with('.') {
                ext.to_string()
            } else {
                format!(".{ext}")
            }
        })
        .collect();
    if parsed.is_empty() {
        DEFAULT_PATHEXT.iter().map(|s| (*s).to_string()).collect()
    } else {
        parsed
    }
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111 != 0))
        .unwrap_or(false)
}

fn find_executable_in_dir(dir: &Path, cmd: &str, pathext: Option<&OsStr>) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        let _ = pathext;
        let candidate = dir.join(cmd);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        None
    }
    #[cfg(windows)]
    {
        let candidate = dir.join(cmd);
        if candidate.is_file() {
            return Some(candidate);
        }
        for ext in parse_pathext_extensions(pathext) {
            let with_ext = dir.join(format!("{cmd}{ext}"));
            if with_ext.is_file() {
                return Some(with_ext);
            }
        }
        None
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pathext;
        let candidate = dir.join(cmd);
        if candidate.is_file() {
            Some(candidate)
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enriches_restricted_path_preserving_order_and_deduplicating() {
        let base = std::env::join_paths([Path::new("/usr/bin"), Path::new("/bin")]).expect("join");
        let home = PathBuf::from("/Users/demo");
        let extra = default_extra_bin_dirs(Some(&home));
        let env = LocalCommandEnv::custom(Some(base), Some(home.clone()), extra, None);
        let dirs = env.search_dirs();

        assert_eq!(dirs[0], PathBuf::from("/usr/bin"));
        assert_eq!(dirs[1], PathBuf::from("/bin"));

        #[cfg(unix)]
        {
            assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
            assert!(dirs.contains(&PathBuf::from("/opt/homebrew/sbin")));
            assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
            assert!(dirs.contains(&home.join(".local/bin")));
            assert!(dirs.contains(&home.join(".cargo/bin")));
            // Deduplicated: /usr/bin appears only once at its original position
            assert_eq!(
                dirs.iter().filter(|d| *d == Path::new("/usr/bin")).count(),
                1
            );
        }

        let joined = env.enriched_path_env().expect("joined PATH");
        let reparsed: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(reparsed, dirs);
    }

    #[cfg(unix)]
    #[test]
    fn resolves_executable_from_extra_dir_and_skips_non_executable_files() {
        use std::os::unix::fs::PermissionsExt;

        let root = std::env::temp_dir().join(format!(
            "pulse-hub-cmd-path-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let restricted_bin = root.join("restricted-bin");
        let homebrew_bin = root.join("homebrew-bin");
        std::fs::create_dir_all(&restricted_bin).expect("mkdir restricted");
        std::fs::create_dir_all(&homebrew_bin).expect("mkdir homebrew");

        // Place a non-executable file with the same name in restricted_bin; resolver must skip it.
        let non_exec = restricted_bin.join("fake-gh");
        std::fs::write(&non_exec, "#!/bin/sh\necho bad\n").expect("write non-exec");
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644))
            .expect("chmod 644");

        // Place a real executable in homebrew_bin
        let real_exec = homebrew_bin.join("fake-gh");
        std::fs::write(&real_exec, "#!/bin/sh\necho ok\n").expect("write exec");
        std::fs::set_permissions(&real_exec, std::fs::Permissions::from_mode(0o755))
            .expect("chmod 755");

        let base_path =
            std::env::join_paths([restricted_bin.as_path(), Path::new("/usr/bin")]).expect("join");
        let env = LocalCommandEnv::custom(Some(base_path), None, vec![homebrew_bin.clone()], None);

        let resolved = env.resolve_executable("fake-gh");
        assert!(resolved.resolved_from_search);
        assert_eq!(resolved.program, real_exec);
        let child_dirs: Vec<PathBuf> =
            std::env::split_paths(&resolved.path_env.expect("child PATH")).collect();
        assert!(child_dirs.contains(&homebrew_bin));

        // Missing binary falls back to original command string so spawn emits NotFound
        let missing = env.resolve_executable("definitely-not-installed-cli-xyz");
        assert!(!missing.resolved_from_search);
        assert_eq!(
            missing.program,
            PathBuf::from("definitely-not-installed-cli-xyz")
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn preserves_explicit_path_command_and_detects_symlink_to_forbidden_shell() {
        let root = std::env::temp_dir().join(format!(
            "pulse-hub-cmd-symlink-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let custom_dir = root.join("custom-bin");
        std::fs::create_dir_all(&custom_dir).expect("mkdir");

        let explicit = custom_dir.join("my-tool");
        let env =
            LocalCommandEnv::custom(Some(OsString::from("/usr/bin:/bin")), None, vec![], None);
        let resolved = env.resolve_executable(&explicit.to_string_lossy());
        assert!(!resolved.resolved_from_search);
        assert_eq!(resolved.program, explicit);
        let child_dirs: Vec<PathBuf> =
            std::env::split_paths(&resolved.path_env.expect("child PATH")).collect();
        assert!(child_dirs.contains(&custom_dir));

        let sh_link = custom_dir.join("innocent-name");
        if Path::new("/bin/sh").exists() {
            std::os::unix::fs::symlink("/bin/sh", &sh_link).expect("symlink to /bin/sh");
            assert!(is_resolved_command_forbidden_shell(&sh_link));
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_pathext_entries_and_defaults() {
        assert_eq!(
            parse_pathext_extensions(None),
            vec![".COM", ".EXE", ".BAT", ".CMD"]
        );
        assert_eq!(
            parse_pathext_extensions(Some(OsStr::new(".EXE;cmd;.BAT;"))),
            vec![".EXE", ".cmd", ".BAT"]
        );
    }
}
