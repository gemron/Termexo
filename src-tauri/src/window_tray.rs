use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Webview, Window};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use crate::database::WorkspaceDatabase;

const TRAY_ID: &str = "termexo-background";
const SHOW_ID: &str = "termexo-tray-show";
const EXIT_ID: &str = "termexo-tray-exit";
const BEHAVIOR_KEY: &str = "window_close_behavior";
const CLOSE_EVENT: &str = "termexo:window-close-requested";

#[derive(Default)]
pub(crate) struct CloseState {
    prompt_open: AtomicBool,
    frontend_ready: AtomicBool,
    preview_dirty: AtomicBool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CloseBehavior {
    #[default]
    Ask,
    Background,
    Exit,
}

impl CloseBehavior {
    fn with_unsaved_edits(self, dirty: bool) -> Self {
        match self {
            Self::Exit if dirty => Self::Ask,
            other => other,
        }
    }

    fn load(database: &WorkspaceDatabase) -> Result<Self, String> {
        let value = database
            .read_app_setting(BEHAVIOR_KEY)
            .map_err(|error| error.to_string())?;
        Ok(match value.as_deref() {
            Some("background") => Self::Background,
            Some("exit") => Self::Exit,
            _ => Self::Ask,
        })
    }

    fn save(self, database: &WorkspaceDatabase) -> Result<(), String> {
        let value = match self {
            Self::Ask => "ask",
            Self::Background => "background",
            Self::Exit => "exit",
        };
        database
            .write_app_setting(BEHAVIOR_KEY, value)
            .map_err(|error| error.to_string())
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CloseChoice {
    Background,
    Exit,
    Cancel,
}

struct Labels {
    title: &'static str,
    explanation: &'static str,
    background: &'static str,
    exit: &'static str,
    cancel: &'static str,
    show: &'static str,
    tray_error: &'static str,
}

#[cfg(windows)]
fn prefers_chinese() -> bool {
    // SAFETY: this documented API reads the current user's Windows UI language without pointers.
    let language = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() };
    language & 0x03ff == 0x04
}

#[cfg(target_os = "macos")]
fn prefers_chinese() -> bool {
    use objc2_core_foundation::{CFArray, CFLocale, CFRetained, CFString};

    CFLocale::preferred_languages().is_some_and(|languages| {
        // SAFETY: CFLocaleCopyPreferredLanguages returns an array of CFString language IDs.
        let languages = unsafe { CFRetained::cast_unchecked::<CFArray<CFString>>(languages) };
        languages
            .get(0)
            .is_some_and(|language| language.to_string().starts_with("zh"))
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn prefers_chinese() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANGUAGE", "LANG"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|locale| !locale.is_empty())
        .is_some_and(|locale| locale.starts_with("zh"))
}

fn labels() -> Labels {
    if prefers_chinese() {
        Labels {
            title: "关闭 Termexo",
            explanation: "保留后台运行时，终端任务和后台服务会继续运行。可从系统托盘或任务栏恢复窗口。退出会停止这些进程。",
            background: "保留后台运行",
            exit: "退出",
            cancel: "取消",
            show: "打开 Termexo",
            tray_error: "无法将 Termexo 隐藏到系统托盘。",
        }
    } else {
        Labels {
            title: "Close Termexo",
            explanation: "Keep Termexo running to continue terminal tasks and background services. Reopen the window from the system tray, taskbar, or Dock. Exiting stops those processes.",
            background: "Keep running in background",
            exit: "Exit",
            cancel: "Cancel",
            show: "Open Termexo",
            tray_error: "Termexo could not be hidden to the system tray.",
        }
    }
}

/// The Linux plugin needs a session bus even on desktops without a tray host.
pub(crate) fn relaunch_supported() -> bool {
    #[cfg(target_os = "linux")]
    return gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).is_ok();
    #[cfg(not(target_os = "linux"))]
    true
}

pub(crate) fn request_close(window: &Window) {
    let app = window.app_handle();
    let behavior = CloseBehavior::load(&app.state::<WorkspaceDatabase>()).unwrap_or_else(|error| {
        tracing::warn!(%error, "could not load the Termexo close behavior");
        CloseBehavior::Ask
    });
    apply_close_behavior(window, behavior);
}

fn apply_close_behavior(window: &Window, behavior: CloseBehavior) {
    let app = window.app_handle();
    let state = app.state::<CloseState>();
    if state.prompt_open.load(Ordering::Acquire) {
        return;
    }
    match behavior.with_unsaved_edits(state.preview_dirty.load(Ordering::Acquire)) {
        CloseBehavior::Background => {
            if let Err(error) = hide_to_background(window) {
                report_background_error(window, &error);
            }
        }
        CloseBehavior::Exit => app.exit(0),
        CloseBehavior::Ask => {
            if state.prompt_open.swap(true, Ordering::AcqRel) {
                return;
            }
            if !state.frontend_ready.load(Ordering::Acquire)
                || window
                    .emit_to(tauri::EventTarget::webview_window("main"), CLOSE_EVENT, ())
                    .is_err()
            {
                show_native_prompt(window);
            }
        }
    }
}

pub(crate) fn reset_frontend_prompt(webview: &Webview) {
    if webview.label() == "main" {
        if let Some(state) = webview.try_state::<CloseState>() {
            state.preview_dirty.store(false, Ordering::Release);
            if state.frontend_ready.swap(false, Ordering::AcqRel) {
                state.prompt_open.store(false, Ordering::Release);
            }
        }
    }
}

fn main_app(window: &Window) -> Result<&AppHandle, String> {
    if window.label() != "main" {
        return Err("Only the main window can change the close behavior".into());
    }
    Ok(window.app_handle())
}

#[tauri::command]
pub(crate) fn init_window_close_prompt(window: Window) -> Result<CloseBehavior, String> {
    let app = main_app(&window)?;
    app.state::<CloseState>()
        .frontend_ready
        .store(true, Ordering::Release);
    CloseBehavior::load(&app.state::<WorkspaceDatabase>())
}

#[tauri::command]
pub(crate) fn set_preview_dirty(window: Window, dirty: bool) -> Result<(), String> {
    main_app(&window)?
        .state::<CloseState>()
        .preview_dirty
        .store(dirty, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub(crate) fn set_window_close_behavior(
    window: Window,
    behavior: CloseBehavior,
) -> Result<(), String> {
    let app = main_app(&window)?;
    behavior.save(&app.state::<WorkspaceDatabase>())
}

#[tauri::command]
pub(crate) fn resolve_window_close_prompt(
    window: Window,
    choice: CloseChoice,
    remember: bool,
) -> Result<(), String> {
    let app = main_app(&window)?;
    let state = app.state::<CloseState>();
    if !state.prompt_open.load(Ordering::Acquire) || !state.frontend_ready.load(Ordering::Acquire) {
        return Err("No close prompt is open".into());
    }
    match choice {
        CloseChoice::Background => {
            hide_to_background(&window)?;
            if remember {
                if let Err(error) =
                    CloseBehavior::Background.save(&app.state::<WorkspaceDatabase>())
                {
                    restore_window(app);
                    return Err(error);
                }
            }
        }
        CloseChoice::Exit if remember => {
            CloseBehavior::Exit.save(&app.state::<WorkspaceDatabase>())?
        }
        CloseChoice::Exit | CloseChoice::Cancel => {}
    }
    state.prompt_open.store(false, Ordering::Release);
    if matches!(choice, CloseChoice::Exit) {
        app.exit(0);
    }
    Ok(())
}

fn show_native_prompt(window: &Window) {
    let app = window.app_handle();
    let labels = labels();
    let owner = window.clone();
    let mut explanation = labels.explanation.to_owned();
    if app
        .state::<CloseState>()
        .preview_dirty
        .load(Ordering::Acquire)
    {
        explanation.push_str(if prefers_chinese() {
            "\n\n退出将丢失尚未保存的文件修改。"
        } else {
            "\n\nExiting will discard unsaved file edits."
        });
    }
    app.dialog()
        .message(explanation)
        .title(labels.title)
        .parent(window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            labels.background.into(),
            labels.exit.into(),
            labels.cancel.into(),
        ))
        .show_with_result(move |result| {
            let app = owner.app_handle().clone();
            if let Err(error) = app.run_on_main_thread(move || {
                let app = owner.app_handle();
                app.state::<CloseState>()
                    .prompt_open
                    .store(false, Ordering::Release);
                if let MessageDialogResult::Custom(choice) = result {
                    if choice == labels.exit {
                        app.exit(0);
                    } else if choice == labels.background {
                        if let Err(error) = hide_to_background(&owner) {
                            report_background_error(&owner, &error);
                        }
                    }
                }
            }) {
                app.state::<CloseState>()
                    .prompt_open
                    .store(false, Ordering::Release);
                tracing::warn!(%error, "could not apply the Termexo close choice");
            }
        });
}

fn report_background_error(window: &Window, error: &str) {
    tracing::warn!(%error, "could not keep Termexo running in the background");
    window
        .app_handle()
        .dialog()
        .message(labels().tray_error)
        .title("Termexo")
        .kind(MessageDialogKind::Error)
        .parent(window)
        .show(|_| {});
}

#[cfg(target_os = "linux")]
fn tray_available() -> bool {
    use gio::glib::variant::ToVariant;

    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    let supported = bus
        .call_sync(
            Some("org.kde.StatusNotifierWatcher"),
            "/StatusNotifierWatcher",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(
                &(
                    "org.kde.StatusNotifierWatcher",
                    "IsStatusNotifierHostRegistered",
                )
                    .to_variant(),
            ),
            None,
            gio::DBusCallFlags::NO_AUTO_START,
            250,
            gio::Cancellable::NONE,
        )
        .ok()
        .and_then(|reply| reply.get::<(gio::glib::Variant,)>())
        .and_then(|(property,)| property.get::<bool>())
        .unwrap_or(false);
    supported
        && [
            c"libayatana-appindicator3.so.1",
            c"libappindicator3.so.1",
            c"libayatana-appindicator3.so",
            c"libappindicator3.so",
        ]
        .iter()
        .any(|name| {
            // SAFETY: these are NUL-terminated names; every successful probe releases its handle.
            unsafe {
                let library = libc::dlopen(name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
                if library.is_null() {
                    return false;
                }
                libc::dlclose(library);
                true
            }
        })
}

#[cfg(not(target_os = "linux"))]
fn tray_available() -> bool {
    true
}

fn hide_to_background(window: &Window) -> Result<(), String> {
    // The floating widget has its own window and visibility preference.
    if ensure_tray(window.app_handle()) && window.hide().is_ok() {
        return Ok(());
    }
    // Keep a taskbar restore entry if a notification-area host is unavailable.
    window.minimize().map_err(|error| error.to_string())
}

pub(crate) fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        SHOW_ID => restore_window(app),
        EXIT_ID
            if app
                .state::<CloseState>()
                .preview_dirty
                .load(Ordering::Acquire) =>
        {
            restore_window(app);
            if let Some(main) = app.get_webview_window("main") {
                apply_close_behavior(&main.as_ref().window(), CloseBehavior::Ask);
            }
        }
        EXIT_ID => app.exit(0),
        _ => {}
    }
}

pub(crate) fn ensure_tray(app: &AppHandle) -> bool {
    if !tray_available() {
        return false;
    }
    if app.tray_by_id(TRAY_ID).is_some() {
        return true;
    }
    match create_tray(app, &labels()) {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, "could not create the Termexo system tray icon");
            false
        }
    }
}

fn create_tray(app: &AppHandle, labels: &Labels) -> Result<(), String> {
    let icon = app
        .default_window_icon()
        .ok_or("Termexo icon is unavailable")?;
    let show = MenuItem::with_id(app, SHOW_ID, labels.show, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let exit = MenuItem::with_id(app, EXIT_ID, labels.exit, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu = Menu::with_items(app, &[&show, &exit]).map_err(|error| error.to_string())?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon.clone())
        .tooltip("Termexo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore_window(tray.app_handle());
            }
        })
        .build(app)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

pub(crate) fn restore_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(error) = window.show() {
        tracing::warn!(%error, "could not restore Termexo from the system tray");
        return;
    }

