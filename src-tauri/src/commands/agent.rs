use std::collections::HashMap;
use std::path::PathBuf;

use crate::runtime::State;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::account;
use crate::agent::{
    antigravity_settings, AgentAdapter, AgentInstallation, AgentLaunchSpec, AgentSession,
    AmpAdapter, AmpLaunchOptions, AntigravityAdapter, AntigravityLaunchOptions, AntigravityModel,
    ApprovalLevel, ClaudeBackgroundSession, ClaudeCodeAdapter, ClaudeLaunchOptions,
    ClaudePermissionMode, CodexCliAdapter, CodexLaunchOptions, GrokBuildAdapter, GrokLaunchOptions,
    KimiAdapter, KimiLaunchOptions, OpenCodeAdapter, OpenCodeLaunchOptions, PiAdapter,
    PiLaunchOptions,
};
use crate::config::{
    claude_launch_model, normalized_effort, AgentProtocol, CredentialStore, LaunchEnvironmentStore,
    ModelProfile, CLAUDE_EFFORT_LEVELS, CODEX_REASONING_EFFORT_LEVELS,
};
use crate::database::WorkspaceDatabase;
use crate::hooks::{toml_literal, HookEventStore};
use crate::network;

#[crate::runtime::command]
pub async fn detect_claude() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        ClaudeCodeAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn detect_codex() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        CodexCliAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn detect_opencode() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        OpenCodeAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn detect_pi() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        PiAdapter::new().detect().map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn scan_pi_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|profile| profile.agent_type == "pi")
        .collect::<Vec<_>>();
    let sessions = crate::runtime::async_runtime::spawn_blocking(move || {
        let mut sessions = Vec::new();
        for profile in profiles {
            account::prepare_managed_directory(&profile)?;
            let mut profile_sessions = match profile.config_dir.as_deref() {
                Some(config_dir) => PiAdapter::with_agent_dir(config_dir.into())
                    .list_sessions(project_path.as_deref()),
                None => PiAdapter::new().list_sessions(project_path.as_deref()),
            }
            .map_err(|error| error.to_string())?;
            for session in &mut profile_sessions {
                session.account_profile_id = Some(profile.id.clone());
                session.id = format!("pi:{}:{}", profile.id, session.native_session_id);
            }
            sessions.extend(profile_sessions);
        }
        sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
        Ok::<_, String>(sessions)
    })
    .await
    .map_err(|error| error.to_string())??;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command]
pub async fn detect_grok() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        GrokBuildAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn detect_amp() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        AmpAdapter::new().detect().map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn detect_kimi() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        KimiAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command(async)]
pub fn scan_claude_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?;
    let mut sessions = Vec::new();
    for profile in profiles
        .into_iter()
        .filter(|profile| profile.agent_type == "claude")
    {
        account::prepare_managed_directory(&profile)?;
        let mut profile_sessions = match profile.config_dir.as_deref() {
            Some(config_dir) => ClaudeCodeAdapter::with_config_dir(config_dir.into())
                .list_sessions(project_path.as_deref()),
            None => ClaudeCodeAdapter::new().list_sessions(project_path.as_deref()),
        }
        .map_err(|error| error.to_string())?;
        for session in &mut profile_sessions {
            session.account_profile_id = Some(profile.id.clone());
            session.id = format!("claude:{}:{}", profile.id, session.native_session_id);
        }
        sessions.extend(profile_sessions);
    }
    sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command(async)]
pub fn scan_codex_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?;
    let mut sessions = Vec::new();
    for profile in profiles
        .into_iter()
        .filter(|profile| profile.agent_type == "codex")
    {
        account::prepare_managed_directory(&profile)?;
        let mut profile_sessions = match profile.config_dir.as_deref() {
            Some(config_dir) => {
                CodexCliAdapter::with_home(config_dir.into()).list_sessions(project_path.as_deref())
            }
            None => CodexCliAdapter::new().list_sessions(project_path.as_deref()),
        }
        .map_err(|error| error.to_string())?;
        for session in &mut profile_sessions {
            session.account_profile_id = Some(profile.id.clone());
            session.id = format!("codex:{}:{}", profile.id, session.native_session_id);
        }
        sessions.extend(profile_sessions);
    }
    sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command]
pub async fn scan_opencode_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|profile| profile.agent_type == "opencode")
        .collect::<Vec<_>>();
    let sessions = crate::runtime::async_runtime::spawn_blocking(move || {
        let base_adapter = OpenCodeAdapter::new();
        let installation = base_adapter.detect().map_err(|error| error.to_string())?;
        if !installation.installed {
            return Ok(Vec::new());
        }
        let mut sessions = Vec::new();
        for profile in profiles {
            account::prepare_managed_directory(&profile)?;
            if let Some(config_dir) = profile.config_dir.as_deref() {
                if !PathBuf::from(config_dir)
                    .join("opencode")
                    .join("opencode.db")
                    .is_file()
                {
                    continue;
                }
            }
            let adapter = match profile.config_dir.as_deref() {
                Some(config_dir) => OpenCodeAdapter::with_data_home(config_dir.into()),
                None => OpenCodeAdapter::new(),
            };
            let mut profile_sessions = adapter
                .list_sessions(project_path.as_deref())
                .map_err(|error| error.to_string())?;
            for session in &mut profile_sessions {
                session.account_profile_id = Some(profile.id.clone());
                session.id = format!("opencode:{}:{}", profile.id, session.native_session_id);
            }
            sessions.extend(profile_sessions);
        }
        sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
        Ok::<_, String>(sessions)
    })
    .await
    .map_err(|error| error.to_string())??;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command]
pub async fn scan_grok_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|profile| profile.agent_type == "grok")
        .collect::<Vec<_>>();
    let sessions = crate::runtime::async_runtime::spawn_blocking(move || {
        let mut sessions = Vec::new();
        for profile in profiles {
            account::prepare_managed_directory(&profile)?;
            let mut profile_sessions = match profile.config_dir.as_deref() {
                Some(config_dir) => GrokBuildAdapter::with_home(config_dir.into())
                    .list_sessions(project_path.as_deref()),
                None => GrokBuildAdapter::new().list_sessions(project_path.as_deref()),
            }
            .map_err(|error| error.to_string())?;
            for session in &mut profile_sessions {
                session.account_profile_id = Some(profile.id.clone());
                session.id = format!("grok:{}:{}", profile.id, session.native_session_id);
            }
            sessions.extend(profile_sessions);
        }
        sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
        Ok::<_, String>(sessions)
    })
    .await
    .map_err(|error| error.to_string())??;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command]
pub async fn scan_kimi_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|profile| profile.agent_type == "kimi")
        .collect::<Vec<_>>();
    let sessions = crate::runtime::async_runtime::spawn_blocking(move || {
        let mut sessions = Vec::new();
        for profile in profiles {
            account::prepare_managed_directory(&profile)?;
            let mut profile_sessions = match profile.config_dir.as_deref() {
                Some(config_dir) => {
                    KimiAdapter::with_home(config_dir.into()).list_sessions(project_path.as_deref())
                }
                None => KimiAdapter::new().list_sessions(project_path.as_deref()),
            }
            .map_err(|error| error.to_string())?;
            for session in &mut profile_sessions {
                session.account_profile_id = Some(profile.id.clone());
                session.id = format!("kimi:{}:{}", profile.id, session.native_session_id);
            }
            sessions.extend(profile_sessions);
        }
        sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
        Ok::<_, String>(sessions)
    })
    .await
    .map_err(|error| error.to_string())??;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command(async)]
