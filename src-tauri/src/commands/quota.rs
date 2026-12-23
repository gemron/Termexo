//! Asks each configured provider what allowance is left on its key.
//!
//! Every request goes out over the workspace's network profile, because the providers that answer
//! these endpoints sit on both sides of the GFW and a user who needs a proxy for the model needs
//! the same proxy for its balance.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::runtime::State;

use crate::agent::{AgentAdapter, AntigravityUsage, GrokBuildAdapter};
use crate::commands::agent::network_environment;
use crate::config::{AccountProfile, CredentialStore, ModelProfile};
use crate::database::WorkspaceDatabase;
use crate::quota::{self, ProviderQuota};

#[path = "antigravity_quota.rs"]
mod antigravity_quota;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const USER_AGENT: &str = "Termexo-Quota";

/// How long a reading stays fresh. Balances move only as fast as the agent spends, and these
/// endpoints are not meant to be polled — the previous local-estimate implementation rescanned
/// every event once per second and stalled the database behind it.
const CACHE_TTL: Duration = Duration::from_secs(60);

/// The agents' usage endpoints are rate limited far more aggressively than the providers' balance
/// APIs — Anthropic's answers 429 to anything that polls it — so those readings are held longer.
const AGENT_CACHE_TTL: Duration = Duration::from_secs(300);
/// OpenCode's plugin refreshes these services once a minute; use the same conservative cadence.
const OPENCODE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Distinguishes an agent subscription's cache entry from a model profile of the same id.
const AGENT_CACHE_PREFIX: &str = "agent:";
const ANTIGRAVITY_QUOTA_ID: &str = "agent:antigravity";

/// Remembers the last reading per profile so reopening the panel does not re-hit every provider.
#[derive(Default)]
pub struct QuotaCache(Mutex<HashMap<String, ProviderQuota>>);

impl QuotaCache {
    fn fresh(&self, profile_id: &str, now: i64, ttl: Duration) -> Option<ProviderQuota> {
        let cache = self.0.lock().ok()?;
        let quota = cache.get(profile_id)?;
        let age = now.saturating_sub(quota.checked_at);
        (age >= 0 && age < ttl.as_millis() as i64).then(|| quota.clone())
    }

    fn store(&self, quota: &ProviderQuota) {
        if let Ok(mut cache) = self.0.lock() {
            cache.insert(quota.profile_id.clone(), quota.clone());
        }
    }
}

/// One profile's request, resolved on the main thread so the credential store and database stay
/// off the async tasks.
struct PendingQuery {
    profile_id: String,
    profile_name: String,
    provider: String,
    parser: QuotaParser,
    request: quota::QuotaRequest,
}

enum QuotaParser {
    Provider,
    Agent(String),
    OpenCodeCodex,
    OpenCodeGo,
    Grok { config_dir: Option<String> },
}

