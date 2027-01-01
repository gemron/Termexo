use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use crate::runtime::AppHandle;
use serde::Serialize;
use serde_json::Value;
#[cfg(feature = "desktop")]
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponse, InvokeResponseBody};
#[cfg(feature = "desktop")]
use tauri::webview::InvokeRequest;
#[cfg(feature = "desktop")]
use tauri::Manager;
use tokio::sync::broadcast;
#[cfg(feature = "desktop")]
use tokio::sync::oneshot;

/// The window `tauri.conf.json` declares without an explicit label.
#[cfg(feature = "desktop")]
const MAIN_WINDOW_LABEL: &str = "main";

/// URL the bridge claims the invoke came from.
///
/// `Webview::is_local_url` only compares scheme and domain for this first branch, and
/// `tauri_protocol_url` builds exactly this value on Windows while `useHttpsScheme` is off (which
/// this app never sets). Reading `Webview::url()` instead would block on a round trip to the main
/// thread, so the constant is deliberate — `local_invoke_url_matches_the_tauri_protocol_url`
/// locks the assumption in place.
#[cfg(feature = "desktop")]
#[cfg(windows)]
pub const LOCAL_INVOKE_URL: &str = "http://tauri.localhost/";
#[cfg(feature = "desktop")]
#[cfg(not(windows))]
pub const LOCAL_INVOKE_URL: &str = "tauri://localhost/";

/// Events a remote client is allowed to receive.
pub const EVENT_TERMINAL_OUTPUT: &str = "terminal-output";
pub const EVENT_TERMINAL_EXIT: &str = "terminal-exit";
pub const EVENT_APPROVAL_CHANGED: &str = "default-approval-changed";
pub const EVENT_WORKSPACE_CHANGED: &str = "workspace-changed";
pub const EVENT_WORKSPACE_DELETED: &str = "workspace-deleted";
pub const EVENT_TODO_DELIVERY_INTERRUPTED: &str = "todo-delivery-interrupted";
pub const EVENT_TODO_SNAPSHOT_CHANGED: &str = "todo-snapshot-changed";
pub const EVENT_AGENT_EVENTS: &str = "agent-events";
/// The size a terminal actually settled on after every viewer's claim was considered.
pub const EVENT_TERMINAL_RESIZED: &str = "terminal-resized";
/// Live stdout/stderr/status chunks from an agent CLI installation or update.
pub const EVENT_CLI_OPERATION_OUTPUT: &str = "cli-operation-output";
/// Tells connected workbenches to probe a CLI again after a managed replacement.
pub const EVENT_AGENT_INSTALLED: &str = "agent-installed";

pub const REMOTE_EVENTS: &[&str] = &[
    EVENT_TERMINAL_OUTPUT,
    EVENT_TERMINAL_EXIT,
    EVENT_WORKSPACE_CHANGED,
    EVENT_APPROVAL_CHANGED,
    EVENT_WORKSPACE_DELETED,
    EVENT_TODO_SNAPSHOT_CHANGED,
    EVENT_TODO_DELIVERY_INTERRUPTED,
    EVENT_AGENT_EVENTS,
    EVENT_TERMINAL_RESIZED,
    EVENT_CLI_OPERATION_OUTPUT,
    EVENT_AGENT_INSTALLED,
    // get_repository_overview marks this root as watched, so browsers stop polling it.
    crate::git::watch::EVENT_REPOSITORY_CHANGED,
];

/// Application commands a remote client may invoke.
///
/// Both hosts authorize against this table. Only entries here have a server handler.
/// Every command in `generate_handler!` must appear here or in
/// [`REMOTE_DENIED`]; `every_registered_command_is_classified` fails the build's test run when a
/// newly added command is left unclassified.
macro_rules! remote_commands {
    ($($module:ident :: $name:ident),+ $(,)?) => {
        pub const REMOTE_ALLOWED: &[&str] = &[$(stringify!($name)),+];

        #[cfg(not(feature = "desktop"))]
        async fn invoke_allowed(app: &AppHandle, command: String, args: Value) -> Result<Value, Value> {
            use crate::commands::*;
            use crate::{email,session_context, token_usage};
            match command.as_str() {
                $(stringify!($name) => $module::$name::invoke(app.clone(), args).await,)+
                _ => Err(Value::String("该命令不支持远程调用。".into())),
            }
        }
    };
}

