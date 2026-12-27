use super::attachments::parse_prompt_capabilities;
use super::permissions::{
    is_observer_safe_tool, is_readonly_safe_tool, parse_permission_options,
    permission_mode_for_acp_mode_id, write_permission_outcome, PendingPermissionEntry,
    PendingPermissionMap,
};
use super::protocol::{
    extract_model_from_value, extract_session_title_from_value, format_tool_detail,
    parse_models_snapshot, parse_modes_snapshot, parse_thought_level_snapshot,
    resolve_command_path,
};
use super::types::{AcpError, AcpSessionCapabilitiesSnapshot};
use core_bus::{normalize_engine_id, LocalCommandEnv};
use hub_contracts::acp::{AcpPermissionDecision, AcpPermissionMode, AcpPromptCapabilities};
use hub_contracts::ipc::AcpEvent;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use uuid::Uuid;

/// Unique index for a globally shared ACP engine host process.
///
/// Keyed by normalized engine ID together with resolved executable path and CLI arguments
/// so every engine (`agy`, `claude`, `codex`, `opencode`, `dsh`, or custom commands) maintains
/// strictly one shared OS subprocess across all canvas cards and the drawer session.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AcpHostKey {
    pub engine: String,
    pub command: String,
    pub args: Vec<String>,
}

impl AcpHostKey {
    pub fn new(engine: &str, command: &str, args: Vec<String>) -> Self {
        let normalized_engine = normalize_engine_id(engine)
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                let trimmed = engine.trim().to_ascii_lowercase();
                if trimmed.is_empty() {
                    "custom".to_string()
                } else {
                    trimmed
                }
            });
        let resolved_command = resolve_command_path(command);
        Self {
            engine: normalized_engine,
            command: resolved_command,
            args,
        }
    }
}

/// Resolve a stable, card-independent working directory for spawning shared ACP engine hosts.
/// Individual session working directories are strictly passed via `session/new` / `session/load`.
pub fn resolve_shared_host_base_cwd() -> PathBuf {
    let is_usable_dir = |path: &Path| path.is_dir() && std::fs::read_dir(path).is_ok();
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if is_usable_dir(&path) {
                return path;
            }
        }
    }
    let tmp = std::env::temp_dir();
    if is_usable_dir(&tmp) {
        return tmp;
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub(super) struct SessionRoute {
    pub(super) pending_permissions: PendingPermissionMap,
    pub(super) permission_mode: Arc<StdMutex<AcpPermissionMode>>,
    pub(super) session_auto_allow: Arc<AtomicBool>,
    pub(super) observer_zero_write: Arc<AtomicBool>,
    pub(super) suppress_replay_updates: Arc<AtomicBool>,
    pub(super) capabilities: Arc<StdMutex<AcpSessionCapabilitiesSnapshot>>,
    pub(super) model: Arc<StdMutex<Option<String>>>,
    pub(super) tool_titles: Arc<StdMutex<HashMap<String, String>>>,
    events_tx: StdMutex<Option<broadcast::Sender<AcpEvent>>>,
    pub(super) detached: AtomicBool,
    pub(super) closed: AtomicBool,
}

impl SessionRoute {
    pub(super) fn new(
        initial_mode: AcpPermissionMode,
        prompt_capabilities: AcpPromptCapabilities,
        initial_model: Option<String>,
    ) -> Self {
        let (events_tx, _) = broadcast::channel(512);
        let caps = AcpSessionCapabilitiesSnapshot {
            prompt_capabilities: Some(prompt_capabilities),
            ..AcpSessionCapabilitiesSnapshot::default()
        };
        Self {
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
            permission_mode: Arc::new(StdMutex::new(initial_mode)),
            session_auto_allow: Arc::new(AtomicBool::new(
                initial_mode == AcpPermissionMode::AutoSession,
            )),
            observer_zero_write: Arc::new(AtomicBool::new(false)),
            suppress_replay_updates: Arc::new(AtomicBool::new(false)),
            capabilities: Arc::new(StdMutex::new(caps)),
            model: Arc::new(StdMutex::new(initial_model)),
            tool_titles: Arc::new(StdMutex::new(HashMap::new())),
            events_tx: StdMutex::new(Some(events_tx)),
            detached: AtomicBool::new(false),
            closed: AtomicBool::new(false),
        }
    }

    pub(super) fn subscribe(&self) -> broadcast::Receiver<AcpEvent> {
        if let Ok(guard) = self.events_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                return tx.subscribe();
            }
        }
        let (tx, rx) = broadcast::channel(1);
        drop(tx);
        rx
    }

    pub(super) fn send_event(&self, event: AcpEvent) {
        if let Ok(guard) = self.events_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(event);
            }
        }
    }

    pub(super) fn clone_events_tx(&self) -> Option<broadcast::Sender<AcpEvent>> {
        self.events_tx.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.events_tx.lock() {
            let _ = guard.take();
        }
    }

    pub(super) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    pub(super) fn is_detached(&self) -> bool {
        self.detached.load(Ordering::SeqCst)
    }

    pub(super) fn apply_capabilities_payload(
        &self,
        result: &Value,
    ) -> AcpSessionCapabilitiesSnapshot {
        let parsed_models = parse_models_snapshot(result);
        let parsed_modes = parse_modes_snapshot(result);
        let parsed_thought = parse_thought_level_snapshot(result);
        let has_config_options_array = result
            .get("configOptions")
            .and_then(Value::as_array)
            .is_some();
        let fallback_model = extract_model_from_value(result);
        let mut snapshot = AcpSessionCapabilitiesSnapshot::default();
        if let Ok(mut caps) = self.capabilities.lock() {
            if let Some(ms) = parsed_models {
                if let Some(cur) = ms.current_model_id {
                    caps.current_model_id = Some(cur);
                }
                if let Some(avail) = ms.available_models {
                    caps.available_models = avail;
                }
                if let Some(cid) = ms.model_config_id {
                    caps.model_config_id = Some(cid);
                }
            }
            if caps.current_model_id.is_none() {
                caps.current_model_id = fallback_model;
            }
            if let Some(md) = parsed_modes {
                if let Some(cur) = md.current_mode_id {
                    caps.current_mode_id = Some(cur);
                }
                if let Some(avail) = md.available_modes {
                    caps.available_modes = avail;
                }
                if let Some(cid) = md.mode_config_id {
                    caps.mode_config_id = Some(cid);
                }
            }
            if let Some(tl) = parsed_thought {
                if let Some(cur) = tl.current_thought_level {
                    caps.current_thought_level = Some(cur);
                }
                if let Some(avail) = tl.available_thought_levels {
                    caps.available_thought_levels = avail;
                }
                if let Some(cid) = tl.thought_level_config_id {
                    caps.thought_level_config_id = Some(cid);
                }
            } else if has_config_options_array {
                caps.current_thought_level = None;
                caps.available_thought_levels.clear();
                caps.thought_level_config_id = None;
            }
            snapshot = caps.clone();
        }
        if let Some(ref cur_model) = snapshot.current_model_id {
            if let Ok(mut guard) = self.model.lock() {
                *guard = Some(cur_model.clone());
            }
        }
        snapshot
    }
}