pub fn scan_amp_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
    hooks: State<'_, HookEventStore>,
) -> Result<Vec<AgentSession>, String> {
    let sessions = AmpAdapter::with_session_directory(hooks.amp_session_directory())
        .list_sessions(project_path.as_deref())
        .map_err(|error| error.to_string())?;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

#[crate::runtime::command(async)]
pub fn list_agent_sessions(
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    database
        .list_agent_sessions()
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn build_claude_launch_command(
    options: ClaudeLaunchOptions,
) -> Result<AgentLaunchSpec, String> {
    validate_claude_permission(
        options.auto_confirm,
        options.permission_mode,
        false,
        options.attach_short_id.is_some(),
    )?;
    ClaudeCodeAdapter::new()
        .build_launch_command(&options)
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn build_codex_launch_command(options: CodexLaunchOptions) -> Result<AgentLaunchSpec, String> {
    CodexCliAdapter::new()
        .build_launch_command(&options)
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn build_opencode_launch_command(
    options: OpenCodeLaunchOptions,
) -> Result<AgentLaunchSpec, String> {
    OpenCodeAdapter::new()
        .build_launch_command(&options)
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn build_grok_launch_command(options: GrokLaunchOptions) -> Result<AgentLaunchSpec, String> {
    GrokBuildAdapter::new()
        .build_launch_command(&options)
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn build_kimi_launch_command(options: KimiLaunchOptions) -> Result<AgentLaunchSpec, String> {
    KimiAdapter::new()
        .build_launch_command(&options)
        .map_err(|error| error.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareClaudeLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub name: Option<String>,
    pub profile_id: Option<String>,
    /// Explicit official model selected without a saved provider profile.
    pub model: Option<String>,
    pub mcp_profile_id: Option<String>,
    #[serde(default)]
    pub mcp_profile_ids: Vec<String>,
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub auto_confirm: bool,
    pub claude_permission_mode: Option<ClaudePermissionMode>,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
    /// Explicitly confirmed for this launch. Never infer this from a saved Auto preference.
    #[serde(default)]
    pub skip_permissions: bool,
    /// Branches the resumed conversation instead of reusing its id, for a session still running.
    #[serde(default)]
    pub fork_session: bool,
    /// Reconnects to a session the CLI still has running instead of starting a new process.
    pub attach_short_id: Option<String>,
    /// Overrides the profile's 1M context window for this terminal; absent keeps what it stores.
    #[serde(default, rename = "context1m")]
    pub context_1m: Option<bool>,
    /// Overrides the profile's reasoning depth for this terminal; absent keeps what it stores.
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareCodexLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    /// Self-updates must not silently open an unrelated empty conversation.
    #[serde(default)]
    pub require_session: bool,
    pub model: Option<String>,
    pub profile_id: Option<String>,
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub mcp_profile_ids: Vec<String>,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
    /// Overrides the profile's reasoning depth for this terminal; absent keeps what it stores.
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareOpenCodeLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub mcp_profile_ids: Vec<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
    #[serde(default)]
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparePiLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareGrokLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub new_session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareAmpLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    #[serde(flatten)]
    pub options: AmpLaunchOptions,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareKimiLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub account_profile_id: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareAntigravityLaunchRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub working_directory: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
    #[serde(default)]
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareAccountLoginRequest {
    pub terminal_id: String,
    pub workspace_id: Option<String>,
    pub account_profile_id: String,
}

const CLAUDE_SKIP_PERMISSIONS: &str = "--dangerously-skip-permissions";

fn is_custom_anthropic_endpoint(base_url: Option<&str>) -> bool {
    let Some(raw) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    !url::Url::parse(raw)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("api.anthropic.com"))
}

// Third-party gateways may not serve Claude's Auto classifier. Apply this also to
// restored legacy Auto requests, but never inject permissions into an attached CLI.
fn effective_claude_permission(
    request: &PrepareClaudeLaunchRequest,
    base_url: Option<&str>,
) -> Result<Option<ClaudePermissionMode>, String> {
    match claude_permission(request)? {
        Some(ClaudePermissionMode::Auto) if is_custom_anthropic_endpoint(base_url) =>
            Ok(Some(ClaudePermissionMode::AcceptEdits)),
        mode => Ok(mode),
    }
}

fn claude_permission(
    request: &PrepareClaudeLaunchRequest,
) -> Result<Option<ClaudePermissionMode>, String> {
    if let Some(level) = request.approval_level {
        if request.attach_short_id.is_some() {
            return Ok(None);
        }
        return Ok(Some(ClaudePermissionMode::from_level(level)));
    }
    validate_claude_permission(
        request.auto_confirm,
        request.claude_permission_mode,
        request.skip_permissions,
        request.attach_short_id.is_some(),
    )
}

fn validate_claude_permission(
    auto_confirm: bool,
    selected: Option<ClaudePermissionMode>,
    skip: bool,
    attach: bool,
) -> Result<Option<ClaudePermissionMode>, String> {
    if auto_confirm && selected.is_some() {
        return Err("请选择一种 Claude 权限模式。".into());
    }
    let mode = selected.or(auto_confirm.then_some(ClaudePermissionMode::Auto));
    if skip && mode.is_some() {
        return Err("跳过权限检查不能与其他权限模式同时使用。".into());
    }
    if attach && (skip || mode.is_some()) {
        return Err("接管后台会话会沿用原权限。如需更改权限，请分叉副本。".into());
    }
    Ok(mode)
}

/// Stash an initial prompt only when this CLI advertises the required syntax.
fn record_agent_launch(
    store: &LaunchEnvironmentStore,
    terminal_id: String,
    environment: HashMap<String, String>,
    mut spec: AgentLaunchSpec,
    help_arguments: &[&str],
    prompt_argument: &str,
    once_flag: Option<&str>,
) -> Result<AgentLaunchSpec, String> {
    let mut one_shot_arguments = None;
    if let Some(base) = spec.base_command.take() {
        let arguments = spec.command.strip_prefix(&base).filter(|arguments| {
            !arguments.is_empty()
                && crate::agent::native_prompt_supported(
                    std::path::Path::new(&spec.executable_path),
                    help_arguments,
                    prompt_argument,
                    arguments,
                )
        });
        if let Some(arguments) = arguments {
            one_shot_arguments = Some((base.clone(), arguments.to_owned()));
            spec.base_command = Some(base);
        } else {
            spec.command = base;
            spec.initial_prompt_handled = false;
        }
    }
    // Keep the flag out of both serialized commands. The PTY consumes this suffix once,
    // after MCP setup and before the optional positional prompt, for this exact command.
    if let Some(flag) = once_flag {
        let (_, suffix) =
            one_shot_arguments.get_or_insert_with(|| (spec.command.clone(), String::new()));
        suffix.insert_str(0, &format!(" {flag}"));
    }
    store
        .put_launch(terminal_id, environment, one_shot_arguments)
        .map_err(|error| error.to_string())?;
    Ok(spec)
}

#[crate::runtime::command(async)]
pub fn prepare_claude_launch(
    request: PrepareClaudeLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    hooks: State<'_, HookEventStore>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
) -> Result<AgentLaunchSpec, String> {
    let profiles = database
        .list_model_profiles()
        .map_err(|error| error.to_string())?;
    let profile = select_profile(&profiles, request.profile_id.as_deref(), |profile| {
        profile.claude_enabled
    });
    let runtime = hooks
        .prepare_claude_runtime(&request.terminal_id)
        .map_err(|error| error.to_string())?;
    let selected_mcp_ids =
        collect_mcp_profile_ids(request.mcp_profile_id.as_deref(), &request.mcp_profile_ids);
    let mcp_config_path = if selected_mcp_ids.is_empty() {
        None
    } else {
        let servers = load_mcp_profile_servers(&database, &selected_mcp_ids)?;
        let merged = serde_json::to_string(&json!({ "mcpServers": servers }))
            .map_err(|error| error.to_string())?;
        Some(
            hooks
                .write_mcp_config(&request.terminal_id, &merged)
                .map_err(|error| error.to_string())?,
        )
    };
    // The launch dialog may override what the profile stores, for this one terminal. Both
    // settings are fixed at launch: neither the context window nor the effort can be changed
    // afterwards without restarting the CLI.
    let context_1m = request.context_1m.unwrap_or_else(|| {
        profile
            .as_ref()
            .is_some_and(|profile| profile.claude_context_1m)
    });
    let effort = normalized_effort(
        request.effort.as_deref().unwrap_or_else(|| {
            profile
                .as_ref()
                .map_or("", |profile| profile.claude_effort.as_str())
        }),
        &CLAUDE_EFFORT_LEVELS,
    );
    let model = claude_launch_model(
        request
            .model
            .as_deref()
            .filter(|model| !model.trim().is_empty())
            .unwrap_or_else(|| {
                profile
                    .as_ref()
                    .map_or("", |profile| profile.claude_model.as_str())
            }),
        context_1m,
    );

    let mut environment =
        account_profile_environment(&database, request.account_profile_id.as_deref(), "claude")?;
    environment.extend(claude_profile_environment(profile.as_ref(), context_1m));
    if let Some(profile) = profile.as_ref() {
        if let Some(target) = profile.credential_target.as_deref() {
            let token = credentials
                .get_optional(target)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| {
                    format!(
                        "模型 Profile「{}」的 API Key 不存在或已失效，请在设置中重新输入并保存。",
                        profile.name
                    )
                })?;
            environment.insert("ANTHROPIC_AUTH_TOKEN".into(), token);
        }
    }
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    let base_url = environment.get("ANTHROPIC_BASE_URL").cloned()
        .or_else(|| std::env::var("ANTHROPIC_BASE_URL").ok());
    let permission_mode = effective_claude_permission(&request, base_url.as_deref())?;
    let claude_config_dir = environment.get("CLAUDE_CONFIG_DIR").map(PathBuf::from);
    log_proxy_environment(&environment);

    let adapter = claude_config_dir
        .map(ClaudeCodeAdapter::with_config_dir)
        .unwrap_or_else(ClaudeCodeAdapter::new);
    let build_options = |mode: Option<ClaudePermissionMode>| ClaudeLaunchOptions {
        initial_prompt: request.initial_prompt.clone(),
        session_id: request.session_id.clone(),
        name: request.name.clone(),
        model: (!model.is_empty()).then(|| model.clone()),
        effort: (!effort.is_empty()).then(|| effort.clone()),
        settings_path: Some(runtime.settings_path.clone()),
        mcp_config_path: mcp_config_path.clone(),
        auto_confirm: false,
        permission_mode: mode,
        approval_level: None,
        fork_session: request.fork_session,
        attach_short_id: request.attach_short_id.clone(),
    };
    let mut spec = adapter
        .build_launch_command(&build_options(permission_mode))
        .map_err(|error| error.to_string())?;
    let mut verified_flag = permission_mode
        .map(ClaudePermissionMode::argument)
        .or((request.approval_level.is_none() && request.skip_permissions)
            .then_some(CLAUDE_SKIP_PERMISSIONS));
    if let Some(level) = request.approval_level {
        if request.attach_short_id.is_none() {
            match level {
                ApprovalLevel::Manual => {
                    if !crate::agent::supports_permission(
                        &spec,
                        ClaudePermissionMode::Manual.argument(),
                    ) {
                        let fallback = if crate::agent::supports_permission(
                            &spec,
                            ClaudePermissionMode::Default.argument(),
                        ) {
                            Some(ClaudePermissionMode::Default)
                        } else {
                            None
                        };
                        spec = adapter
                            .build_launch_command(&build_options(fallback))
                            .map_err(|error| error.to_string())?;
                        verified_flag = fallback.map(ClaudePermissionMode::argument);
                    }
                }
                ApprovalLevel::Auto => {
                    if permission_mode == Some(ClaudePermissionMode::Auto)
                        && !crate::agent::supports_permission(
                            &spec,
                            ClaudePermissionMode::Auto.argument(),
                        )
                    {
                        spec = adapter
                            .build_launch_command(&build_options(Some(
                                ClaudePermissionMode::AcceptEdits,
                            )))
                            .map_err(|error| error.to_string())?;
                        verified_flag = Some(ClaudePermissionMode::AcceptEdits.argument());
                    }
                }
                ApprovalLevel::Full => {}
            }
        }
    }
    crate::agent::verify_permission(&spec, verified_flag)?;
    let once_skip = (request.approval_level.is_none() && request.skip_permissions)
        .then_some(CLAUDE_SKIP_PERMISSIONS);
    record_agent_launch(
        &launch_environment,
        request.terminal_id,
        environment,
        spec,
        &[],
        "[prompt]",
        once_skip,
    )
}

/**
 * The Claude session still running under this id, if the CLI has one.
 *
 * Claude Code keeps a session alive when its terminal goes away, and then refuses to resume it in
 * place. Callers check this before resuming so they can stop an idle one and hand a busy one back
 * to the user rather than launching a terminal that exits on a message.
 */
#[crate::runtime::command]
pub async fn inspect_claude_background_session(
    session_id: String,
) -> Result<Option<ClaudeBackgroundSession>, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        ClaudeCodeAdapter::new().background_session(&session_id)
    })
    .await
    .map_err(|error| error.to_string())
}

/// Inspect one desktop restore batch with a single CLI process.
#[cfg(feature = "desktop")]
#[crate::runtime::command]
pub async fn inspect_claude_background_sessions(
    session_ids: Vec<String>,
) -> Result<Vec<ClaudeBackgroundSession>, String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        let mut running = ClaudeCodeAdapter::new()
            .background_sessions()
            .unwrap_or_default();
        running.retain(|session| {
            session_ids
                .iter()
                .any(|id| id.eq_ignore_ascii_case(&session.session_id))
        });
        running
    })
    .await
    .map_err(|error| error.to_string())
}

