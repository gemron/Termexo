//! Always-on-top transparent floating desktop widget that hosts the 3D Termexo
//! helicopter logo and live agent activity / quota telemetry.
//!
//! Enabled by default and persisted in `WorkspaceDatabase` under `floating-widget.v1`
//! so users can toggle it on or off from the main window or dismiss it directly from
//! the floating HUD.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

use crate::database::WorkspaceDatabase;

pub const WINDOW_LABEL: &str = "floating-widget";
const SETTINGS_KEY: &str = "floating-widget.v1";
const SETTINGS_EVENT: &str = "floating-widget:settings";
const SNAPSHOT_EVENT: &str = "floating-widget:snapshot";
const FOCUS_TERMINAL_EVENT: &str = "floating-widget:focus-terminal";
const DISMISS_NOTICE_EVENT: &str = "floating-widget:dismiss-notice";
const REFRESH_QUOTA_EVENT: &str = "floating-widget:refresh-quota";

pub const COMPACT_WIDTH: f64 = 380.0;
pub const COMPACT_HEIGHT: f64 = 138.0;
pub const EXPANDED_WIDTH: f64 = 424.0;
pub const EXPANDED_HEIGHT: f64 = 578.0;
const EDGE_MARGIN_PX: i32 = 28;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct FloatingWidgetSettings {
    pub enabled: bool,
    pub x: Option<i32>,
    pub y: Option<i32>,
}

impl Default for FloatingWidgetSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            x: None,
            y: None,
        }
    }
}

#[derive(Default)]
pub struct FloatingWidgetState {
    snapshot: Mutex<Option<Value>>,
    expanded: Mutex<bool>,
    compact_anchor: Mutex<Option<(i32, i32)>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FocusTerminalPayload {
    workspace_id: Option<String>,
    terminal_id: Option<String>,
    action: Option<String>,
    notice_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DismissNoticePayload {
    notice_id: Option<String>,
    terminal_id: Option<String>,
    clear_all: bool,
}

#[derive(Debug, Clone, Copy)]
struct MonitorRect {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

fn load_settings(database: &WorkspaceDatabase) -> Result<FloatingWidgetSettings, String> {
    match database
        .read_app_setting(SETTINGS_KEY)
        .map_err(|error| error.to_string())?
    {
        Some(raw) => Ok(serde_json::from_str(&raw).unwrap_or_default()),
        None => Ok(FloatingWidgetSettings::default()),
    }
}

fn store_settings(
    database: &WorkspaceDatabase,
    settings: &FloatingWidgetSettings,
) -> Result<(), String> {
    let encoded = serde_json::to_string(settings).map_err(|error| error.to_string())?;
    database
        .write_app_setting(SETTINGS_KEY, &encoded)
        .map_err(|error| error.to_string())
}

fn clamp_position(pos: (i32, i32), size: (i32, i32), area: MonitorRect) -> (i32, i32) {
    let max_x = (area.left + area.width - size.0).max(area.left);
    let max_y = (area.top + area.height - size.1).max(area.top);
    (pos.0.clamp(area.left, max_x), pos.1.clamp(area.top, max_y))
}

fn default_position(size: (i32, i32), area: MonitorRect, scale_factor: f64) -> (i32, i32) {
    let margin = (EDGE_MARGIN_PX as f64 * scale_factor.max(1.0)).round() as i32;
    let x = area.left + area.width - size.0 - margin;
    let y = area.top + area.height - size.1 - margin;
    clamp_position((x, y), size, area)
}

fn expanded_position_from_compact(
    compact_pos: (i32, i32),
    compact_size: (i32, i32),
    expanded_size: (i32, i32),
    area: MonitorRect,
) -> (i32, i32) {
    // Expand leftward when docked in the right half and upward when docked in the lower half,
    // keeping the floating drone anchored neatly on-screen without colliding with taskbars.
    let center_x = compact_pos.0 + compact_size.0 / 2;
    let center_y = compact_pos.1 + compact_size.1 / 2;
    let area_mid_x = area.left + area.width / 2;
    let area_mid_y = area.top + area.height / 2;

    let x = if center_x >= area_mid_x {
        compact_pos.0 + compact_size.0 - expanded_size.0
    } else {
        compact_pos.0
    };
    let y = if center_y >= area_mid_y {
        compact_pos.1 + compact_size.1 - expanded_size.1
    } else {
        compact_pos.1
    };
    clamp_position((x, y), expanded_size, area)
}

fn monitor_work_area(window: &WebviewWindow) -> Option<(MonitorRect, f64)> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let work_area = monitor.work_area();
    let scale = monitor.scale_factor();
    Some((
        MonitorRect {
            left: work_area.position.x,
            top: work_area.position.y,
            width: work_area.size.width as i32,
            height: work_area.size.height as i32,
        },
        scale,
    ))
}

fn app_primary_work_area(app: &AppHandle) -> Option<(MonitorRect, f64)> {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let work_area = monitor.work_area();
    let scale = monitor.scale_factor();
    Some((
        MonitorRect {
            left: work_area.position.x,
            top: work_area.position.y,
            width: work_area.size.width as i32,
            height: work_area.size.height as i32,
        },
        scale,
    ))
}

fn ensure_floating_window(
    app: &AppHandle,
    settings: &FloatingWidgetSettings,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        let _ = existing.show();
        return Ok(());
    }

    let state = app.state::<FloatingWidgetState>();
    *state.expanded.lock().unwrap_or_else(|e| e.into_inner()) = false;

    let builder = WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        WebviewUrl::App("index.html?window=floating-widget".into()),
    )
    .title("Termexo Telemetry")
    .inner_size(COMPACT_WIDTH, COMPACT_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false);

