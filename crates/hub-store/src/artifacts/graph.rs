use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::graph::{
    project_graph_ops, validate_graph_branch_id, validate_graph_ops_batch, validate_graph_text,
    GraphArtifactSnapshot, GraphBranchMeta, GraphOp, GraphOpRecord, GraphProjection,
    DEFAULT_GRAPH_BRANCH_ID, MAX_GRAPH_ACTOR_LEN, MAX_GRAPH_BRANCH_TITLE_LEN, MAX_GRAPH_NOTE_LEN,
    MAX_GRAPH_TOTAL_OPS,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};

fn load_branch_row(
    conn: &Connection,
    artifact_id: &str,
    branch_id: &str,
) -> Result<Option<GraphBranchMeta>, StoreError> {
    let row = conn
        .query_row(
            "SELECT branch_id, title, forked_from_branch, forked_from_seq, forked_from_node_id, source_session_id, created_at
             FROM artifact_graph_branches
             WHERE artifact_id = ?1 AND branch_id = ?2",
            params![artifact_id, branch_id],
            |r| {
                let forked_seq: Option<i64> = r.get(3)?;
                Ok(GraphBranchMeta {
                    branch_id: r.get(0)?,
                    title: r.get(1)?,
                    forked_from_branch: r.get(2)?,
                    forked_from_seq: forked_seq.and_then(|v| u64::try_from(v).ok()),
                    forked_from_node_id: r.get(4)?,
                    source_session_id: r.get(5)?,
                    created_at: r.get(6)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}

fn list_branch_rows(
    conn: &Connection,
    artifact_id: &str,
) -> Result<Vec<GraphBranchMeta>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT branch_id, title, forked_from_branch, forked_from_seq, forked_from_node_id, source_session_id, created_at
         FROM artifact_graph_branches
         WHERE artifact_id = ?1
         ORDER BY CASE WHEN branch_id = 'main' THEN 0 ELSE 1 END ASC, created_at ASC, branch_id ASC",
    )?;
    let rows = stmt.query_map(params![artifact_id], |r| {
        let forked_seq: Option<i64> = r.get(3)?;
        Ok(GraphBranchMeta {
            branch_id: r.get(0)?,
            title: r.get(1)?,
            forked_from_branch: r.get(2)?,
            forked_from_seq: forked_seq.and_then(|v| u64::try_from(v).ok()),
            forked_from_node_id: r.get(4)?,
            source_session_id: r.get(5)?,
            created_at: r.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn load_raw_ops_for_branch(
    conn: &Connection,
    artifact_id: &str,
    branch_id: &str,
    up_to_seq: Option<u64>,
) -> Result<Vec<GraphOpRecord>, StoreError> {
    let mut out = Vec::new();
    let sql = if up_to_seq.is_some() {
        "SELECT seq, branch_id, parent_seq, ts, session_id, actor, note, op_json
         FROM artifact_graph_ops
         WHERE artifact_id = ?1 AND branch_id = ?2 AND seq <= ?3
         ORDER BY seq ASC"
    } else {
        "SELECT seq, branch_id, parent_seq, ts, session_id, actor, note, op_json
         FROM artifact_graph_ops
         WHERE artifact_id = ?1 AND branch_id = ?2
         ORDER BY seq ASC"
    };

    let mut stmt = conn.prepare(sql)?;
    type RawOpRow = (
        i64,
        String,
        Option<i64>,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    );

    let parse_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<RawOpRow> {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
        ))
    };

    let mut raw_rows: Vec<RawOpRow> = Vec::new();
    if let Some(cutoff) = up_to_seq {
        let cutoff_i64 = i64::try_from(cutoff).unwrap_or(i64::MAX);
        let mapped = stmt.query_map(params![artifact_id, branch_id, cutoff_i64], parse_row)?;
        for item in mapped {
            raw_rows.push(item?);
        }
    } else {
        let mapped = stmt.query_map(params![artifact_id, branch_id], parse_row)?;
        for item in mapped {
            raw_rows.push(item?);
        }
    }

    for (seq_i64, bid, parent_seq_i64, ts, session_id, actor, note, op_json) in raw_rows {
        let op: GraphOp = serde_json::from_str(&op_json)?;
        out.push(GraphOpRecord {
            seq: u64::try_from(seq_i64).unwrap_or(0),
            branch_id: bid,
            parent_seq: parent_seq_i64.and_then(|v| u64::try_from(v).ok()),
            ts,
            session_id,
            actor,
            note,
            op,
        });
    }
    Ok(out)
}

/// Resolve the full effective operation timeline for `branch_id`, concatenating ancestor
/// branch operations (`1..=forked_from_seq`) with local branch operations, strictly
/// capped at `up_to_seq` when provided.
fn resolve_lineage_ops_with_conn(
    conn: &Connection,
    artifact_id: &str,
    branch_id: &str,
    up_to_seq: Option<u64>,
) -> Result<Vec<GraphOpRecord>, StoreError> {
    let mut chain: Vec<(String, Option<u64>)> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    let mut cursor_branch = branch_id.to_string();
    let mut cursor_cutoff = up_to_seq;

    while visited.insert(cursor_branch.clone()) {
        chain.push((cursor_branch.clone(), cursor_cutoff));
        let Some(meta) = load_branch_row(conn, artifact_id, &cursor_branch)? else {
            break;
        };
        let Some(parent_branch) = meta.forked_from_branch else {
            break;
        };
        let parent_seq_cap = match (meta.forked_from_seq, cursor_cutoff) {
            (Some(fork_seq), Some(cap)) => Some(fork_seq.min(cap)),
            (Some(fork_seq), None) => Some(fork_seq),
            (None, cap) => cap,
        };
        cursor_branch = parent_branch;
        cursor_cutoff = parent_seq_cap;
    }

    // Replay from root ancestor down to target branch.
    chain.reverse();
    let mut combined: Vec<GraphOpRecord> = Vec::new();
    for (idx, (bid, cutoff)) in chain.iter().enumerate() {
        let min_seq = combined.last().map_or(0, |r| r.seq);
        let ops = load_raw_ops_for_branch(conn, artifact_id, bid, *cutoff)?;
        for rec in ops {
            if idx == 0 || rec.seq > min_seq {
                combined.push(rec);
            }
        }
    }
    combined.sort_by_key(|r| r.seq);
    if let Some(cap) = up_to_seq {
        combined.retain(|r| r.seq <= cap);
    }
    Ok(combined)
}

impl StateStore {
    pub fn ensure_graph_branch(
        &self,
        artifact_id: &str,
        branch_id: &str,
        title: &str,
        source_session_id: Option<&str>,
        created_at: i64,
    ) -> Result<GraphBranchMeta, StoreError> {
        let clean_branch = validate_graph_branch_id(branch_id)?;
        let clean_title =
            validate_graph_text(title, "branch.title", MAX_GRAPH_BRANCH_TITLE_LEN, false)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        if let Some(existing) = load_branch_row(&conn, artifact_id, &clean_branch)? {
            return Ok(existing);
        }
        conn.execute(
            "INSERT INTO artifact_graph_branches (
                artifact_id, branch_id, title, forked_from_branch, forked_from_seq,
                forked_from_node_id, source_session_id, created_at
             ) VALUES (?1, ?2, ?3, NULL, NULL, NULL, ?4, ?5)",
            params![
                artifact_id,
                clean_branch,
                clean_title,
                source_session_id,
                created_at
            ],
        )?;
        Ok(GraphBranchMeta {
            branch_id: clean_branch,
            title: clean_title,
            forked_from_branch: None,
            forked_from_seq: None,
            forked_from_node_id: None,
            source_session_id: source_session_id.map(ToString::to_string),
            created_at,
        })
    }

    pub fn get_graph_branch(
        &self,
        artifact_id: &str,
        branch_id: &str,
    ) -> Result<Option<GraphBranchMeta>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        load_branch_row(&conn, artifact_id, branch_id)
    }

    pub fn list_graph_branches(
        &self,
        artifact_id: &str,
    ) -> Result<Vec<GraphBranchMeta>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        list_branch_rows(&conn, artifact_id)
    }

    pub fn update_graph_branch_session(
        &self,
        artifact_id: &str,
        branch_id: &str,
        source_session_id: &str,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE artifact_graph_branches
             SET source_session_id = ?1
             WHERE artifact_id = ?2 AND branch_id = ?3",
            params![source_session_id, artifact_id, branch_id],
        )?;
        Ok(affected > 0)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_graph_fork_branch(
        &self,
        artifact_id: &str,
        from_branch: &str,
        from_seq: u64,
        focus_node_id: Option<&str>,
        title: &str,
        source_session_id: Option<&str>,
        created_at: i64,
    ) -> Result<GraphBranchMeta, StoreError> {
        let clean_from = validate_graph_branch_id(from_branch)?;
        let clean_title =
            validate_graph_text(title, "branch.title", MAX_GRAPH_BRANCH_TITLE_LEN, false)?;

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let parent_meta = load_branch_row(&conn, artifact_id, &clean_from)?.ok_or_else(|| {
            StoreError::InvalidGraph(format!(
                "source branch '{clean_from}' not found for graph artifact '{artifact_id}'"
            ))
        })?;
        let parent_ops =
            resolve_lineage_ops_with_conn(&conn, artifact_id, &parent_meta.branch_id, None)?;
        let max_seq = parent_ops.last().map_or(0, |r| r.seq);
        if from_seq > max_seq {
            return Err(StoreError::InvalidGraph(format!(
                "fromSeq ({from_seq}) exceeds latest step ({max_seq}) on branch '{clean_from}'"
            )));
        }

        let existing = list_branch_rows(&conn, artifact_id)?;
        let existing_ids: HashSet<String> = existing.iter().map(|b| b.branch_id.clone()).collect();
        let mut idx: u64 = 1;
        let branch_id = loop {
            let candidate = format!("fork-{idx}");
            if !existing_ids.contains(&candidate) {
                break candidate;
            }
            idx = idx.saturating_add(1);
        };

        let fork_seq_i64 = i64::try_from(from_seq).unwrap_or(i64::MAX);
        conn.execute(
            "INSERT INTO artifact_graph_branches (
                artifact_id, branch_id, title, forked_from_branch, forked_from_seq,
                forked_from_node_id, source_session_id, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                artifact_id,
                branch_id,
                clean_title,
                clean_from,
                fork_seq_i64,
                focus_node_id,
                source_session_id,
                created_at
            ],
        )?;

        Ok(GraphBranchMeta {
            branch_id,
            title: clean_title,
            forked_from_branch: Some(clean_from),
            forked_from_seq: Some(from_seq),
            forked_from_node_id: focus_node_id.map(ToString::to_string),
            source_session_id: source_session_id.map(ToString::to_string),
            created_at,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn append_graph_ops(
        &self,
        artifact_id: &str,
        branch_id: &str,
        session_id: Option<&str>,
        actor: Option<&str>,
        note: Option<&str>,
        ops: &[GraphOp],
        ts: i64,
    ) -> Result<Vec<GraphOpRecord>, StoreError> {
        let clean_branch = validate_graph_branch_id(branch_id)?;
        let normalized_ops = validate_graph_ops_batch(ops)?;
        let clean_actor = match actor.map(str::trim).filter(|s| !s.is_empty()) {
            Some(a) => Some(validate_graph_text(a, "actor", MAX_GRAPH_ACTOR_LEN, false)?),
            None => None,
        };
        let clean_note = match note.map(str::trim).filter(|s| !s.is_empty()) {
            Some(n) => Some(validate_graph_text(n, "note", MAX_GRAPH_NOTE_LEN, true)?),
            None => None,
        };

        let mut conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let tx = conn.transaction()?;

        let branch_meta = match load_branch_row(&tx, artifact_id, &clean_branch)? {
            Some(meta) => meta,
            None if clean_branch == DEFAULT_GRAPH_BRANCH_ID => {
                tx.execute(
                    "INSERT INTO artifact_graph_branches (
                        artifact_id, branch_id, title, forked_from_branch, forked_from_seq,
                        forked_from_node_id, source_session_id, created_at
                     ) VALUES (?1, ?2, ?3, NULL, NULL, NULL, ?4, ?5)",
                    params![artifact_id, DEFAULT_GRAPH_BRANCH_ID, "main", session_id, ts],
                )?;
                GraphBranchMeta {
                    branch_id: DEFAULT_GRAPH_BRANCH_ID.to_string(),
                    title: "main".to_string(),
                    forked_from_branch: None,
                    forked_from_seq: None,
                    forked_from_node_id: None,
                    source_session_id: session_id.map(ToString::to_string),
                    created_at: ts,
                }
            }
            None => {
                return Err(StoreError::InvalidGraph(format!(
                    "unknown branchId '{clean_branch}' for graph artifact '{artifact_id}'"
                )));
            }
        };

        let existing_lineage =
            resolve_lineage_ops_with_conn(&tx, artifact_id, &clean_branch, None)?;
        let existing_count = existing_lineage.len();
        if existing_count.saturating_add(normalized_ops.len()) > MAX_GRAPH_TOTAL_OPS {
            return Err(StoreError::InvalidGraph(format!(
                "graph artifact '{artifact_id}' branch '{clean_branch}' exceeds max total operations limit ({MAX_GRAPH_TOTAL_OPS})"
            )));
        }

        let max_local_seq: Option<i64> = tx
            .query_row(
                "SELECT MAX(seq) FROM artifact_graph_ops WHERE artifact_id = ?1 AND branch_id = ?2",
                params![artifact_id, clean_branch],
                |r| r.get(0),
            )
            .optional()?
            .flatten();

        let mut current_seq: u64 = max_local_seq
            .and_then(|v| u64::try_from(v).ok())
            .unwrap_or_else(|| branch_meta.forked_from_seq.unwrap_or(0));

        let mut inserted = Vec::with_capacity(normalized_ops.len());
        for (idx, op) in normalized_ops.into_iter().enumerate() {
            let parent_seq = (current_seq > 0).then_some(current_seq);
            current_seq = current_seq.saturating_add(1);
            let op_json = serde_json::to_string(&op)?;
            // Attach optional batch note to the last op if multi-op, or all ops so replay caption is clear.
            let step_note = if idx == 0 || clean_note.is_some() {
                clean_note.clone()
            } else {
                None
            };
            let seq_i64 = i64::try_from(current_seq).unwrap_or(i64::MAX);
            let parent_i64 = parent_seq.and_then(|v| i64::try_from(v).ok());
            tx.execute(
                "INSERT INTO artifact_graph_ops (
                    artifact_id, branch_id, seq, parent_seq, ts, session_id, actor, note, op_json
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    artifact_id,
                    clean_branch,
                    seq_i64,
                    parent_i64,
                    ts,
                    session_id,
                    clean_actor,
                    step_note,
                    op_json
                ],
            )?;
            inserted.push(GraphOpRecord {
                seq: current_seq,
                branch_id: clean_branch.clone(),
                parent_seq,
                ts,
                session_id: session_id.map(ToString::to_string),
                actor: clean_actor.clone(),
                note: step_note,
                op,
            });
        }

        tx.commit()?;
        Ok(inserted)
    }

    pub fn resolve_branch_lineage_ops(
        &self,
        artifact_id: &str,
        branch_id: &str,
        up_to_seq: Option<u64>,
    ) -> Result<Vec<GraphOpRecord>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        resolve_lineage_ops_with_conn(&conn, artifact_id, branch_id, up_to_seq)
    }

    pub fn project_graph_at_step(
        &self,
        artifact_id: &str,
        branch_id: &str,
        up_to_seq: Option<u64>,
    ) -> Result<GraphProjection, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let full_ops = resolve_lineage_ops_with_conn(&conn, artifact_id, branch_id, None)?;
        Ok(project_graph_ops(
            artifact_id,
            branch_id,
            &full_ops,
            up_to_seq,
        ))
    }

    pub fn get_graph_snapshot(
        &self,
        artifact_id: &str,
        active_branch_id: Option<&str>,
    ) -> Result<GraphArtifactSnapshot, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let branches = list_branch_rows(&conn, artifact_id)?;
        let mut ops_by_branch: HashMap<String, Vec<GraphOpRecord>> = HashMap::new();
        for branch in &branches {
            let raw_ops = load_raw_ops_for_branch(&conn, artifact_id, &branch.branch_id, None)?;
            ops_by_branch.insert(branch.branch_id.clone(), raw_ops);
        }

        let resolved_active = active_branch_id
            .filter(|bid| branches.iter().any(|b| b.branch_id == *bid))
            .or_else(|| {
                branches
                    .iter()
                    .find(|b| b.branch_id == DEFAULT_GRAPH_BRANCH_ID)
                    .map(|b| b.branch_id.as_str())
            })
            .or_else(|| branches.first().map(|b| b.branch_id.as_str()))
            .unwrap_or(DEFAULT_GRAPH_BRANCH_ID)
            .to_string();

        let full_active_ops =
            resolve_lineage_ops_with_conn(&conn, artifact_id, &resolved_active, None)?;
        let projection = project_graph_ops(artifact_id, &resolved_active, &full_active_ops, None);

        Ok(GraphArtifactSnapshot {
            artifact_id: artifact_id.to_string(),
            active_branch_id: resolved_active,
            branches,
            ops_by_branch,
            projection,
        })
    }

    pub(crate) fn load_graph_projection_with_conn(
        conn: &Connection,
        artifact_id: &str,
    ) -> Result<Option<GraphProjection>, StoreError> {
        let branches = list_branch_rows(conn, artifact_id)?;
        let resolved_active = branches
            .iter()
            .find(|b| b.branch_id == DEFAULT_GRAPH_BRANCH_ID)
            .or_else(|| branches.first())
            .map(|b| b.branch_id.as_str())
            .unwrap_or(DEFAULT_GRAPH_BRANCH_ID);
        let full_active_ops =
            resolve_lineage_ops_with_conn(conn, artifact_id, resolved_active, None)?;
        if branches.is_empty() && full_active_ops.is_empty() {
            return Ok(None);
        }
        Ok(Some(project_graph_ops(
            artifact_id,
            resolved_active,
            &full_active_ops,
            None,
        )))
    }

    pub fn delete_artifact_graph(&self, artifact_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM artifact_graph_ops WHERE artifact_id = ?1",
            params![artifact_id],
        )?;
        conn.execute(
            "DELETE FROM artifact_graph_branches WHERE artifact_id = ?1",
            params![artifact_id],
        )?;
        Ok(())
    }

    pub fn delete_graph_branch(
        &self,
        artifact_id: &str,
        branch_id: &str,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM artifact_graph_ops WHERE artifact_id = ?1 AND branch_id = ?2",
            params![artifact_id, branch_id],
        )?;
        let affected = conn.execute(
            "DELETE FROM artifact_graph_branches WHERE artifact_id = ?1 AND branch_id = ?2",
            params![artifact_id, branch_id],
        )?;
        Ok(affected > 0)
    }
}