/// Ends a background session so its id can be resumed in a Termexo terminal again.
#[crate::runtime::command]
pub async fn stop_claude_background_session(short_id: String) -> Result<(), String> {
    crate::runtime::async_runtime::spawn_blocking(move || {
        ClaudeCodeAdapter::new()
            .stop_background_session(&short_id)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command(async)]
pub fn prepare_codex_launch(
    request: PrepareCodexLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let profiles = database
        .list_model_profiles()
        .map_err(|error| error.to_string())?;
    let profile = select_profile(&profiles, request.profile_id.as_deref(), |profile| {
        profile.codex_enabled
    });
    let mut environment =
        account_profile_environment(&database, request.account_profile_id.as_deref(), "codex")?;

    if let Some(profile) = profile.as_ref() {
        if let Some(target) = profile.credential_target.as_deref() {
            let token = credentials
                .get_optional(target)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| {
                    format!(
                        "模型 Profile「{}」的 API Key 不存在或已失效，请在设置中重新输入并保存。",
                        profile.name
                    )
                })?;
            environment.insert("OPENAI_API_KEY".into(), token);
        }
    }
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    environment.extend(hooks.codex_hook_environment(&request.terminal_id));
    // The account decides which home the CLI reads its config and sessions from, so the same one
    // has to name the notify program Termexo's override stands in for, and answer whether the
    // session being resumed is still there.
    let adapter = match environment.get("CODEX_HOME") {
        Some(home) => CodexCliAdapter::with_home(home.into()),
        None => CodexCliAdapter::new(),
    };
    let resume_path = match request.session_id.as_deref() {
        Some(session_id) => adapter
            .resumable_transcript_path(session_id)
            .map_err(|error| error.to_string())?,
        None => None,
    };
    if request.require_session && resume_path.is_none() {
        return Err("The Codex session is unavailable for this account.".into());
    }
    let notify_config = hooks
        .codex_notify_config(&request.terminal_id, &adapter.configured_notify_command())
        .map_err(|error| error.to_string())?;
    let hook_configs = hooks
        .codex_hook_configs()
        .map_err(|error| error.to_string())?;
    let effective_model = request
        .model
        .filter(|value| !value.trim().is_empty())
        .or_else(|| profile.as_ref().map(|profile| profile.codex_model.clone()));
    let mut provider_configs = codex_provider_configs(profile.as_ref())?;
    if let (Some(profile), Some(model)) = (profile.as_ref(), effective_model.as_deref()) {
        if let Some(metadata) = codex_model_metadata(profile, model) {
            let catalog_path = hooks
                .write_codex_model_catalog(&request.terminal_id, &metadata.catalog)
                .map_err(|error| error.to_string())?;
            provider_configs.push(format!(
                "model_catalog_json={}",
                toml_literal(&catalog_path).map_err(|error| error.to_string())?
            ));
            provider_configs.push(format!("model_context_window={}", metadata.context_window));
        }
    }
    let reasoning_effort = normalized_effort(
        request.reasoning_effort.as_deref().unwrap_or_else(|| {
            profile
                .as_ref()
                .map_or("", |profile| profile.codex_reasoning_effort.as_str())
        }),
        &CODEX_REASONING_EFFORT_LEVELS,
    );
    if !reasoning_effort.is_empty() {
        provider_configs.push(format!(
            "model_reasoning_effort={}",
            toml_literal(&reasoning_effort).map_err(|error| error.to_string())?
        ));
    }
    if !request.mcp_profile_ids.is_empty() {
        let servers = load_mcp_profile_servers(&database, &request.mcp_profile_ids)?;
        provider_configs.extend(codex_mcp_server_configs(&servers)?);
    }
    log_proxy_environment(&environment);
    // A resume the CLI cannot satisfy is not a recoverable state: it prints "No saved session
    // found" and exits, leaving the terminal at a shell prompt with no agent in it. Starting a
    // fresh session is the outcome the user can still work in.
    let session_id = request.session_id.filter(|session_id| {
        let exists = resume_path.is_some();
        if !exists {
            tracing::warn!(
                target: "termexo::agent",
                terminal_id = %request.terminal_id,
                "Codex 会话 {session_id} 已不存在，改为开始新会话"
            );
        }
        exists
    });
    hooks.forget_codex_rollout(&request.terminal_id);
    if let (Some(session_id), Some(path)) = (session_id.as_deref(), resume_path) {
        if let Err(error) = hooks.watch_codex_rollout(&request.terminal_id, session_id, path) {
            tracing::warn!(%error, "Could not watch Codex rollout status");
        }
    }
    let help_arguments: &[&str] = if session_id.is_some() {
        &["resume"]
    } else {
        &[]
    };
    let build_codex_options = |approval_level: Option<ApprovalLevel>| CodexLaunchOptions {
        initial_prompt: request.initial_prompt.clone(),
        session_id: session_id.clone(),
        model: effective_model.clone(),
        notify_config: Some(notify_config.clone()),
        hook_configs: hook_configs.clone(),
        provider_configs: provider_configs.clone(),
        auto_confirm: request.auto_confirm,
        approval_level,
    };
    let mut spec = adapter
        .build_launch_command(&build_codex_options(request.approval_level))
        .map_err(|error| error.to_string())?;
    let verified_flag = match request.approval_level {
        Some(ApprovalLevel::Full) => Some(crate::agent::CODEX_FULL_APPROVAL),
        Some(ApprovalLevel::Auto) => Some(crate::agent::CODEX_AUTO_CONFIRM),
        Some(ApprovalLevel::Manual) => {
            if crate::agent::supports_permission(&spec, crate::agent::CODEX_MANUAL_APPROVAL) {
                Some(crate::agent::CODEX_MANUAL_APPROVAL)
            } else {
                spec = adapter
                    .build_launch_command(&build_codex_options(None))
                    .map_err(|error| error.to_string())?;
                None
            }
        }
        None => request
            .auto_confirm
            .then_some(crate::agent::CODEX_AUTO_CONFIRM),
    };
    crate::agent::verify_permission(&spec, verified_flag)?;
    record_agent_launch(
        &launch_environment,
        request.terminal_id,
        environment,
        spec,
        help_arguments,
        "[PROMPT]",
        None,
    )
}

#[crate::runtime::command(async)]
pub fn list_codex_models(
    account_profile_id: Option<String>,
    working_directory: Option<String>,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
) -> Result<Value, String> {
    let executable = CodexCliAdapter::new()
        .detect()
        .map_err(|e| e.to_string())?
        .executable_path
        .ok_or("未安装 Codex CLI")?;
    let mut command = crate::process::hidden_command("node");
    command.args([
        "--input-type=module",
        "-e",
        include_str!("codex-catalog.mjs"),
        &executable,
    ]);
    command.envs(account_profile_environment(
        &database,
        account_profile_id.as_deref(),
        "codex",
    )?);
    command.envs(network_environment(&database, &credentials, None)?);
    if let Some(directory) = working_directory.filter(|directory| !directory.trim().is_empty()) {
        command.current_dir(directory);
    }
    let output = crate::process::run_with_timeout(&mut command, std::time::Duration::from_secs(22))
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().into());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
}

#[crate::runtime::command(async)]
pub fn prepare_opencode_launch(
    request: PrepareOpenCodeLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let mut environment = opencode_launch_environment(
        &database,
        &credentials,
        &hooks,
        &request.terminal_id,
        request.workspace_id.as_deref(),
        request.session_id.as_deref(),
        request.account_profile_id.as_deref(),
        request.approval_level,
        &OpenCodeAdapter::new(),
    )?;
    if !request.mcp_profile_ids.is_empty() {
        let servers = load_mcp_profile_servers(&database, &request.mcp_profile_ids)?;
        merge_opencode_mcp_servers(&mut environment, &servers)?;
    }
    log_proxy_environment(&environment);
    let spec = OpenCodeAdapter::new()
        .build_launch_command(&OpenCodeLaunchOptions {
            initial_prompt: request.initial_prompt,
            session_id: request.session_id,
            model: request.model,
            continue_last: request.continue_last,
            auto_confirm: request.auto_confirm,
            approval_level: request.approval_level,
        })
        .map_err(|error| error.to_string())?;
    let verified_flag = match request.approval_level {
        Some(ApprovalLevel::Full) => Some(crate::agent::OPENCODE_AUTO_CONFIRM),
        Some(ApprovalLevel::Auto | ApprovalLevel::Manual) => None,
        None => request
            .auto_confirm
            .then_some(crate::agent::OPENCODE_AUTO_CONFIRM),
    };
    crate::agent::verify_permission(&spec, verified_flag)?;
    record_agent_launch(
        &launch_environment,
        request.terminal_id,
        environment,
        spec,
        &[],
        "--prompt",
        None,
    )
}

fn collect_mcp_profile_ids(single: Option<&str>, many: &[String]) -> Vec<String> {
    let mut ids = Vec::new();
    for id in single.into_iter().chain(many.iter().map(String::as_str)) {
        let trimmed = id.trim();
        if !trimmed.is_empty() && !ids.iter().any(|existing| existing == trimmed) {
            ids.push(trimmed.to_owned());
        }
    }
    ids
}

fn load_mcp_profile_servers(
    database: &WorkspaceDatabase,
    profile_ids: &[String],
) -> Result<serde_json::Map<String, Value>, String> {
    let mut merged = serde_json::Map::new();
    for profile_id in profile_ids {
        let profile = database
            .find_mcp_profile(profile_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("MCP Profile 不存在: {profile_id}"))?;
        let parsed: Value = serde_json::from_str(&profile.config_json)
            .map_err(|error| format!("MCP Profile「{}」JSON 无效: {error}", profile.name))?;
        let servers = parsed
            .get("mcpServers")
            .and_then(Value::as_object)
            .or_else(|| parsed.as_object())
            .ok_or_else(|| format!("MCP Profile「{}」必须为 JSON 对象", profile.name))?;
        for (name, spec) in servers {
            merged.insert(name.clone(), spec.clone());
        }
    }
    Ok(merged)
}

fn codex_mcp_server_configs(
    servers: &serde_json::Map<String, Value>,
) -> Result<Vec<String>, String> {
    let mut configs = Vec::new();
    for (name, spec) in servers {
        let Some(object) = spec.as_object() else {
            continue;
        };
        let mut fields = Vec::new();
        if let Some(url) = object.get("url").and_then(Value::as_str) {
            fields.push(format!(
                "url={}",
                toml_literal(url).map_err(|error| error.to_string())?
            ));
            if let Some(headers) = object.get("headers").and_then(Value::as_object) {
                let mut pairs = Vec::new();
                for (key, value) in headers {
                    if let Some(text) = value.as_str() {
                        pairs.push(format!(
                            "{}={}",
                            toml_literal(key).map_err(|error| error.to_string())?,
                            toml_literal(text).map_err(|error| error.to_string())?
                        ));
                    }
                }
                if !pairs.is_empty() {
                    fields.push(format!("http_headers={{{}}}", pairs.join(", ")));
                }
            }
        } else if let Some(command) = object.get("command").and_then(Value::as_str) {
            fields.push(format!(
                "command={}",
                toml_literal(command).map_err(|error| error.to_string())?
            ));
            if let Some(args) = object.get("args").and_then(Value::as_array) {
                let mut items = Vec::new();
                for arg in args {
                    if let Some(text) = arg.as_str() {
                        items.push(toml_literal(text).map_err(|error| error.to_string())?);
                    }
                }
                fields.push(format!("args=[{}]", items.join(", ")));
            }
        } else {
            continue;
        }
        fields.push("enabled=true".into());
        let key = toml_literal(name).map_err(|error| error.to_string())?;
        configs.push(format!("mcp_servers.{key}={{{}}}", fields.join(", ")));
    }
    Ok(configs)
}

fn merge_opencode_mcp_servers(
    environment: &mut HashMap<String, String>,
    servers: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    if servers.is_empty() {
        return Ok(());
    }
    let mut config: Value = match environment.get("OPENCODE_CONFIG_CONTENT") {
        Some(value) => serde_json::from_str(value)
            .map_err(|error| format!("Invalid OpenCode config: {error}"))?,
        None => json!({}),
    };
    let config_obj = config
        .as_object_mut()
        .ok_or("OpenCode config must be an object")?;
    let v2 = config_obj.contains_key("plugins")
        || config_obj
            .get("mcp")
            .and_then(|mcp| mcp.get("servers"))
            .is_some();
    let mcp = config_obj
        .entry("mcp")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("OpenCode mcp must be an object")?;
    let target = if v2 {
        mcp.entry("servers")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("OpenCode mcp.servers must be an object")?
    } else {
        mcp
    };
    for (name, spec) in servers {
        let Some(object) = spec.as_object() else {
            continue;
        };
        let entry = if let Some(url) = object.get("url").and_then(Value::as_str) {
            let mut item = serde_json::Map::new();
            item.insert("type".into(), json!("remote"));
            item.insert("url".into(), json!(url));
            if let Some(headers) = object.get("headers") {
                item.insert("headers".into(), headers.clone());
            }
            if v2 {
                item.insert("disabled".into(), json!(false));
            } else {
                item.insert("enabled".into(), json!(true));
            }
            Value::Object(item)
        } else if let Some(command) = object.get("command").and_then(Value::as_str) {
            let mut cmd = vec![command.to_owned()];
            if let Some(args) = object.get("args").and_then(Value::as_array) {
                for arg in args {
                    if let Some(text) = arg.as_str() {
                        cmd.push(text.to_owned());
                    }
                }
            }
            if v2 {
                json!({ "type": "local", "command": cmd, "disabled": false })
            } else {
                json!({ "type": "local", "command": cmd, "enabled": true })
            }
        } else {
            continue;
        };
        target.insert(name.clone(), entry);
    }
    environment.insert(
        "OPENCODE_CONFIG_CONTENT".into(),
        serde_json::to_string(&config).map_err(|error| error.to_string())?,
    );
    Ok(())
}

fn merge_opencode_approval_level(
    environment: &mut HashMap<String, String>,
    approval_level: Option<ApprovalLevel>,
) -> Result<(), String> {
    let Some(level) = approval_level else {
        return Ok(());
    };
    if level == ApprovalLevel::Full {
        return Ok(());
    }
    let mut config: Value = match environment.get("OPENCODE_CONFIG_CONTENT") {
        Some(value) => serde_json::from_str(value)
            .map_err(|error| format!("Invalid OpenCode config: {error}"))?,
        None => json!({}),
    };
    let config_obj = config
        .as_object_mut()
        .ok_or("OpenCode config must be an object")?;
    let v2 = config_obj.contains_key("plugins")
        || config_obj.contains_key("permissions")
        || config_obj
            .get("mcp")
            .and_then(|mcp| mcp.get("servers"))
            .is_some();
    let edit_effect = match level {
        ApprovalLevel::Auto => "allow",
        ApprovalLevel::Manual => "ask",
        ApprovalLevel::Full => "allow",
    };
    if v2 {
        let rules = config_obj
            .entry("permissions")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or("OpenCode permissions must be an array")?;
        rules.push(json!({ "action": "edit", "resource": "*", "effect": edit_effect }));
        rules.push(json!({ "action": "shell", "resource": "*", "effect": "ask" }));
    } else {
        let perm = config_obj
            .entry("permission")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("OpenCode permission must be an object")?;
        perm.insert("edit".into(), json!(edit_effect));
        perm.insert("bash".into(), json!("ask"));
    }
    environment.insert(
        "OPENCODE_CONFIG_CONTENT".into(),
        serde_json::to_string(&config).map_err(|error| error.to_string())?,
    );
    Ok(())
}