#[crate::runtime::command]
pub async fn get_provider_quotas(
    workspace_id: Option<String>,
    force: bool,
    database: State<'_, WorkspaceDatabase>,
    credentials: State<'_, CredentialStore>,
    cache: State<'_, QuotaCache>,
    data: State<'_, crate::storage::DataDirectories>,
) -> Result<Vec<ProviderQuota>, String> {
    let now = now_ms();
    let profiles = database
        .list_model_profiles()
        .map_err(|error| error.to_string())?;
    let proxy = proxy_url(&database, &credentials, workspace_id.as_deref());

    let mut resolved = Vec::new();
    let mut pending = Vec::new();
    for profile in profiles {
        if !force {
            if let Some(cached) = cache.fresh(&profile.id, now, CACHE_TTL) {
                resolved.push(cached);
                continue;
            }
        }
        match resolve(&profile, &credentials, now) {
            Ok(query) => pending.push(query),
            Err(unavailable) => resolved.push(unavailable),
        }
    }

    // Claude Code and Codex authenticate with a subscription, so their allowance hangs off the
    // signed-in account rather than off any model profile. Isolated Grok and OpenCode accounts
    // read their own directories; system Grok/OpenCode accounts are resolved under their canonical
    // IDs below, and agents without a subscription quota endpoint (Pi, Kimi Code) are skipped so
    // they can never fall through to Codex/ChatGPT.
    let accounts = database
        .list_account_profiles()
        .map_err(|error| error.to_string())?;
    for account in accounts {
        match account.agent_type.as_str() {
            "claude" | "codex" => {
                let cache_key = format!("{AGENT_CACHE_PREFIX}{}", account.id);
                if !force {
                    if let Some(cached) = cache.fresh(&cache_key, now, AGENT_CACHE_TTL) {
                        resolved.push(cached);
                        continue;
                    }
                }
                match resolve_agent(&account, &cache_key, now, &data.active) {
                    Ok(query) => pending.push(query),
                    Err(unavailable) => resolved.push(unavailable),
                }
            }
            "grok" if !account.is_system => {
                let cache_key = format!("{AGENT_CACHE_PREFIX}{}", account.id);
                if !force {
                    if let Some(cached) = cache.fresh(&cache_key, now, AGENT_CACHE_TTL) {
                        resolved.push(cached);
                        continue;
                    }
                }
                match resolve_grok_for_account(&account, &cache_key, now) {
                    Ok(query) => pending.push(query),
                    Err(unavailable) => resolved.push(unavailable),
                }
            }
            "opencode" if !account.is_system => {
                let credentials =
                    quota::read_opencode_credentials_in(account.config_dir.as_deref());
                for source in [OpenCodeSource::Codex, OpenCodeSource::Go] {
                    if credentials
                        .as_ref()
                        .is_ok_and(|creds| !source.is_configured(creds))
                    {
                        continue;
                    }
                    let id = source.account_id(&account.id);
                    if !force {
                        if let Some(cached) = cache.fresh(&id, now, OPENCODE_CACHE_TTL) {
                            resolved.push(cached);
                            continue;
                        }
                    }
                    match resolve_opencode_for(
                        source,
                        &id,
                        &source.account_profile_name(&account.name),
                        credentials.as_ref(),
                        now,
                    ) {
                        Ok(query) => pending.push(query),
                        Err(unavailable) => resolved.push(unavailable),
                    }
                }
            }
            _ => {}
        }
    }

    let opencode_credentials = quota::read_opencode_credentials();
    for source in [OpenCodeSource::Codex, OpenCodeSource::Go] {
        if opencode_credentials
            .as_ref()
            .is_ok_and(|credentials| !source.is_configured(credentials))
        {
            continue;
        }
        let id = source.id();
        if !force {
            if let Some(cached) = cache.fresh(id, now, OPENCODE_CACHE_TTL) {
                resolved.push(cached);
                continue;
            }
        }
        match resolve_opencode(source, opencode_credentials.as_ref(), now) {
            Ok(query) => pending.push(query),
            Err(unavailable) => resolved.push(unavailable),
        }
    }

    if !force {
        if let Some(cached) = cache.fresh(quota::GROK_QUOTA_ID, now, AGENT_CACHE_TTL) {
            resolved.push(cached);
        } else {
            match resolve_grok(now) {
                Ok(query) => pending.push(query),
                Err(unavailable) => resolved.push(unavailable),
            }
        }
    } else {
        match resolve_grok(now) {
            Ok(query) => pending.push(query),
            Err(unavailable) => resolved.push(unavailable),
        }
    }

    // Antigravity uses the signed-in agy credential and the HTTP quota endpoint. No CLI process
    // is started when the allowance panel refreshes.
    let antigravity_proxy = proxy.clone();
    let antigravity_task = if !force {
        if let Some(cached) = cache.fresh(ANTIGRAVITY_QUOTA_ID, now, AGENT_CACHE_TTL) {
            resolved.push(cached);
            None
        } else {
            Some(crate::runtime::async_runtime::spawn(async move {
                resolve_antigravity(now, antigravity_proxy).await
            }))
        }
    } else {
        Some(crate::runtime::async_runtime::spawn(async move {
            resolve_antigravity(now, antigravity_proxy).await
        }))
    };

    if !pending.is_empty() {
        let client = build_client(proxy.as_deref())?;
        // One slow provider must not hold up the rest, so every request is in flight at once.
        let handles = pending
            .into_iter()
            .map(|query| {
                let client = client.clone();
                crate::runtime::async_runtime::spawn(async move { execute(client, query).await })
            })
            .collect::<Vec<_>>();
        for handle in handles {
            let quota = handle
                .await
                .map_err(|error| format!("查询供应商余量失败：{error}"))?;
            cache.store(&quota);
            resolved.push(quota);
        }
    }

    if let Some(task) = antigravity_task {
        let quota = task
            .await
            .map_err(|error| format!("查询 Antigravity 余量状态失败：{error}"))?;
        cache.store(&quota);
        resolved.push(quota);
    }

    resolved.sort_by(|left, right| left.profile_name.cmp(&right.profile_name));
    Ok(resolved)
}

