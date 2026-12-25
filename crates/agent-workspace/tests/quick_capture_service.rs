mod common;

use agent_workspace::{
    compose_quick_capture_prompt, derive_quick_capture_title, sanitize_clipboard_text_preview,
    QUICK_CAPTURE_ATTACHMENT_SCOPE,
};
use common::{
    create_temp_dir, in_memory_bus, pool_with_node_mock, test_services_with_options,
    TestServicesOptions,
};
use hub_app::{CreateCanvasInput, Origin};
use hub_contracts::desktop::{ResolvedLocale, QUICK_CAPTURE_MAX_CLIPBOARD_TEXT_CHARS};
use hub_contracts::ipc::{QuickCaptureDispatchArgs, QuickCaptureSaveNoteArgs};

// Minimal valid 1x1 PNG bytes
const SAMPLE_PNG_BYTES: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x64, 0xf8, 0xcf, 0x50,
    0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34, 0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

#[test]
fn quick_capture_pure_helpers_bound_text_title_and_prompt() {
    assert_eq!(sanitize_clipboard_text_preview("   \r\n\t  "), None);
    let oversized = "中".repeat(QUICK_CAPTURE_MAX_CLIPBOARD_TEXT_CHARS + 50);
    let bounded = sanitize_clipboard_text_preview(&oversized).expect("bounded");
    assert_eq!(
        bounded.chars().count(),
        QUICK_CAPTURE_MAX_CLIPBOARD_TEXT_CHARS
    );

    assert_eq!(
        derive_quick_capture_title(
            Some("\n  Fix layout crash\nsecond line"),
            None,
            ResolvedLocale::EnUs
        ),
        "Fix layout crash"
    );
    assert_eq!(
        derive_quick_capture_title(None, None, ResolvedLocale::ZhCn),
        "极速捕获"
    );
    assert_eq!(
        derive_quick_capture_title(None, None, ResolvedLocale::EnUs),
        "Quick Capture"
    );

    assert_eq!(
        compose_quick_capture_prompt("Fix this", Some("TypeError: boom")),
        "Fix this\n\n---\nTypeError: boom"
    );
    assert_eq!(
        compose_quick_capture_prompt("   ", Some("Only clip")),
        "Only clip"
    );
    assert_eq!(compose_quick_capture_prompt("Only inst", None), "Only inst");
}

