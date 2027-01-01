use std::sync::Arc;
use crate::remote::{broadcast_event, RemoteEventHub, EVENT_APPROVAL_CHANGED};
use crate::runtime::{AppHandle, State};
use serde::Deserialize;

use crate::account;
use crate::agent::{
    AgentAdapter, AgentLaunchSpec, ApprovalLevel, ClaudeCodeAdapter, ClaudeLaunchOptions,
};
use crate::commands::quota::QuotaCache;
use crate::config::{
    normalized_effort, AccountProfile, AccountProfileInput, CredentialStore, McpProfile,
    McpProfileInput, ModelProfile, ModelProfileInput, NetworkProfile, NetworkProfileInput,
    CLAUDE_EFFORT_LEVELS, CODEX_REASONING_EFFORT_LEVELS,
};
use crate::database::WorkspaceDatabase;
use crate::network::{self, NetworkTestResult};
use crate::system_proxy::{self, SystemProxyDiscovery};

#[crate::runtime::command(async)]
pub fn list_model_profiles(
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
) -> Result<Vec<ModelProfile>, String> {
    let mut profiles = database
        .list_model_profiles()
        .map_err(|error| error.to_string())?;
    for profile in &mut profiles {
        profile.has_credential = match profile.credential_target.as_deref() {
            Some(target) => credentials
                .contains(target)
                .map_err(|error| error.to_string())?,
            None => false,
        };
    }
    Ok(profiles)
}

