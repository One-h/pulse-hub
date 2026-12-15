mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, ArtifactService, JsonRpcRequest,
    JsonRpcResponse, McpServer,
};
use async_trait::async_trait;
use common::{test_mcp_server, test_mcp_server_with_store};
use core_bus::{AcpRouteDeliverer, AcpRouteDeliveryOutcome, BusError, EventBus};
use hub_app::AppPaths;
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::artifact::{ArtifactLiveStatus, CascadeArtifactsPolicy};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::notifications::{AcpRouteDispatchEvent, NotificationSettings};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex as AsyncMutex;
use tokio::time::{sleep, timeout, Duration};
use widget_pkg::{is_artifact_feedback_rule_for_widget, DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC};

struct RecordingAcpDeliverer {
    calls: AtomicUsize,
    delivered: AsyncMutex<Vec<AcpRouteDispatchEvent>>,
}

impl RecordingAcpDeliverer {
    fn new() -> Self {
        Self {
            calls: AtomicUsize::new(0),
            delivered: AsyncMutex::new(Vec::new()),
        }
    }

    async fn wait_for_count(&self, expected: usize) -> Vec<AcpRouteDispatchEvent> {
        timeout(Duration::from_secs(3), async {
            loop {
                if self.calls.load(Ordering::SeqCst) >= expected {
                    return self.delivered.lock().await.clone();
                }
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("timed out waiting for routed ACP feedback delivery")
    }
}

#[async_trait]
impl AcpRouteDeliverer for RecordingAcpDeliverer {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.delivered.lock().await.push(dispatch.clone());
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some("CI Release Agent".into()),
        })
    }
}

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> JsonRpcResponse {
    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(id)),
        method: "tools/call".into(),
        params: json!({
            "name": name,
            "arguments": arguments,
        }),
    })
    .await
}

fn seed_acp_session(store: &hub_store::StateStore, session_id: &str, title: &str) {
    let now = EventBus::now_ms();
    let rec = AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: "default".into(),
        title: title.to_string(),
        engine: "claude".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 320,
        h: 240,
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
        auto_deliver_artifacts: true,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: now,
        updated_at: now,
    };
    store.upsert_acp_session(&rec).expect("seed acp session");
}

fn contains_key_recursive(val: &Value, target_key: &str) -> bool {
    match val {
        Value::Object(map) => {
            if map.contains_key(target_key) {
                return true;
            }
            map.values().any(|v| contains_key_recursive(v, target_key))
        }
        Value::Array(arr) => arr.iter().any(|v| contains_key_recursive(v, target_key)),
        _ => false,
    }
}

#[tokio::test]
async fn canvas_deliver_schema_exposes_slim_acp_feedback_without_min_or_max_items() {
    let (mcp, _bus) = test_mcp_server();

    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(resp.error.is_none());

    let tools = resp.result.expect("tools/list")["tools"]
        .as_array()
        .cloned()
        .expect("tools array");
    let deliver = tools
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("canvas_deliver"))
        .expect("canvas_deliver tool");

    let live_proposal_schema = deliver
        .pointer("/inputSchema/properties/liveProposal")
        .expect("liveProposal schema property");

    assert!(
        !contains_key_recursive(deliver, "minItems"),
        "canvas_deliver schema must NOT introduce minItems: {deliver}"
    );
    assert!(
        !contains_key_recursive(deliver, "maxItems"),
        "canvas_deliver schema must NOT introduce maxItems: {deliver}"
    );
    assert_eq!(live_proposal_schema["type"], "object");
    assert_eq!(live_proposal_schema["additionalProperties"], true);
    assert!(
        live_proposal_schema["description"]
            .as_str()
            .is_some_and(|d| d.contains("acpFeedback")),
        "liveProposal description must mention acpFeedback: {live_proposal_schema}"
    );
    let deliver_bytes = serde_json::to_string(deliver).unwrap().len();
    let total_bytes: usize = tools
        .iter()
        .map(|t| serde_json::to_string(t).unwrap().len())
        .sum();
    eprintln!(
        "MCP schema metrics: canvas_deliver={} B (limit 18500 B), total_{}_tools={} B (limit 90000 B)",
        deliver_bytes,
        tools.len(),
        total_bytes
    );
    assert!(
        deliver_bytes <= 18_500,
        "canvas_deliver schema must stay <= 18500 B (got {deliver_bytes} B)"
    );

    // ACP guidance stays concise and mentions liveProposal + acpFeedback in both locales
    for locale in [ResolvedLocale::EnUs, ResolvedLocale::ZhCn] {
        let guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-293", locale);
        assert!(guidance.contains("liveProposal"));
        assert!(guidance.contains("acpFeedback"));
    }
}

