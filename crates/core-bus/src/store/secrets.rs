use super::StateStore;
use crate::error::BusError;
use rusqlite::{params, OptionalExtension};

pub type EncryptedSecretRow = (Vec<u8>, Vec<u8>);

impl StateStore {
    pub fn upsert_encrypted_secret(
        &self,
        key: &str,
        nonce: &[u8],
        ciphertext: &[u8],
        now_ms: i64,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO encrypted_secrets (key, nonce, ciphertext, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               nonce = excluded.nonce,
               ciphertext = excluded.ciphertext,
               updated_at = excluded.updated_at",
            params![key, nonce, ciphertext, now_ms],
        )?;
        Ok(())
    }

    pub fn get_encrypted_secret(&self, key: &str) -> Result<Option<EncryptedSecretRow>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<EncryptedSecretRow> = conn
            .query_row(
                "SELECT nonce, ciphertext FROM encrypted_secrets WHERE key = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row)
    }

    pub fn delete_encrypted_secret(&self, key: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected =
            conn.execute("DELETE FROM encrypted_secrets WHERE key = ?1", params![key])?;
        Ok(affected > 0)
    }

    pub fn list_secret_keys(&self) -> Result<Vec<String>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare("SELECT key FROM encrypted_secrets ORDER BY key ASC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}