/// Turns a profile into a request, or into the reason there will not be one.
fn resolve(
    profile: &ModelProfile,
    credentials: &CredentialStore,
    now: i64,
) -> Result<PendingQuery, ProviderQuota> {
    let unavailable = |reason: &str| {
        ProviderQuota::unavailable(&profile.id, &profile.name, &profile.provider, now, reason)
    };
    if !quota::supports_quota(&profile.provider) {
        return Err(unavailable("该供应商未提供余量查询接口"));
    }
    let Some(target) = profile.credential_target.as_deref() else {
        return Err(unavailable("尚未配置 API 密钥，无法查询余量"));
    };
    let api_key = match credentials.get(target) {
        Ok(key) => key,
        Err(error) => return Err(unavailable(&format!("读取 API 密钥失败：{error}"))),
    };
    // Either endpoint identifies the provider's host; the key is shared between the two protocols.
    let base_url = profile
        .claude_base_url
        .as_deref()
        .or(profile.codex_base_url.as_deref());
    let request = quota::build_request(&profile.provider, base_url, &api_key)
        .ok_or_else(|| unavailable("该供应商未提供余量查询接口"))?;
    Ok(PendingQuery {
        profile_id: profile.id.clone(),
        profile_name: profile.name.clone(),
        provider: profile.provider.clone(),
        parser: QuotaParser::Provider,
        request,
    })
}

/// Turns a signed-in account into a subscription-allowance request.
fn resolve_agent(
    account: &AccountProfile,
    cache_key: &str,
    now: i64,
    data_directory: &std::path::Path,
) -> Result<PendingQuery, ProviderQuota> {
    let provider = quota::agent_display_name(&account.agent_type);
    if !quota::supports_agent_subscription_quota(&account.agent_type) {
        return Err(ProviderQuota::unavailable(
            cache_key,
            &account.name,
            provider,
            now,
            format!("{provider} 暂不支持账号订阅余量查询"),
        ));
    }
    #[cfg(target_os = "macos")]
    if account.agent_type == "claude" {
        return Err(claude_status_quota(account, cache_key, now, data_directory));
    }
    let _ = data_directory;
    let token = quota::read_agent_token(&account.agent_type, account.config_dir.as_deref())
        .map_err(|reason| {
            ProviderQuota::unavailable(cache_key, &account.name, provider, now, reason)
        })?;
    let request = quota::build_agent_request(&account.agent_type, &token).ok_or_else(|| {
        ProviderQuota::unavailable(
            cache_key,
            &account.name,
            provider,
            now,
            format!("{provider} 暂不支持账号订阅余量查询"),
        )
    })?;
    Ok(PendingQuery {
        profile_id: cache_key.to_owned(),
        profile_name: account.name.clone(),
        provider: provider.to_owned(),
        parser: QuotaParser::Agent(account.agent_type.clone()),
        request,
    })
}

