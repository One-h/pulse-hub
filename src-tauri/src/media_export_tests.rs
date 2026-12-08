use crate::commands::{
    resolve_exported_media_path_in_dir, save_exported_media_bytes_to_dir,
    validate_exported_media_filename, MAX_EXPORTED_MEDIA_BYTES,
};
use std::path::PathBuf;
use uuid::Uuid;

fn make_temp_dir(label: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-media-export-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn validate_filename_accepts_safe_mp4_and_webm() {
    assert_eq!(
        validate_exported_media_filename("living-graph-replay.mp4").unwrap(),
        "living-graph-replay.mp4"
    );
    assert_eq!(
        validate_exported_media_filename("issue_278.fork-1-replay.WEBM").unwrap(),
        "issue_278.fork-1-replay.webm"
    );
}

#[test]
fn validate_filename_blocks_path_traversal_and_unsafe_chars() {
    let bad_names = [
        "",
        "   ",
        "../escape.mp4",
        "..\\escape.webm",
        "sub/video.mp4",
        "sub\\video.webm",
        ".hidden.mp4",
        "foo..bar.mp4",
        "C:evil.mp4",
        "bad\0name.mp4",
        "bad\nname.mp4",
        " leading.mp4",
        "trailing.mp4 ",
        "name with spaces.mp4",
        "-leading-dash.mp4",
        "a/b/c.webm",
    ];
    for name in bad_names {
        assert!(
            validate_exported_media_filename(name).is_err(),
            "must reject unsafe filename: {name:?}"
        );
    }

    let oversized_name = format!("{}.mp4", "a".repeat(130));
    assert!(validate_exported_media_filename(&oversized_name).is_err());
}

#[test]
fn validate_filename_blocks_disallowed_extensions() {
    let bad_exts = [
        "replay.mov",
        "replay.gif",
        "replay.avi",
        "replay.html",
        "replay.js",
        "replay.sh",
        "replay.mp4.exe",
        "replay",
        ".mp4",
    ];
    for name in bad_exts {
        assert!(
            validate_exported_media_filename(name).is_err(),
            "must reject disallowed extension: {name:?}"
        );
    }
}

#[test]
fn save_exported_media_persists_valid_file_and_rejects_empty_or_oversized() {
    let dir = make_temp_dir("persist");

    let empty_err = save_exported_media_bytes_to_dir(&dir, "demo-replay.mp4", &[])
        .expect_err("empty payload must fail");
    assert!(empty_err.contains("empty"));

    let oversized = vec![0u8; MAX_EXPORTED_MEDIA_BYTES + 1];
    let size_err = save_exported_media_bytes_to_dir(&dir, "demo-replay.webm", &oversized)
        .expect_err("oversized payload must fail");
    assert!(size_err.contains("maximum size"));

    let payload = b"\x1a\x45\xdf\xa3mock-webm-header-bytes";
    let saved = save_exported_media_bytes_to_dir(&dir, "graph-demo-replay.webm", payload)
        .expect("valid webm should persist");
    assert_eq!(saved.filename, "graph-demo-replay.webm");
    assert_eq!(saved.size_bytes, payload.len());
    let disk_bytes = std::fs::read(&saved.path).expect("read persisted file");
    assert_eq!(disk_bytes, payload);

    // Confirm reveal containment accepts the saved file and rejects outside paths
    let resolved = resolve_exported_media_path_in_dir(&dir, &saved.path)
        .expect("saved file inside export dir must resolve");
    assert!(resolved.is_file());

    let outside_dir = make_temp_dir("outside");
    let outside_file = outside_dir.join("sneaky.mp4");
    std::fs::write(&outside_file, b"outside").expect("write outside file");
    let escape_err = resolve_exported_media_path_in_dir(&dir, &outside_file.to_string_lossy())
        .expect_err("file outside export dir must be rejected");
    assert!(escape_err.contains("outside"));

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&outside_dir);
}
