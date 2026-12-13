use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::desktop::EdgeDirection;
use hub_contracts::notifications::{
    AcpRouteStatus, AcpRoutingHistoryEntry, NotificationHistoryEntry, NotificationRule,
    NotificationSettings, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY,
};
use rusqlite::{params, OptionalExtension};
use std::collections::HashMap;
use uuid::Uuid;

const NOTIFICATION_SETTINGS_KEY: &str = "notification_settings";

fn acp_route_status_str(status: AcpRouteStatus) -> &'static str {
    match status {
        AcpRouteStatus::Pending => "pending",
        AcpRouteStatus::Delivered => "delivered",
        AcpRouteStatus::DedupSkipped => "dedup_skipped",
        AcpRouteStatus::Failed => "failed",
    }
}

fn parse_acp_route_status(raw: &str) -> AcpRouteStatus {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pending" => AcpRouteStatus::Pending,
        "delivered" => AcpRouteStatus::Delivered,
        "dedup_skipped" => AcpRouteStatus::DedupSkipped,
        _ => AcpRouteStatus::Failed,
    }
}

fn parse_edge_direction(raw: &str) -> Option<EdgeDirection> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left" => Some(EdgeDirection::Left),
        "right" => Some(EdgeDirection::Right),
        "top" => Some(EdgeDirection::Top),
        "bottom" => Some(EdgeDirection::Bottom),
        _ => None,
    }
}

