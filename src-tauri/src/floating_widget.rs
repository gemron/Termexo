//! Always-on-top transparent floating desktop widget that hosts the 3D Termexo
//! helicopter logo and live agent activity / quota telemetry.
//!
//! Supports three display modes — `compact` floating pod, `expanded` tabbed flight
//! deck, and `docked` mini edge pill (flush against the left or right monitor edge).
//! Enabled by default and persisted in `WorkspaceDatabase` under `floating-widget.v1`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, EventTarget, Manager, Monitor, PhysicalPosition, PhysicalSize, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::database::WorkspaceDatabase;

pub const WINDOW_LABEL: &str = "floating-widget";
const SETTINGS_KEY: &str = "floating-widget.v1";
const SETTINGS_EVENT: &str = "floating-widget:settings";
const SNAPSHOT_EVENT: &str = "floating-widget:snapshot";
const MODE_EVENT: &str = "floating-widget:mode";
const FOCUS_TERMINAL_EVENT: &str = "floating-widget:focus-terminal";
const DISMISS_NOTICE_EVENT: &str = "floating-widget:dismiss-notice";
const REFRESH_QUOTA_EVENT: &str = "floating-widget:refresh-quota";

// All logical dimensions are multiples of 4 so common Windows DPI scales (100%, 125%,
// 150%, 175%, 200%) map cleanly to exact integer physical pixels without 1px subpixel bleed,
// while leaving generous transparent margins so CSS shadows never clip against window edges.
pub const COMPACT_WIDTH: f64 = 380.0;
pub const COMPACT_HEIGHT: f64 = 140.0;
pub const EXPANDED_WIDTH: f64 = 424.0;
pub const EXPANDED_HEIGHT: f64 = 584.0;
pub const DOCKED_WIDTH: f64 = 76.0;
pub const DOCKED_HEIGHT: f64 = 136.0;

