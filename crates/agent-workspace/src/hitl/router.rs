use super::{HitlCoordinator, HitlError};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use core_bus::verify_bearer_header;
use hub_contracts::hitl::{HitlAskStatus, HitlAskSubmission, HitlInboxSnapshot};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use widget_pkg::WidgetPkgError;

#[derive(Clone)]
pub struct HitlRouterState {
    pub hitl: Arc<HitlCoordinator>,
    pub bearer_token: String,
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
    State(state): State<HitlRouterState>,
    headers: HeaderMap,
) -> Result<Json<HitlInboxSnapshot>, StatusCode> {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(state.hitl.snapshot()))
}

async fn respond_hitl_ask(
    State(state): State<HitlRouterState>,
    headers: HeaderMap,
    Path(request_id): Path<String>,
    Json(body): Json<HitlRespondBody>,
) -> impl IntoResponse {
    if !verify_bearer_header(&headers, &state.bearer_token) {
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

    match state.hitl.submit_ask_response(submission) {
        Ok(result) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "result": result,
                "snapshot": state.hitl.snapshot(),
            })),
        ),
        Err(HitlError::NotFound(msg)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": msg })),
        ),
        Err(HitlError::Validation(WidgetPkgError::InvalidHitl(msg))) => (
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
    State(state): State<HitlRouterState>,
    headers: HeaderMap,
    Path(card_id): Path<String>,
) -> impl IntoResponse {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.hitl.dismiss_present(&card_id) {
        Ok(dismissed) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "dismissed": dismissed,
                "snapshot": state.hitl.snapshot(),
            })),
        ),
        Err(HitlError::Conflict(msg)) => (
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
    State(state): State<HitlRouterState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.hitl.clear_completed_present_cards() {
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
    State(state): State<HitlRouterState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !verify_bearer_header(&headers, &state.bearer_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        );
    }

    match state.hitl.clear_all_present_cards() {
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

pub fn build_hitl_router(state: HitlRouterState) -> Router {
    Router::new()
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
        .with_state(state)
}