/// Claude Code's allowance as its status line last reported it, in place of a request that would
/// need the OAuth token out of the macOS Keychain.
#[cfg(target_os = "macos")]
fn claude_status_quota(
    account: &AccountProfile,
    cache_key: &str,
    now: i64,
    data_directory: &std::path::Path,
) -> ProviderQuota {
    let provider = quota::agent_display_name(&account.agent_type);
    let unavailable =
        |reason: &str| ProviderQuota::unavailable(cache_key, &account.name, provider, now, reason);
    if crate::claude_status::user_has_status_line() {
        return unavailable(
            "Claude Code is using your own status line, so Termexo cannot read the allowance from it.",
        );
    }
    let Some(stored) = crate::claude_status::read_allowance(
        data_directory,
        account.config_dir.as_deref(),
        now / 1000,
    ) else {
        return unavailable(
            "No allowance reported yet. It appears after Claude Code answers in a Termexo terminal (Pro and Max plans).",
        );
    };
    match quota::parse_agent_response(&account.agent_type, &stored.body) {
        Ok(entries) => ProviderQuota {
            profile_id: cache_key.to_owned(),
            profile_name: account.name.clone(),
            official: quota::is_official(provider),
            provider: provider.to_owned(),
            entries,
            checked_at: stored.updated_at,
            diagnostic: None,
        },
        Err(reason) => unavailable(&reason),
    }
}

#[derive(Clone, Copy)]
enum OpenCodeSource {
    Codex,
    Go,
}

impl OpenCodeSource {
    fn id(self) -> &'static str {
        match self {
            Self::Codex => quota::OPENCODE_CODEX_QUOTA_ID,
            Self::Go => quota::OPENCODE_GO_QUOTA_ID,
        }
    }

    fn profile_name(self) -> &'static str {
        match self {
            Self::Codex => quota::OPENCODE_CODEX_PROFILE_NAME,
            Self::Go => quota::OPENCODE_GO_PROFILE_NAME,
        }
    }

    fn is_configured(self, credentials: &quota::OpenCodeCredentials) -> bool {
        match self {
            Self::Codex => credentials.codex.is_some(),
            Self::Go => credentials.go_api_key.is_some(),
        }
    }

    fn account_id(self, account_id: &str) -> String {
        match self {
            Self::Codex => format!("{AGENT_CACHE_PREFIX}{account_id}:codex"),
            Self::Go => format!("{AGENT_CACHE_PREFIX}{account_id}:go"),
        }
    }

    fn account_profile_name(self, account_name: &str) -> String {
        match self {
            Self::Codex => format!("{account_name} · Codex"),
            Self::Go => format!("{account_name} · Go"),
        }
    }
}

fn resolve_opencode(
    source: OpenCodeSource,
    credentials: Result<&quota::OpenCodeCredentials, &String>,
    now: i64,
) -> Result<PendingQuery, ProviderQuota> {
    resolve_opencode_for(source, source.id(), source.profile_name(), credentials, now)
}

fn resolve_opencode_for(
    source: OpenCodeSource,
    profile_id: &str,
    profile_name: &str,
    credentials: Result<&quota::OpenCodeCredentials, &String>,
    now: i64,
) -> Result<PendingQuery, ProviderQuota> {
    let unavailable = |reason: String| {
        ProviderQuota::unavailable(
            profile_id,
            profile_name,
            quota::OPENCODE_PROVIDER_LABEL,
            now,
            reason,
        )
    };
    let credentials = credentials.map_err(|reason| unavailable(reason.clone()))?;
    let (parser, request) = match source {
        OpenCodeSource::Codex => {
            let credential = credentials
                .codex
                .as_ref()
                .ok_or_else(|| unavailable("OpenCode 尚未连接 ChatGPT Plus/Pro".to_owned()))?;
            (
                QuotaParser::OpenCodeCodex,
                quota::build_opencode_codex_request(credential),
            )
        }
        OpenCodeSource::Go => {
            let api_key = credentials
                .go_api_key
                .as_deref()
                .ok_or_else(|| unavailable("OpenCode 尚未连接 OpenCode Go".to_owned()))?;
            (
                QuotaParser::OpenCodeGo,
                quota::build_opencode_go_request(api_key),
            )
        }
    };
    Ok(PendingQuery {
        profile_id: profile_id.to_owned(),
        profile_name: profile_name.to_owned(),
        provider: quota::OPENCODE_PROVIDER_LABEL.to_owned(),
        parser,
        request,
    })
}