struct PendingRpc {
    tx: oneshot::Sender<Result<Value, AcpError>>,
    /// When set, the stdout reader atomically registers `route` under the returned `sessionId`
    /// (or fallback ID) before reading the next line, preventing race windows between `session/new`
    /// / `session/load` responses and immediate `session/update` notifications.
    register_route: Option<(Arc<SessionRoute>, Option<String>)>,
}

type PendingMap = Arc<Mutex<HashMap<u64, PendingRpc>>>;
type RouteMap = Arc<StdMutex<HashMap<String, Arc<SessionRoute>>>>;
type HostSlotCell = Arc<StdMutex<Option<Arc<AcpEngineHost>>>>;

/// Shared ACP engine process host multiplexing many logical sessions over a single stdio
/// JSON-RPC 2.0 connection.
pub struct AcpEngineHost {
    host_id: String,
    key: AcpHostKey,
    pid: Option<u32>,
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    routes: RouteMap,
    slot_cell: Option<HostSlotCell>,
    reader_task: StdMutex<Option<JoinHandle<()>>>,
    next_id: AtomicU64,
    attached_clients: AtomicUsize,
    alive: Arc<AtomicBool>,
    expected_shutdown: Arc<AtomicBool>,
    supports_load_session: AtomicBool,
    supports_resume_session: AtomicBool,
    prompt_capabilities: Arc<StdMutex<AcpPromptCapabilities>>,
    initial_model: Arc<StdMutex<Option<String>>>,
}

impl Drop for AcpEngineHost {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
        self.expected_shutdown.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.reader_task.lock() {
            if let Some(handle) = guard.take() {
                handle.abort();
            }
        }
    }
}

impl AcpEngineHost {
    /// Spawn a dedicated (non-pooled) host in `cwd`, used by standalone `AcpClient` and one-shot runs.
    pub(super) async fn spawn_dedicated(
        command: &str,
        args: &[String],
        cwd: &str,
    ) -> Result<Arc<Self>, AcpError> {
        let key = AcpHostKey::new("standalone", command, args.to_vec());
        Self::spawn_internal(key, Path::new(cwd), None).await
    }

