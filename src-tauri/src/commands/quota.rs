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
use crate::quota::{self, ProviderQuota, QuotaFailure};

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

/// Holds both the TTL-bounded latest response and the last successful reading per profile,
/// so a transient failure never erases the last known allowance or displays it as zero.
#[derive(Default)]
struct QuotaCacheState {
    latest: HashMap<String, ProviderQuota>,
    last_success: HashMap<String, ProviderQuota>,
}

/// Remembers the last reading per profile so reopening the panel does not re-hit every provider.
#[derive(Default)]
pub struct QuotaCache(Mutex<QuotaCacheState>);

impl QuotaCache {
    fn fresh(&self, profile_id: &str, now: i64, ttl: Duration) -> Option<ProviderQuota> {
        let cache = self.0.lock().ok()?;
        let quota = cache.latest.get(profile_id)?;
        let age = now.saturating_sub(quota.checked_at);
        (age >= 0 && age < ttl.as_millis() as i64).then(|| quota.clone())
    }

    /// Records a network-query result into `latest` (for TTL throttling) and updates
    /// `last_success` when valid. When a query fails after an earlier success, returns
    /// the prior entries marked `stale` with the new failure metadata.
    fn record(&self, quota: ProviderQuota) -> ProviderQuota {
        let Ok(mut cache) = self.0.lock() else {
            return quota;
        };
        if quota.is_success() {
            cache
                .last_success
                .insert(quota.profile_id.clone(), quota.clone());
            cache.latest.insert(quota.profile_id.clone(), quota.clone());
            return quota;
        }
        let resolved = if quota.failure != Some(QuotaFailure::Unsupported) {
            cache
                .last_success
                .get(&quota.profile_id)
                .map(|previous| quota.stale_from(previous))
                .unwrap_or(quota)
        } else {
            quota
        };
        cache
            .latest
            .insert(resolved.profile_id.clone(), resolved.clone());
        resolved
    }

    /// Resolves a local precondition failure (missing key, missing login, unsupported provider)
    /// without storing it in the TTL cache, so logging in externally takes effect immediately.
    fn resolve_local_failure(&self, quota: ProviderQuota) -> ProviderQuota {
        if quota.is_success() {
            return self.record(quota);
        }
        if quota.failure == Some(QuotaFailure::Unsupported) {
            return quota;
        }
        let Ok(cache) = self.0.lock() else {
            return quota;
        };
        cache
            .last_success
            .get(&quota.profile_id)
            .map(|previous| quota.stale_from(previous))
            .unwrap_or(quota)
    }

    /// Drops both the TTL reading and the last known good value for one profile or account key.
    pub fn forget(&self, profile_id: &str) {
        if let Ok(mut cache) = self.0.lock() {
            cache.latest.remove(profile_id);
            cache.last_success.remove(profile_id);
        }
    }

    /// Drops every quota cache key owned by an account so switching or editing an account never
    /// surfaces the previous account's allowance.
    pub fn forget_account(&self, account: &AccountProfile) {
        self.forget(&format!("{AGENT_CACHE_PREFIX}{}", account.id));
        match account.agent_type.as_str() {
            "opencode" => {
                self.forget(&OpenCodeSource::Codex.account_id(&account.id));
                self.forget(&OpenCodeSource::Go.account_id(&account.id));
                if account.is_system {
                    self.forget(quota::OPENCODE_CODEX_QUOTA_ID);
                    self.forget(quota::OPENCODE_GO_QUOTA_ID);
                }
            }
            "grok" if account.is_system => {
                self.forget(quota::GROK_QUOTA_ID);
            }
            "antigravity" if account.is_system => {
                self.forget(ANTIGRAVITY_QUOTA_ID);
            }
            _ => {}
        }
    }

    /// Expires TTL entries without dropping `last_success`, used when network proxy settings change.
    pub fn clear_latest(&self) {
        if let Ok(mut cache) = self.0.lock() {
            cache.latest.clear();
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
            Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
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
                    Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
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
                    Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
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
                        Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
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
            Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
        }
    }

    if !force {
        if let Some(cached) = cache.fresh(quota::GROK_QUOTA_ID, now, AGENT_CACHE_TTL) {
            resolved.push(cached);
        } else {
            match resolve_grok(now) {
                Ok(query) => pending.push(query),
                Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
            }
        }
    } else {
        match resolve_grok(now) {
            Ok(query) => pending.push(query),
            Err(unavailable) => resolved.push(cache.resolve_local_failure(unavailable)),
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
            resolved.push(cache.record(quota));
        }
    }

