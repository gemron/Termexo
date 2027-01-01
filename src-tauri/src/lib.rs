mod account;
mod agent;
mod agent_transfer;
mod claude_status;
mod cli;
mod commands;
mod config;
mod database;
mod email;
#[cfg(feature = "desktop")]
mod floating_widget;
mod fonts;
mod git;
#[cfg(feature = "desktop")]
mod github_issue;
#[cfg(not(feature = "desktop"))]
mod headless;
mod hooks;
mod verification;
#[cfg(feature = "desktop")]
mod mcp;
mod network;
#[cfg(feature = "desktop")]
mod notification;
mod personal_memory;
mod platform;
mod process;
mod pty;
mod quota;
mod remote;
#[cfg(feature = "desktop")]
mod remote_hosts;
mod runtime;
#[cfg(not(feature = "desktop"))]
pub use headless::run;
mod session_context;
mod storage;
mod system_proxy;
mod third_party_notifications;
mod token_usage;
mod update;
#[cfg(feature = "desktop")]
mod webview;
#[cfg(feature = "desktop")]
mod wechat;
#[cfg(feature = "desktop")]
#[cfg(desktop)]
mod window_tray;
#[cfg(feature = "desktop")]
mod workbench_window;

#[cfg(feature = "desktop")]
use std::fs;
use std::sync::Arc;

use crate::runtime::AppHandle;
#[cfg(feature = "desktop")]
use tauri::Manager;

use crate::cli::CliOperationManager;
use crate::commands::quota::QuotaCache;
use crate::config::{CredentialStore, LaunchEnvironmentStore};
use crate::database::WorkspaceDatabase;
use crate::git::watch::RepositoryWatcher;
use crate::git::RepositoryManager;
use crate::hooks::HookEventStore;
use crate::pty::PtyManager;
#[cfg(feature = "desktop")]
use crate::remote::RemoteAccessManager;
use crate::remote::RemoteEventHub;
#[cfg(feature = "desktop")]
use crate::remote_hosts::RemoteHostManager;

pub fn capture_hook_event_from_cli() -> Result<(), String> {
    hooks::capture_hook_event_from_cli().map_err(|error| error.to_string())
}

pub fn capture_codex_notification_from_cli() -> Result<(), String> {
    hooks::capture_codex_notification_from_cli().map_err(|error| error.to_string())
}

/// Records one Antigravity status update, which is how its agent state reaches Termexo.
pub fn capture_antigravity_status_from_cli() -> Result<(), String> {
    hooks::capture_antigravity_status_from_cli().map_err(|error| error.to_string())
}

/// Records Claude Code's subscription allowance from its status line input.
pub fn capture_claude_status_from_cli() -> Result<(), String> {
    claude_status::capture_from_cli()
}

pub fn capture_codex_hook_event_from_cli() -> Result<(), String> {
    hooks::capture_codex_hook_event_from_cli().map_err(|error| error.to_string())
}

pub fn capture_grok_hook_event_from_cli() -> Result<(), String> {
    hooks::capture_grok_hook_event_from_cli().map_err(|error| error.to_string())
}

pub fn capture_kimi_hook_event_from_cli() -> Result<(), String> {
    hooks::capture_kimi_hook_event_from_cli().map_err(|error| error.to_string())
}

