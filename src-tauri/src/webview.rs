//! Whether the installed webview runtime can render Termexo's interface.
//!
//! On Windows the Chromium version determines CSS support, and an old WebView2 needs an upgrade.
//! Unix uses the platform's WebKit runtime; its version must never be compared to Chromium's.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::Serialize;

/// Lowest Chromium major the interface renders correctly on.
///
/// The stylesheets state colours through `color-mix()` and `oklch()`, which Chromium evaluates
/// only from 111; below that it drops every declaration using them and those surfaces fall back
/// to whatever was declared before. Container queries and `:has()`, which the terminal layout
/// leans on, landed earlier at 105, so 111 is the binding constraint.
const MINIMUM_CHROMIUM_MAJOR: u32 = 111;

/// Microsoft's own page for the Evergreen runtime, which is where an upgrade has to come from.
pub const DOWNLOAD_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

/// What the frontend needs to explain a runtime it cannot render on.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebviewStatus {
    /// Full runtime version, absent when the native webview runtime is unavailable.
    pub version: Option<String>,
    /// Chromium major on Windows; absent on WebKit platforms or when the version is unreadable.
    pub major: Option<u32>,
    pub minimum_major: u32,
    /// False when the runtime is missing, unreadable, or older than the minimum.
    pub supported: bool,
    pub download_url: &'static str,
}

/// Reports the runtime this process is rendering on.
pub fn status() -> WebviewStatus {
    let version = tauri::webview_version().ok();
    let major = if cfg!(windows) {
        version.as_deref().and_then(chromium_major)
    } else {
        None
    };
    let supported = supports_runtime(version.as_deref());
    WebviewStatus {
        version,
        major,
        minimum_major: MINIMUM_CHROMIUM_MAJOR,
        // An unreadable version is treated as unsupported: the alternative is staying silent
        // about a runtime that may well be the reason the window looks wrong.
        supported,
        download_url: DOWNLOAD_URL,
    }
}

fn supports_runtime(version: Option<&str>) -> bool {
    // Linux and macOS use WebKit, whose version is unrelated to Chromium's major number.
    // Their native runtime is supplied by the OS/package manager, not the WebView2 installer.
    match version {
        Some(version) if !cfg!(windows) => !version.trim().is_empty(),
        Some(version) => {
            chromium_major(version).is_some_and(|major| major >= MINIMUM_CHROMIUM_MAJOR)
        }
        None => false,
    }
}

/// The leading component of a `major.minor.build.patch` runtime version.
fn chromium_major(version: &str) -> Option<u32> {
    version.split('.').next()?.trim().parse().ok()
}

/// Warns, outside the window, that there is no runtime to open a window in.
///
/// Nothing else reports this: Tauri fails to build the webview and the process dies with a
/// message no one sees, which is exactly what a user who installed Termexo from npm — and so
/// never ran an installer that could deploy WebView2 — is left with.
#[cfg(windows)]
pub fn warn_runtime_missing() {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_ICONERROR, MB_SYSTEMMODAL, MB_YESNO,
    };

    fn wide(value: &str) -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let text = wide(&format!(
        "Termexo 需要 Microsoft Edge WebView2 运行时，这台电脑上没有找到它。\n\n\
         安装方式（任选其一）：\n\
         1. 点“是”打开下载页，下载 Evergreen Bootstrapper 后运行；\n\
         2. 在终端执行 winget install --id Microsoft.EdgeWebView2Runtime\n\n\
         安装完成后重新启动 Termexo。\n\n\
         下载地址：{DOWNLOAD_URL}\n\n\
         现在打开下载页吗？"
    ));
    let caption = wide("Termexo 无法启动");

    // SAFETY: both buffers are NUL-terminated and outlive the call, and a null owner window is
    // valid for a dialog raised before any window exists.
    let choice = unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            PCWSTR(caption.as_ptr()),
            MB_YESNO | MB_ICONERROR | MB_SYSTEMMODAL,
        )
    };
    if choice == IDYES {
        let _ = crate::commands::update::open_url(DOWNLOAD_URL);
    }
}

#[cfg(not(windows))]
pub fn warn_runtime_missing() {}

const CRASH_RECOVERY_WINDOW: Duration = Duration::from_secs(60);
const CRASH_RECOVERY_MAX_ATTEMPTS: usize = 3;
const CRASH_RECOVERY_BACKOFF_MS: [u64; CRASH_RECOVERY_MAX_ATTEMPTS] = [700, 1_500, 3_000];

/// Bounds automatic WebView reloads after renderer crashes (such as Out-of-Memory) so transient
/// crashes self-heal cleanly without turning a persistent failure into an infinite reload loop.
#[derive(Default)]
struct CrashRecoveryBudget {
    recent_reloads: VecDeque<Instant>,
    reload_pending: bool,
}

impl CrashRecoveryBudget {
    fn try_schedule(&mut self, now: Instant) -> Option<Duration> {
        if self.reload_pending {
            return None;
        }
        while self
            .recent_reloads
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= CRASH_RECOVERY_WINDOW)
        {
            self.recent_reloads.pop_front();
        }
        let attempt = self.recent_reloads.len();
        if attempt >= CRASH_RECOVERY_MAX_ATTEMPTS {
            return None;
        }
        self.recent_reloads.push_back(now);
        self.reload_pending = true;
        Some(Duration::from_millis(CRASH_RECOVERY_BACKOFF_MS[attempt]))
    }

    fn finish(&mut self) {
        self.reload_pending = false;
    }
}

