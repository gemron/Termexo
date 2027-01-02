use std::collections::HashMap;
use std::sync::Mutex;

#[cfg(feature = "desktop")]
use keyring::Entry;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[cfg(not(feature = "desktop"))]
pub use crate::headless::credentials::CredentialStore;

#[cfg(feature = "desktop")]
const CREDENTIAL_SERVICE: &str = "dev.agentdock.desktop";

/// Keyring target for the remote access token.
///
/// Fixed rather than generated because there is exactly one token per installation and it must
/// survive both a settings reset and a database file that was deleted by hand.
pub const REMOTE_ACCESS_CREDENTIAL_TARGET: &str = "remote-access-token";

/// Keyring target for the relay device credential, `tdc1.<deviceId>.<secret>`.
///
/// Fixed like the access token's: there is one relay per installation. Only the device id half of
/// the credential is ever shown to the frontend; the secret never leaves this store.
pub const RELAY_CREDENTIAL_TARGET: &str = "relay-device-credential";

#[derive(Debug, Error)]
pub enum ConfigError {
    #[cfg(feature = "desktop")]
    #[error("credential store operation failed: {0}")]
    Credential(#[from] keyring::Error),
    #[cfg(feature = "desktop")]
    #[error("credential store did not persist the saved secret")]
    CredentialNotPersisted,
    #[cfg(not(feature = "desktop"))]
    #[error("server credential store: {0}")]
    Server(String),
    #[error("launch environment lock is poisoned")]
    LockPoisoned,
}

/// One provider's credentials plus the endpoint each agent reaches it through.
///
/// A provider answers Claude over the Anthropic protocol and Codex over the OpenAI one, usually at
/// different paths on the same host, so both sides live here and either can be switched off. The
/// API key is shared: it is the provider that issues it, not the protocol.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub credential_target: Option<String>,
    pub is_default: bool,
    pub has_credential: bool,
    pub claude_enabled: bool,
    pub claude_model: String,
    pub claude_base_url: Option<String>,
    pub codex_enabled: bool,
    pub codex_model: String,
    pub codex_base_url: Option<String>,
    /// Percentage of the provider-reported allowance at which the UI warns. The allowance itself
    /// is never stored — it is read live from the provider.
    pub plan_alert_threshold: u8,
    /// Asks Claude Code for the model's 1M-token context window.
    #[serde(default, rename = "claudeContext1m")]
    pub claude_context_1m: bool,
    /// One of [`CLAUDE_EFFORT_LEVELS`]; empty leaves the CLI's own default alone.
    #[serde(default)]
    pub claude_effort: String,
    /// One of [`CODEX_REASONING_EFFORT_LEVELS`]; empty leaves the CLI's own default alone.
    #[serde(default)]
    pub codex_reasoning_effort: String,
}

/// Effort levels `claude --effort` accepts, weakest first.
pub const CLAUDE_EFFORT_LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Levels Codex accepts for `model_reasoning_effort`, weakest first.
pub const CODEX_REASONING_EFFORT_LEVELS: [&str; 9] = [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
];

/// Suffix that asks Claude Code for a model's 1M-token context window.
const CLAUDE_1M_CONTEXT_SUFFIX: &str = "[1m]";

/// Drops a level the CLI does not know, which it would otherwise refuse to start on.
///
/// The dialogs only offer the listed levels, so a value outside them means stored data from an
/// older or hand-edited profile. Falling back to the CLI's own default beats failing the launch.
pub fn normalized_effort(value: &str, levels: &[&str]) -> String {
    let normalized = value.trim().to_ascii_lowercase();
    if levels.contains(&normalized.as_str()) {
        normalized
    } else {
        String::new()
    }
}

/// The model id to launch Claude Code with, carrying the 1M context suffix when it was asked for.
///
/// A model the user already suffixed by hand is left as it is, so the flag cannot double it up.
pub fn claude_launch_model(model: &str, context_1m: bool) -> String {
    let model = model.trim();
    if !context_1m || model.is_empty() || model.ends_with(CLAUDE_1M_CONTEXT_SUFFIX) {
        return model.to_owned();
    }
    format!("{model}{CLAUDE_1M_CONTEXT_SUFFIX}")
}

impl ModelProfile {
    /// The model and base URL this profile offers an agent, or `None` when it is switched off.
    pub fn endpoint(&self, agent: AgentProtocol) -> Option<(&str, Option<&str>)> {
        let (enabled, model, base_url) = match agent {
            AgentProtocol::Anthropic => (
                self.claude_enabled,
                &self.claude_model,
                &self.claude_base_url,
            ),
            AgentProtocol::OpenAi => (self.codex_enabled, &self.codex_model, &self.codex_base_url),
        };
        if !enabled {
            return None;
        }
        Some((model.as_str(), base_url.as_deref()))
    }
}

