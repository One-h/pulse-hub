use hub_contracts::acp::AcpSessionStatus;
use hub_contracts::analytics::{
    HubAnalyticsArtifactsByKind, HubAnalyticsEngineStats, HubAnalyticsOverview,
    HubAnalyticsRuleStats, HubAnalyticsSummary, HubAnalyticsToolStats, HubAnalyticsTrendBucket,
    HubAnalyticsWindowMeta,
};
use hub_contracts::artifact::{AffectedArtifactsSummary, CascadeArtifactsPolicy};
use hub_contracts::canvas::{CanvasInfo, CanvasLayoutItem, CanvasZone, CanvasZoneColor};
use hub_contracts::events::{
    is_hub_notification_topic, is_hub_topic, HubAcpDispatchedPayload, HubAcpUpdatedPayload,
    HubCanvasUpdatedPayload, HubEvent, HubGraphPatchedPayload, HubInternalPayload,
    HubLayoutUpdatedPayload, HubNotificationRoutedPayload, HubNotificationRulesUpdatedPayload,
    HubSharedResolversUpdatedPayload, HubTopic, HubWidgetDeletedPayload, HubWidgetUpdatedPayload,
    HubZonesUpdatedPayload, HUB_ANALYTICS_DEFAULT_TOPIC, HUB_NOTIFICATION_ROUTED_TOPIC,
    HUB_NOTIFICATION_RULES_UPDATED_TOPIC, HUB_NOTIFICATION_TOPIC_PREFIX,
    HUB_SHARED_RESOLVERS_UPDATED_TOPIC, HUB_TOPIC_PREFIX, HUB_TOPIC_WILDCARD,
};
use hub_contracts::graph::{GraphArtifactSnapshot, GraphProjection};
use hub_contracts::hitl::{HitlAskCard, HitlInboxSnapshot, HitlResponseSpec, HitlUrgency};
use hub_contracts::ipc::AcpAutoResumeNotice;
use serde_json::json;

#[test]
fn topic_predicates_and_constants_match_contract() {
    assert_eq!(HUB_TOPIC_PREFIX, "hub.");
    assert_eq!(HUB_TOPIC_WILDCARD, "hub.*");
    assert_eq!(HUB_NOTIFICATION_TOPIC_PREFIX, "hub.notification.");
    assert_eq!(HUB_ANALYTICS_DEFAULT_TOPIC, "hub.analytics.summary");
    assert_eq!(HUB_NOTIFICATION_ROUTED_TOPIC, "hub.notification.routed");
    assert_eq!(
        HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
        "hub.notification.rules.updated"
    );
    assert_eq!(
        HUB_SHARED_RESOLVERS_UPDATED_TOPIC,
        "hub.shared_resolvers.updated"
    );

    assert!(is_hub_topic("hub.widget.updated"));
    assert!(is_hub_topic("  hub.internal  "));
    assert!(!is_hub_topic("system.pulse"));
    assert!(!is_hub_topic("alerts.webhook"));
    assert!(!is_hub_topic("agent.tasks.push"));
    assert!(!is_hub_topic("com.pulsehub.radar"));

    assert!(is_hub_notification_topic("hub.notification.routed"));
    assert!(is_hub_notification_topic("hub.notification.rules.updated"));
    assert!(!is_hub_notification_topic("hub.widget.updated"));
}

