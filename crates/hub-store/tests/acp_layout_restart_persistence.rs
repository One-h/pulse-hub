use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::canvas::{CanvasLayoutItem, CanvasViewport};
use hub_contracts::desktop::DesktopSettings;
use hub_store::StateStore;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_db_path(label: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!(
        "pulse-hub-issue-219-{label}-{}-{nanos}.sqlite",
        std::process::id()
    ))
}

fn sample_acp_record(session_id: &str, canvas_id: &str) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: format!("Session {session_id}"),
        engine: "claude".to_string(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 420,
        h: 340,
        visible: true,
        z_index: 2,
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
        total_timeline_count: Some(0),
        has_more_history: Some(false),
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    }
}

#[test]
fn acp_layout_and_canvas_viewport_roundtrip_across_sqlite_restart() {
    let db_path = temp_db_path("roundtrip");
    let _ = std::fs::remove_file(&db_path);

    {
        let store = StateStore::open_file(&db_path).expect("open sqlite store");
        store
            .create_canvas("github-dev-flow", "GitHub 研发流")
            .expect("create non-default canvas");

        let settings = DesktopSettings {
            active_canvas_id: "github-dev-flow".to_string(),
            ..DesktopSettings::default()
        };
        store
            .save_desktop_settings(&settings, 2_000)
            .expect("save active canvas setting");

        store
            .save_canvas_viewport(
                "github-dev-flow",
                CanvasViewport {
                    offset_x: -180.5,
                    offset_y: -95.25,
                    scale: 0.85,
                },
                2_100,
            )
            .expect("save canvas viewport");

        let rec = sample_acp_record("acp-dev-1", "github-dev-flow");
        store.upsert_acp_session(&rec).expect("insert acp session");

        // Drag & resize card on non-default canvas
        let updated = store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: "github-dev-flow".to_string(),
                    widget_id: "acp-dev-1".to_string(),
                    x: 420.0,
                    y: 260.0,
                    w: 500,
                    h: 420,
                    visible: true,
                    z_index: 7,
                    pinned: false,
                },
                2_200,
            )
            .expect("update acp session layout");
        assert!(updated);

        // Passing an empty canvas_id must preserve the existing canvas assignment instead of moving to 'default'
        let preserved = store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: "   ".to_string(),
                    widget_id: "acp-dev-1".to_string(),
                    x: 460.0,
                    y: 300.0,
                    w: 520,
                    h: 440,
                    visible: true,
                    z_index: 8,
                    pinned: true,
                },
                2_300,
            )
            .expect("preserve existing canvas_id when empty");
        assert!(preserved);

        // Non-finite coordinates and zero dimensions must be rejected cleanly
        assert!(store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: "github-dev-flow".to_string(),
                    widget_id: "acp-dev-1".to_string(),
                    x: f64::NAN,
                    y: 100.0,
                    w: 420,
                    h: 340,
                    visible: true,
                    z_index: 9,
                    pinned: false,
                },
                2_400,
            )
            .is_err());
        assert!(store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: "github-dev-flow".to_string(),
                    widget_id: "acp-dev-1".to_string(),
                    x: 100.0,
                    y: f64::INFINITY,
                    w: 420,
                    h: 340,
                    visible: true,
                    z_index: 9,
                    pinned: false,
                },
                2_400,
            )
            .is_err());
        assert!(store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: "github-dev-flow".to_string(),
                    widget_id: "acp-dev-1".to_string(),
                    x: 100.0,
                    y: 100.0,
                    w: 0,
                    h: 340,
                    visible: true,
                    z_index: 9,
                    pinned: false,
                },
                2_400,
            )
            .is_err());
    }

    // Reopen SQLite from disk to simulate full desktop process restart
    {
        let reopened = StateStore::open_file(&db_path).expect("reopen sqlite store");
        let settings = reopened
            .load_desktop_settings()
            .expect("reload desktop settings");
        assert_eq!(settings.active_canvas_id, "github-dev-flow");

        let viewports = reopened
            .load_canvas_viewports()
            .expect("reload canvas viewports");
        assert_eq!(
            viewports.get("github-dev-flow"),
            Some(&CanvasViewport {
                offset_x: -180.5,
                offset_y: -95.25,
                scale: 0.85,
            })
        );

        let sessions = reopened
            .list_acp_sessions(Some("github-dev-flow"))
            .expect("reload acp sessions");
        assert_eq!(sessions.len(), 1);
        let card = &sessions[0];
        assert_eq!(card.session_id, "acp-dev-1");
        assert_eq!(card.canvas_id, "github-dev-flow");
        assert_eq!(card.x, 460.0);
        assert_eq!(card.y, 300.0);
        assert_eq!(card.w, 520);
        assert_eq!(card.h, 440);
        assert!(card.visible);
        assert!(!card.archived);
        assert_eq!(card.z_index, 8);
        assert!(card.pinned);
    }

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(db_path.with_extension("sqlite-wal"));
    let _ = std::fs::remove_file(db_path.with_extension("sqlite-shm"));
}
