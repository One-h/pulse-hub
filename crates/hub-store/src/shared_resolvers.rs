use crate::error::StoreError;
use crate::StateStore;
use rusqlite::{params, OptionalExtension};
use widget_pkg::SharedResolverSpec;

impl StateStore {
    pub fn upsert_shared_resolver(
        &self,
        spec: &SharedResolverSpec,
        now_ms: i64,
    ) -> Result<SharedResolverSpec, StoreError> {
        spec.validate()?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let existing_created_at: Option<i64> = conn
            .query_row(
                "SELECT created_at FROM shared_resolvers WHERE id = ?1",
                params![spec.id],
                |r| r.get(0),
            )
            .optional()?;
        let created_at = existing_created_at.unwrap_or(if spec.created_at > 0 {
            spec.created_at
        } else {
            now_ms
        });
        let mut normalized = spec.clone();
        normalized.name = normalized.name.trim().to_string();
        normalized.description = normalized
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        normalized.created_at = created_at;
        normalized.updated_at = now_ms;

        let spec_json = serde_json::to_string(&normalized)?;
        conn.execute(
            "INSERT INTO shared_resolvers (id, name, spec_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               spec_json = excluded.spec_json,
               updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.name,
                spec_json,
                normalized.created_at,
                normalized.updated_at,
            ],
        )?;
        Ok(normalized)
    }

    pub fn get_shared_resolver(&self, id: &str) -> Result<Option<SharedResolverSpec>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let row: Option<(String, i64, i64)> = conn
            .query_row(
                "SELECT spec_json, created_at, updated_at FROM shared_resolvers WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        match row {
            Some((spec_json, created_at, updated_at)) => {
                let mut spec: SharedResolverSpec = serde_json::from_str(&spec_json)?;
                spec.created_at = created_at;
                spec.updated_at = updated_at;
                Ok(Some(spec))
            }
            None => Ok(None),
        }
    }

    pub fn list_shared_resolvers(&self) -> Result<Vec<SharedResolverSpec>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT spec_json, created_at, updated_at
             FROM shared_resolvers
             ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (spec_json, created_at, updated_at) = row?;
            let mut spec: SharedResolverSpec = serde_json::from_str(&spec_json)?;
            spec.created_at = created_at;
            spec.updated_at = updated_at;
            out.push(spec);
        }
        Ok(out)
    }

    pub fn delete_shared_resolver(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM shared_resolvers WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }
}