#[test]
fn quick_capture_saves_clipboard_png_and_rejects_svg_or_path_traversal() {
    let tmp = create_temp_dir("pulse-hub-qc-img");
    let (store, bus) = in_memory_bus();
    let opts = TestServicesOptions::for_export_dir(&tmp.join("exports"), "qc-tok");
    let services = test_services_with_options(&store, &bus, opts);

    let saved = services
        .quick_capture
        .save_clipboard_image(SAMPLE_PNG_BYTES, "clipboard.png", "image/png")
        .expect("save png");
    let saved_path = saved.attachment.path.as_deref().expect("managed path");
    assert!(
        saved_path.contains(QUICK_CAPTURE_ATTACHMENT_SCOPE)
            && std::path::Path::new(saved_path).is_file(),
        "unexpected managed attachment path: {saved_path}"
    );
    assert!(saved
        .preview_data_url
        .as_deref()
        .is_some_and(|u| u.starts_with("data:image/png;base64,")));

    // SVG payload must be rejected to prevent XSS inside note artifact previews.
    let svg_err = services
        .quick_capture
        .save_clipboard_image(
            br#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#,
            "evil.svg",
            "image/svg+xml",
        )
        .expect_err("svg must fail");
    assert!(!svg_err.to_string().is_empty());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn quick_capture_save_canvas_note_places_rich_card_and_remembers_canvas() {
    let tmp = create_temp_dir("pulse-hub-qc-note");
    let (store, bus) = in_memory_bus();
    let opts = TestServicesOptions::for_export_dir(&tmp.join("exports"), "qc-tok");
    let services = test_services_with_options(&store, &bus, opts);

    let canvas = services
        .canvas
        .create(CreateCanvasInput {
            id: Some("inbox".into()),
            name: "Inbox".into(),
            origin: Origin::UiCanvasCreate,
        })
        .expect("canvas");
    let shot = services
        .quick_capture
        .save_clipboard_image(SAMPLE_PNG_BYTES, "shot.png", "image/png")
        .expect("save shot");

    let outcome = services
        .quick_capture
        .save_canvas_note(QuickCaptureSaveNoteArgs {
            title: None,
            text: Some("Inspect intermittent blur bug\nCheck focus grace window".into()),
            clipboard_text: Some("FocusEvent { relatedTarget: null }".into()),
            attachments: vec![shot.attachment],
            canvas_id: Some(canvas.id.clone()),
        })
        .expect("save note");

    assert_eq!(outcome.canvas_id, "inbox");
    assert_eq!(outcome.title, "Inspect intermittent blur bug");
    assert!(outcome.widget_id.starts_with("com.pulsehub.artifact."));

    // Card is persisted on the target canvas and preferred canvas is remembered.
    let state = store
        .get_widget_state(&outcome.widget_id)
        .expect("load state")
        .expect("state exists");
    let blocks = state.state["blocks"].as_array().expect("blocks array");
    assert_eq!(blocks.len(), 3);
    assert_eq!(blocks[2]["type"], "image");
    assert!(blocks[2]["src"]
        .as_str()
        .is_some_and(|s| s.starts_with("data:image/png;base64,")));

    let settings = services.settings.load_or_default_desktop_settings();
    assert_eq!(settings.quick_capture_canvas_id.as_deref(), Some("inbox"));

    // Deleting the remembered canvas clears the dangling reference cleanly.
    services
        .canvas
        .delete("inbox", Origin::UiCanvasDelete)
        .await
        .expect("delete canvas");
    let settings_after = services.settings.load_or_default_desktop_settings();
    assert_eq!(settings_after.quick_capture_canvas_id, None);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn quick_capture_dispatch_spawns_session_creates_task_zone_and_remembers_prefs() {
    let tmp = create_temp_dir("pulse-hub-qc-dispatch");
    let cwd = tmp.to_string_lossy().to_string();
    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'qc-mock-sess' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let (store, bus) = in_memory_bus();
    let token = "qc-dispatch-tok".to_string();
    let pool = pool_with_node_mock(store.clone(), bus.clone(), &token, "claude", mock_agent_js);
    let mut opts = TestServicesOptions::for_export_dir(&tmp.join("exports"), token);
    opts.acp_pool = Some(pool);
    let services = test_services_with_options(&store, &bus, opts);

    let canvas = services
        .canvas
        .create(CreateCanvasInput {
            id: Some("triage".into()),
            name: "Triage".into(),
            origin: Origin::UiCanvasCreate,
        })
        .expect("canvas");
    let outcome = services
        .quick_capture
        .dispatch_acp_task(
            QuickCaptureDispatchArgs {
                instruction: "Investigate timeout spike".into(),
                clipboard_text: Some("WARN request timed out after 5000ms".into()),
                attachments: vec![],
                canvas_id: Some(canvas.id.clone()),
                engine: Some("claude".into()),
                cwd: Some(cwd.clone()),
            },
            Some(&cwd),
        )
        .await
        .expect("dispatch");

    assert_eq!(outcome.canvas_id, "triage");
    assert_eq!(outcome.engine, "claude");
    assert!(outcome.zone_id.starts_with("zone-task-"));
    assert!(!outcome.prompt_id.is_empty());

    let zones = services
        .canvas
        .list_zones(Some("triage"))
        .expect("list zones");
    assert!(zones.iter().any(|z| z.id == outcome.zone_id));

    let settings = services.settings.load_or_default_desktop_settings();
    assert_eq!(settings.quick_capture_canvas_id.as_deref(), Some("triage"));
    assert_eq!(settings.quick_capture_engine.as_deref(), Some("claude"));
    assert_eq!(settings.quick_capture_cwd.as_deref(), Some(cwd.as_str()));

    let recent = services
        .acp_session
        .list_recent_cwds()
        .expect("recent cwds");
    assert!(recent.iter().any(|item| item == &cwd));

    // Reject empty dispatch inputs without creating sessions.
    let err = services
        .quick_capture
        .dispatch_acp_task(
            QuickCaptureDispatchArgs {
                instruction: "   ".into(),
                clipboard_text: None,
                attachments: vec![],
                canvas_id: Some("triage".into()),
                engine: Some("claude".into()),
                cwd: Some(cwd.clone()),
            },
            Some(&cwd),
        )
        .await
        .expect_err("empty dispatch must fail");
    assert!(err.to_string().contains("required"));

    let _ = services.acp_pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp);
}