fn resolve_grok(now: i64) -> Result<PendingQuery, ProviderQuota> {
    resolve_grok_entry(quota::GROK_QUOTA_ID, quota::AGENT_GROK_LABEL, None, now)
}

fn resolve_grok_for_account(
    account: &AccountProfile,
    cache_key: &str,
    now: i64,
) -> Result<PendingQuery, ProviderQuota> {
    resolve_grok_entry(cache_key, &account.name, account.config_dir.as_deref(), now)
}

fn resolve_grok_entry(
    profile_id: &str,
    profile_name: &str,
    config_dir: Option<&str>,
    now: i64,
) -> Result<PendingQuery, ProviderQuota> {
    let unavailable = |reason: String| {
        ProviderQuota::unavailable(
            profile_id,
            profile_name,
            quota::AGENT_GROK_LABEL,
            now,
            reason,
        )
    };
    let installation = GrokBuildAdapter::new()
        .detect()
        .map_err(|error| unavailable(error.to_string()))?;
    if !installation.installed {
        return Err(unavailable("未检测到 Grok Build CLI".into()));
    }
    let credential = quota::read_grok_credential_in(config_dir).map_err(unavailable)?;
    let proxy_base_url = std::env::var("GROK_CLI_CHAT_PROXY_BASE_URL").ok();
    Ok(PendingQuery {
        profile_id: profile_id.into(),
        profile_name: profile_name.into(),
        provider: quota::AGENT_GROK_LABEL.into(),
        parser: QuotaParser::Grok {
            config_dir: config_dir.map(str::to_owned),
        },
        request: quota::build_grok_request(
            &credential,
            installation.version.as_deref(),
            proxy_base_url.as_deref(),
        ),
    })
}

async fn resolve_antigravity(now: i64, proxy: Option<String>) -> ProviderQuota {
    let client = match build_client(proxy.as_deref()) {
        Ok(client) => client,
        Err(reason) => {
            return ProviderQuota::unavailable(
                ANTIGRAVITY_QUOTA_ID,
                quota::AGENT_ANTIGRAVITY_LABEL,
                quota::AGENT_ANTIGRAVITY_LABEL,
                now,
                reason,
            )
        }
    };
    let usage = match antigravity_quota::read_usage(&client).await {
        Ok(usage) => usage,
        Err(reason) => {
            return ProviderQuota::unavailable(
                ANTIGRAVITY_QUOTA_ID,
                quota::AGENT_ANTIGRAVITY_LABEL,
                quota::AGENT_ANTIGRAVITY_LABEL,
                now,
                reason,
            )
        }
    };

    let entries = antigravity_entries(&usage);
    if entries.is_empty() {
        return ProviderQuota::unavailable(
            ANTIGRAVITY_QUOTA_ID,
            quota::AGENT_ANTIGRAVITY_LABEL,
            quota::AGENT_ANTIGRAVITY_LABEL,
            now,
            "Antigravity 未报告任何额度窗口",
        );
    }
    ProviderQuota {
        profile_id: ANTIGRAVITY_QUOTA_ID.to_owned(),
        profile_name: quota::AGENT_ANTIGRAVITY_LABEL.to_owned(),
        provider: quota::AGENT_ANTIGRAVITY_LABEL.to_owned(),
        official: quota::is_official(quota::AGENT_ANTIGRAVITY_LABEL),
        entries,
        checked_at: now,
        diagnostic: None,
    }
}