#[tokio::test]
async fn pending_approval_zero_delivery_and_validation_guardrails() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let deliverer = Arc::new(RecordingAcpDeliverer::new());
    bus.set_acp_route_deliverer(deliverer.clone());
    seed_acp_session(&store, "acp-watch-1", "CI Watcher");

    // Reject > 4 acpFeedback entries
    let too_many = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "too-many-fb",
            "kind": "rich",
            "title": "Too Many Rules",
            "sourceSessionId": "acp-watch-1",
            "content": { "blocks": [{ "type": "kpi", "label": "CI", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "p1", "type": "push", "topic": "ci.status" }],
                "acpFeedback": [
                    { "summary": "r1" },
                    { "summary": "r2" },
                    { "summary": "r3" },
                    { "summary": "r4" },
                    { "summary": "r5" }
                ]
            }
        }),
    )
    .await;
    assert!(
        too_many.error.is_some(),
        "must reject > 4 acpFeedback entries"
    );

    // Reject missing targetSessionId when sourceSessionId is also omitted
    let missing_target = call_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "no-target-fb",
            "kind": "rich",
            "title": "Missing Target",
            "content": { "blocks": [{ "type": "kpi", "label": "CI", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "p1", "type": "push", "topic": "ci.status" }],
                "acpFeedback": { "summary": "Notify me" }
            }
        }),
    )
    .await;
    assert!(
        missing_target.error.is_some(),
        "must reject acpFeedback without targetSessionId or sourceSessionId"
    );

    // Reject secret placeholder in promptTemplate
    let secret_tpl = call_tool(
        &mcp,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "secret-tpl-fb",
            "kind": "rich",
            "title": "Secret Leak",
            "sourceSessionId": "acp-watch-1",
            "content": { "blocks": [{ "type": "kpi", "label": "CI", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "p1", "type": "push", "topic": "ci.status" }],
                "acpFeedback": { "promptTemplate": "Leak {{secret:gh_token}}" }
            }
        }),
    )
    .await;
    assert!(
        secret_tpl.error.is_some(),
        "must reject secret placeholder in acpFeedback.promptTemplate"
    );

    // Valid single-object acpFeedback lands in pending_approval with ZERO active rules & ZERO deliveries
    let ok_resp = call_tool(
        &mcp,
        4,
        "canvas_deliver",
        json!({
            "artifactId": "ci-monitor-zero",
            "kind": "rich",
            "title": "CI Monitor",
            "sourceSessionId": "acp-watch-1",
            "content": { "blocks": [{ "type": "kpi", "label": "CI", "value": "Running" }] },
            "liveProposal": {
                "sources": [{ "id": "ci-push", "type": "push", "topic": "ci.pipeline" }],
                "acpFeedback": {
                    "summary": "Report CI failure to watcher",
                    "conditions": [{ "path": "status", "op": "eq", "value": "failed" }]
                }
            }
        }),
    )
    .await;
    assert!(
        ok_resp.error.is_none(),
        "unexpected error: {:?}",
        ok_resp.error
    );
    let sc = &ok_resp.result.as_ref().unwrap()["structuredContent"];
    assert_eq!(sc["liveStatus"], "pending_approval");
    let widget_id = sc["widgetId"].as_str().unwrap().to_string();

    assert!(
        bus.notifications().list_rules().unwrap().is_empty(),
        "pending_approval must create 0 notification rules before explicit user approval"
    );

    // Publish matching event prior to approval -> MUST NOT deliver
    bus.publish(
        "ci.pipeline",
        json!({ "status": "failed", "runId": "r1" }),
        "test",
    );
    sleep(Duration::from_millis(80)).await;
    assert_eq!(
        deliverer.calls.load(Ordering::SeqCst),
        0,
        "pending_approval monitor card must never route events to ACP"
    );

    // Verify stored proposal normalized single object -> 1-element array with default cooldown 60
    let pkg = store.get_widget(&widget_id).unwrap().unwrap();
    let proposal = pkg.manifest.artifact.unwrap().live_proposal.unwrap();
    assert_eq!(proposal.acp_feedback.len(), 1);
    assert_eq!(
        proposal.acp_feedback[0].cooldown_sec,
        DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC
    );
}

