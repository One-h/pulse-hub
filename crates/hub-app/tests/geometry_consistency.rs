use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::canvas_geometry::{
    compute_acp_card_chrome, compute_acp_card_rendered_box_from_size,
    compute_artifact_card_rendered_box, compute_card_chrome, compute_rendered_box,
};
use hub_app::{AppPaths, CanvasService};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::canvas::{CanvasLayoutItem, CardChromeMetrics, RenderedBox, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::{PlaceCardArgs, PlaceCardResult};
use hub_store::StateStore;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::WidgetPackage;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderedBoxesFixture {
    widget_cases: Vec<WidgetBoxCase>,
    acp_cases: Vec<AcpBoxCase>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WidgetBoxCase {
    name: String,
    layout: CanvasLayoutItem,
    package: Option<WidgetPackage>,
    expected_chrome: CardChromeMetrics,
    expected_rendered_box: RenderedBox,
    expected_artifact_rendered_box: RenderedBox,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcpBoxCase {
    name: String,
    card: AcpCardBoxInput,
    expected_chrome: CardChromeMetrics,
    expected_rendered_box: RenderedBox,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcpCardBoxInput {
    x: f64,
    y: f64,
    w: u32,
    h: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaceCardScenariosFixture {
    scenarios: Vec<PlaceCardScenario>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaceCardScenario {
    name: String,
    widgets: Vec<WidgetPackage>,
    layouts: Vec<CanvasLayoutItem>,
    acp_sessions: Vec<FixtureAcpSession>,
    request: PlaceCardArgs,
    expected: PlaceCardResult,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureAcpSession {
    session_id: String,
    canvas_id: String,
    x: f64,
    y: f64,
    w: u32,
    h: u32,
    visible: bool,
    z_index: i32,
    pinned: bool,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    parent_session_id: Option<String>,
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace root")
        .to_path_buf()
}

fn to_acp_record(item: &FixtureAcpSession) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: item.session_id.clone(),
        canvas_id: item.canvas_id.clone(),
        title: item.session_id.clone(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: item.parent_session_id.clone(),
        archived: item.archived,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        visible: item.visible,
        z_index: item.z_index,
        pinned: item.pinned,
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
        archived_at: if item.archived { Some(100) } else { None },
        created_at: 100,
        updated_at: 100,
    }
}

#[test]
fn rendered_box_and_chrome_match_shared_geometry_fixtures() {
    let fixture_path = repo_root().join("fixtures/geometry/rendered-boxes.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read rendered-boxes.json");
    let fixture: RenderedBoxesFixture =
        serde_json::from_str(&raw).expect("parse rendered-boxes.json");

    assert!(!fixture.widget_cases.is_empty());
    assert!(!fixture.acp_cases.is_empty());

    for case in &fixture.widget_cases {
        let chrome = compute_card_chrome(case.package.as_ref());
        assert_eq!(
            chrome, case.expected_chrome,
            "widget chrome mismatch: {}",
            case.name
        );

        let rbox = compute_rendered_box(&case.layout, case.package.as_ref());
        assert_eq!(
            rbox, case.expected_rendered_box,
            "widget renderedBox mismatch: {}",
            case.name
        );

        let art_box = compute_artifact_card_rendered_box(&case.layout, case.package.as_ref());
        assert_eq!(
            art_box, case.expected_artifact_rendered_box,
            "artifact renderedBox mismatch: {}",
            case.name
        );
    }

    for case in &fixture.acp_cases {
        let chrome = compute_acp_card_chrome();
        assert_eq!(
            chrome, case.expected_chrome,
            "acp chrome mismatch: {}",
            case.name
        );

        let rbox = compute_acp_card_rendered_box_from_size(
            case.card.x,
            case.card.y,
            case.card.w,
            case.card.h,
        );
        assert_eq!(
            rbox, case.expected_rendered_box,
            "acp renderedBox mismatch: {}",
            case.name
        );
    }
}

#[test]
fn place_card_matches_shared_geometry_scenarios() {
    let fixture_path = repo_root().join("fixtures/geometry/place-card-scenarios.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read place-card-scenarios.json");
    let fixture: PlaceCardScenariosFixture =
        serde_json::from_str(&raw).expect("parse place-card-scenarios.json");

    assert!(!fixture.scenarios.is_empty());

    for scenario in fixture.scenarios {
        let temp_root =
            std::env::temp_dir().join(format!("pulse-hub-geom-fixture-{}", Uuid::new_v4()));
        let paths = AppPaths::from_data_dir(&temp_root);
        std::fs::create_dir_all(&paths.widgets_dir).expect("create widgets dir");
        let store = StateStore::open_in_memory().expect("open store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let canvas_svc = CanvasService::new(store.clone(), bus, paths);

        for pkg in &scenario.widgets {
            store.upsert_widget(pkg, 100).expect("upsert widget");
        }
        for layout in &scenario.layouts {
            store.upsert_layout(layout).expect("upsert layout");
        }
        for card in &scenario.acp_sessions {
            store
                .upsert_acp_session(&to_acp_record(card))
                .expect("upsert acp");
        }

        let cid = scenario
            .request
            .canvas_id
            .clone()
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());
        let actual = canvas_svc
            .place_card(&cid, scenario.request.into())
            .expect("place_card");

        assert_eq!(
            actual, scenario.expected,
            "place_card mismatch for scenario: {}",
            scenario.name
        );

        let _ = std::fs::remove_dir_all(&temp_root);
    }
}