impl StateStore {
    pub fn list_notification_rules(&self) -> Result<Vec<NotificationRule>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn
            .prepare("SELECT rule_json FROM notification_rules ORDER BY created_at ASC, id ASC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row?;
            out.push(serde_json::from_str::<NotificationRule>(&raw)?);
        }
        Ok(out)
    }

    pub fn get_notification_rule(&self, id: &str) -> Result<Option<NotificationRule>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT rule_json FROM notification_rules WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn upsert_notification_rule(
        &self,
        rule: &NotificationRule,
        now_ms: i64,
    ) -> Result<NotificationRule, StoreError> {
        let mut normalized = rule.clone().normalized()?;
        if normalized.id.is_empty() {
            normalized.id = format!("rule-{}", &Uuid::new_v4().simple().to_string()[..12]);
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let existing_created: Option<i64> = conn
            .query_row(
                "SELECT created_at FROM notification_rules WHERE id = ?1",
                params![normalized.id],
                |r| r.get(0),
            )
            .optional()?;
        normalized.created_at = existing_created.unwrap_or(if normalized.created_at > 0 {
            normalized.created_at
        } else {
            now_ms
        });
        normalized.updated_at = now_ms;

        let rule_json = serde_json::to_string(&normalized)?;
        conn.execute(
            "INSERT INTO notification_rules (id, name, enabled, topic, rule_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               enabled = excluded.enabled,
               topic = excluded.topic,
               rule_json = excluded.rule_json,
               updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.name,
                i32::from(normalized.enabled),
                normalized.topic,
                rule_json,
                normalized.created_at,
                normalized.updated_at
            ],
        )?;
        Ok(normalized)
    }

    pub fn set_notification_rule_enabled(
        &self,
        id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT rule_json FROM notification_rules WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(json_str) = raw else {
            return Ok(false);
        };
        let mut rule: NotificationRule = serde_json::from_str(&json_str)?;
        rule.enabled = enabled;
        rule.updated_at = now_ms;
        let updated_json = serde_json::to_string(&rule)?;
        let affected = conn.execute(
            "UPDATE notification_rules SET enabled = ?1, rule_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![i32::from(enabled), updated_json, now_ms, id],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_notification_rule(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM notification_rules WHERE id = ?1", params![id])?;
        let _ = conn.execute(
            "DELETE FROM notification_rule_dedup WHERE rule_id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    pub fn is_notification_dedup_active(
        &self,
        rule_id: &str,
        dedup_key: &str,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let expires_at: Option<i64> = conn
            .query_row(
                "SELECT expires_at FROM notification_rule_dedup WHERE rule_id = ?1 AND dedup_key = ?2",
                params![rule_id, dedup_key],
                |r| r.get(0),
            )
            .optional()?;
        match expires_at {
            Some(exp) if exp > now_ms => Ok(true),
            Some(_) => {
                let _ = conn.execute(
                    "DELETE FROM notification_rule_dedup WHERE rule_id = ?1 AND dedup_key = ?2",
                    params![rule_id, dedup_key],
                );
                Ok(false)
            }
            None => Ok(false),
        }
    }

    pub fn record_notification_dedup_key(
        &self,
        rule_id: &str,
        dedup_key: &str,
        expires_at_ms: i64,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let _ = conn.execute(
            "DELETE FROM notification_rule_dedup WHERE expires_at <= ?1",
            params![now_ms],
        );
        conn.execute(
            "INSERT INTO notification_rule_dedup (rule_id, dedup_key, expires_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(rule_id, dedup_key) DO UPDATE SET
               expires_at = excluded.expires_at",
            params![rule_id, dedup_key, expires_at_ms],
        )?;
        Ok(())
    }

    pub fn update_notification_rule_last_fired(
        &self,
        id: &str,
        fired_at_ms: i64,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "UPDATE notification_rules SET last_fired_at = ?1 WHERE id = ?2",
            params![fired_at_ms, id],
        )?;
        Ok(())
    }

    pub fn load_notification_rule_last_fired(&self) -> Result<HashMap<String, i64>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, last_fired_at FROM notification_rules WHERE last_fired_at IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        let mut out = HashMap::new();
        for row in rows {
            let (id, ts) = row?;
            out.insert(id, ts);
        }
        Ok(out)
    }

    pub fn load_notification_settings(&self) -> Result<NotificationSettings, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![NOTIFICATION_SETTINGS_KEY],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json_str) => {
                let parsed: NotificationSettings = serde_json::from_str(&json_str)?;
                Ok(parsed.normalized().unwrap_or_default())
            }
            None => Ok(NotificationSettings::default()),
        }
    }

    pub fn save_notification_settings(
        &self,
        settings: &NotificationSettings,
        now_ms: i64,
    ) -> Result<NotificationSettings, StoreError> {
        let normalized = settings.clone().normalized()?;
        let value_json = serde_json::to_string(&normalized)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![NOTIFICATION_SETTINGS_KEY, value_json, now_ms],
        )?;
        Ok(normalized)
    }

    pub fn append_notification_history(
        &self,
        entry: &NotificationHistoryEntry,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let edge_str = entry.summon_edge.map(|d| d.as_str().to_string());
        conn.execute(
            "INSERT INTO notification_history (
                id, rule_id, rule_name, topic, title, body,
                highlight_widget_id, summon_edge, payload_preview,
                read, is_test, fired_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                entry.id,
                entry.rule_id,
                entry.rule_name,
                entry.topic,
                entry.title,
                entry.body,
                entry.highlight_widget_id,
                edge_str,
                entry.payload_preview,
                i32::from(entry.read),
                i32::from(entry.is_test),
                entry.fired_at
            ],
        )?;
        conn.execute(
            "DELETE FROM notification_history
             WHERE id NOT IN (
                 SELECT id FROM notification_history
                 ORDER BY fired_at DESC, rowid DESC
                 LIMIT ?1
             )",
            params![MAX_NOTIFICATION_HISTORY as i64],
        )?;
        Ok(())
    }

    pub fn list_notification_history(
        &self,
        limit: usize,
    ) -> Result<Vec<NotificationHistoryEntry>, StoreError> {
        let capped = limit.clamp(1, MAX_NOTIFICATION_HISTORY) as i64;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, rule_name, topic, title, body,
                    highlight_widget_id, summon_edge, payload_preview,
                    read, is_test, fired_at
             FROM notification_history
             ORDER BY fired_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![capped], |r| {
            let edge_raw: Option<String> = r.get(7)?;
            Ok(NotificationHistoryEntry {
                id: r.get(0)?,
                rule_id: r.get(1)?,
                rule_name: r.get(2)?,
                topic: r.get(3)?,
                title: r.get(4)?,
                body: r.get(5)?,
                highlight_widget_id: r.get(6)?,
                summon_edge: edge_raw.as_deref().and_then(parse_edge_direction),
                payload_preview: r.get(8)?,
                read: r.get::<_, i32>(9)? != 0,
                is_test: r.get::<_, i32>(10)? != 0,
                fired_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn mark_notification_history_read(&self, id: Option<&str>) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = match id {
            Some(entry_id) => conn.execute(
                "UPDATE notification_history SET read = 1 WHERE id = ?1 AND read = 0",
                params![entry_id],
            )?,
            None => conn.execute(
                "UPDATE notification_history SET read = 1 WHERE read = 0",
                [],
            )?,
        };
        Ok(affected)
    }

    pub fn clear_notification_history(&self) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM notification_history", [])?;
        Ok(affected)
    }

    pub fn append_acp_routing_history(
        &self,
        entry: &AcpRoutingHistoryEntry,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO acp_routing_history (
                id, rule_id, rule_name, topic, source_widget_id,
                target_session_id, target_session_label, dedup_key,
                rendered_prompt_preview, status, error_message, routed_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                entry.id,
                entry.rule_id,
                entry.rule_name,
                entry.topic,
                entry.source_widget_id,
                entry.target_session_id,
                entry.target_session_label,
                entry.dedup_key,
                entry.rendered_prompt_preview,
                acp_route_status_str(entry.status),
                entry.error_message,
                entry.routed_at
            ],
        )?;
        conn.execute(
            "DELETE FROM acp_routing_history
             WHERE id NOT IN (
                 SELECT id FROM acp_routing_history
                 ORDER BY routed_at DESC, rowid DESC
                 LIMIT ?1
             )",
            params![MAX_ACP_ROUTING_HISTORY as i64],
        )?;
        Ok(())
    }

    pub fn update_acp_routing_history_status(
        &self,
        id: &str,
        status: AcpRouteStatus,
        error_message: Option<&str>,
        target_session_label: Option<&str>,
    ) -> Result<Option<AcpRoutingHistoryEntry>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let updated = conn.execute(
            "UPDATE acp_routing_history
             SET status = ?1,
                 error_message = ?2,
                 target_session_label = COALESCE(?3, target_session_label)
             WHERE id = ?4",
            params![
                acp_route_status_str(status),
                error_message,
                target_session_label,
                id
            ],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        conn.query_row(
            "SELECT id, rule_id, rule_name, topic, source_widget_id,
                    target_session_id, target_session_label, dedup_key,
                    rendered_prompt_preview, status, error_message, routed_at
             FROM acp_routing_history
             WHERE id = ?1",
            params![id],
            |r| {
                let status_raw: String = r.get(9)?;
                Ok(AcpRoutingHistoryEntry {
                    id: r.get(0)?,
                    rule_id: r.get(1)?,
                    rule_name: r.get(2)?,
                    topic: r.get(3)?,
                    source_widget_id: r.get(4)?,
                    target_session_id: r.get(5)?,
                    target_session_label: r.get(6)?,
                    dedup_key: r.get(7)?,
                    rendered_prompt_preview: r.get(8)?,
                    status: parse_acp_route_status(&status_raw),
                    error_message: r.get(10)?,
                    routed_at: r.get(11)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_acp_routing_history(
        &self,
        limit: usize,
    ) -> Result<Vec<AcpRoutingHistoryEntry>, StoreError> {
        let capped = limit.clamp(1, MAX_ACP_ROUTING_HISTORY) as i64;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, rule_name, topic, source_widget_id,
                    target_session_id, target_session_label, dedup_key,
                    rendered_prompt_preview, status, error_message, routed_at
             FROM acp_routing_history
             ORDER BY routed_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![capped], |r| {
            let status_raw: String = r.get(9)?;
            Ok(AcpRoutingHistoryEntry {
                id: r.get(0)?,
                rule_id: r.get(1)?,
                rule_name: r.get(2)?,
                topic: r.get(3)?,
                source_widget_id: r.get(4)?,
                target_session_id: r.get(5)?,
                target_session_label: r.get(6)?,
                dedup_key: r.get(7)?,
                rendered_prompt_preview: r.get(8)?,
                status: parse_acp_route_status(&status_raw),
                error_message: r.get(10)?,
                routed_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn clear_acp_routing_history(&self) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM acp_routing_history", [])?;
        Ok(affected)
    }
}