const EDGE_MARGIN_PX: i32 = 28;
const EDGE_SNAP_THRESHOLD_LOGICAL: f64 = 24.0;
const EDGE_UNDOCK_THRESHOLD_LOGICAL: f64 = 56.0;
const UNDOCK_INSET_LOGICAL: f64 = 36.0;
const MOVE_SETTLE_DELAY_MS: u64 = 240;
const DRAG_RELEASE_POLL_MS: u64 = 32;
const PROGRAMMATIC_MOVE_GRACE_MS: u64 = 350;
const PROGRAMMATIC_POS_TOLERANCE_PX: i32 = 3;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DockEdge {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WidgetDisplayMode {
    Compact,
    Expanded,
    Docked(DockEdge),
}

impl Default for WidgetDisplayMode {
    fn default() -> Self {
        Self::Compact
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FloatingWidgetModePayload {
    pub mode: &'static str,
    pub dock_edge: Option<DockEdge>,
}

impl From<WidgetDisplayMode> for FloatingWidgetModePayload {
    fn from(mode: WidgetDisplayMode) -> Self {
        match mode {
            WidgetDisplayMode::Compact => Self {
                mode: "compact",
                dock_edge: None,
            },
            WidgetDisplayMode::Expanded => Self {
                mode: "expanded",
                dock_edge: None,
            },
            WidgetDisplayMode::Docked(edge) => Self {
                mode: "docked",
                dock_edge: Some(edge),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct FloatingWidgetSettings {
    pub enabled: bool,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub dock_edge: Option<DockEdge>,
}

impl Default for FloatingWidgetSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            x: None,
            y: None,
            dock_edge: None,
        }
    }
}

#[derive(Default)]
pub struct FloatingWidgetState {
    snapshot: Mutex<Option<Value>>,
    mode: Mutex<WidgetDisplayMode>,
    /// Mode to return to when collapsing out of `Expanded` (either `Compact` or `Docked`).
    collapsed_mode: Mutex<WidgetDisplayMode>,
    compact_anchor: Mutex<Option<(i32, i32)>>,
    docked_anchor: Mutex<Option<(i32, i32)>>,
    move_seq: AtomicU64,
    programmatic_target: Mutex<Option<((i32, i32), Instant)>>,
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

fn persist_position_and_dock(app: &AppHandle, pos: (i32, i32), dock_edge: Option<DockEdge>) {
    let Some(database) = app.try_state::<WorkspaceDatabase>() else {
        return;
    };
    if let Ok(mut settings) = load_settings(&database) {
        if settings.x != Some(pos.0)
            || settings.y != Some(pos.1)
            || settings.dock_edge != dock_edge
        {
            settings.x = Some(pos.0);
            settings.y = Some(pos.1);
            settings.dock_edge = dock_edge;
            let _ = store_settings(&database, &settings);
        }
    }
}

fn scaled_size(logical: (f64, f64), scale: f64) -> (i32, i32) {
    let factor = scale.max(1.0);
    (
        (logical.0 * factor).round() as i32,
        (logical.1 * factor).round() as i32,
    )
}

fn logical_size_for(mode: WidgetDisplayMode) -> (f64, f64) {
    match mode {
        WidgetDisplayMode::Compact => (COMPACT_WIDTH, COMPACT_HEIGHT),
        WidgetDisplayMode::Expanded => (EXPANDED_WIDTH, EXPANDED_HEIGHT),
        WidgetDisplayMode::Docked(_) => (DOCKED_WIDTH, DOCKED_HEIGHT),
    }
}

fn widget_size_for(mode: WidgetDisplayMode, area: MonitorRect, scale: f64) -> (i32, i32) {
    let size = scaled_size(logical_size_for(mode), scale);
    (size.0.min(area.width.max(1)), size.1.min(area.height.max(1)))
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

fn detect_snap_edge(
    pos: (i32, i32),
    size: (i32, i32),
    area: MonitorRect,
    threshold_px: i32,
) -> Option<DockEdge> {
    if pos.0 <= area.left + threshold_px {
        Some(DockEdge::Left)
    } else if pos.0 + size.0 >= area.left + area.width - threshold_px {
        Some(DockEdge::Right)
    } else {
        None
    }
}

#[cfg(windows)]
fn primary_pointer_down() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

    unsafe {
        let button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        };
        GetAsyncKeyState(i32::from(button.0)) < 0
    }
}

#[cfg(not(windows))]
fn primary_pointer_down() -> bool {
    false
}

fn nearest_dock_edge(pos: (i32, i32), size: (i32, i32), area: MonitorRect) -> DockEdge {
    let center_x = pos.0 + size.0 / 2;
    let area_mid_x = area.left + area.width / 2;
    if center_x < area_mid_x {
        DockEdge::Left
    } else {
        DockEdge::Right
    }
}

fn docked_position(
    edge: DockEdge,
    anchor_center_y: i32,
    docked_size: (i32, i32),
    area: MonitorRect,
) -> (i32, i32) {
    let x = match edge {
        DockEdge::Left => area.left,
        DockEdge::Right => area.left + area.width - docked_size.0,
    };
    let y = anchor_center_y - docked_size.1 / 2;
    clamp_position((x, y), docked_size, area)
}

fn undocked_compact_position(
    docked_pos: (i32, i32),
    edge: DockEdge,
    docked_size: (i32, i32),
    compact_size: (i32, i32),
    area: MonitorRect,
    scale_factor: f64,
) -> (i32, i32) {
    let inset = (UNDOCK_INSET_LOGICAL * scale_factor.max(1.0)).round() as i32;
    let x = match edge {
        DockEdge::Left => area.left + inset,
        DockEdge::Right => area.left + area.width - compact_size.0 - inset,
    };
    let y = docked_pos.1 + docked_size.1 / 2 - compact_size.1 / 2;
    clamp_position((x, y), compact_size, area)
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
    Some(geometry_for_monitor(monitor))
}

fn geometry_for_monitor(monitor: Monitor) -> (MonitorRect, f64) {
    let work_area = monitor.work_area();
    (
        MonitorRect {
            left: work_area.position.x,
            top: work_area.position.y,
            width: work_area.size.width as i32,
            height: work_area.size.height as i32,
        },
        monitor.scale_factor(),
    )
}

fn app_primary_work_area(app: &AppHandle) -> Option<(MonitorRect, f64)> {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    Some(geometry_for_monitor(monitor))
}

fn fallback_work_area(window: &WebviewWindow, app: &AppHandle) -> (MonitorRect, f64) {
    monitor_work_area(window)
        .or_else(|| app_primary_work_area(app))
        .unwrap_or((
            MonitorRect {
                left: 0,
                top: 0,
                width: 1920,
                height: 1080,
            },
            1.0,
        ))
}

fn apply_programmatic_geometry(
    window: &WebviewWindow,
    state: &FloatingWidgetState,
    size: (i32, i32),
    target_pos: (i32, i32),
) -> Result<(), String> {
    let previous_size = window.inner_size().map_err(|error| error.to_string())?;
    let previous_pos = window.outer_position().map_err(|error| error.to_string())?;
    mark_programmatic_move(state, target_pos);
    let size = PhysicalSize::new(size.0 as u32, size.1 as u32);
    let position = PhysicalPosition::new(target_pos.0, target_pos.1);
    let apply = (|| -> Result<(), String> {
        window.set_size(size).map_err(|error| error.to_string())?;
        window.set_position(position).map_err(|error| error.to_string())?;
        #[cfg(windows)]
        {
            let matches = || -> Result<bool, String> {
                let actual = window.outer_position().map_err(|error| error.to_string())?;
                let actual_size = window.inner_size().map_err(|error| error.to_string())?;
                Ok(actual_size.width.abs_diff(size.width) <= 1
                    && actual_size.height.abs_diff(size.height) <= 1
                    && positions_match((actual.x, actual.y), target_pos))
            };
            // A per-monitor DPI change can override the first resize during the move.
            if !matches()? {
                window.set_position(position).map_err(|error| error.to_string())?;
                window.set_size(size).map_err(|error| error.to_string())?;
                if !matches()? {
                    return Err("悬浮窗未能应用目标尺寸或位置".into());
                }
            }
        }
        Ok(())
    })();
    if apply.is_err() {
        mark_programmatic_move(state, (previous_pos.x, previous_pos.y));
        let _ = window.set_position(previous_pos);
        let _ = window.set_size(previous_size);
    }
    apply
}

fn mark_programmatic_move(state: &FloatingWidgetState, position: (i32, i32)) {
    state.move_seq.fetch_add(1, Ordering::AcqRel);
    *state
        .programmatic_target
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some((
        position,
        Instant::now() + Duration::from_millis(PROGRAMMATIC_MOVE_GRACE_MS),
    ));
}

fn positions_match(position: (i32, i32), target: (i32, i32)) -> bool {
    position.0.abs_diff(target.0) <= PROGRAMMATIC_POS_TOLERANCE_PX as u32
        && position.1.abs_diff(target.1) <= PROGRAMMATIC_POS_TOLERANCE_PX as u32
}

fn emit_mode(window: &WebviewWindow, mode: WidgetDisplayMode) {
    let payload = FloatingWidgetModePayload::from(mode);
    let _ = window.emit_to(EventTarget::webview_window(WINDOW_LABEL), MODE_EVENT, payload);
}

/// Suppresses Windows 10/11 DWM border hairlines, forced corner rounding, and 3D window-edge
/// chrome on the borderless transparent overlay window.
///
/// `tao` retains `WS_CAPTION` and `WS_EX_WINDOWEDGE` on undecorated windows, which causes
/// Windows 11 DWM (especially with accent borders or fractional DPI scaling) to paint a faint
/// 1px line along the outer transparent bounds unless explicitly cleared.
#[cfg(windows)]
fn configure_transparent_overlay_window(window: &WebviewWindow) {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWCP_DONOTROUND, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_CLIENTEDGE, WS_EX_STATICEDGE,
        WS_EX_WINDOWEDGE,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    unsafe {
        let border_color = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &border_color as *const u32 as *const c_void,
            size_of::<u32>() as u32,
        );

        let corner_pref = DWMWCP_DONOTROUND.0 as u32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner_pref as *const u32 as *const c_void,
            size_of::<u32>() as u32,
        );

        let current_ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let edge_mask = WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0 | WS_EX_STATICEDGE.0;
        let cleaned_ex = current_ex & !edge_mask;
        if cleaned_ex != current_ex {
            SetWindowLongW(hwnd, GWL_EXSTYLE, cleaned_ex as i32);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

#[cfg(not(windows))]
fn configure_transparent_overlay_window(_window: &WebviewWindow) {}

fn ensure_floating_window(
    app: &AppHandle,
    settings: &FloatingWidgetSettings,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        configure_transparent_overlay_window(&existing);
        let _ = existing.show();
        return Ok(());
    }

    let initial_mode = match settings.dock_edge {
        Some(edge) => WidgetDisplayMode::Docked(edge),
        None => WidgetDisplayMode::Compact,
    };
    let initial_logical = logical_size_for(initial_mode);

    let state = app.state::<FloatingWidgetState>();
    *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = initial_mode;
    *state
        .collapsed_mode
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = initial_mode;

    let url = match initial_mode {
        WidgetDisplayMode::Docked(DockEdge::Left) => "index.html?window=floating-widget&docked=left",
        WidgetDisplayMode::Docked(DockEdge::Right) => "index.html?window=floating-widget&docked=right",
        _ => "index.html?window=floating-widget",
    };
    let builder = WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App(url.into()))
    .title("Termexo Telemetry")
    .inner_size(initial_logical.0, initial_logical.1)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .background_color(Color(0, 0, 0, 0))
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false);

    // Avoid stealing focus or flashing at (0,0) before we position it cleanly.
    let window = builder.build().map_err(|error| error.to_string())?;
    crate::webview::install_crash_recovery(&window);
    configure_transparent_overlay_window(&window);

    let saved_monitor = settings.x.zip(settings.y).and_then(|(x, y)| {
        window.monitor_from_point(f64::from(x), f64::from(y)).ok().flatten()
    });
    if let Some((area, scale)) = saved_monitor
        .map(geometry_for_monitor)
        .or_else(|| app_primary_work_area(app))
        .or_else(|| monitor_work_area(&window))
    {
        let phys_size = widget_size_for(initial_mode, area, scale);
        let pos = match initial_mode {
            WidgetDisplayMode::Docked(edge) => {
                let anchor_center_y = settings
                    .y
                    .map(|y| y + phys_size.1 / 2)
                    .unwrap_or_else(|| area.top + area.height - phys_size.1 - EDGE_MARGIN_PX);
                docked_position(edge, anchor_center_y, phys_size, area)
            }
            _ => match (settings.x, settings.y) {
                (Some(x), Some(y)) => clamp_position((x, y), phys_size, area),
                _ => default_position(phys_size, area, scale),
            },
        };
        if let Err(error) = apply_programmatic_geometry(&window, &state, phys_size, pos) {
            tracing::warn!(%error, "无法还原悬浮窗位置");
        }
        match initial_mode {
            WidgetDisplayMode::Docked(_) => {
                *state
                    .docked_anchor
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(pos);
            }
            _ => {
                *state
                    .compact_anchor
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(pos);
            }
        }
    }

    let _ = window.show();
    configure_transparent_overlay_window(&window);
    emit_mode(&window, initial_mode);
    Ok(())
}

pub fn close_floating_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.destroy();
    }
    if let Some(state) = app.try_state::<FloatingWidgetState>() {
        state.move_seq.fetch_add(1, Ordering::AcqRel);
        *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = WidgetDisplayMode::Compact;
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

/// Tracks drags of the floating window, auto-docking when released near a screen edge and
/// auto-undocking when a docked pill is pulled back toward the center.
pub fn handle_floating_window_moved(app: &AppHandle, position: PhysicalPosition<i32>) {
    let Some(state) = app.try_state::<FloatingWidgetState>() else {
        return;
    };

    // Ignore the immediate OS move event echoed by our own `set_position` / `set_size` calls.
    {
        let mut guard = state
            .programmatic_target
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((target, expires_at)) = *guard {
            if Instant::now() <= expires_at && positions_match((position.x, position.y), target) {
                return;
            }
            if Instant::now() > expires_at {
                *guard = None;
            }
        }
    }

    if *state.mode.lock().unwrap_or_else(|e| e.into_inner()) == WidgetDisplayMode::Expanded {
        return;
    }

    let seq = state.move_seq.fetch_add(1, Ordering::AcqRel) + 1;
    schedule_drag_settle(app, seq);
}

fn schedule_drag_settle(app: &AppHandle, seq: u64) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(MOVE_SETTLE_DELAY_MS)).await;
        let state = app_handle.state::<FloatingWidgetState>();
        while state.move_seq.load(Ordering::Acquire) == seq {
            if !primary_pointer_down() {
                let ui_app = app_handle.clone();
                let _ = app_handle.run_on_main_thread(move || {
                    settle_floating_window_after_drag(&ui_app, seq);
                });
                return;
            }
            tokio::time::sleep(Duration::from_millis(DRAG_RELEASE_POLL_MS)).await;
        }
    });
}

