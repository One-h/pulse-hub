use crate::os_notifications::OsNotificationPolicyState;
use crate::state::{AppContext, QuickCaptureRuntimeState, WindowPresentationState};
use crate::updater::AppUpdaterManager;
use agent_workspace::{
    build_hitl_router, build_mcp_router, AcpSessionPool, AcpSessionService, AnalyticsService,
    ArtifactService, DeliverService, GraphService, HitlCoordinator, HitlRouterState, McpConfig,
    McpServer, QuickCaptureService, RichService, SearchService, Services, WidgetAiActionService,
};
use core_bus::{
    bind_local_listener, build_bus_router_with_ws_sync, BusServerState,
    EncryptedSqliteSecretResolver, EventBus, NetworkProxy,
};
use hub_app::{
    AppPaths, CanvasService, CreateCanvasInput, InstallOptions, Origin, Placement, SecretService,
    SettingsService, SharedResolverService, WidgetService,
};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::{EdgeHotkeysStatus, HotkeyRuntimeStatus, RuntimeInfo};
use hub_store::StateStore;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};
use uuid::Uuid;
use widget_pkg::{WidgetManifest, WidgetPackage};

/// Resolve the standard per-user persistent AppData directory on macOS, Windows, and Linux.
pub fn resolve_app_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.pulsehub.desktop");
    }

    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("com.pulsehub.desktop");
    }

    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("pulse-hub");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("pulse-hub");
    }
    std::env::temp_dir().join("pulse-hub-data")
}

fn bundled_starter_widgets() -> Vec<(WidgetPackage, CanvasLayoutItem)> {
    let radar_manifest: WidgetManifest = serde_json::from_str(include_str!(
        "../../widgets/com.pulsehub.pulse-radar/manifest.json"
    ))
    .expect("valid bundled radar manifest");
    let radar_pkg = WidgetPackage {
        manifest: radar_manifest,
        logic_js: Some(include_str!("../../widgets/com.pulsehub.pulse-radar/logic.js").to_string()),
        view_js: include_str!("../../widgets/com.pulsehub.pulse-radar/view.js").to_string(),
        view_html: None,
    };

    let metrics_manifest: WidgetManifest = serde_json::from_str(include_str!(
        "../../widgets/com.pulsehub.service-metrics/manifest.json"
    ))
    .expect("valid bundled metrics manifest");
    let metrics_pkg = WidgetPackage {
        manifest: metrics_manifest,
        logic_js: Some(
            include_str!("../../widgets/com.pulsehub.service-metrics/logic.js").to_string(),
        ),
        view_js: include_str!("../../widgets/com.pulsehub.service-metrics/view.js").to_string(),
        view_html: None,
    };

    vec![
        (
            radar_pkg,
            CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "com.pulsehub.pulse-radar".into(),
                x: 60.0,
                y: 120.0,
                w: 340,
                h: 200,
                visible: true,
                z_index: 1,
                pinned: false,
            },
        ),
        (
            metrics_pkg,
            CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "com.pulsehub.service-metrics".into(),
                x: 440.0,
                y: 120.0,
                w: 300,
                h: 180,
                visible: true,
                z_index: 2,
                pinned: false,
            },
        ),
    ]
}

fn seed_or_schedule_widgets(widget_service: &WidgetService, canvas_service: &CanvasService) {
    let existing = widget_service.list().unwrap_or_default();
    if !existing.is_empty() {
        let _ = widget_service.schedule_installed_widgets();
        return;
    }

    for (pkg, layout) in bundled_starter_widgets() {
        let widget_id = pkg.manifest.id.clone();
        if let Err(err) = widget_service.install(
            pkg,
            InstallOptions {
                placement: Some(Placement::Exact(layout)),
                origin: Origin::BootstrapSeed,
            },
        ) {
            warn!(widget_id = %widget_id, error = %err, "failed to seed starter widget");
        }
    }

    // Seed a lightweight second canvas so tray quick-switch works out of the box
    if let Ok(canvases) = canvas_service.list() {
        if canvases.len() == 1
            && canvas_service
                .create(CreateCanvasInput {
                    id: Some("focus".into()),
                    name: "专注雷达".into(),
                    origin: Origin::BootstrapSeed,
                })
                .is_ok()
        {
            let _ = canvas_service.save_layout(CanvasLayoutItem {
                canvas_id: "focus".into(),
                widget_id: "com.pulsehub.pulse-radar".into(),
                x: 120.0,
                y: 96.0,
                w: 360,
                h: 220,
                visible: true,
                z_index: 1,
                pinned: false,
            });
        }
    }
}