#[cfg(feature = "desktop")]
pub fn run_mcp_proxy_from_cli() -> Result<(), String> {
    mcp::run_proxy_from_cli()
}

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The library compiles as `termexo_lib`, so a `termexo=info` filter alone would drop every
    // event this crate emits — including the proxy diagnostics.
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "termexo=info,termexo_lib=info".into()),
        )
        .init();

    // A Finder-launched app has launchd's minimal PATH; agent detection and every terminal
    // inherit this process's environment, so it is repaired before anything reads it.
    platform::inherit_login_environment();

    #[cfg(windows)]
    {
        use windows::Win32::System::Diagnostics::Debug::{
            GetErrorMode, SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX,
            THREAD_ERROR_MODE,
        };
        // Inherited by child processes: prevents Windows from popping up blocking modal dialogs
        // (such as git.exe 0xc0000142) when a descendant is killed mid-initialization during
        // terminal shutdown or heavy startup load.
        // SAFETY: process-wide error mode bitmask query and update.
        unsafe {
            let current = THREAD_ERROR_MODE(GetErrorMode());
            SetErrorMode(current | SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
        }
    }

    // Nothing below can report this: without a runtime Tauri cannot build the webview, and the
    // process dies behind a panic message no user sees. An install from npm never ran an
    // installer that could deploy WebView2, so this is the only notice such a user ever gets.
    if tauri::webview_version().is_err() {
        webview::warn_runtime_missing();
        return;
    }

    // Installing the provider before anything can reach for one keeps a future dependency that
    // pulls in `ring` from making the first TLS user panic on an ambiguous default.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = if window_tray::relaunch_supported() {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || window_tray::restore_window(&handle))
            {
                tracing::warn!(%error, "could not handle a second Termexo launch");
            }
        }))
    } else {
        builder
    };

    // Restore geometry before the webview starts its PTYs. A tray exit must never
    // make the next launch invisible, and auxiliary windows own their own placement.
    #[cfg(desktop)]
    let builder = {
        use tauri_plugin_window_state::StateFlags;
        builder.plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .with_state_flags(
                    StateFlags::POSITION
                        | StateFlags::SIZE
                        | StateFlags::MAXIMIZED
                        | StateFlags::FULLSCREEN,
                )
                .build(),
        )
    };

    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Windows hands out a directory on the system drive, and the database is the
            // largest thing Termexo writes, so the data can be moved elsewhere. The pointer that
            // records where stays behind in the default directory — something has to be findable
            // without configuration.
            let default_data_dir = platform::app_data_dir(app.handle())?;
            fs::create_dir_all(&default_data_dir)?;
            let app_data_dir = storage::resolve_data_directory(&default_data_dir);
            fs::create_dir_all(&app_data_dir)?;
            app.manage(storage::DataDirectories {
                active: app_data_dir.clone(),
                default: default_data_dir,
            });

            // Without a registered AppUserModelID Windows silently drops every toast, which is
            // what happens when Termexo runs from the npm package instead of an installer.
            // `icons/` is not bundled as a resource, so a missing file just means the toast
            // falls back to the default shell icon.
            let icon = app
                .path()
                .resolve("icons/128x128.png", tauri::path::BaseDirectory::Resource)
                .ok()
                .filter(|path| path.exists());
            if let Err(error) = notification::register_toast_identity(app.config(), icon.as_deref())
            {
                tracing::warn!("{error}");
            }

            // Clean up any legacy Termexo statusLine left in `~/.gemini/antigravity-cli/settings.json`
            // when `agy` supports per-session `--settings`; otherwise keep a legacy entry fresh.
            if agent::antigravity_settings::has_termexo_entries().unwrap_or(false) {
                if agent::AntigravityAdapter::new().supports_settings_flag() {
                    match agent::antigravity_settings::restore_legacy_status_line() {
                        Ok(true) => tracing::info!(
                            "已自动清理 Antigravity 全局配置中的旧版 Termexo statusLine"
                        ),
                        Ok(false) => {}
                        Err(error) => {
                            tracing::warn!(%error, "无法恢复 Antigravity 全局 statusLine 配置")
                        }
                    }
                } else if let Ok(executable) = std::env::current_exe() {
                    match agent::antigravity_settings::refresh(&executable) {
                        Ok(true) => {
                            tracing::info!("已更新 Antigravity 状态回传配置中的可执行文件路径")
                        }
                        Ok(false) => {}
                        Err(error) => {
                            tracing::warn!(%error, "无法检查 Antigravity 状态回传配置")
                        }
                    }
                }
            }

            let events = initialize_workspace(app.handle(), &app_data_dir, CredentialStore)?;
            // The desktop can still open its existing workspaces if check storage fails.
            match verification::ServerJobs::start(&app_data_dir) {
                Ok(service) => {
                    app.manage(service);
                }
                Err(message) => tracing::warn!("Verification unavailable: {message}"),
            }
            app.manage(commands::update::UpdateStore::default());
            app.manage(floating_widget::FloatingWidgetState::default());
            #[cfg(desktop)]
            {
                app.manage(window_tray::CloseState::default());
                app.on_menu_event(window_tray::handle_menu_event);
                window_tray::ensure_tray(app.handle());
            }

            let remote = RemoteAccessManager::new(app.handle().clone(), events);
            app.manage(remote.clone());
            email::refresh(app.handle());
            tauri::async_runtime::spawn(async move { remote.start_if_enabled().await });
            let remote_hosts = RemoteHostManager::new(app.handle().clone());
            app.manage(remote_hosts);
            let mcp = mcp::McpManager::new(app.handle().clone())?;
            app.manage(mcp.clone());
            tauri::async_runtime::spawn(async move { mcp.start_if_enabled().await });
            if let Some(main) = app.get_webview_window("main") {
                webview::install_crash_recovery(&main);
            }
            floating_widget::init_on_startup(app.handle());
            Ok(())
        })
        .on_page_load(|_webview, _payload| {
            #[cfg(desktop)]
            if _payload.event() == tauri::webview::PageLoadEvent::Started {
                window_tray::reset_frontend_prompt(&_webview);
            }
        })
        .on_window_event(|window, event| match event {
            #[cfg(desktop)]
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                window_tray::request_close(window);
            }
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                if window.label() == "main" {
                    floating_widget::close_floating_window(window.app_handle());
                    #[cfg(desktop)]
                    if matches!(event, tauri::WindowEvent::Destroyed) {
                        // A separate remote-workbench window can otherwise keep the host alive.
                        window.app_handle().exit(0);
                    }
                }
            }
            #[cfg(target_os = "linux")]
            tauri::WindowEvent::Focused(true) if window.label() == "main" => {
                window_tray::refresh_tray(window);
            }
            tauri::WindowEvent::Moved(position) => {
                if window.label() == floating_widget::WINDOW_LABEL {
                    floating_widget::handle_floating_window_moved(window.app_handle(), *position);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            workbench_window::open_workbench_window,
            workbench_window::focus_main_workbench,
            #[cfg(desktop)]
            window_tray::init_window_close_prompt,
            #[cfg(desktop)]
            window_tray::set_preview_dirty,
            #[cfg(desktop)]
            window_tray::set_window_close_behavior,
            #[cfg(desktop)]
            window_tray::resolve_window_close_prompt,
            commands::mcp::get_mcp_server_status,
            commands::mcp::update_mcp_server_settings,
            commands::mcp::regenerate_mcp_server_token,
            commands::mcp::complete_mcp_tool,
            commands::agent::detect_claude,
            commands::agent::detect_codex,
            commands::agent::detect_opencode,
            commands::agent::detect_grok,
            commands::agent::detect_pi,
            commands::agent::detect_antigravity,
            commands::agent::detect_kimi,
            commands::agent::detect_amp,
            commands::agent::scan_antigravity_sessions,
            commands::agent::list_antigravity_models,
            commands::model_catalog::read_model_catalog,
            commands::model_catalog::fetch_provider_models,
            commands::agent::prepare_antigravity_launch,
            commands::agent::scan_claude_sessions,
            commands::agent::scan_codex_sessions,
            commands::agent::scan_opencode_sessions,
            commands::agent::scan_grok_sessions,
            commands::agent::scan_pi_sessions,
            commands::agent::scan_kimi_sessions,
            commands::agent::scan_amp_sessions,
            commands::agent::list_agent_sessions,
            commands::agent::build_claude_launch_command,
            commands::agent::build_codex_launch_command,
            commands::agent::build_opencode_launch_command,
            commands::agent::build_grok_launch_command,
            commands::agent::build_kimi_launch_command,
            commands::agent::prepare_claude_launch,
            commands::agent::inspect_claude_background_session,
            commands::agent::inspect_claude_background_sessions,
            commands::agent::stop_claude_background_session,
            commands::agent::prepare_codex_launch,
            commands::agent::list_codex_models,
            commands::agent::prepare_opencode_launch,
            commands::agent::prepare_grok_launch,
            commands::agent::prepare_pi_launch,
            commands::agent::prepare_kimi_launch,
            commands::agent::prepare_amp_launch,
            commands::agent::prepare_account_login,
            commands::assets::list_prompt_assets,
            commands::assets::save_prompt_asset,
            commands::assets::delete_prompt_asset,
            commands::assets::list_handoff_packages,
            commands::assets::save_handoff_package,
            github_issue::read_public_issue,
            verification::desktop::project_verification,
            database::project_documents::read_project_document,
            database::project_documents::save_project_document,
            session_context::project_search::search_project_sessions,
            commands::assets::delete_handoff_package,
            commands::assets::collect_git_context,
            commands::assets::write_handoff_document,
            commands::assets::read_handoff_document,
            commands::cli::preview_cli_operation,
            commands::cli::execute_cli_operation,
            commands::cli::cancel_cli_operation,
            commands::config::list_model_profiles,
            commands::config::save_model_profile,
            commands::config::delete_model_profile,
            commands::config::get_default_approval_level,
            commands::config::set_default_approval_level,
            commands::config::list_mcp_profiles,
            commands::config::save_mcp_profile,
            commands::config::delete_mcp_profile,
            commands::config::list_network_profiles,
            commands::config::save_network_profile,
            commands::config::delete_network_profile,
            commands::config::check_account_login,
            commands::config::check_direct_network,
            commands::config::test_network_profile,
            commands::config::discover_system_proxy,
            commands::fonts::list_system_fonts,
            commands::git::get_repository_overview,
            commands::git::get_repository_history,
            commands::git::get_repository_commit,
            commands::git::compare_repository_branches,
            commands::git::get_repository_revision_diff,
            commands::git::get_repository_diff,
            commands::network_export::export_network_profiles,
            commands::network_export::write_network_profile_export,
            commands::network_export::import_network_profiles,
            commands::config::list_account_profiles,
            commands::config::save_account_profile,
            commands::config::refresh_account_profile,
            commands::config::copy_account_configuration,
            commands::config::delete_account_profile,
            commands::config::validate_claude_profile,
            commands::notification::show_desktop_notification,
            email::email_notifications,
            wechat::read_wechat_notifications,
            wechat::update_wechat_notifications,
            wechat::probe_wechat_notification_target,
            wechat::send_wechat_notification,
            third_party_notifications::read_third_party_notifications,
            third_party_notifications::set_third_party_notifications_enabled,
            floating_widget::read_floating_widget_settings,
            floating_widget::read_floating_widget_mode,
            floating_widget::set_floating_widget_enabled,
            floating_widget::set_floating_widget_mode,
            floating_widget::resize_floating_widget,
            floating_widget::publish_floating_widget_snapshot,
            floating_widget::read_floating_widget_snapshot,
            floating_widget::focus_main_terminal,
            floating_widget::dismiss_floating_widget_notice,
            floating_widget::request_floating_widget_quota_refresh,
            session_context::prepare_session_context_handoff,
            session_context::prepare_manual_handoff_document,
            token_usage::read_live_token_usage,
            commands::notification::set_taskbar_attention,
            commands::update::check_for_update,
            commands::update::open_release_page,
            commands::update::download_update,
            commands::update::install_downloaded_update,
            commands::hooks::prepare_claude_runtime,
            commands::hooks::sync_agent_events,
            commands::hooks::list_agent_events,
            commands::quota::get_provider_quotas,
            commands::workspace::list_workspaces,
            commands::workspace::save_workspace,
            commands::workspace::delete_workspace,
            commands::todo::list_todo_snapshots,
            commands::todo::save_todo_snapshot,
            commands::todo::save_todo_boards,
            commands::todo::claim_todo_delivery,
            commands::todo::settle_todo_delivery,
            commands::todo::list_open_todo_deliveries,
            commands::todo::delete_todo_snapshot,
            commands::todo::write_todo_export,
            commands::open::open_terminal_url,
            commands::open::open_support_email,
            commands::open::open_terminal_path,
            commands::open::open_directory,
            commands::preview::list_project_directory,
            commands::preview::search_project_files,
            commands::preview::read_project_preview,
            commands::preview::read_local_preview,
            commands::preview::save_local_preview,
            commands::preview::list_local_preview_directory,
            commands::remote::read_development_preview,
            commands::personal_memory::read_personal_memory,
            commands::personal_memory::save_personal_memory,
            commands::personal_memory::inspect_personal_memory_dir,
            commands::personal_memory::set_personal_memory_dir,
            commands::personal_memory::open_personal_memory_dir,
            commands::storage::read_storage_overview,
            commands::storage::relocate_application_data,
            commands::storage::reset_application_data_location,
            commands::terminal::get_pty_backend,
            commands::terminal::list_live_terminals,
            commands::webview::get_webview_status,
            commands::webview::open_webview_download,
            commands::terminal::create_terminal,
            commands::terminal::attach_terminal,
            commands::terminal::write_terminal,
            commands::terminal::write_terminal_bulk,
            commands::terminal::paste_terminal_image,
            commands::clipboard::read_clipboard_file_paths,
            #[cfg(windows)]
            commands::terminal::paste_windows_clipboard_image,
            commands::terminal::resize_terminal,
            commands::terminal::set_terminal_palette,
            commands::terminal::close_terminal,
            commands::terminal::finish_codex_update,
            commands::terminal::read_terminal_scrollback,
            commands::remote::get_remote_access_status,
            commands::remote::update_remote_access_settings,
            commands::remote::regenerate_remote_access_token,
            commands::remote::render_remote_access_qr,
            commands::remote::enroll_relay_device,
            commands::remote::disconnect_relay,
            commands::remote_hosts::list_remote_hosts,
            commands::remote_hosts::save_remote_host,
            commands::remote_hosts::delete_remote_host,
            commands::remote_hosts::reorder_remote_hosts,
            commands::remote_hosts::probe_remote_host,
            commands::remote_hosts::refresh_remote_hosts,
            commands::remote_hosts::remote_agent_target,
            commands::remote_hosts::install_remote_agent,
            commands::remote_hosts::cancel_remote_agent_install,
            commands::remote_hosts::set_remote_agent_network,
            commands::remote_hosts::remote_host_setup,
            commands::remote_hosts::trust_remote_host_certificate,
            commands::remote_hosts::open_remote_host,
            commands::remote_hosts::close_remote_host,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Termexo")
        .run(|_app, event| match event {
            #[cfg(any(windows, unix))]
            tauri::RunEvent::Exit => {
                if let Some(service) = _app.try_state::<verification::ServerJobs>() {
                    service.shutdown();
                }
                _app.state::<pty::PtyManager>().stop_process_trees();
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => window_tray::reopen_from_dock(_app),
            _ => {}
        });
}

/// Identical workspace services and event stream for both hosts.
fn initialize_workspace(
    app: &AppHandle,
    app_data_dir: &std::path::Path,
    credentials: CredentialStore,
) -> Result<Arc<RemoteEventHub>, Box<dyn std::error::Error>> {
    agent_transfer::register(app_data_dir);
    let database = WorkspaceDatabase::open(app_data_dir.join("agentdock.db"))?;
    database.recover_interrupted_deliveries()?;
    if let Some(node) = std::env::var_os("TERMEXO_NODE_PATH") {
        process::configure_node_runtime(std::path::Path::new(&node));
    }
    let hooks = HookEventStore::new(app_data_dir)?;
    app.manage(database);
    app.manage(credentials);
    app.manage(CliOperationManager::default());
    app.manage(LaunchEnvironmentStore::default());
    app.manage(hooks);

    // One hub is shared by the PTY reader threads, the command helpers and the remote
    // server, so events reach remote clients in the order their producer created them.
    let events = Arc::new(RemoteEventHub::new());
    app.manage(events.clone());
    app.manage(PtyManager::new(events.clone()));
    app.manage(RepositoryManager::default());
    app.manage(RepositoryWatcher::new(app.clone(), events.clone()));
    app.manage(QuotaCache::default());
    app.manage(token_usage::TokenUsageTracker::default());
    Ok(events)
}