fn settle_floating_window_after_drag(app: &AppHandle, expected_seq: u64) {
    let state = app.state::<FloatingWidgetState>();
    if state.move_seq.load(Ordering::Acquire) != expected_seq {
        return;
    }
    if primary_pointer_down() {
        schedule_drag_settle(app, expected_seq);
        return;
    }
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let (Ok(outer), Ok(outer_size), Ok(inner_size)) = (
        window.outer_position(),
        window.outer_size(),
        window.inner_size(),
    ) else {
        return;
    };
    let pos = (outer.x, outer.y);
    let (area, scale) = fallback_work_area(&window, app);
    let current_mode = *state.mode.lock().unwrap_or_else(|e| e.into_inner());
    let Some((next_mode, target)) = geometry_after_drag(
        current_mode,
        pos,
        (outer_size.width as i32, outer_size.height as i32),
        area,
        scale,
    ) else {
        return;
    };
    let size = widget_size_for(next_mode, area, scale);
    if pos != target || (inner_size.width as i32, inner_size.height as i32) != size {
        if let Err(error) = apply_programmatic_geometry(&window, &state, size, target) {
            tracing::warn!(%error, "无法应用悬浮窗贴边位置");
            return;
        }
    }
    remember_collapsed_position(app, &state, next_mode, target);
    if next_mode != current_mode {
        *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = next_mode;
        emit_mode(&window, next_mode);
    }
}