    async fn spawn_internal(
        key: AcpHostKey,
        base_cwd: &Path,
        slot_cell: Option<HostSlotCell>,
    ) -> Result<Arc<Self>, AcpError> {
        let host_id = format!("host-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut cmd = Command::new(&key.command);
        cmd.args(&key.args)
            .current_dir(base_cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(path_env) = build_acp_child_path_env(&key.command) {
            cmd.env("PATH", path_env);
        }

        let mut child = cmd.spawn().map_err(|err| {
            // ENOENT can also come from chdir, not just the executable lookup.
            if !base_cwd.is_dir() {
                AcpError::InvalidCwd(base_cwd.display().to_string())
            } else if err.kind() == std::io::ErrorKind::NotFound {
                AcpError::MissingCommand(key.command.clone())
            } else {
                AcpError::Spawn(key.command.clone(), err)
            }
        })?;
        let pid = child.id();
        let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or(AcpError::Closed)?));
        let stdout = child.stdout.take().ok_or(AcpError::Closed)?;

        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let routes: RouteMap = Arc::new(StdMutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let expected_shutdown = Arc::new(AtomicBool::new(false));

        let reader_host_id = host_id.clone();
        let reader_engine = key.engine.clone();
        let reader_pending = pending.clone();
        let reader_routes = routes.clone();
        let reader_stdin = stdin.clone();
        let reader_alive = alive.clone();
        let reader_expected_shutdown = expected_shutdown.clone();
        let reader_slot_cell = slot_cell.clone();

        let reader_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() || !trimmed.starts_with('{') {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    debug!(host_id = %reader_host_id, raw = %trimmed, "ignoring non-JSON ACP stdout line");
                    continue;
                };

                // 1. Response to one of our pending requests (has `id`, no `method`)
                if msg.get("method").is_none() {
                    if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                        let pending_entry = reader_pending.lock().await.remove(&id);
                        if let Some(entry) = pending_entry {
                            if let Some(err) = msg.get("error") {
                                let _ = entry.tx.send(Err(AcpError::Rpc(err.to_string())));
                            } else {
                                let result = msg.get("result").cloned().unwrap_or(Value::Null);
                                if let Some((route, fallback_sid)) = entry.register_route {
                                    if !route.is_detached() && !route.is_closed() {
                                        let sid = result
                                            .get("sessionId")
                                            .and_then(Value::as_str)
                                            .map(ToString::to_string)
                                            .or(fallback_sid)
                                            .unwrap_or_else(|| "default".to_string());
                                        if let Ok(mut map) = reader_routes.lock() {
                                            map.insert(sid.clone(), route);
                                            debug!(
                                                host_id = %reader_host_id,
                                                engine = %reader_engine,
                                                remote_session_id = %sid,
                                                active_sessions = map.len(),
                                                "registered ACP session route on shared host"
                                            );
                                        }
                                    }
                                }
                                let _ = entry.tx.send(Ok(result));
                            }
                        }
                    }
                    continue;
                }

                let method = msg
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or_default();

                // 2. Agent -> Client reverse request (has both `id` and `method`)
                if let Some(req_id) = msg.get("id").cloned() {
                    if method == "session/request_permission" {
                        let params = msg.get("params").cloned().unwrap_or(Value::Null);
                        let target_sid = params
                            .get("sessionId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let route_opt = resolve_route(&reader_routes, target_sid);
                        let Some(route) = route_opt else {
                            let perm_options = parse_permission_options(&params);
                            warn!(
                                host_id = %reader_host_id,
                                engine = %reader_engine,
                                session_id = ?target_sid,
                                "rejecting session/request_permission with no matching session route"
                            );
                            write_permission_outcome(
                                &reader_stdin,
                                req_id,
                                &perm_options,
                                AcpPermissionDecision::Reject,
                            )
                            .await;
                            continue;
                        };
                        handle_permission_request(&route, &reader_stdin, req_id, &params).await;
                    }
                    continue;
                }

                // 3. Notifications (e.g. `session/update`)
                if method == "session/update" {
                    let target_sid = msg
                        .pointer("/params/sessionId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let Some(route) = resolve_route(&reader_routes, target_sid) else {
                        debug!(
                            host_id = %reader_host_id,
                            engine = %reader_engine,
                            session_id = ?target_sid,
                            "ignoring session/update for unregistered session"
                        );
                        continue;
                    };
                    if let Some(update) = msg.pointer("/params/update") {
                        handle_session_update(&route, update);
                    }
                }
            }

            // Stdout EOF / process crash cleanup:
            reader_alive.store(false, Ordering::SeqCst);

            // Evict this dead host from the shared pool if it is still the active entry.
            if let Some(ref cell) = reader_slot_cell {
                if let Ok(mut guard) = cell.lock() {
                    if guard.as_ref().is_some_and(|h| h.host_id == reader_host_id) {
                        *guard = None;
                    }
                }
            }

            // Fail all pending RPC callers.
            {
                let mut guard = reader_pending.lock().await;
                for (_, entry) in guard.drain() {
                    let _ = entry.tx.send(Err(AcpError::Closed));
                }
            }

            // Clear pending permissions and notify every session attached to this host.
            let affected_routes: Vec<Arc<SessionRoute>> = {
                if let Ok(mut guard) = reader_routes.lock() {
                    guard.drain().map(|(_, r)| r).collect()
                } else {
                    Vec::new()
                }
            };
            let affected_count = affected_routes.len();
            for route in affected_routes {
                route.pending_permissions.lock().await.clear();
                route.close();
            }

            if !reader_expected_shutdown.load(Ordering::SeqCst) {
                warn!(
                    host_id = %reader_host_id,
                    engine = %reader_engine,
                    affected_sessions = affected_count,
                    "shared ACP engine host stdout reader exited unexpectedly; evicted from pool"
                );
            } else {
                debug!(
                    host_id = %reader_host_id,
                    engine = %reader_engine,
                    "ACP engine host stdout reader stopped cleanly"
                );
            }
        });

        info!(
            host_id = %host_id,
            engine = %key.engine,
            command = %key.command,
            pid = ?pid,
            base_cwd = %base_cwd.display(),
            "spawned ACP engine host subprocess"
        );

        Ok(Arc::new(Self {
            host_id,
            key,
            pid,
            child: Arc::new(Mutex::new(Some(child))),
            stdin,
            pending,
            routes,
            slot_cell,
            reader_task: StdMutex::new(Some(reader_task)),
            next_id: AtomicU64::new(1),
            attached_clients: AtomicUsize::new(0),
            alive,
            expected_shutdown,
            supports_load_session: AtomicBool::new(false),
            supports_resume_session: AtomicBool::new(false),
            prompt_capabilities: Arc::new(StdMutex::new(AcpPromptCapabilities::default())),
            initial_model: Arc::new(StdMutex::new(None)),
        }))
    }

    pub fn host_id(&self) -> &str {
        &self.host_id
    }

    pub fn key(&self) -> &AcpHostKey {
        &self.key
    }

    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub fn active_route_count(&self) -> usize {
        self.routes.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub(super) fn increment_attached_clients(&self) {
        self.attached_clients.fetch_add(1, Ordering::SeqCst);
    }

    pub(super) fn decrement_attached_clients(&self) {
        let mut cur = self.attached_clients.load(Ordering::SeqCst);
        while cur > 0 {
            match self.attached_clients.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(next) => cur = next,
            }
        }
    }

    pub fn attached_client_count(&self) -> usize {
        self.attached_clients.load(Ordering::SeqCst)
    }

    pub fn supports_load_session(&self) -> bool {
        self.supports_load_session.load(Ordering::SeqCst)
    }

    pub fn supports_resume_session(&self) -> bool {
        self.supports_resume_session.load(Ordering::SeqCst)
    }

    pub fn prompt_capabilities(&self) -> AcpPromptCapabilities {
        self.prompt_capabilities
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn initial_model(&self) -> Option<String> {
        self.initial_model.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn stdin(&self) -> &Arc<Mutex<ChildStdin>> {
        &self.stdin
    }

    pub(super) fn pre_register_route(&self, remote_session_id: &str, route: Arc<SessionRoute>) {
        if let Ok(mut map) = self.routes.lock() {
            map.insert(remote_session_id.to_string(), route);
            debug!(
                host_id = %self.host_id,
                engine = %self.key.engine,
                remote_session_id = %remote_session_id,
                active_sessions = map.len(),
                "pre-registered ACP session route on shared host"
            );
        }
    }

    pub(super) fn unregister_route(&self, remote_session_id: &str, route: &Arc<SessionRoute>) {
        if let Ok(mut map) = self.routes.lock() {
            let matches = map
                .get(remote_session_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, route));
            if matches {
                map.remove(remote_session_id);
                debug!(
                    host_id = %self.host_id,
                    engine = %self.key.engine,
                    remote_session_id = %remote_session_id,
                    active_sessions = map.len(),
                    "unregistered ACP session route from shared host"
                );
            }
        }
    }

    pub(super) async fn write_json_line(&self, value: &Value) -> Result<(), AcpError> {
        if !self.is_alive() {
            return Err(AcpError::Closed);
        }
        let mut line = serde_json::to_string(value)?;
        line.push('\n');
        let mut guard = self.stdin.lock().await;
        guard.write_all(line.as_bytes()).await?;
        guard.flush().await?;
        Ok(())
    }

    pub(super) async fn call(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        self.call_inner(method, params, None).await
    }

    pub(super) async fn call_and_register_session(
        &self,
        method: &str,
        params: Value,
        route: Arc<SessionRoute>,
        fallback_sid: Option<String>,
    ) -> Result<Value, AcpError> {
        self.call_inner(method, params, Some((route, fallback_sid)))
            .await
    }

    async fn call_inner(
        &self,
        method: &str,
        params: Value,
        register_route: Option<(Arc<SessionRoute>, Option<String>)>,
    ) -> Result<Value, AcpError> {
        if !self.is_alive() {
            return Err(AcpError::Closed);
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .await
            .insert(id, PendingRpc { tx, register_route });

        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        if let Err(err) = self.write_json_line(&req).await {
            self.pending.lock().await.remove(&id);
            return Err(err);
        }

        rx.await.map_err(|_| AcpError::Closed)?
    }

    /// Execute the single ACP `initialize` handshake for this host process.
    pub async fn initialize(&self) -> Result<Value, AcpError> {
        let result = self
            .call(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {}
                }),
            )
            .await?;
        let supports_load = result
            .pointer("/agentCapabilities/loadSession")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.supports_load_session
            .store(supports_load, Ordering::SeqCst);
        let supports_resume = result
            .pointer("/agentCapabilities/sessionCapabilities/resume")
            .is_some_and(|v| !v.is_null() && v.as_bool() != Some(false));
        self.supports_resume_session
            .store(supports_resume, Ordering::SeqCst);
        let prompt_caps = parse_prompt_capabilities(&result);
        if let Ok(mut guard) = self.prompt_capabilities.lock() {
            *guard = prompt_caps;
        }
        if let Some(detected_model) = extract_model_from_value(&result) {
            if let Ok(mut guard) = self.initial_model.lock() {
                *guard = Some(detected_model);
            }
        }
        info!(
            host_id = %self.host_id,
            engine = %self.key.engine,
            pid = ?self.pid,
            supports_load,
            supports_resume,
            "completed ACP engine host initialize handshake"
        );
        Ok(result)
    }

    /// Gracefully terminate this engine host subprocess and release all attached routes.
    pub async fn shutdown(&self) -> Result<(), AcpError> {
        self.expected_shutdown.store(true, Ordering::SeqCst);
        self.alive.store(false, Ordering::SeqCst);

        if let Some(ref cell) = self.slot_cell {
            if let Ok(mut guard) = cell.lock() {
                if guard.as_ref().is_some_and(|h| h.host_id == self.host_id) {
                    *guard = None;
                }
            }
        }

        if let Ok(mut task_guard) = self.reader_task.lock() {
            if let Some(handle) = task_guard.take() {
                handle.abort();
            }
        }
        {
            let mut guard = self.pending.lock().await;
            for (_, entry) in guard.drain() {
                let _ = entry.tx.send(Err(AcpError::Closed));
            }
        }
        let routes_to_close: Vec<Arc<SessionRoute>> = {
            if let Ok(mut guard) = self.routes.lock() {
                guard.drain().map(|(_, r)| r).collect()
            } else {
                Vec::new()
            }
        };
        for route in routes_to_close {
            route.pending_permissions.lock().await.clear();
            route.close();
        }
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill().await;
        }
        info!(
            host_id = %self.host_id,
            engine = %self.key.engine,
            pid = ?self.pid,
            "shut down ACP engine host subprocess"
        );
        Ok(())
    }
}

