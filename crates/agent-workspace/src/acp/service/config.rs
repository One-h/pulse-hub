use super::{AcpSessionError, AcpSessionService, AcpUpdateSessionLayoutParams};
use crate::acp::types::{AcpSessionConfigPatch, ACP_DRAWER_SESSION_ID};
use core_bus::EventBus;
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpThoughtLevelSetResult};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::AcpModelSetResult;

impl AcpSessionService {
    pub fn update_layout_item(&self, item: &CanvasLayoutItem) -> Result<bool, AcpSessionError> {
        Ok(self
            .store
            .update_acp_session_layout(item, EventBus::now_ms())?)
    }

    pub fn update_layout(
        &self,
        params: AcpUpdateSessionLayoutParams,
    ) -> Result<bool, AcpSessionError> {
        if params.session_id == ACP_DRAWER_SESSION_ID {
            return Ok(false);
        }
        if !params.x.is_finite() || !params.y.is_finite() {
            return Err(AcpSessionError::InvalidParams(
                "ACP session card coordinates must be finite".into(),
            ));
        }
        if params.w == 0 || params.h == 0 {
            return Err(AcpSessionError::InvalidParams(
                "ACP session card dimensions must be > 0".into(),
            ));
        }
        let store = &self.store;
        let clean_canvas_id = params.canvas_id.trim();
        let existing = if clean_canvas_id.is_empty()
            || params.visible.is_none()
            || params.z_index.is_none()
            || params.pinned.is_none()
        {
            store
                .get_acp_session_with_timeline_limit(&params.session_id, 0)
                .ok()
                .flatten()
        } else {
            None
        };
        let resolved_canvas_id = if !clean_canvas_id.is_empty() {
            clean_canvas_id.to_string()
        } else {
            existing
                .as_ref()
                .map(|s| s.canvas_id.clone())
                .filter(|cid| !cid.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string())
        };
        let visible = params
            .visible
            .or_else(|| existing.as_ref().map(|s| s.visible))
            .unwrap_or(true);
        let z_index = params
            .z_index
            .or_else(|| existing.as_ref().map(|s| s.z_index))
            .unwrap_or(1);
        let pinned = params
            .pinned
            .or_else(|| existing.as_ref().map(|s| s.pinned))
            .unwrap_or(false);
        let updated = store.update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: resolved_canvas_id.clone(),
                widget_id: params.session_id.clone(),
                x: params.x,
                y: params.y,
                w: params.w,
                h: params.h,
                visible,
                z_index,
                pinned,
            },
            EventBus::now_ms(),
        )?;
        if updated {
            if let Some(mut live_meta) = self
                .acp_pool
                .acp_state()
                .get_live_session(&params.session_id)
            {
                live_meta.canvas_id = resolved_canvas_id;
                live_meta.visible = visible;
                self.acp_pool.acp_state().register_session(live_meta);
            }
        }
        Ok(updated)
    }

    pub async fn update_config(
        &self,
        session_id: &str,
        patch: AcpSessionConfigPatch,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self
            .acp_pool
            .update_session_config(session_id, patch)
            .await?)
    }

    pub async fn set_model(
        &self,
        session_id: &str,
        model_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpModelSetResult, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self
            .acp_pool
            .set_session_model(session_id, model_id)
            .await?)
    }

    pub async fn set_thought_level(
        &self,
        session_id: &str,
        thought_level: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpThoughtLevelSetResult, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self
            .acp_pool
            .set_session_thought_level(session_id, thought_level)
            .await?)
    }

    pub async fn set_permission_mode(
        &self,
        session_id: &str,
        mode: AcpPermissionMode,
        fallback_cwd: Option<&str>,
    ) -> Result<(), AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        self.acp_pool
            .set_session_permission_mode(session_id, mode)
            .await?;
        Ok(())
    }
}
