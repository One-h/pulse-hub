use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::schedules::{
    default_schedule_payload, MissedPolicy, ScheduleKind, ScheduledTrigger, SCHEDULE_TOPIC_PREFIX,
};
use rusqlite::{params, OptionalExtension, Row};
use serde_json::Value;
use uuid::Uuid;

fn parse_schedule_kind(raw: &str) -> ScheduleKind {
    match raw.trim().to_ascii_lowercase().as_str() {
        "weekdays_time" => ScheduleKind::WeekdaysTime,
        "cron" => ScheduleKind::Cron,
        "on_wake_once_daily" => ScheduleKind::OnWakeOnceDaily,
        _ => ScheduleKind::DailyTime,
    }
}

fn parse_missed_policy(raw: &str) -> MissedPolicy {
    match raw.trim().to_ascii_lowercase().as_str() {
        "fire_once_on_wake" => MissedPolicy::FireOnceOnWake,
        _ => MissedPolicy::Skip,
    }
}

fn map_trigger_row(row: &Row<'_>) -> rusqlite::Result<ScheduledTrigger> {
    let payload_raw: String = row.get(4)?;
    let payload_json = serde_json::from_str::<Value>(&payload_raw)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(default_schedule_payload);
    let kind_raw: String = row.get(5)?;
    let missed_raw: String = row.get(8)?;
    Ok(ScheduledTrigger {
        id: row.get(0)?,
        name: row.get(1)?,
        enabled: row.get::<_, i32>(2)? != 0,
        topic: row.get(3)?,
        payload_json,
        schedule_kind: parse_schedule_kind(&kind_raw),
        schedule_expr: row.get(6)?,
        timezone: row.get(7)?,
        missed_policy: parse_missed_policy(&missed_raw),
        last_fired_at: row.get(9)?,
        next_fire_at: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

const SELECT_TRIGGER_COLS: &str = "
    id, name, enabled, topic, payload_json, schedule_kind, schedule_expr,
    timezone, missed_policy, last_fired_at, next_fire_at, created_at, updated_at
";

impl StateStore {
    pub fn list_scheduled_triggers(&self) -> Result<Vec<ScheduledTrigger>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let sql = format!(
            "SELECT {SELECT_TRIGGER_COLS} FROM scheduled_triggers ORDER BY created_at ASC, id ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], map_trigger_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_scheduled_trigger(&self, id: &str) -> Result<Option<ScheduledTrigger>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let sql = format!("SELECT {SELECT_TRIGGER_COLS} FROM scheduled_triggers WHERE id = ?1");
        conn.query_row(&sql, params![id], map_trigger_row)
            .optional()
            .map_err(Into::into)
    }

    pub fn upsert_scheduled_trigger(
        &self,
        trigger: &ScheduledTrigger,
        now_ms: i64,
    ) -> Result<ScheduledTrigger, StoreError> {
        let mut normalized = trigger.clone().normalized()?;
        if normalized.id.is_empty() {
            normalized.id = format!("sched-{}", &Uuid::new_v4().simple().to_string()[..12]);
        }
        if normalized.topic.trim().is_empty() {
            normalized.topic = format!("{SCHEDULE_TOPIC_PREFIX}{}", normalized.id);
        }

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let existing: Option<(i64, Option<i64>)> = conn
            .query_row(
                "SELECT created_at, last_fired_at FROM scheduled_triggers WHERE id = ?1",
                params![normalized.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        if let Some((created_at, prev_last_fired)) = existing {
            normalized.created_at = created_at;
            if normalized.last_fired_at.is_none() {
                normalized.last_fired_at = prev_last_fired;
            }
        } else if normalized.created_at <= 0 {
            normalized.created_at = now_ms;
        }
        normalized.updated_at = now_ms;

        let payload_str = serde_json::to_string(&normalized.payload_json)?;
        conn.execute(
            "INSERT INTO scheduled_triggers (
                id, name, enabled, topic, payload_json, schedule_kind, schedule_expr,
                timezone, missed_policy, last_fired_at, next_fire_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               enabled = excluded.enabled,
               topic = excluded.topic,
               payload_json = excluded.payload_json,
               schedule_kind = excluded.schedule_kind,
               schedule_expr = excluded.schedule_expr,
               timezone = excluded.timezone,
               missed_policy = excluded.missed_policy,
               last_fired_at = excluded.last_fired_at,
               next_fire_at = excluded.next_fire_at,
               updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.name,
                i32::from(normalized.enabled),
                normalized.topic,
                payload_str,
                normalized.schedule_kind.as_str(),
                normalized.schedule_expr,
                normalized.timezone,
                normalized.missed_policy.as_str(),
                normalized.last_fired_at,
                normalized.next_fire_at,
                normalized.created_at,
                normalized.updated_at,
            ],
        )?;
        Ok(normalized)
    }

    pub fn set_scheduled_trigger_enabled(
        &self,
        id: &str,
        enabled: bool,
        next_fire_at: Option<i64>,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE scheduled_triggers
             SET enabled = ?1, next_fire_at = ?2, updated_at = ?3
             WHERE id = ?4",
            params![i32::from(enabled), next_fire_at, now_ms, id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_scheduled_trigger_runtime(
        &self,
        id: &str,
        last_fired_at: Option<i64>,
        next_fire_at: Option<i64>,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE scheduled_triggers
             SET last_fired_at = ?1, next_fire_at = ?2, updated_at = ?3
             WHERE id = ?4",
            params![last_fired_at, next_fire_at, now_ms, id],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_scheduled_trigger(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM scheduled_triggers WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }
}
