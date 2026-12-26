use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::canvas_geometry::{
    compute_acp_card_rendered_box, compute_rendered_box, ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
};
use hub_app::{
    AppPaths, CanvasService, CardParentAnchor, CardPlacementKind, CardPlacementRequest,
    CreateCanvasInput, Origin,
};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{
    CanvasLayoutItem, RenderedBox, CANVAS_RECOMMENDED_GAP, CARD_FRAME_BORDER_PX,
    CARD_HEADER_HEIGHT, DEFAULT_ACTION_BAR_HEIGHT, DEFAULT_CANVAS_ID,
};
use hub_store::StateStore;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::{
    ActionSpec, RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
};

fn make_temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-place-card-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_canvas_service(root: &std::path::Path) -> (CanvasService, StateStore) {
    let paths = AppPaths::from_data_dir(root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let svc = CanvasService::new(store.clone(), bus, paths);
    (svc, store)
}

fn make_widget(id: &str, w: u32, h: u32, with_action: bool, pinned: bool) -> WidgetPackage {
    let (actions, permissions) = if with_action {
        (
            vec![ActionSpec {
                id: "ping".into(),
                label: "Ping".into(),
                action_type: "http_webhook".into(),
                url: "http://127.0.0.1:4820/api/v1/health".into(),
                method: "GET".into(),
                requires_confirm: false,
                headers: HashMap::new(),
                ..ActionSpec::default()
            }],
            WidgetPermissions {
                network: vec!["127.0.0.1:4820".into()],
                ..WidgetPermissions::default()
            },
        )
    } else {
        (vec![], WidgetPermissions::default())
    };
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w, h },
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            permissions,
            config_schema: json!({}),
            actions,
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: pinned,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

fn make_artifact(
    artifact_id: &str,
    source_session_id: Option<&str>,
    archived_from_canvas_id: Option<&str>,
) -> WidgetPackage {
    let mut pkg = make_widget(
        &format!("com.pulsehub.artifact.{artifact_id}"),
        420,
        320,
        false,
        false,
    );
    pkg.manifest.author = "acp:canvas_deliver".into();
    pkg.manifest.artifact = Some(WidgetArtifactMeta {
        kind: WidgetArtifactKind::Rich,
        source_session_id: source_session_id.map(str::to_string),
        artifact_id: artifact_id.into(),
        version: 1,
        source_url: None,
        source_path: None,
        source_mtime_ms: None,
        source_hash: None,
        source_managed: None,
        live_status: ArtifactLiveStatus::Static,
        live_proposal: None,
        archived_at: archived_from_canvas_id.map(|_| 100),
        archived_from_canvas_id: archived_from_canvas_id.map(str::to_string),
        schedule_id: None,
        series_key: None,
    });
    pkg
}

fn make_acp(
    session_id: &str,
    canvas_id: &str,
    parent_session_id: Option<&str>,
    x: f64,
    y: f64,
    visible: bool,
    archived: bool,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: canvas_id.into(),
        title: session_id.into(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: parent_session_id.map(str::to_string),
        archived,
        x,
        y,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible,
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
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: if archived { Some(100) } else { None },
        created_at: 100,
        updated_at: 100,
    }
}

fn boxes_overlap_with_gap(a: &RenderedBox, b: &RenderedBox, gap: f64) -> bool {
    let ox = a.x < b.x + b.width + gap && b.x < a.x + a.width + gap;
    let oy = a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
    ox && oy
}

#[test]
fn place_card_places_widget_artifact_with_anchor_and_acp_session_without_overlap() {
    let root = make_temp_root("kinds");
    let (canvas_svc, store) = make_canvas_service(&root);

    // Zero dimensions are rejected
    assert!(canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::Widget,
                size: (0, 180),
                ..Default::default()
            },
        )
        .is_err());

    // 1. Widget placement on empty canvas -> origin (60, 80), z=1
    let first_widget = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::Widget,
                size: (320, 180),
                parent_anchor: None,
                pinned: false,
                extra_chrome_height: Some(DEFAULT_ACTION_BAR_HEIGHT),
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place first widget");
    assert_eq!((first_widget.x, first_widget.y), (60.0, 80.0));
    assert_eq!(first_widget.z_index, 1);
    assert_eq!(
        first_widget.rendered_box,
        RenderedBox {
            x: 60.0,
            y: 80.0,
            width: 320.0 + CARD_FRAME_BORDER_PX,
            height: 180.0 + CARD_HEADER_HEIGHT + DEFAULT_ACTION_BAR_HEIGHT + CARD_FRAME_BORDER_PX,
        }
    );

    // Persist a parent ACP session at (60, 80) plus a hidden/drawer/archived card that must be ignored
    let parent_acp = make_acp(
        "acp-parent",
        DEFAULT_CANVAS_ID,
        None,
        60.0,
        80.0,
        true,
        false,
    );
    store
        .upsert_acp_session(&parent_acp)
        .expect("upsert parent acp");
    store
        .upsert_acp_session(&make_acp(
            "acp-drawer",
            DEFAULT_CANVAS_ID,
            None,
            460.0,
            80.0,
            true,
            false,
        ))
        .expect("upsert drawer");
    store
        .upsert_acp_session(&make_acp(
            "acp-archived",
            DEFAULT_CANVAS_ID,
            None,
            460.0,
            80.0,
            true,
            true,
        ))
        .expect("upsert archived");
    let parent_box = compute_acp_card_rendered_box(&parent_acp);

    // 2. Artifact placement anchored to acp-parent -> right column (460, 80)
    let first_art = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::Artifact,
                size: (420, 320),
                parent_anchor: Some(CardParentAnchor::Session {
                    session_id: "acp-parent".into(),
                }),
                pinned: false,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place first artifact");
    assert_eq!((first_art.x, first_art.y), (460.0, 80.0));
    assert_eq!(first_art.z_index, 2);
    assert_eq!(
        first_art.rendered_box.height,
        320.0 + CARD_HEADER_HEIGHT + ARTIFACT_SOURCE_BAR_CHROME_HEIGHT + CARD_FRAME_BORDER_PX
    );
    assert!(!boxes_overlap_with_gap(
        &first_art.rendered_box,
        &parent_box,
        CANVAS_RECOMMENDED_GAP
    ));

    // Persist the delivered artifact as a sibling belonging to acp-parent
    let art_pkg = make_artifact("sibling-1", Some("acp-parent"), None);
    store.upsert_widget(&art_pkg, 200).expect("upsert art");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: art_pkg.manifest.id.clone(),
            x: first_art.x,
            y: first_art.y,
            w: first_art.w,
            h: first_art.h,
            visible: true,
            z_index: first_art.z_index,
            pinned: false,
        })
        .expect("upsert art layout");

    // 3. Second artifact anchored to acp-parent cascades neatly below sibling-1 in right column
    let second_art = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::Artifact,
                size: (420, 320),
                parent_anchor: Some(CardParentAnchor::Session {
                    session_id: "acp-parent".into(),
                }),
                pinned: false,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place second artifact");
    assert_eq!(second_art.x, 460.0);
    assert!(second_art.y >= first_art.y + first_art.rendered_box.height);
    assert!(!boxes_overlap_with_gap(
        &second_art.rendered_box,
        &first_art.rendered_box,
        CANVAS_RECOMMENDED_GAP
    ));
    assert!(!boxes_overlap_with_gap(
        &second_art.rendered_box,
        &parent_box,
        CANVAS_RECOMMENDED_GAP
    ));

    // 4. Child AcpSession anchored to acp-parent also cascades below sibling-1 in right column
    let child_acp = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::AcpSession,
                size: (DEFAULT_ACP_CARD_WIDTH, DEFAULT_ACP_CARD_HEIGHT),
                parent_anchor: Some(CardParentAnchor::Session {
                    session_id: "acp-parent".into(),
                }),
                pinned: false,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place child acp");
    assert_eq!(child_acp.x, 460.0);
    assert!(!boxes_overlap_with_gap(
        &child_acp.rendered_box,
        &first_art.rendered_box,
        CANVAS_RECOMMENDED_GAP
    ));
    assert!(!boxes_overlap_with_gap(
        &child_acp.rendered_box,
        &parent_box,
        CANVAS_RECOMMENDED_GAP
    ));

    // 5. Unanchored AcpSession avoids both parent_acp at (60, 80) and wide sibling-1 at (460, 80, w=422)
    let standalone_acp = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::AcpSession,
                size: (DEFAULT_ACP_CARD_WIDTH, DEFAULT_ACP_CARD_HEIGHT),
                parent_anchor: None,
                pinned: false,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place standalone acp");
    assert_eq!((standalone_acp.x, standalone_acp.y), (460.0, 500.0));
    assert!(!boxes_overlap_with_gap(
        &standalone_acp.rendered_box,
        &parent_box,
        CANVAS_RECOMMENDED_GAP
    ));
    assert!(!boxes_overlap_with_gap(
        &standalone_acp.rendered_box,
        &first_art.rendered_box,
        CANVAS_RECOMMENDED_GAP
    ));

    // 6. Pinned Widget uses safe viewport slot (top-right in 1280x800 default viewport)
    let pinned_widget = canvas_svc
        .place_card(
            DEFAULT_CANVAS_ID,
            CardPlacementRequest {
                kind: CardPlacementKind::Widget,
                size: (320, 180),
                parent_anchor: None,
                pinned: true,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .expect("place pinned widget");
    assert_eq!((pinned_widget.x, pinned_widget.y), (942.0, 72.0));
    assert!(pinned_widget.pinned);

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn place_widget_uses_non_overlapping_slots_for_tall_cards_and_acp_occupants() {
    let root = make_temp_root("place-widget");
    let (canvas_svc, store) = make_canvas_service(&root);

    // Tall actioned widget at (60, 80): outer width=322, height=400+30+40+2=472 (y ends at 552)
    let tall = make_widget("com.pulsehub.tall", 320, 400, true, false);
    store.upsert_widget(&tall, 100).expect("upsert tall");
    let l1 = canvas_svc
        .place_widget(DEFAULT_CANVAS_ID, &tall)
        .expect("place tall")
        .expect("placed");
    assert_eq!((l1.x, l1.y), (60.0, 80.0));

    // Seed an active ACP card at (460, 80) -> col 1 is occupied too
    let acp = make_acp("acp-1", DEFAULT_CANVAS_ID, None, 460.0, 80.0, true, false);
    store.upsert_acp_session(&acp).expect("upsert acp");

    // Second imported widget must skip col 0 and col 1, landing at (860, 80) rather than old 60+360=420
    let w2 = make_widget("com.pulsehub.w2", 320, 180, false, false);
    store.upsert_widget(&w2, 101).expect("upsert w2");
    let l2 = canvas_svc
        .place_widget(DEFAULT_CANVAS_ID, &w2)
        .expect("place w2")
        .expect("placed");
    assert_eq!((l2.x, l2.y), (860.0, 80.0));

    let b1 = compute_rendered_box(&l1, Some(&tall));
    let b_acp = compute_acp_card_rendered_box(&acp);
    let b2 = compute_rendered_box(&l2, Some(&w2));
    assert!(!boxes_overlap_with_gap(&b2, &b1, CANVAS_RECOMMENDED_GAP));
    assert!(!boxes_overlap_with_gap(&b2, &b_acp, CANVAS_RECOMMENDED_GAP));

    // Idempotent if already placed on canvas
    assert!(canvas_svc
        .place_widget(DEFAULT_CANVAS_ID, &w2)
        .expect("idempotent")
        .is_none());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn restore_layout_targets_original_canvas_and_avoids_existing_cards() {
    let root = make_temp_root("restore-layout");
    let (canvas_svc, store) = make_canvas_service(&root);

    canvas_svc
        .create(CreateCanvasInput {
            id: Some("ops".into()),
            name: "Ops".into(),
            origin: Origin::UiCanvasCreate,
        })
        .expect("create ops");

    // Occupy (60, 80) on `ops`
    let blocker = make_widget("com.pulsehub.ops-blocker", 320, 180, false, false);
    store.upsert_widget(&blocker, 100).expect("upsert blocker");
    let blocker_layout = canvas_svc
        .place_widget("ops", &blocker)
        .expect("place blocker")
        .expect("placed");

    let archived = make_artifact("ops-report", None, Some("ops"));
    store
        .upsert_widget(&archived, 200)
        .expect("upsert archived");

    let restored = canvas_svc
        .restore_layout(&archived, Some(DEFAULT_CANVAS_ID))
        .expect("restore layout");
    assert_eq!(restored.canvas_id, "ops");
    assert!(restored.visible);
    assert_eq!((restored.x, restored.y), (460.0, 80.0));
    assert!(!boxes_overlap_with_gap(
        &compute_rendered_box(&restored, Some(&archived)),
        &compute_rendered_box(&blocker_layout, Some(&blocker)),
        CANVAS_RECOMMENDED_GAP
    ));

    let _ = std::fs::remove_dir_all(&root);
}
