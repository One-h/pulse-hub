use agent_workspace::{
    build_acp_prompt_content_blocks, decode_base64, detect_safe_raster_image_mime, encode_base64,
    extract_raster_image_dimensions, parse_prompt_capabilities, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, remove_managed_session_attachments,
    save_managed_attachment_bytes, AcpSessionPool, AcpSessionSpec,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    validate_acp_prompt_attachments, AcpAttachmentKind, AcpPermissionMode, AcpPromptAttachment,
    AcpPromptCapabilities, AcpSessionCardRecord, AcpSessionStatus, ACP_MAX_ATTACHMENTS_PER_PROMPT,
    ACP_MAX_FILE_ATTACHMENT_BYTES, ACP_MAX_IMAGE_ATTACHMENT_BYTES, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;
use uuid::Uuid;

// Minimal valid 2x3 RGBA PNG bytes
fn sample_png_bytes() -> Vec<u8> {
    // 1x1 PNG header patched to 2x3 IHDR is enough for signature + IHDR dimension tests,
    // use a genuinely valid 1x1 transparent PNG so decoders & browsers accept it too.
    decode_base64(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    )
    .expect("valid sample png")
}

fn temp_test_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-{prefix}-{}",
        &Uuid::new_v4().simple().to_string()[..10]
    ));
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

fn test_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn make_session_record(session_id: &str, engine: &str, cwd: &str) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title: format!("{engine} · attachments"),
        engine: engine.to_string(),
        command: None,
        args: Vec::new(),
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1000,
        updated_at: 1000,
    }
}

#[test]
fn parses_prompt_capabilities_and_roundtrips_base64_and_png_dimensions() {
    let full = parse_prompt_capabilities(&json!({
        "protocolVersion": 1,
        "agentCapabilities": {
            "loadSession": true,
            "promptCapabilities": {
                "image": true,
                "audio": false,
                "embeddedContext": true
            }
        }
    }));
    assert_eq!(
        full,
        AcpPromptCapabilities {
            image: true,
            audio: false,
            embedded_context: true,
        }
    );

    let missing = parse_prompt_capabilities(&json!({ "protocolVersion": 1 }));
    assert_eq!(missing, AcpPromptCapabilities::default());

    let png = sample_png_bytes();
    assert_eq!(detect_safe_raster_image_mime(&png), Some("image/png"));
    assert_eq!(
        extract_raster_image_dimensions(&png, "image/png"),
        Some((1, 1))
    );
    assert_eq!(decode_base64(&encode_base64(&png)).expect("roundtrip"), png);
    assert!(decode_base64("not!valid!b64").is_err());
}