pub fn init_app_context() -> AppContext {
    let data_dir = resolve_app_data_dir();
    let widgets_dir = data_dir.join("widgets");
    let export_dir = data_dir.join("exports");
    let artifacts_dir = data_dir.join("artifacts");
    let acp_attachments_dir = data_dir.join("acp-attachments");
    let _ = std::fs::create_dir_all(&widgets_dir);
    let _ = std::fs::create_dir_all(&export_dir);
    let _ = std::fs::create_dir_all(&artifacts_dir);
    let _ = std::fs::create_dir_all(&acp_attachments_dir);

    let db_path = data_dir.join("pulse-hub.sqlite");
    let master_key_path = data_dir.join(".master.key");

    let store = StateStore::open_file(&db_path).expect("open sqlite store");
    let master_key = EncryptedSqliteSecretResolver::load_or_create_master_key(&master_key_path)
        .expect("load or create master key");
    let secrets = Arc::new(EncryptedSqliteSecretResolver::new(
        store.clone(),
        master_key,
    ));
    let proxy = NetworkProxy::new(secrets.clone()).expect("create network proxy");
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let bus = EventBus::with_runtime_handle(store.clone(), proxy, rt.handle().clone());
    let app_paths = AppPaths {
        widgets_dir: widgets_dir.clone(),
        artifacts_dir: artifacts_dir.clone(),
        export_dir: export_dir.clone(),
        acp_attachments_dir: acp_attachments_dir.clone(),
    };
    let hitl = Arc::new(
        HitlCoordinator::new(store.clone(), bus.event_sender()).with_event_bus(bus.clone()),
    );
    let artifact_service = Arc::new(ArtifactService::new(
        store.clone(),
        bus.clone(),
        app_paths.clone(),
    ));
    let widget_service = Arc::new(
        WidgetService::new(store.clone(), bus.clone(), app_paths.clone())
            .with_lifecycle_hook(artifact_service.clone()),
    );
    let secret_service = Arc::new(SecretService::new(bus.clone(), secrets));
    let settings_service = Arc::new(
        SettingsService::new(store.clone(), bus.clone())
            .with_locale_detector(crate::desktop::detect_system_locale),
    );
    let shared_resolver_service =
        Arc::new(SharedResolverService::new(bus.clone(), app_paths.clone()));
    let search_service = Arc::new(SearchService::new(store.clone(), bus.clone()));
    let analytics_service = Arc::new(AnalyticsService::new(store.clone()));
    bus.set_analytics_provider(analytics_service.clone());

    let token = Uuid::new_v4().to_string();
    let preferred_port: u16 = std::env::var("PULSE_HUB_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(4820);

    let (listener, bound_addr) = rt
        .block_on(async {
            match bind_local_listener(preferred_port).await {
                Ok(pair) => Ok(pair),
                Err(_) => bind_local_listener(0).await,
            }
        })
        .expect("bind loopback server");

    let base_url = format!("http://{bound_addr}");
    let ws_url = format!("ws://{bound_addr}/api/v1/ws?token={token}");
    let mcp_url = format!("http://{bound_addr}/mcp");

    let ai_action_runs = Arc::new(tokio::sync::Mutex::new(HashMap::new()));
    let acp_pool = Arc::new(
        AcpSessionPool::new(store.clone(), bus.clone(), mcp_url.clone(), token.clone())
            .with_acp_attachments_dir(acp_attachments_dir.clone())
            .with_locale_detector(crate::desktop::detect_system_locale),
    );
    rt.block_on(async {
        acp_pool.hydrate_from_store().await;
    });
    bus.set_acp_route_deliverer(acp_pool.clone());
    bus.set_schedule_baseline_provider(artifact_service.clone());
    bus.start_schedule_scheduler();
    let canvas_service = Arc::new(
        CanvasService::new(store.clone(), bus.clone(), app_paths)
            .with_deletion_hook(acp_pool.clone()),
    );
    let acp_service = Arc::new(
        AcpSessionService::new(store.clone(), bus.clone(), acp_pool.clone())
            .with_artifact_service(artifact_service.clone())
            .with_acp_attachments_dir(acp_attachments_dir.clone())
            .with_widgets_dir(widgets_dir.clone()),
    );
    let graph_service = Arc::new(GraphService::new(
        store.clone(),
        bus.clone(),
        acp_pool.clone(),
    ));
    let rich_service = Arc::new(
        RichService::new(store.clone(), bus.clone(), widget_service.clone())
            .with_locale_detector(crate::desktop::detect_system_locale),
    );
    let deliver_service = Arc::new(
        DeliverService::new(
            store.clone(),
            widget_service.clone(),
            canvas_service.clone(),
            settings_service.clone(),
            graph_service.clone(),
            acp_pool.clone(),
        )
        .with_artifacts_dir(artifacts_dir.clone()),
    );
    let quick_capture_service = Arc::new(QuickCaptureService::new(
        canvas_service.clone(),
        settings_service.clone(),
        acp_service.clone(),
        deliver_service.clone(),
        acp_attachments_dir.clone(),
    ));
    let widget_ai_action_service = Arc::new(WidgetAiActionService::new(
        store,
        bus.clone(),
        ai_action_runs,
        mcp_url.clone(),
        token.clone(),
    ));

    let services = Services {
        widget: widget_service,
        canvas: canvas_service,
        secret: secret_service,
        settings: settings_service,
        shared_resolver: shared_resolver_service,
        artifact: artifact_service,
        deliver: deliver_service,
        graph: graph_service,
        rich: rich_service,
        search: search_service,
        analytics: analytics_service,
        widget_ai_action: widget_ai_action_service,
        acp_session: acp_service,
        quick_capture: quick_capture_service,
        hitl,
        acp_pool,
    };

    rt.block_on(async {
        seed_or_schedule_widgets(&services.widget, &services.canvas);
    });

    let hitl_ws = services.hitl.clone();
    let bus_router = build_bus_router_with_ws_sync(
        BusServerState {
            bus: bus.clone(),
            bearer_token: token.clone(),
        },
        Some(Arc::new(move || hitl_ws.initial_ws_sync_events())),
    );
    let hitl_router = build_hitl_router(HitlRouterState {
        hitl: services.hitl.clone(),
        bearer_token: token.clone(),
    });
    let mcp_router = build_mcp_router(McpServer::new(
        services.clone(),
        bus.clone(),
        McpConfig::new(export_dir.clone(), token.clone()),
    ));
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);
    let app_router = bus_router.merge(hitl_router).merge(mcp_router).layer(cors);

    info!(%base_url, %mcp_url, data_dir = %data_dir.display(), "Pulse Hub local Push + MCP server ready");
    let acp_resumer = services.acp_pool.clone();

    std::thread::spawn(move || {
        rt.block_on(async move {
            let server_handle = tokio::spawn(async move {
                if let Err(err) = axum::serve(listener, app_router).await {
                    warn!(error = %err, "local axum server exited");
                }
            });

            tokio::task::yield_now().await;
            tokio::spawn(async move {
                let resumed = acp_resumer.resume_interrupted_sessions().await;
                if resumed > 0 {
                    info!(resumed, "background ACP restart auto-resume completed");
                }
            });

            let _ = server_handle.await;
        });
    });

    let initial_settings = services
        .settings
        .load_desktop_settings()
        .unwrap_or_default();
    let hotkey_status = Arc::new(StdMutex::new(HotkeyRuntimeStatus {
        registered: false,
        shortcut: initial_settings.global_hotkey.clone(),
        error: None,
    }));
    let quick_capture_hotkey_status = Arc::new(StdMutex::new(HotkeyRuntimeStatus {
        registered: false,
        shortcut: initial_settings.quick_capture_hotkey.clone(),
        error: None,
    }));
    let edge_hotkey_statuses = Arc::new(StdMutex::new(EdgeHotkeysStatus {
        left: HotkeyRuntimeStatus {
            registered: false,
            shortcut: initial_settings.edge_summon.left.hotkey.clone(),
            error: None,
        },
        right: HotkeyRuntimeStatus {
            registered: false,
            shortcut: initial_settings.edge_summon.right.hotkey.clone(),
            error: None,
        },
        top: HotkeyRuntimeStatus {
            registered: false,
            shortcut: initial_settings.edge_summon.top.hotkey.clone(),
            error: None,
        },
        bottom: HotkeyRuntimeStatus {
            registered: false,
            shortcut: initial_settings.edge_summon.bottom.hotkey.clone(),
            error: None,
        },
    }));
    let presentation = Arc::new(StdMutex::new(WindowPresentationState::default()));

    AppContext {
        bus,
        services,
        runtime: RuntimeInfo {
            base_url,
            ws_url,
            mcp_url,
            token,
        },
        export_dir,
        quitting: Arc::new(AtomicBool::new(false)),
        window_focused: Arc::new(AtomicBool::new(true)),
        hotkey_recording_mode: Arc::new(AtomicBool::new(false)),
        hotkey_status,
        quick_capture_hotkey_status,
        edge_hotkey_statuses,
        presentation,
        quick_capture_state: Arc::new(StdMutex::new(QuickCaptureRuntimeState::default())),
        os_notification_policy: Arc::new(StdMutex::new(OsNotificationPolicyState::default())),
        updater: Arc::new(AppUpdaterManager::new(env!("CARGO_PKG_VERSION"), None)),
    }
}