fn geometry_after_drag(
    current_mode: WidgetDisplayMode,
    pos: (i32, i32),
    actual_size: (i32, i32),
    area: MonitorRect,
    scale: f64,
) -> Option<(WidgetDisplayMode, (i32, i32))> {
    let threshold = match current_mode {
        WidgetDisplayMode::Compact => EDGE_SNAP_THRESHOLD_LOGICAL,
        WidgetDisplayMode::Docked(_) => EDGE_UNDOCK_THRESHOLD_LOGICAL,
        WidgetDisplayMode::Expanded => return None,
    };
    let center_y = pos.1 + actual_size.1 / 2;
    if let Some(edge) = detect_snap_edge(
        pos,
        actual_size,
        area,
        (threshold * scale.max(1.0)).round() as i32,
    ) {
        let mode = WidgetDisplayMode::Docked(edge);
        let size = widget_size_for(mode, area, scale);
        return Some((mode, docked_position(edge, center_y, size, area)));
    }

    let size = widget_size_for(WidgetDisplayMode::Compact, area, scale);
    let mut area = area;
    let desired = if matches!(current_mode, WidgetDisplayMode::Docked(_)) {
        let inset = (UNDOCK_INSET_LOGICAL * scale.max(1.0)).round() as i32;
        if area.width >= size.0 + inset * 2 {
            area.left += inset;
            area.width -= inset * 2;
        }
        (pos.0 + actual_size.0 / 2 - size.0 / 2, center_y - size.1 / 2)
    } else {
        pos
    };
    Some((WidgetDisplayMode::Compact, clamp_position(desired, size, area)))
}

