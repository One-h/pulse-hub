use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::hitl::{HitlAskCard, HitlAskResult, HitlPresentCard};
use rusqlite::{params, OptionalExtension};
use serde_json::Value;

impl StateStore {
    pub fn insert_hitl_ask(
        &self,
        card: &HitlAskCard,
        request_json: &Value,
    ) -> Result<(), StoreError> {
        let urgency_json = serde_json::to_string(&card.urgency)?;
        let req_str = serde_json::to_string(request_json)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO hitl_ask_requests (
                request_id, source_agent, title, urgency, timeout_sec,
                request_json, status, response_json, created_at, resolved_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', NULL, ?7, NULL)",
            params![
                card.request_id,
                card.source_agent,
                card.title,
                urgency_json.trim_matches('"'),
                card.timeout_sec,
                req_str,
                card.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn resolve_hitl_ask(
        &self,
        request_id: &str,
        status: &str,
        result: Option<&HitlAskResult>,
        resolved_at: i64,
    ) -> Result<(), StoreError> {
        let response_json = match result {
            Some(res) => Some(serde_json::to_string(res)?),
            None => None,
        };
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "UPDATE hitl_ask_requests
             SET status = ?1, response_json = ?2, resolved_at = ?3
             WHERE request_id = ?4",
            params![status, response_json, resolved_at, request_id],
        )?;
        Ok(())
    }

    pub fn cancel_orphaned_hitl_asks(&self, resolved_at: i64) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_ask_requests
             SET status = 'cancelled', resolved_at = ?1
             WHERE status = 'pending'",
            params![resolved_at],
        )?;
        Ok(affected)
    }

    pub fn get_hitl_ask_log(
        &self,
        request_id: &str,
    ) -> Result<Option<(String, Option<HitlAskResult>)>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT status, response_json FROM hitl_ask_requests WHERE request_id = ?1",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((status, resp_str)) => {
                let parsed = match resp_str {
                    Some(raw) => Some(serde_json::from_str::<HitlAskResult>(&raw)?),
                    None => None,
                };
                Ok(Some((status, parsed)))
            }
            None => Ok(None),
        }
    }

    pub fn upsert_hitl_present_card(&self, card: &HitlPresentCard) -> Result<(), StoreError> {
        let status_str = serde_json::to_string(&card.status)?;
        let urgency_str = serde_json::to_string(&card.urgency)?;
        let card_json = serde_json::to_string(card)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO hitl_present_cards (
                card_id, source_agent, title, status, urgency,
                dismissible, card_json, dismissed, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)
            ON CONFLICT(card_id) DO UPDATE SET
                source_agent = excluded.source_agent,
                title = excluded.title,
                status = excluded.status,
                urgency = excluded.urgency,
                dismissible = excluded.dismissible,
                card_json = excluded.card_json,
                dismissed = 0,
                updated_at = excluded.updated_at",
            params![
                card.card_id,
                card.source_agent,
                card.title,
                status_str.trim_matches('"'),
                urgency_str.trim_matches('"'),
                i32::from(card.dismissible),
                card_json,
                card.created_at,
                card.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn dismiss_hitl_present_card(
        &self,
        card_id: &str,
        updated_at: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE card_id = ?2 AND dismissed = 0",
            params![updated_at, card_id],
        )?;
        Ok(affected > 0)
    }

    pub fn dismiss_completed_hitl_present_cards(
        &self,
        updated_at: i64,
    ) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE dismissed = 0 AND status != 'running'",
            params![updated_at],
        )?;
        Ok(affected)
    }

    pub fn dismiss_all_hitl_present_cards(&self, updated_at: i64) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE dismissed = 0",
            params![updated_at],
        )?;
        Ok(affected)
    }

    pub fn list_active_hitl_present_cards(&self) -> Result<Vec<HitlPresentCard>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT card_json FROM hitl_present_cards
             WHERE dismissed = 0
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row?;
            out.push(serde_json::from_str::<HitlPresentCard>(&raw)?);
        }
        Ok(out)
    }
}