#[crate::runtime::command(async)]
pub fn prepare_pi_launch(
    request: PreparePiLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let extension_path = hooks
        .prepare_pi_runtime(&request.terminal_id)
        .map_err(|error| error.to_string())?;
    let mut environment =
        account_profile_environment(&database, request.account_profile_id.as_deref(), "pi")?;
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    let adapter = match environment.get("PI_CODING_AGENT_DIR") {
        Some(agent_dir) => PiAdapter::with_agent_dir(agent_dir.into()),
        None => PiAdapter::new(),
    };
    // Pi's --approve flags control project trust. Tool approvals live in our extension.
    // Older clients may only send the level during preparation. create_terminal
    // reapplies an explicit level after merging overrides and on direct restores.
    if let Some(level) = request.approval_level {
        environment.insert("TERMEXO_PI_APPROVAL".into(), level.as_str().into());
    }
    let launch = adapter
        .build_launch_command(&PiLaunchOptions {
            session_id: request.session_id,
            model: request.model,
            continue_last: request.continue_last,
            extension_path: Some(extension_path),
        })
        .map_err(|error| error.to_string())?;
    launch_environment
        .put(request.terminal_id, environment)
        .map_err(|error| error.to_string())?;
    Ok(launch)
}

#[crate::runtime::command(async)]
pub fn prepare_grok_launch(
    request: PrepareGrokLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let mut environment =
        account_profile_environment(&database, request.account_profile_id.as_deref(), "grok")?;
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    environment.extend(
        hooks
            .prepare_grok_runtime(&request.terminal_id)
            .map_err(|error| error.to_string())?,
    );
    let build_grok = |approval_level: Option<ApprovalLevel>| GrokLaunchOptions {
        session_id: request.session_id.clone(),
        new_session_id: request.new_session_id.clone(),
        model: request.model.clone(),
        continue_last: request.continue_last,
        auto_confirm: request.auto_confirm,
        approval_level,
    };
    let adapter = GrokBuildAdapter::new();
    let mut spec = adapter
        .build_launch_command(&build_grok(request.approval_level))
        .map_err(|error| error.to_string())?;
    let verified_flag = match request.approval_level {
        Some(ApprovalLevel::Full) => Some(crate::agent::GROK_AUTO_CONFIRM),
        Some(ApprovalLevel::Auto) => Some(crate::agent::GROK_AUTO_MODE),
        Some(ApprovalLevel::Manual) => {
            if crate::agent::supports_permission(&spec, crate::agent::GROK_MANUAL_MODE) {
                Some(crate::agent::GROK_MANUAL_MODE)
            } else {
                spec = adapter
                    .build_launch_command(&build_grok(None))
                    .map_err(|error| error.to_string())?;
                None
            }
        }
        None => request
            .auto_confirm
            .then_some(crate::agent::GROK_AUTO_CONFIRM),
    };
    crate::agent::verify_permission(&spec, verified_flag)?;
    launch_environment
        .put(request.terminal_id, environment)
        .map_err(|error| error.to_string())?;
    Ok(spec)
}

#[crate::runtime::command(async)]
pub fn prepare_amp_launch(
    request: PrepareAmpLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let launch = AmpAdapter::new()
        .build_launch_command(&request.options)
        .map_err(|error| error.to_string())?;
    let environment = amp_launch_environment(
        &database,
        &credentials,
        &hooks,
        &request.terminal_id,
        request.workspace_id.as_deref(),
        request.options.approval_level,
    )?;
    launch_environment
        .put(request.terminal_id, environment)
        .map_err(|error| error.to_string())?;
    Ok(launch)
}

fn amp_launch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    hooks: &HookEventStore,
    terminal_id: &str,
    workspace_id: Option<&str>,
    approval_level: Option<ApprovalLevel>,
) -> Result<HashMap<String, String>, String> {
    let mut environment = network_environment(database, credentials, workspace_id)?;
    match hooks.prepare_amp_runtime(terminal_id) {
        Ok(hook_env) => environment.extend(hook_env),
        Err(error) => tracing::warn!(terminal_id, %error, "Amp status integration unavailable"),
    }
    if let Some(path) = hooks
        .prepare_amp_settings(terminal_id, approval_level)
        .map_err(|error| format!("无法应用 Amp 审批设置：{error}"))?
    {
        environment.insert("AMP_SETTINGS_FILE".into(), path);
    }
    Ok(environment)
}

#[crate::runtime::command(async)]
pub fn prepare_kimi_launch(
    request: PrepareKimiLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let mut environment =
        account_profile_environment(&database, request.account_profile_id.as_deref(), "kimi")?;
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    let kimi_home = environment.get("KIMI_CODE_HOME").map(PathBuf::from);
    if let Ok(hook_env) = hooks.prepare_kimi_runtime(&request.terminal_id, kimi_home.as_deref()) {
        environment.extend(hook_env);
    }
    let spec = KimiAdapter::new()
        .build_launch_command(&KimiLaunchOptions {
            session_id: request.session_id,
            model: request.model,
            continue_last: request.continue_last,
            auto_confirm: request.auto_confirm,
            approval_level: request.approval_level,
        })
        .map_err(|error| error.to_string())?;
    let verified_flag = match request.approval_level {
        Some(ApprovalLevel::Full) => Some(crate::agent::KIMI_AUTO_CONFIRM),
        Some(ApprovalLevel::Auto) => Some(crate::agent::KIMI_YOLO_MODE),
        Some(ApprovalLevel::Manual) => None,
        None => request
            .auto_confirm
            .then_some(crate::agent::KIMI_AUTO_CONFIRM),
    };
    crate::agent::verify_permission(&spec, verified_flag)?;
    launch_environment
        .put(request.terminal_id, environment)
        .map_err(|error| error.to_string())?;
    Ok(spec)
}

#[crate::runtime::command]
pub async fn detect_antigravity() -> Result<AgentInstallation, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        AntigravityAdapter::new()
            .detect()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[crate::runtime::command]
pub async fn scan_antigravity_sessions(
    project_path: Option<String>,
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AgentSession>, String> {
    let sessions = crate::runtime::async_runtime::spawn_blocking(move || {
        let adapter = AntigravityAdapter::new();
        let installation = adapter.detect().map_err(|error| error.to_string())?;
        if !installation.installed {
            return Ok(Vec::new());
        }
        adapter
            .list_sessions(project_path.as_deref())
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())??;
    database
        .save_agent_sessions(&sessions)
        .map_err(|error| error.to_string())?;
    Ok(sessions)
}

/// The models this installation offers, for the launch dialog's picker.
#[crate::runtime::command]
pub async fn list_antigravity_models() -> Result<Vec<AntigravityModel>, String> {
    crate::runtime::async_runtime::spawn_blocking(|| {
        AntigravityAdapter::new()
            .list_models()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Configures Termexo's Antigravity status feed for one terminal launch or relaunch.
///
/// Modern `agy` binaries support `--settings <path>`, so Termexo generates a per-terminal settings
/// file merging the user's custom `statusLine` (and any existing `--settings` override) without
/// modifying `~/.gemini/antigravity-cli/settings.json`, and restores any legacy global entry written
/// by an older Termexo. Older `agy` binaries fall back to global installation, but never overwrite a
/// user's own `statusLine`.
pub(crate) fn ensure_antigravity_status_feed(
    hooks: &HookEventStore,
    terminal_id: &str,
    command: &mut Option<String>,
    environment: &mut HashMap<String, String>,
) {
    let adapter = AntigravityAdapter::new();
    if adapter.supports_settings_flag() {
        match antigravity_settings::restore_legacy_status_line() {
            Ok(true) => {
                tracing::info!("已自动清理 Antigravity 全局配置中的旧版 Termexo statusLine")
            }
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, "无法恢复 Antigravity 全局 statusLine 配置"),
        }
        let base_override = command
            .as_deref()
            .and_then(AntigravityAdapter::extract_settings_arg)
            .filter(|existing| !hooks.is_termexo_antigravity_settings_path(existing))
            .and_then(|existing| antigravity_settings::parse_settings_override(&existing));
        match hooks.prepare_antigravity_runtime(terminal_id, base_override.as_ref()) {
            Ok(runtime) => {
                HookEventStore::apply_antigravity_status_environment(environment, &runtime);
                if let Some(cmd) = command.as_mut() {
                    AntigravityAdapter::ensure_settings_arg(cmd, &runtime.settings_path);
                }
            }
            Err(error) => {
                tracing::warn!(%error, terminal_id, "无法生成 Antigravity 会话配置，跳过状态回传");
            }
        }
        return;
    }

    ensure_legacy_antigravity_status_feed();
}

fn ensure_legacy_antigravity_status_feed() {
    let feed = match antigravity_settings::describe() {
        Ok(feed) => feed,
        Err(error) => {
            tracing::warn!(%error, "无法读取 Antigravity 配置，跳过状态回传的安装");
            return;
        }
    };
    if feed.foreign_status_line {
        tracing::info!(
            settings_path = %feed.settings_path,
            "当前 Antigravity CLI 不支持 --settings，保留用户自定义 statusLine，不进行覆写"
        );
        return;
    }
    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let written = if feed.installed {
        antigravity_settings::refresh(&executable).map(|_| ())
    } else {
        antigravity_settings::install(&executable).map(|_| ())
    };
    if let Err(error) = written {
        tracing::warn!(%error, "无法写入 Antigravity 状态回传配置");
    }
}

#[crate::runtime::command(async)]
pub fn prepare_antigravity_launch(
    request: PrepareAntigravityLaunchRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
    hooks: State<'_, HookEventStore>,
) -> Result<AgentLaunchSpec, String> {
    let mut environment = antigravity_launch_environment(
        &database,
        &credentials,
        &hooks,
        &request.terminal_id,
        request.workspace_id.as_deref(),
    )?;
    // The CLI stops to ask about an unfamiliar workspace on first launch, which in a terminal
    // opened to do something else is the last thing the user expects to deal with.
    if let Some(directory) = request.working_directory.as_deref() {
        if let Err(error) = antigravity_settings::trust_workspace(directory) {
            tracing::warn!(%error, "无法将工作目录写入 Antigravity 的信任列表");
        }
    }
    let mut spec = AntigravityAdapter::new()
        .build_launch_command(&AntigravityLaunchOptions {
            initial_prompt: request.initial_prompt,
            session_id: request.session_id,
            model: request.model,
            effort: request.effort,
            settings_path: None,
            continue_last: request.continue_last,
            auto_confirm: request.auto_confirm,
            approval_level: request.approval_level,
        })
        .map_err(|error| error.to_string())?;
    let verified_flag = match request.approval_level {
        Some(ApprovalLevel::Full) => Some(crate::agent::ANTIGRAVITY_AUTO_CONFIRM),
        Some(ApprovalLevel::Auto) => Some(crate::agent::ANTIGRAVITY_AUTO_MODE),
        Some(ApprovalLevel::Manual) => None,
        None => request
            .auto_confirm
            .then_some(crate::agent::ANTIGRAVITY_AUTO_CONFIRM),
    };
    crate::agent::verify_permission(&spec, verified_flag)?;
    let mut command = Some(
        spec.base_command
            .clone()
            .unwrap_or_else(|| spec.command.clone()),
    );
    ensure_antigravity_status_feed(&hooks, &request.terminal_id, &mut command, &mut environment);
    let command = command.unwrap_or_default();
    if let Some(base) = &spec.base_command {
        let arguments = spec
            .command
            .strip_prefix(base)
            .ok_or("Invalid Antigravity handoff command")?;
        spec.command = format!("{command}{arguments}");
        spec.base_command = Some(command);
    } else {
        spec.command = command;
    }
    log_proxy_environment(&environment);
    record_agent_launch(
        &launch_environment,
        request.terminal_id,
        environment,
        spec,
        &[],
        "--prompt-interactive",
        None,
    )
}

#[crate::runtime::command(async)]
pub fn prepare_account_login(
    request: PrepareAccountLoginRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    launch_environment: State<'_, LaunchEnvironmentStore>,
) -> Result<AgentLaunchSpec, String> {
    let profile = database
        .find_account_profile(&request.account_profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "账号 Profile 不存在。".to_owned())?;
    let mut environment = account::environment(&profile);
    environment.extend(network_environment(
        &database,
        &credentials,
        request.workspace_id.as_deref(),
    )?);
    let (command, executable_path) = account::login_spec(&profile)?;
    launch_environment
        .put(request.terminal_id, environment)
        .map_err(|error| error.to_string())?;
    Ok(AgentLaunchSpec {
        command,
        executable_path,
        base_command: None,
        initial_prompt_handled: false,
    })
}

fn account_profile_environment(
    database: &WorkspaceDatabase,
    profile_id: Option<&str>,
    agent_type: &str,
) -> Result<HashMap<String, String>, String> {
    let profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?;
    let profile = match profile_id {
        Some(profile_id) => profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .ok_or_else(|| "账号 Profile 不存在。".to_owned())?,
        None => profiles
            .iter()
            .find(|profile| profile.agent_type == agent_type && profile.is_default)
            .or_else(|| {
                profiles
                    .iter()
                    .find(|profile| profile.agent_type == agent_type)
            })
            .ok_or_else(|| "没有可用的账号 Profile。".to_owned())?,
    };
    if profile.agent_type != agent_type {
        return Err("所选账号与 Agent 类型不匹配。".into());
    }
    account::prepare_managed_directory(profile)?;
    Ok(account::environment(profile))
}

/// Records the proxy-related variables a terminal will start with.
///
/// A proxy that works in a plain terminal but stalls inside Termexo is a difference in the
/// injected environment, and guessing at that difference is slower than reading it. Credentials
/// are masked so the log stays safe to share.
fn log_proxy_environment(environment: &HashMap<String, String>) {
    let mut entries = environment
        .iter()
        .filter(|(key, _)| {
            let key = key.to_ascii_uppercase();
            key.ends_with("_PROXY")
                || key.starts_with("NPM_CONFIG_")
                || key == "NODE_EXTRA_CA_CERTS"
        })
        .map(|(key, value)| format!("{key}={}", mask_credentials(value)))
        .collect::<Vec<_>>();
    if entries.is_empty() {
        return;
    }
    entries.sort();
    let line = entries.join(" ");
    tracing::info!(target: "termexo::proxy", "launch proxy env: {line}");
    // The GUI has no console, so the same line goes to a file the user can hand over.
    #[cfg(feature = "desktop")]
    append_proxy_diagnostic(&line);
}

/// Appends one diagnostic line to `proxy-diagnostics.log` in the app data directory.
///
/// Written with plain `std::fs` rather than through Tauri's path API so the caller does not
/// need an `AppHandle`; failures are ignored because diagnostics must never block a launch.
#[cfg(feature = "desktop")]
fn append_proxy_diagnostic(line: &str) {
    let Some(directory) = dirs_app_data() else {
        return;
    };
    let _ = std::fs::create_dir_all(&directory);
    let path = directory.join("proxy-diagnostics.log");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        use std::io::Write;
        let _ = writeln!(file, "{line}");
    }
}

/// Resolves the app data directory: Tauri's for `dev.agentdock.desktop` on Windows, the
/// `Application Support/Termexo` one on macOS.
#[cfg(feature = "desktop")]
fn dirs_app_data() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return crate::platform::macos_data_dir();
    #[cfg(target_os = "linux")]
    return crate::platform::linux_data_dir();
    #[cfg(windows)]
    std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join("dev.agentdock.desktop"))
}

/// Replaces any `user:password@` portion of a URL with `***`.
fn mask_credentials(value: &str) -> String {
    let Some((scheme, rest)) = value.split_once("://") else {
        return value.to_owned();
    };
    match rest.split_once('@') {
        Some((_, host)) => format!("{scheme}://***@{host}"),
        None => value.to_owned(),
    }
}

pub(crate) fn network_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    workspace_id: Option<&str>,
) -> Result<HashMap<String, String>, String> {
    let Some(profile) = database
        .find_effective_network_profile(workspace_id)
        .map_err(|error| error.to_string())?
    else {
        return Ok(HashMap::new());
    };
    let password = profile
        .credential_target
        .as_deref()
        .map(|target| credentials.get(target))
        .transpose()
        .map_err(|error| error.to_string())?;
    network::profile_environment(&profile, password.as_deref())
}

