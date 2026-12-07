use super::super::prompts::build_auto_resume_prompt;
use super::super::types::{AcpAutoResumeCandidate, AcpAutoResumeNotice, ACP_DRAWER_SESSION_ID};
use super::AcpSessionPool;
use serde_json::json;
use std::cmp::Reverse;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tracing::info;
use uuid::Uuid;
use widget_pkg::{AcpDispatchSource, AcpSessionStatus};

/// Maximum automatic restarts per interrupted turn before requiring explicit user
/// intervention or a normal completed turn to reset the counter.
pub const MAX_AUTO_RESUME_ATTEMPTS: u32 = 1;

/// Persisted dispatch source kind attached to auto-resumed startup prompts.
pub const AUTO_RESUME_DISPATCH_KIND: &str = "app_restart";

impl AcpSessionPool {
    /// Snapshot candidate ACP sessions collected during `hydrate_from_store()`.
    pub async fn pending_auto_resume_candidates(&self) -> Vec<AcpAutoResumeCandidate> {
        self.pending_auto_resumes.lock().await.clone()
    }

    /// Take and clear the pending startup auto-resume notice (for late UI hydration).
    pub fn take_auto_resume_notice(&self) -> Option<AcpAutoResumeNotice> {
        let mut guard = self.auto_resume_notice.lock().ok()?;
        guard.take()
    }

    fn record_auto_resume_batch(&self, batch: &[String]) {
        if batch.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.auto_resume_notice.lock() {
            let notice = guard.get_or_insert_with(AcpAutoResumeNotice::default);
            for sid in batch {
                if !notice.session_ids.contains(sid) {
                    notice.session_ids.push(sid.clone());
                }
            }
            notice.count = notice.session_ids.len();
        }
        self.bus.publish(
            "hub.acp.auto_resumed",
            json!({
                "count": batch.len(),
                "sessionIds": batch,
            }),
            "acp:auto_resume",
        );
        self.bus.publish(
            "hub.acp.updated",
            json!({
                "action": "auto_resumed",
                "sessionIds": batch,
            }),
            "acp:auto_resume",
        );
    }

    /// Resume visible canvas ACP sessions that were `Running` before app restart.
    ///
    /// Returns the total number of sessions scheduled to auto-resume.
    pub async fn resume_interrupted_sessions(&self) -> usize {
        let mut candidates = {
            let mut guard = self.pending_auto_resumes.lock().await;
            std::mem::take(&mut *guard)
        };
        if candidates.is_empty() {
            return 0;
        }

        let initial_settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        if !initial_settings.auto_resume_acp_sessions_on_restart {
            info!(
                candidate_count = candidates.len(),
                "ACP restart auto-resume skipped because desktop setting is disabled"
            );
            return 0;
        }

        let active_canvas_id = initial_settings.active_canvas_id;
        candidates.sort_by(|a, b| {
            let a_other = a.canvas_id != active_canvas_id;
            let b_other = b.canvas_id != active_canvas_id;
            (a_other, Reverse(a.updated_at), a.session_id.as_str()).cmp(&(
                b_other,
                Reverse(b.updated_at),
                b.session_id.as_str(),
            ))
        });

        let mut started_count = 0usize;
        let mut notice_batch: Vec<String> = Vec::new();

        for candidate in candidates {
            loop {
                if self.shutdown_requested.load(Ordering::SeqCst) {
                    self.record_auto_resume_batch(&notice_batch);
                    return started_count;
                }

                let settings = self.bus.store().load_desktop_settings().unwrap_or_default();
                if !settings.auto_resume_acp_sessions_on_restart {
                    self.record_auto_resume_batch(&notice_batch);
                    return started_count;
                }

                let Some(session) = self
                    .sessions
                    .lock()
                    .await
                    .get(&candidate.session_id)
                    .cloned()
                else {
                    break;
                };
                if session.destroyed.load(Ordering::SeqCst)
                    || session.auto_resume_suppressed.load(Ordering::SeqCst)
                {
                    break;
                }

                let gate = self.spawn_gate.lock().await;

                // Register slot waiter before inspecting running count so no transition is missed.
                let settled = self.session_settled_notify.notified();
                tokio::pin!(settled);
                settled.as_mut().enable();

                let Ok(Some(rec)) = self.bus.store().get_acp_session(&candidate.session_id) else {
                    break;
                };
                if rec.session_id == ACP_DRAWER_SESSION_ID
                    || !rec.visible
                    || rec.archived
                    || rec.archived_at.is_some()
                    || rec.status != AcpSessionStatus::Idle
                {
                    break;
                }

                if session.destroyed.load(Ordering::SeqCst)
                    || session.auto_resume_suppressed.load(Ordering::SeqCst)
                    || session.current_status() != AcpSessionStatus::Idle
                {
                    break;
                }

                {
                    let ts = session.turn_state.lock().await;
                    if ts.active || !ts.queue.is_empty() {
                        break;
                    }
                }

                let limit = settings.max_concurrent_acp_sessions.max(1) as usize;
                let running = self.active_running_session_count().await;
                if running >= limit {
                    if !notice_batch.is_empty() {
                        self.record_auto_resume_batch(&notice_batch);
                        notice_batch.clear();
                    }
                    drop(gate);
                    if self.shutdown_requested.load(Ordering::SeqCst) {
                        return started_count;
                    }
                    tokio::select! {
                        _ = &mut settled => {}
                        _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                    }
                    continue;
                }

                let claimed = self
                    .bus
                    .store()
                    .try_claim_acp_session_auto_resume(
                        &candidate.session_id,
                        MAX_AUTO_RESUME_ATTEMPTS,
                    )
                    .unwrap_or(false);
                if !claimed {
                    info!(
                        session_id = %candidate.session_id,
                        "skipping ACP auto-resume due to restart loop protection"
                    );
                    break;
                }

                {
                    let mut ts = session.turn_state.lock().await;
                    if session.destroyed.load(Ordering::SeqCst)
                        || session.auto_resume_suppressed.load(Ordering::SeqCst)
                        || session.current_status() != AcpSessionStatus::Idle
                        || ts.active
                        || !ts.queue.is_empty()
                    {
                        let _ = self
                            .bus
                            .store()
                            .reset_acp_session_auto_resume_attempts(&candidate.session_id);
                        break;
                    }
                    ts.active = true;
                }

                let resume_prompt = build_auto_resume_prompt(settings.locale.resolve());
                let prompt_id = format!("prompt-{}", &Uuid::new_v4().simple().to_string()[..12]);
                let (engine, _, _) = session.snapshot_meta();
                session.touch_active();
                session.turn_cancelled.store(false, Ordering::SeqCst);

                self.emit_user_prompt_recorded(
                    &session,
                    &engine,
                    prompt_id,
                    resume_prompt.clone(),
                    Some(AcpDispatchSource {
                        kind: AUTO_RESUME_DISPATCH_KIND.to_string(),
                        session_id: None,
                        label: None,
                    }),
                    Vec::new(),
                );
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Running,
                    None,
                    true,
                );
                drop(gate);

                let pool = self.clone();
                let sess_clone = session.clone();
                tokio::spawn(async move {
                    pool.run_turn_loop(sess_clone, resume_prompt, Vec::new())
                        .await;
                });

                started_count += 1;
                notice_batch.push(candidate.session_id.clone());
                info!(
                    session_id = %candidate.session_id,
                    canvas_id = %candidate.canvas_id,
                    "scheduled ACP session auto-resume after restart"
                );
                break;
            }
        }

        self.record_auto_resume_batch(&notice_batch);
        started_count
    }
}
