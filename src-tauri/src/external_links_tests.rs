use crate::platform::{open_external_url, validate_external_url};

#[test]
fn validate_external_url_allows_http_https_and_mailto() {
    assert_eq!(
        validate_external_url("https://github.com/One-h/pulse-hub/issues/176").unwrap(),
        "https://github.com/One-h/pulse-hub/issues/176"
    );
    assert_eq!(
        validate_external_url("http://127.0.0.1:4820/docs?tab=overview#links").unwrap(),
        "http://127.0.0.1:4820/docs?tab=overview#links"
    );
    assert_eq!(
        validate_external_url("  HTTPS://Example.COM/Path?a=1  ").unwrap(),
        "https://example.com/Path?a=1"
    );
    assert_eq!(
        validate_external_url("mailto:support@example.com?subject=Hello").unwrap(),
        "mailto:support@example.com?subject=Hello"
    );
}

#[test]
fn validate_external_url_rejects_disallowed_schemes() {
    let blocked = [
        "file:///etc/passwd",
        "file://localhost/etc/hosts",
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "ftp://example.com/archive.zip",
        "blob:https://example.com/uuid",
        "about:blank",
        "tauri://localhost/index.html",
        "custom-app://launch?arg=1",
    ];

    for raw in blocked {
        let err = validate_external_url(raw).expect_err(&format!("must reject {raw}"));
        assert!(
            err.to_lowercase().contains("disallowed") || err.to_lowercase().contains("invalid"),
            "unexpected error for {raw}: {err}"
        );
    }
}

#[test]
fn validate_external_url_rejects_empty_malformed_and_control_chars() {
    let invalid = [
        "",
        "   ",
        "not a url",
        "/relative/path",
        "//example.com/protocol-relative",
        "https://",
        "http:///missing-host",
        "mailto:",
        "mailto:   ",
        "mailto:?subject=missing-recipient",
        "https://example.com\nopen",
        "https://example.com\r\n",
        "ht\ttps://example.com",
        "https://example.com/\0null",
        "https://example.com/\x1fctrl",
        "https://example.com/\x7fdel",
    ];

    for raw in invalid {
        assert!(
            validate_external_url(raw).is_err(),
            "must reject invalid url: {raw:?}"
        );
    }
}

#[test]
fn validate_external_url_rejects_excessively_long_url() {
    let huge = format!("https://example.com/{}", "a".repeat(9000));
    let err = validate_external_url(&huge).expect_err("must reject overly long url");
    assert!(err.contains("maximum allowed length"), "got: {err}");
}

#[test]
fn open_external_url_rejects_unsafe_urls_before_spawning_os_handler() {
    assert!(open_external_url("javascript:alert(1)").is_err());
    assert!(open_external_url("file:///etc/passwd").is_err());
    assert!(open_external_url("data:text/plain,hello").is_err());
    assert!(open_external_url("   ").is_err());
    assert!(open_external_url("https://example.com\n").is_err());
}