remote_commands! {
    agent::detect_claude,
    agent::detect_codex,
    agent::list_codex_models,
    agent::detect_opencode,
    agent::detect_grok,
    agent::detect_pi,
    agent::detect_antigravity,
    agent::detect_kimi,
    agent::detect_amp,
    agent::scan_antigravity_sessions,
    agent::list_antigravity_models,
    model_catalog::read_model_catalog,
    model_catalog::fetch_provider_models,
    agent::prepare_antigravity_launch,
    agent::scan_claude_sessions,
    agent::scan_codex_sessions,
    agent::scan_opencode_sessions,
    agent::scan_grok_sessions,
    agent::scan_pi_sessions,
    agent::scan_kimi_sessions,
    agent::scan_amp_sessions,
    agent::list_agent_sessions,
    agent::build_claude_launch_command,
    agent::build_codex_launch_command,
    agent::build_opencode_launch_command,
    agent::build_grok_launch_command,
    agent::build_kimi_launch_command,
    agent::prepare_claude_launch,
    agent::inspect_claude_background_session,
    agent::stop_claude_background_session,
    agent::prepare_codex_launch,
    agent::prepare_opencode_launch,
    agent::prepare_grok_launch,
    agent::prepare_pi_launch,
    agent::prepare_kimi_launch,
    agent::prepare_amp_launch,
    agent::prepare_account_login,
    session_context::prepare_session_context_handoff,
    session_context::prepare_manual_handoff_document,
    token_usage::read_live_token_usage,
    assets::list_prompt_assets,
    assets::save_prompt_asset,
    assets::delete_prompt_asset,
    assets::list_handoff_packages,
    assets::save_handoff_package,
    assets::delete_handoff_package,
    assets::collect_git_context,
    cli::preview_cli_operation,
    cli::execute_cli_operation,
    cli::cancel_cli_operation,
    config::list_model_profiles,
    config::save_model_profile,
    config::delete_model_profile,
    config::get_default_approval_level,
    config::set_default_approval_level,
    config::list_mcp_profiles,
    config::save_mcp_profile,
    config::delete_mcp_profile,
    config::list_network_profiles,
    config::save_network_profile,
    config::delete_network_profile,
    config::check_account_login,
    config::check_direct_network,
    config::test_network_profile,
    config::discover_system_proxy,
    config::list_account_profiles,
    config::save_account_profile,
    config::refresh_account_profile,
    config::copy_account_configuration,
    config::delete_account_profile,
    config::validate_claude_profile,
    fonts::list_system_fonts,
    git::get_repository_overview,
    git::get_repository_history,
    git::get_repository_commit,
    git::compare_repository_branches,
    git::get_repository_revision_diff,
    git::get_repository_diff,
    network_export::export_network_profiles,
    update::check_for_update,
    hooks::prepare_claude_runtime,
    email::email_notifications,
    hooks::sync_agent_events,
    hooks::list_agent_events,
    quota::get_provider_quotas,
    workspace::list_workspaces,
    workspace::save_workspace,
    workspace::delete_workspace,
    todo::list_todo_snapshots,
    todo::save_todo_snapshot,
    todo::save_todo_boards,
    todo::claim_todo_delivery,
    todo::settle_todo_delivery,
    todo::list_open_todo_deliveries,
    todo::delete_todo_snapshot,
    terminal::get_pty_backend,
    terminal::list_live_terminals,
    terminal::create_terminal,
    terminal::attach_terminal,
    terminal::write_terminal,
    terminal::paste_terminal_image,
    terminal::resize_terminal,
    terminal::set_terminal_palette,
    terminal::close_terminal,
    terminal::read_terminal_scrollback,
    preview::list_project_directory,
    preview::search_project_files,
    preview::read_project_preview,
    remote::read_development_preview,
    remote::get_remote_access_status,
    remote::render_remote_access_qr,
    personal_memory::read_personal_memory,
    personal_memory::save_personal_memory,
    personal_memory::inspect_personal_memory_dir,
    personal_memory::set_personal_memory_dir,
    personal_memory::open_personal_memory_dir,
    storage::read_storage_overview,
}