fn remember_collapsed_position(
    app: &AppHandle,
    state: &FloatingWidgetState,
    mode: WidgetDisplayMode,
    pos: (i32, i32),
) {
    let (anchor, edge) = match mode {
        WidgetDisplayMode::Compact => (&state.compact_anchor, None),
        WidgetDisplayMode::Docked(edge) => (&state.docked_anchor, Some(edge)),
        WidgetDisplayMode::Expanded => return,
    };
    *anchor.lock().unwrap_or_else(|e| e.into_inner()) = Some(pos);
    *state.collapsed_mode.lock().unwrap_or_else(|e| e.into_inner()) = mode;
    persist_position_and_dock(app, pos, edge);
}

fn transition_widget_mode(
    target_mode: WidgetDisplayMode,
    app: &AppHandle,
    state: &FloatingWidgetState,
) -> Result<FloatingWidgetModePayload, String> {
    let window = app.get_webview_window(WINDOW_LABEL).ok_or("悬浮窗已关闭")?;
    let current_mode = *state.mode.lock().unwrap_or_else(|e| e.into_inner());
    let (area, scale) = fallback_work_area(&window, app);
    let compact_phys = widget_size_for(WidgetDisplayMode::Compact, area, scale);
    let docked_phys = widget_size_for(WidgetDisplayMode::Docked(DockEdge::Right), area, scale);
    let target_size = widget_size_for(target_mode, area, scale);
    let current_size = window
        .outer_size()
        .map(|size| (size.width as i32, size.height as i32))
        .map_err(|error| error.to_string())?;
    let current_pos = window
        .outer_position()
        .map(|position| (position.x, position.y))
        .map_err(|error| error.to_string())?;
    let target_pos = match target_mode {
        WidgetDisplayMode::Expanded =>
            expanded_position_from_compact(current_pos, current_size, target_size, area),
        WidgetDisplayMode::Docked(edge) => {
            let center_y = if current_mode == WidgetDisplayMode::Expanded {
                let collapsed = *state.collapsed_mode.lock().unwrap_or_else(|e| e.into_inner());
                match collapsed {
                    WidgetDisplayMode::Docked(_) => state
                        .docked_anchor
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .map(|pos| pos.1 + docked_phys.1 / 2),
                    _ => state
                        .compact_anchor
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .map(|pos| pos.1 + compact_phys.1 / 2),
                }
                .unwrap_or(current_pos.1 + current_size.1 / 2)
            } else {
                current_pos.1 + current_size.1 / 2
            };
            docked_position(edge, center_y, target_size, area)
        }
        WidgetDisplayMode::Compact => match current_mode {
            WidgetDisplayMode::Docked(edge) => {
                undocked_compact_position(current_pos, edge, current_size, target_size, area, scale)
            }
            WidgetDisplayMode::Expanded => state
                .compact_anchor
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .map(|pos| clamp_position(pos, target_size, area))
                .unwrap_or_else(|| default_position(target_size, area, scale)),
            WidgetDisplayMode::Compact => clamp_position(current_pos, target_size, area),
        },
    };

    apply_programmatic_geometry(&window, state, target_size, target_pos)?;
    *state.mode.lock().unwrap_or_else(|e| e.into_inner()) = target_mode;
    if target_mode == WidgetDisplayMode::Expanded {
        if current_mode != WidgetDisplayMode::Expanded {
            remember_collapsed_position(app, state, current_mode, current_pos);
        }
    } else {
        remember_collapsed_position(app, state, target_mode, target_pos);
    }
    emit_mode(&window, target_mode);
    Ok(FloatingWidgetModePayload::from(target_mode))
}

