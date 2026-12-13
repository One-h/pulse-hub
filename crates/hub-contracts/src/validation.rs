use std::net::IpAddr;

/// Cloud metadata IP explicitly blocked by security guardrails.
pub const CLOUD_METADATA_HOST: &str = "169.254.169.254";

/// Returns true if a string contains forbidden control characters (`\r`, `\n`, `\0`).
pub fn contains_control_chars(value: &str) -> bool {
    value.chars().any(|c| matches!(c, '\r' | '\n' | '\0'))
}

/// Returns true if the host is the cloud instance metadata IP (169.254.169.254).
pub fn is_cloud_metadata_host(host: &str) -> bool {
    let trimmed = host.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed == CLOUD_METADATA_HOST {
        return true;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return ip.to_string() == CLOUD_METADATA_HOST;
    }
    false
}