/// Commands a remote client must never reach, with the reason each one is held back.
pub const REMOTE_DENIED: &[&str] = &[
    // Local project decisions and on-demand transcript search never cross this bridge.
    "read_public_issue",
    "project_verification",
    "read_project_document",
    "save_project_document",
    "search_project_sessions",
    "open_workbench_window",
    "focus_main_workbench",
    // Only the desktop owns the cold-start queue.
    "inspect_claude_background_sessions",
    // The local off-thread path must not bypass the remote input queue.
    "write_terminal_bulk",
    // Only the desktop coordinates Codex self-updates across attached viewers.
    "finish_codex_update",
    // Only a local paste gesture can read the desktop machine's clipboard.
    "read_clipboard_file_paths",
    "paste_windows_clipboard_image",
    // Main-window close prompts and shutdown belong to the local desktop.
    "init_window_close_prompt",
    "set_preview_dirty",
    "set_window_close_behavior",
    "resolve_window_close_prompt",
    // Selects executable local plugin code on the desktop host.
    // MCP grants access to the desktop independently of a remote workbench session.
    "get_mcp_server_status",
    "update_mcp_server_settings",
    "regenerate_mcp_server_token",
    "complete_mcp_tool",
    // The path belongs to the desktop machine; remote users download their JSON in the browser.
    "write_todo_export",
    // Moves the desktop machine's data and changes what its next start opens. A remote client
    // cannot see that machine's drives to choose a sound destination, and getting it wrong is
    // answered by a restart the person holding the phone is not there to perform.
    "relocate_application_data",
    "reset_application_data_location",
    // Reads and writes an arbitrary path on the host, chosen by a native file dialog.
    "write_handoff_document",
    "read_handoff_document",
    "write_network_profile_export",
    "import_network_profiles",
    // Native shell side effects that would land on the desktop, not on the remote device.
    "show_desktop_notification",
    "read_wechat_notifications",
    "update_wechat_notifications",
    "probe_wechat_notification_target",
    "send_wechat_notification",
    "read_third_party_notifications",
    "set_third_party_notifications_enabled",
    "read_floating_widget_settings",
    "set_floating_widget_enabled",
    "read_floating_widget_mode",
    "set_floating_widget_mode",
    "resize_floating_widget",
    "publish_floating_widget_snapshot",
    "read_floating_widget_snapshot",
    "focus_main_terminal",
    "dismiss_floating_widget_notice",
    "request_floating_widget_quota_refresh",
    "set_taskbar_attention",
    "open_release_page",
    "open_webview_download",
    "open_terminal_url",
    "open_support_email",
    "open_terminal_path",
    "read_local_preview",
    "save_local_preview",
    "list_local_preview_directory",
    "open_directory",
    "download_update",
    "install_downloaded_update",
    // Describes the desktop window's own WebView2, which says nothing about the browser a
    // remote client is being drawn in and would have it offer an install for another machine.
    "get_webview_status",
    // A remote client may read the remote access state but never change it or rotate the token.
    "update_remote_access_settings",
    "regenerate_remote_access_token",
    // Joining or leaving a relay is the same decision: it changes how this machine can be reached
    // from outside, and the person holding the phone is not the one who has to live with it.
    "enroll_relay_device",
    "disconnect_relay",
    // Saved remote hosts carry credentials to other machines; a remote viewer of this machine must
    // never be able to enumerate, modify, or pivot into them.
    "list_remote_hosts",
    "save_remote_host",
    "delete_remote_host",
    "reorder_remote_hosts",
    "probe_remote_host",
    "refresh_remote_hosts",
    "remote_agent_target",
    "install_remote_agent",
    "cancel_remote_agent_install",
    "set_remote_agent_network",
    "remote_host_setup",
    "trust_remote_host_certificate",
    "open_remote_host",
    "close_remote_host",
];

pub fn is_remote_command_allowed(command: &str) -> bool {
    // `plugin:*` commands are ACL-gated for real origins but not for the local one this bridge
    // claims, so they are refused wholesale rather than audited one by one. The deny list is
    // consulted first so a name that ends up in both lists stays refused.
    if command.starts_with("plugin:") || REMOTE_DENIED.contains(&command) {
        return false;
    }
    #[cfg(not(feature = "desktop"))]
    if crate::verification::is_command(command) {
        return true;
    }
    REMOTE_ALLOWED.contains(&command)
}