async fn on_widget_main_thread<T: Send + 'static>(
    app: AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (reply, result) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = reply.send(action(&handle));
    })
    .map_err(|error| error.to_string())?;
    result.await.map_err(|error| error.to_string())?
}

#[tauri::command(async)]
pub fn read_floating_widget_settings(
    database: State<'_, WorkspaceDatabase>,
) -> Result<FloatingWidgetSettings, String> {
    load_settings(&database)
}

#[tauri::command(async)]
pub fn read_floating_widget_mode(
    state: State<'_, FloatingWidgetState>,
) -> Result<FloatingWidgetModePayload, String> {
    let mode = *state.mode.lock().unwrap_or_else(|e| e.into_inner());
    Ok(FloatingWidgetModePayload::from(mode))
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

    let _ = app.emit_to(EventTarget::webview_window("main"), SETTINGS_EVENT, &settings);
    Ok(settings)
}

#[tauri::command]
pub async fn set_floating_widget_mode(
    mode: String,
    dock_edge: Option<DockEdge>,
    app: AppHandle,
) -> Result<FloatingWidgetModePayload, String> {
    on_widget_main_thread(app, move |app| {
        let state = app.state::<FloatingWidgetState>();
        let target = match mode.as_str() {
            "expanded" => WidgetDisplayMode::Expanded,
            "docked" => WidgetDisplayMode::Docked(match dock_edge {
                Some(edge) => edge,
                None => {
                    let window = app.get_webview_window(WINDOW_LABEL).ok_or("悬浮窗已关闭")?;
                    let (area, _) = fallback_work_area(&window, app);
                    let pos = window.outer_position().map_err(|error| error.to_string())?;
                    let size = window.outer_size().map_err(|error| error.to_string())?;
                    nearest_dock_edge((pos.x, pos.y), (size.width as i32, size.height as i32), area)
                }
            }),
            "compact" => WidgetDisplayMode::Compact,
            _ => return Err(format!("不支持的悬浮窗显示模式：{mode}")),
        };
        transition_widget_mode(target, app, &state)
    })
    .await
}

