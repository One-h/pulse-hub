use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::webhooks::{
    WebhookDeliveryEntry, WebhookDeliveryStatus, WebhookPreset, WebhookTarget,
    MAX_WEBHOOK_DELIVERY_HISTORY,
};
use rusqlite::{params, OptionalExtension, Row};
use std::collections::BTreeMap;
use uuid::Uuid;

fn parse_webhook_preset(raw: &str) -> WebhookPreset {
    match raw.trim().to_ascii_lowercase().as_str() {
        "feishu" => WebhookPreset::Feishu,
        "slack" => WebhookPreset::Slack,
        "wecom" => WebhookPreset::Wecom,
        "bark" => WebhookPreset::Bark,
        "telegram" => WebhookPreset::Telegram,
        _ => WebhookPreset::GenericJson,
    }
}

fn parse_delivery_status(raw: &str) -> WebhookDeliveryStatus {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pending" => WebhookDeliveryStatus::Pending,
        "delivered" => WebhookDeliveryStatus::Delivered,
        _ => WebhookDeliveryStatus::Failed,
    }
}

fn map_webhook_target_row(row: &Row<'_>) -> rusqlite::Result<WebhookTarget> {
    let preset_raw: String = row.get(3)?;
    let headers_raw: String = row.get(5)?;
    let headers =
        serde_json::from_str::<BTreeMap<String, String>>(&headers_raw).unwrap_or_default();
    let status_raw: Option<String> = row.get(6)?;
    let http_status: Option<i64> = row.get(7)?;
    Ok(WebhookTarget {
        id: row.get(0)?,
        name: row.get(1)?,
        enabled: row.get::<_, i32>(2)? != 0,
        preset: parse_webhook_preset(&preset_raw),
        url: row.get(4)?,
        headers,
        last_delivery_status: status_raw.as_deref().map(parse_delivery_status),
        last_delivery_http_status: http_status.and_then(|v| u16::try_from(v).ok()),
        last_delivery_error: row.get(8)?,
        last_delivery_at: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn map_webhook_delivery_row(row: &Row<'_>) -> rusqlite::Result<WebhookDeliveryEntry> {
    let preset_raw: String = row.get(3)?;
    let status_raw: String = row.get(11)?;
    let http_status: Option<i64> = row.get(12)?;
    let duration_sec: Option<i64> = row.get(10)?;
    Ok(WebhookDeliveryEntry {
        id: row.get(0)?,
        target_id: row.get(1)?,
        target_name: row.get(2)?,
        preset: parse_webhook_preset(&preset_raw),
        rule_id: row.get(4)?,
        rule_name: row.get(5)?,
        topic: row.get(6)?,
        event_type: row.get(7)?,
        title: row.get(8)?,
        summary: row.get(9)?,
        duration_sec: duration_sec.and_then(|v| u64::try_from(v).ok()),
        status: parse_delivery_status(&status_raw),
        http_status: http_status.and_then(|v| u16::try_from(v).ok()),
        attempts: row.get::<_, i64>(13)?.max(0) as u32,
        error_message: row.get(14)?,
        is_test: row.get::<_, i32>(15)? != 0,
        delivered_at: row.get(16)?,
    })
}

const SELECT_WEBHOOK_TARGET_COLS: &str = "
    id, name, enabled, preset, url, headers_json,
    last_delivery_status, last_delivery_http_status, last_delivery_error, last_delivery_at,
    created_at, updated_at
";

const SELECT_WEBHOOK_DELIVERY_COLS: &str = "
    id, target_id, target_name, preset, rule_id, rule_name, topic, event_type,
    title, summary, duration_sec, status, http_status, attempts, error_message,
    is_test, delivered_at
";

impl StateStore {
    pub fn list_webhook_targets(&self) -> Result<Vec<WebhookTarget>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let sql = format!(
            "SELECT {SELECT_WEBHOOK_TARGET_COLS} FROM webhook_targets ORDER BY created_at ASC, id ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], map_webhook_target_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_webhook_target(&self, id: &str) -> Result<Option<WebhookTarget>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let sql = format!("SELECT {SELECT_WEBHOOK_TARGET_COLS} FROM webhook_targets WHERE id = ?1");
        conn.query_row(&sql, params![id], map_webhook_target_row)
            .optional()
            .map_err(Into::into)
    }

    pub fn upsert_webhook_target(
        &self,
        target: &WebhookTarget,
        now_ms: i64,
    ) -> Result<WebhookTarget, StoreError> {
        let mut normalized = target.clone().normalized()?;
        if normalized.id.is_empty() {
            normalized.id = format!("whk-{}", &Uuid::new_v4().simple().to_string()[..12]);
        }

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        struct ExistingWebhookMeta {
            created_at: i64,
            status_raw: Option<String>,
            http_status: Option<i64>,
            error_msg: Option<String>,
            delivered_at: Option<i64>,
        }
        let existing: Option<ExistingWebhookMeta> = conn
            .query_row(
                "SELECT created_at, last_delivery_status, last_delivery_http_status,
                        last_delivery_error, last_delivery_at
                 FROM webhook_targets
                 WHERE id = ?1",
                params![normalized.id],
                |r| {
                    Ok(ExistingWebhookMeta {
                        created_at: r.get(0)?,
                        status_raw: r.get(1)?,
                        http_status: r.get(2)?,
                        error_msg: r.get(3)?,
                        delivered_at: r.get(4)?,
                    })
                },
            )
            .optional()?;

        if let Some(meta) = existing {
            normalized.created_at = meta.created_at;
            normalized.last_delivery_status = meta.status_raw.as_deref().map(parse_delivery_status);
            normalized.last_delivery_http_status =
                meta.http_status.and_then(|v| u16::try_from(v).ok());
            normalized.last_delivery_error = meta.error_msg;
            normalized.last_delivery_at = meta.delivered_at;
        } else if normalized.created_at <= 0 {
            normalized.created_at = now_ms;
            normalized.last_delivery_status = None;
            normalized.last_delivery_http_status = None;
            normalized.last_delivery_error = None;
            normalized.last_delivery_at = None;
        }
        normalized.updated_at = now_ms;

        let headers_json = serde_json::to_string(&normalized.headers)?;
        let status_str = normalized
            .last_delivery_status
            .map(|s| s.as_str().to_string());
        let http_status_i64 = normalized.last_delivery_http_status.map(i64::from);

        conn.execute(
            "INSERT INTO webhook_targets (
                id, name, enabled, preset, url, headers_json,
                last_delivery_status, last_delivery_http_status, last_delivery_error, last_delivery_at,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               enabled = excluded.enabled,
               preset = excluded.preset,
               url = excluded.url,
               headers_json = excluded.headers_json,
               updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.name,
                i32::from(normalized.enabled),
                normalized.preset.as_str(),
                normalized.url,
                headers_json,
                status_str,
                http_status_i64,
                normalized.last_delivery_error,
                normalized.last_delivery_at,
                normalized.created_at,
                normalized.updated_at,
            ],
        )?;
        Ok(normalized)
    }

    pub fn set_webhook_target_enabled(
        &self,
        id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE webhook_targets SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![i32::from(enabled), now_ms, id],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_webhook_target(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM webhook_targets WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn update_webhook_target_delivery_status(
        &self,
        id: &str,
        status: WebhookDeliveryStatus,
        http_status: Option<u16>,
        error_message: Option<&str>,
        delivered_at: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE webhook_targets
             SET last_delivery_status = ?1,
                 last_delivery_http_status = ?2,
                 last_delivery_error = ?3,
                 last_delivery_at = ?4
             WHERE id = ?5",
            params![
                status.as_str(),
                http_status.map(i64::from),
                error_message,
                delivered_at,
                id
            ],
        )?;
        Ok(affected > 0)
    }

    pub fn append_webhook_delivery(&self, entry: &WebhookDeliveryEntry) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO webhook_deliveries (
                id, target_id, target_name, preset, rule_id, rule_name, topic, event_type,
                title, summary, duration_sec, status, http_status, attempts, error_message,
                is_test, delivered_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                entry.id,
                entry.target_id,
                entry.target_name,
                entry.preset.as_str(),
                entry.rule_id,
                entry.rule_name,
                entry.topic,
                entry.event_type,
                entry.title,
                entry.summary,
                entry.duration_sec.map(|v| v as i64),
                entry.status.as_str(),
                entry.http_status.map(i64::from),
                i64::from(entry.attempts),
                entry.error_message,
                i32::from(entry.is_test),
                entry.delivered_at,
            ],
        )?;
        conn.execute(
            "DELETE FROM webhook_deliveries
             WHERE id NOT IN (
                 SELECT id FROM webhook_deliveries
                 ORDER BY delivered_at DESC, rowid DESC
                 LIMIT ?1
             )",
            params![MAX_WEBHOOK_DELIVERY_HISTORY as i64],
        )?;
        Ok(())
    }

    pub fn update_webhook_delivery_outcome(
        &self,
        id: &str,
        status: WebhookDeliveryStatus,
        http_status: Option<u16>,
        attempts: u32,
        error_message: Option<&str>,
        delivered_at: i64,
    ) -> Result<Option<WebhookDeliveryEntry>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE webhook_deliveries
             SET status = ?1,
                 http_status = ?2,
                 attempts = ?3,
                 error_message = ?4,
                 delivered_at = ?5
             WHERE id = ?6",
            params![
                status.as_str(),
                http_status.map(i64::from),
                i64::from(attempts),
                error_message,
                delivered_at,
                id
            ],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        let sql =
            format!("SELECT {SELECT_WEBHOOK_DELIVERY_COLS} FROM webhook_deliveries WHERE id = ?1");
        conn.query_row(&sql, params![id], map_webhook_delivery_row)
            .optional()
            .map_err(Into::into)
    }

    pub fn list_webhook_deliveries(
        &self,
        target_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<WebhookDeliveryEntry>, StoreError> {
        let capped = limit.clamp(1, MAX_WEBHOOK_DELIVERY_HISTORY) as i64;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let clean_target = target_id.map(str::trim).filter(|s| !s.is_empty());
        let mut out = Vec::new();
        if let Some(tid) = clean_target {
            let sql = format!(
                "SELECT {SELECT_WEBHOOK_DELIVERY_COLS}
                 FROM webhook_deliveries
                 WHERE target_id = ?1
                 ORDER BY delivered_at DESC, rowid DESC
                 LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params![tid, capped], map_webhook_delivery_row)?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let sql = format!(
                "SELECT {SELECT_WEBHOOK_DELIVERY_COLS}
                 FROM webhook_deliveries
                 ORDER BY delivered_at DESC, rowid DESC
                 LIMIT ?1"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params![capped], map_webhook_delivery_row)?;
            for row in rows {
                out.push(row?);
            }
        }
        Ok(out)
    }

    pub fn clear_webhook_deliveries(&self) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM webhook_deliveries", [])?;
        Ok(affected)
    }
}