#[derive(Default)]
struct EngineHostSlot {
    /// Per-engine async lock ensuring concurrent first startups coalesce to strictly 1 subprocess.
    init_lock: Arc<Mutex<()>>,
    host: HostSlotCell,
}

/// Global pool of shared `AcpEngineHost` instances, indexed uniquely by `AcpHostKey`.
#[derive(Clone, Default)]
pub struct AcpEngineHostPool {
    slots: Arc<StdMutex<HashMap<AcpHostKey, Arc<EngineHostSlot>>>>,
}

impl AcpEngineHostPool {
    pub fn new() -> Self {
        Self::default()
    }

    fn slot_for(&self, key: &AcpHostKey) -> Arc<EngineHostSlot> {
        let mut guard = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .entry(key.clone())
            .or_insert_with(|| Arc::new(EngineHostSlot::default()))
            .clone()
    }

    /// Return the live shared `AcpEngineHost` for `key`, lazily spawning and initializing
    /// exactly one subprocess on first use (coalescing concurrent callers).
    pub async fn get_or_start(&self, key: &AcpHostKey) -> Result<Arc<AcpEngineHost>, AcpError> {
        let slot = self.slot_for(key);

        // Fast path: reuse alive host without contending on async init lock.
        if let Some(existing) = slot.host.lock().ok().and_then(|g| g.clone()) {
            if existing.is_alive() {
                debug!(
                    host_id = %existing.host_id(),
                    engine = %key.engine,
                    pid = ?existing.pid(),
                    active_sessions = existing.active_route_count(),
                    "reusing shared ACP engine host"
                );
                return Ok(existing);
            }
        }

        // Slow path: serialize spawn + initialize per engine key.
        let _init_guard = slot.init_lock.lock().await;
        if let Some(existing) = slot.host.lock().ok().and_then(|g| g.clone()) {
            if existing.is_alive() {
                debug!(
                    host_id = %existing.host_id(),
                    engine = %key.engine,
                    pid = ?existing.pid(),
                    "coalesced onto newly initialized shared ACP engine host"
                );
                return Ok(existing);
            }
        }

        let base_cwd = resolve_shared_host_base_cwd();
        let host =
            AcpEngineHost::spawn_internal(key.clone(), &base_cwd, Some(slot.host.clone())).await?;
        if let Err(err) = host.initialize().await {
            warn!(
                host_id = %host.host_id(),
                engine = %key.engine,
                error = %err,
                "ACP engine host initialize failed; cleaning up subprocess"
            );
            let _ = host.shutdown().await;
            return Err(err);
        }

        if let Ok(mut guard) = slot.host.lock() {
            *guard = Some(host.clone());
        }
        Ok(host)
    }

