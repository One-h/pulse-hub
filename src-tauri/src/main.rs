#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(test)]
mod artifact_file_tests;
mod bootstrap;
mod commands;
mod desktop;
mod edge_geometry;
#[cfg(test)]
mod external_links_tests;
#[cfg(test)]
mod media_export_tests;
mod os_notifications;
mod platform;
mod state;
mod updater;
#[cfg(test)]
mod updater_fallback_tests;
#[cfg(test)]
mod updater_tests;

use state::AppContext;
use std::sync::atomic::Ordering;
#[cfg(target_os = "macos")]
use tauri::RunEvent;
use tauri::{Emitter, Manager, WindowEvent};

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let ctx = bootstrap::init_app_context();

    let app = tauri::Builder::default()
        .manage(ctx)
        .setup(|app| {
            let handle = app.handle().clone();
            let ctx = app.state::<AppContext>();
            let mut acp_rx = ctx.services.acp_pool.subscribe();
            let acp_handle = handle.clone();
            let _ = ctx.bus.spawn_source(async move {
                loop {
                    match acp_rx.recv().await {
                        Ok(evt) => {
                            let _ = acp_handle.emit("acp-event", &evt);
                            desktop::handle_acp_event_os_notification(&acp_handle, &evt);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
            let mut routing_rx = ctx.bus.notifications().subscribe_routing_updates();
            let _ = ctx.bus.spawn_source(async move {
                loop {
                    match routing_rx.recv().await {
                        Ok(entry) => {
                            let _ = handle.emit("acp-routing-updated", &entry);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
            desktop::setup_desktop(app)
        })
        .on_window_event(move |window, event| {
            let label = window.label();
            if label == hub_contracts::desktop::QUICK_CAPTURE_WINDOW_LABEL {
                match event {
                    WindowEvent::Focused(focused) => {
                        desktop::handle_quick_capture_focus_change(window.app_handle(), *focused);
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        let state = window.state::<AppContext>();
                        if !state.quitting.load(Ordering::SeqCst) {
                            api.prevent_close();
                            desktop::hide_quick_capture_window(window.app_handle(), true);
                        }
                    }
                    _ => {}
                }
                return;
            }
            if label != "main" {
                return;
            }
            match event {
                WindowEvent::Focused(focused) => {
                    desktop::handle_window_focus_change(window.app_handle(), *focused);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let state = window.state::<AppContext>();
                    let settings = desktop::load_or_default_settings(&state);
                    if settings.close_to_tray && !state.quitting.load(Ordering::SeqCst) {
                        api.prevent_close();
                        desktop::hide_main_window(window.app_handle());
                    }
                }
                WindowEvent::Destroyed => {
                    let state = window.state::<AppContext>();
                    state.window_focused.store(false, Ordering::SeqCst);
                    state.bus.set_window_hidden(true);
                }
                #[cfg(not(target_os = "macos"))]
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    desktop::handle_window_geometry_drift(window.app_handle());
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_info,
            commands::get_desktop_state,
            commands::update_desktop_settings,
            commands::set_hotkey_recording_mode,
            commands::toggle_window_visibility,
            commands::summon_edge,
            commands::resize_edge_drawer,
            commands::list_canvases,
            commands::create_canvas,
            commands::rename_canvas,
            commands::delete_canvas,
            commands::switch_canvas,
            commands::list_canvas_viewports,
            commands::save_canvas_viewport,
            commands::list_canvas_zones,
            commands::upsert_canvas_zone,
            commands::delete_canvas_zone,
            commands::remove_widget_from_canvas,
            commands::list_widgets_with_state,
            commands::search_workspace_content,
            commands::save_widget_state,
            commands::save_widget_config,
            commands::set_widget_ai_readable,
            commands::execute_widget_action,
            commands::save_layout,
            commands::place_card,
            commands::auto_layout_canvas,
            commands::gather_session_artifacts,
            commands::install_widget_package,
            commands::get_recent_topic_events,
            commands::export_widget_package,
            commands::save_exported_media_file,
            commands::reveal_exported_media_file,
            commands::set_window_hidden,
            commands::open_external_url,
            commands::get_storage_stats,
            commands::compact_tool_history,
            commands::set_secret,
            commands::delete_secret,
            commands::list_secret_keys,
            commands::list_shared_resolvers,
            commands::save_shared_resolver,
            commands::delete_shared_resolver,
            commands::reset_shared_resolver,
            commands::test_shared_resolver,
            commands::promote_widget_resolver_to_shared,
            commands::preview_widget_zip,
            commands::import_widget_zip,
            commands::widget_activate_artifact_live,
            commands::widget_set_artifact_feedback_enabled,
            commands::widget_pause_artifact_live,
            commands::widget_refresh_artifact_live,
            commands::widget_promote_artifact,
            commands::widget_archive_artifact,
            commands::widget_restore_artifact,
            commands::widget_list_archived_artifacts,
            commands::widget_clear_archived_artifacts,
            commands::reload_artifact_from_source,
            commands::sync_artifact_sources,
            commands::reveal_artifact_source_file,
            commands::export_artifact_file,
            commands::delete_widget,
            commands::acp_detect_agents,
            commands::acp_default_cwd,
            commands::acp_list_sessions,
            commands::acp_get_drawer_session,
            commands::acp_create_session,
            commands::acp_update_session_layout,
            commands::acp_update_session_config,
            commands::acp_prompt_session,
            commands::acp_send_session_prompt,
            commands::acp_remove_queued_prompt,
            commands::acp_run_queued_prompt,
            commands::acp_get_session_snapshot,
            commands::acp_get_session_timeline,
            commands::acp_get_session_timeline_page,
            commands::acp_cancel_session,
            commands::acp_respond_permission,
            commands::acp_disconnect_session,
            commands::acp_shutdown_all_hosts,
            commands::acp_reset_session,
            commands::acp_destroy_session,
            commands::acp_set_session_model,
            commands::acp_set_session_thought_level,
            commands::acp_set_session_permission_mode,
            commands::acp_sync_session_timeline,
            commands::acp_archive_session,
            commands::acp_archive_sessions_batch,
            commands::acp_restore_session,
            commands::acp_list_recent_cwds,
            commands::acp_remove_recent_cwd,
            commands::acp_pick_directory,
            commands::acp_pick_attachments,
            commands::acp_prepare_attachment_paths,
            commands::acp_save_inline_attachment,
            commands::acp_read_attachment_preview,
            commands::acp_status,
            commands::acp_connect,
            commands::acp_prompt,
            commands::acp_disconnect,
            commands::acp_take_auto_resume_notice,
            commands::acp_probe_engine_capabilities,
            commands::acp_get_observer_status,
            commands::artifact_graph_read,
            commands::artifact_graph_fork,
            commands::artifact_rich_history_meta,
            commands::artifact_rich_step_read,
            commands::artifact_series_counts,
            commands::artifact_series_history_read,
            commands::start_widget_ai_action,
            commands::cancel_widget_ai_action,
            commands::adopt_widget_ai_action,
            commands::list_bus_topics,
            commands::bus_send_test_push,
            commands::list_notification_rules,
            commands::save_notification_rule,
            commands::set_notification_rule_enabled,
            commands::delete_notification_rule,
            commands::test_fire_notification_rule,
            commands::get_notification_settings,
            commands::update_notification_settings,
            commands::get_os_notification_permission,
            commands::request_os_notification_permission,
            commands::send_test_os_notification,
            commands::list_notification_history,
            commands::mark_notification_history_read,
            commands::clear_notification_history,
            commands::list_acp_routing_history,
            commands::clear_acp_routing_history,
            commands::list_scheduled_triggers,
            commands::save_scheduled_trigger,
            commands::set_scheduled_trigger_enabled,
            commands::delete_scheduled_trigger,
            commands::test_fire_scheduled_trigger,
            commands::list_webhook_targets,
            commands::save_webhook_target,
            commands::set_webhook_target_enabled,
            commands::delete_webhook_target,
            commands::test_send_webhook_target,
            commands::list_webhook_deliveries,
            commands::clear_webhook_deliveries,
            commands::list_hitl_cards,
            commands::submit_hitl_response,
            commands::dismiss_hitl_present_card,
            commands::clear_completed_present_cards,
            commands::clear_all_present_cards,
            commands::get_app_update_state,
            commands::check_app_update,
            commands::download_and_install_app_update,
            commands::restart_to_apply_update,
            commands::skip_app_update_version,
            commands::quick_capture_summon,
            commands::quick_capture_hide,
            commands::quick_capture_get_context,
            commands::quick_capture_read_clipboard,
            commands::quick_capture_capture_screenshot,
            commands::quick_capture_dispatch,
            commands::quick_capture_save_note,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Pulse Hub");

    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = _event {
            desktop::summon_edge_with_options(_app_handle, None, false);
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use std::path::Path;

    #[test]
    fn tauri_bundle_icons_cover_windows_macos_and_linux_with_valid_formats() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf_raw =
            std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).expect("read tauri.conf");
        let conf: Value = serde_json::from_str(&conf_raw).expect("parse tauri.conf.json");
        let icons = conf
            .pointer("/bundle/icon")
            .and_then(Value::as_array)
            .expect("bundle.icon array");
        assert!(!icons.is_empty(), "bundle.icon must not be empty");

        let mut has_ico = false;
        let mut has_icns = false;
        let mut has_png = false;

        for entry in icons {
            let rel = entry.as_str().expect("icon path string");
            let full = manifest_dir.join(rel);
            assert!(full.is_file(), "missing declared icon {}", full.display());
            let bytes = std::fs::read(&full).expect("read icon file");

            if rel.ends_with(".ico") {
                has_ico = true;
                assert!(bytes.len() >= 22, "ico file too small: {rel}");
                assert_eq!(&bytes[0..4], &[0, 0, 1, 0], "invalid ICO header in {rel}");
                let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
                assert!(count >= 1, "ICO must contain at least one image: {rel}");
                assert!(
                    bytes.len() >= 6 + count * 16,
                    "truncated ICO directory in {rel}"
                );
                for idx in 0..count {
                    let base = 6 + idx * 16;
                    let size = u32::from_le_bytes([
                        bytes[base + 8],
                        bytes[base + 9],
                        bytes[base + 10],
                        bytes[base + 11],
                    ]) as usize;
                    let offset = u32::from_le_bytes([
                        bytes[base + 12],
                        bytes[base + 13],
                        bytes[base + 14],
                        bytes[base + 15],
                    ]) as usize;
                    assert!(
                        offset
                            .checked_add(size)
                            .is_some_and(|end| end <= bytes.len()),
                        "invalid ICO entry {idx} bounds in {rel}"
                    );
                }
            } else if rel.ends_with(".icns") {
                has_icns = true;
                assert!(bytes.starts_with(b"icns"), "invalid ICNS magic in {rel}");
            } else if rel.ends_with(".png") {
                has_png = true;
                // tauri-codegen requires 8-bit RGBA PNG (IHDR color type 6)
                assert!(
                    bytes.len() >= 26 && bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "invalid PNG signature in {rel}"
                );
                assert_eq!(
                    bytes[25], 6,
                    "PNG icon {rel} must use RGBA color type (6) for tauri-codegen"
                );
            }
        }

        assert!(
            has_ico,
            "bundle.icon must include a .ico icon for Windows builds"
        );
        assert!(
            has_icns,
            "bundle.icon must include a .icns icon for macOS builds"
        );
        assert!(
            has_png,
            "bundle.icon must include .png icons for Unix builds"
        );
    }

    #[test]
    fn tauri_capabilities_include_frameless_window_drag_and_controls() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let cap_raw = std::fs::read_to_string(manifest_dir.join("capabilities/default.json"))
            .expect("read capabilities/default.json");
        let cap: Value = serde_json::from_str(&cap_raw).expect("parse capabilities/default.json");
        let perms = cap
            .get("permissions")
            .and_then(Value::as_array)
            .expect("permissions array");
        let perm_set: std::collections::HashSet<&str> =
            perms.iter().filter_map(Value::as_str).collect();

        for required in [
            "core:default",
            "core:window:allow-start-dragging",
            "core:window:allow-minimize",
            "core:window:allow-toggle-maximize",
            "core:window:allow-hide",
            "core:window:allow-close",
        ] {
            assert!(
                perm_set.contains(required),
                "capabilities/default.json missing required permission: {required}"
            );
        }
    }

    #[test]
    fn tauri_production_bundle_and_csp_support_standalone_sandboxes() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf_raw =
            std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).expect("read tauri.conf");
        let conf: Value = serde_json::from_str(&conf_raw).expect("parse tauri.conf.json");

        assert_eq!(
            conf.pointer("/bundle/active").and_then(Value::as_bool),
            Some(true),
            "production bundling must be active"
        );
        assert_eq!(
            conf.pointer("/build/frontendDist").and_then(Value::as_str),
            Some("../dist")
        );

        let targets: std::collections::HashSet<&str> = conf
            .pointer("/bundle/targets")
            .and_then(Value::as_array)
            .expect("bundle.targets array")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for required_target in ["dmg", "app", "nsis", "msi"] {
            assert!(
                targets.contains(required_target),
                "bundle.targets missing {required_target}"
            );
        }

        let csp = conf
            .pointer("/app/security/csp")
            .and_then(Value::as_str)
            .expect("app.security.csp string");
        for required_directive in [
            "frame-src 'self'",
            "http://127.0.0.1:*",
            "ws://127.0.0.1:*",
            "worker-src 'self' blob:",
            "script-src 'self' blob: 'unsafe-inline' 'unsafe-eval'",
            "object-src 'none'",
        ] {
            assert!(
                csp.contains(required_directive),
                "production CSP missing required directive fragment: {required_directive}"
            );
        }
    }
}