#[cfg(test)]
mod tests {
    use super::bundled_starter_widgets;
    use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
    use hub_store::StateStore;
    use std::sync::Arc;
    use tokio::time::{timeout, Duration};
    use widget_pkg::{WidgetManifest, WidgetPackage};

    #[test]
    fn bundled_starter_widgets_pass_manifest_and_sandbox_validation() {
        let starters = bundled_starter_widgets();
        assert_eq!(starters.len(), 2);
        for (pkg, layout) in starters {
            pkg.validate().expect("valid bundled starter widget");
            assert!(layout.w > 0 && layout.h > 0);
        }
    }

    #[test]
    fn git_status_widget_schedules_from_non_tokio_thread_and_collects_real_git_status() {
        let manifest: WidgetManifest = serde_json::from_str(include_str!(
            "../../widgets/com.pulsehub.git-status/manifest.json"
        ))
        .expect("valid git-status manifest");
        let pkg = WidgetPackage {
            manifest,
            logic_js: Some(include_str!("../../widgets/com.pulsehub.git-status/logic.js").into()),
            view_js: include_str!("../../widgets/com.pulsehub.git-status/view.js").into(),
            view_html: None,
        };
        pkg.validate().expect("git-status package valid");

        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        let store = StateStore::open_in_memory().expect("in-memory sqlite");
        store
            .upsert_layout(&hub_contracts::canvas::CanvasLayoutItem {
                canvas_id: hub_contracts::canvas::DEFAULT_CANVAS_ID.into(),
                widget_id: pkg.manifest.id.clone(),
                x: 0.0,
                y: 0.0,
                w: 320,
                h: 180,
                visible: true,
                z_index: 1,
                pinned: false,
            })
            .expect("visible layout");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::with_runtime_handle(store, proxy, rt.handle().clone());
        let mut rx = bus.subscribe();

        let bus_thread = bus.clone();
        let pkg_thread = pkg.clone();
        std::thread::spawn(move || {
            assert!(
                tokio::runtime::Handle::try_current().is_err(),
                "test thread must simulate non-Tokio Tauri sync command thread"
            );
            bus_thread
                .schedule_widget_sources(&pkg_thread)
                .expect("schedule git-status outside Tokio");
        })
        .join()
        .expect("non-Tokio thread join without panic");

        let evt = rt
            .block_on(async { timeout(Duration::from_secs(5), rx.recv()).await })
            .expect("git-status event timeout")
            .expect("git-status event recv");
        assert_eq!(evt.topic, "dev.git");
        assert_eq!(evt.payload["exitCode"], 0);
        let stdout = evt.payload["stdout"].as_str().unwrap_or_default();
        assert!(
            stdout.starts_with("## "),
            "expected git porcelain branch header, got: {stdout}"
        );

        let samples = bus.inspect_topic("dev.git", 1);
        assert_eq!(samples.len(), 1);
        assert_eq!(samples[0].topic, "dev.git");

        bus.stop_widget_sources(&pkg.manifest.id);

        // Also verify exporting & re-importing as `.pulsewidget` ZIP schedules cleanly off-runtime
        let zip_bytes = pkg.export_zip_bytes().expect("export git-status zip");
        let bus_zip = bus.clone();
        std::thread::spawn(move || {
            let imported =
                WidgetPackage::import_zip_bytes(&zip_bytes).expect("import git-status zip");
            bus_zip
                .schedule_widget_sources(&imported)
                .expect("schedule imported zip sources outside Tokio");
        })
        .join()
        .expect("zip import non-Tokio thread join without panic");

        let zip_evt = rt
            .block_on(async { timeout(Duration::from_secs(5), rx.recv()).await })
            .expect("zip-imported git-status event timeout")
            .expect("zip-imported git-status event recv");
        assert_eq!(zip_evt.topic, "dev.git");
        assert_eq!(zip_evt.payload["exitCode"], 0);

        bus.stop_widget_sources(&pkg.manifest.id);
        rt.shutdown_background();
    }
}