    /// Count currently alive shared engine hosts in the pool.
    pub fn active_host_count(&self) -> usize {
        let slots: Vec<Arc<EngineHostSlot>> = self
            .slots
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        slots
            .into_iter()
            .filter(|slot| {
                slot.host
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .is_some_and(|h| h.is_alive())
            })
            .count()
    }

    /// Shut down the shared host for `key` if no logical session clients or routes are attached.
    ///
    /// Used after transient handshakes (such as `probe_engine_capabilities`) so idle engines with
    /// zero active sessions do not leave background subprocesses running.
    pub async fn shutdown_if_idle(&self, key: &AcpHostKey) -> bool {
        let slot = self.slot_for(key);
        let _init_guard = slot.init_lock.lock().await;
        let idle_host = {
            let mut guard = slot.host.lock().unwrap_or_else(|e| e.into_inner());
            let should_shutdown = guard
                .as_ref()
                .is_some_and(|h| h.attached_client_count() == 0 && h.active_route_count() == 0);
            if should_shutdown {
                guard.take()
            } else {
                None
            }
        };
        if let Some(host) = idle_host {
            let _ = host.shutdown().await;
            true
        } else {
            false
        }
    }

    /// Shut down every shared engine host process currently in the pool, returning how many were terminated.
    pub async fn shutdown_all(&self) -> usize {
        let slots: Vec<Arc<EngineHostSlot>> = self
            .slots
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        let mut terminated = 0usize;
        for slot in slots {
            let _init_guard = slot.init_lock.lock().await;
            let host_opt = slot.host.lock().ok().and_then(|mut g| g.take());
            if let Some(host) = host_opt {
                let _ = host.shutdown().await;
                terminated += 1;
            }
        }
        terminated
    }
}