#[tokio::test]
async fn atomic_activation_routing_cooldown_dedup_global_pause_and_quick_toggle() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let deliverer = Arc::new(RecordingAcpDeliverer::new());
    bus.set_acp_route_deliverer(deliverer.clone());
    seed_acp_session(&store, "acp-target-1", "Release Coordinator");
    let artifact_svc = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );

    let delivered = call_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "deploy-watcher",
            "kind": "rich",
            "title": "Deploy Watcher",
            "sourceSessionId": "acp-target-1",
            "content": { "blocks": [{ "type": "kpi", "label": "Deploy", "value": "Pending" }] },
            "liveProposal": {
                "sources": [{ "id": "deploy-push", "type": "push", "topic": "deploy.events" }],
                "acpFeedback": [{
                    "summary": "Notify on failed deploy",
                    "conditions": [{ "path": "status", "op": "eq", "value": "failed" }],
                    "promptTemplate": "Deploy {{deployId}} failed: {{reason}}",
                    "cooldownSec": 0,
                    "dedupKeyTemplate": "{{deployId}}",
                    "dedupTtlSec": 300
                }]
            }
        }),
    )
    .await;
    assert!(delivered.error.is_none());
    let widget_id = delivered.result.unwrap()["structuredContent"]["widgetId"]
        .as_str()
        .unwrap()
        .to_string();

    // 1. Activate with enableFeedback = false -> read-only monitoring (0 feedback rules, 0 deliveries)
    let ro_pkg = artifact_svc
        .activate_live(&widget_id, false)
        .expect("activate read-only");
    assert_eq!(
        ro_pkg.manifest.artifact.as_ref().unwrap().live_status,
        ArtifactLiveStatus::Active
    );
    assert!(artifact_svc
        .list_managed_feedback_rules_for_widget(&widget_id)
        .unwrap()
        .is_empty());

    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-ro", "status": "failed", "reason": "oom" }),
        "test",
    );
    sleep(Duration::from_millis(60)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 0);

    // 2. Quick-enable feedback on the active card via set_artifact_feedback_enabled(true)
    let rules = artifact_svc
        .set_feedback_enabled(&widget_id, true)
        .expect("enable feedback");
    assert_eq!(rules.len(), 1);
    assert!(rules[0].enabled);
    assert_eq!(
        rules[0].source_widget_id.as_deref(),
        Some(widget_id.as_str())
    );
    assert!(is_artifact_feedback_rule_for_widget(
        &rules[0].id,
        &widget_id
    ));

    // Matching event triggers automatic ACP delivery
    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-101", "status": "failed", "reason": "timeout" }),
        "test",
    );
    let dispatches = deliverer.wait_for_count(1).await;
    assert_eq!(dispatches[0].target_session_id, "acp-target-1");
    assert_eq!(
        dispatches[0].source_widget_id.as_deref(),
        Some(widget_id.as_str())
    );
    assert_eq!(
        dispatches[0].rendered_prompt,
        "Deploy d-101 failed: timeout"
    );

    // Same deployId within dedup TTL must be deduplicated
    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-101", "status": "failed", "reason": "timeout" }),
        "test",
    );
    sleep(Duration::from_millis(80)).await;
    assert_eq!(
        deliverer.calls.load(Ordering::SeqCst),
        1,
        "duplicate deployId must be suppressed by dedupKeyTemplate"
    );

    // 3. Respect global autoRoutingPaused = true
    bus.notifications()
        .update_settings(&NotificationSettings {
            auto_routing_paused: true,
            ..NotificationSettings::default()
        })
        .expect("pause global auto-routing");

    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-102", "status": "failed", "reason": "crash" }),
        "test",
    );
    sleep(Duration::from_millis(80)).await;
    assert_eq!(
        deliverer.calls.load(Ordering::SeqCst),
        1,
        "global autoRoutingPaused must block monitor acpFeedback delivery"
    );

    // Resume global autoRoutingPaused -> new event delivers
    bus.notifications()
        .update_settings(&NotificationSettings {
            auto_routing_paused: false,
            ..NotificationSettings::default()
        })
        .expect("resume global auto-routing");

    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-103", "status": "failed", "reason": "dns" }),
        "test",
    );
    let dispatches = deliverer.wait_for_count(2).await;
    assert_eq!(dispatches[1].rendered_prompt, "Deploy d-103 failed: dns");

    // 4. Single-card quick pause stops feedback while keeping monitor card active
    let paused_rules = artifact_svc
        .set_feedback_enabled(&widget_id, false)
        .expect("pause per-card feedback");
    assert_eq!(paused_rules.len(), 1);
    assert!(!paused_rules[0].enabled);
    let still_active = store.get_widget(&widget_id).unwrap().unwrap();
    assert_eq!(
        still_active.manifest.artifact.as_ref().unwrap().live_status,
        ArtifactLiveStatus::Active
    );

    bus.publish(
        "deploy.events",
        json!({ "deployId": "d-104", "status": "failed", "reason": "disk" }),
        "test",
    );
    sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn escalating_or_loosening_acp_feedback_resets_active_card_to_pending_approval() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    seed_acp_session(&store, "acp-orig", "Original Session");
    seed_acp_session(&store, "acp-other", "Other Session");
    let artifact_svc =
        ArtifactService::new(store, bus, AppPaths::from_data_dir(std::env::temp_dir()));

    let base_deliver = call_tool(
        &mcp,
        20,
        "canvas_deliver",
        json!({
            "artifactId": "escalation-monitor",
            "kind": "rich",
            "title": "Escalation Monitor",
            "sourceSessionId": "acp-orig",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "s1", "type": "push", "topic": "svc.health" }],
                "acpFeedback": [{
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "down" },
                        { "path": "severity", "op": "eq", "value": "critical" }
                    ],
                    "cooldownSec": 60
                }]
            }
        }),
    )
    .await;
    let widget_id = base_deliver.result.unwrap()["structuredContent"]["widgetId"]
        .as_str()
        .unwrap()
        .to_string();

    artifact_svc
        .activate_live(&widget_id, true)
        .expect("activate");

    // Tightening cooldown (60 -> 120) stays Active without reset
    let tightened = call_tool(
        &mcp,
        21,
        "canvas_deliver",
        json!({
            "artifactId": "escalation-monitor",
            "kind": "rich",
            "title": "Escalation Monitor",
            "sourceSessionId": "acp-orig",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "s1", "type": "push", "topic": "svc.health" }],
                "acpFeedback": [{
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "down" },
                        { "path": "severity", "op": "eq", "value": "critical" }
                    ],
                    "cooldownSec": 120
                }]
            }
        }),
    )
    .await;
    let sc_tight = &tightened.result.unwrap()["structuredContent"];
    assert_eq!(sc_tight["liveStatus"], "active");
    assert_eq!(sc_tight["permissionReset"], false);
    let synced_rules = artifact_svc
        .list_managed_feedback_rules_for_widget(&widget_id)
        .unwrap();
    assert_eq!(synced_rules[0].cooldown_sec, 120);

    // Case A: Shortening cooldown (120 -> 10) must reset to pending_approval and disable rules
    let shorter = call_tool(
        &mcp,
        22,
        "canvas_deliver",
        json!({
            "artifactId": "escalation-monitor",
            "kind": "rich",
            "title": "Escalation Monitor",
            "sourceSessionId": "acp-orig",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "s1", "type": "push", "topic": "svc.health" }],
                "acpFeedback": [{
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "down" },
                        { "path": "severity", "op": "eq", "value": "critical" }
                    ],
                    "cooldownSec": 10
                }]
            }
        }),
    )
    .await;
    let sc_short = &shorter.result.unwrap()["structuredContent"];
    assert_eq!(sc_short["liveStatus"], "pending_approval");
    assert_eq!(sc_short["permissionReset"], true);
    assert!(artifact_svc
        .list_managed_feedback_rules_for_widget(&widget_id)
        .unwrap()
        .iter()
        .all(|r| !r.enabled));

    // Re-activate, then Case B: changing targetSessionId must reset
    artifact_svc
        .activate_live(&widget_id, true)
        .expect("re-activate");
    let retarget = call_tool(
        &mcp,
        23,
        "canvas_deliver",
        json!({
            "artifactId": "escalation-monitor",
            "kind": "rich",
            "title": "Escalation Monitor",
            "sourceSessionId": "acp-orig",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "s1", "type": "push", "topic": "svc.health" }],
                "acpFeedback": [{
                    "targetSessionId": "acp-other",
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "down" },
                        { "path": "severity", "op": "eq", "value": "critical" }
                    ],
                    "cooldownSec": 10
                }]
            }
        }),
    )
    .await;
    assert_eq!(
        retarget.result.unwrap()["structuredContent"]["liveStatus"],
        "pending_approval"
    );

    // Re-activate, then Case C: loosening conditions (dropping a condition) must reset
    artifact_svc
        .activate_live(&widget_id, true)
        .expect("re-activate 2");
    let loosened = call_tool(
        &mcp,
        24,
        "canvas_deliver",
        json!({
            "artifactId": "escalation-monitor",
            "kind": "rich",
            "title": "Escalation Monitor",
            "sourceSessionId": "acp-orig",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "s1", "type": "push", "topic": "svc.health" }],
                "acpFeedback": [{
                    "targetSessionId": "acp-other",
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "down" }
                    ],
                    "cooldownSec": 10
                }]
            }
        }),
    )
    .await;
    assert_eq!(
        loosened.result.unwrap()["structuredContent"]["liveStatus"],
        "pending_approval"
    );
}