/// Which wire protocol an agent speaks to the provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentProtocol {
    Anthropic,
    OpenAi,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfileInput {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_credential: bool,
    pub is_default: bool,
    #[serde(default = "enabled_by_default")]
    pub claude_enabled: bool,
    #[serde(default)]
    pub claude_model: String,
    pub claude_base_url: Option<String>,
    #[serde(default = "enabled_by_default")]
    pub codex_enabled: bool,
    #[serde(default)]
    pub codex_model: String,
    pub codex_base_url: Option<String>,
    #[serde(default = "default_plan_alert_threshold")]
    pub plan_alert_threshold: u8,
    #[serde(default, rename = "claudeContext1m")]
    pub claude_context_1m: bool,
    #[serde(default)]
    pub claude_effort: String,
    #[serde(default)]
    pub codex_reasoning_effort: String,
}

/// A new profile serves both agents unless the user says otherwise.
fn enabled_by_default() -> bool {
    true
}

fn default_plan_alert_threshold() -> u8 {
    80
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpProfile {
    pub id: String,
    pub name: String,
    pub config_json: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpProfileInput {
    pub id: String,
    pub name: String,
    pub config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProfile {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub workspace_id: Option<String>,
    pub enabled: bool,
    pub is_default: bool,
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub npm_registry: Option<String>,
    pub npm_proxy: Option<String>,
    pub npm_https_proxy: Option<String>,
    pub npm_strict_ssl: bool,
    pub npm_ca_path: Option<String>,
    pub proxy_username: Option<String>,
    pub credential_target: Option<String>,
    pub has_credential: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProfileInput {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub workspace_id: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub npm_registry: Option<String>,
    pub npm_proxy: Option<String>,
    pub npm_https_proxy: Option<String>,
    #[serde(default = "default_true")]
    pub npm_strict_ssl: bool,
    pub npm_ca_path: Option<String>,
    pub proxy_username: Option<String>,
    pub proxy_password: Option<String>,
    #[serde(default)]
    pub clear_credential: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccountLoginMethod {
    #[default]
    Browser,
    Console,
    Sso,
    DeviceCode,
    Interactive,
}

impl AccountLoginMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Console => "console",
            Self::Sso => "sso",
            Self::DeviceCode => "device-code",
            Self::Interactive => "interactive",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProfile {
    pub id: String,
    pub name: String,
    pub agent_type: String,
    #[serde(default)]
    pub login_method: AccountLoginMethod,
    pub config_dir: Option<String>,
    pub is_default: bool,
    pub is_system: bool,
    #[serde(default)]
    pub authenticated: bool,
    #[serde(default)]
    pub diagnostic: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProfileInput {
    pub id: String,
    pub name: String,
    pub agent_type: String,
    #[serde(default)]
    pub login_method: AccountLoginMethod,
    #[serde(default)]
    pub is_default: bool,
}

fn default_true() -> bool {
    true
}

#[cfg(feature = "desktop")]
#[derive(Default)]
pub struct CredentialStore;

#[cfg(feature = "desktop")]
impl CredentialStore {
    #[cfg(test)]
    pub fn for_test(_: &std::path::Path) -> Self {
        Self
    }

    pub fn set(&self, target: &str, secret: &str) -> Result<(), ConfigError> {
        Entry::new(CREDENTIAL_SERVICE, target)?.set_password(secret)?;
        match self.get_optional(target)? {
            Some(stored) if stored == secret => Ok(()),
            _ => Err(ConfigError::CredentialNotPersisted),
        }
    }

    pub fn get(&self, target: &str) -> Result<String, ConfigError> {
        self.get_optional(target)?
            .ok_or_else(|| ConfigError::Credential(keyring::Error::NoEntry))
    }

    pub fn get_optional(&self, target: &str) -> Result<Option<String>, ConfigError> {
        let entry = Entry::new(CREDENTIAL_SERVICE, target)?;
        normalize_credential_result(entry.get_password())
    }

    pub fn contains(&self, target: &str) -> Result<bool, ConfigError> {
        self.get_optional(target).map(|secret| secret.is_some())
    }

    pub fn delete(&self, target: &str) {
        if let Ok(entry) = Entry::new(CREDENTIAL_SERVICE, target) {
            let _ = entry.delete_credential();
        }
    }
}

#[cfg(feature = "desktop")]
fn normalize_credential_result(
    result: Result<String, keyring::Error>,
) -> Result<Option<String>, ConfigError> {
    match result {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(ConfigError::Credential(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_the_1m_suffix_only_when_it_is_asked_for_and_not_already_there() {
        assert_eq!(claude_launch_model("opus", true), "opus[1m]");
        assert_eq!(claude_launch_model("opus", false), "opus");
        // A model the user suffixed by hand must not end up as `opus[1m][1m]`.
        assert_eq!(claude_launch_model("opus[1m]", true), "opus[1m]");
        assert_eq!(claude_launch_model("  sonnet  ", true), "sonnet[1m]");
        assert_eq!(claude_launch_model("", true), "");
    }

    #[test]
    fn keeps_only_effort_levels_the_cli_publishes() {
        assert_eq!(normalized_effort("XHigh", &CLAUDE_EFFORT_LEVELS), "xhigh");
        assert_eq!(normalized_effort(" max ", &CLAUDE_EFFORT_LEVELS), "max");
        // Modern Codex models share max with Claude and may offer deeper levels.
        assert_eq!(
            normalized_effort("max", &CODEX_REASONING_EFFORT_LEVELS),
            "max"
        );
        assert_eq!(
            normalized_effort("invalid", &CODEX_REASONING_EFFORT_LEVELS),
            ""
        );
        assert_eq!(normalized_effort("minimal", &CLAUDE_EFFORT_LEVELS), "");
        assert_eq!(normalized_effort("", &CLAUDE_EFFORT_LEVELS), "");
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn missing_secure_storage_entry_is_an_empty_optional_credential() {
        assert!(normalize_credential_result(Err(keyring::Error::NoEntry))
            .expect("missing entries should not fail")
            .is_none());
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn existing_secure_storage_entry_is_returned() {
        assert_eq!(
            normalize_credential_result(Ok("secret".into()))
                .expect("stored credential should be readable")
                .as_deref(),
            Some("secret")
        );
    }

    #[cfg(feature = "desktop")]
    #[cfg(target_os = "windows")]
    #[test]
    fn native_windows_credential_store_is_enabled() {
        let _ = keyring::windows::default_credential_builder();
    }

    #[cfg(feature = "desktop")]
    #[test]
    #[ignore = "uses the operating system credential store"]
    fn secure_storage_round_trips_a_credential() {
        let target = format!("credential-probe:{}", std::process::id());
        let store = CredentialStore;

        store
            .set(&target, "probe-secret")
            .expect("credential should be written");
        let stored = store
            .get_optional(&target)
            .expect("credential should be readable");
        store.delete(&target);

        assert_eq!(stored.as_deref(), Some("probe-secret"));
    }
}

pub struct PreparedTerminalLaunch {
    pub environment: HashMap<String, String>,
    /// The saved command and its one-time argument suffix.
    pub one_shot_arguments: Option<(String, String)>,
    pub memory: Option<crate::agent::memory::Instructions>,
}

#[derive(Default)]
pub struct LaunchEnvironmentStore {
    values: Mutex<HashMap<String, PreparedTerminalLaunch>>,
}

impl LaunchEnvironmentStore {
    pub fn put(
        &self,
        terminal_id: String,
        environment: HashMap<String, String>,
    ) -> Result<(), ConfigError> {
        self.put_launch(terminal_id, environment, None)
    }

    pub fn put_launch(
        &self,
        terminal_id: String,
        environment: HashMap<String, String>,
        one_shot_arguments: Option<(String, String)>,
    ) -> Result<(), ConfigError> {
        self.put_with_memory(terminal_id, environment, one_shot_arguments, None)
    }

    pub fn put_with_memory(
        &self,
        terminal_id: String,
        environment: HashMap<String, String>,
        one_shot_arguments: Option<(String, String)>,
        memory: Option<crate::agent::memory::Instructions>,
    ) -> Result<(), ConfigError> {
        self.values
            .lock()
            .map_err(|_| ConfigError::LockPoisoned)?
            .insert(
                terminal_id,
                PreparedTerminalLaunch {
                    environment,
                    one_shot_arguments,
                    memory,
                },
            );
        Ok(())
    }

    pub fn take(&self, terminal_id: &str) -> Result<Option<PreparedTerminalLaunch>, ConfigError> {
        Ok(self
            .values
            .lock()
            .map_err(|_| ConfigError::LockPoisoned)?
            .remove(terminal_id))
    }
}