/// One line per allowance window, named by the group of models that shares it.
///
/// A group's name is what distinguishes the windows — "Gemini Models" and "Claude and GPT models"
/// each have a window called "Weekly Limit Remaining", so the bucket's own name alone would give
/// two identical rows. Within a group the shorter windows come first, so a five-hour cap sits
/// above the weekly one.
fn antigravity_entries(usage: &AntigravityUsage) -> Vec<quota::QuotaEntry> {
    let mut entries = Vec::new();
    for group in &usage.groups {
        let group_name = group.name.trim();
        let mut lines = Vec::new();
        for bucket in &group.buckets {
            let Some(remaining) = bucket.remaining_fraction else {
                continue;
            };
            if !(0.0..=1.0).contains(&remaining) {
                continue;
            }
            let bucket_name = strip_group_prefix(bucket.name.trim(), group_name);
            let label = match (group_name, bucket_name) {
                ("", "") => continue,
                ("", name) => name.to_owned(),
                (group_name, "") => group_name.to_owned(),
                (group_name, name) => format!("{group_name} · {name}"),
            };
            lines.push((
                antigravity_window_rank(bucket_name),
                quota::remaining_share_entry(label, remaining, bucket.reset_time.as_deref()),
            ));
        }
        // Stable, so windows of the same length keep the order the service sent.
        lines.sort_by_key(|(rank, _)| *rank);
        entries.extend(lines.into_iter().map(|(_, entry)| entry));
    }
    entries
}

/// "Gemini 4 Argon · Gemini 4 Argon Weekly Limit" says the model twice; keep only the window.
fn strip_group_prefix<'a>(name: &'a str, group: &str) -> &'a str {
    if group.is_empty() {
        return name;
    }
    match name.get(..group.len()) {
        Some(prefix) if prefix.eq_ignore_ascii_case(group) => {
            let rest = &name[group.len()..];
            if rest.starts_with(char::is_whitespace) && !rest.trim().is_empty() {
                rest.trim_start()
            } else {
                name
            }
        }
        _ => name,
    }
}

/// Shorter windows sort first: hours, then days, weeks and months.
fn antigravity_window_rank(name: &str) -> u8 {
    let name = name.to_ascii_lowercase();
    if name.contains("hour") {
        0
    } else if name.contains("daily") || name.contains("day") {
        1
    } else if name.contains("week") {
        2
    } else if name.contains("month") {
        3
    } else {
        4
    }
}

async fn execute(client: reqwest::Client, query: PendingQuery) -> ProviderQuota {
    let checked_at = now_ms();
    let unavailable = |reason: String| {
        ProviderQuota::unavailable(
            &query.profile_id,
            &query.profile_name,
            &query.provider,
            checked_at,
            reason,
        )
    };

    let mut builder = client.get(&query.request.url);
    for (name, value) in &query.request.headers {
        builder = builder.header(*name, value);
    }
    let response = match builder.send().await {
        Ok(response) => response,
        Err(error) => return unavailable(format!("请求余量接口失败：{error}")),
    };
    if matches!(&query.parser, QuotaParser::Grok { .. })
        && (response.status() == reqwest::StatusCode::UNAUTHORIZED
            || response.status() == reqwest::StatusCode::FORBIDDEN)
    {
        return unavailable("Grok Build 登录状态已失效，请运行 grok login".into());
    }
    if !response.status().is_success() {
        return unavailable(format!("余量接口返回 {}", response.status()));
    }
    let body = match response.json::<serde_json::Value>().await {
        Ok(body) => body,
        Err(error) => return unavailable(format!("解析余量响应失败：{error}")),
    };

    let parsed = match &query.parser {
        QuotaParser::Provider => quota::parse_response(&query.provider, &body),
        QuotaParser::Agent(agent_type) => quota::parse_agent_response(agent_type, &body),
        QuotaParser::OpenCodeCodex => quota::parse_opencode_codex_response(&body),
        QuotaParser::OpenCodeGo => quota::parse_opencode_go_response(&body),
        QuotaParser::Grok { config_dir } => {
            match quota::latest_grok_free_usage_exhaustion_for(config_dir.as_deref()) {
                Some(exhausted_at) => {
                    quota::parse_grok_response_with_exhaustion(&body, Some(exhausted_at))
                }
                None => quota::parse_grok_response(&body),
            }
        }
    };
    match parsed {
        Ok(entries) => ProviderQuota {
            profile_id: query.profile_id,
            profile_name: query.profile_name,
            official: quota::is_official(&query.provider),
            provider: query.provider,
            entries,
            checked_at,
            diagnostic: None,
        },
        Err(reason) => {
            // The message carries key names only, so it is safe to log and to show.
            tracing::warn!("{reason}");
            unavailable(reason)
        }
    }
}