fn resolve_route(routes: &RouteMap, target_sid: Option<&str>) -> Option<Arc<SessionRoute>> {
    let guard = routes.lock().ok()?;
    if let Some(sid) = target_sid {
        return guard.get(sid).cloned();
    }
    // Compatibility fallback only when exactly one session is registered on this host
    // (e.g., standalone `AcpClient` or legacy single-session mocks omitting `params.sessionId`).
    if guard.len() == 1 {
        return guard.values().next().cloned();
    }
    None
}

async fn handle_permission_request(
    route: &Arc<SessionRoute>,
    stdin: &Arc<Mutex<ChildStdin>>,
    req_id: Value,
    params: &Value,
) {
    let title = params
        .pointer("/toolCall/title")
        .or_else(|| params.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("tool call")
        .to_string();
    let tool_call_id = params
        .pointer("/toolCall/toolCallId")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let kind = params
        .pointer("/toolCall/kind")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let raw_input = params.pointer("/toolCall/rawInput").cloned();
    let perm_options = parse_permission_options(params);
    let current_mode = route
        .permission_mode
        .lock()
        .map(|g| *g)
        .unwrap_or(AcpPermissionMode::Ask);

    if route.observer_zero_write.load(Ordering::SeqCst) {
        if is_observer_safe_tool(&title, kind.as_deref(), raw_input.as_ref()) {
            write_permission_outcome(
                stdin,
                req_id,
                &perm_options,
                AcpPermissionDecision::AllowOnce,
            )
            .await;
            route.send_event(AcpEvent::PermissionApproved { title });
        } else {
            write_permission_outcome(stdin, req_id, &perm_options, AcpPermissionDecision::Reject)
                .await;
            route.send_event(AcpEvent::PermissionResolved {
                request_id: format!(
                    "observer-reject-{}",
                    &Uuid::new_v4().simple().to_string()[..8]
                ),
                decision: AcpPermissionDecision::Reject,
                title,
            });
        }
        return;
    }

    if current_mode == AcpPermissionMode::ReadOnly {
        if is_readonly_safe_tool(&title, kind.as_deref(), raw_input.as_ref()) {
            write_permission_outcome(
                stdin,
                req_id,
                &perm_options,
                AcpPermissionDecision::AllowOnce,
            )
            .await;
            route.send_event(AcpEvent::PermissionApproved { title });
        } else {
            write_permission_outcome(stdin, req_id, &perm_options, AcpPermissionDecision::Reject)
                .await;
            route.send_event(AcpEvent::PermissionResolved {
                request_id: format!("readonly-{}", &Uuid::new_v4().simple().to_string()[..8]),
                decision: AcpPermissionDecision::Reject,
                title,
            });
        }
    } else if current_mode == AcpPermissionMode::AutoSession
        || route.session_auto_allow.load(Ordering::SeqCst)
    {
        write_permission_outcome(
            stdin,
            req_id,
            &perm_options,
            AcpPermissionDecision::AllowOnce,
        )
        .await;
        route.send_event(AcpEvent::PermissionApproved { title });
    } else {
        let request_id = format!("perm-{}", &Uuid::new_v4().simple().to_string()[..12]);
        route.pending_permissions.lock().await.insert(
            request_id.clone(),
            PendingPermissionEntry {
                rpc_id: req_id,
                title: title.clone(),
                options: perm_options.clone(),
            },
        );
        route.send_event(AcpEvent::PermissionRequest {
            request_id,
            tool_call_id,
            title,
            tool_kind: kind,
            raw_input,
            options: perm_options,
        });
    }
}

fn handle_session_update(route: &Arc<SessionRoute>, update: &Value) {
    let suppress_replay = route.suppress_replay_updates.load(Ordering::SeqCst);
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match kind {
        "agent_message_chunk" if !suppress_replay => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                route.send_event(AcpEvent::TextChunk {
                    text: text.to_string(),
                });
            }
        }
        "agent_thought_chunk" if !suppress_replay => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                route.send_event(AcpEvent::ThoughtChunk {
                    text: text.to_string(),
                });
            }
        }
        "tool_call" | "tool_call_update" if !suppress_replay => {
            let tool_call_id = update
                .get("toolCallId")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let explicit_title = update
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let title = match (&tool_call_id, explicit_title) {
                (Some(tc_id), Some(t)) => {
                    if let Ok(mut guard) = route.tool_titles.lock() {
                        guard.insert(tc_id.clone(), t.clone());
                    }
                    t
                }
                (Some(tc_id), None) => route
                    .tool_titles
                    .lock()
                    .ok()
                    .and_then(|g| g.get(tc_id).cloned())
                    .unwrap_or_else(|| tc_id.clone()),
                (None, Some(t)) => t,
                (None, None) => "tool".to_string(),
            };
            let status = update
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("running")
                .to_string();
            let tool_kind = update
                .get("kind")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let detail = format_tool_detail(update);
            let raw_input = update.get("rawInput").filter(|v| !v.is_null()).cloned();
            let raw_output = update.get("rawOutput").filter(|v| !v.is_null()).cloned();
            let locations: Vec<String> = update
                .get("locations")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|l| {
                            l.get("path")
                                .and_then(Value::as_str)
                                .map(ToString::to_string)
                        })
                        .collect()
                })
                .unwrap_or_default();
            route.send_event(AcpEvent::ToolCall {
                tool_call_id,
                title,
                status,
                tool_kind,
                detail,
                raw_input,
                raw_output,
                locations,
            });
        }
        "current_model_update"
        | "models_update"
        | "available_models_update"
        | "current_mode_update"
        | "modes_update"
        | "config_option_update"
        | "session_info_update" => {
            if kind == "session_info_update" {
                if let Some(clean_title) = extract_session_title_from_value(update) {
                    if let Ok(mut caps) = route.capabilities.lock() {
                        caps.title = Some(clean_title.clone());
                    }
                    route.send_event(AcpEvent::TitleUpdated { title: clean_title });
                }
            }
            let parsed_models = parse_models_snapshot(update);
            let parsed_modes = parse_modes_snapshot(update);
            let parsed_thought = parse_thought_level_snapshot(update);
            let has_config_options_array = update
                .get("configOptions")
                .and_then(Value::as_array)
                .is_some();
            let fallback_model = extract_model_from_value(update);
            if let Some(ref detected_model) = parsed_models
                .as_ref()
                .and_then(|ms| ms.current_model_id.clone())
                .or(fallback_model.clone())
            {
                let changed = route
                    .model
                    .lock()
                    .map(|mut g| {
                        if g.as_deref() != Some(detected_model.as_str()) {
                            *g = Some(detected_model.clone());
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);
                if changed
                    && parsed_models.is_none()
                    && parsed_modes.is_none()
                    && parsed_thought.is_none()
                {
                    route.send_event(AcpEvent::ModelUpdated {
                        model: detected_model.clone(),
                    });
                }
            }
            let had_thought_caps = route
                .capabilities
                .lock()
                .map(|c| {
                    !c.available_thought_levels.is_empty()
                        || c.thought_level_config_id.is_some()
                        || c.current_thought_level.is_some()
                })
                .unwrap_or(false);
            let thought_cleared =
                parsed_thought.is_none() && has_config_options_array && had_thought_caps;
            if parsed_models.is_some()
                || parsed_modes.is_some()
                || parsed_thought.is_some()
                || thought_cleared
            {
                let mut emit_models = Vec::new();
                let mut emit_model_id = None;
                let mut emit_switch_supported = None;
                let mut emit_thought_level = None;
                let mut emit_thought_levels = None;
                let mut emit_thought_supported = None;
                let mut emit_mode_id = None;
                let mut emit_perm_mode = None;
                let mut emit_remote_id = None;
                if let Ok(mut caps) = route.capabilities.lock() {
                    if let Some(ms) = parsed_models {
                        if let Some(mid) = ms.current_model_id {
                            caps.current_model_id = Some(mid);
                        }
                        if let Some(avail) = ms.available_models {
                            caps.available_models = avail;
                        }
                        if let Some(cid) = ms.model_config_id {
                            caps.model_config_id = Some(cid);
                        }
                        emit_model_id = caps.current_model_id.clone();
                        emit_models = caps.available_models.clone();
                        emit_switch_supported =
                            Some(caps.available_models.len() > 1 || caps.model_config_id.is_some());
                    }
                    if let Some(md) = parsed_modes {
                        if let Some(mid) = md.current_mode_id {
                            caps.current_mode_id = Some(mid.clone());
                            emit_perm_mode = permission_mode_for_acp_mode_id(&mid);
                            emit_mode_id = Some(mid);
                        }
                        if let Some(avail) = md.available_modes {
                            caps.available_modes = avail;
                        }
                        if let Some(cid) = md.mode_config_id {
                            caps.mode_config_id = Some(cid);
                        }
                    }
                    if let Some(tl) = parsed_thought {
                        if let Some(cur) = tl.current_thought_level {
                            caps.current_thought_level = Some(cur);
                        }
                        if let Some(avail) = tl.available_thought_levels {
                            caps.available_thought_levels = avail;
                        }
                        if let Some(cid) = tl.thought_level_config_id {
                            caps.thought_level_config_id = Some(cid);
                        }
                        emit_thought_level = caps.current_thought_level.clone();
                        emit_thought_levels = Some(caps.available_thought_levels.clone());
                        emit_thought_supported = Some(
                            !caps.available_thought_levels.is_empty()
                                && (caps.thought_level_config_id.is_some()
                                    || caps.available_thought_levels.len() > 1),
                        );
                    } else if thought_cleared {
                        caps.current_thought_level = None;
                        caps.available_thought_levels.clear();
                        caps.thought_level_config_id = None;
                        emit_thought_level = None;
                        emit_thought_levels = Some(Vec::new());
                        emit_thought_supported = Some(false);
                    }
                    if !caps.remote_session_id.is_empty() {
                        emit_remote_id = Some(caps.remote_session_id.clone());
                    }
                }
                if let Some(pm) = emit_perm_mode {
                    if let Ok(mut g) = route.permission_mode.lock() {
                        *g = pm;
                    }
                    route
                        .session_auto_allow
                        .store(pm == AcpPermissionMode::AutoSession, Ordering::SeqCst);
                }
                route.send_event(AcpEvent::SessionMetaUpdated {
                    remote_session_id: emit_remote_id,
                    model_id: emit_model_id,
                    available_models: emit_models,
                    model_switch_supported: emit_switch_supported,
                    thought_level: emit_thought_level,
                    available_thought_levels: emit_thought_levels,
                    thought_level_switch_supported: emit_thought_supported,
                    permission_mode: emit_perm_mode,
                    mode_id: emit_mode_id,
                    prompt_capabilities: None,
                    auto_deliver_artifacts: None,
                    observer_paused: None,
                });
            }
        }
        _ => {}
    }
}

