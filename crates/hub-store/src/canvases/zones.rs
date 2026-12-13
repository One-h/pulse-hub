use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::canvas::{CanvasZone, CanvasZoneColor, DEFAULT_CANVAS_ID};
use rusqlite::{params, OptionalExtension};

pub fn validate_canvas_zone_color(raw: &str) -> Result<CanvasZoneColor, StoreError> {
    CanvasZoneColor::parse(raw).ok_or_else(|| {
        StoreError::InvalidCanvas(format!(
            "invalid canvas zone color '{}'; expected one of blue, teal, green, orange, violet, gray",
            raw.trim()
        ))
    })
}

fn normalize_canvas_id(canvas_id: &str) -> &str {
    let trimmed = canvas_id.trim();
    if trimmed.is_empty() {
        DEFAULT_CANVAS_ID
    } else {
        trimmed
    }
}

fn map_zone_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Result<CanvasZone, StoreError>> {
    let id: String = r.get(0)?;
    let canvas_id: String = r.get(1)?;
    let title: String = r.get(2)?;
    let raw_color: String = r.get(3)?;
    let x: f64 = r.get(4)?;
    let y: f64 = r.get(5)?;
    let w: f64 = r.get(6)?;
    let h: f64 = r.get(7)?;
    let z_index: i32 = r.get(8)?;
    let collapsed: bool = r.get::<_, i32>(9)? != 0;
    let updated_at: i64 = r.get(10)?;

    Ok(
        validate_canvas_zone_color(&raw_color).map(|color| CanvasZone {
            id,
            canvas_id,
            title,
            color,
            x,
            y,
            w,
            h,
            z_index,
            collapsed,
            updated_at,
        }),
    )
}

impl StateStore {
    pub fn list_canvas_zones(&self, canvas_id: &str) -> Result<Vec<CanvasZone>, StoreError> {
        let cid = normalize_canvas_id(canvas_id);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, canvas_id, title, color, x, y, w, h, z_index, collapsed, updated_at
             FROM canvas_zones
             WHERE canvas_id = ?1
             ORDER BY z_index ASC, updated_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![cid], map_zone_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row??);
        }
        Ok(out)
    }

    pub fn get_canvas_zone(&self, id: &str) -> Result<Option<CanvasZone>, StoreError> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let row = conn
            .query_row(
                "SELECT id, canvas_id, title, color, x, y, w, h, z_index, collapsed, updated_at
                 FROM canvas_zones
                 WHERE id = ?1",
                params![clean_id],
                map_zone_row,
            )
            .optional()?;
        match row {
            Some(parsed) => Ok(Some(parsed?)),
            None => Ok(None),
        }
    }

    pub fn upsert_canvas_zone(
        &self,
        zone: &CanvasZone,
        now_ms: i64,
    ) -> Result<CanvasZone, StoreError> {
        let clean_id = zone.id.trim();
        if clean_id.is_empty() {
            return Err(StoreError::InvalidCanvas(
                "canvas zone id cannot be empty".into(),
            ));
        }
        let clean_title = zone.title.trim();
        if clean_title.is_empty() {
            return Err(StoreError::InvalidCanvas(
                "canvas zone title cannot be empty".into(),
            ));
        }
        if !zone.x.is_finite() || !zone.y.is_finite() {
            return Err(StoreError::InvalidCanvas(
                "canvas zone coordinates must be finite".into(),
            ));
        }
        if !zone.w.is_finite() || zone.w <= 0.0 || !zone.h.is_finite() || zone.h <= 0.0 {
            return Err(StoreError::InvalidCanvas(
                "canvas zone width and height must be positive finite numbers".into(),
            ));
        }

        let cid = normalize_canvas_id(&zone.canvas_id).to_string();
        let updated_at = if zone.updated_at > 0 {
            zone.updated_at
        } else {
            now_ms
        };
        let normalized = CanvasZone {
            id: clean_id.to_string(),
            canvas_id: cid,
            title: clean_title.to_string(),
            color: zone.color,
            x: zone.x,
            y: zone.y,
            w: zone.w,
            h: zone.h,
            z_index: zone.z_index,
            collapsed: zone.collapsed,
            updated_at,
        };

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO canvas_zones (
                id, canvas_id, title, color, x, y, w, h, z_index, collapsed, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
            ON CONFLICT(id) DO UPDATE SET
                canvas_id = excluded.canvas_id,
                title = excluded.title,
                color = excluded.color,
                x = excluded.x,
                y = excluded.y,
                w = excluded.w,
                h = excluded.h,
                z_index = excluded.z_index,
                collapsed = excluded.collapsed,
                updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.canvas_id,
                normalized.title,
                normalized.color.as_str(),
                normalized.x,
                normalized.y,
                normalized.w,
                normalized.h,
                normalized.z_index,
                i32::from(normalized.collapsed),
                normalized.updated_at,
            ],
        )?;
        Ok(normalized)
    }

    pub fn delete_canvas_zone(&self, id: &str) -> Result<bool, StoreError> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Ok(false);
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM canvas_zones WHERE id = ?1", params![clean_id])?;
        Ok(affected > 0)
    }
}