/// Explicit allowlist: new commands are denied to viewing credentials until reviewed.
pub fn is_read_only_command_allowed(command: &str) -> bool {
    #[cfg(not(feature = "desktop"))]
    if command == "list_server_jobs" {
        return true;
    }
    matches!(
        command,
        "list_workspaces"
            | "list_live_terminals"
            | "attach_terminal"
            | "read_terminal_scrollback"
            | "get_pty_backend"
            | "list_system_fonts"
            | "get_repository_overview"
            | "get_repository_history"
            | "get_repository_commit"
            | "compare_repository_branches"
            | "get_repository_revision_diff"
            | "get_repository_diff"
            | "list_project_directory"
            | "search_project_files"
            | "read_project_preview"
            | "list_todo_snapshots"
            | "list_open_todo_deliveries"
            | "list_agent_events"
            | "read_model_catalog"
            | "list_agent_sessions"
            | "list_prompt_assets"
            | "list_handoff_packages"
            | "list_model_profiles"
            | "get_default_approval_level"
            | "list_account_profiles"
            | "list_mcp_profiles"
            | "list_network_profiles"
            | "get_provider_quotas"
            | "read_live_token_usage"
            | "read_personal_memory"
            | "read_storage_overview"
    )
}

/// Viewers can inspect existing terminal sessions, but may not choose a host directory.
fn is_read_only_request_allowed(command: &str, args: &Value) -> bool {
    if !is_read_only_command_allowed(command) {
        return false;
    }
    if command.starts_with("get_repository_") || command == "compare_repository_branches" {
        return args
            .pointer("/request/target")
            .and_then(Value::as_object)
            .is_some_and(|target| !target.contains_key("directory"));
    }
    true
}

pub async fn dispatch(
    app: &AppHandle,
    command: String,
    args: Value,
    read_only: bool,
) -> Result<Value, Value> {
    if read_only && !is_read_only_request_allowed(&command, &args) {
        return Err(Value::String(
            "当前链接为只读模式，不允许执行此操作。".into(),
        ));
    }
    if !is_remote_command_allowed(&command) {
        return Err(Value::String("该命令不支持远程调用。".into()));
    }
    #[cfg(not(feature = "desktop"))]
    if crate::verification::is_command(&command) {
        return crate::verification::dispatch(app, command, args).await;
    }
    invoke_allowed(app, command, args).await
}

#[cfg(feature = "desktop")]
async fn invoke_allowed(app: &AppHandle, command: String, args: Value) -> Result<Value, Value> {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Err(Value::String("桌面窗口不可用。".into()));
    };

    let request = InvokeRequest {
        cmd: command,
        callback: CallbackFn(0),
        error: CallbackFn(0),
        url: LOCAL_INVOKE_URL
            .parse()
            .expect("the local invoke URL constant must parse"),
        body: InvokeBody::Json(args),
        headers: tauri::http::HeaderMap::new(),
        invoke_key: app.invoke_key().to_string(),
    };

    let (sender, receiver) = oneshot::channel();
    // Synchronous commands answer on the calling thread, so `on_message` must not run on a
    // runtime worker that the answer would then have to wait for.
    let dispatched = tauri::async_runtime::spawn_blocking(move || {
        window.on_message(
            request,
            Box::new(move |_webview, _command, response, _callback, _error| {
                let _ = sender.send(response);
            }),
        );
    })
    .await;
    if let Err(error) = dispatched {
        return Err(Value::String(format!("命令分发失败：{error}")));
    }

    match receiver.await {
        Ok(InvokeResponse::Ok(body)) => Ok(decode_response_body(body)),
        Ok(InvokeResponse::Err(error)) => Err(error.0),
        // `on_message` returns without answering when the invoke key does not match, which drops
        // the responder and with it the sender half.
        Err(_) => Err(Value::String("桌面窗口未响应该命令。".into())),
    }
}

