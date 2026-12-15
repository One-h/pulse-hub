use crate::bus::EventBus;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use hub_contracts::bus::{BusEvent, SandboxContextResult, WidgetVerifyResult};
use hub_contracts::events::is_hub_topic;
use hub_contracts::notifications::TopicSummary;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing::info;

pub type WsInitialSyncProvider = Arc<dyn Fn() -> Vec<BusEvent> + Send + Sync>;

#[derive(Clone)]
pub struct BusServerState {
    pub bus: EventBus,
    pub bearer_token: String,
}

#[derive(Clone)]
struct BusRouterState {
    bus: EventBus,
    bearer_token: String,
    initial_ws_sync: Option<WsInitialSyncProvider>,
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

pub fn verify_bearer_header(headers: &HeaderMap, expected: &str) -> bool {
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
    State(state): State<BusRouterState>,
    headers: HeaderMap,
    Path(topic): Path<String>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }
    if is_hub_topic(&topic) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "cannot publish to reserved system hub.* topic" })),
        );
    }

    let event = state.bus.publish(topic, payload, "push:http");
    (StatusCode::OK, Json(json!({ "ok": true, "event": event })))
}

async fn list_topics(
    State(state): State<BusRouterState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TopicSummary>>, StatusCode> {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(state.bus.list_topics()))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<BusRouterState>,
    headers: HeaderMap,
    Query(query): Query<WsQuery>,
) -> impl IntoResponse {
    let authorized = verify_bearer_header(&headers, &state.bearer_token)
        || query
            .token
            .as_deref()
            .is_some_and(|tok| tok == state.bearer_token);
    if !authorized {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let initial_events = state
        .initial_ws_sync
        .as_ref()
        .map(|provider| provider())
        .unwrap_or_default();
    ws.on_upgrade(move |socket| handle_ws_socket(socket, state.bus, initial_events))
}

struct WsClientGuard {
    bus: EventBus,
}

impl Drop for WsClientGuard {
    fn drop(&mut self) {
        self.bus.verify_broker().decrement_clients();
    }
}

async fn handle_ws_socket(socket: WebSocket, bus: EventBus, initial_events: Vec<BusEvent>) {
    bus.verify_broker().increment_clients();
    let _client_guard = WsClientGuard { bus: bus.clone() };

    let (mut sender, mut receiver) = socket.split();
    let mut rx = bus.subscribe();
    let mut verify_rx = bus.verify_broker().subscribe_requests();
    let mut context_rx = bus.context_broker().subscribe_requests();
    let mut notif_rx = bus.notifications().subscribe_triggers();
    let mut routing_rx = bus.notifications().subscribe_routing_updates();

    let send_task = tokio::spawn(async move {
        for sync_event in initial_events {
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
                    if !is_hub_topic(topic) {
                        bus.publish(topic.to_string(), payload, "push:ws");
                    }
                }
            }
        }
    }

    send_task.abort();
}

pub fn build_bus_router(state: BusServerState) -> Router {
    build_bus_router_with_ws_sync(state, None)
}

pub fn build_bus_router_with_ws_sync(
    state: BusServerState,
    initial_ws_sync: Option<WsInitialSyncProvider>,
) -> Router {
    let router_state = BusRouterState {
        bus: state.bus,
        bearer_token: state.bearer_token,
        initial_ws_sync,
    };
    Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/push/{topic}", post(push_topic))
        .route("/api/v1/topics", get(list_topics))
        .route("/api/v1/ws", get(ws_handler))
        .with_state(router_state)
}

/// Bind strictly to `127.0.0.1` per security guardrails.
pub async fn bind_local_listener(port: u16) -> std::io::Result<(TcpListener, SocketAddr)> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr).await?;
    let bound = listener.local_addr()?;
    info!(%bound, "core-bus local server bound to loopback");
    Ok((listener, bound))
}
