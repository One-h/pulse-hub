#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod commands;
mod state;

use state::AppContext;
use tauri::{Emitter, Manager, WindowEvent};

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let ctx = bootstrap::init_app_context();

    tauri::Builder::default()
        .manage(ctx)
        .on_window_event(move |window, event| match event {
            WindowEvent::Focused(focused) => {
                // Unfocused != hidden: keep rendering on floating wall, only hint low-power FPS
                let _ = window.emit("window-focus-changed", focused);
            }
            WindowEvent::Destroyed => {
                let state = window.state::<AppContext>();
                state.bus.set_window_hidden(true);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_info,
            commands::list_canvases,
            commands::create_canvas,
            commands::rename_canvas,
            commands::delete_canvas,
            commands::remove_widget_from_canvas,
            commands::list_widgets_with_state,
            commands::save_widget_state,
            commands::save_layout,
            commands::install_widget_package,
            commands::export_widget_package,
            commands::set_window_hidden,
            commands::set_secret,
            commands::delete_secret,
            commands::list_secret_keys,
            commands::preview_widget_zip,
            commands::import_widget_zip,
            commands::delete_widget,
            commands::acp_detect_agents,
            commands::acp_status,
            commands::acp_connect,
            commands::acp_prompt,
            commands::acp_disconnect
        ])
        .run(tauri::generate_context!())
        .expect("error while running Pulse Hub");
}