#[cfg(windows)]
fn process_failed_kind_name(
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND,
) -> &'static str {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
    };

    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "render_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
            "render_process_unresponsive"
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => {
            "frame_render_process_exited"
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED => "utility_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED => {
            "sandbox_helper_process_exited"
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "gpu_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED => {
            "ppapi_plugin_process_exited"
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED => {
            "ppapi_broker_process_exited"
        }
        _ => "unknown_process_exited",
    }
}

#[cfg(windows)]
fn should_reload_on_process_failed(
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };

    matches!(
        kind,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            | COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
    )
}

/// Hooks WebView2's `ProcessFailed` event on Windows so a renderer crash (such as Out-of-Memory)
/// automatically reloads the affected window after a short backoff instead of leaving main or
/// chrome-less windows (like the floating widget) stuck on an error icon.
#[cfg(windows)]
pub fn install_crash_recovery(window: &tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};

    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;

    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let budget = Arc::new(Mutex::new(CrashRecoveryBudget::default()));

    if let Err(error) = window.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        // SAFETY: `CoreWebView2()` and `add_ProcessFailed()` are standard COM calls on the UI
        // thread owning the WebView2 controller.
        unsafe {
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            let handler = ProcessFailedEventHandler::create(Box::new(move |_webview, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
                if let Some(args) = args {
                    let _ = args.ProcessFailedKind(&mut kind as *mut COREWEBVIEW2_PROCESS_FAILED_KIND);
                }
                let kind_name = process_failed_kind_name(kind);
                if !should_reload_on_process_failed(kind) {
                    tracing::warn!(
                        window = %label,
                        kind = kind_name,
                        "WebView2 辅助进程异常退出"
                    );
                    return Ok(());
                }

                let delay = budget
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .try_schedule(Instant::now());
                let Some(delay) = delay else {
                    tracing::error!(
                        window = %label,
                        kind = kind_name,
                        "WebView2 渲染进程重复崩溃，已暂停自动刷新以避免循环"
                    );
                    return Ok(());
                };

                tracing::warn!(
                    window = %label,
                    kind = kind_name,
                    delay_ms = delay.as_millis(),
                    "WebView2 渲染进程崩溃（可能因内存不足），将在短延迟后自动恢复"
                );
                let app_handle = app.clone();
                let window_label = label.clone();
                let budget_clone = Arc::clone(&budget);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let ui_app = app_handle.clone();
                    let finish_budget = Arc::clone(&budget_clone);
                    let dispatched = app_handle.run_on_main_thread(move || {
                        finish_budget
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .finish();
                        if let Some(target) = ui_app.get_webview_window(&window_label) {
                            if let Err(error) = target.reload() {
                                tracing::warn!(
                                    window = %window_label,
                                    %error,
                                    "WebView2 渲染进程崩溃后自动刷新失败"
                                );
                            }
                        }
                    });
                    if dispatched.is_err() {
                        budget_clone
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .finish();
                    }
                });
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(error) = core.add_ProcessFailed(&handler, &mut token) {
                tracing::warn!(%error, "无法注册 WebView2 崩溃自动恢复监听器");
            }
        }
    }) {
        tracing::warn!(%error, "无法访问 WebView2 实例以注册崩溃恢复");
    }
}

#[cfg(not(windows))]
pub fn install_crash_recovery(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_chromium_major_from_a_runtime_version() {
        assert_eq!(chromium_major("152.0.4191.66"), Some(152));
        assert_eq!(chromium_major("111.0.1661.44"), Some(111));
    }

    #[test]
    fn refuses_a_version_it_cannot_read() {
        assert_eq!(chromium_major(""), None);
        assert_eq!(chromium_major("unknown"), None);
    }

    #[test]
    fn a_runtime_below_the_minimum_is_not_supported() {
        assert!(!supports_runtime(None));
        assert!(!supports_runtime(Some("")));
        if cfg!(windows) {
            assert!(!supports_runtime(Some("110.0.0.0")));
            assert!(supports_runtime(Some("111.0.0.0")));
        } else {
            assert!(supports_runtime(Some("2.52.6")));
        }
    }

    #[test]
    fn crash_recovery_budget_coalesces_backoffs_and_caps_within_window() {
        let mut budget = CrashRecoveryBudget::default();
        let t0 = Instant::now();

        assert_eq!(budget.try_schedule(t0), Some(Duration::from_millis(700)));
        // A second event arriving before the pending reload fires is coalesced.
        assert_eq!(budget.try_schedule(t0 + Duration::from_millis(50)), None);
        budget.finish();

        assert_eq!(
            budget.try_schedule(t0 + Duration::from_secs(5)),
            Some(Duration::from_millis(1_500))
        );
        budget.finish();

        assert_eq!(
            budget.try_schedule(t0 + Duration::from_secs(10)),
            Some(Duration::from_millis(3_000))
        );
        budget.finish();

        // Fourth crash inside the 60s window stops auto-reloading to avoid a loop.
        assert_eq!(budget.try_schedule(t0 + Duration::from_secs(15)), None);

        // Once the oldest crash ages past the 60s window, recovery is allowed again.
        assert_eq!(
            budget.try_schedule(t0 + CRASH_RECOVERY_WINDOW + Duration::from_secs(1)),
            Some(Duration::from_millis(3_000))
        );
    }
}