#[cfg(feature = "desktop")]
fn decode_response_body(body: InvokeResponseBody) -> Value {
    match body {
        InvokeResponseBody::Json(raw) => serde_json::from_str(&raw).unwrap_or(Value::Null),
        InvokeResponseBody::Raw(bytes) => {
            Value::Array(bytes.into_iter().map(|byte| Value::from(byte)).collect())
        }
    }
}

/// A frame pushed to every connected remote client.
#[derive(Serialize)]
struct EventFrame<'a, T> {
    #[serde(rename = "type")]
    frame_type: &'static str,
    name: &'a str,
    payload: &'a T,
}

const EVENT_FRAME_TYPE: &str = "event";

/// Events are serialized once and shared, because `terminal-output` fires per PTY read.
const EVENT_CHANNEL_CAPACITY: usize = 2048;

/// Routing metadata stays outside the JSON, so filtering never parses a PTY chunk per viewer.
pub(crate) struct RemoteEvent {
    pub encoded: String,
    output_terminal: Option<String>,
}

impl RemoteEvent {
    pub fn for_viewer(
        &self,
        subscriptions: Option<&std::collections::HashSet<String>>,
    ) -> Option<&str> {
        if let (Some(id), Some(ids)) = (&self.output_terminal, subscriptions) {
            if !ids.contains(id) {
                return None;
            }
        }
        Some(&self.encoded)
    }
}

/// Fans backend events out to the connected remote clients.
///
/// Events do not travel through `listen_any`: `Listeners::emit_filter` runs handlers on the
/// emitting thread behind a `try_lock` with a pending queue, so concurrent PTY threads would
/// reorder — or briefly strand — terminal output. Publishers call [`RemoteEventHub::publish`]
/// directly instead, inside whatever critical section already orders the data.
pub struct RemoteEventHub {
    pub(crate) agent_network: super::agent_network::Registry,
    pub(crate) email: crate::email::Observer,
    sender: broadcast::Sender<Arc<RemoteEvent>>,
    connected_clients: AtomicU32,
    /// Receivers registered via [`Self::subscribe_filtered`]; when every active receiver is
    /// filtered, terminal output for unsubscribed terminals is dropped before serialization.
    filtered_receivers: AtomicU32,
    subscribed_terminals: Mutex<HashMap<String, u32>>,
}