#[test]
fn enforces_security_boundaries_for_svg_xss_path_traversal_and_limits() {
    let root = temp_test_dir("att-sec");
    let managed_root = root.join("managed");
    let outside_dir = root.join("outside");
    std::fs::create_dir_all(&managed_root).expect("managed");
    std::fs::create_dir_all(&outside_dir).expect("outside");

    let png = sample_png_bytes();
    let saved_img = save_managed_attachment_bytes(
        &managed_root,
        "../../escape-session",
        "../shot.png",
        "image/png",
        &png,
        Some(AcpAttachmentKind::Image),
    )
    .expect("save safe png");
    let saved_path = PathBuf::from(saved_img.path.as_deref().expect("managed path"));
    assert!(
        saved_path.starts_with(std::fs::canonicalize(&managed_root).expect("canon")),
        "saved image must remain inside managed root even with traversal characters"
    );
    assert_eq!(saved_img.width, Some(1));
    assert_eq!(saved_img.height, Some(1));

    // Safe preview read succeeds for managed PNG
    let preview_url =
        read_managed_image_preview_data_url(&managed_root, &saved_path).expect("safe preview");
    assert!(preview_url.starts_with("data:image/png;base64,"));

    // Outside file must be blocked (path traversal defense)
    let outside_png = outside_dir.join("secret.png");
    std::fs::write(&outside_png, &png).expect("write outside png");
    assert!(
        read_managed_image_preview_data_url(&managed_root, &outside_png).is_err(),
        "preview reader must reject files outside managed directory"
    );
    let traversal_attempt = managed_root.join("../outside/secret.png");
    assert!(
        read_managed_image_preview_data_url(&managed_root, &traversal_attempt).is_err(),
        "preview reader must reject ../ traversal"
    );

    // SVG / HTML must be rejected as image attachment and as preview
    let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
    assert!(
        save_managed_attachment_bytes(
            &managed_root,
            "sess-1",
            "evil.svg",
            "image/svg+xml",
            svg_bytes,
            Some(AcpAttachmentKind::Image),
        )
        .is_err(),
        "SVG must be rejected when attached as image"
    );
    let disguised_svg_path = managed_root.join("sess-1").join("fake.png");
    std::fs::create_dir_all(disguised_svg_path.parent().unwrap()).expect("dir");
    std::fs::write(&disguised_svg_path, svg_bytes).expect("write disguised svg");
    assert!(
        read_managed_image_preview_data_url(&managed_root, &disguised_svg_path).is_err(),
        "preview reader must reject SVG disguised with .png extension"
    );
    let outside_fake_png = outside_dir.join("disguised.png");
    std::fs::write(&outside_fake_png, b"<html><script>alert(1)</script></html>")
        .expect("write disguised html");
    assert!(
        prepare_attachment_from_local_path(&managed_root, "sess-1", &outside_fake_png).is_err(),
        "local path picker must reject HTML disguised as .png"
    );

    // SVG picked as a plain file is classified as `File` (never `Image`), so agent can inspect source safely
    let real_svg = outside_dir.join("icon.svg");
    std::fs::write(&real_svg, svg_bytes).expect("write svg");
    let svg_file =
        prepare_attachment_from_local_path(&managed_root, "sess-1", &real_svg).expect("svg file");
    assert_eq!(svg_file.kind, AcpAttachmentKind::File);

    // Validation limits: count > max, image > 10MB, file > 20MB, SVG with kind=Image
    let too_many: Vec<AcpPromptAttachment> = (0..=ACP_MAX_ATTACHMENTS_PER_PROMPT)
        .map(|i| AcpPromptAttachment {
            id: format!("a-{i}"),
            kind: AcpAttachmentKind::File,
            name: format!("f{i}.txt"),
            mime_type: "text/plain".into(),
            size_bytes: 12,
            path: None,
            width: None,
            height: None,
        })
        .collect();
    assert!(validate_acp_prompt_attachments(&too_many).is_err());

    let oversized_img = AcpPromptAttachment {
        id: "big-img".into(),
        kind: AcpAttachmentKind::Image,
        name: "huge.png".into(),
        mime_type: "image/png".into(),
        size_bytes: ACP_MAX_IMAGE_ATTACHMENT_BYTES + 1,
        path: None,
        width: None,
        height: None,
    };
    assert!(validate_acp_prompt_attachments(&[oversized_img]).is_err());

    let oversized_file = AcpPromptAttachment {
        id: "big-file".into(),
        kind: AcpAttachmentKind::File,
        name: "huge.zip".into(),
        mime_type: "application/zip".into(),
        size_bytes: ACP_MAX_FILE_ATTACHMENT_BYTES + 1,
        path: None,
        width: None,
        height: None,
    };
    assert!(validate_acp_prompt_attachments(&[oversized_file]).is_err());

    // Cleanup removes only target session directory
    let sess_a = save_managed_attachment_bytes(
        &managed_root,
        "sess-clean-a",
        "a.png",
        "image/png",
        &png,
        Some(AcpAttachmentKind::Image),
    )
    .expect("sess a");
    let sess_b = save_managed_attachment_bytes(
        &managed_root,
        "sess-clean-b",
        "b.png",
        "image/png",
        &png,
        Some(AcpAttachmentKind::Image),
    )
    .expect("sess b");
    remove_managed_session_attachments(&managed_root, "sess-clean-a");
    assert!(!PathBuf::from(sess_a.path.unwrap()).exists());
    assert!(PathBuf::from(sess_b.path.unwrap()).exists());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn builds_multimodal_blocks_and_safe_fallback_without_silently_dropping() {
    let dir = temp_test_dir("att-blocks");
    let managed = dir.join("managed");
    let png = sample_png_bytes();
    let img = save_managed_attachment_bytes(
        &managed,
        "s1",
        "ui-bug.png",
        "image/png",
        &png,
        Some(AcpAttachmentKind::Image),
    )
    .expect("save png");

    let code_path = dir.join("main.rs");
    std::fs::write(&code_path, "fn main() { println!(\"hello\"); }\n").expect("write rs");
    let code_att =
        prepare_attachment_from_local_path(&managed, "s1", &code_path).expect("prepare rs");

    let bin_path = dir.join("report.pdf");
    std::fs::write(&bin_path, b"%PDF-1.7\n\x00\x01binary").expect("write pdf");
    let bin_att =
        prepare_attachment_from_local_path(&managed, "s1", &bin_path).expect("prepare pdf");

    // 1. Engine supporting both image & embeddedContext
    let full_caps = AcpPromptCapabilities {
        image: true,
        audio: false,
        embedded_context: true,
    };
    let built_full = build_acp_prompt_content_blocks(
        "Check these",
        &[img.clone(), code_att.clone(), bin_att.clone()],
        &full_caps,
    )
    .expect("build full blocks");
    assert_eq!(built_full.degraded_images, 0);
    assert_eq!(built_full.degraded_files, 0);
    assert_eq!(built_full.blocks.len(), 4);
    assert_eq!(built_full.blocks[0]["type"], "text");
    assert_eq!(built_full.blocks[1]["type"], "image");
    assert_eq!(built_full.blocks[1]["mimeType"], "image/png");
    assert_eq!(built_full.blocks[1]["data"], encode_base64(&png));
    assert_eq!(built_full.blocks[2]["type"], "resource");
    assert!(built_full.blocks[2]["resource"]["text"]
        .as_str()
        .unwrap_or_default()
        .contains("fn main()"));
    assert_eq!(built_full.blocks[3]["type"], "resource_link");
    assert_eq!(built_full.blocks[3]["name"], "report.pdf");

    // 2. Engine WITHOUT image or embeddedContext: explicit local path fallback, zero silent drops
    let minimal_caps = AcpPromptCapabilities::default();
    let built_fallback =
        build_acp_prompt_content_blocks("", &[img.clone(), code_att.clone()], &minimal_caps)
            .expect("build fallback blocks");
    assert_eq!(built_fallback.degraded_images, 1);
    assert_eq!(built_fallback.degraded_files, 1);
    assert!(
        !built_fallback.blocks.iter().any(|b| b["type"] == "image"),
        "must not emit native image block when promptCapabilities.image is false"
    );
    let fallback_text = built_fallback.blocks[0]["text"]
        .as_str()
        .unwrap_or_default();
    assert!(
        fallback_text.contains(img.path.as_deref().unwrap()),
        "fallback text must include image local path"
    );
    assert!(
        fallback_text.contains(code_att.path.as_deref().unwrap()),
        "fallback text must include file local path"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_multimodal_prompt_capabilities_queue_and_lightweight_sqlite_persistence() {
    let dir = temp_test_dir("att-e2e");
    let managed = dir.join("managed");
    let captured_path = dir.join("captured_prompts.jsonl");
    let png = sample_png_bytes();
    let img_att = save_managed_attachment_bytes(
        &managed,
        "sess-mm",
        "screenshot.png",
        "image/png",
        &png,
        Some(AcpAttachmentKind::Image),
    )
    .expect("save png");
    let note_path = dir.join("notes.md");
    std::fs::write(&note_path, "# Issue 181\nMultimodal check.\n").expect("write md");
    let file_att =
        prepare_attachment_from_local_path(&managed, "sess-mm", &note_path).expect("prepare md");

    // Mock ACP agent that advertises configurable promptCapabilities and logs received prompt blocks
    let mock_script = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const rl = readline.createInterface({{ input: process.stdin }});
const outFile = {out_file};
const supportsImage = process.env.MOCK_CAP_IMAGE === '1';
const supportsEmbedded = process.env.MOCK_CAP_EMBEDDED === '1';
const delayMs = Number(process.env.MOCK_DELAY_MS || '0');
function send(obj) {{ process.stdout.write(JSON.stringify(obj) + '\n'); }}
rl.on('line', (line) => {{
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
    send({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        protocolVersion: 1,
        agentCapabilities: {{
          loadSession: false,
          promptCapabilities: {{
            image: supportsImage,
            audio: false,
            embeddedContext: supportsEmbedded,
          }}
        }}
      }}
    }});
  }} else if (msg.method === 'session/new') {{
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'remote-mm-1' }} }});
  }} else if (msg.method === 'session/prompt') {{
    fs.appendFileSync(outFile, JSON.stringify(msg.params.prompt) + '\n');
    setTimeout(() => {{
      send({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{
          sessionId: 'remote-mm-1',
          update: {{
            sessionUpdate: 'agent_message_chunk',
            content: {{ type: 'text', text: 'blocks=' + msg.params.prompt.length }}
          }}
        }}
      }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }}, delayMs);
  }}
}});
"#,
        out_file = serde_json::to_string(&captured_path.to_string_lossy().to_string()).unwrap()
    );

    let (store, bus) = test_bus();
    let cwd_str = dir.to_string_lossy().to_string();
    store
        .upsert_acp_session(&make_session_record("sess-mm", "claude", &cwd_str))
        .expect("seed multimodal session");
    store
        .upsert_acp_session(&make_session_record("sess-fallback", "dsh", &cwd_str))
        .expect("seed fallback session");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "claude",
        "node",
        vec![
            "-e".into(),
            format!(
                "process.env.MOCK_CAP_IMAGE='1'; process.env.MOCK_CAP_EMBEDDED='1'; process.env.MOCK_DELAY_MS='120';\n{mock_script}"
            ),
        ],
    );
    pool.set_engine_command_override(
        "dsh",
        "node",
        vec![
            "-e".into(),
            format!(
                "process.env.MOCK_CAP_IMAGE='0'; process.env.MOCK_CAP_EMBEDDED='0';\n{mock_script}"
            ),
        ],
    );

    let mut rx = pool.subscribe();

    // 1. Send turn 1 (pure image attachment, empty text!) and immediately queue turn 2 (text + file attachment)
    let first = pool
        .send_prompt_with_attachments("sess-mm", "", None, vec![img_att.clone()], None)
        .await
        .expect("send pure image prompt");
    assert!(!first.queued);

    let second = pool
        .send_prompt_with_attachments(
            "sess-mm",
            "Analyze attached markdown",
            None,
            vec![file_att.clone()],
            None,
        )
        .await
        .expect("queue second prompt with file attachment");
    assert!(second.queued);

    // Wait for both turns to complete and capture emitted SessionMetaUpdated capabilities
    let mut completed_turns = 0usize;
    let mut saw_prompt_caps: Option<AcpPromptCapabilities> = None;
    let mut saw_queued_with_att = false;
    timeout(Duration::from_secs(10), async {
        while completed_turns < 2 {
            if let Ok(evt) = rx.recv().await {
                if evt.session_id != "sess-mm" {
                    continue;
                }
                match evt.event {
                    AcpEvent::SessionMetaUpdated {
                        prompt_capabilities: Some(pc),
                        ..
                    } => {
                        saw_prompt_caps = Some(pc);
                    }
                    AcpEvent::QueueUpdated { queued_prompts }
                        if queued_prompts.iter().any(|q| {
                            q.attachments.len() == 1 && q.attachments[0].name == "notes.md"
                        }) =>
                    {
                        saw_queued_with_att = true;
                    }
                    AcpEvent::TurnFinished { .. } => {
                        completed_turns += 1;
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .expect("both multimodal turns finish");

    assert_eq!(
        saw_prompt_caps,
        Some(AcpPromptCapabilities {
            image: true,
            audio: false,
            embedded_context: true,
        })
    );
    assert!(saw_queued_with_att, "queued prompt must retain attachments");

    // 2. Verify SQLite persistence stores lightweight metadata only (no base64 blob!) and survives reload
    let persisted_rec = store
        .get_acp_session("sess-mm")
        .expect("query session")
        .expect("exists");
    assert_eq!(
        persisted_rec.prompt_capabilities,
        Some(AcpPromptCapabilities {
            image: true,
            audio: false,
            embedded_context: true,
        })
    );
    let timeline_entries = store
        .list_acp_timeline_entries("sess-mm")
        .expect("list timeline entries");
    let user_entries: Vec<_> = timeline_entries
        .iter()
        .filter(|e| e.kind == hub_contracts::acp::AcpTimelineMessageKind::User)
        .collect();
    assert_eq!(user_entries.len(), 2);
    assert_eq!(user_entries[0].attachments.len(), 1);
    assert_eq!(user_entries[0].attachments[0].name, "screenshot.png");
    assert_eq!(user_entries[1].attachments.len(), 1);
    assert_eq!(user_entries[1].attachments[0].name, "notes.md");

    let serialized_entries = serde_json::to_string(&timeline_entries).expect("serialize entries");
    let raw_png_b64 = encode_base64(&png);
    assert!(
        !serialized_entries.contains(&raw_png_b64),
        "SQLite persisted timeline must NEVER contain raw base64 image data"
    );

    // 3. Send image + file to fallback engine (image: false, embeddedContext: false)
    let fallback_out = pool
        .send_prompt_with_attachments(
            "sess-fallback",
            "Please inspect",
            None,
            vec![img_att.clone(), file_att.clone()],
            None,
        )
        .await
        .expect("send fallback multimodal prompt");
    assert!(!fallback_out.queued);

    timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(evt) = rx.recv().await {
                if evt.session_id == "sess-fallback"
                    && matches!(evt.event, AcpEvent::TurnFinished { .. })
                {
                    break;
                }
            }
        }
    })
    .await
    .expect("fallback turn finishes");

    // Inspect captured JSON-RPC prompts sent to mock agents
    let captured_raw = std::fs::read_to_string(&captured_path).expect("read captured prompts");
    let captured_lines: Vec<Vec<Value>> = captured_raw
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Vec<Value>>(l).expect("parse captured prompt blocks"))
        .collect();
    assert_eq!(captured_lines.len(), 3);

    // Turn 1: native image block present
    assert!(captured_lines[0]
        .iter()
        .any(|b| b["type"] == "image" && b["mimeType"] == "image/png" && b["data"] == raw_png_b64));
    // Turn 2 (from queue): embedded resource block present for notes.md
    assert!(captured_lines[1].iter().any(|b| {
        b["type"] == "resource"
            && b["resource"]["text"]
                .as_str()
                .unwrap_or_default()
                .contains("Multimodal check")
    }));
    // Turn 3 (fallback engine): no image block, explicit local path in text block + resource_link
    assert!(!captured_lines[2].iter().any(|b| b["type"] == "image"));
    let fallback_text_block = captured_lines[2]
        .iter()
        .find(|b| b["type"] == "text")
        .and_then(|b| b["text"].as_str())
        .unwrap_or_default();
    assert!(fallback_text_block.contains(img_att.path.as_deref().unwrap()));
    assert!(fallback_text_block.contains(file_att.path.as_deref().unwrap()));

    let _ = pool.destroy_session("sess-mm").await;
    let _ = pool.destroy_session("sess-fallback").await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn registers_session_spec_with_prompt_capabilities_cleanly() {
    let spec = AcpSessionSpec {
        session_id: "acp-cap-test".into(),
        engine: "claude".into(),
        cwd: "/tmp".into(),
        prompt_capabilities: Some(AcpPromptCapabilities {
            image: true,
            audio: false,
            embedded_context: true,
        }),
        ..AcpSessionSpec::default()
    };
    assert_eq!(
        spec.prompt_capabilities.as_ref().map(|c| c.image),
        Some(true)
    );
}
