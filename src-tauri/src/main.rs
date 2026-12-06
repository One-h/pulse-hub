#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use core_bus::{
    bind_local_listener, build_bus_router, BusServerState, EncryptedSqliteSecretResolver, EventBus,
    NetworkProxy, StateStore,
};
use core_protocol::{
    build_mcp_router, detect_available_agents, AcpAgentConfig, AcpClient, DetectedAcpAgent,
    McpServer,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State, WindowEvent};
use tokio::sync::Mutex as AsyncMutex;
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};
use uuid::Uuid;
use widget_pkg::{
    CanvasLayoutItem, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
    WidgetStateRecord,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInfo {
    base_url: String,
    ws_url: String,
    mcp_url: String,
    token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WidgetBundleDto {
    package: WidgetPackage,
    state: Option<WidgetStateRecord>,
    layout: Option<CanvasLayoutItem>,
}

struct ActiveAcpSession {
    client: AcpClient,
    command: String,
    session_id: String,
    last_active: Instant,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AcpStatusDto {
    connected: bool,
    command: Option<String>,
    session_id: Option<String>,
    mcp_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcpConnectArgs {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    cwd: Option<String>,
}

struct AppContext {
    bus: EventBus,
    secrets: Arc<EncryptedSqliteSecretResolver>,
    acp: Arc<AsyncMutex<Option<ActiveAcpSession>>>,
    runtime: RuntimeInfo,
    export_dir: PathBuf,
}

#[tauri::command]
fn get_runtime_info(ctx: State<'_, AppContext>) -> RuntimeInfo {
    ctx.runtime.clone()
}

#[tauri::command]
fn list_widgets_with_state(ctx: State<'_, AppContext>) -> Result<Vec<WidgetBundleDto>, String> {
    let widgets = ctx.bus.store().list_widgets().map_err(|e| e.to_string())?;
    let layouts = ctx.bus.store().list_layouts().map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(widgets.len());
    for pkg in widgets {
        let state = ctx
            .bus
            .store()
            .get_widget_state(&pkg.manifest.id)
            .map_err(|e| e.to_string())?;
        let layout = layouts
            .iter()
            .find(|l| l.widget_id == pkg.manifest.id)
            .cloned();
        out.push(WidgetBundleDto {
            package: pkg,
            state,
            layout,
        });
    }
    Ok(out)
}

#[tauri::command]
fn save_widget_state(
    ctx: State<'_, AppContext>,
    widget_id: String,
    state: Value,
) -> Result<(), String> {
    ctx.bus
        .store()
        .save_widget_state(&widget_id, &state, EventBus::now_ms())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_layout(ctx: State<'_, AppContext>, item: CanvasLayoutItem) -> Result<(), String> {
    ctx.bus
        .store()
        .upsert_layout(&item)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn install_widget_package(
    ctx: State<'_, AppContext>,
    package: WidgetPackage,
) -> Result<(), String> {
    package.validate().map_err(|e| e.to_string())?;
    ctx.bus
        .store()
        .upsert_widget(&package, EventBus::now_ms())
        .map_err(|e| e.to_string())?;
    ctx.bus
        .schedule_widget_sources(&package)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn export_widget_package(ctx: State<'_, AppContext>, widget_id: String) -> Result<String, String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{widget_id}' not found"))?;
    let bytes = pkg.export_zip_bytes().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&ctx.export_dir).map_err(|e| e.to_string())?;
    let path = ctx.export_dir.join(format!("{widget_id}.pulsewidget"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn set_window_hidden(ctx: State<'_, AppContext>, hidden: bool) {
    ctx.bus.set_window_hidden(hidden);
}

#[tauri::command]
fn set_secret(ctx: State<'_, AppContext>, key: String, value: String) -> Result<(), String> {
    ctx.secrets
        .set_secret(&key, &value)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_secret(ctx: State<'_, AppContext>, key: String) -> Result<bool, String> {
    ctx.secrets.delete_secret(&key).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_secret_keys(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.secrets.list_secret_keys().map_err(|e| e.to_string())
}

#[tauri::command]
fn preview_widget_zip(bytes: Vec<u8>) -> Result<WidgetPackage, String> {
    WidgetPackage::import_zip_bytes(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn import_widget_zip(ctx: State<'_, AppContext>, bytes: Vec<u8>) -> Result<WidgetPackage, String> {
    let pkg = WidgetPackage::import_zip_bytes(&bytes).map_err(|e| e.to_string())?;
    ctx.bus
        .store()
        .upsert_widget(&pkg, EventBus::now_ms())
        .map_err(|e| e.to_string())?;
    ctx.bus
        .schedule_widget_sources(&pkg)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.updated",
        json!({ "widgetId": pkg.manifest.id }),
        "ui:import",
    );
    Ok(pkg)
}

#[tauri::command]
fn delete_widget(
    ctx: State<'_, AppContext>,
    widget_id: String,
    confirmed: bool,
) -> Result<bool, String> {
    if !confirmed {
        return Err("widget deletion requires explicit confirmation".into());
    }
    ctx.bus.stop_widget_sources(&widget_id);
    let deleted = ctx
        .bus
        .store()
        .delete_widget(&widget_id)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.deleted",
        json!({ "widgetId": widget_id }),
        "ui:delete",
    );
    Ok(deleted)
}

#[tauri::command]
fn acp_detect_agents() -> Vec<DetectedAcpAgent> {
    detect_available_agents()
}

#[tauri::command]
async fn acp_status(ctx: State<'_, AppContext>) -> Result<AcpStatusDto, String> {
    let guard = ctx.acp.lock().await;
    Ok(match guard.as_ref() {
        Some(sess) => AcpStatusDto {
            connected: true,
            command: Some(sess.command.clone()),
            session_id: Some(sess.session_id.clone()),
            mcp_url: ctx.runtime.mcp_url.clone(),
        },
        None => AcpStatusDto {
            connected: false,
            command: None,
            session_id: None,
            mcp_url: ctx.runtime.mcp_url.clone(),
        },
    })
}

#[tauri::command]
async fn acp_connect(
    app: tauri::AppHandle,
    ctx: State<'_, AppContext>,
    args: AcpConnectArgs,
) -> Result<AcpStatusDto, String> {
    let mut guard = ctx.acp.lock().await;
    if let Some(prev) = guard.take() {
        let _ = prev.client.shutdown().await;
    }

    let cwd = args.cwd.unwrap_or_else(|| {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .to_string_lossy()
            .to_string()
    });
    let config = AcpAgentConfig {
        command: args.command.clone(),
        args: args.args,
        cwd: cwd.clone(),
    };

    let mut client = AcpClient::spawn(&config).await.map_err(|e| e.to_string())?;
    let mut evt_rx = client.subscribe();
    let app_clone = app.clone();
    tokio::spawn(async move {
        while let Ok(evt) = evt_rx.recv().await {
            let _ = app_clone.emit("acp-event", evt);
        }
    });

    client.initialize().await.map_err(|e| e.to_string())?;
    let session_id = client
        .start_session(&cwd, &ctx.runtime.mcp_url, &ctx.runtime.token)
        .await
        .map_err(|e| e.to_string())?;

    *guard = Some(ActiveAcpSession {
        client,
        command: args.command.clone(),
        session_id: session_id.clone(),
        last_active: Instant::now(),
    });

    Ok(AcpStatusDto {
        connected: true,
        command: Some(args.command),
        session_id: Some(session_id),
        mcp_url: ctx.runtime.mcp_url.clone(),
    })
}

#[tauri::command]
async fn acp_prompt(ctx: State<'_, AppContext>, text: String) -> Result<Value, String> {
    let mut guard = ctx.acp.lock().await;
    let sess = guard
        .as_mut()
        .ok_or_else(|| "ACP agent is not connected".to_string())?;
    sess.last_active = Instant::now();
    sess.client.prompt(&text).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn acp_disconnect(ctx: State<'_, AppContext>) -> Result<(), String> {
    let mut guard = ctx.acp.lock().await;
    if let Some(prev) = guard.take() {
        let _ = prev.client.shutdown().await;
    }
    Ok(())
}

fn seed_default_widgets(bus: &EventBus) {
    let existing = bus.store().list_widgets().unwrap_or_default();
    if !existing.is_empty() {
        for pkg in existing {
            let _ = bus.schedule_widget_sources(&pkg);
        }
        return;
    }

    let radar_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.pulse-radar".into(),
            name: "Pulse Radar".into(),
            version: "0.1.0".into(),
            author: "pulse-hub".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 340, h: 200 },
            topics: vec!["system.pulse".into(), "ci.build".into()],
            sources: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
        },
        logic_js: Some(
            r#"export function onEvent(event, state) {
  const history = Array.isArray(state.history) ? state.history.slice(-24) : [];
  const val = typeof event.payload?.value === 'number' ? event.payload.value : 65;
  history.push(val);
  return {
    title: event.topic,
    value: val,
    status: event.payload?.status || 'ok',
    history,
    pulsePhase: 1.0,
    updatedAt: event.ts
  };
}"#
            .into(),
        ),
        view_js: r#"let phase = 0;
export function setup() {
  phase = 0;
}
export function render(ctx, state, dt, meta) {
  const { width, height, tokens } = meta;
  const c = tokens?.colors || {};
  const sp = tokens?.spacing || { md: 14 };
  const pad = sp.md || 14;
  const fontSans = tokens?.typography?.fontSans || 'system-ui, sans-serif';
  const fontMono = tokens?.typography?.fontMono || 'ui-monospace, monospace';

  const bg = state?.overrideBg || c.surface || '#13151a';
  const value = typeof state?.value === 'number' ? state.value : 42;
  const history = Array.isArray(state?.history) ? state.history : [28, 44, 39, 58, 51, 42];
  const isAlert = state?.status === 'error' || value >= 80;
  const accent = state?.overrideAccent || (isAlert ? (c.danger || '#fb7185') : (c.accent || '#7c8cf8'));
  const textPrimary = c.textPrimary || '#f3f4f6';
  const textMuted = c.textSecondary || '#9ca3af';
  const gridColor = c.border || 'rgba(255,255,255,0.08)';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  phase = Math.min(1, phase + dt * 0.0018);

  // Subtle horizontal reference grid
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  for (let i = 1; i <= 2; i++) {
    const gy = height - pad - ((height - 84) * i) / 3;
    ctx.beginPath();
    ctx.moveTo(pad, gy);
    ctx.lineTo(width - pad, gy);
    ctx.stroke();
  }

  // Smooth area fill + crisp line
  const plotLeft = pad;
  const plotRight = width - pad;
  const plotBottom = height - pad - 4;
  const plotHeight = Math.max(40, height - 88);
  const pts = history.map((v, i) => ({
    x: plotLeft + (i / Math.max(1, history.length - 1)) * (plotRight - plotLeft),
    y: plotBottom - (Math.min(100, Math.max(0, v)) / 100) * plotHeight,
  }));

  if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, plotBottom);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, plotBottom);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }

  // Pulse ring (stops automatically after 1 cycle to honor 0 FPS idle rule)
  if (phase < 1) {
    ctx.strokeStyle = accent;
    ctx.globalAlpha = (1 - phase) * 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(width - pad - 10, pad + 12, 5 + phase * 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = textMuted;
  ctx.font = '500 11px ' + fontMono;
  ctx.fillText(String(state?.title || 'system.pulse').toUpperCase(), pad, pad + 11);

  ctx.fillStyle = textPrimary;
  ctx.font = '700 26px ' + fontSans;
  ctx.fillText(String(value) + '%', pad, pad + 42);

  return phase < 1;
}"#
        .into(),
    };

    let status_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.service-metrics".into(),
            name: "Service Metrics".into(),
            version: "0.1.0".into(),
            author: "pulse-hub".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 300, h: 180 },
            topics: vec!["system.metrics".into()],
            sources: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
        },
        logic_js: Some(
            r#"export function onEvent(event, state) {
  return {
    title: event.payload?.service || 'Local Bus',
    badge: event.payload?.status || 'healthy',
    metrics: [
      { label: 'Topic', value: event.topic },
      { label: 'Latency', value: (event.payload?.latencyMs ?? 12) + 'ms' },
      { label: 'Events', value: String((state.count || 0) + 1) }
    ],
    count: (state.count || 0) + 1
  };
}"#
            .into(),
        ),
        view_js: r#"export function render() { return false; }"#.into(),
    };

    let now = EventBus::now_ms();
    if let Err(err) = bus.store().upsert_widget(&radar_pkg, now) {
        warn!(error = %err, "failed to seed radar widget");
    }
    if let Err(err) = bus.store().upsert_widget(&status_pkg, now) {
        warn!(error = %err, "failed to seed status widget");
    }
    let _ = bus.store().upsert_layout(&CanvasLayoutItem {
        widget_id: radar_pkg.manifest.id,
        x: 60.0,
        y: 80.0,
        w: 340,
        h: 200,
        visible: true,
        z_index: 1,
    });
    let _ = bus.store().upsert_layout(&CanvasLayoutItem {
        widget_id: status_pkg.manifest.id,
        x: 440.0,
        y: 80.0,
        w: 300,
        h: 180,
        visible: true,
        z_index: 2,
    });
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let data_dir = std::env::temp_dir().join("pulse-hub-data");
    let _ = std::fs::create_dir_all(&data_dir);
    let db_path = data_dir.join("pulse-hub.sqlite");
    let master_key_path = data_dir.join(".master.key");
    let export_dir = data_dir.join("exports");

    let store = StateStore::open_file(&db_path).expect("open sqlite store");
    let master_key = EncryptedSqliteSecretResolver::load_or_create_master_key(&master_key_path)
        .expect("load or create master key");
    let secrets = Arc::new(EncryptedSqliteSecretResolver::new(
        store.clone(),
        master_key,
    ));
    let proxy = NetworkProxy::new(secrets.clone()).expect("create network proxy");
    let bus = EventBus::new(store, proxy);
    seed_default_widgets(&bus);

    let token = Uuid::new_v4().to_string();
    let preferred_port: u16 = std::env::var("PULSE_HUB_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(4820);

    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let (listener, bound_addr) = rt
        .block_on(async {
            match bind_local_listener(preferred_port).await {
                Ok(pair) => Ok(pair),
                Err(_) => bind_local_listener(0).await,
            }
        })
        .expect("bind loopback server");

    let bus_router = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: token.clone(),
    });
    let mcp_router = build_mcp_router(McpServer::new(
        bus.clone(),
        export_dir.clone(),
        token.clone(),
    ));
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);
    let app_router = bus_router.merge(mcp_router).layer(cors);

    let base_url = format!("http://{bound_addr}");
    let ws_url = format!("ws://{bound_addr}/api/v1/ws?token={token}");
    let mcp_url = format!("http://{bound_addr}/mcp");
    info!(%base_url, %mcp_url, "Pulse Hub local Push + MCP server ready");

    let acp: Arc<AsyncMutex<Option<ActiveAcpSession>>> = Arc::new(AsyncMutex::new(None));
    let acp_reaper = acp.clone();

    std::thread::spawn(move || {
        rt.block_on(async move {
            // Reap idle ACP agent subprocesses after 10 minutes (0 MB idle guardrail)
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(60));
                loop {
                    ticker.tick().await;
                    let mut guard = acp_reaper.lock().await;
                    if let Some(sess) = guard.as_ref() {
                        if sess.last_active.elapsed() > Duration::from_secs(600) {
                            if let Some(old) = guard.take() {
                                info!(command = %old.command, "reaping idle ACP agent subprocess");
                                let _ = old.client.shutdown().await;
                            }
                        }
                    }
                }
            });

            if let Err(err) = axum::serve(listener, app_router).await {
                warn!(error = %err, "local axum server exited");
            }
        });
    });

    let ctx = AppContext {
        bus: bus.clone(),
        secrets,
        acp,
        runtime: RuntimeInfo {
            base_url,
            ws_url,
            mcp_url,
            token,
        },
        export_dir,
    };

    tauri::Builder::default()
        .manage(ctx)
        .on_window_event(move |window, event| match event {
            WindowEvent::Focused(focused) => {
                let state = window.state::<AppContext>();
                state.bus.set_window_hidden(!focused);
                let _ = window.emit("window-visibility-changed", focused);
            }
            WindowEvent::Destroyed => {
                let state = window.state::<AppContext>();
                state.bus.set_window_hidden(true);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            list_widgets_with_state,
            save_widget_state,
            save_layout,
            install_widget_package,
            export_widget_package,
            set_window_hidden,
            set_secret,
            delete_secret,
            list_secret_keys,
            preview_widget_zip,
            import_widget_zip,
            delete_widget,
            acp_detect_agents,
            acp_status,
            acp_connect,
            acp_prompt,
            acp_disconnect
        ])
        .run(tauri::generate_context!())
        .expect("error while running Pulse Hub");
}