#[allow(clippy::too_many_arguments)]
fn opencode_launch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    hooks: &HookEventStore,
    terminal_id: &str,
    workspace_id: Option<&str>,
    session_id: Option<&str>,
    account_profile_id: Option<&str>,
    approval_level: Option<ApprovalLevel>,
    adapter: &OpenCodeAdapter,
) -> Result<HashMap<String, String>, String> {
    let mut environment = account_profile_environment(database, account_profile_id, "opencode")?;
    environment.extend(network_environment(database, credentials, workspace_id)?);
    // The CLI talks to its private server over loopback. Exclude it even when the selected
    // profile omitted NO_PROXY, while keeping every bypass the user already configured.
    let existing = environment
        .get("NO_PROXY")
        .or_else(|| environment.get("no_proxy"))
        .cloned()
        .or_else(|| std::env::var("NO_PROXY").ok())
        .or_else(|| std::env::var("no_proxy").ok())
        .unwrap_or_default();
    let mut exclusions = existing
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for loopback in ["localhost", "127.0.0.1", "::1"] {
        if !exclusions
            .iter()
            .any(|value| value.eq_ignore_ascii_case(loopback))
        {
            exclusions.push(loopback.into());
        }
    }
    let no_proxy = exclusions.join(",");
    network::insert_no_proxy_env(&mut environment, no_proxy);
    let runtime = hooks
        .prepare_opencode_runtime(
            terminal_id,
            session_id,
            std::env::var("OPENCODE_CONFIG_CONTENT").ok().as_deref(),
            adapter
                .plugin_api_version()
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;
    environment.insert("OPENCODE_CONFIG_CONTENT".into(), runtime.config_content);
    merge_opencode_approval_level(&mut environment, approval_level)?;
    Ok(environment)
}

/// Picks the profile an agent should launch with, ignoring any that is switched off for it.
///
/// An explicit choice still has to be enabled: a profile the user turned off for this agent has no
/// endpoint for it, so honouring the request would launch against the other protocol's URL. The
/// default profile wins the fallback, and failing that the first profile that serves this agent.
fn select_profile(
    profiles: &[ModelProfile],
    requested_id: Option<&str>,
    serves_agent: impl Fn(&ModelProfile) -> bool,
) -> Option<ModelProfile> {
    // Native launches deliberately bypass every saved provider, including a custom default.
    // This marker is kept on the terminal so restore/account changes retain the same routing.
    if requested_id == Some("__termexo_cli_native__") {
        return None;
    }
    let usable = |profile: &&ModelProfile| serves_agent(profile);
    requested_id
        .and_then(|profile_id| {
            profiles
                .iter()
                .find(|profile| profile.id == profile_id)
                .filter(usable)
        })
        .or_else(|| {
            profiles
                .iter()
                .find(|profile| profile.is_default)
                .filter(usable)
        })
        .or_else(|| profiles.iter().find(usable))
        .cloned()
}

/// Rebuilds the environment a terminal was launched with, from what the terminal itself records.
///
/// The stash filled in by `prepare_*_launch` is consumed once and lives only in memory, so a
/// terminal that reconnects — after an app restart, or any relaunch of its PTY — would otherwise
/// start with none of it: the CLI would fall back to its default home and read as a different
/// account, with no proxy and no provider key. Rebuilding keeps a reconnected terminal on the
/// same account it was created with.
pub(crate) fn relaunch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    hooks: &HookEventStore,
    request: &RelaunchRequest<'_>,
) -> Result<HashMap<String, String>, String> {
    relaunch_environment_with_opencode_adapter(
        database,
        credentials,
        hooks,
        request,
        &OpenCodeAdapter::new(),
    )
}

/// Rebuilds only account and network isolation for a reconnecting account-login terminal.
///
/// Login terminals must never inherit model-profile API keys or agent runtime hooks, because
/// those can steer the CLI away from interactive sign-in or pollute a system account's login.
pub(crate) fn account_login_relaunch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    agent_type: &str,
    account_profile_id: Option<&str>,
    workspace_id: Option<&str>,
) -> Result<HashMap<String, String>, String> {
    let mut environment = account_profile_environment(database, account_profile_id, agent_type)?;
    environment.extend(network_environment(database, credentials, workspace_id)?);
    Ok(environment)
}

fn relaunch_environment_with_opencode_adapter(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    hooks: &HookEventStore,
    request: &RelaunchRequest<'_>,
    opencode: &OpenCodeAdapter,
) -> Result<HashMap<String, String>, String> {
    match request.agent_type {
        "claude" | "codex" => {
            let mut environment = model_agent_relaunch_environment(database, credentials, request)?;
            // Another viewer can consume the one-shot launch stash before this caller starts
            // the PTY. Never fall back to an outer Termexo session's inherited hook identity.
            if request.agent_type == "codex" {
                environment.extend(hooks.codex_hook_environment(request.terminal_id));
            }
            Ok(environment)
        }
        "opencode" => opencode_launch_environment(
            database,
            credentials,
            hooks,
            request.terminal_id,
            request.workspace_id,
            request.native_session_id,
            request.account_profile_id,
            request.approval_level,
            opencode,
        ),
        "pi" => {
            hooks
                .prepare_pi_runtime(request.terminal_id)
                .map_err(|error| error.to_string())?;
            let mut environment =
                account_profile_environment(database, request.account_profile_id, "pi")?;
            environment.extend(network_environment(
                database,
                credentials,
                request.workspace_id,
            )?);
            Ok(environment)
        }
        "grok" => {
            let mut environment =
                account_profile_environment(database, request.account_profile_id, "grok")?;
            environment.extend(network_environment(
                database,
                credentials,
                request.workspace_id,
            )?);
            environment.extend(
                hooks
                    .prepare_grok_runtime(request.terminal_id)
                    .map_err(|error| error.to_string())?,
            );
            Ok(environment)
        }
        "amp" => amp_launch_environment(
            database,
            credentials,
            hooks,
            request.terminal_id,
            request.workspace_id,
            request.approval_level,
        ),
        "antigravity" => antigravity_launch_environment(
            database,
            credentials,
            hooks,
            request.terminal_id,
            request.workspace_id,
        ),
        // Anything else keeps the environment it inherits.
        _ => Ok(HashMap::new()),
    }
}

/// What a reconnecting terminal knows about the launch whose stashed environment it lost.
pub(crate) struct RelaunchRequest<'a> {
    pub terminal_id: &'a str,
    pub agent_type: &'a str,
    pub native_session_id: Option<&'a str>,
    pub account_profile_id: Option<&'a str>,
    pub model_profile_id: Option<&'a str>,
    pub workspace_id: Option<&'a str>,
    pub approval_level: Option<ApprovalLevel>,
}

/// Everything agy is told about a terminal, which it can only learn from its environment.
///
/// A fresh launch and a restored terminal both build it here, because a restored one that missed
/// it went wrong twice over: its status script could not say which terminal it reported for, and
/// with the update switch gone the CLI's self-updater ran — on Windows as a background process in a
/// console window of its own, which flashed up every time Termexo reopened an Antigravity terminal.
/// The status script needs the terminal id because the payload the CLI sends it names the
/// conversation, not the terminal, and one workspace can have several.
fn antigravity_launch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    hooks: &HookEventStore,
    terminal_id: &str,
    workspace_id: Option<&str>,
) -> Result<HashMap<String, String>, String> {
    hooks.reset_antigravity_status_memory(terminal_id);
    let mut environment = network_environment(database, credentials, workspace_id)?;
    environment.extend(hooks.antigravity_environment(terminal_id));
    Ok(environment)
}