#[tokio::test]
async fn lifecycle_cleanup_on_pause_archive_delete_widget_and_archive_delete_acp_session() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    seed_acp_session(&store, "acp-life-1", "Lifecycle Session 1");
    seed_acp_session(&store, "acp-life-2", "Lifecycle Session 2");
    let artifact_svc =
        ArtifactService::new(store, bus, AppPaths::from_data_dir(std::env::temp_dir()));

    // Helper to deliver and activate a monitor card targeting a session
    async fn deliver_and_activate(
        mcp: &McpServer,
        artifact_svc: &ArtifactService,
        id: i64,
        slug: &str,
        session_id: &str,
    ) -> String {
        let resp = call_tool(
            mcp,
            id,
            "canvas_deliver",
            json!({
                "artifactId": slug,
                "kind": "rich",
                "title": format!("Monitor {slug}"),
                "sourceSessionId": session_id,
                "content": { "blocks": [{ "type": "kpi", "label": "State", "value": "OK" }] },
                "liveProposal": {
                    "sources": [{ "id": "push-1", "type": "push", "topic": format!("mon.{slug}") }],
                    "acpFeedback": [{ "summary": format!("Feedback {slug}"), "cooldownSec": 60 }]
                }
            }),
        )
        .await;
        assert!(resp.error.is_none());
        let wid = resp.result.unwrap()["structuredContent"]["widgetId"]
            .as_str()
            .unwrap()
            .to_string();
        artifact_svc
            .activate_live(&wid, true)
            .expect("activate monitor");
        wid
    }

    // 1. pause_live disables rules; re-activating restores them
    let w1 = deliver_and_activate(&mcp, &artifact_svc, 30, "life-pause", "acp-life-1").await;
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w1)
            .unwrap()[0]
            .enabled
    );
    artifact_svc.pause_live(&w1).expect("pause live");
    assert!(
        !artifact_svc
            .list_managed_feedback_rules_for_widget(&w1)
            .unwrap()[0]
            .enabled
    );
    artifact_svc
        .activate_live(&w1, true)
        .expect("re-activate live");
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w1)
            .unwrap()[0]
            .enabled
    );

    // 2. archive disables rules; widget_delete purges rules completely
    artifact_svc.archive(&w1).expect("archive artifact");
    assert!(
        !artifact_svc
            .list_managed_feedback_rules_for_widget(&w1)
            .unwrap()[0]
            .enabled
    );
    let del_resp = call_tool(
        &mcp,
        31,
        "widget_delete",
        json!({ "id": w1, "confirmed": true }),
    )
    .await;
    assert!(del_resp.error.is_none());
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w1)
            .unwrap()
            .is_empty(),
        "widget_delete must purge all managed feedback rules"
    );

    // 3. acp_archive disables managed feedback rules targeting that session (even with cascadeArtifacts: keep)
    let w2 = deliver_and_activate(&mcp, &artifact_svc, 32, "life-acp-arch", "acp-life-1").await;
    let w_other =
        deliver_and_activate(&mcp, &artifact_svc, 33, "life-acp-other", "acp-life-2").await;
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w2)
            .unwrap()[0]
            .enabled
    );
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w_other)
            .unwrap()[0]
            .enabled
    );

    let arch_acp = call_tool(
        &mcp,
        34,
        "acp_archive",
        json!({ "sessionId": "acp-life-1", "cascadeArtifacts": "keep" }),
    )
    .await;
    assert!(arch_acp.error.is_none());
    assert!(
        !artifact_svc
            .list_managed_feedback_rules_for_widget(&w2)
            .unwrap()[0]
            .enabled,
        "acp_archive must disable feedback rules pointing to archived session"
    );
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w_other)
            .unwrap()[0]
            .enabled,
        "unrelated session feedback rules must stay untouched"
    );

    // 4. acp_delete removes managed feedback rules pointing to deleted session (zero zombie rules)
    let del_acp = call_tool(
        &mcp,
        35,
        "acp_delete",
        json!({ "sessionId": "acp-life-1", "confirmed": true, "cascadeArtifacts": "keep" }),
    )
    .await;
    assert!(del_acp.error.is_none());
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w2)
            .unwrap()
            .is_empty(),
        "acp_delete must clean up all managed feedback rules pointing to deleted session"
    );
    assert!(
        artifact_svc
            .list_managed_feedback_rules_for_widget(&w_other)
            .unwrap()[0]
            .enabled,
        "unrelated session feedback rules must remain active"
    );

    // 5. Cascade delete on session also cleans up feedback rules for its artifacts
    let _ = artifact_svc
        .apply_session_artifact_cascade("acp-life-2", CascadeArtifactsPolicy::Delete, "test")
        .expect("cascade delete");
    assert!(artifact_svc
        .list_managed_feedback_rules_for_widget(&w_other)
        .unwrap()
        .is_empty());
}
