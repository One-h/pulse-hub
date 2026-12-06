use crate::bus::{EventBus, TopicSummary};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use tokio::net::TcpListener;
use tracing::info;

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

async fn handle_ws_socket(socket: WebSocket, bus: EventBus) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = bus.subscribe();

    let send_task = tokio::spawn(async move {
        while let Ok(event) = rx.recv().await {
            if let Ok(text) = serde_json::to_string(&event) {
                if sender.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if let Message::Text(text) = msg {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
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
