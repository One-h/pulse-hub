use super::*;
use hub_contracts::desktop::normalize_hotkey_spec;
use hub_contracts::notifications::NotificationTriggerEvent;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[test]
fn toggle_action_handles_hidden_unfocused_and_always_on_top_states() {
    // Hidden in tray -> Show
    assert_eq!(
        decide_toggle_action(true, false, false, false, false),
        WindowToggleAction::Show
    );
    // Minimized -> Show
    assert_eq!(
        decide_toggle_action(false, true, true, false, false),
        WindowToggleAction::Show
    );
    // Visible behind other windows (unfocused, not pinned) -> Bring to front (Show)
    assert_eq!(
        decide_toggle_action(false, true, false, false, false),
        WindowToggleAction::Show
    );
    // Visible and focused -> Hide to tray
    assert_eq!(
        decide_toggle_action(false, true, false, true, false),
        WindowToggleAction::Hide
    );
    // Visible and already always-on-top even if unfocused -> Hide out of the way
    assert_eq!(
        decide_toggle_action(false, true, false, false, true),
        WindowToggleAction::Hide
    );
}

#[test]
fn focus_clears_stale_hidden_state_only_when_visible_and_unminimized() {
    assert!(should_clear_hidden_on_focus(true, true, false));
    assert!(!should_clear_hidden_on_focus(false, true, false));
    assert!(!should_clear_hidden_on_focus(true, false, false));
    assert!(!should_clear_hidden_on_focus(true, true, true));
}

#[test]
fn os_notification_dispatch_predicate_respects_enabled_flag() {
    use hub_contracts::notifications::OsNotificationAction;
    let base = NotificationTriggerEvent {
        history_id: "h1".into(),
        rule_id: "r1".into(),
        rule_name: "Rule".into(),
        topic: "system.pulse".into(),
        title: "CPU".into(),
        body: "95%".into(),
        os_notification: None,
        highlight_widget_id: None,
        summon_edge: None,
        payload_preview: None,
        is_test: false,
        fired_at: 1000,
    };
    assert!(!should_dispatch_os_notification(&base));
    let disabled = NotificationTriggerEvent {
        os_notification: Some(OsNotificationAction {
            enabled: false,
            title: "CPU".into(),
            body: "95%".into(),
        }),
        ..base.clone()
    };
    assert!(!should_dispatch_os_notification(&disabled));
    let enabled = NotificationTriggerEvent {
        os_notification: Some(OsNotificationAction {
            enabled: true,
            title: "CPU".into(),
            body: "95%".into(),
        }),
        ..base
    };
    assert!(should_dispatch_os_notification(&enabled));
}

#[test]
fn hotkey_recording_mode_pauses_resumes_idempotently_and_rolls_back_on_error() {
    let flag = AtomicBool::new(false);
    let unreg_calls = AtomicUsize::new(0);
    let restore_calls = AtomicUsize::new(0);

    // Entering recording mode pauses once
    let active = transition_hotkey_recording_mode(
        &flag,
        true,
        || {
            unreg_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        || {
            restore_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
    )
    .expect("enter recording mode");
    assert!(active);
    assert!(flag.load(Ordering::SeqCst));
    assert_eq!(unreg_calls.load(Ordering::SeqCst), 1);
    assert_eq!(restore_calls.load(Ordering::SeqCst), 0);

    // Repeated enter is idempotent
    let still_active = transition_hotkey_recording_mode(
        &flag,
        true,
        || {
            unreg_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        || {
            restore_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
    )
    .expect("idempotent enter");
    assert!(still_active);
    assert_eq!(unreg_calls.load(Ordering::SeqCst), 1);

    // Exiting recording mode restores once
    let inactive = transition_hotkey_recording_mode(
        &flag,
        false,
        || {
            unreg_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        || {
            restore_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
    )
    .expect("exit recording mode");
    assert!(!inactive);
    assert!(!flag.load(Ordering::SeqCst));
    assert_eq!(restore_calls.load(Ordering::SeqCst), 1);

    // Repeated exit is an idempotent no-op
    let still_inactive = transition_hotkey_recording_mode(
        &flag,
        false,
        || {
            unreg_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        || {
            restore_calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
    )
    .expect("idempotent exit");
    assert!(!still_inactive);
    assert_eq!(restore_calls.load(Ordering::SeqCst), 1);

    // Failure while unregistering rolls flag back to false
    let err = transition_hotkey_recording_mode(
        &flag,
        true,
        || Err("unregister failed".to_string()),
        || Ok(()),
    )
    .expect_err("unregister error should propagate");
    assert_eq!(err, "unregister failed");
    assert!(!flag.load(Ordering::SeqCst));
}

#[test]
fn normalized_hotkeys_parse_cleanly_in_tauri_global_shortcut() {
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::Shortcut;

    let samples = [
        "CommandOrControl+Shift+P",
        "Control+Alt+Space",
        "CommandOrControl+Control+K",
        "Super+Shift+K",
        "Alt+Backquote",
        "Alt+Minus",
        "Alt+Equal",
        "CommandOrControl+BracketLeft",
        "CommandOrControl+BracketRight",
        "Alt+Backslash",
        "Alt+Semicolon",
        "Alt+Quote",
        "CommandOrControl+Comma",
        "Alt+Period",
        "Alt+Slash",
        "CommandOrControl+Alt+ArrowLeft",
        "Alt+Tab",
        "CommandOrControl+Shift+Enter",
        "Alt+Backspace",
        "Alt+Delete",
        "Alt+Numpad0",
        "CommandOrControl+NumpadAdd",
        "F1",
        "F12",
        "Control+Shift+F24",
    ];

    for raw in samples {
        let normalized =
            normalize_hotkey_spec(raw).unwrap_or_else(|e| panic!("normalize {raw}: {e}"));
        Shortcut::from_str(&normalized)
            .unwrap_or_else(|e| panic!("tauri shortcut parse {normalized}: {e}"));
    }
}