/// Build an enriched `PATH` for spawned ACP subprocesses, prioritizing the resolved binary's
/// own directory so `#!/usr/bin/env node` shims (such as nvm-installed `dsh` or ACP adapters)
/// always resolve their sibling runtime even when launched from a minimal macOS/Windows GUI `PATH`.
fn build_acp_child_path_env(resolved_cmd: &str) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(parent) = Path::new(resolved_cmd).parent() {
        if parent.is_absolute() && !parent.as_os_str().is_empty() {
            dirs.push(parent.to_path_buf());
        }
    }
    for dir in LocalCommandEnv::from_system().search_dirs() {
        if !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    }
    if dirs.is_empty() {
        None
    } else {
        std::env::join_paths(dirs).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::{resolve_shared_host_base_cwd, AcpHostKey};

    #[test]
    fn host_key_normalizes_engine_aliases_and_keeps_engines_distinct() {
        let agy_a = AcpHostKey::new("agy", "node", vec!["-e".into(), "x".into()]);
        let agy_b = AcpHostKey::new("antigravity", "node", vec!["-e".into(), "x".into()]);
        assert_eq!(agy_a, agy_b);

        let claude = AcpHostKey::new("claude", "node", vec!["-e".into(), "x".into()]);
        let codex = AcpHostKey::new("codex", "node", vec!["-e".into(), "x".into()]);
        assert_ne!(claude, codex);
    }

    #[test]
    fn shared_host_base_cwd_resolves_to_existing_directory() {
        let dir = resolve_shared_host_base_cwd();
        assert!(
            dir.is_dir(),
            "expected existing base cwd, got: {}",
            dir.display()
        );
    }
}
