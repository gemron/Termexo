use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

const TRAY_ID: &str = "termexo-background";
const SHOW_ID: &str = "termexo-tray-show";
const EXIT_ID: &str = "termexo-tray-exit";

#[derive(Default)]
pub(crate) struct CloseState {
    prompt_open: AtomicBool,
    in_background: AtomicBool,
    restore_widget: AtomicBool,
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

pub(crate) fn request_close(window: &Window) {
    let app = window.app_handle();
    if app
        .state::<CloseState>()
        .prompt_open
        .swap(true, Ordering::AcqRel)
    {
        return;
    }

    let labels = labels();
    let owner = window.clone();
    app.dialog()
        .message(labels.explanation)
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
                        if let Err(error) = hide_to_tray(&owner, &labels) {
                            tracing::warn!(%error, "could not hide Termexo to the system tray");
                            app.dialog()
                                .message(labels.tray_error)
                                .title("Termexo")
                                .kind(MessageDialogKind::Error)
                                .parent(&owner)
                                .show(|_| {});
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

fn hide_to_tray(window: &Window, labels: &Labels) -> Result<(), String> {
    let app = window.app_handle();
    let result = if tray_available() {
        show_tray(app, labels)?;
        window.hide()
    } else {
        // The taskbar keeps a restore entry on desktops without a notification-area host.
        window.minimize()
    };
    if let Err(error) = result {
        drop(app.remove_tray_by_id(TRAY_ID));
        return Err(error.to_string());
    }

    let restore_widget = app
        .get_webview_window(crate::floating_widget::WINDOW_LABEL)
        .is_some_and(|widget| widget.is_visible().unwrap_or(false) && widget.hide().is_ok());
    let state = app.state::<CloseState>();
    state
        .restore_widget
        .store(restore_widget, Ordering::Release);
    state.in_background.store(true, Ordering::Release);
    Ok(())
}

pub(crate) fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        SHOW_ID => restore_window(app),
        EXIT_ID => app.exit(0),
        _ => {}
    }
}

fn show_tray(app: &AppHandle, labels: &Labels) -> Result<(), String> {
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

fn restore_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(error) = window.show() {
        tracing::warn!(%error, "could not restore Termexo from the system tray");
        return;
    }

    let _ = window.unminimize();
    let _ = window.set_focus();
    finish_restore(app);
}

fn finish_restore(app: &AppHandle) {
    let state = app.state::<CloseState>();
    if !state.in_background.swap(false, Ordering::AcqRel) {
        return;
    }
    if state.restore_widget.swap(false, Ordering::AcqRel) {
        if let Some(widget) = app.get_webview_window(crate::floating_widget::WINDOW_LABEL) {
            let _ = widget.show();
        }
    }
    drop(app.remove_tray_by_id(TRAY_ID));
}

#[cfg(target_os = "linux")]
pub(crate) fn restore_from_taskbar(window: &Window) {
    if window.is_visible().unwrap_or(false)
        && window.is_minimized().is_ok_and(|minimized| !minimized)
    {
        finish_restore(window.app_handle());
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn reopen_from_dock(app: &AppHandle) {
    if app
        .state::<CloseState>()
        .in_background
        .load(Ordering::Acquire)
    {
        restore_window(app);
    }
}