    let _ = window.unminimize();
    let _ = window.set_focus();
}

#[cfg(target_os = "linux")]
pub(crate) fn refresh_tray(window: &Window) {
    let app = window.app_handle();
    if app.tray_by_id(TRAY_ID).is_none() {
        ensure_tray(app);
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn reopen_from_dock(app: &AppHandle) {
    if app.get_webview_window("main").is_some_and(|window| {
        window.is_visible().is_ok_and(|visible| !visible) || window.is_minimized().unwrap_or(false)
    }) {
        restore_window(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsaved_files_override_automatic_exit_but_keep_background_behavior() {
        use CloseBehavior::*;
        assert_eq!(Exit.with_unsaved_edits(true), Ask);
        assert_eq!(Ask.with_unsaved_edits(true), Ask);
        assert_eq!(Background.with_unsaved_edits(true), Background);
        assert_eq!(Exit.with_unsaved_edits(false), Exit);
    }

    #[test]
    fn close_behavior_defaults_to_asking_and_survives_reopening_the_database() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("termexo.db");
        let database = WorkspaceDatabase::open(path.clone()).unwrap();
        assert_eq!(CloseBehavior::load(&database).unwrap(), CloseBehavior::Ask);
        CloseBehavior::Background.save(&database).unwrap();
        drop(database);

        let database = WorkspaceDatabase::open(path).unwrap();
        assert_eq!(
            CloseBehavior::load(&database).unwrap(),
            CloseBehavior::Background
        );
        CloseBehavior::Exit.save(&database).unwrap();
        assert_eq!(CloseBehavior::load(&database).unwrap(), CloseBehavior::Exit);
        database.write_app_setting(BEHAVIOR_KEY, "unknown").unwrap();
        assert_eq!(CloseBehavior::load(&database).unwrap(), CloseBehavior::Ask);
    }
}