fn build_client(proxy: Option<&str>) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(REQUEST_TIMEOUT);
    if let Some(proxy) = proxy {
        let proxy = reqwest::Proxy::all(proxy)
            .map_err(|error| format!("代理配置无效，无法查询余量：{error}"))?;
        builder = builder.proxy(proxy);
    }
    builder
        .build()
        .map_err(|error| format!("无法创建余量查询请求：{error}"))
}

/// Reuses the agents' own proxy resolution so the balance follows the model traffic.
fn proxy_url(
    database: &WorkspaceDatabase,
    credentials: &CredentialStore,
    workspace_id: Option<&str>,
) -> Option<String> {
    let environment = network_environment(database, credentials, workspace_id).ok()?;
    environment
        .get("HTTPS_PROXY")
        .or_else(|| environment.get("HTTP_PROXY"))
        .or_else(|| environment.get("ALL_PROXY"))
        .cloned()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage(payload: &str) -> AntigravityUsage {
        serde_json::from_str(payload).unwrap()
    }

    /// Both groups name their window the same thing, so the group has to be part of the label or
    /// the panel shows two identical rows.
    #[test]
    fn each_group_window_becomes_its_own_named_line() {
        let usage = usage(
            r#"{"groups":[
                {"name":"Gemini Models","buckets":[
                    {"name":"Weekly Limit Remaining","remaining_fraction":0,
                     "reset_time":"2026-09-18T16:45:19Z"}]},
                {"name":"Claude and GPT models","buckets":[
                    {"name":"Weekly Limit Remaining","remaining_fraction":1}]}]}"#,
        );

        let entries = antigravity_entries(&usage);

        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].label, "Gemini Models · Weekly Limit Remaining");
        assert_eq!(entries[0].percent, Some(100.0));
        assert_eq!(
            entries[1].label,
            "Claude and GPT models · Weekly Limit Remaining"
        );
        assert_eq!(entries[1].percent, Some(0.0));
    }

    /// A window with no figure is skipped rather than drawn as an empty bar.
    #[test]
    fn a_window_without_a_share_is_skipped() {
        let usage = usage(r#"{"groups":[{"name":"G","buckets":[{"name":"W"}]}]}"#);

        assert!(antigravity_entries(&usage).is_empty());
    }

    /// The five-hour cap is the one that runs out first, so it is listed above the weekly one.
    #[test]
    fn shorter_windows_lead_within_a_group() {
        let usage = usage(
            r#"{"groups":[
                {"name":"","buckets":[
                    {"name":"Five Hour Limit Remaining","remaining_fraction":0.98}]},
                {"name":"Claude and GPT models","buckets":[
                    {"name":"Weekly Limit Remaining","remaining_fraction":1},
                    {"name":"Five Hour Limit Remaining","remaining_fraction":1}]},
                {"name":"Gemini 4 Argon","buckets":[
                    {"name":"Gemini 4 Argon Weekly Limit","remaining_fraction":0.8451}]}]}"#,
        );

        let labels: Vec<_> = antigravity_entries(&usage)
            .into_iter()
            .map(|entry| entry.label)
            .collect();

        assert_eq!(
            labels,
            [
                "Five Hour Limit Remaining",
                "Claude and GPT models · Five Hour Limit Remaining",
                "Claude and GPT models · Weekly Limit Remaining",
                "Gemini 4 Argon · Weekly Limit",
            ]
        );
    }

    #[test]
    fn opencode_sources_are_offered_only_for_credentials_that_exist() {
        let credentials = quota::OpenCodeCredentials {
            codex: Some(quota::OpenCodeCodexCredential {
                access_token: "token".to_owned(),
                account_id: None,
            }),
            go_api_key: None,
        };

        assert!(OpenCodeSource::Codex.is_configured(&credentials));
        assert!(!OpenCodeSource::Go.is_configured(&credentials));
    }

    #[test]
    fn an_opencode_source_resolves_to_its_stable_panel_identity() {
        let credentials = quota::OpenCodeCredentials {
            codex: None,
            go_api_key: Some("go-key".to_owned()),
        };

        let query = resolve_opencode(OpenCodeSource::Go, Ok(&credentials), 42).unwrap();

        assert_eq!(query.profile_id, quota::OPENCODE_GO_QUOTA_ID);
        assert_eq!(query.profile_name, quota::OPENCODE_GO_PROFILE_NAME);
        assert_eq!(query.provider, quota::OPENCODE_PROVIDER_LABEL);
        assert!(matches!(query.parser, QuotaParser::OpenCodeGo));
    }

    #[test]
    fn resolve_agent_rejects_grok_opencode_pi_and_kimi_instead_of_reading_codex() {
        let dir = std::env::temp_dir();
        for (id, name, agent_type, expected_provider) in [
            ("grok-system", "系统 Grok 账号", "grok", quota::AGENT_GROK_LABEL),
            (
                "opencode-system",
                "系统 OpenCode 账号",
                "opencode",
                quota::OPENCODE_PROVIDER_LABEL,
            ),
            ("pi-system", "系统 Pi 账号", "pi", quota::AGENT_PI_LABEL),
            (
                "kimi-system",
                "系统 Kimi Code 账号",
                "kimi",
                quota::AGENT_KIMI_LABEL,
            ),
        ] {
            let account = AccountProfile {
                id: id.into(),
                name: name.into(),
                agent_type: agent_type.into(),
                login_method: crate::config::AccountLoginMethod::default(),
                config_dir: None,
                is_default: true,
                is_system: true,
                authenticated: true,
                diagnostic: String::new(),
            };
            let unavailable = resolve_agent(&account, &format!("agent:{id}"), 123, &dir)
                .err()
                .expect("non-claude/codex account must not build a Codex/ChatGPT quota request");
            assert_eq!(unavailable.provider, expected_provider);
            assert!(unavailable.entries.is_empty());
            assert!(unavailable
                .diagnostic
                .as_deref()
                .unwrap_or_default()
                .contains("暂不支持"));
        }
    }

    #[test]
    fn custom_opencode_account_resolves_its_own_identity_and_label() {
        let credentials = quota::OpenCodeCredentials {
            codex: Some(quota::OpenCodeCodexCredential {
                access_token: "token".to_owned(),
                account_id: None,
            }),
            go_api_key: None,
        };
        let id = OpenCodeSource::Codex.account_id("opencode-work");
        let name = OpenCodeSource::Codex.account_profile_name("Work OpenCode");
        let query = resolve_opencode_for(
            OpenCodeSource::Codex,
            &id,
            &name,
            Ok(&credentials),
            42,
        )
        .unwrap();

        assert_eq!(query.profile_id, "agent:opencode-work:codex");
        assert_eq!(query.profile_name, "Work OpenCode · Codex");
        assert_eq!(query.provider, quota::OPENCODE_PROVIDER_LABEL);
    }
}