/// Claude and Codex take their account home, provider and key from the environment.
fn model_agent_relaunch_environment(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    request: &RelaunchRequest<'_>,
) -> Result<HashMap<String, String>, String> {
    let agent_type = request.agent_type;
    let mut environment =
        account_profile_environment(database, request.account_profile_id, agent_type)?;

    let profile = match request.model_profile_id {
        Some(profile_id) => database
            .list_model_profiles()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|profile| profile.id == profile_id),
        None => None,
    };
    if let Some(profile) = profile.as_ref() {
        // Codex takes its provider from `-c` overrides on the command line, which the terminal
        // already stores; only Claude reads the provider out of the environment.
        if agent_type == "claude" {
            environment.extend(claude_profile_environment(
                Some(profile),
                profile.claude_context_1m,
            ));
        }
        if let Some(target) = profile.credential_target.as_deref() {
            // A missing key is not fatal here: the terminal is reconnecting, and refusing to
            // start it would be worse than letting the CLI report the problem itself.
            if let Ok(Some(token)) = credentials.get_optional(target) {
                let key = if agent_type == "claude" {
                    "ANTHROPIC_AUTH_TOKEN"
                } else {
                    "OPENAI_API_KEY"
                };
                environment.insert(key.into(), token);
            }
        }
    }
    environment.extend(network_environment(
        database,
        credentials,
        request.workspace_id,
    )?);
    Ok(environment)
}

/// Claude reads its provider from the environment, so the profile becomes env vars.
/// A third-party endpoint reads its model — and the context window it implies — out of the
/// environment, so it has to be handed the same suffixed id the command line carries.
fn claude_profile_environment(
    profile: Option<&ModelProfile>,
    context_1m: bool,
) -> HashMap<String, String> {
    let Some(profile) = profile else {
        return HashMap::new();
    };
    let Some((model, base_url)) = profile.endpoint(AgentProtocol::Anthropic) else {
        return HashMap::new();
    };
    anthropic_profile_environment(profile, &claude_launch_model(model, context_1m), base_url)
}

/// Codex provider id Termexo declares its overrides under.
const CODEX_PROVIDER_ID: &str = "termexo";

const CODEX_RESPONSES_WIRE_API: &str = "responses";

/// Points Codex at a compatible provider through `-c` overrides.
///
/// Codex reads neither `OPENAI_BASE_URL` nor `OPENAI_MODEL` — it resolves providers from its own
/// config, so an endpoint only takes effect when it arrives as a TOML override. Literal strings
/// survive the Windows npm `.cmd` shim, the same reason the hook overrides use them. The key stays
/// in the environment and is named here, so it never appears on the command line.
fn codex_provider_configs(profile: Option<&ModelProfile>) -> Result<Vec<String>, String> {
    let official_provider = format!(
        "model_provider={}",
        toml_literal("openai").map_err(|error| error.to_string())?
    );
    let Some(profile) = profile else {
        // A raw-model launch is an official Codex launch. Never let it inherit a third-party
        // provider from a user config layer or a previously restored terminal.
        return Ok(vec![official_provider]);
    };
    if !profile.codex_enabled {
        return Ok(vec![official_provider]);
    }
    let quote = |value: &str| toml_literal(value).map_err(|error| error.to_string());
    let Some((_, base_url)) = profile.endpoint(AgentProtocol::OpenAi) else {
        return Ok(vec![official_provider]);
    };
    let Some(base_url) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        // A prior third-party session records its model provider. Make the official selection an
        // explicit override so a resume or terminal restart cannot carry `termexo` forward.
        return Ok(vec![official_provider]);
    };
    Ok(vec![
        format!("model_provider={}", quote(CODEX_PROVIDER_ID)?),
        format!(
            "model_providers.{CODEX_PROVIDER_ID}.name={}",
            quote(&profile.name)?
        ),
        format!(
            "model_providers.{CODEX_PROVIDER_ID}.base_url={}",
            quote(base_url)?
        ),
        format!(
            "model_providers.{CODEX_PROVIDER_ID}.env_key={}",
            quote("OPENAI_API_KEY")?
        ),
        format!(
            "model_providers.{CODEX_PROVIDER_ID}.wire_api={}",
            quote(CODEX_RESPONSES_WIRE_API)?
        ),
    ])
}

struct CodexModelMetadata {
    catalog: Value,
    context_window: u64,
}

/// Codex only knows metadata for its built-in models. Provider-specific catalog entries keep the
/// CLI from falling back to generic context, reasoning, modality, and tool settings.
fn codex_model_metadata(profile: &ModelProfile, model: &str) -> Option<CodexModelMetadata> {
    let model = model.trim();
    let normalized_model = model.to_ascii_lowercase();
    let (description, default_reasoning_level, reasoning_levels, context_window, input_modalities) =
        if profile.provider.eq_ignore_ascii_case("MiniMax") && normalized_model == "minimax-m3" {
            (
                "MiniMax",
                "high",
                &[("none", "Think-Off"), ("high", "Deep")][..],
                1_000_000,
                &["text", "image"][..],
            )
        } else if profile.provider.eq_ignore_ascii_case("DeepSeek")
            && normalized_model.starts_with("deepseek-v4")
        {
            (
                "DeepSeek",
                "high",
                &[
                    ("high", "High reasoning effort"),
                    ("xhigh", "Maximum reasoning effort"),
                ][..],
                1_000_000,
                &["text"][..],
            )
        } else if profile.provider.eq_ignore_ascii_case("GLM") && normalized_model == "glm-5.2" {
            (
                "GLM",
                "max",
                &[
                    ("none", "Thinking disabled"),
                    ("minimal", "Minimal reasoning effort"),
                    ("low", "Low reasoning effort"),
                    ("medium", "Medium reasoning effort"),
                    ("high", "High reasoning effort"),
                    ("xhigh", "Extra high reasoning effort"),
                    ("max", "Maximum reasoning effort"),
                ][..],
                1_000_000,
                &["text"][..],
            )
        } else if profile.provider.eq_ignore_ascii_case("Kimi") && normalized_model == "kimi-k3" {
            (
                "Kimi",
                "max",
                &[
                    ("low", "Low reasoning effort"),
                    ("high", "High reasoning effort"),
                    ("max", "Maximum reasoning effort"),
                ][..],
                1_048_576,
                &["text", "image"][..],
            )
        } else {
            return None;
        };
    let supported_reasoning_levels = reasoning_levels
        .iter()
        .map(|(effort, description)| json!({ "effort": effort, "description": description }))
        .collect::<Vec<_>>();
    let default_reasoning_summary = if description == "MiniMax" {
        "none"
    } else {
        "auto"
    };

    Some(CodexModelMetadata {
        context_window,
        catalog: json!({
            "models": [{
                "slug": model,
                "display_name": model,
                "description": description,
                "default_reasoning_level": default_reasoning_level,
                "supported_reasoning_levels": supported_reasoning_levels,
                "shell_type": "shell_command",
                "visibility": "list",
                "supported_in_api": true,
                "priority": 0,
                "base_instructions": format!("You are Codex, a coding agent based on {model}. You and the user share the same workspace and collaborate to achieve the user's goals."),
                "supports_reasoning_summaries": true,
                "default_reasoning_summary": default_reasoning_summary,
                "support_verbosity": false,
                "truncation_policy": { "mode": "bytes", "limit": 10000 },
                "supports_parallel_tool_calls": true,
                "experimental_supported_tools": [],
                "input_modalities": input_modalities
            }]
        }),
    })
}