#[tauri::command]
pub async fn resize_floating_widget(
    expanded: bool,
    app: AppHandle,
) -> Result<FloatingWidgetModePayload, String> {
    on_widget_main_thread(app, move |app| {
        let state = app.state::<FloatingWidgetState>();
        let target = if expanded {
            WidgetDisplayMode::Expanded
        } else {
            *state.collapsed_mode.lock().unwrap_or_else(|e| e.into_inner())
        };
        transition_widget_mode(target, app, &state)
    })
    .await
}

#[tauri::command(async)]
pub fn publish_floating_widget_snapshot(
    snapshot: Value,
    app: AppHandle,
    state: State<'_, FloatingWidgetState>,
) -> Result<(), String> {
    *state.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = Some(snapshot.clone());
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.emit_to(
            EventTarget::webview_window(WINDOW_LABEL),
            SNAPSHOT_EVENT,
            &snapshot,
        );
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
        let _ = main.emit_to(
            EventTarget::webview_window("main"),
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
        let _ = main.emit_to(
            EventTarget::webview_window("main"),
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
        let _ = main.emit_to(EventTarget::webview_window("main"), REFRESH_QUOTA_EVENT, ());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_to_enabled_and_round_trip_position_and_dock_edge() {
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
        assert_eq!(initial.dock_edge, None);

        let updated = FloatingWidgetSettings {
            enabled: false,
            x: Some(1280),
            y: Some(740),
            dock_edge: Some(DockEdge::Right),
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

    #[test]
    fn detects_left_and_right_snap_edges_and_flushes_docked_pill_to_bezel() {
        let area = MonitorRect {
            left: 0,
            top: 0,
            width: 1920,
            height: 1040,
        };
        let compact = (380, 138);
        let docked = (68, 122);

        assert_eq!(detect_snap_edge((12, 300), compact, area, 24), Some(DockEdge::Left));
        assert_eq!(detect_snap_edge((1528, 300), compact, area, 24), Some(DockEdge::Right));
        assert_eq!(detect_snap_edge((600, 300), compact, area, 24), None);

        let right_pos = docked_position(DockEdge::Right, 400, docked, area);
        assert_eq!(right_pos, (1852, 339));

        let left_pos = docked_position(DockEdge::Left, 20, docked, area);
        assert_eq!(left_pos, (0, 0));

        // Undocking places the compact pod clear of the auto-snap threshold so it won't re-dock.
        let restored = undocked_compact_position(right_pos, DockEdge::Right, docked, compact, area, 1.0);
        assert_eq!(detect_snap_edge(restored, compact, area, 24), None);
        assert!(restored.0 + compact.0 < area.width - 24);
    }

    #[test]
    fn crossing_to_a_scaled_monitor_uses_the_dragged_window_size_to_snap() {
        let area = MonitorRect {
            left: -2560,
            top: 80,
            width: 2560,
            height: 1360,
        };
        let target = geometry_after_drag(
            WidgetDisplayMode::Compact,
            (-620, 220),
            (600, 210),
            area,
            1.5,
        );
        assert_eq!(target, Some((WidgetDisplayMode::Docked(DockEdge::Right), (-114, 223))));
    }

    #[test]
    fn dragging_a_pill_off_either_edge_leaves_the_compact_window_clear_of_snap_range() {
        let area = MonitorRect {
            left: 0,
            top: 0,
            width: 1920,
            height: 1040,
        };
        let scale = 1.25;
        let compact = widget_size_for(WidgetDisplayMode::Compact, area, scale);
        let pill = scaled_size((DOCKED_WIDTH, DOCKED_HEIGHT), scale);
        for (edge, x) in [(DockEdge::Left, 75), (DockEdge::Right, 1750)] {
            let (mode, pos) = geometry_after_drag(
                WidgetDisplayMode::Docked(edge),
                (x, 300),
                pill,
                area,
                scale,
            )
            .unwrap();
            assert_eq!(mode, WidgetDisplayMode::Compact);
            assert_eq!(detect_snap_edge(pos, compact, area, 30), None);
        }
    }

    #[test]
    fn expanded_window_fits_above_the_taskbar_at_double_scaling() {
        let area = MonitorRect {
            left: 0,
            top: 0,
            width: 1920,
            height: 1040,
        };
        let expanded = widget_size_for(WidgetDisplayMode::Expanded, area, 2.0);
        assert_eq!(expanded, (848, 1040));
        assert_eq!(
            expanded_position_from_compact((1110, 700), (760, 280), expanded, area),
            (1022, 0),
        );
    }

    #[test]
    fn widget_logical_sizes_scale_to_exact_integers_across_common_windows_dpi_scales() {
        let modes = [
            WidgetDisplayMode::Compact,
            WidgetDisplayMode::Expanded,
            WidgetDisplayMode::Docked(DockEdge::Left),
            WidgetDisplayMode::Docked(DockEdge::Right),
        ];
        for mode in modes {
            let (w, h) = logical_size_for(mode);
            for scale in [1.0, 1.25, 1.5, 1.75, 2.0] {
                assert_eq!((w * scale).fract(), 0.0, "width for {mode:?} at {scale}x must be integer");
                assert_eq!((h * scale).fract(), 0.0, "height for {mode:?} at {scale}x must be integer");
            }
        }
    }
}
