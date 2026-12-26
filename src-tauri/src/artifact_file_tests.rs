use crate::commands::default_artifact_export_filename;
use agent_workspace::extract_artifact_export_content;
use hub_app::remove_managed_artifact_file_if_owned;
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use serde_json::json;
use std::path::PathBuf;
use uuid::Uuid;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-art-file-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_artifact_pkg(
    kind: WidgetArtifactKind,
    artifact_id: &str,
    source_path: Option<&str>,
    source_managed: Option<bool>,
    view_html: Option<&str>,
) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: format!("com.pulsehub.artifact.{artifact_id}"),
            name: "Artifact File Test".into(),
            version: "0.1.0".into(),
            author: "acp:canvas_deliver".into(),
            renderer: match kind {
                WidgetArtifactKind::Html => RendererKind::HtmlSandbox,
                _ => RendererKind::Schema,
            },
            default_size: WidgetSize { w: 420, h: 320 },
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: Some(WidgetArtifactMeta {
                kind,
                source_session_id: None,
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: source_path.map(ToString::to_string),
                source_mtime_ms: None,
                source_hash: None,
                source_managed,
                live_proposal: None,
                live_status: ArtifactLiveStatus::Static,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        },
        logic_js: None,
        view_js: if kind == WidgetArtifactKind::Html {
            String::new()
        } else {
            "export function render() { return false; }".into()
        },
        view_html: view_html.map(ToString::to_string),
    }
}

#[test]
fn default_export_filename_preserves_valid_source_name_and_falls_back_cleanly() {
    let md_pkg = make_artifact_pkg(
        WidgetArtifactKind::Markdown,
        "perf-report",
        Some("/Users/dev/docs/Q4-Audit.markdown"),
        Some(false),
        None,
    );
    assert_eq!(
        default_artifact_export_filename(&md_pkg, "md"),
        "Q4-Audit.markdown"
    );

    let html_pkg = make_artifact_pkg(
        WidgetArtifactKind::Html,
        "proto-1",
        None,
        None,
        Some("<h1>Hi</h1>"),
    );
    assert_eq!(
        default_artifact_export_filename(&html_pkg, "html"),
        "proto-1.html"
    );

    let state = json!({
        "blocks": [
            { "type": "markdown", "content": "# Hello World" }
        ]
    });
    let (exported_md, ext) =
        extract_artifact_export_content(&md_pkg, Some(&state)).expect("extract md");
    assert_eq!(ext, "md");
    assert_eq!(exported_md, "# Hello World");

    let (exported_html, html_ext) =
        extract_artifact_export_content(&html_pkg, None).expect("extract html");
    assert_eq!(html_ext, "html");
    assert_eq!(exported_html, "<h1>Hi</h1>");
}

#[test]
fn remove_managed_artifact_deletes_owned_file_and_never_touches_external_file() {
    let root = make_temp_dir("cleanup");
    let artifacts_dir = root.join("artifacts");
    let canvas_dir = artifacts_dir.join("default");
    let external_dir = root.join("user-repo");
    std::fs::create_dir_all(&canvas_dir).unwrap();
    std::fs::create_dir_all(&external_dir).unwrap();

    let managed_file = canvas_dir.join("owned.md");
    std::fs::write(&managed_file, "# Managed").unwrap();
    let managed_pkg = make_artifact_pkg(
        WidgetArtifactKind::Markdown,
        "owned",
        Some(managed_file.to_string_lossy().as_ref()),
        Some(true),
        None,
    );
    remove_managed_artifact_file_if_owned(&artifacts_dir, &managed_pkg);
    assert!(
        !managed_file.exists(),
        "managed file inside artifacts_dir should be removed on delete"
    );

    let external_file = external_dir.join("keep-me.md");
    std::fs::write(&external_file, "# User File").unwrap();
    let external_pkg = make_artifact_pkg(
        WidgetArtifactKind::Markdown,
        "keep-me",
        Some(external_file.to_string_lossy().as_ref()),
        Some(false),
        None,
    );
    remove_managed_artifact_file_if_owned(&artifacts_dir, &external_pkg);
    assert!(
        external_file.exists(),
        "external user file must NEVER be deleted"
    );

    // Even if sourceManaged were tampered to true, containment check blocks deleting outside artifacts_dir
    let sneaky_pkg = make_artifact_pkg(
        WidgetArtifactKind::Markdown,
        "sneaky",
        Some(external_file.to_string_lossy().as_ref()),
        Some(true),
        None,
    );
    remove_managed_artifact_file_if_owned(&artifacts_dir, &sneaky_pkg);
    assert!(
        external_file.exists(),
        "containment check must prevent deleting files outside artifacts_dir"
    );

    let _ = std::fs::remove_dir_all(&root);
}
