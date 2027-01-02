mod amp;
mod antigravity;
pub mod antigravity_settings;
mod claude;
mod cli;
mod codex;
mod grok;
mod kimi;
pub mod memory;
mod opencode;
mod pi;

use serde::{Deserialize, Serialize};

pub use amp::{AmpAdapter, AmpLaunchOptions};
pub(crate) use antigravity::{
    AUTO_CONFIRM_FLAG as ANTIGRAVITY_AUTO_CONFIRM, AUTO_MODE_FLAG as ANTIGRAVITY_AUTO_MODE,
};
pub use antigravity::{AntigravityAdapter, AntigravityModel, AntigravityUsage};
pub(crate) use antigravity::{AntigravityUsageBucket, AntigravityUsageGroup};
pub use claude::{ClaudeBackgroundSession, ClaudeCodeAdapter};
pub(crate) use cli::{native_prompt_supported, supports_permission, verify_permission};
pub use codex::CodexCliAdapter;
pub(crate) use codex::{
    AUTO_CONFIRM_FLAG as CODEX_AUTO_CONFIRM, FULL_APPROVAL_FLAG as CODEX_FULL_APPROVAL,
    MANUAL_APPROVAL_FLAG as CODEX_MANUAL_APPROVAL,
};
pub use grok::GrokBuildAdapter;
pub(crate) use grok::{
    AUTO_CONFIRM_FLAG as GROK_AUTO_CONFIRM, AUTO_MODE_FLAG as GROK_AUTO_MODE,
    MANUAL_MODE_FLAG as GROK_MANUAL_MODE,
};
pub use kimi::KimiAdapter;
pub(crate) use kimi::{AUTO_CONFIRM_FLAG as KIMI_AUTO_CONFIRM, YOLO_MODE_FLAG as KIMI_YOLO_MODE};
pub use opencode::OpenCodeAdapter;
pub(crate) use opencode::AUTO_CONFIRM_FLAG as OPENCODE_AUTO_CONFIRM;
pub use pi::PiAdapter;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallation {
    pub agent_type: String,
    pub installed: bool,
    pub executable_path: Option<String>,
    pub version: Option<String>,
    pub healthy: bool,
    pub diagnostic: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub agent_type: String,
    pub native_session_id: String,
    pub account_profile_id: Option<String>,
    pub project_path: Option<String>,
    pub model_name: Option<String>,
    pub title: String,
    pub summary: Option<String>,
    pub branch: Option<String>,
    pub status: String,
    pub message_count: u32,
    pub transcript_path: String,
    pub created_at: i64,
    pub last_used_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_subagent: Option<CodexSubagent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSubagent {
    pub parent_session_id: Option<String>,
}

/// Three-tier approval level shared across all agents, automatically mapped to each CLI's own flags.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalLevel {
    /// Level 1: ask before edits and commands.
    Manual,
    /// Level 2: balanced / smart auto-approval (edits or sandboxed review).
    Auto,
    /// Level 3 (default): auto-approve all operations without prompting.
    #[default]
    Full,
}

impl ApprovalLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Auto => "auto",
            Self::Full => "full",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "manual" => Some(Self::Manual),
            "auto" => Some(Self::Auto),
            "full" => Some(Self::Full),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ClaudePermissionMode {
    Manual,
    Default,
    Auto,
    AcceptEdits,
    DontAsk,
    BypassPermissions,
}

impl ClaudePermissionMode {
    pub fn from_level(level: ApprovalLevel) -> Self {
        match level {
            ApprovalLevel::Manual => Self::Manual,
            ApprovalLevel::Auto => Self::Auto,
            ApprovalLevel::Full => Self::BypassPermissions,
        }
    }

    pub fn argument(self) -> &'static str {
        match self {
            Self::Manual => "--permission-mode manual",
            Self::Default => "--permission-mode default",
            Self::Auto => "--permission-mode auto",
            Self::AcceptEdits => "--permission-mode acceptEdits",
            Self::DontAsk => "--permission-mode dontAsk",
            Self::BypassPermissions => "--dangerously-skip-permissions",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeLaunchOptions {
    #[serde(default)]
    pub initial_prompt: Option<String>,
    pub session_id: Option<String>,
    pub name: Option<String>,
    pub model: Option<String>,
    /// Reasoning depth for the session; empty or absent leaves the CLI's own default alone.
    #[serde(default)]
    pub effort: Option<String>,
    pub settings_path: Option<String>,
    pub mcp_config_path: Option<String>,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default, alias = "claudePermissionMode")]
    pub permission_mode: Option<ClaudePermissionMode>,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
    /// Branches the resumed conversation into a new session instead of reusing its id.
    #[serde(default)]
    pub fork_session: bool,
    /// Reconnects to a session the CLI still has running, instead of starting a new process.
    pub attach_short_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexLaunchOptions {
    #[serde(default)]
    pub initial_prompt: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub notify_config: Option<String>,
    pub hook_configs: Vec<String>,
    /// `-c` overrides pointing Codex at a compatible provider, empty for the official endpoint.
    pub provider_configs: Vec<String>,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityLaunchOptions {
    #[serde(default)]
    pub initial_prompt: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    /// Reasoning depth, which the CLI takes as `--effort`; absent leaves its own default alone.
    #[serde(default)]
    pub effort: Option<String>,
    /// Per-session `--settings` JSON file merged with the user's own `statusLine` configuration.
    #[serde(default)]
    pub settings_path: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeLaunchOptions {
    #[serde(default)]
    pub initial_prompt: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiLaunchOptions {
    #[serde(default)]
    pub effort: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    pub extension_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrokLaunchOptions {
    #[serde(default)]
    pub effort: Option<String>,
    pub session_id: Option<String>,
    pub new_session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KimiLaunchOptions {
    #[serde(default)]
    pub effort: Option<String>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub auto_confirm: bool,
    #[serde(default)]
    pub approval_level: Option<ApprovalLevel>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLaunchSpec {
    pub command: String,
    pub executable_path: String,
    /// Launch command without one-shot `initial_prompt`, persisted after attach to avoid replay.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_command: Option<String>,
    /// Whether `initial_prompt` was embedded into `command` via the CLI's native flag.
    #[serde(default)]
    pub initial_prompt_handled: bool,
}

pub trait AgentAdapter {
    type Error;
    type LaunchOptions;

    fn detect(&self) -> Result<AgentInstallation, Self::Error>;
    fn list_sessions(&self, project_path: Option<&str>) -> Result<Vec<AgentSession>, Self::Error>;
    fn build_launch_command(
        &self,
        options: &Self::LaunchOptions,
    ) -> Result<AgentLaunchSpec, Self::Error>;
}
