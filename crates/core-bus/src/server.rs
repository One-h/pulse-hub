use crate::bus::EventBus;
use crate::error::BusError;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use tokio::net::TcpListener;
use tracing::info;
use widget_pkg::{
    HitlAskStatus, HitlAskSubmission, HitlInboxSnapshot, SandboxContextResult, TopicSummary,
    WidgetPkgError, WidgetVerifyResult,
};

#[derive(Clone)]
pub struct BusServerState {
    pub bus: EventBus,
    pub bearer_token: String,
}

#[derive(Deserialize)]
struct WsQuery {
    token: Option<String>,
}

#[derive(Serialize)]
struct HealthResp {
    status: &'static str,
    version: &'static str,
}

fn verify_bearer(headers: &HeaderMap, expected: &str) -> bool {
    let Some(auth) = headers.get(axum::http::header::AUTHORIZATION) else {
        return false;
    };
    let Ok(raw) = auth.to_str() else {
        return false;
    };
    raw.strip_prefix("Bearer ")
        .is_some_and(|tok| tok == expected)
}

async fn health() -> Json<HealthResp> {
    Json(HealthResp {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

async fn push_topic(
    State(state): State<BusServerState>,
    headers: HeaderMap,
    Path(topic): Path<String>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    if !verify_bearer(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    let event = state.bus.publish(topic, payload, "push:http");
    (StatusCode::OK, Json(json!({ "ok": true, "event": event })))
}

async fn list_topics(
    State(state): State<BusServerState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TopicSummary>>, StatusCode> {
    if !verify_bearer(&headers, &state.bearer_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(state.bus.list_topics()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HitlRespondBody {
    status: HitlAskStatus,
    #[serde(default)]
    choice: Option<String>,
    #[serde(default)]
    values: HashMap<String, Value>,
    #[serde(default)]
    comment: Option<String>,
}

async fn list_hitl_cards(
    State(state): State<BusServerState>,
    headers: HeaderMap,
) -> Result<Json<HitlInboxSnapshot>, StatusCode> {
    if !verify_bearer(&headers, &state.bearer_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(state.bus.hitl().snapshot()))
}

async fn respond_hitl_ask(
    State(state): State<BusServerState>,
    headers: HeaderMap,
    Path(request_id): Path<String>,
    Json(body): Json<HitlRespondBody>,
) -> impl IntoResponse {
    if !verify_bearer(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    let submission = HitlAskSubmission {
        request_id,
        status: body.status,
        choice: body.choice,
        values: body.values,
        comment: body.comment,
    };

    match state.bus.hitl().submit_ask_response(submission) {
        Ok(result) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "result": result,
                "snapshot": state.bus.hitl().snapshot(),
            })),
        ),
        Err(BusError::HitlNotFound(msg)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": msg })),
        ),
        Err(BusError::WidgetPkg(WidgetPkgError::InvalidHitl(msg))) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": msg })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

async fn dismiss_hitl_present_card(
    State(state): State<BusServerState>,
    headers: HeaderMap,
    Path(card_id): Path<String>,
) -> impl IntoResponse {
    if !verify_bearer(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.bus.hitl().dismiss_present(&card_id) {
        Ok(dismissed) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "dismissed": dismissed,
                "snapshot": state.bus.hitl().snapshot(),
            })),
        ),
        Err(BusError::HitlConflict(msg)) => (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": msg })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

async fn clear_completed_hitl_present_cards(
    State(state): State<BusServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !verify_bearer(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.bus.hitl().clear_completed_present_cards() {
        Ok(result) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "clearedCount": result.cleared_count,
                "snapshot": result.snapshot,
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

async fn clear_all_hitl_present_cards(
    State(state): State<BusServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !verify_bearer(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.bus.hitl().clear_all_present_cards() {
        Ok(result) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "clearedCount": result.cleared_count,
                "snapshot": result.snapshot,
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err.to_string() })),
        ),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<BusServerState>,
    headers: HeaderMap,
    Query(query): Query<WsQuery>,
) -> impl IntoResponse {
    let authorized = verify_bearer(&headers, &state.bearer_token)
        || query
            .token
            .as_deref()
            .is_some_and(|tok| tok == state.bearer_token);
    if !authorized {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    ws.on_upgrade(move |socket| handle_ws_socket(socket, state.bus))
}

struct WsClientGuard {
    bus: EventBus,
}

impl Drop for WsClientGuard {
    fn drop(&mut self) {
        self.bus.verify_broker().decrement_clients();
    }
}

async fn handle_ws_socket(socket: WebSocket, bus: EventBus) {
    bus.verify_broker().increment_clients();
    let _client_guard = WsClientGuard { bus: bus.clone() };

    let (mut sender, mut receiver) = socket.split();
    let mut rx = bus.subscribe();
    let mut verify_rx = bus.verify_broker().subscribe_requests();
    let mut context_rx = bus.context_broker().subscribe_requests();
    let mut notif_rx = bus.notifications().subscribe_triggers();
    let mut routing_rx = bus.notifications().subscribe_routing_updates();
    let initial_hitl = bus.hitl().snapshot();

    let send_task = tokio::spawn(async move {
        if initial_hitl.total_count > 0 {
            let sync_event = widget_pkg::BusEvent {
                topic: "hub.hitl.updated".to_string(),
                payload: serde_json::to_value(&initial_hitl).unwrap_or_else(|_| json!({})),
                ts: EventBus::now_ms(),
                source: "hitl:sync".to_string(),
            };
            if let Ok(text) = serde_json::to_string(&sync_event) {
                if sender.send(Message::Text(text.into())).await.is_err() {
                    return;
                }
            }
        }
        loop {
            let outbound: Option<String> = tokio::select! {
                res = rx.recv() => match res {
                    Ok(event) => serde_json::to_string(&event).ok(),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                res = verify_rx.recv() => match res {
                    Ok(req) => serde_json::to_string(&json!({
                        "type": "widget.verify.request",
                        "requestId": req.request_id,
                        "package": req.package,
                        "sampleEvent": req.sample_event,
                        "sampleState": req.sample_state,
                        "sampleConfig": req.sample_config,
                    })).ok(),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                res = context_rx.recv() => match res {
                    Ok(req) => serde_json::to_string(&json!({
                        "type": "widget.context.request",
                        "requestId": req.request_id,
                        "widgetId": req.widget_id,
                        "logicJs": req.logic_js,
                        "state": req.state,
                        "config": req.config,
                    })).ok(),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                res = notif_rx.recv() => match res {
                    Ok(trigger) => serde_json::to_string(&json!({
                        "type": "notification.fired",
                        "notification": trigger,
                    })).ok(),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
                res = routing_rx.recv() => match res {
                    Ok(entry) => serde_json::to_string(&json!({
                        "type": "acp.routing.updated",
                        "entry": entry,
                    })).ok(),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
            };
            if let Some(text) = outbound {
                if sender.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if let Message::Text(text) = msg {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                if val.get("type").and_then(Value::as_str) == Some("widget.verify.result") {
                    if let (Some(req_id), Some(result_val)) = (
                        val.get("requestId").and_then(Value::as_str),
                        val.get("result").cloned(),
                    ) {
                        if let Ok(result) = serde_json::from_value::<WidgetVerifyResult>(result_val)
                        {
                            bus.verify_broker().complete_request(req_id, result).await;
                        }
                    }
                    continue;
                }
                if val.get("type").and_then(Value::as_str) == Some("widget.context.result") {
                    if let (Some(req_id), Some(result_val)) = (
                        val.get("requestId").and_then(Value::as_str),
                        val.get("result").cloned(),
                    ) {
                        if let Ok(result) =
                            serde_json::from_value::<SandboxContextResult>(result_val)
                        {
                            bus.context_broker().complete_request(req_id, result).await;
                        }
                    }
                    continue;
                }
                if let (Some(topic), Some(payload)) = (
                    val.get("topic").and_then(Value::as_str),
                    val.get("payload").cloned(),
                ) {
                    bus.publish(topic.to_string(), payload, "push:ws");
                }
            }
        }
    }

    send_task.abort();
}

pub fn build_bus_router(state: BusServerState) -> Router {
    Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/push/{topic}", post(push_topic))
        .route("/api/v1/topics", get(list_topics))
        .route("/api/v1/hitl/cards", get(list_hitl_cards))
        .route(
            "/api/v1/hitl/ask/{request_id}/respond",
            post(respond_hitl_ask),
        )
        .route(
            "/api/v1/hitl/present/{card_id}/dismiss",
            post(dismiss_hitl_present_card),
        )
        .route(
            "/api/v1/hitl/present/clear-completed",
            post(clear_completed_hitl_present_cards),
        )
        .route(
            "/api/v1/hitl/present/clear-all",
            post(clear_all_hitl_present_cards),
        )
        .route("/api/v1/ws", get(ws_handler))
        .with_state(state)
}

/// Bind strictly to `127.0.0.1` per security guardrails.
pub async fn bind_local_listener(port: u16) -> std::io::Result<(TcpListener, SocketAddr)> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr).await?;
    let bound = listener.local_addr()?;
    info!(%bound, "core-bus local server bound to loopback");
    Ok((listener, bound))
}