    // Avoid stealing focus or flashing at (0,0) before we position it cleanly.
    let window = builder.build().map_err(|error| error.to_string())?;

    if let Some((area, scale)) = monitor_work_area(&window).or_else(|| app_primary_work_area(app)) {
        let phys_size = (
            (COMPACT_WIDTH * scale).round() as i32,
            (COMPACT_HEIGHT * scale).round() as i32,
        );
        let pos = match (settings.x, settings.y) {
            (Some(x), Some(y)) => clamp_position((x, y), phys_size, area),
            _ => default_position(phys_size, area, scale),
        };
        let _ = window.set_position(PhysicalPosition::new(pos.0, pos.1));
        *state.compact_anchor.lock().unwrap_or_else(|e| e.into_inner()) = Some(pos);
    }

    let _ = window.show();
    Ok(())
}

pub fn close_floating_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.destroy();
    }
    if let Some(state) = app.try_state::<FloatingWidgetState>() {
        *state.expanded.lock().unwrap_or_else(|e| e.into_inner()) = false;
    }
}

/// Spawns the floating widget on desktop startup whenever the persisted preference is enabled
/// (which defaults to `true`). Skipped under WebDriver automation so automated tests always
/// target the `main` window deterministically.
pub fn init_on_startup(app: &AppHandle) {
    if std::env::var_os("TAURI_WEBVIEW_AUTOMATION").is_some() {
        return;
    }
    let database = app.state::<WorkspaceDatabase>();
    let settings = match load_settings(&database) {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(%error, "无法读取悬浮窗设置，将使用默认配置");
            FloatingWidgetSettings::default()
        }
    };
    if !settings.enabled {
        return;
    }
    if let Err(error) = ensure_floating_window(app, &settings) {
        tracing::warn!(%error, "无法启动悬浮窗");
    }
}

/// Saves the floating window's compact position after the user drags it.
pub fn handle_floating_window_moved(app: &AppHandle, position: PhysicalPosition<i32>) {
    let Some(state) = app.try_state::<FloatingWidgetState>() else {
        return;
    };
    let expanded = *state.expanded.lock().unwrap_or_else(|e| e.into_inner());
    if expanded {
        return;
    }
    *state.compact_anchor.lock().unwrap_or_else(|e| e.into_inner()) = Some((position.x, position.y));
    let Some(database) = app.try_state::<WorkspaceDatabase>() else {
        return;
    };
    if let Ok(mut settings) = load_settings(&database) {
        if settings.x != Some(position.x) || settings.y != Some(position.y) {
            settings.x = Some(position.x);
            settings.y = Some(position.y);
            let _ = store_settings(&database, &settings);
        }
    }
}

#[tauri::command(async)]
pub fn read_floating_widget_settings(
    database: State<'_, WorkspaceDatabase>,
) -> Result<FloatingWidgetSettings, String> {
    load_settings(&database)
}

#[tauri::command(async)]
pub fn set_floating_widget_enabled(
    enabled: bool,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
) -> Result<FloatingWidgetSettings, String> {
    let mut settings = load_settings(&database)?;
    settings.enabled = enabled;
    store_settings(&database, &settings)?;

    if enabled {
        ensure_floating_window(&app, &settings)?;
    } else {
        close_floating_window(&app);
    }

    let _ = app.emit(SETTINGS_EVENT, &settings);
    Ok(settings)
}