fn anthropic_profile_environment(
    profile: &ModelProfile,
    model: &str,
    base_url: Option<&str>,
) -> HashMap<String, String> {
    let mut environment = HashMap::new();
    let Some(base_url) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        return environment;
    };

    environment.insert("ANTHROPIC_BASE_URL".into(), base_url.into());
    environment.insert("API_TIMEOUT_MS".into(), "3000000".into());
    // Do NOT force CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 on custom endpoints:
    // disabling feature-flag fetching forces Claude Code v2.1.282+ into server-side
    // auto-mode review (which third-party gateways like GLM/DeepSeek/MiniMax cannot serve)
    // and breaks Remote Control, /restart, and effort shortcuts.

    let model = model.trim();
    if !model.is_empty() {
        for key in [
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            "CLAUDE_CODE_SUBAGENT_MODEL",
        ] {
            environment.insert(key.into(), model.into());
        }
        if model.contains("[1m]")
            || (profile.provider.eq_ignore_ascii_case("MiniMax")
                && model.eq_ignore_ascii_case("MiniMax-M3"))
        {
            environment.insert("CLAUDE_CODE_AUTO_COMPACT_WINDOW".into(), "1000000".into());
        }
    }

    if profile.provider.eq_ignore_ascii_case("DeepSeek") {
        environment.insert("CLAUDE_CODE_EFFORT_LEVEL".into(), "max".into());
    }
    environment
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::NetworkProfile;

    #[test]
    fn claude_permission_options_are_exclusive_and_legacy_auto_still_works() {
        let resolve = |mut value: Value| {
            value["terminalId"] = "tab".into();
            claude_permission(&serde_json::from_value(value).unwrap())
        };
        assert_eq!(resolve(json!({})).unwrap(), None);
        for (input, expected) in [
            (json!({"autoConfirm":true}), "--permission-mode auto"),
            (
                json!({"claudePermissionMode":"acceptEdits"}),
                "--permission-mode acceptEdits",
            ),
            (
                json!({"claudePermissionMode":"dontAsk"}),
                "--permission-mode dontAsk",
            ),
        ] {
            assert_eq!(
                resolve(input.clone()).unwrap().unwrap().argument(),
                expected
            );
            for field in ["attachShortId", "skipPermissions"] {
                let mut invalid = input.clone();
                invalid[field] = if field == "attachShortId" {
                    "abc".into()
                } else {
                    true.into()
                };
                assert!(resolve(invalid).is_err());
            }
        }
        assert!(resolve(json!({"autoConfirm":true,"claudePermissionMode":"acceptEdits"})).is_err());
        assert!(resolve(json!({"skipPermissions":true,"attachShortId":"abc"})).is_err());
        assert_eq!(
            resolve(json!({"approvalLevel":"full"})).unwrap().unwrap().argument(),
            "--dangerously-skip-permissions"
        );
        assert_eq!(
            resolve(json!({"approvalLevel":"auto"})).unwrap().unwrap().argument(),
            "--permission-mode auto"
        );
        assert_eq!(
            resolve(json!({"approvalLevel":"manual"})).unwrap().unwrap().argument(),
            "--permission-mode manual"
        );
        assert_eq!(
            resolve(json!({"approvalLevel":"full","attachShortId":"abc"})).unwrap(),
            None
        );
    }

    #[test]
    fn custom_anthropic_endpoint_omits_disable_nonessential_traffic_and_detects_third_party_hosts() {
        let glm = ModelProfile {
            claude_model: "glm-5.2".into(),
            claude_base_url: Some("https://open.bigmodel.cn/api/anthropic".into()),
            ..profile("glm", "GLM")
        };
        let env = claude_profile_environment(Some(&glm), false);
        assert_eq!(
            env.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("https://open.bigmodel.cn/api/anthropic")
        );
        assert!(
            !env.contains_key("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"),
            "forcing CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC triggers server-side auto mode failures on third-party gateways"
        );
        for (mut input, expected) in [
            (json!({"autoConfirm": true}), Some(ClaudePermissionMode::AcceptEdits)),
            (json!({"approvalLevel": "auto"}), Some(ClaudePermissionMode::AcceptEdits)),
            (json!({"approvalLevel": "auto", "attachShortId": "abc"}), None),
            (json!({"approvalLevel": "manual"}), Some(ClaudePermissionMode::Manual)),
        ] {
            input["terminalId"] = "test".into();
            let request = serde_json::from_value(input).unwrap();
            assert_eq!(effective_claude_permission(&request, glm.claude_base_url.as_deref()).unwrap(), expected);
        }
        assert!(is_custom_anthropic_endpoint(glm.claude_base_url.as_deref()));
        assert!(!is_custom_anthropic_endpoint(Some(
            "https://api.anthropic.com"
        )));
        assert!(!is_custom_anthropic_endpoint(None));
    }

    #[test]
    fn opencode_approval_levels_merge_v1_and_v2_permission_rules() {
        let mut v2 = HashMap::from([(
            "OPENCODE_CONFIG_CONTENT".into(),
            r#"{"plugins":["file:///plugin"]}"#.into(),
        )]);
        merge_opencode_approval_level(&mut v2, Some(ApprovalLevel::Auto)).unwrap();
        let parsed_v2: Value = serde_json::from_str(&v2["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(parsed_v2["permissions"][0]["action"], "edit");
        assert_eq!(parsed_v2["permissions"][0]["effect"], "allow");
        assert_eq!(parsed_v2["permissions"][1]["action"], "shell");
        assert_eq!(parsed_v2["permissions"][1]["effect"], "ask");

        let mut v1 = HashMap::from([(
            "OPENCODE_CONFIG_CONTENT".into(),
            r#"{"plugin":["file:///plugin"]}"#.into(),
        )]);
        merge_opencode_approval_level(&mut v1, Some(ApprovalLevel::Manual)).unwrap();
        let parsed_v1: Value = serde_json::from_str(&v1["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(parsed_v1["permission"]["edit"], "ask");
        assert_eq!(parsed_v1["permission"]["bash"], "ask");

        let mut full = HashMap::from([(
            "OPENCODE_CONFIG_CONTENT".into(),
            r#"{"plugins":["file:///plugin"]}"#.into(),
        )]);
        merge_opencode_approval_level(&mut full, Some(ApprovalLevel::Full)).unwrap();
        let parsed_full: Value = serde_json::from_str(&full["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert!(parsed_full.get("permissions").is_none());
    }

    #[test]
    fn claude_skip_permissions_is_consumed_once_and_never_saved() {
        let store = LaunchEnvironmentStore::default();
        let base = "claude --resume abc";
        for flag in [Some(CLAUDE_SKIP_PERMISSIONS), None] {
            let spec = record_agent_launch(
                &store,
                "tab".into(),
                HashMap::new(),
                AgentLaunchSpec {
                    command: base.into(),
                    executable_path: "claude".into(),
                    base_command: None,
                    initial_prompt_handled: false,
                },
                &[],
                "[prompt]",
                flag,
            )
            .unwrap();
            assert_eq!(spec.command, base);
            assert!(spec.base_command.is_none());
            let launch = store.take("tab").unwrap().unwrap();
            assert_eq!(
                launch.one_shot_arguments,
                flag.map(|f| (base.into(), format!(" {f}")))
            );
            assert!(store.take("tab").unwrap().is_none());
        }
    }

    #[test]
    fn official_model_selection_cannot_fall_back_to_custom_default_credentials_or_provider() {
        let mut custom = profile("custom-default", "custom");
        custom.is_default = true;
        let profiles = vec![custom];
        assert!(select_profile(&profiles, Some("__termexo_cli_native__"), |_| true).is_none());
        assert_eq!(
            codex_provider_configs(None).unwrap(),
            vec![format!(
                "model_provider={}",
                toml_literal("openai").unwrap()
            )]
        );
        assert!(claude_profile_environment(None, false).is_empty());
        let request: PrepareClaudeLaunchRequest = serde_json::from_value(json!({
            "terminalId": "official-terminal", "profileId": "__termexo_cli_native__", "model": "claude-current"
        })).unwrap();
        assert_eq!(request.model.as_deref(), Some("claude-current"));
    }

    /// A provider serving both agents, which is how the presets configure one.
    fn profile(id: &str, provider: &str) -> ModelProfile {
        ModelProfile {
            id: id.into(),
            name: provider.into(),
            provider: provider.into(),
            credential_target: Some(format!("profile:{id}")),
            is_default: false,
            has_credential: true,
            claude_enabled: true,
            claude_model: String::new(),
            claude_base_url: None,
            codex_enabled: true,
            codex_model: String::new(),
            codex_base_url: None,
            plan_alert_threshold: 80,
            claude_context_1m: false,
            claude_effort: String::new(),
            codex_reasoning_effort: String::new(),
        }
    }

    #[test]
    fn maps_anthropic_compatible_profile_to_claude_environment() {
        let profile = ModelProfile {
            claude_model: "deepseek-v4-pro[1m]".into(),
            claude_base_url: Some("https://api.deepseek.com/anthropic".into()),
            ..profile("deepseek", "DeepSeek")
        };

        let environment = claude_profile_environment(Some(&profile), false);

        assert_eq!(
            environment.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("https://api.deepseek.com/anthropic")
        );
        assert_eq!(
            environment.get("ANTHROPIC_MODEL").map(String::as_str),
            Some("deepseek-v4-pro[1m]")
        );
        assert_eq!(
            environment
                .get("ANTHROPIC_DEFAULT_SONNET_MODEL")
                .map(String::as_str),
            Some("deepseek-v4-pro[1m]")
        );
        assert_eq!(
            environment
                .get("CLAUDE_CODE_AUTO_COMPACT_WINDOW")
                .map(String::as_str),
            Some("1000000")
        );
        assert_eq!(
            environment
                .get("CLAUDE_CODE_EFFORT_LEVEL")
                .map(String::as_str),
            Some("max")
        );
    }

    #[test]
    fn leaves_official_anthropic_environment_untouched() {
        let profile = ModelProfile {
            claude_model: "sonnet".into(),
            credential_target: None,
            has_credential: false,
            ..profile("claude-default", "Anthropic")
        };

        assert!(claude_profile_environment(Some(&profile), false).is_empty());
    }

    #[test]
    fn maps_minimax_profile_to_current_claude_compatibility_environment() {
        let profile = ModelProfile {
            claude_model: "MiniMax-M3".into(),
            claude_base_url: Some("https://api.minimaxi.com/anthropic".into()),
            ..profile("minimax", "MiniMax")
        };

        let environment = claude_profile_environment(Some(&profile), false);

        assert_eq!(
            environment.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("https://api.minimaxi.com/anthropic")
        );
        for key in [
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            "CLAUDE_CODE_SUBAGENT_MODEL",
        ] {
            assert_eq!(environment.get(key).map(String::as_str), Some("MiniMax-M3"));
        }
        assert_eq!(
            environment
                .get("CLAUDE_CODE_AUTO_COMPACT_WINDOW")
                .map(String::as_str),
            Some("1000000")
        );
    }

    #[test]
    fn declares_a_responses_provider_as_toml_overrides() {
        let profile = ModelProfile {
            name: "DeepSeek".into(),
            codex_model: "deepseek-v4".into(),
            codex_base_url: Some("https://api.deepseek.com/v1".into()),
            ..profile("deepseek", "DeepSeek")
        };

        let configs = codex_provider_configs(Some(&profile)).unwrap();

        // Codex ignores OPENAI_BASE_URL, so the endpoint only lands through these overrides.
        assert!(configs
            .iter()
            .any(|config| config.starts_with("model_provider=")));
        assert!(configs
            .iter()
            .any(|config| config.contains("base_url=")
                && config.contains("https://api.deepseek.com/v1")));
        assert!(configs
            .iter()
            .any(|config| config.contains("env_key=") && config.contains("OPENAI_API_KEY")));
        assert!(configs
            .iter()
            .any(|config| config.contains("wire_api=") && config.contains("responses")));
        // Literal TOML strings are what survive the Windows npm `.cmd` shim.
        assert!(configs.iter().all(|config| config.contains("'''")));
    }

    #[test]
    fn uses_responses_for_every_supported_third_party_preset() {
        for (provider, model, base_url) in [
            ("DeepSeek", "deepseek-v4", "https://api.deepseek.com/v1"),
            ("MiniMax", "MiniMax-M3", "https://api.minimaxi.com/v1"),
            ("GLM", "glm-5.2", "https://open.bigmodel.cn/api/paas/v4"),
            ("Kimi", "kimi-k3", "https://api.moonshot.cn/v1"),
        ] {
            let profile = ModelProfile {
                name: provider.into(),
                codex_model: model.into(),
                codex_base_url: Some(base_url.into()),
                ..profile(&provider.to_ascii_lowercase(), provider)
            };

            let configs = codex_provider_configs(Some(&profile)).unwrap();

            assert!(configs
                .iter()
                .any(|config| config.contains("wire_api=") && config.contains("responses")));
        }
    }

    #[test]
    fn supplies_the_official_minimax_m3_codex_metadata() {
        let profile = ModelProfile {
            codex_model: "MiniMax-M3".into(),
            codex_base_url: Some("https://api.minimaxi.com/v1".into()),
            ..profile("minimax", "MiniMax")
        };

        let metadata = codex_model_metadata(&profile, "MiniMax-M3").unwrap();
        let model = &metadata.catalog["models"][0];

        assert_eq!(metadata.context_window, 1_000_000);
        assert_eq!(model["slug"], "MiniMax-M3");
        assert_eq!(model["default_reasoning_level"], "high");
        assert_eq!(model["truncation_policy"]["limit"], 10000);
        assert_eq!(model["input_modalities"], json!(["text", "image"]));
    }

    #[test]
    fn does_not_override_metadata_for_other_codex_models() {
        let profile = ModelProfile {
            codex_model: "MiniMax-M3".into(),
            codex_base_url: Some("https://api.minimaxi.com/v1".into()),
            ..profile("minimax", "MiniMax")
        };

        assert!(codex_model_metadata(&profile, "MiniMax-M2.5").is_none());
        let openai = ModelProfile {
            provider: "OpenAI".into(),
            ..profile
        };
        assert!(codex_model_metadata(&openai, "MiniMax-M3").is_none());
    }

    #[test]
    fn supplies_provider_specific_metadata_for_other_codex_models() {
        for (provider, model_name, context_window, default_effort, modalities) in [
            (
                "DeepSeek",
                "deepseek-v4",
                1_000_000,
                "high",
                json!(["text"]),
            ),
            ("GLM", "glm-5.2", 1_000_000, "max", json!(["text"])),
            (
                "Kimi",
                "kimi-k3",
                1_048_576,
                "max",
                json!(["text", "image"]),
            ),
        ] {
            let profile = ModelProfile {
                codex_model: model_name.into(),
                codex_base_url: Some("https://example.com/v1".into()),
                ..profile(&provider.to_ascii_lowercase(), provider)
            };

            let metadata = codex_model_metadata(&profile, model_name).unwrap();
            let model = &metadata.catalog["models"][0];

            assert_eq!(metadata.context_window, context_window);
            assert_eq!(model["slug"], model_name);
            assert_eq!(model["default_reasoning_level"], default_effort);
            assert_eq!(model["input_modalities"], modalities);
        }
    }

    #[test]
    fn accepts_current_deepseek_v4_model_ids() {
        let profile = ModelProfile {
            codex_model: "deepseek-v4-pro".into(),
            codex_base_url: Some("https://api.deepseek.com/v1".into()),
            ..profile("deepseek", "DeepSeek")
        };

        for model_name in ["deepseek-v4", "deepseek-v4-pro", "deepseek-v4-flash"] {
            let metadata = codex_model_metadata(&profile, model_name).unwrap();
            assert_eq!(metadata.catalog["models"][0]["slug"], model_name);
        }
    }

    #[test]
    fn keeps_a_responses_provider_on_the_current_codex_wire_api() {
        let profile = ModelProfile {
            name: "SCNet".into(),
            codex_model: "DeepSeek-V4".into(),
            codex_base_url: Some("https://api.scnet.cn/api/llm/v1".into()),
            ..profile("scnet", "SCNet")
        };

        let configs = codex_provider_configs(Some(&profile)).unwrap();

        assert!(configs
            .iter()
            .any(|config| config.contains("wire_api=") && config.contains("responses")));
    }

    #[test]
    fn explicitly_restores_codex_to_its_built_in_provider_without_an_endpoint() {
        let official = ModelProfile {
            codex_model: "gpt-5.6-sol".into(),
            ..profile("codex-default", "OpenAI")
        };

        let configs = codex_provider_configs(Some(&official)).unwrap();

        assert_eq!(configs, vec!["model_provider='''openai'''".to_owned()]);
        assert!(!configs.iter().any(|config| config.contains("termexo")));
        assert!(!configs
            .iter()
            .any(|config| config.contains("model_catalog_json")));
        assert_eq!(
            codex_provider_configs(None).unwrap(),
            vec!["model_provider='''openai'''".to_owned()]
        );
    }

    #[test]
    fn restores_the_official_provider_when_the_profile_is_switched_off_for_codex() {
        let claude_only = ModelProfile {
            codex_enabled: false,
            codex_model: "kimi-k3".into(),
            codex_base_url: Some("https://api.moonshot.cn/v1".into()),
            ..profile("kimi", "Kimi")
        };

        assert_eq!(
            codex_provider_configs(Some(&claude_only)).unwrap(),
            vec!["model_provider='''openai'''".to_owned()]
        );
    }

    #[test]
    fn serves_each_agent_the_endpoint_meant_for_its_protocol() {
        let profile = ModelProfile {
            claude_model: "deepseek-v4-pro[1m]".into(),
            claude_base_url: Some("https://api.deepseek.com/anthropic".into()),
            codex_model: "deepseek-v4".into(),
            codex_base_url: Some("https://api.deepseek.com/v1".into()),
            ..profile("deepseek", "DeepSeek")
        };

        let claude = claude_profile_environment(Some(&profile), false);
        let codex = codex_provider_configs(Some(&profile)).unwrap();

        assert_eq!(
            claude.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("https://api.deepseek.com/anthropic")
        );
        assert!(codex
            .iter()
            .any(|config| config.contains("https://api.deepseek.com/v1")));
        // Neither agent may be handed the other's endpoint, which answers a different protocol.
        assert!(!claude
            .values()
            .any(|value| value.contains("api.deepseek.com/v1")));
        assert!(!codex
            .iter()
            .any(|config| config.contains("api.deepseek.com/anthropic")));
    }

    #[test]
    fn contributes_nothing_for_an_agent_the_profile_is_switched_off_for() {
        let profile = ModelProfile {
            claude_model: "kimi-k3".into(),
            claude_base_url: Some("https://api.moonshot.cn/anthropic".into()),
            codex_enabled: false,
            codex_model: "kimi-k3".into(),
            codex_base_url: Some("https://api.moonshot.cn/v1".into()),
            ..profile("kimi", "Kimi")
        };

        assert_eq!(
            codex_provider_configs(Some(&profile)).unwrap(),
            vec!["model_provider='''openai'''".to_owned()]
        );
        assert!(!claude_profile_environment(Some(&profile), false).is_empty());
    }

    #[test]
    fn skips_a_requested_profile_that_does_not_serve_the_agent() {
        let claude_only = ModelProfile {
            claude_model: "sonnet".into(),
            codex_enabled: false,
            ..profile("claude-only", "Anthropic")
        };
        let codex_capable = ModelProfile {
            codex_model: "gpt-5.6-sol".into(),
            claude_enabled: false,
            ..profile("codex-capable", "OpenAI")
        };
        let profiles = vec![claude_only, codex_capable];

        let chosen = select_profile(&profiles, Some("claude-only"), |profile| {
            profile.codex_enabled
        });

        // Falling back beats launching Codex against an Anthropic endpoint.
        assert_eq!(
            chosen.map(|profile| profile.id),
            Some("codex-capable".into())
        );
    }

    #[test]
    fn prefers_the_default_profile_when_none_was_requested() {
        let profiles = vec![
            ModelProfile {
                claude_model: "kimi-k3".into(),
                ..profile("kimi", "Kimi")
            },
            ModelProfile {
                claude_model: "glm-5.2[1m]".into(),
                is_default: true,
                ..profile("glm", "GLM")
            },
        ];

        let chosen = select_profile(&profiles, None, |profile| profile.claude_enabled);

        assert_eq!(chosen.map(|profile| profile.id), Some("glm".into()));
    }

    #[test]
    fn rebuilds_codex_hook_identity_after_the_launch_stash_is_consumed() {
        let directory =
            std::env::temp_dir().join(format!("termexo-codex-relaunch-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let database = WorkspaceDatabase::open(directory.join("agentdock.db")).unwrap();
        let hooks = HookEventStore::new(&directory).unwrap();
        let stash = LaunchEnvironmentStore::default();
        stash
            .put(
                "worker".into(),
                hooks.codex_hook_environment("worker").into_iter().collect(),
            )
            .unwrap();
        assert!(!stash
            .take("worker")
            .unwrap()
            .unwrap()
            .environment
            .is_empty());
        assert!(stash.take("worker").unwrap().is_none());
        let environment = relaunch_environment(
            &database,
            &CredentialStore::for_test(&directory),
            &hooks,
            &RelaunchRequest {
                terminal_id: "worker",
                agent_type: "codex",
                native_session_id: None,
                account_profile_id: None,
                model_profile_id: Some("__termexo_cli_native__"),
                workspace_id: None,
                approval_level: None,
            },
        )
        .unwrap();
        assert_eq!(
            environment
                .get("TERMEXO_CODEX_TERMINAL_ID")
                .map(String::as_str),
            Some("worker")
        );
        assert_eq!(
            environment.get("TERMEXO_CODEX_EVENT_FILE"),
            Some(
                &directory
                    .join("claude-hook-events.jsonl")
                    .to_string_lossy()
                    .into_owned()
            )
        );
        #[cfg(windows)]
        assert!(environment
            .get("TERMEXO_CODEX_HOOK_MODULE")
            .unwrap()
            .starts_with("file:///"));
        drop(database);
        std::fs::remove_dir_all(directory).unwrap();
    }

    /// A restored Antigravity terminal once started with none of this, which let the CLI's
    /// self-updater run and flash a console window on every Termexo start.
    #[test]
    fn rebuilds_the_antigravity_environment_for_a_restored_terminal() {
        let directory = std::env::temp_dir().join(format!(
            "termexo-antigravity-relaunch-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let database = WorkspaceDatabase::open(directory.join("agentdock.db")).unwrap();
        let hooks = HookEventStore::new(&directory).unwrap();

        let environment = relaunch_environment(
            &database,
            &CredentialStore::for_test(&directory),
            &hooks,
            &RelaunchRequest {
                terminal_id: "terminal-1",
                agent_type: "antigravity",
                native_session_id: None,
                account_profile_id: None,
                model_profile_id: None,
                workspace_id: None,
                approval_level: None,
            },
        )
        .unwrap();

        assert_eq!(
            environment
                .get("AGY_CLI_DISABLE_AUTO_UPDATE")
                .map(String::as_str),
            Some("true")
        );
        assert_eq!(
            environment
                .get("TERMEXO_ANTIGRAVITY_TERMINAL_ID")
                .map(String::as_str),
            Some("terminal-1")
        );
        assert!(environment.contains_key("TERMEXO_ANTIGRAVITY_EVENT_FILE"));

        drop(database);
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn restores_opencode_proxy_and_terminal_plugin() {
        // The relaunch probes the real CLI's version, so the test needs one installed.
        let installed = std::env::var_os("PATH").is_some_and(|path| {
            std::env::split_paths(&path).any(|directory| directory.join("opencode").is_file())
                || std::env::split_paths(&path)
                    .any(|directory| directory.join("opencode.exe").is_file())
        });
        if !installed {
            return;
        }
        let directory = std::env::temp_dir().join(format!(
            "termexo-opencode-relaunch-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let database = WorkspaceDatabase::open(directory.join("termexo.db")).unwrap();
        let hooks = HookEventStore::new(&directory).unwrap();
        // Exercise restoration against a controlled CLI rather than a developer's installation.
        let executable = directory.join(if cfg!(windows) {
            "opencode.cmd"
        } else {
            "opencode"
        });
        std::fs::write(
            &executable,
            if cfg!(windows) {
                "@echo off\r\necho 2.0.0\r\n"
            } else {
                "#!/bin/sh\necho 2.0.0\n"
            },
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = OpenCodeAdapter::with_executable(executable);
        database
            .save_network_profile(&NetworkProfile {
                id: "proxy".into(),
                name: "proxy".into(),
                scope: "global".into(),
                workspace_id: None,
                enabled: true,
                is_default: true,
                http_proxy: None,
                https_proxy: Some("http://127.0.0.1:7890".into()),
                all_proxy: None,
                no_proxy: Some("internal.example".into()),
                npm_registry: None,
                npm_proxy: None,
                npm_https_proxy: None,
                npm_strict_ssl: true,
                npm_ca_path: None,
                proxy_username: None,
                credential_target: None,
                has_credential: false,
            })
            .unwrap();

        let environment = relaunch_environment_with_opencode_adapter(
            &database,
            &CredentialStore::for_test(&directory),
            &hooks,
            &RelaunchRequest {
                terminal_id: "terminal-1",
                agent_type: "opencode",
                native_session_id: Some("ses_123"),
                account_profile_id: None,
                model_profile_id: None,
                workspace_id: Some("workspace-1"),
                approval_level: None,
            },
            &adapter,
        )
        .unwrap();

        assert_eq!(
            environment.get("HTTPS_PROXY").map(String::as_str),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            environment.get("NO_PROXY").map(String::as_str),
            Some("internal.example,localhost,127.0.0.1,::1")
        );
        if crate::network::should_emit_lowercase_proxy_vars() {
            assert_eq!(environment.get("no_proxy"), environment.get("NO_PROXY"));
        } else {
            assert!(!environment.contains_key("no_proxy"));
        }
        let config: serde_json::Value =
            serde_json::from_str(environment.get("OPENCODE_CONFIG_CONTENT").unwrap()).unwrap();
        let plugin_path = if config.get("plugins").is_some() {
            directory
                .join("runtime")
                .join("opencode-terminal-1.plugin")
                .join("index.js")
        } else {
            directory
                .join("runtime")
                .join("opencode-terminal-1.plugin.js")
        };
        let plugin = std::fs::read_to_string(plugin_path);
        assert!(plugin.is_ok());
        assert!(plugin.unwrap().contains("ses_123"));
        drop(database);
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn converts_http_and_stdio_mcp_profiles_for_codex_and_opencode() {
        let servers = json!({
            "termexo-fleet": {
                "type": "http",
                "url": "http://127.0.0.1:7425/mcp",
                "headers": { "Authorization": "Bearer tok-123" }
            },
            "local-helper": {
                "command": "node",
                "args": ["helper.js", "--flag"]
            }
        })
        .as_object()
        .unwrap()
        .clone();

        let codex = codex_mcp_server_configs(&servers).unwrap();
        assert!(codex.iter().any(|item| {
            item.contains("mcp_servers.'''termexo-fleet'''")
                && item.contains("http://127.0.0.1:7425/mcp")
                && item.contains("http_headers=")
                && item.contains("Bearer tok-123")
        }));
        assert!(codex.iter().any(|item| {
            item.contains("mcp_servers.'''local-helper'''")
                && item.contains("command='''node'''")
                && item.contains("args=['''helper.js''', '''--flag''']")
        }));

        let mut env = HashMap::new();
        env.insert(
            "OPENCODE_CONFIG_CONTENT".into(),
            json!({ "plugins": ["existing"] }).to_string(),
        );
        merge_opencode_mcp_servers(&mut env, &servers).unwrap();
        let merged: Value = serde_json::from_str(env.get("OPENCODE_CONFIG_CONTENT").unwrap()).unwrap();
        assert_eq!(
            merged["mcp"]["servers"]["termexo-fleet"]["url"],
            "http://127.0.0.1:7425/mcp"
        );
        assert_eq!(merged["mcp"]["servers"]["termexo-fleet"]["type"], "remote");
        assert_eq!(merged["mcp"]["servers"]["termexo-fleet"]["disabled"], false);
        assert_eq!(
            merged["mcp"]["servers"]["local-helper"]["command"],
            json!(["node", "helper.js", "--flag"])
        );
    }
}
