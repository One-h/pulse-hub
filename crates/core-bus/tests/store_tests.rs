use core_bus::{BusError, StateStore};
use rusqlite::Connection;
use serde_json::json;
use widget_pkg::{
    AcpModelOption, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineItem, CanvasLayoutItem, DefaultAcpPermissionMode, DesktopSettings, RendererKind,
    WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize, DEFAULT_CANVAS_ID,
};

fn sample_widget(id: &str, name: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: name.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 280, h: 160 },
            topics: vec![],
            sources: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[test]
fn migrates_legacy_canvas_layout_without_canvas_id_to_default_canvas() {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-legacy-migration-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("legacy.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let legacy_conn = Connection::open(&db_path).expect("open legacy db");
        legacy_conn
            .execute_batch(
                "
                CREATE TABLE canvas_layout (
                    widget_id TEXT PRIMARY KEY,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO canvas_layout (widget_id, x, y, w, h, visible, z_index)
                VALUES ('com.pulsehub.pulse-radar', 42.0, 84.0, 340, 200, 1, 2);
                ",
            )
            .expect("seed legacy schema");
    }

    let store = StateStore::open_file(&db_path).expect("open migrated store");
    let layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("list migrated layouts");
    assert_eq!(layouts.len(), 1);
    assert_eq!(layouts[0].canvas_id, DEFAULT_CANVAS_ID);
    assert_eq!(layouts[0].widget_id, "com.pulsehub.pulse-radar");
    assert_eq!(layouts[0].x, 42.0);
    assert_eq!(layouts[0].y, 84.0);
    assert!(!layouts[0].pinned);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_pre_pinned_canvas_layout_and_acp_sessions_and_persists_pinned_across_reopen() {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-pinned-migration-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("pre-pinned.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let legacy_conn = Connection::open(&db_path).expect("open legacy db");
        legacy_conn
            .execute_batch(
                "
                CREATE TABLE canvas_layout (
                    canvas_id TEXT NOT NULL DEFAULT 'default',
                    widget_id TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (canvas_id, widget_id)
                );
                INSERT INTO canvas_layout (canvas_id, widget_id, x, y, w, h, visible, z_index)
                VALUES ('default', 'com.pulsehub.agent-radar', 24.0, 80.0, 440, 480, 1, 3);
                CREATE TABLE acp_sessions (
                    session_id TEXT PRIMARY KEY,
                    canvas_id TEXT NOT NULL DEFAULT 'default',
                    title TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    command TEXT,
                    args_json TEXT NOT NULL DEFAULT '[]',
                    cwd TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'idle',
                    last_error TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                INSERT INTO acp_sessions (
                    session_id, canvas_id, title, engine, command, args_json, cwd,
                    x, y, w, h, visible, z_index, status, last_error, created_at, updated_at
                ) VALUES (
                    'acp-legacy', 'default', 'Claude · repo', 'claude', NULL, '[]', '/tmp/repo',
                    80.0, 120.0, 360, 280, 1, 1, 'idle', NULL, 1000, 1000
                );
                ",
            )
            .expect("seed pre-pinned schema");
    }

    {
        let store = StateStore::open_file(&db_path).expect("open migrated store");
        let layouts = store
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("list migrated layouts");
        assert_eq!(layouts.len(), 1);
        assert!(!layouts[0].pinned);

        let session = store
            .get_acp_session("acp-legacy")
            .expect("get acp")
            .expect("exists");
        assert!(!session.pinned);

        store
            .upsert_layout(&CanvasLayoutItem {
                pinned: true,
                ..layouts[0].clone()
            })
            .expect("pin layout");
        store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                    widget_id: "acp-legacy".into(),
                    x: 40.0,
                    y: 90.0,
                    w: 360,
                    h: 280,
                    visible: true,
                    z_index: 2,
                    pinned: true,
                },
                2000,
            )
            .expect("pin acp session");
    }

    let reopened = StateStore::open_file(&db_path).expect("reopen migrated store");
    let persisted_layout = reopened
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("list reopened layouts");
    assert!(persisted_layout[0].pinned);
    assert_eq!(persisted_layout[0].x, 24.0);
    assert_eq!(persisted_layout[0].y, 80.0);

    let persisted_acp = reopened
        .get_acp_session("acp-legacy")
        .expect("get reopened acp")
        .expect("exists");
    assert!(persisted_acp.pinned);
    assert_eq!(persisted_acp.x, 40.0);
    assert_eq!(persisted_acp.y, 90.0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn persists_desktop_settings_and_active_canvas_across_reopen() {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-settings-reopen-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("settings.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let store = StateStore::open_file(&db_path).expect("open store");
        store
            .create_canvas("focus", "专注雷达")
            .expect("create focus canvas");
        store
            .create_canvas("ops", "监控看板")
            .expect("create ops canvas");
        let mut settings = DesktopSettings {
            always_on_top: true,
            frameless_glass: true,
            global_hotkey_enabled: true,
            global_hotkey: "alt+space".into(),
            close_to_tray: true,
            active_canvas_id: "focus".into(),
            ..DesktopSettings::default()
        };
        settings.edge_summon.left.enabled = true;
        settings.edge_summon.left.hotkey = "cmdorctrl+alt+left".into();
        settings.edge_summon.left.canvas_id = "focus".into();
        settings.edge_summon.left.size_percent = 28;
        settings.edge_summon.left.auto_hide_on_blur = false;
        settings.edge_summon.right.enabled = true;
        settings.edge_summon.right.hotkey = "cmdorctrl+alt+right".into();
        settings.edge_summon.right.canvas_id = "ops".into();
        settings.edge_summon.right.size_percent = 40;
        settings.edge_summon.top.auto_adapt_layout = false;
        settings.max_active_html_sandboxes = 6;
        settings.default_acp_permission_mode = DefaultAcpPermissionMode::Plan;

        let saved = store
            .save_desktop_settings(&settings, 9999)
            .expect("save settings");
        assert!(saved.always_on_top);
        assert!(saved.frameless_glass);
        assert_eq!(saved.global_hotkey, "Alt+Space");
        assert_eq!(saved.active_canvas_id, "focus");
        assert!(saved.edge_summon.left.enabled);
        assert_eq!(
            saved.edge_summon.left.hotkey,
            "CommandOrControl+Alt+ArrowLeft"
        );
        assert_eq!(saved.edge_summon.left.canvas_id, "focus");
        assert_eq!(saved.edge_summon.left.size_percent, 28);
        assert!(!saved.edge_summon.left.auto_hide_on_blur);
        assert_eq!(saved.edge_summon.right.canvas_id, "ops");
        assert_eq!(saved.edge_summon.right.size_percent, 40);
        assert!(!saved.edge_summon.top.auto_adapt_layout);
    }

    let reopened = StateStore::open_file(&db_path).expect("reopen store");
    let loaded = reopened
        .load_desktop_settings()
        .expect("reload persisted settings");
    assert!(loaded.always_on_top);
    assert!(loaded.frameless_glass);
    assert!(loaded.global_hotkey_enabled);
    assert_eq!(loaded.global_hotkey, "Alt+Space");
    assert!(loaded.close_to_tray);
    assert_eq!(loaded.active_canvas_id, "focus");
    assert!(loaded.edge_summon.left.enabled);
    assert_eq!(
        loaded.edge_summon.left.hotkey,
        "CommandOrControl+Alt+ArrowLeft"
    );
    assert_eq!(loaded.edge_summon.left.canvas_id, "focus");
    assert_eq!(loaded.edge_summon.left.size_percent, 28);
    assert!(!loaded.edge_summon.left.auto_hide_on_blur);
    assert!(loaded.edge_summon.right.enabled);
    assert_eq!(loaded.edge_summon.right.canvas_id, "ops");
    assert_eq!(loaded.edge_summon.right.size_percent, 40);
    assert!(!loaded.edge_summon.top.auto_adapt_layout);
    assert_eq!(loaded.max_active_html_sandboxes, 6);
    assert_eq!(
        loaded.default_acp_permission_mode,
        DefaultAcpPermissionMode::Plan
    );

    // Legacy desktop_settings JSON without defaultAcpPermissionMode falls back to Ask
    {
        let raw_conn = Connection::open(&db_path).expect("open raw sqlite");
        raw_conn
            .execute(
                "UPDATE app_settings SET value_json = ?1 WHERE key = 'desktop_settings'",
                [r#"{"alwaysOnTop":true,"activeCanvasId":"focus"}"#],
            )
            .expect("seed legacy settings json");
    }
    let legacy_loaded = reopened
        .load_desktop_settings()
        .expect("load legacy desktop settings");
    assert_eq!(
        legacy_loaded.default_acp_permission_mode,
        DefaultAcpPermissionMode::Ask
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn persists_canvas_viewports_and_cleans_up_on_canvas_delete() {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-viewports-reopen-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("viewports.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let store = StateStore::open_file(&db_path).expect("open store");
        store
            .create_canvas("focus", "专注雷达")
            .expect("create focus canvas");
        store
            .save_canvas_viewport(
                DEFAULT_CANVAS_ID,
                widget_pkg::CanvasViewport {
                    offset_x: -140.0,
                    offset_y: 88.0,
                    scale: 0.72,
                },
                10001,
            )
            .expect("save default viewport");
        store
            .save_canvas_viewport(
                "focus",
                widget_pkg::CanvasViewport {
                    offset_x: 320.0,
                    offset_y: -480.0,
                    scale: 1.25,
                },
                10002,
            )
            .expect("save focus viewport");
    }

    let reopened = StateStore::open_file(&db_path).expect("reopen store");
    let viewports = reopened
        .load_canvas_viewports()
        .expect("load canvas viewports");
    assert_eq!(
        viewports.get(DEFAULT_CANVAS_ID),
        Some(&widget_pkg::CanvasViewport {
            offset_x: -140.0,
            offset_y: 88.0,
            scale: 0.72,
        })
    );
    assert_eq!(
        viewports.get("focus"),
        Some(&widget_pkg::CanvasViewport {
            offset_x: 320.0,
            offset_y: -480.0,
            scale: 1.25,
        })
    );
    assert!(reopened
        .delete_canvas("focus")
        .expect("delete focus canvas"));
    assert!(reopened
        .get_canvas_viewport("focus")
        .expect("query deleted canvas viewport")
        .is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn multi_canvas_holds_independent_card_sets_and_delete_preserves_widgets() {
    let store = StateStore::open_in_memory().expect("in-memory store");

    // Default canvas is auto-seeded
    let canvases = store.list_canvases().expect("list canvases");
    assert_eq!(canvases.len(), 1);
    assert_eq!(canvases[0].id, DEFAULT_CANVAS_ID);
    assert_eq!(canvases[0].name, "默认画布");

    // Create two custom canvases
    let dev = store
        .create_canvas("dev-ops", "开发监控")
        .expect("create dev canvas");
    let fin = store
        .create_canvas("finance", "行情看板")
        .expect("create finance canvas");
    assert!(dev.sort_order > 0);
    assert!(fin.sort_order > dev.sort_order);

    // Rename custom canvas
    assert!(store.rename_canvas("finance", "资产监控").expect("rename"));
    let canvases = store.list_canvases().expect("list canvases");
    assert_eq!(canvases.len(), 3);
    assert_eq!(canvases[2].name, "资产监控");

    // Install two widgets
    let w1 = sample_widget("com.pulsehub.w1", "Widget 1");
    let w2 = sample_widget("com.pulsehub.w2", "Widget 2");
    store.upsert_widget(&w1, 1000).expect("upsert w1");
    store.upsert_widget(&w2, 1001).expect("upsert w2");

    // Place w1 + w2 on default, only w2 (at different coords) on dev-ops
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.w1".into(),
            x: 60.0,
            y: 80.0,
            w: 300,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout default w1");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.w2".into(),
            x: 400.0,
            y: 80.0,
            w: 300,
            h: 180,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("layout default w2");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "dev-ops".into(),
            widget_id: "com.pulsehub.w2".into(),
            x: 120.0,
            y: 140.0,
            w: 360,
            h: 220,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout dev-ops w2");

    let default_layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("default layouts");
    assert_eq!(default_layouts.len(), 2);

    let dev_layouts = store
        .list_layouts_for_canvas("dev-ops")
        .expect("dev layouts");
    assert_eq!(dev_layouts.len(), 1);
    assert_eq!(dev_layouts[0].widget_id, "com.pulsehub.w2");
    assert_eq!(dev_layouts[0].x, 120.0);

    let fin_layouts = store
        .list_layouts_for_canvas("finance")
        .expect("finance layouts");
    assert!(fin_layouts.is_empty());

    // Removing w2 from default canvas does NOT affect dev-ops or widget package
    assert!(store
        .remove_layout_from_canvas(DEFAULT_CANVAS_ID, "com.pulsehub.w2")
        .expect("remove from default"));
    assert_eq!(
        store
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("default after remove")
            .len(),
        1
    );
    assert_eq!(
        store
            .list_layouts_for_canvas("dev-ops")
            .expect("dev still has w2")
            .len(),
        1
    );
    assert!(store
        .get_widget("com.pulsehub.w2")
        .expect("get w2")
        .is_some());

    // Deleting default canvas is forbidden
    assert!(matches!(
        store.delete_canvas(DEFAULT_CANVAS_ID),
        Err(BusError::InvalidCanvas(_))
    ));

    // Deleting dev-ops cleans its layouts without deleting the widget packages
    assert!(store.delete_canvas("dev-ops").expect("delete dev-ops"));
    assert!(store
        .list_layouts_for_canvas("dev-ops")
        .expect("dev layouts cleared")
        .is_empty());
    assert_eq!(store.list_widgets().expect("widgets intact").len(), 2);
    assert_eq!(
        store
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("default intact")
            .len(),
        1
    );
}

#[test]
fn migrates_legacy_widgets_table_without_view_html_column() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-legacy-widgets-migration-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("legacy-widgets.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let legacy_conn = Connection::open(&db_path).expect("open legacy db");
        legacy_conn
            .execute_batch(
                "
                CREATE TABLE widgets (
                    id TEXT PRIMARY KEY,
                    manifest_json TEXT NOT NULL,
                    logic_js TEXT,
                    view_js TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                ",
            )
            .expect("create legacy widgets table");
    }

    let store = StateStore::open_file(&db_path).expect("open migrated store");
    let html_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.html-migrated".into(),
            name: "HTML Migrated".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::HtmlSandbox,
            default_size: WidgetSize { w: 340, h: 220 },
            topics: vec![],
            sources: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: String::new(),
        view_html: Some("<div>Migrated HTML Sandbox</div>".into()),
    };
    store
        .upsert_widget(&html_pkg, 4242)
        .expect("upsert html-sandbox package");
    let loaded = store
        .get_widget("com.pulsehub.html-migrated")
        .expect("get widget")
        .expect("exists");
    assert_eq!(loaded, html_pkg);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn acp_session_cards_persist_per_canvas_and_clean_on_canvas_delete() {
    let store = StateStore::open_in_memory().expect("store");
    store.create_canvas("proj-b", "Project B").expect("canvas");

    let card_a = AcpSessionCardRecord {
        session_id: "acp-a".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Claude · pulse-hub".into(),
        engine: "claude".into(),
        command: None,
        args: vec![],
        cwd: "/tmp/pulse-hub".into(),
        remote_session_id: None,
        model: Some("claude-sonnet-4-5".into()),
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 360,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1000,
        updated_at: 1000,
    };
    let card_b = AcpSessionCardRecord {
        session_id: "acp-b".into(),
        canvas_id: "proj-b".into(),
        title: "Codex · api".into(),
        engine: "codex".into(),
        command: Some("codex-acp".into()),
        args: vec!["--flag".into()],
        cwd: "/tmp/api".into(),
        remote_session_id: Some("remote-codex-1".into()),
        model: Some("gpt-5-codex".into()),
        system_prompt: Some("Watch build logs carefully.".into()),
        parent_session_id: Some("acp-a".into()),
        archived: false,
        x: 120.0,
        y: 140.0,
        w: 380,
        h: 300,
        visible: true,
        z_index: 2,
        pinned: true,
        status: AcpSessionStatus::Waiting,
        last_error: None,
        model_id: Some("gpt-5-codex".into()),
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1100,
        updated_at: 1100,
    };

    store.upsert_acp_session(&card_a).expect("upsert a");
    store.upsert_acp_session(&card_b).expect("upsert b");

    assert_eq!(
        store
            .list_acp_sessions(Some(DEFAULT_CANVAS_ID))
            .expect("list default")
            .len(),
        1
    );
    assert_eq!(
        store
            .list_acp_sessions(Some("proj-b"))
            .expect("list proj-b")
            .len(),
        1
    );
    assert_eq!(store.list_acp_sessions(None).expect("list all").len(), 2);

    assert!(store
        .update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "acp-a".into(),
                x: 200.0,
                y: 220.0,
                w: 400,
                h: 320,
                visible: true,
                z_index: 5,
                pinned: true,
            },
            2000
        )
        .expect("update layout"));
    let reloaded_a = store
        .get_acp_session("acp-a")
        .expect("get a")
        .expect("exists");
    assert_eq!(reloaded_a.x, 200.0);
    assert_eq!(reloaded_a.w, 400);
    assert_eq!(reloaded_a.z_index, 5);
    assert!(reloaded_a.pinned);

    assert!(store
        .update_acp_session_status("acp-a", AcpSessionStatus::Error, Some("boom"), 2500)
        .expect("update status"));
    let err_a = store
        .get_acp_session("acp-a")
        .expect("get a")
        .expect("exists");
    assert_eq!(err_a.status, AcpSessionStatus::Error);
    assert_eq!(err_a.last_error.as_deref(), Some("boom"));

    assert!(store.delete_canvas("proj-b").expect("delete canvas"));
    assert!(store.get_acp_session("acp-b").expect("get b").is_none());
    assert!(store.get_acp_session("acp-a").expect("get a").is_some());
    assert_eq!(reloaded_a.model.as_deref(), Some("claude-sonnet-4-5"));

    store
        .upsert_acp_timeline_entry(
            "acp-a",
            &AcpTimelineEntry {
                id: "m-1".into(),
                seq: 1,
                kind: widget_pkg::AcpTimelineMessageKind::User,
                text: Some("hello".into()),
                tool_call_id: None,
                title: None,
                status: None,
                tool_kind: None,
                detail: None,
                raw_input: None,
                raw_output: None,
                locations: vec![],
                request_id: None,
                options: vec![],
                decision: None,
                error_summary: None,
                prompt_id: Some("p-1".into()),
                source: Some(widget_pkg::AcpDispatchSource {
                    kind: "mcp_send".into(),
                    session_id: Some("acp-parent".into()),
                    label: None,
                }),
                attachments: vec![],
                ts: 1000,
            },
        )
        .expect("insert msg");
    store
        .upsert_acp_timeline_entry(
            "acp-a",
            &AcpTimelineEntry {
                id: "m-2".into(),
                seq: 2,
                kind: widget_pkg::AcpTimelineMessageKind::Assistant,
                text: Some("hi".into()),
                tool_call_id: None,
                title: None,
                status: None,
                tool_kind: None,
                detail: None,
                raw_input: None,
                raw_output: None,
                locations: vec![],
                request_id: None,
                options: vec![],
                decision: None,
                error_summary: None,
                prompt_id: None,
                source: None,
                attachments: vec![],
                ts: 1005,
            },
        )
        .expect("insert msg 2");
    let msgs = store.list_acp_timeline_entries("acp-a").expect("list msgs");
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0].text.as_deref(), Some("hello"));
    assert_eq!(
        msgs[0]
            .source
            .as_ref()
            .and_then(|s| s.session_id.as_deref()),
        Some("acp-parent")
    );
    assert!(store.delete_acp_session("acp-a").expect("delete acp-a"));
    assert!(store
        .list_acp_timeline_entries("acp-a")
        .expect("list empty")
        .is_empty());
}

#[test]
fn migrates_legacy_acp_sessions_and_persists_archive_restore_and_recent_cwds() {
    let dir = std::env::temp_dir().join(format!("pulse-hub-acp-migration-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("legacy-acp.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let legacy_conn = Connection::open(&db_path).expect("open legacy db");
        legacy_conn
            .execute_batch(
                "
                CREATE TABLE acp_sessions (
                    session_id TEXT PRIMARY KEY,
                    canvas_id TEXT NOT NULL DEFAULT 'default',
                    title TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    command TEXT,
                    args_json TEXT NOT NULL DEFAULT '[]',
                    cwd TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'idle',
                    last_error TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                INSERT INTO acp_sessions (
                    session_id, canvas_id, title, engine, cwd, x, y, w, h, created_at, updated_at
                ) VALUES ('legacy-1', 'default', 'Claude · app', 'claude', '/tmp/app', 80.0, 120.0, 360, 280, 100, 100);
                ",
            )
            .expect("seed legacy acp_sessions");
    }

    let store = StateStore::open_file(&db_path).expect("open migrated store");
    let loaded = store
        .get_acp_session("legacy-1")
        .expect("get legacy")
        .expect("legacy exists");
    assert!(loaded.visible);
    assert_eq!(loaded.permission_mode, AcpPermissionMode::Ask);
    assert!(loaded.model_switch_supported);
    assert!(loaded.timeline.is_empty());
    assert_eq!(loaded.system_prompt, None);

    // Persisting system_prompt survives SQLite reopen, archive, and restore
    let mut with_sys = loaded.clone();
    with_sys.session_id = "with-sys-1".into();
    with_sys.system_prompt = Some("Role: Nightly sentinel.\nKeep reports concise.".into());
    store
        .upsert_acp_session(&with_sys)
        .expect("upsert with system_prompt");
    drop(store);

    let store = StateStore::open_file(&db_path).expect("reopen migrated store");
    let reloaded_sys = store
        .get_acp_session("with-sys-1")
        .expect("get with-sys-1")
        .expect("with-sys-1 exists");
    assert_eq!(
        reloaded_sys.system_prompt.as_deref(),
        Some("Role: Nightly sentinel.\nKeep reports concise.")
    );
    let archived_sys = store
        .archive_acp_session("with-sys-1", None, 250)
        .expect("archive with-sys-1")
        .expect("archived with-sys-1");
    assert_eq!(
        archived_sys.system_prompt.as_deref(),
        Some("Role: Nightly sentinel.\nKeep reports concise.")
    );
    let restored_sys = store
        .restore_acp_session("with-sys-1", None, 260)
        .expect("restore with-sys-1")
        .expect("restored with-sys-1");
    assert_eq!(
        restored_sys.system_prompt.as_deref(),
        Some("Role: Nightly sentinel.\nKeep reports concise.")
    );

    let models = vec![AcpModelOption {
        model_id: "sonnet-4".into(),
        name: "Sonnet 4".into(),
        description: None,
    }];
    assert!(store
        .update_acp_session_model("legacy-1", Some("sonnet-4"), &models, true, 200)
        .expect("update model"));
    assert!(store
        .update_acp_session_permission_mode("legacy-1", AcpPermissionMode::ReadOnly, 210)
        .expect("update perm mode"));
    assert!(store
        .update_acp_session_remote_id("legacy-1", Some("rem-abc"), 220)
        .expect("update remote id"));

    let items = vec![
        AcpTimelineItem::User {
            id: "u-1".into(),
            text: "Check tests".into(),
            attachments: vec![],
            ts: 221,
        },
        AcpTimelineItem::Assistant {
            id: "a-1".into(),
            text: "All green".into(),
            ts: 222,
        },
    ];
    let archived = store
        .archive_acp_session("legacy-1", Some(&items), 300)
        .expect("archive")
        .expect("archived row");
    assert!(!archived.visible);
    assert!(archived.archived);
    assert_eq!(archived.archived_at, Some(300));
    assert_eq!(archived.timeline.len(), 2);
    assert_eq!(archived.model_id.as_deref(), Some("sonnet-4"));
    assert_eq!(archived.model.as_deref(), Some("sonnet-4"));
    assert_eq!(archived.permission_mode, AcpPermissionMode::ReadOnly);
    assert_eq!(archived.remote_session_id.as_deref(), Some("rem-abc"));

    let restored = store
        .restore_acp_session("legacy-1", None, 400)
        .expect("restore")
        .expect("restored row");
    assert!(restored.visible);
    assert!(!restored.archived);
    assert_eq!(restored.archived_at, None);
    assert_eq!(restored.x, 80.0);
    assert_eq!(restored.y, 120.0);
    assert_eq!(restored.timeline.len(), 2);

    let cwds1 = store
        .record_acp_recent_cwd("/tmp/repo-a/", 500)
        .expect("record a");
    let cwds2 = store
        .record_acp_recent_cwd("/tmp/repo-b", 501)
        .expect("record b");
    let cwds3 = store
        .record_acp_recent_cwd("/tmp/repo-a", 502)
        .expect("re-record a");
    assert_eq!(cwds1, vec!["/tmp/repo-a"]);
    assert_eq!(cwds2, vec!["/tmp/repo-b", "/tmp/repo-a"]);
    assert_eq!(cwds3, vec!["/tmp/repo-a", "/tmp/repo-b"]);

    let cwds4 = store
        .remove_acp_recent_cwd("/tmp/repo-b", 503)
        .expect("remove b");
    assert_eq!(cwds4, vec!["/tmp/repo-a"]);
    assert_eq!(
        store.load_acp_recent_cwds().expect("reload cwds"),
        vec!["/tmp/repo-a"]
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_legacy_acp_sessions_table_and_persists_timeline_items() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-legacy-acp-migration-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("legacy-acp.sqlite");
    let _ = std::fs::remove_file(&db_path);

    {
        let legacy_conn = Connection::open(&db_path).expect("open legacy db");
        legacy_conn
            .execute_batch(
                "
                CREATE TABLE acp_sessions (
                    session_id TEXT PRIMARY KEY,
                    canvas_id TEXT NOT NULL DEFAULT 'default',
                    title TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    command TEXT,
                    args_json TEXT NOT NULL DEFAULT '[]',
                    cwd TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'idle',
                    last_error TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                INSERT INTO acp_sessions (
                    session_id, canvas_id, title, engine, command, args_json, cwd,
                    x, y, w, h, visible, z_index, status, last_error, created_at, updated_at
                ) VALUES (
                    'acp-legacy', 'default', 'Claude · legacy', 'claude', NULL, '[]', '/tmp/legacy',
                    60.0, 80.0, 360, 280, 1, 1, 'done', NULL, 1000, 1200
                );
                ",
            )
            .expect("seed legacy acp_sessions");
    }

    let store = StateStore::open_file(&db_path).expect("open migrated store");
    let migrated = store
        .get_acp_session("acp-legacy")
        .expect("query migrated")
        .expect("exists");
    assert_eq!(migrated.remote_session_id, None);
    assert_eq!(migrated.model, None);
    assert!(!migrated.archived);

    assert!(store
        .update_acp_session_runtime_meta(
            "acp-legacy",
            Some("remote-99"),
            Some("claude-sonnet"),
            2000
        )
        .expect("update meta"));
    assert!(store
        .set_acp_session_archived("acp-legacy", true, 2100)
        .expect("archive"));
    let updated = store
        .get_acp_session("acp-legacy")
        .expect("get updated")
        .expect("exists");
    assert_eq!(updated.remote_session_id.as_deref(), Some("remote-99"));
    assert_eq!(updated.model.as_deref(), Some("claude-sonnet"));
    assert!(updated.archived);
    assert_eq!(updated.updated_at, 2100);

    let entry = AcpTimelineEntry {
        id: "u-1".into(),
        seq: 1,
        kind: widget_pkg::AcpTimelineMessageKind::User,
        text: Some("Check status".into()),
        tool_call_id: None,
        title: None,
        status: None,
        tool_kind: None,
        detail: None,
        raw_input: None,
        raw_output: None,
        locations: vec![],
        request_id: None,
        options: vec![],
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: vec![],
        ts: 2200,
    };
    store
        .upsert_acp_timeline_entry("acp-legacy", &entry)
        .expect("upsert timeline");
    let timeline = store
        .list_acp_timeline_entries("acp-legacy")
        .expect("list timeline");
    assert_eq!(timeline, vec![entry]);

    // Legacy migrated table also gets auto_resume_attempts defaulted to 0 and atomic claim/reset works.
    assert_eq!(
        store
            .get_acp_session_auto_resume_attempts("acp-legacy")
            .expect("get initial auto_resume_attempts"),
        0
    );
    assert!(store
        .try_claim_acp_session_auto_resume("acp-legacy", 1)
        .expect("first claim succeeds"));
    assert!(!store
        .try_claim_acp_session_auto_resume("acp-legacy", 1)
        .expect("second claim blocked by max_attempts=1"));
    assert_eq!(
        store
            .list_acp_session_auto_resume_attempts()
            .expect("list attempts")
            .get("acp-legacy")
            .copied(),
        Some(1)
    );
    assert!(store
        .reset_acp_session_auto_resume_attempts("acp-legacy")
        .expect("reset attempts"));
    assert!(store
        .try_claim_acp_session_auto_resume("acp-legacy", 1)
        .expect("claim succeeds again after reset"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_canvas_preserves_acp_drawer_and_reassigns_canvas_id() {
    let store = StateStore::open_in_memory().expect("in memory store");
    store.create_canvas("ops", "Ops").expect("create ops");

    let mk_session = |sid: &str, canvas_id: &str, visible: bool| AcpSessionCardRecord {
        session_id: sid.into(),
        canvas_id: canvas_id.into(),
        title: format!("Title {sid}"),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".into(),
        remote_session_id: Some(format!("remote-{sid}")),
        model: None,
        system_prompt: None,
        parent_session_id: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        timeline: vec![AcpTimelineItem::User {
            id: format!("u-{sid}"),
            text: format!("Prompt {sid}"),
            attachments: vec![],
            ts: 100,
        }],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        archived: false,
        x: 0.0,
        y: 0.0,
        w: 360,
        h: 280,
        visible,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        created_at: 100,
        updated_at: 100,
    };

    store
        .upsert_acp_session(&mk_session("acp-drawer", "ops", false))
        .expect("upsert drawer");
    store
        .upsert_acp_session(&mk_session("acp-card-ops", "ops", true))
        .expect("upsert ops card");
    for sid in ["acp-drawer", "acp-card-ops"] {
        store
            .upsert_acp_timeline_entry(
                sid,
                &AcpTimelineEntry {
                    id: format!("entry-{sid}"),
                    seq: 1,
                    kind: widget_pkg::AcpTimelineMessageKind::User,
                    text: Some(format!("Prompt {sid}")),
                    tool_call_id: None,
                    title: None,
                    status: None,
                    tool_kind: None,
                    detail: None,
                    raw_input: None,
                    raw_output: None,
                    locations: vec![],
                    request_id: None,
                    options: vec![],
                    decision: None,
                    error_summary: None,
                    prompt_id: None,
                    source: None,
                    attachments: vec![],
                    ts: 100,
                },
            )
            .expect("upsert timeline");
    }

    assert!(store
        .update_acp_session_canvas("acp-drawer", "ops", 200)
        .expect("update canvas"));
    assert!(store.delete_canvas("ops").expect("delete ops"));

    assert!(store
        .get_acp_session("acp-card-ops")
        .expect("get card")
        .is_none());
    assert!(store
        .list_acp_timeline_entries("acp-card-ops")
        .expect("card timeline")
        .is_empty());

    let drawer = store
        .get_acp_session("acp-drawer")
        .expect("get drawer")
        .expect("drawer must survive canvas deletion");
    assert_eq!(drawer.canvas_id, DEFAULT_CANVAS_ID);
    assert!(!drawer.visible);
    assert_eq!(
        store
            .list_acp_timeline_entries("acp-drawer")
            .expect("drawer timeline")
            .len(),
        1
    );
}