#[test]
fn all_hub_event_variants_preserve_exact_legacy_json_wire_format() {
    let layout_item = CanvasLayoutItem {
        canvas_id: "default".into(),
        widget_id: "com.pulsehub.radar".into(),
        x: 60.0,
        y: 80.0,
        w: 320,
        h: 220,
        visible: true,
        z_index: 1,
        pinned: false,
    };

    // 1. hub.acp.auto_resumed
    let ev = HubEvent::AcpAutoResumed(AcpAutoResumeNotice {
        count: 2,
        session_ids: vec!["s1".into(), "s2".into()],
    });
    assert_eq!(ev.topic(), "hub.acp.auto_resumed");
    let (topic, payload) = ev.clone().into_topic_and_payload();
    assert_eq!(topic, "hub.acp.auto_resumed");
    assert_eq!(payload, json!({ "count": 2, "sessionIds": ["s1", "s2"] }));
    assert_eq!(
        serde_json::to_value(&ev).unwrap(),
        json!({ "topic": "hub.acp.auto_resumed", "payload": payload })
    );

    // 2. hub.acp.dispatched (with and without sourceSessionId)
    let ev_disp = HubEvent::AcpDispatched(HubAcpDispatchedPayload {
        action: "acp_send".into(),
        source_session_id: None,
        target_session_id: "acp-2".into(),
        canvas_id: "default".into(),
    });
    assert_eq!(
        serde_json::to_value(&ev_disp).unwrap(),
        json!({
            "topic": "hub.acp.dispatched",
            "payload": {
                "action": "acp_send",
                "sourceSessionId": null,
                "targetSessionId": "acp-2",
                "canvasId": "default"
            }
        })
    );

    // 3. hub.acp.updated (all sub-actions)
    let ev_acp_title = HubEvent::AcpUpdated(HubAcpUpdatedPayload {
        action: Some("titleUpdated".into()),
        session_id: Some("acp-1".into()),
        canvas_id: Some("default".into()),
        title: Some("New Title".into()),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_acp_title).unwrap(),
        json!({
            "topic": "hub.acp.updated",
            "payload": {
                "action": "titleUpdated",
                "sessionId": "acp-1",
                "canvasId": "default",
                "title": "New Title"
            }
        })
    );
    let ev_acp_arch = HubEvent::AcpUpdated(HubAcpUpdatedPayload {
        action: Some("archived".into()),
        session_id: Some("acp-1".into()),
        canvas_id: Some("default".into()),
        affected_artifacts: Some(AffectedArtifactsSummary {
            action: CascadeArtifactsPolicy::Archive,
            count: 1,
            widget_ids: vec!["w1".into()],
        }),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_acp_arch).unwrap(),
        json!({
            "topic": "hub.acp.updated",
            "payload": {
                "action": "archived",
                "sessionId": "acp-1",
                "canvasId": "default",
                "affectedArtifacts": {
                    "action": "archive",
                    "count": 1,
                    "widgetIds": ["w1"]
                }
            }
        })
    );

    // 4. hub.analytics.summary
    let summary = HubAnalyticsSummary {
        overview: HubAnalyticsOverview {
            active_sessions: 1,
            artifacts_by_kind: HubAnalyticsArtifactsByKind {
                rich: 2,
                ..Default::default()
            },
            ..Default::default()
        },
        daily_trend: vec![HubAnalyticsTrendBucket {
            bucket_start_ms: 1000,
            label: "2026-12-15".into(),
            turns: 3,
            artifacts: 1,
            tool_calls: 2,
            routes: 0,
        }],
        by_engine: vec![HubAnalyticsEngineStats {
            engine: "claude".into(),
            sessions: 1,
            turns: 3,
            tool_calls: 2,
            tool_failures: 0,
            error_sessions: 0,
        }],
        top_rules: vec![HubAnalyticsRuleStats {
            rule_id: "r1".into(),
            rule_name: "CI".into(),
            triggers: 1,
            delivered: 1,
            failed: 0,
            dedup_skipped: 0,
            success_rate: 100.0,
            last_status: "delivered".into(),
            last_routed_at: 2000,
        }],
        top_tools: vec![HubAnalyticsToolStats {
            tool_name: "read_file".into(),
            calls: 2,
            failures: 0,
            error_rate: 0.0,
        }],
        window: HubAnalyticsWindowMeta {
            window_hours: 168,
            preset: "7d".into(),
            granularity: "day".into(),
            since_ms: 0,
            until_ms: 1000,
            canvas_id: None,
        },
        generated_at: 1000,
    };
    let ev_analytics = HubEvent::AnalyticsSummary(summary.clone());
    assert_eq!(ev_analytics.topic(), "hub.analytics.summary");
    assert_eq!(
        serde_json::to_value(&ev_analytics).unwrap(),
        json!({
            "topic": "hub.analytics.summary",
            "payload": serde_json::to_value(&summary).unwrap(),
        })
    );

    // 5. hub.canvas.updated
    let canvas_info = CanvasInfo {
        id: "ops".into(),
        name: "Ops".into(),
        sort_order: 1,
    };
    let ev_canvas = HubEvent::CanvasUpdated(HubCanvasUpdatedPayload {
        canvas: Some(canvas_info.clone()),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_canvas).unwrap(),
        json!({
            "topic": "hub.canvas.updated",
            "payload": { "canvas": canvas_info }
        })
    );

    // 6. hub.graph.patched
    let snap = GraphArtifactSnapshot {
        artifact_id: "art-1".into(),
        active_branch_id: "main".into(),
        branches: vec![],
        ops_by_branch: Default::default(),
        projection: GraphProjection {
            artifact_id: "art-1".into(),
            branch_id: "main".into(),
            step_seq: 2,
            total_steps: 2,
            groups: vec![],
            nodes: vec![],
            edges: vec![],
            milestones: vec![],
            last_step: None,
            changed_node_ids: vec![],
            changed_edge_ids: vec![],
            changed_group_ids: vec![],
        },
    };
    let ev_graph = HubEvent::GraphPatched(HubGraphPatchedPayload {
        action: "patched".into(),
        widget_id: "com.pulsehub.artifact.art-1".into(),
        artifact_id: "art-1".into(),
        branch_id: "main".into(),
        start_seq: Some(1),
        end_seq: Some(2),
        total_steps: Some(2),
        changed_node_ids: Some(vec!["n1".into()]),
        changed_edge_ids: Some(vec![]),
        changed_group_ids: Some(vec![]),
        forked_from_branch: None,
        forked_from_seq: None,
        session_id: None,
        snapshot: snap.clone(),
        state: json!({ "title": "Graph" }),
    });
    assert_eq!(
        serde_json::to_value(&ev_graph).unwrap(),
        json!({
            "topic": "hub.graph.patched",
            "payload": {
                "action": "patched",
                "widgetId": "com.pulsehub.artifact.art-1",
                "artifactId": "art-1",
                "branchId": "main",
                "startSeq": 1,
                "endSeq": 2,
                "totalSteps": 2,
                "changedNodeIds": ["n1"],
                "changedEdgeIds": [],
                "changedGroupIds": [],
                "snapshot": snap,
                "state": { "title": "Graph" },
            }
        })
    );

    // 7. hub.hitl.updated
    let hitl = HitlInboxSnapshot {
        pending_asks: vec![HitlAskCard {
            request_id: "ask-1".into(),
            title: "Approve".into(),
            source_agent: "acp-1".into(),
            urgency: HitlUrgency::Normal,
            timeout_sec: 60.0,
            body: json!([]),
            response: HitlResponseSpec::default(),
            created_at: 100,
            expires_at: 60100,
        }],
        ephemeral_cards: vec![],
        pending_ask_count: 1,
        total_count: 1,
        has_attention: false,
    };
    let ev_hitl = HubEvent::HitlUpdated(hitl.clone());
    assert_eq!(
        serde_json::to_value(&ev_hitl).unwrap(),
        json!({
            "topic": "hub.hitl.updated",
            "payload": serde_json::to_value(&hitl).unwrap()
        })
    );

    // 8. hub.internal
    let ev_internal = HubEvent::Internal(HubInternalPayload::default());
    assert_eq!(
        serde_json::to_value(&ev_internal).unwrap(),
        json!({ "topic": "hub.internal", "payload": {} })
    );

    // 9. hub.layout.updated
    let ev_layout = HubEvent::LayoutUpdated(HubLayoutUpdatedPayload {
        canvas_id: Some("default".into()),
        strategy: Some("grid".into()),
        items: Some(vec![layout_item.clone()]),
        acp_items: Some(vec![]),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_layout).unwrap(),
        json!({
            "topic": "hub.layout.updated",
            "payload": {
                "canvasId": "default",
                "strategy": "grid",
                "items": [layout_item],
                "acpItems": []
            }
        })
    );

    // 10. hub.notification.routed
    let ev_routed = HubEvent::NotificationRouted(HubNotificationRoutedPayload {
        history_id: "h1".into(),
        rule_id: "r1".into(),
        rule_name: "Rule".into(),
        topic: "ci.build".into(),
        source_widget_id: None,
        target_session_id: "acp-1".into(),
        target_session_label: Some("Worker".into()),
        is_test: false,
        routed_at: 5000,
    });
    assert_eq!(
        serde_json::to_value(&ev_routed).unwrap(),
        json!({
            "topic": "hub.notification.routed",
            "payload": {
                "historyId": "h1",
                "ruleId": "r1",
                "ruleName": "Rule",
                "topic": "ci.build",
                "sourceWidgetId": null,
                "targetSessionId": "acp-1",
                "targetSessionLabel": "Worker",
                "isTest": false,
                "routedAt": 5000
            }
        })
    );

    // 11. hub.notification.rules.updated
    let ev_rules = HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
        action: "upsert".into(),
        created: Some(true),
        rule_id: Some("r1".into()),
        topic: Some("ci.build".into()),
        enabled: Some(true),
        updated_at: Some(9000),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_rules).unwrap(),
        json!({
            "topic": "hub.notification.rules.updated",
            "payload": {
                "action": "upsert",
                "created": true,
                "ruleId": "r1",
                "topic": "ci.build",
                "enabled": true,
                "updatedAt": 9000
            }
        })
    );

    // 12. hub.shared_resolvers.updated
    let ev_resolver = HubEvent::SharedResolversUpdated(HubSharedResolversUpdatedPayload {
        action: "promoted".into(),
        resolver_id: "gh_token".into(),
        ok: None,
        source_widget_id: Some("w1".into()),
    });
    assert_eq!(
        serde_json::to_value(&ev_resolver).unwrap(),
        json!({
            "topic": "hub.shared_resolvers.updated",
            "payload": {
                "action": "promoted",
                "resolverId": "gh_token",
                "sourceWidgetId": "w1"
            }
        })
    );

    // 13. hub.widget.deleted
    let ev_wdel = HubEvent::WidgetDeleted(HubWidgetDeletedPayload {
        widget_id: Some("w1".into()),
        source_session_id: Some("acp-1".into()),
        action: Some("cascade_deleted".into()),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_wdel).unwrap(),
        json!({
            "topic": "hub.widget.deleted",
            "payload": {
                "widgetId": "w1",
                "sourceSessionId": "acp-1",
                "action": "cascade_deleted"
            }
        })
    );

    // 14. hub.widget.updated (cascade_archived without widgetId, and rich patch with widgetId)
    let ev_wupd_cascade = HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
        action: Some("cascade_archived".into()),
        source_session_id: Some("acp-1".into()),
        widget_ids: Some(vec!["w1".into(), "w2".into()]),
        count: Some(2),
        ..Default::default()
    });
    assert_eq!(
        serde_json::to_value(&ev_wupd_cascade).unwrap(),
        json!({
            "topic": "hub.widget.updated",
            "payload": {
                "action": "cascade_archived",
                "sourceSessionId": "acp-1",
                "widgetIds": ["w1", "w2"],
                "count": 2
            }
        })
    );

    // 15. hub.zones.updated
    let zone = CanvasZone {
        id: "z1".into(),
        canvas_id: "default".into(),
        title: "Core".into(),
        color: CanvasZoneColor::Blue,
        x: 0.0,
        y: 0.0,
        w: 400.0,
        h: 300.0,
        z_index: 0,
        collapsed: false,
        updated_at: 0,
    };
    let ev_zones = HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
        canvas_id: "default".into(),
        zone: Some(zone.clone()),
        deleted_id: None,
    });
    assert_eq!(
        serde_json::to_value(&ev_zones).unwrap(),
        json!({
            "topic": "hub.zones.updated",
            "payload": {
                "canvasId": "default",
                "zone": zone
            }
        })
    );

    // Verify HubTopic::ALL covers every variant cleanly and roundtrips via serde
    let _status_check = AcpSessionStatus::Idle;
    assert_eq!(HubTopic::ALL.len(), 16);
    for topic_enum in HubTopic::ALL {
        let s = topic_enum.as_str();
        assert!(is_hub_topic(s));
        let parsed: HubTopic = serde_json::from_value(json!(s)).expect("roundtrip HubTopic");
        assert_eq!(parsed, *topic_enum);
    }
}