    if let Some(task) = antigravity_task {
        let quota = task
            .await
            .map_err(|error| format!("查询 Antigravity 余量状态失败：{error}"))?;
        resolved.push(cache.record(quota));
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
    let unavailable = |failure: QuotaFailure, reason: &str| {
        ProviderQuota::unavailable(
            &profile.id,
            &profile.name,
            &profile.provider,
            now,
            Some(failure),
            reason,
        )
    };
    if !quota::supports_quota(&profile.provider) {
        return Err(unavailable(
            QuotaFailure::Unsupported,
            "该供应商未提供余量查询接口",
        ));
    }
    let Some(target) = profile.credential_target.as_deref() else {
        return Err(unavailable(
            QuotaFailure::Unauthenticated,
            "尚未配置 API 密钥，无法查询余量",
        ));
    };
    let api_key = match credentials.get(target) {
        Ok(key) => key,
        Err(error) => {
            return Err(unavailable(
                QuotaFailure::Unauthenticated,
                &format!("读取 API 密钥失败：{error}"),
            ))
        }
    };
    // Either endpoint identifies the provider's host; the key is shared between the two protocols.
    let base_url = profile
        .claude_base_url
        .as_deref()
        .or(profile.codex_base_url.as_deref());
    let request = quota::build_request(&profile.provider, base_url, &api_key)
        .ok_or_else(|| unavailable(QuotaFailure::Unsupported, "该供应商未提供余量查询接口"))?;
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
            Some(QuotaFailure::Unsupported),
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
            ProviderQuota::unavailable(
                cache_key,
                &account.name,
                provider,
                now,
                Some(QuotaFailure::Unauthenticated),
                reason,
            )
        })?;
    let request = quota::build_agent_request(&account.agent_type, &token).ok_or_else(|| {
        ProviderQuota::unavailable(
            cache_key,
            &account.name,
            provider,
            now,
            Some(QuotaFailure::Unsupported),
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
    let unavailable = |failure: Option<QuotaFailure>, reason: &str| {
        ProviderQuota::unavailable(cache_key, &account.name, provider, now, failure, reason)
    };
    if crate::claude_status::user_has_status_line() {
        return unavailable(
            Some(QuotaFailure::Unsupported),
            "Claude Code is using your own status line, so Termexo cannot read the allowance from it.",
        );
    }
    let Some(stored) = crate::claude_status::read_allowance(
        data_directory,
        account.config_dir.as_deref(),
        now / 1000,
    ) else {
        return unavailable(
            None,
            "No allowance reported yet. It appears after Claude Code answers in a Termexo terminal (Pro and Max plans).",
        );
    };
    match quota::parse_agent_response(&account.agent_type, &stored.body) {
        Ok(entries) => ProviderQuota::available(
            cache_key,
            &account.name,
            provider,
            stored.updated_at,
            entries,
            false,
        ),
        Err(reason) => unavailable(Some(QuotaFailure::Parse), &reason),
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
    let unavailable = |failure: QuotaFailure, reason: String| {
        ProviderQuota::unavailable(
            profile_id,
            profile_name,
            quota::OPENCODE_PROVIDER_LABEL,
            now,
            Some(failure),
            reason,
        )
    };
    let credentials =
        credentials.map_err(|reason| unavailable(QuotaFailure::Unauthenticated, reason.clone()))?;
    let (parser, request) = match source {
        OpenCodeSource::Codex => {
            let credential = credentials.codex.as_ref().ok_or_else(|| {
                unavailable(
                    QuotaFailure::Unauthenticated,
                    "OpenCode 尚未连接 ChatGPT Plus/Pro".to_owned(),
                )
            })?;
            (
                QuotaParser::OpenCodeCodex,
                quota::build_opencode_codex_request(credential),
            )
        }
        OpenCodeSource::Go => {
            let api_key = credentials.go_api_key.as_deref().ok_or_else(|| {
                unavailable(
                    QuotaFailure::Unauthenticated,
                    "OpenCode 尚未连接 OpenCode Go".to_owned(),
                )
            })?;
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
    let unavailable = |failure: QuotaFailure, reason: String| {
        ProviderQuota::unavailable(
            profile_id,
            profile_name,
            quota::AGENT_GROK_LABEL,
            now,
            Some(failure),
            reason,
        )
    };
    let installation = GrokBuildAdapter::new()
        .detect()
        .map_err(|error| unavailable(QuotaFailure::Unsupported, error.to_string()))?;
    if !installation.installed {
        return Err(unavailable(
            QuotaFailure::Unsupported,
            "未检测到 Grok Build CLI".into(),
        ));
    }
    let credential = quota::read_grok_credential_in(config_dir)
        .map_err(|reason| unavailable(QuotaFailure::Unauthenticated, reason))?;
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
                Some(QuotaFailure::Network),
                reason,
            )
        }
    };
    let usage = match antigravity_quota::read_usage(&client).await {
        Ok(usage) => usage,
        Err((failure, reason)) => {
            return ProviderQuota::unavailable(
                ANTIGRAVITY_QUOTA_ID,
                quota::AGENT_ANTIGRAVITY_LABEL,
                quota::AGENT_ANTIGRAVITY_LABEL,
                now,
                Some(failure),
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
            Some(QuotaFailure::Parse),
            "Antigravity 未报告任何额度窗口",
        );
    }
    ProviderQuota::available(
        ANTIGRAVITY_QUOTA_ID,
        quota::AGENT_ANTIGRAVITY_LABEL,
        quota::AGENT_ANTIGRAVITY_LABEL,
        now,
        entries,
        false,
    )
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

fn failure_for_status(status: reqwest::StatusCode) -> QuotaFailure {
    match status {
        reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => {
            QuotaFailure::Unauthenticated
        }
        reqwest::StatusCode::TOO_MANY_REQUESTS => QuotaFailure::RateLimited,
        reqwest::StatusCode::REQUEST_TIMEOUT | reqwest::StatusCode::GATEWAY_TIMEOUT => {
            QuotaFailure::Timeout
        }
        _ => QuotaFailure::Network,
    }
}

fn failure_for_reqwest(error: &reqwest::Error, parsing_body: bool) -> QuotaFailure {
    if error.is_timeout() {
        QuotaFailure::Timeout
    } else if parsing_body && error.is_decode() {
        QuotaFailure::Parse
    } else {
        QuotaFailure::Network
    }
}

async fn execute(client: reqwest::Client, query: PendingQuery) -> ProviderQuota {
    let checked_at = now_ms();
    let unavailable = |failure: QuotaFailure, reason: String| {
        ProviderQuota::unavailable(
            &query.profile_id,
            &query.profile_name,
            &query.provider,
            checked_at,
            Some(failure),
            reason,
        )
    };

    let mut builder = client.get(&query.request.url);
    for (name, value) in &query.request.headers {
        builder = builder.header(*name, value);
    }
    let response = match builder.send().await {
        Ok(response) => response,
        Err(error) => {
            return unavailable(
                failure_for_reqwest(&error, false),
                format!("请求余量接口失败：{error}"),
            )
        }
    };
    if matches!(&query.parser, QuotaParser::Grok { .. })
        && (response.status() == reqwest::StatusCode::UNAUTHORIZED
            || response.status() == reqwest::StatusCode::FORBIDDEN)
    {
        return unavailable(
            QuotaFailure::Unauthenticated,
            "Grok Build 登录状态已失效，请运行 grok login".into(),
        );
    }
    if !response.status().is_success() {
        return unavailable(
            failure_for_status(response.status()),
            format!("余量接口返回 {}", response.status()),
        );
    }
    let body = match response.json::<serde_json::Value>().await {
        Ok(body) => body,
        Err(error) => {
            return unavailable(
                failure_for_reqwest(&error, true),
                format!("解析余量响应失败：{error}"),
            )
        }
    };

    let parsed: Result<(Vec<quota::QuotaEntry>, bool), String> = match &query.parser {
        QuotaParser::Provider => {
            quota::parse_response(&query.provider, &body).map(|entries| (entries, false))
        }
        QuotaParser::Agent(agent_type) => {
            quota::parse_agent_response(agent_type, &body).map(|entries| (entries, false))
        }
        QuotaParser::OpenCodeCodex => {
            quota::parse_opencode_codex_response(&body).map(|entries| (entries, false))
        }
        QuotaParser::OpenCodeGo => {
            quota::parse_opencode_go_response(&body).map(|entries| (entries, false))
        }
        QuotaParser::Grok { config_dir } => {
            match quota::latest_grok_free_usage_exhaustion_for(config_dir.as_deref()) {
                Some(exhausted_at) => quota::parse_grok_response_status(&body, Some(exhausted_at)),
                None => quota::parse_grok_response_status(&body, None),
            }
        }
    };
    match parsed {
        Ok((entries, exhausted)) => ProviderQuota::available(
            query.profile_id,
            query.profile_name,
            query.provider,
            checked_at,
            entries,
            exhausted,
        ),
        Err(reason) => {
            // The message carries key names only, so it is safe to log and to show.
            tracing::warn!("{reason}");
            unavailable(QuotaFailure::Parse, reason)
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
        let query =
            resolve_opencode_for(OpenCodeSource::Codex, &id, &name, Ok(&credentials), 42).unwrap();

        assert_eq!(query.profile_id, "agent:opencode-work:codex");
        assert_eq!(query.profile_name, "Work OpenCode · Codex");
        assert_eq!(query.provider, quota::OPENCODE_PROVIDER_LABEL);
    }

    fn sample_entry(total: Option<f64>, remaining: Option<f64>) -> quota::QuotaEntry {
        quota::QuotaEntry {
            label: "5h Window".into(),
            unit: quota::QuotaUnit::Tokens,
            currency: None,
            total,
            used: total.and_then(|t| remaining.map(|r| t - r)),
            remaining,
            percent: None,
            resets_at: None,
        }
    }

    #[test]
    fn quota_cache_preserves_last_success_as_stale_and_recovers_on_success() {
        let cache = QuotaCache::default();
        let ok = ProviderQuota::available(
            "profile-1",
            "My GLM",
            "GLM",
            1_000,
            vec![sample_entry(Some(100.0), Some(42.0))],
            false,
        );
        let first = cache.record(ok.clone());
        assert_eq!(first.status, quota::QuotaStatus::Fresh);
        assert_eq!(first.last_success_at, Some(1_000));
        assert_eq!(first.failure, None);

        let failed = ProviderQuota::unavailable(
            "profile-1",
            "My GLM",
            "GLM",
            2_000,
            Some(QuotaFailure::Timeout),
            "request timed out",
        );
        let stale = cache.record(failed);
        assert_eq!(stale.status, quota::QuotaStatus::Stale);
        assert_eq!(stale.failure, Some(QuotaFailure::Timeout));
        assert_eq!(stale.checked_at, 2_000);
        assert_eq!(stale.last_success_at, Some(1_000));
        assert_eq!(stale.entries, ok.entries);
        assert_eq!(stale.diagnostic.as_deref(), Some("request timed out"));
        assert!(cache.fresh("profile-1", 2_500, CACHE_TTL).is_some());

        let recovered = cache.record(ProviderQuota::available(
            "profile-1",
            "My GLM",
            "GLM",
            3_000,
            vec![sample_entry(Some(100.0), Some(38.0))],
            false,
        ));
        assert_eq!(recovered.status, quota::QuotaStatus::Fresh);
        assert_eq!(recovered.failure, None);
        assert_eq!(recovered.diagnostic, None);
        assert_eq!(recovered.last_success_at, Some(3_000));
    }

    #[test]
    fn quota_cache_reports_unknown_without_prior_success_and_after_forget() {
        let cache = QuotaCache::default();
        let never_ok = cache.record(ProviderQuota::unavailable(
            "profile-2",
            "MiniMax",
            "MiniMax",
            1_000,
            Some(QuotaFailure::Network),
            "connection refused",
        ));
        assert_eq!(never_ok.status, quota::QuotaStatus::Unknown);
        assert_eq!(never_ok.failure, Some(QuotaFailure::Network));
        assert!(never_ok.entries.is_empty());
        assert_eq!(never_ok.last_success_at, None);

        cache.record(ProviderQuota::available(
            "profile-2",
            "MiniMax",
            "MiniMax",
            2_000,
            vec![sample_entry(Some(100.0), Some(20.0))],
            false,
        ));
        cache.forget("profile-2");

        let after_forget = cache.record(ProviderQuota::unavailable(
            "profile-2",
            "MiniMax",
            "MiniMax",
            3_000,
            Some(QuotaFailure::Unauthenticated),
            "invalid api key",
        ));
        assert_eq!(after_forget.status, quota::QuotaStatus::Unknown);
        assert!(after_forget.entries.is_empty());
        assert_eq!(after_forget.last_success_at, None);
    }

    #[test]
    fn quota_cache_forget_account_clears_all_related_keys_and_clear_latest_keeps_last_success() {
        let cache = QuotaCache::default();
        let account = AccountProfile {
            id: "opencode-sys".into(),
            name: "System OpenCode".into(),
            agent_type: "opencode".into(),
            login_method: crate::config::AccountLoginMethod::default(),
            config_dir: None,
            is_default: true,
            is_system: true,
            authenticated: true,
            diagnostic: String::new(),
        };
        for key in [
            "agent:opencode-sys",
            "agent:opencode-sys:codex",
            quota::OPENCODE_CODEX_QUOTA_ID,
            quota::OPENCODE_GO_QUOTA_ID,
        ] {
            cache.record(ProviderQuota::available(
                key,
                "OpenCode",
                quota::OPENCODE_PROVIDER_LABEL,
                1_000,
                vec![sample_entry(Some(100.0), Some(50.0))],
                false,
            ));
        }
        cache.forget_account(&account);
        for key in [
            "agent:opencode-sys",
            "agent:opencode-sys:codex",
            quota::OPENCODE_CODEX_QUOTA_ID,
            quota::OPENCODE_GO_QUOTA_ID,
        ] {
            let next = cache.record(ProviderQuota::unavailable(
                key,
                "OpenCode",
                quota::OPENCODE_PROVIDER_LABEL,
                2_000,
                Some(QuotaFailure::Network),
                "offline",
            ));
            assert_eq!(next.status, quota::QuotaStatus::Unknown);
            assert!(next.entries.is_empty());
        }

        cache.record(ProviderQuota::available(
            "p-proxy",
            "GLM",
            "GLM",
            1_000,
            vec![sample_entry(Some(100.0), Some(50.0))],
            false,
        ));
        cache.clear_latest();
        assert!(cache.fresh("p-proxy", 1_100, CACHE_TTL).is_none());
        let after_proxy_fail = cache.record(ProviderQuota::unavailable(
            "p-proxy",
            "GLM",
            "GLM",
            1_200,
            Some(QuotaFailure::Timeout),
            "proxy timeout",
        ));
        assert_eq!(after_proxy_fail.status, quota::QuotaStatus::Stale);
        assert_eq!(after_proxy_fail.last_success_at, Some(1_000));
    }

    #[test]
    fn quota_status_maps_http_codes_exhaustion_and_legacy_json() {
        assert_eq!(
            failure_for_status(reqwest::StatusCode::UNAUTHORIZED),
            QuotaFailure::Unauthenticated
        );
        assert_eq!(
            failure_for_status(reqwest::StatusCode::FORBIDDEN),
            QuotaFailure::Unauthenticated
        );
        assert_eq!(
            failure_for_status(reqwest::StatusCode::TOO_MANY_REQUESTS),
            QuotaFailure::RateLimited
        );
        assert_eq!(
            failure_for_status(reqwest::StatusCode::GATEWAY_TIMEOUT),
            QuotaFailure::Timeout
        );
        assert_eq!(
            failure_for_status(reqwest::StatusCode::INTERNAL_SERVER_ERROR),
            QuotaFailure::Network
        );

        let depleted = ProviderQuota::available(
            "glm-1",
            "GLM",
            "GLM",
            100,
            vec![sample_entry(Some(1000.0), Some(0.0))],
            false,
        );
        assert_eq!(depleted.status, quota::QuotaStatus::Exhausted);

        let zero_total = ProviderQuota::available(
            "ds-1",
            "DeepSeek",
            "DeepSeek",
            100,
            vec![sample_entry(Some(0.0), Some(0.0))],
            false,
        );
        assert_eq!(zero_total.status, quota::QuotaStatus::Fresh);

        let legacy_json = r#"{
            "profileId": "legacy-1",
            "profileName": "Legacy",
            "provider": "DeepSeek",
            "official": true,
            "entries": [],
            "checkedAt": 1700000000000,
            "diagnostic": "old server"
        }"#;
        let decoded: ProviderQuota = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(decoded.status, quota::QuotaStatus::Unknown);
        assert_eq!(decoded.failure, None);
        assert_eq!(decoded.last_success_at, None);
    }

    #[test]
    fn grok_exhaustion_marks_exhausted_only_without_prepaid_balance() {
        let body = serde_json::json!({
            "config": {
                "currentPeriod": {
                    "type": "WEEKLY",
                    "start": "2026-12-28T00:00:00Z",
                    "end": "2027-01-04T00:00:00Z"
                }
            }
        });
        let exhausted_at = 1_798_502_400_000_i64; // 2026-12-29T00:00:00Z
        let (entries, exhausted) =
            quota::parse_grok_response_status(&body, Some(exhausted_at)).unwrap();
        assert!(exhausted);
        let reading =
            ProviderQuota::available("agent:grok", "Grok", "Grok Build", 1, entries, exhausted);
        assert_eq!(reading.status, quota::QuotaStatus::Exhausted);

        let with_prepaid = serde_json::json!({
            "config": {
                "currentPeriod": {
                    "type": "WEEKLY",
                    "start": "2026-12-28T00:00:00Z",
                    "end": "2027-01-04T00:00:00Z"
                },
                "prepaidBalance": { "val": 500 }
            }
        });
        let (_, exhausted_with_prepaid) =
            quota::parse_grok_response_status(&with_prepaid, Some(exhausted_at)).unwrap();
        assert!(!exhausted_with_prepaid);
    }
}
