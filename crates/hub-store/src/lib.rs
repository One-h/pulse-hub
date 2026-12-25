pub mod acp_sessions;
pub mod analytics;
pub mod artifacts;
pub mod canvases;
pub mod error;
pub mod hitl;
pub mod migrations;
pub mod notifications;
pub mod redaction;
pub mod scheduled_triggers;
pub mod search;
pub mod secrets;
pub mod shared_resolvers;
pub mod widgets;

pub use acp_sessions::{normalize_engine_id, AcpTimelineSummary};
pub use analytics::{
    HubAnalyticsArtifactsByKind, HubAnalyticsEngineStats, HubAnalyticsOverview, HubAnalyticsQuery,
    HubAnalyticsRuleStats, HubAnalyticsSummary, HubAnalyticsToolStats, HubAnalyticsTrendBucket,
    HubAnalyticsWindowMeta,
};
pub use canvases::{validate_canvas_zone_color, CanvasDeleteOutcome};
pub use error::StoreError;
pub use migrations::LATEST_SCHEMA_VERSION;
pub use redaction::redact_sensitive_string;
pub use secrets::EncryptedSecretRow;

use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const SQLITE_BUSY_TIMEOUT_MS: i64 = 3000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SqlitePragmaState {
    pub journal_mode: String,
    pub synchronous: i64,
    pub busy_timeout_ms: i64,
}

#[derive(Clone)]
pub struct StateStore {
    pub(crate) conn: Arc<Mutex<Connection>>,
}

impl StateStore {
    pub fn open_file(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        Self::open_with_conn(conn)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory()?;
        Self::open_with_conn(conn)
    }

    fn open_with_conn(mut conn: Connection) -> Result<Self, StoreError> {
        migrations::prepare_and_migrate(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn sqlite_pragma_state(&self) -> Result<SqlitePragmaState, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let journal_mode: String = conn.query_row("PRAGMA journal_mode;", [], |row| row.get(0))?;
        let synchronous: i64 = conn.query_row("PRAGMA synchronous;", [], |row| row.get(0))?;
        let busy_timeout_ms: i64 = conn.query_row("PRAGMA busy_timeout;", [], |row| row.get(0))?;
        Ok(SqlitePragmaState {
            journal_mode: journal_mode.to_ascii_lowercase(),
            synchronous,
            busy_timeout_ms,
        })
    }
}
