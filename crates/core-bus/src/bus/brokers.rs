use hub_contracts::bus::{
    BusEvent, SandboxContextRequest, SandboxContextResult, WidgetVerifyResult,
};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, oneshot, Mutex as AsyncMutex};
use uuid::Uuid;
use widget_pkg::{SandboxVerifyRequest, WidgetPackage};

/// Bridges live `widget_verify` execution requests from Rust to connected frontend WebSocket
/// clients and awaits their 1-frame Worker sandbox result.
pub struct SandboxVerifyBroker {
    req_tx: broadcast::Sender<SandboxVerifyRequest>,
    pending: AsyncMutex<HashMap<String, oneshot::Sender<WidgetVerifyResult>>>,
    connected_clients: Arc<AtomicUsize>,
}

impl SandboxVerifyBroker {
    pub fn new() -> Self {
        Self::with_client_counter(Arc::new(AtomicUsize::new(0)))
    }

    pub fn with_client_counter(connected_clients: Arc<AtomicUsize>) -> Self {
        let (req_tx, _) = broadcast::channel(64);
        Self {
            req_tx,
            pending: AsyncMutex::new(HashMap::new()),
            connected_clients,
        }
    }

    pub fn shared_client_counter(&self) -> Arc<AtomicUsize> {
        self.connected_clients.clone()
    }

    pub fn subscribe_requests(&self) -> broadcast::Receiver<SandboxVerifyRequest> {
        self.req_tx.subscribe()
    }

    pub fn increment_clients(&self) {
        self.connected_clients.fetch_add(1, Ordering::SeqCst);
    }

    pub fn decrement_clients(&self) {
        let mut current = self.connected_clients.load(Ordering::SeqCst);
        while current > 0 {
            match self.connected_clients.compare_exchange_weak(
                current,
                current - 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(next) => current = next,
            }
        }
    }

    pub fn connected_client_count(&self) -> usize {
        self.connected_clients.load(Ordering::SeqCst)
    }

    pub async fn complete_request(&self, request_id: &str, result: WidgetVerifyResult) {
        if let Some(tx) = self.pending.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    pub async fn verify_widget(
        &self,
        pkg: &WidgetPackage,
        sample_event: BusEvent,
        sample_state: Value,
        sample_config: Value,
        timeout_dur: Duration,
    ) -> WidgetVerifyResult {
        if self.connected_client_count() == 0 {
            return WidgetVerifyResult::failure(
                pkg.manifest.id.clone(),
                true,
                false,
                0.0,
                "frontend Worker sandbox is not connected over WebSocket",
            );
        }

        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(request_id.clone(), tx);

        let req = SandboxVerifyRequest {
            request_id: request_id.clone(),
            package: pkg.clone(),
            sample_event,
            sample_state,
            sample_config,
        };
        let _ = self.req_tx.send(req);

        match tokio::time::timeout(timeout_dur, rx).await {
            Ok(Ok(mut result)) => {
                if result.id.is_empty() {
                    result.id = pkg.manifest.id.clone();
                }
                result.static_passed = true;
                result.valid = result.passed;
                result.within_frame_budget = result.frame_duration_ms <= 8.0;
                result
            }
            Ok(Err(_)) | Err(_) => {
                self.pending.lock().await.remove(&request_id);
                WidgetVerifyResult::failure(
                    pkg.manifest.id.clone(),
                    true,
                    false,
                    0.0,
                    format!(
                        "frontend Worker sandbox verification timed out after {}ms",
                        timeout_dur.as_millis()
                    ),
                )
            }
        }
    }
}

impl Default for SandboxVerifyBroker {
    fn default() -> Self {
        Self::new()
    }
}

/// Bridges live `toContext(state, config)` execution requests from Rust to connected frontend
/// WebSocket clients and awaits their isolated Worker sandbox result.
pub struct SandboxContextBroker {
    req_tx: broadcast::Sender<SandboxContextRequest>,
    pending: AsyncMutex<HashMap<String, oneshot::Sender<SandboxContextResult>>>,
    connected_clients: Arc<AtomicUsize>,
}

impl SandboxContextBroker {
    pub fn new(connected_clients: Arc<AtomicUsize>) -> Self {
        let (req_tx, _) = broadcast::channel(128);
        Self {
            req_tx,
            pending: AsyncMutex::new(HashMap::new()),
            connected_clients,
        }
    }

    pub fn subscribe_requests(&self) -> broadcast::Receiver<SandboxContextRequest> {
        self.req_tx.subscribe()
    }

    pub fn connected_client_count(&self) -> usize {
        self.connected_clients.load(Ordering::SeqCst)
    }

    pub async fn complete_request(&self, request_id: &str, result: SandboxContextResult) {
        if let Some(tx) = self.pending.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    pub async fn evaluate_context(
        &self,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout_dur: Duration,
    ) -> SandboxContextResult {
        if self.connected_client_count() == 0 {
            return SandboxContextResult {
                ok: false,
                has_to_context: false,
                context: None,
                error: Some("frontend Worker sandbox is not connected over WebSocket".into()),
                duration_ms: 0.0,
            };
        }

        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(request_id.clone(), tx);

        let req = SandboxContextRequest {
            request_id: request_id.clone(),
            widget_id: widget_id.to_string(),
            logic_js: logic_js.to_string(),
            state,
            config,
        };
        let _ = self.req_tx.send(req);

        match tokio::time::timeout(timeout_dur, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) | Err(_) => {
                self.pending.lock().await.remove(&request_id);
                SandboxContextResult {
                    ok: false,
                    has_to_context: false,
                    context: None,
                    error: Some(format!(
                        "frontend Worker toContext timed out after {}ms",
                        timeout_dur.as_millis()
                    )),
                    duration_ms: timeout_dur.as_secs_f64() * 1000.0,
                }
            }
        }
    }
}
