use hub_contracts::desktop::ResolvedLocale;

pub(crate) fn parse_locale_hint(raw: &str) -> ResolvedLocale {
    let normalized = raw.trim().replace('_', "-").to_ascii_lowercase();
    if normalized.starts_with("zh") {
        ResolvedLocale::ZhCn
    } else {
        ResolvedLocale::EnUs
    }
}

fn is_neutral_posix_locale(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "c"
        || lower == "posix"
        || lower.starts_with("c.")
        || lower.starts_with("posix.")
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_apple_languages_output(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(trimmed);
    for segment in inner.split([',', '\n']) {
        let token = segment.trim().trim_matches('"').trim_matches('\'').trim();
        if !is_neutral_posix_locale(token) {
            return Some(token);
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_apple_locale_output(raw: &str) -> Option<&str> {
    let token = raw.trim().trim_matches('"').trim_matches('\'').trim();
    (!is_neutral_posix_locale(token)).then_some(token)
}

#[cfg(target_os = "macos")]
fn detect_macos_system_locale() -> Option<ResolvedLocale> {
    fn read_global_default(key: &str) -> Option<String> {
        let output = std::process::Command::new("/usr/bin/defaults")
            .args(["read", "-g", key])
            .output()
            .or_else(|_| {
                std::process::Command::new("defaults")
                    .args(["read", "-g", key])
                    .output()
            })
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8(output.stdout).ok()
    }

    if let Some(raw) = read_global_default("AppleLanguages") {
        if let Some(primary) = parse_macos_apple_languages_output(&raw) {
            return Some(parse_locale_hint(primary));
        }
    }
    if let Some(raw) = read_global_default("AppleLocale") {
        if let Some(locale) = parse_macos_apple_locale_output(&raw) {
            return Some(parse_locale_hint(locale));
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_system_locale() -> Option<ResolvedLocale> {
    None
}

fn detect_system_locale_with_sources<E, F>(mut env_var: E, os_fallback: F) -> ResolvedLocale
where
    E: FnMut(&str) -> Option<String>,
    F: FnOnce() -> Option<ResolvedLocale>,
{
    for key in ["PULSE_HUB_LOCALE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Some(val) = env_var(key) {
            let trimmed = val.trim();
            if !is_neutral_posix_locale(trimmed) {
                return parse_locale_hint(trimmed);
            }
        }
    }
    os_fallback().unwrap_or(ResolvedLocale::EnUs)
}

pub fn detect_system_locale() -> ResolvedLocale {
    detect_system_locale_with_sources(|key| std::env::var(key).ok(), detect_macos_system_locale)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_macos_apple_languages_and_apple_locale_outputs() {
        assert_eq!(
            parse_macos_apple_languages_output("(\n    \"zh-Hans-CN\",\n    \"en-US\"\n)\n"),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\n    \"en-US\",\n    \"zh-Hans-CN\"\n)\n"),
            Some("en-US")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\"zh-Hant-TW\", \"en\")"),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\n    en\n)"),
            Some("en")
        );
        assert_eq!(parse_macos_apple_languages_output("(\n)"), None);
        assert_eq!(parse_macos_apple_languages_output("   "), None);

        assert_eq!(parse_macos_apple_locale_output("zh_CN\n"), Some("zh_CN"));
        assert_eq!(
            parse_macos_apple_locale_output("\"en_US@rg=cnzzzz\"\n"),
            Some("en_US@rg=cnzzzz")
        );
        assert_eq!(parse_macos_apple_locale_output("C.UTF-8\n"), None);
        assert_eq!(parse_macos_apple_locale_output("POSIX\n"), None);
    }

    #[test]
    fn system_locale_prioritizes_env_vars_and_uses_os_fallback_when_unset() {
        // 1. PULSE_HUB_LOCALE overrides OS fallback and lower-priority env vars
        let resolved = detect_system_locale_with_sources(
            |k| match k {
                "PULSE_HUB_LOCALE" => Some("en-US".into()),
                "LANG" => Some("zh_CN.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::ZhCn),
        );
        assert_eq!(resolved, ResolvedLocale::EnUs);

        // 2. LANG=zh_CN.UTF-8 takes precedence over en-US OS fallback
        let resolved_lang = detect_system_locale_with_sources(
            |k| match k {
                "LANG" => Some("zh_CN.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::EnUs),
        );
        assert_eq!(resolved_lang, ResolvedLocale::ZhCn);

        // 3. Unset or C/POSIX env vars fall through to OS fallback (macOS GUI process case)
        let resolved_gui = detect_system_locale_with_sources(
            |k| match k {
                "LC_ALL" => Some("C".into()),
                "LANG" => Some("POSIX.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::ZhCn),
        );
        assert_eq!(resolved_gui, ResolvedLocale::ZhCn);

        // 4. Missing env vars + unavailable OS fallback safely degrade to en-US
        let resolved_default = detect_system_locale_with_sources(|_| None, || None);
        assert_eq!(resolved_default, ResolvedLocale::EnUs);
    }

    #[test]
    fn parses_locale_hints_into_resolved_locale() {
        assert_eq!(parse_locale_hint("zh"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("zh-Hans-CN"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("zh_TW.UTF-8"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("en-GB"), ResolvedLocale::EnUs);
        assert_eq!(parse_locale_hint("fr-FR"), ResolvedLocale::EnUs);
    }
}