impl RemoteEventHub {
    pub fn new() -> Self {
        let (sender, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        Self {
            sender,
            agent_network: Default::default(),
            email: Default::default(),
            connected_clients: AtomicU32::new(0),
            filtered_receivers: AtomicU32::new(0),
            subscribed_terminals: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<Arc<RemoteEvent>> {
        self.sender.subscribe()
    }

    /// Subscribes a remote viewer that declares the terminal ids it is currently displaying.
    ///
    /// Starting with an empty set prevents background PTY output from serializing or saturating
    /// the shared broadcast ring while the viewer is idle or only watching one terminal.
    pub(crate) fn subscribe_filtered(self: &Arc<Self>) -> RemoteEventSubscription {
        let receiver = self.sender.subscribe();
        self.filtered_receivers.fetch_add(1, Ordering::AcqRel);
        RemoteEventSubscription {
            hub: self.clone(),
            receiver,
            terminals: HashSet::new(),
        }
    }

    pub fn connected_clients(&self) -> u32 {
        self.connected_clients.load(Ordering::Relaxed)
    }

    /// Counts one connected client until the returned guard is dropped.
    pub fn register_client(self: &Arc<Self>) -> RemoteClientGuard {
        self.connected_clients.fetch_add(1, Ordering::Relaxed);
        RemoteClientGuard { hub: self.clone() }
    }

    pub fn publish<T: Serialize>(&self, name: &str, payload: &T) {
        self.publish_event(name, payload, None);
    }

    pub(crate) fn publish_output<T: Serialize>(&self, terminal_id: &str, payload: &T) {
        self.publish_event(EVENT_TERMINAL_OUTPUT, payload, Some(terminal_id));
    }

    fn publish_event<T: Serialize>(&self, name: &str, payload: &T, terminal_id: Option<&str>) {
        if !REMOTE_EVENTS.contains(&name) {
            tracing::warn!(%name, "事件不在远程白名单内，已忽略");
            return;
        }
        // Serializing a PTY chunk for nobody is pure overhead on the reader thread.
        let receivers = self.sender.receiver_count();
        if receivers == 0 {
            return;
        }
        if let Some(id) = terminal_id {
            let filtered = self.filtered_receivers.load(Ordering::Acquire) as usize;
            // When every live receiver opted into terminal subscriptions, drop output for
            // terminals nobody is watching before JSON encoding or filling the broadcast ring.
            if receivers <= filtered {
                let subscribed = self
                    .subscribed_terminals
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if !subscribed.contains_key(id) {
                    return;
                }
            }
        }
        let frame = EventFrame {
            frame_type: EVENT_FRAME_TYPE,
            name,
            payload,
        };
        match serde_json::to_string(&frame) {
            Ok(encoded) => {
                let _ = self.sender.send(Arc::new(RemoteEvent {
                    encoded,
                    output_terminal: terminal_id.map(str::to_owned),
                }));
            }
            Err(error) => tracing::warn!(%name, %error, "无法序列化远程事件"),
        }
    }
}

pub(crate) struct RemoteEventSubscription {
    hub: Arc<RemoteEventHub>,
    receiver: broadcast::Receiver<Arc<RemoteEvent>>,
    terminals: HashSet<String>,
}

impl RemoteEventSubscription {
    pub(crate) async fn recv(&mut self) -> Result<Arc<RemoteEvent>, broadcast::error::RecvError> {
        self.receiver.recv().await
    }

    pub(crate) fn subscriptions(&self) -> &HashSet<String> {
        &self.terminals
    }

    pub(crate) fn set_subscriptions(&mut self, next: HashSet<String>) {
        let mut subscribed = self
            .hub
            .subscribed_terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for removed in self.terminals.difference(&next) {
            if let Some(count) = subscribed.get_mut(removed) {
                if *count <= 1 {
                    subscribed.remove(removed);
                } else {
                    *count -= 1;
                }
            }
        }
        for added in next.difference(&self.terminals) {
            *subscribed.entry(added.clone()).or_insert(0) += 1;
        }
        self.terminals = next;
    }
}

impl Drop for RemoteEventSubscription {
    fn drop(&mut self) {
        if !self.terminals.is_empty() {
            let mut subscribed = self
                .hub
                .subscribed_terminals
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for id in self.terminals.drain() {
                if let Some(count) = subscribed.get_mut(&id) {
                    if *count <= 1 {
                        subscribed.remove(&id);
                    } else {
                        *count -= 1;
                    }
                }
            }
        }
        self.hub.filtered_receivers.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Default for RemoteEventHub {
    fn default() -> Self {
        Self::new()
    }
}

pub struct RemoteClientGuard {
    hub: Arc<RemoteEventHub>,
}

impl Drop for RemoteClientGuard {
    fn drop(&mut self) {
        self.hub.connected_clients.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Delivers one event to the remote clients and to the desktop webview.
///
/// The remote clients come first so a slow desktop listener cannot delay the network hop.
pub fn broadcast_event<T: Serialize + Clone>(
    app: &AppHandle,
    hub: &RemoteEventHub,
    name: &str,
    payload: &T,
) {
    hub.publish(name, payload);
    crate::runtime::emit_local(app, name, payload);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewing_links_only_accept_session_git_targets() {
        let session =
            serde_json::json!({"request":{"target":{"workspaceId":"w","terminalId":"t"}}});
        let folder =
            serde_json::json!({"request":{"target":{"workspaceId":"w","directory":"/project"}}});
        for command in [
            "get_repository_overview",
            "get_repository_history",
            "get_repository_diff",
            "get_repository_commit",
            "compare_repository_branches",
            "get_repository_revision_diff",
        ] {
            assert!(is_read_only_request_allowed(command, &session));
            assert!(!is_read_only_request_allowed(command, &folder));
            assert!(!is_read_only_request_allowed(command, &Value::Null));
        }
    }

    #[test]
    fn viewing_links_deny_mutations_and_control_credentials() {
        for command in [
            "create_terminal",
            "email_notifications",
            "write_terminal",
            "paste_terminal_image",
            "resize_terminal",
            "set_terminal_palette",
            "close_terminal",
            "prepare_account_login",
            "save_workspace",
            "execute_cli_operation",
            "read_development_preview",
            "get_remote_access_status",
            "regenerate_remote_access_token",
            "save_account_profile",
            "refresh_account_profile",
            "plugin:clipboard-manager|read_text",
            "future_command",
        ] {
            assert!(
                !is_read_only_command_allowed(command),
                "{command} must require control access"
            );
        }
        for command in [
            "attach_terminal",
            "read_terminal_scrollback",
            "list_workspaces",
            "get_repository_diff",
        ] {
            assert!(is_read_only_command_allowed(command));
            assert!(is_remote_command_allowed(command));
        }
    }

    /// Every command registered in `generate_handler!`, extracted from the source so a newly added
    /// command cannot silently default to either side of the boundary.
    fn registered_commands() -> Vec<String> {
        let source = include_str!("../lib.rs");
        let (_, body) = source
            .split_once("generate_handler![")
            .expect("lib.rs should register commands through generate_handler!");
        let (handlers, _) = body
            .split_once("])")
            .expect("the handler list should be closed");
        handlers
            .lines()
            // A handler may live outside commands:: (for example the desktop WeChat adapter).
            .filter_map(|line| line.trim().strip_suffix(','))
            .filter_map(|entry| entry.rsplit_once("::").map(|(_, name)| name.to_string()))
            .collect()
    }

    #[test]
    fn every_registered_command_is_classified() {
        let commands = registered_commands();
        assert!(
            commands.len() > 50,
            "the handler list should have been parsed, found {commands:?}"
        );

        for command in &commands {
            let allowed = REMOTE_ALLOWED.contains(&command.as_str());
            let denied = REMOTE_DENIED.contains(&command.as_str());
            assert!(
                allowed ^ denied,
                "{command} must appear in exactly one of REMOTE_ALLOWED / REMOTE_DENIED"
            );
            assert_eq!(is_remote_command_allowed(command), allowed);
        }
    }

    #[test]
    fn the_classification_lists_have_no_stale_entries() {
        let commands = registered_commands();

        for command in REMOTE_ALLOWED.iter().chain(REMOTE_DENIED.iter()) {
            assert!(
                commands.iter().any(|registered| registered == command),
                "{command} is classified but no longer registered"
            );
        }
    }

    #[test]
    fn plugin_commands_are_refused_even_when_named_like_an_allowed_one() {
        assert!(is_remote_command_allowed("list_workspaces"));
        assert!(!is_remote_command_allowed("plugin:dialog|open"));
        assert!(!is_remote_command_allowed("plugin:list_workspaces"));
        assert!(!is_remote_command_allowed("paste_windows_clipboard_image"));
        assert!(!is_remote_command_allowed("read_clipboard_file_paths"));
        for command in [
            "read_local_preview",
            "list_local_preview_directory",
            "save_local_preview",
            "set_preview_dirty",
        ] {
            assert!(!is_remote_command_allowed(command));
            assert!(!is_read_only_command_allowed(command));
        }
        assert!(!is_remote_command_allowed("download_update"));
        assert!(!is_remote_command_allowed("install_downloaded_update"));
        assert!(!is_remote_command_allowed("unknown_command"));
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn local_invoke_url_matches_the_tauri_protocol_url() {
        let url: url::Url = LOCAL_INVOKE_URL
            .parse()
            .expect("the constant should be a valid URL");

        if cfg!(windows) {
            assert_eq!(url.scheme(), "http");
            assert_eq!(url.domain(), Some("tauri.localhost"));
        } else {
            assert_eq!(url.scheme(), "tauri");
            assert_eq!(url.domain(), Some("localhost"));
        }
    }

    #[test]
    fn events_outside_the_whitelist_are_never_published() {
        let hub = Arc::new(RemoteEventHub::new());
        let mut receiver = hub.subscribe();

        hub.publish(
            "secret-internal-event",
            &serde_json::json!({ "leak": true }),
        );
        hub.publish(EVENT_TERMINAL_EXIT, &serde_json::json!({ "ok": true }));

        let frame = receiver.try_recv().expect("the event should be published");
        assert!(frame.encoded.contains("\"type\":\"event\""));
        assert!(frame.encoded.contains(EVENT_TERMINAL_EXIT));
        assert!(!frame.encoded.contains("secret-internal-event"));
        assert!(receiver.try_recv().is_err());

        hub.publish(
            crate::git::watch::EVENT_REPOSITORY_CHANGED,
            &serde_json::json!({"root": "project"}),
        );
        assert!(receiver
            .try_recv()
            .unwrap()
            .encoded
            .contains("repository-changed"));
    }

    #[test]
    fn output_filters_are_per_viewer_and_leave_control_events_alone() {
        let hub = RemoteEventHub::new();
        let mut events = hub.subscribe();
        let visible = ["shown".to_owned(), "split".to_owned()]
            .into_iter()
            .collect();
        let empty = std::collections::HashSet::new();
        for id in ["shown", "hidden", "split"] {
            hub.publish_output(id, &serde_json::json!({"terminalId": id, "data": "x"}));
            let frame = events.try_recv().unwrap();
            assert_eq!(frame.for_viewer(Some(&visible)).is_some(), id != "hidden");
            assert!(frame.for_viewer(Some(&empty)).is_none());
            assert!(frame
                .for_viewer(None)
                .unwrap()
                .contains(EVENT_TERMINAL_OUTPUT));
        }
        for name in [
            EVENT_TERMINAL_EXIT,
            EVENT_TERMINAL_RESIZED,
            EVENT_WORKSPACE_CHANGED,
        ] {
            hub.publish(name, &serde_json::json!({"terminalId": "hidden"}));
            assert!(events
                .try_recv()
                .unwrap()
                .for_viewer(Some(&empty))
                .unwrap()
                .contains(name));
        }
    }

    #[test]
    fn filtered_subscribers_skip_unsubscribed_output_without_lagging_broadcast() {
        let hub = Arc::new(RemoteEventHub::new());
        let mut viewer = hub.subscribe_filtered();
        viewer.set_subscriptions(["watched".to_owned()].into_iter().collect());

        // Far more chunks than EVENT_CHANNEL_CAPACITY from an unsubscribed terminal must not
        // overflow the broadcast channel or lag the watched terminal.
        for _ in 0..(EVENT_CHANNEL_CAPACITY + 256) {
            hub.publish_output("noisy", &serde_json::json!({"terminalId": "noisy", "data": "x"}));
        }
        hub.publish_output(
            "watched",
            &serde_json::json!({"terminalId": "watched", "data": "ok"}),
        );
        let frame = viewer
            .receiver
            .try_recv()
            .expect("watched output should arrive without lag");
        assert!(frame
            .for_viewer(Some(viewer.subscriptions()))
            .unwrap()
            .contains("\"ok\""));
        assert!(viewer.receiver.try_recv().is_err());

        // Adding a legacy unfiltered receiver resumes publishing all terminals so legacy clients
        // stay unaffected while filtered viewers still drop unsubscribed chunks locally.
        let mut legacy = hub.subscribe();
        hub.publish_output("noisy", &serde_json::json!({"terminalId": "noisy", "data": "legacy"}));
        assert!(legacy.try_recv().unwrap().for_viewer(None).unwrap().contains("\"legacy\""));
        assert!(viewer
            .receiver
            .try_recv()
            .unwrap()
            .for_viewer(Some(viewer.subscriptions()))
            .is_none());

        drop(viewer);
        assert!(hub.subscribed_terminals.lock().unwrap().is_empty());
        assert_eq!(hub.filtered_receivers.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn connected_clients_follow_the_registration_guard() {
        let hub = Arc::new(RemoteEventHub::new());
        assert_eq!(hub.connected_clients(), 0);

        let first = hub.register_client();
        let second = hub.register_client();
        assert_eq!(hub.connected_clients(), 2);

        drop(second);
        assert_eq!(hub.connected_clients(), 1);
        drop(first);
        assert_eq!(hub.connected_clients(), 0);
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn raw_response_bodies_become_byte_arrays() {
        assert_eq!(
            decode_response_body(InvokeResponseBody::Raw(vec![1, 2, 3])),
            serde_json::json!([1, 2, 3])
        );
        assert_eq!(
            decode_response_body(InvokeResponseBody::Json("{\"a\":1}".into())),
            serde_json::json!({ "a": 1 })
        );
        assert_eq!(
            decode_response_body(InvokeResponseBody::Json(String::new())),
            Value::Null
        );
    }
}