#[tauri::command(async)]
pub fn resize_floating_widget(
    expanded: bool,
    app: AppHandle,
    state: State<'_, FloatingWidgetState>,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return Ok(());
    };

    let (area, scale) = monitor_work_area(&window)
        .or_else(|| app_primary_work_area(&app))
        .unwrap_or((
            MonitorRect {
                left: 0,
                top: 0,
                width: 1920,
                height: 1080,
            },
            1.0,
        ));

    let compact_phys = (
        (COMPACT_WIDTH * scale).round() as i32,
        (COMPACT_HEIGHT * scale).round() as i32,
    );
    let expanded_phys = (
        (EXPANDED_WIDTH * scale).round() as i32,
        (EXPANDED_HEIGHT * scale).round() as i32,
    );

    if expanded {
        let current = window
            .outer_position()
            .ok()
            .map(|p| (p.x, p.y))
            .or_else(|| *state.compact_anchor.lock().unwrap_or_else(|e| e.into_inner()))
            .unwrap_or_else(|| default_position(compact_phys, area, scale));
        *state.compact_anchor.lock().unwrap_or_else(|e| e.into_inner()) = Some(current);
        *state.expanded.lock().unwrap_or_else(|e| e.into_inner()) = true;

        let target_pos = expanded_position_from_compact(current, compact_phys, expanded_phys, area);
        window
            .set_size(LogicalSize::new(EXPANDED_WIDTH, EXPANDED_HEIGHT))
            .map_err(|error| error.to_string())?;
        let _ = window.set_position(PhysicalPosition::new(target_pos.0, target_pos.1));
    } else {
        let anchor = *state.compact_anchor.lock().unwrap_or_else(|e| e.into_inner());
        *state.expanded.lock().unwrap_or_else(|e| e.into_inner()) = false;
        window
            .set_size(LogicalSize::new(COMPACT_WIDTH, COMPACT_HEIGHT))
            .map_err(|error| error.to_string())?;
        if let Some(pos) = anchor {
            let clamped = clamp_position(pos, compact_phys, area);
            let _ = window.set_position(PhysicalPosition::new(clamped.0, clamped.1));
        }
    }

    Ok(())
}

#[tauri::command(async)]
pub fn publish_floating_widget_snapshot(
    snapshot: Value,
    app: AppHandle,
    state: State<'_, FloatingWidgetState>,
) -> Result<(), String> {
    *state.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = Some(snapshot.clone());
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.emit(SNAPSHOT_EVENT, &snapshot);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn read_floating_widget_snapshot(
    state: State<'_, FloatingWidgetState>,
) -> Result<Option<Value>, String> {
    Ok(state
        .snapshot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

#[tauri::command(async)]
pub fn focus_main_terminal(
    workspace_id: Option<String>,
    terminal_id: Option<String>,
    action: Option<String>,
    notice_id: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        let _ = main.emit(
            FOCUS_TERMINAL_EVENT,
            FocusTerminalPayload {
                workspace_id,
                terminal_id,
                action,
                notice_id,
            },
        );
    }
    Ok(())
}

#[tauri::command(async)]
pub fn dismiss_floating_widget_notice(
    notice_id: Option<String>,
    terminal_id: Option<String>,
    clear_all: bool,
    app: AppHandle,
) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit(
            DISMISS_NOTICE_EVENT,
            DismissNoticePayload {
                notice_id,
                terminal_id,
                clear_all,
            },
        );
    }
    Ok(())
}

#[tauri::command(async)]
pub fn request_floating_widget_quota_refresh(app: AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit(REFRESH_QUOTA_EVENT, ());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_to_enabled_and_round_trip_position() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let file = std::env::temp_dir().join(format!(
            "termexo-floating-widget-{}-{nonce}.db",
            std::process::id()
        ));
        let database = WorkspaceDatabase::open(file.clone()).unwrap();

        let initial = load_settings(&database).unwrap();
        assert!(initial.enabled);
        assert_eq!(initial.x, None);
        assert_eq!(initial.y, None);

        let updated = FloatingWidgetSettings {
            enabled: false,
            x: Some(1280),
            y: Some(740),
        };
        store_settings(&database, &updated).unwrap();
        assert_eq!(load_settings(&database).unwrap(), updated);

        drop(database);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn expanded_position_grows_inward_from_bottom_right_corner() {
        let area = MonitorRect {
            left: 0,
            top: 0,
            width: 1920,
            height: 1040,
        };
        let compact_size = (380, 138);
        let expanded_size = (424, 578);
        let compact_pos = default_position(compact_size, area, 1.0);
        assert_eq!(compact_pos, (1512, 874));

        let expanded_pos =
            expanded_position_from_compact(compact_pos, compact_size, expanded_size, area);
        assert_eq!(expanded_pos.0 + expanded_size.0, compact_pos.0 + compact_size.0);
        assert_eq!(expanded_pos.1 + expanded_size.1, compact_pos.1 + compact_size.1);
        assert!(expanded_pos.0 >= area.left);
        assert!(expanded_pos.1 >= area.top);
    }

    #[test]
    fn expanded_position_grows_down_and_right_from_top_left_corner() {
        let area = MonitorRect {
            left: 0,
            top: 0,
            width: 1920,
            height: 1040,
        };
        let expanded_pos =
            expanded_position_from_compact((24, 24), (292, 108), (372, 480), area);
        assert_eq!(expanded_pos, (24, 24));
    }
}