#[crate::runtime::command(async)]
pub fn save_model_profile(
    input: ModelProfileInput,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<ModelProfile, String> {
    let existing = database
        .find_model_profile(&input.id)
        .map_err(|error| error.to_string())?;
    let preserved_credential_target = match existing
        .as_ref()
        .and_then(|profile| profile.credential_target.as_deref())
    {
        Some(target)
            if credentials
                .contains(target)
                .map_err(|error| error.to_string())? =>
        {
            Some(target.to_owned())
        }
        _ => None,
    };
    let credential_target = if input.clear_credential {
        if let Some(target) = existing
            .as_ref()
            .and_then(|profile| profile.credential_target.as_deref())
        {
            credentials.delete(target);
        }
        None
    } else {
        match input.api_key.as_deref().map(str::trim) {
            Some(api_key) if !api_key.is_empty() => {
                let target = format!("model-profile:{}", input.id);
                credentials
                    .set(&target, api_key)
                    .map_err(|error| error.to_string())?;
                Some(target)
            }
            _ => preserved_credential_target,
        }
    };
    let profile = ModelProfile {
        id: input.id,
        name: input.name.trim().to_owned(),
        provider: input.provider.trim().to_owned(),
        has_credential: credential_target.is_some(),
        credential_target,
        is_default: input.is_default,
        claude_enabled: input.claude_enabled,
        claude_model: input.claude_model.trim().to_owned(),
        claude_base_url: trimmed_endpoint(input.claude_base_url),
        codex_enabled: input.codex_enabled,
        codex_model: input.codex_model.trim().to_owned(),
        codex_base_url: trimmed_endpoint(input.codex_base_url),
        plan_alert_threshold: input.plan_alert_threshold.clamp(1, 100),
        claude_context_1m: input.claude_context_1m,
        claude_effort: normalized_effort(&input.claude_effort, &CLAUDE_EFFORT_LEVELS),
        codex_reasoning_effort: normalized_effort(
            &input.codex_reasoning_effort,
            &CODEX_REASONING_EFFORT_LEVELS,
        ),
    };
    if !profile.claude_enabled && !profile.codex_enabled {
        return Err(format!(
            "模型 Profile「{}」至少要为 Claude 或 Codex 其中之一启用。",
            profile.name
        ));
    }
    if profile.claude_enabled && profile.claude_model.is_empty() {
        return Err(format!(
            "模型 Profile「{}」已为 Claude 启用，必须填写 Claude 使用的模型。",
            profile.name
        ));
    }
    if profile.codex_enabled
        && profile.codex_model.is_empty()
        && !(profile.provider.eq_ignore_ascii_case("OpenAI")
            && profile.codex_base_url.as_deref().unwrap_or("").is_empty())
    {
        return Err(format!(
            "模型 Profile「{}」已为 Codex 启用，必须填写 Codex 使用的模型。",
            profile.name
        ));
    }
    let uses_third_party_endpoint = (profile.claude_enabled && profile.claude_base_url.is_some())
        || (profile.codex_enabled && profile.codex_base_url.is_some());
    if uses_third_party_endpoint && !profile.has_credential {
        return Err(format!(
            "模型 Profile「{}」使用第三方 Endpoint，必须输入并保存 API Key。",
            profile.name
        ));
    }
    database
        .save_model_profile(&profile)
        .map_err(|error| error.to_string())?;
    quota_cache.forget(&profile.id);
    Ok(profile)
}

/// Drops a blank endpoint, so "not set" and "empty string" cannot both mean the official host.
fn trimmed_endpoint(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[crate::runtime::command(async)]
pub fn delete_model_profile(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<(), String> {
    if let Some(profile) = database
        .find_model_profile(&profile_id)
        .map_err(|error| error.to_string())?
    {
        if let Some(target) = profile.credential_target {
            credentials.delete(&target);
        }
    }
    database
        .delete_model_profile(&profile_id)
        .map_err(|error| error.to_string())?;
    quota_cache.forget(&profile_id);
    Ok(())
}

#[crate::runtime::command(async)]
pub fn list_mcp_profiles(
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<McpProfile>, String> {
    database
        .list_mcp_profiles()
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn save_mcp_profile(
    input: McpProfileInput,
    database: State<'_, WorkspaceDatabase>,
) -> Result<McpProfile, String> {
    let parsed = serde_json::from_str::<serde_json::Value>(&input.config_json)
        .map_err(|error| format!("MCP 配置不是有效 JSON：{error}"))?;
    if !parsed.is_object() {
        return Err("MCP 配置必须是 JSON 对象".into());
    }
    let profile = McpProfile {
        id: input.id,
        name: input.name.trim().to_owned(),
        config_json: serde_json::to_string_pretty(&parsed).map_err(|error| error.to_string())?,
    };
    database
        .save_mcp_profile(&profile)
        .map_err(|error| error.to_string())?;
    Ok(profile)
}

#[crate::runtime::command(async)]
pub fn delete_mcp_profile(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
) -> Result<(), String> {
    database
        .delete_mcp_profile(&profile_id)
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn list_network_profiles(
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<NetworkProfile>, String> {
    database
        .list_network_profiles()
        .map_err(|error| error.to_string())
}

#[crate::runtime::command(async)]
pub fn discover_system_proxy() -> Result<SystemProxyDiscovery, String> {
    system_proxy::discover()
}

#[crate::runtime::command(async)]
pub fn save_network_profile(
    input: NetworkProfileInput,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<NetworkProfile, String> {
    let existing = database
        .find_network_profile(&input.id)
        .map_err(|error| error.to_string())?;
    let proxy_username = optional_trim(input.proxy_username);
    let credential_target = if input.clear_credential || proxy_username.is_none() {
        if let Some(target) = existing
            .as_ref()
            .and_then(|profile| profile.credential_target.as_deref())
        {
            credentials.delete(target);
        }
        None
    } else {
        match input.proxy_password.as_deref().map(str::trim) {
            Some(password) if !password.is_empty() => {
                let target = format!("network-profile:{}", input.id);
                credentials
                    .set(&target, password)
                    .map_err(|error| error.to_string())?;
                Some(target)
            }
            _ => existing.and_then(|profile| profile.credential_target),
        }
    };
    let scope = input.scope.trim().to_owned();
    let profile = NetworkProfile {
        id: input.id,
        name: input.name.trim().to_owned(),
        workspace_id: (scope == "workspace")
            .then(|| optional_trim(input.workspace_id))
            .flatten(),
        scope,
        enabled: input.enabled,
        is_default: input.is_default,
        http_proxy: optional_trim(input.http_proxy),
        https_proxy: optional_trim(input.https_proxy),
        all_proxy: optional_trim(input.all_proxy),
        no_proxy: optional_trim(input.no_proxy),
        npm_registry: optional_trim(input.npm_registry),
        npm_proxy: optional_trim(input.npm_proxy),
        npm_https_proxy: optional_trim(input.npm_https_proxy),
        npm_strict_ssl: input.npm_strict_ssl,
        npm_ca_path: optional_trim(input.npm_ca_path),
        proxy_username,
        has_credential: credential_target.is_some(),
        credential_target,
    };
    network::validate_profile(&profile)?;
    if profile.has_credential && profile.proxy_username.is_none() {
        return Err("代理密码存在时必须填写用户名".into());
    }
    database
        .save_network_profile(&profile)
        .map_err(|error| error.to_string())?;
    quota_cache.clear_latest();
    Ok(profile)
}

#[crate::runtime::command(async)]
pub fn delete_network_profile(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<(), String> {
    if let Some(profile) = database
        .find_network_profile(&profile_id)
        .map_err(|error| error.to_string())?
    {
        if let Some(target) = profile.credential_target {
            credentials.delete(&target);
        }
    }
    database
        .delete_network_profile(&profile_id)
        .map_err(|error| error.to_string())?;
    quota_cache.clear_latest();
    Ok(())
}

#[crate::runtime::command(async)]
pub fn list_account_profiles(
    database: State<'_, WorkspaceDatabase>,
) -> Result<Vec<AccountProfile>, String> {
    let mut profiles = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?;
    for profile in &mut profiles {
        profile.diagnostic = "正在后台检测登录状态…".into();
    }
    Ok(profiles)
}

#[crate::runtime::command]
pub async fn save_account_profile(
    input: AccountProfileInput,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<AccountProfile, String> {
    let requested_agent_type = account::validate_agent_type(&input.agent_type)?.to_owned();
    let profile_id = account::validate_profile_id(&input.id)?.to_owned();
    let name = input.name.trim().to_owned();
    if name.is_empty() {
        return Err("账号名称不能为空。".into());
    }
    let existing = database
        .find_account_profile(&profile_id)
        .map_err(|error| error.to_string())?;
    let is_system = existing.as_ref().is_some_and(|profile| profile.is_system);
    let agent_type = existing
        .as_ref()
        .filter(|profile| profile.is_system)
        .map(|profile| profile.agent_type.clone())
        .unwrap_or(requested_agent_type);
    account::validate_login_method(&agent_type, input.login_method)?;
    let config_dir = if is_system {
        None
    } else {
        Some(
            account::managed_config_dir(
                &crate::platform::app_data_dir(&app)?,
                &agent_type,
                &profile_id,
            )?
            .to_string_lossy()
            .into_owned(),
        )
    };
    let mut profile = AccountProfile {
        id: profile_id,
        name,
        agent_type,
        login_method: input.login_method,
        config_dir,
        is_default: input.is_default,
        is_system,
        authenticated: false,
        diagnostic: String::new(),
    };
    account::prepare_managed_directory(&profile)?;
    database
        .save_account_profile(&profile)
        .map_err(|error| error.to_string())?;
    if let Some(previous) = existing.as_ref() {
        quota_cache.forget_account(previous);
    }
    quota_cache.forget_account(&profile);
    profile =
        crate::runtime::async_runtime::spawn_blocking(move || account::refresh_status(profile))
            .await
            .map_err(|error| error.to_string())?;
    Ok(profile)
}

/// A diagnostic probe never writes login state or invalidates quota caches.
#[crate::runtime::command]
pub async fn check_account_login(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
) -> Result<AccountProfile, String> {
    let profile = database
        .find_account_profile(&profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "common.unavailable".to_owned())?;
    crate::runtime::async_runtime::spawn_blocking(move || account::refresh_status(profile))
        .await
        .map_err(|error| error.to_string())
}

/// When no proxy is configured, report TCP reachability, never an authenticated
/// provider request. The client cannot supply a URL or a port.
#[crate::runtime::command]
pub async fn check_direct_network(agent_type: Option<String>) -> Result<NetworkTestResult, String> {
    let host = match agent_type.as_deref() {
        Some("codex") => "api.openai.com",
        Some("grok") => "api.x.ai",
        Some("kimi") => "api.moonshot.ai",
        Some("antigravity") => "generativelanguage.googleapis.com",
        _ => "api.anthropic.com",
    };
    let start = std::time::Instant::now();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::net::TcpStream::connect((host, 443)),
    )
    .await;
    let (healthy, message) = match result {
        Ok(Ok(_)) => (true, String::new()),
        Ok(Err(error)) => (false, error.to_string()),
        Err(_) => (false, "quota.failure.timeout".to_string()),
    };
    Ok(NetworkTestResult {
        profile_id: String::new(),
        healthy,
        target: format!("{host}:443"),
        message,
        latency_ms: start.elapsed().as_millis(),
    })
}

#[crate::runtime::command]
pub async fn refresh_account_profile(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<AccountProfile, String> {
    let profile = database
        .find_account_profile(&profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "账号 Profile 不存在。".to_owned())?;
    let refreshed =
        crate::runtime::async_runtime::spawn_blocking(move || account::refresh_status(profile))
            .await
            .map_err(|error| error.to_string())?;
    // Status is probed live, while configuration may have changed during the CLI call.
    // A refresh must not overwrite a newly saved login method with its earlier snapshot.
    let mut current = database
        .find_account_profile(&profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "账号 Profile 不存在。".to_owned())?;
    current.authenticated = refreshed.authenticated;
    current.diagnostic = refreshed.diagnostic;
    quota_cache.forget_account(&current);
    Ok(current)
}

/// Copies one account's user configuration onto another, leaving both sign-ins untouched.
///
/// Returns the entries that were copied so the caller can say what actually moved; an empty
/// result means the source account had none of the portable files yet.
#[crate::runtime::command]
pub async fn copy_account_configuration(
    source_profile_id: String,
    target_profile_id: String,
    database: State<'_, WorkspaceDatabase>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<Vec<String>, String> {
    let find = |profile_id: &str| {
        database
            .find_account_profile(profile_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "账号 Profile 不存在。".to_owned())
    };
    let source = find(&source_profile_id)?;
    let target = find(&target_profile_id)?;
    let target_for_cache = target.clone();
    let copied = crate::runtime::async_runtime::spawn_blocking(move || {
        account::copy_configuration(&source, &target)
    })
    .await
    .map_err(|error| error.to_string())??;
    quota_cache.forget_account(&target_for_cache);
    Ok(copied)
}

#[crate::runtime::command(async)]
pub fn delete_account_profile(
    profile_id: String,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    quota_cache: State<'_, QuotaCache>,
) -> Result<(), String> {
    let profile = database
        .find_account_profile(&profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "账号 Profile 不存在。".to_owned())?;
    if profile.is_system {
        return Err("系统账号不能删除。".into());
    }
    database
        .delete_account_profile(&profile_id)
        .map_err(|error| error.to_string())?;
    quota_cache.forget_account(&profile);
    if let Ok(data_directory) = crate::platform::app_data_dir(&app) {
        account::forget_managed_account(&profile, &data_directory);
    }
    Ok(())
}

#[crate::runtime::command]
pub async fn test_network_profile(
    profile_id: String,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
) -> Result<NetworkTestResult, String> {
    let profile = database
        .find_network_profile(&profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "代理 Profile 不存在".to_owned())?;
    let password = profile
        .credential_target
        .as_deref()
        .map(|target| credentials.get(target))
        .transpose()
        .map_err(|error| error.to_string())?;
    crate::runtime::async_runtime::spawn_blocking(move || {
        network::test_profile(&profile, password.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn optional_trim(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateClaudeProfileRequest {
    pub profile_id: String,
}

const DEFAULT_APPROVAL_LEVEL_KEY: &str = "default_approval_level";

fn load_default_approval_level(database: &WorkspaceDatabase) -> Result<ApprovalLevel, String> {
    let stored = database
        .read_app_setting(DEFAULT_APPROVAL_LEVEL_KEY)
        .map_err(|error| error.to_string())?;
    Ok(stored
        .as_deref()
        .and_then(ApprovalLevel::parse)
        .unwrap_or_default())
}

fn save_default_approval_level(
    database: &WorkspaceDatabase,
    level: ApprovalLevel,
) -> Result<ApprovalLevel, String> {
    database
        .write_app_setting(DEFAULT_APPROVAL_LEVEL_KEY, level.as_str())
        .map_err(|error| error.to_string())?;
    Ok(level)
}

#[crate::runtime::command(async)]
pub fn get_default_approval_level(
    database: State<'_, WorkspaceDatabase>,
) -> Result<ApprovalLevel, String> {
    load_default_approval_level(&database)
}

#[crate::runtime::command(async)]
pub fn set_default_approval_level(
    level: ApprovalLevel,
    app: AppHandle,
    database: State<'_, WorkspaceDatabase>,
    events: State<'_, Arc<RemoteEventHub>>,
) -> Result<ApprovalLevel, String> {
    let saved = save_default_approval_level(&database, level)?;
    broadcast_event(&app, &events, EVENT_APPROVAL_CHANGED, &saved);
    Ok(saved)
}

#[crate::runtime::command(async)]
pub fn validate_claude_profile(
    request: ValidateClaudeProfileRequest,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
) -> Result<(), String> {
    let profile = database
        .find_model_profile(&request.profile_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "模型 Profile 不存在".to_owned())?;
    if let Some(target) = profile.credential_target {
        if credentials
            .get_optional(&target)
            .map_err(|error| error.to_string())?
            .is_none()
        {
            return Err(format!(
                "模型 Profile「{}」的 API Key 不存在或已失效，请重新输入并保存。",
                profile.name
            ));
        }
    }
    ClaudeCodeAdapter::new()
        .build_launch_command(&ClaudeLaunchOptions {
            initial_prompt: None,
            session_id: None,
            name: None,
            model: Some(profile.claude_model),
            effort: None,
            settings_path: None,
            mcp_config_path: None,
            auto_confirm: false,
            permission_mode: None,
            approval_level: None,
            fork_session: false,
            attach_short_id: None,
        })
        .map(|_: AgentLaunchSpec| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn default_approval_level_defaults_to_full_and_round_trips() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "termexo-approval-setting-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let database = WorkspaceDatabase::open(root.join("termexo.db")).unwrap();

        assert_eq!(
            load_default_approval_level(&database).unwrap(),
            ApprovalLevel::Full
        );
        for level in [
            ApprovalLevel::Auto,
            ApprovalLevel::Manual,
            ApprovalLevel::Full,
        ] {
            assert_eq!(save_default_approval_level(&database, level).unwrap(), level);
            assert_eq!(load_default_approval_level(&database).unwrap(), level);
        }

        drop(database);
        let _ = std::fs::remove_dir_all(&root);
    }
}
