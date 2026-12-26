use hub_contracts::artifact::{
    validate_artifact_source_url, ArtifactLiveStatus, WidgetArtifactKind,
};
use serde_json::json;
use widget_pkg::{WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPkgError};

#[test]
fn validates_optional_artifact_metadata_and_preserves_legacy_compatibility() {
    let legacy: WidgetManifest = serde_json::from_value(json!({
        "schemaVersion": "1.0",
        "id": "com.pulsehub.legacy",
        "name": "Legacy Card",
        "version": "0.1.0",
        "author": "test",
        "renderer": "schema",
        "defaultSize": { "w": 320, "h": 180 }
    }))
    .expect("deserialize legacy manifest");
    assert!(legacy.artifact.is_none());
    assert!(legacy.validate().is_ok());
    let serialized = serde_json::to_value(&legacy).expect("serialize legacy");
    assert!(serialized.get("artifact").is_none());

    let with_artifact: WidgetManifest = serde_json::from_value(json!({
        "schemaVersion": "1.0",
        "id": "com.pulsehub.artifact.design-doc",
        "name": "Architecture RFC",
        "version": "1.0.0",
        "author": "acp:canvas_deliver",
        "renderer": "schema",
        "defaultSize": { "w": 440, "h": 320 },
        "artifact": {
            "kind": "markdown",
            "sourceSessionId": "acp-abc12345",
            "artifactId": "design-doc",
            "version": 2,
            "sourceUrl": "https://github.com/One-h/pulse-hub/pull/174",
            "sourcePath": "/tmp/workspace/docs/rfc.md"
        }
    }))
    .expect("deserialize artifact manifest");
    assert!(with_artifact.validate().is_ok());
    let meta = with_artifact.artifact.as_ref().expect("artifact meta");
    assert_eq!(meta.kind, WidgetArtifactKind::Markdown);
    assert_eq!(meta.version, 2);
    assert_eq!(meta.source_session_id.as_deref(), Some("acp-abc12345"));

    let pkg = WidgetPackage {
        manifest: with_artifact.clone(),
        logic_js: Some("export function toContext(state) { return state; }".into()),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    let zip = pkg.export_zip_bytes().expect("export artifact zip");
    let restored = WidgetPackage::import_zip_bytes(&zip).expect("import artifact zip");
    assert_eq!(restored.manifest.artifact, with_artifact.artifact);
}

#[test]
fn rejects_unsafe_source_urls_and_invalid_artifact_metadata() {
    for bad_url in [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "ftp://example.com/file",
        "vbscript:msgbox(1)",
        "http://169.254.169.254/latest/meta-data/",
        "   ",
        "https://example.com/path\nwith-newline",
    ] {
        assert!(
            validate_artifact_source_url(bad_url).is_err(),
            "expected sourceUrl '{bad_url}' to be rejected"
        );
    }

    assert_eq!(
        validate_artifact_source_url("https://github.com/One-h/pulse-hub/pull/174").unwrap(),
        "https://github.com/One-h/pulse-hub/pull/174"
    );
    assert_eq!(
        validate_artifact_source_url("http://127.0.0.1:8080/report").unwrap(),
        "http://127.0.0.1:8080/report"
    );

    let bad_version = WidgetArtifactMeta {
        kind: WidgetArtifactKind::Pr,
        source_session_id: None,
        artifact_id: "pr-174".into(),
        version: 0,
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_proposal: None,
        live_status: ArtifactLiveStatus::Static,
        archived_at: None,
        archived_from_canvas_id: None,
        schedule_id: None,
        series_key: None,
    };
    assert!(matches!(
        bad_version.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    let empty_id = WidgetArtifactMeta {
        kind: WidgetArtifactKind::Rich,
        source_session_id: None,
        artifact_id: "   ".into(),
        version: 1,
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_proposal: None,
        live_status: ArtifactLiveStatus::Static,
        archived_at: None,
        archived_from_canvas_id: None,
        schedule_id: None,
        series_key: None,
    };
    assert!(matches!(
        empty_id.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));

    let bad_session = WidgetArtifactMeta {
        kind: WidgetArtifactKind::Html,
        source_session_id: Some("bad\nsession".into()),
        artifact_id: "proto".into(),
        version: 1,
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_proposal: None,
        live_status: ArtifactLiveStatus::Static,
        archived_at: None,
        archived_from_canvas_id: None,
        schedule_id: None,
        series_key: None,
    };
    assert!(matches!(
        bad_session.validate(),
        Err(WidgetPkgError::InvalidManifest(_))
    ));
}
