use std::collections::HashMap;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;
use url::Url;

use crate::process::hidden_command;

mod amp;
mod codex_input;
mod codex_rollout;
use codex_rollout::CodexRolloutWatch;

#[derive(Debug, Error)]
pub enum HookError {
    #[error("hook event access failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("hook event is invalid: {0}")]
    Json(#[from] serde_json::Error),
    #[error("hook event cursor lock is poisoned")]
    LockPoisoned,
    #[error("hook command arguments are incomplete")]
    InvalidArguments,
    #[error("Codex runtime command contains an unsupported TOML delimiter")]
    InvalidCodexConfigValue,
    #[error("无法生成 OpenCode 运行时插件路径")]
    InvalidOpenCodePluginPath,
    #[error("无法合并 OPENCODE_CONFIG_CONTENT：{0}")]
    InvalidOpenCodeConfig(String),
    #[error("Grok hook path is already used by another file: {0}")]
    GrokHookPathOccupied(String),
}

const TERMEXO_ANTIGRAVITY_EVENT_FILE: &str = "TERMEXO_ANTIGRAVITY_EVENT_FILE";
const TERMEXO_ANTIGRAVITY_TERMINAL_ID: &str = "TERMEXO_ANTIGRAVITY_TERMINAL_ID";
const TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND: &str = "TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND";
const TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS: &str = "TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS";
/// agy cancels a status-line script after 5 seconds; keep forwarding comfortably inside that cap.
const ANTIGRAVITY_USER_STATUS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(4);
const TERMEXO_GROK_EVENT_FILE: &str = "TERMEXO_GROK_EVENT_FILE";
const TERMEXO_GROK_TERMINAL_ID: &str = "TERMEXO_GROK_TERMINAL_ID";
const TERMEXO_KIMI_EVENT_FILE: &str = "TERMEXO_KIMI_EVENT_FILE";
const TERMEXO_KIMI_TERMINAL_ID: &str = "TERMEXO_KIMI_TERMINAL_ID";
const KIMI_HOOK_BEGIN: &str = "# BEGIN TERMEXO KIMI HOOKS\n";
const KIMI_HOOK_END: &str = "# END TERMEXO KIMI HOOKS\n";

/// What the status script prints back to the CLI, which renders it as the status line.
///
/// The CLI replaces its own status line with this, so it has to carry the state a user would
/// otherwise have lost. Termexo shows the same state in its own interface; this keeps the
/// terminal readable on its own terms.
const ANTIGRAVITY_STATUS_LINE: &str = "{model} · {state}";

/// The one agy state that means the agent is back at its prompt.
const ANTIGRAVITY_IDLE_STATE: &str = "idle";

/// Set by the status CLI on an `idle` update that ends a turn in which the agent did some work.
///
/// agy reports `idle` both when it first reaches its prompt and at the end of every turn, and the
/// update itself cannot tell the two apart. Only the CLI, which remembers what came before, can.
const ANTIGRAVITY_TURN_COMPLETED_FIELD: &str = "termexo_turn_completed";

/// Set by the status CLI on an `idle` that comes straight after an approval prompt.
///
/// An approved tool reports `working` again before the turn ends; a declined one drops agy back
/// to its prompt with no work in between, which is an interruption rather than a finished turn.
/// A tool approved and finished inside one ~300 ms status throttle would read the same way, which
/// is rare enough — the model still has to answer after it — to accept.
const ANTIGRAVITY_APPROVAL_DECLINED_FIELD: &str = "termexo_approval_declined";

/// Per-terminal memory of the last status agy reported, kept next to the event spool.
const ANTIGRAVITY_STATUS_MEMORY_PREFIX: &str = "antigravity-status-";
const ANTIGRAVITY_STATUS_MEMORY_EXTENSION: &str = "json";

const TERMEXO_CODEX_EVENT_FILE: &str = "TERMEXO_CODEX_EVENT_FILE";
const TERMEXO_CODEX_TERMINAL_ID: &str = "TERMEXO_CODEX_TERMINAL_ID";
#[cfg(windows)]
const TERMEXO_CODEX_HOOK_MODULE: &str = "TERMEXO_CODEX_HOOK_MODULE";
const CODEX_HOOK_EVENTS: [&str; 12] = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PreCompact",
    "PostCompact",
    "SubagentStart",
    "SubagentStop",
    "Stop",
    "Interrupt",
    "SessionEnd",
];

/// Separates `codex-notify`'s own options from the user's notify program that follows them.
///
/// A `-c notify=[…]` override replaces whatever `notify` the user configured, so the program they
/// set up would never run inside a Termexo terminal. It is passed along after this flag instead and
/// started once the event is recorded.
const CODEX_NOTIFY_FORWARD_FLAG: &str = "--forward";
const EVENT_FILE_FLAG: &str = "--event-file";
const TERMINAL_ID_FLAG: &str = "--terminal-id";

/// The tool Claude Code puts a question to the user with; its permission prompt is the question.
const CLAUDE_QUESTION_TOOL: &str = "AskUserQuestion";
/// `SessionStart` source for a session resumed after compacting its context mid-task.
const SESSION_START_COMPACT_SOURCE: &str = "compact";
/// `SessionEnd` reason for `/clear`, which is immediately followed by a fresh `SessionStart`.
const SESSION_END_CLEAR_REASON: &str = "clear";

/// Structured `StopFailure` error codes and HTTP statuses that mean the provider is refusing for
/// load rather than for the request, so the same prompt can succeed once it is retried.
const RATE_LIMIT_ERROR_MARKERS: [&str; 3] = ["rate_limit", "overloaded", "too_many_requests"];
const RATE_LIMIT_STATUS_CODES: [&str; 2] = ["429", "529"];
const TIMEOUT_ERROR_MARKERS: [&str; 2] = ["timeout", "timed_out"];
/// Fields of a `StopFailure` payload that describe the error itself. `last_assistant_message` is
/// deliberately absent: it is what the model said, and a reply that mentions a timeout or quotes a
/// 429 is not one.
const STOP_FAILURE_DETAIL_FIELDS: [&str; 2] = ["error_details", "message"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub event_key: String,
    pub agent_type: String,
    pub native_session_id: Option<String>,
    pub terminal_id: String,
    pub event_type: String,
    pub detail: Value,
    pub created_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeRuntimeSettings {
    pub settings_path: String,
    pub event_file: String,
}

#[derive(Debug, Clone)]
pub struct AntigravityRuntimeSettings {
    pub settings_path: String,
    pub user_status_command: Option<String>,
    pub suppress_output: bool,
}

#[derive(Debug)]
pub struct OpenCodeRuntimeSettings {
    pub config_content: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredHookEvent {
    event_key: String,
    #[serde(default)]
    agent_type: Option<String>,
    terminal_id: String,
    received_at: i64,
    payload: Value,
}

/// Below this the spool is left alone: truncating a small file buys nothing.
const SPOOL_COMPACT_THRESHOLD_BYTES: u64 = 4 * 1024 * 1024;

/// Fields the UI reads out of an event's detail; everything else the hook sent is dropped.
///
/// A Claude hook payload carries the whole `tool_input` — the command being run, the file being
/// written, the prompt — which averaged 6 KB per event and made the spool, the database and every
/// IPC batch haul data that nothing displays. The inspector reads a handful of short fields, so an
/// event keeps only those and stays well under a kilobyte.
const DETAIL_FIELDS: [&str; 13] = [
    "runtime_revision",
    "tool_name",
    "notification_type",
    "error_details",
    "error",
    "message",
    "source",
    "hook_event_name",
    "type",
    "event_type",
    "model",
    "session_title",
    "stop_reason",
];

/// Longest string kept in a detail field; an error dump past this is cut rather than carried.
const DETAIL_VALUE_LIMIT: usize = 512;

/// A hook or rollout event plus transient question identifiers, discarded before broadcasting.
struct QueuedEvent {
    event: AgentEvent,
    input: Option<codex_input::Signal>,
}

#[derive(Default)]
struct CodexState {
    rollouts: HashMap<String, CodexRolloutWatch>,
    questions: codex_input::Questions,
}

pub struct HookEventStore {
    codex: Mutex<CodexState>,
    event_file: PathBuf,
    /// Where the read position survives a restart, so the spool is never re-read from byte zero.
    cursor_file: PathBuf,
    runtime_directory: PathBuf,
    cursor: Mutex<u64>,
    /// Whether this process has had its one chance to truncate a fully-drained spool.
    compacted: AtomicBool,
}

impl HookEventStore {
    pub fn new(app_data_directory: &Path) -> Result<Self, HookError> {
        let runtime_directory = app_data_directory.join("runtime");
        fs::create_dir_all(&runtime_directory)?;
        #[cfg(windows)]
        {
            let module = runtime_directory.join("codex-hook.mjs");
            let source = include_str!("codex-hook.mjs");
            if fs::read_to_string(&module).ok().as_deref() != Some(source) {
                fs::write(module, source)?;
            }
        }
        let cursor_file = app_data_directory.join("claude-hook-events.cursor");
        let cursor = fs::read_to_string(&cursor_file)
            .ok()
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(0);
        Ok(Self {
            codex: Mutex::new(CodexState::default()),
            event_file: app_data_directory.join("claude-hook-events.jsonl"),
            cursor_file,
            runtime_directory,
            cursor: Mutex::new(cursor),
            compacted: AtomicBool::new(false),
        })
    }

    pub fn prepare_claude_runtime(
        &self,
        terminal_id: &str,
    ) -> Result<ClaudeRuntimeSettings, HookError> {
        self.prepare_claude_runtime_with_speed(terminal_id, None)
    }

    pub fn prepare_claude_runtime_with_speed(
        &self,
        terminal_id: &str,
        fast_mode: Option<bool>,
    ) -> Result<ClaudeRuntimeSettings, HookError> {
        let executable = std::env::current_exe()?;
        let command = format!(
            "{} hook-event --event-file {} --terminal-id {}",
            command_quote(&executable.to_string_lossy()),
            command_quote(&self.event_file.to_string_lossy()),
            command_quote(terminal_id),
        );
        let hook = || {
            json!({
                "matcher": "",
                "hooks": [{
                    "type": "command",
                    "command": command,
                    "timeout": 10
                }]
            })
        };
        #[allow(unused_mut)]
        let mut settings = json!({
            "hooks": {
                "SessionStart": [hook()],
                "UserPromptSubmit": [hook()],
                "PreToolUse": [hook()],
                "PostToolUse": [hook()],
                "PostToolUseFailure": [hook()],
                "PermissionRequest": [hook()],
                "Notification": [hook()],
                "Stop": [hook()],
                "StopFailure": [hook()],
                "SessionEnd": [hook()]
            }
        });
        if let Some(fast) = fast_mode {
            settings["fastMode"] = json!(fast);
        }
        // On macOS the subscription allowance has no file to read, so the status line carries it.
        // A status line the user set up themselves is theirs and stays.
        #[cfg(target_os = "macos")]
        if !crate::claude_status::user_has_status_line() {
            settings["statusLine"] = json!({
                "type": "command",
                "command": format!(
                    "{} claude-status {EVENT_FILE_FLAG} {}",
                    crate::platform::shell_quote(&executable.to_string_lossy()),
                    crate::platform::shell_quote(&self.event_file.to_string_lossy()),
                ),
            });
        }
        let settings_path = self
            .runtime_directory
            .join(format!("claude-{terminal_id}.settings.json"));
        fs::write(&settings_path, serde_json::to_vec_pretty(&settings)?)?;

        Ok(ClaudeRuntimeSettings {
            settings_path: settings_path.to_string_lossy().into_owned(),
            event_file: self.event_file.to_string_lossy().into_owned(),
        })
    }

    /// The `notify` override that records a terminal's turn notices and then runs `forward_to`,
    /// the notify program the user's own Codex config sets (empty when it sets none).
    pub fn codex_notify_config(
        &self,
        terminal_id: &str,
        forward_to: &[String],
    ) -> Result<String, HookError> {
        let executable = std::env::current_exe()?;
        let mut command = vec![
            executable.to_string_lossy().into_owned(),
            "codex-notify".into(),
            EVENT_FILE_FLAG.into(),
            self.event_file.to_string_lossy().into_owned(),
            TERMINAL_ID_FLAG.into(),
            terminal_id.into(),
        ];
        if forward_to.iter().all(|value| toml_literal(value).is_ok()) {
            if !forward_to.is_empty() {
                command.push(CODEX_NOTIFY_FORWARD_FLAG.into());
                command.extend(forward_to.iter().cloned());
            }
        } else {
            // The user's program is a courtesy; one that cannot be written into the override is
            // dropped rather than costing the terminal its launch.
            tracing::warn!(
                target: "termexo::hooks",
                terminal_id,
                "Codex notify 程序包含无法写入覆盖配置的字符，Termexo 终端内将不会转发给它"
            );
        }
        // Literal TOML strings survive the Windows npm `.cmd` shim; JSON-style
        // double quotes are stripped before Codex receives the override.
        let values = command
            .iter()
            .map(|value| toml_literal(value))
            .collect::<Result<Vec<_>, _>>()?
            .join(",");
        Ok(format!("notify=[{values}]"))
    }

    pub fn codex_hook_configs(&self) -> Result<Vec<String>, HookError> {
        let executable = std::env::current_exe()?;
        Self::codex_hook_configs_for_executable(&executable)
    }

    fn codex_hook_configs_for_executable(executable: &Path) -> Result<Vec<String>, HookError> {
        let command = codex_hook_command(executable);
        let command = toml_literal(&command)?;
        // This command is already platform-specific. Repeating it in command_windows
        // needlessly consumes the npm shim's limited Windows command-line length.
        Ok(CODEX_HOOK_EVENTS
            .iter()
            .map(|event| {
                format!(
                    "hooks.{event}=[{{hooks=[{{type='command',command={command},timeout=10}}]}}]"
                )
            })
            .collect())
    }

    pub fn codex_hook_environment(&self, terminal_id: &str) -> Vec<(String, String)> {
        #[allow(unused_mut)]
        let mut environment = vec![
            (
                TERMEXO_CODEX_EVENT_FILE.into(),
                self.event_file.to_string_lossy().into_owned(),
            ),
            (TERMEXO_CODEX_TERMINAL_ID.into(), terminal_id.into()),
        ];
        #[cfg(windows)]
        environment.push((
            TERMEXO_CODEX_HOOK_MODULE.into(),
            Url::from_file_path(self.runtime_directory.join("codex-hook.mjs"))
                .expect("application runtime directory is absolute")
                .into(),
        ));
        environment
    }

    /// The variables the Antigravity status script reads out of its own environment.
    pub fn antigravity_environment(&self, terminal_id: &str) -> HashMap<String, String> {
        HashMap::from([
            (
                TERMEXO_ANTIGRAVITY_EVENT_FILE.into(),
                self.event_file.to_string_lossy().into_owned(),
            ),
            (TERMEXO_ANTIGRAVITY_TERMINAL_ID.into(), terminal_id.into()),
            // Keeps the self-updater from rewriting the binary underneath a running terminal.
            ("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into()),
        ])
    }

    /// Writes a per-terminal Antigravity `--settings` file merging the user's own `statusLine`
    /// (and any explicit `--settings` override) with Termexo's `agy-status` wrapper.
    pub fn prepare_antigravity_runtime(
        &self,
        terminal_id: &str,
        base_override: Option<&serde_json::Map<String, Value>>,
    ) -> Result<AntigravityRuntimeSettings, HookError> {
        let executable = std::env::current_exe()?;
        let user_status_line = match crate::agent::antigravity_settings::read_user_status_line() {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!(%error, "无法读取用户的 Antigravity statusLine 配置，将使用默认会话配置");
                None
            }
        };
        self.prepare_antigravity_runtime_with(
            terminal_id,
            &executable,
            user_status_line.as_ref(),
            base_override,
        )
    }

    fn prepare_antigravity_runtime_with(
        &self,
        terminal_id: &str,
        executable: &Path,
        user_status_line: Option<&Value>,
        base_override: Option<&serde_json::Map<String, Value>>,
    ) -> Result<AntigravityRuntimeSettings, HookError> {
        let session = crate::agent::antigravity_settings::build_session_settings(
            executable,
            user_status_line,
            base_override,
        );
        let safe_id = safe_terminal_filename_id(terminal_id);
        let settings_path = self
            .runtime_directory
            .join(format!("antigravity-{safe_id}.settings.json"));
        fs::write(&settings_path, serde_json::to_vec_pretty(&session.settings)?)?;
        Ok(AntigravityRuntimeSettings {
            settings_path: settings_path.to_string_lossy().into_owned(),
            user_status_command: session.user_status_command,
            suppress_output: session.suppress_output,
        })
    }

    /// Returns true if `candidate` points to a Termexo-generated Antigravity session settings file.
    pub fn is_termexo_antigravity_settings_path(&self, candidate: &str) -> bool {
        let path = Path::new(candidate.trim());
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            return false;
        };
        if !file_name.starts_with("antigravity-") || !file_name.ends_with(".settings.json") {
            return false;
        }
        path.parent().is_some_and(|parent| {
            crate::platform::paths_equal(
                &parent.to_string_lossy(),
                &self.runtime_directory.to_string_lossy(),
            )
        })
    }

    /// Applies per-session status-line forwarding variables to an Antigravity launch environment.
    pub fn apply_antigravity_status_environment(
        environment: &mut HashMap<String, String>,
        runtime: &AntigravityRuntimeSettings,
    ) {
        environment.remove(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND);
        environment.remove(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS);
        if let Some(command) = runtime.user_status_command.as_deref() {
            environment.insert(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND.into(), command.into());
        } else if runtime.suppress_output {
            environment.insert(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS.into(), "1".into());
        }
    }

    /// Clears remembered status and cached token counters from a previous process on this terminal
    /// so a relaunched Antigravity session starts clean instead of replaying stale values.
    pub fn reset_antigravity_status_memory(&self, terminal_id: &str) {
        let event_file = self.event_file.to_string_lossy();
        let memory_file = antigravity_status_memory_file(&event_file, terminal_id);
        let _ = fs::remove_file(memory_file);
        if let Some(data_dir) = self.event_file.parent() {
            let _ = fs::remove_file(crate::token_usage::antigravity_token_file(
                data_dir,
                terminal_id,
            ));
        }
    }

    pub fn prepare_pi_runtime(&self, terminal_id: &str) -> Result<String, HookError> {
        // Terminal IDs become filenames. Reject separators rather than escaping out of runtime.
        if terminal_id.is_empty()
            || !terminal_id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            return Err(HookError::InvalidArguments);
        }
        let extension_path = self
            .runtime_directory
            .join(format!("pi-{terminal_id}.extension.mjs"));
        let extension = include_str!("pi-extension.mjs")
            .replace(
                "__EVENT_FILE__",
                &serde_json::to_string(&self.event_file.to_string_lossy())?,
            )
            .replace("__TERMINAL_ID__", &serde_json::to_string(terminal_id)?);
        fs::write(&extension_path, extension)?;
        Ok(extension_path.to_string_lossy().into_owned())
    }

    pub fn prepare_opencode_runtime(
        &self,
        terminal_id: &str,
        session_id: Option<&str>,
        existing_config: Option<&str>,
        plugin_api_version: u32,
    ) -> Result<OpenCodeRuntimeSettings, HookError> {
        let v2 = plugin_api_version >= 2;
        let plugin_directory = self
            .runtime_directory
            .join(format!("opencode-{terminal_id}.plugin"));
        let plugin_path = if v2 {
            fs::create_dir_all(&plugin_directory)?;
            fs::write(
                plugin_directory.join("package.json"),
                r#"{"type":"module","main":"index.js"}"#,
            )?;
            plugin_directory.join("index.js")
        } else {
            self.runtime_directory
                .join(format!("opencode-{terminal_id}.plugin.js"))
        };
        let plugin = OPENCODE_PLUGIN_TEMPLATE
            .replace(
                "__EVENT_FILE__",
                &serde_json::to_string(&self.event_file.to_string_lossy())?,
            )
            .replace("__TERMINAL_ID__", &serde_json::to_string(terminal_id)?)
            .replace("__SESSION_ID__", &serde_json::to_string(&session_id)?);
        fs::write(&plugin_path, plugin)?;

        let plugin_url = Url::from_file_path(if v2 { &plugin_directory } else { &plugin_path })
            .map_err(|_| HookError::InvalidOpenCodePluginPath)?
            .to_string();
        let config_content = merge_opencode_plugin_config(existing_config, &plugin_url, v2)?;
        Ok(OpenCodeRuntimeSettings { config_content })
    }

    /// Grok discovers global hook files at startup. The shared command does nothing outside a
    /// Termexo terminal; these environment variables route each event to its own terminal.
    pub fn prepare_grok_runtime(
        &self,
        terminal_id: &str,
    ) -> Result<HashMap<String, String>, HookError> {
        let home = env::var_os("GROK_HOME")
            .map(PathBuf::from)
            .or_else(|| crate::platform::home_dir().map(|home| home.join(".grok")))
            .ok_or(HookError::InvalidArguments)?;
        let directory = home.join("hooks");
        let executable = env::current_exe()?;
        write_grok_hook_config(&directory, &executable)?;
        Ok(HashMap::from([
            (
                TERMEXO_GROK_EVENT_FILE.into(),
                self.event_file.to_string_lossy().into_owned(),
            ),
            (TERMEXO_GROK_TERMINAL_ID.into(), terminal_id.into()),
        ]))
    }

    /// Kimi Code CLI reads `[[hooks]]` entries from `$KIMI_CODE_HOME/config.toml`.
    /// Our marked block only forwards events when Termexo's environment variables are set,
    /// leaving Kimi sessions started outside Termexo unaffected.
    pub fn prepare_kimi_runtime(
        &self,
        terminal_id: &str,
        home_override: Option<&Path>,
    ) -> Result<HashMap<String, String>, HookError> {
        let home = home_override
            .map(Path::to_path_buf)
            .or_else(|| env::var_os("KIMI_CODE_HOME").map(PathBuf::from))
            .or_else(|| crate::platform::home_dir().map(|home| home.join(".kimi-code")))
            .ok_or(HookError::InvalidArguments)?;
        let executable = env::current_exe()?;
        write_kimi_hook_config(&home, &executable)?;
        Ok(HashMap::from([
            (
                TERMEXO_KIMI_EVENT_FILE.into(),
                self.event_file.to_string_lossy().into_owned(),
            ),
            (TERMEXO_KIMI_TERMINAL_ID.into(), terminal_id.into()),
        ]))
    }

    pub fn write_mcp_config(
        &self,
        terminal_id: &str,
        config_json: &str,
    ) -> Result<String, HookError> {
        let config = serde_json::from_str::<Value>(config_json)?;
        let path = self
            .runtime_directory
            .join(format!("claude-{terminal_id}.mcp.json"));
        fs::write(&path, serde_json::to_vec_pretty(&config)?)?;
        Ok(path.to_string_lossy().into_owned())
    }

    pub fn write_codex_model_catalog(
        &self,
        terminal_id: &str,
        catalog: &Value,
    ) -> Result<String, HookError> {
        let path = self
            .runtime_directory
            .join(format!("codex-{terminal_id}.model-catalog.json"));
        fs::write(&path, serde_json::to_vec_pretty(catalog)?)?;
        Ok(path.to_string_lossy().into_owned())
    }

    pub fn read_new_events(&self) -> Result<Vec<AgentEvent>, HookError> {
        // Keep the spool cursor and question state in the same order across concurrent readers.
        let mut codex = self.codex.lock().map_err(|_| HookError::LockPoisoned)?;
        let mut events = self.read_spooled_events()?;
        let watches = &mut codex.rollouts;
        for QueuedEvent { event, .. } in &events {
            if event.agent_type == "codex" && event.detail.get("hook_event_name").is_some() {
                if let Some(watch) = watches.get_mut(&event.terminal_id) {
                    watch.hook_seen = true;
                    if event.event_type == "task.completed" {
                        watch.last_hook_completion = Some(event.created_at);
                    }
                }
            }
        }
        for (terminal_id, watch) in watches.iter_mut() {
            match watch.read(terminal_id) {
                Ok(batch) => events.extend(batch),
                Err(error) => {
                    tracing::warn!(terminal_id, %error, "Codex rollout status read failed")
                }
            }
        }
        events.sort_by_key(|queued| queued.event.created_at);
        Ok(events
            .into_iter()
            .map(|mut queued| {
                codex.questions.observe(&mut queued.event, queued.input);
                queued.event
            })
            .collect())
    }

    pub fn watch_codex_rollout(
        &self,
        terminal_id: &str,
        session_id: &str,
        path: PathBuf,
    ) -> Result<(), HookError> {
        let watch = CodexRolloutWatch::new(path, session_id.into())?;
        self.codex
            .lock()
            .map_err(|_| HookError::LockPoisoned)?
            .rollouts
            .insert(terminal_id.into(), watch);
        Ok(())
    }

    pub fn forget_codex_rollout(&self, terminal_id: &str) {
        if let Ok(mut codex) = self.codex.lock() {
            codex.rollouts.remove(terminal_id);
            codex.questions.forget(terminal_id);
        }
    }

    fn read_spooled_events(&self) -> Result<Vec<QueuedEvent>, HookError> {
        if !self.event_file.exists() {
            return Ok(Vec::new());
        }

        let mut cursor = self.cursor.lock().map_err(|_| HookError::LockPoisoned)?;
        let file = File::open(&self.event_file)?;
        let file_length = file.metadata()?.len();
        if *cursor > file_length {
            *cursor = 0;
        }
        let started_at = *cursor;

        let mut reader = BufReader::new(file);
        reader.seek(SeekFrom::Start(*cursor))?;
        let mut events = Vec::new();
        let mut line = Vec::new();

        loop {
            let consumed = reader.read_until(b'\n', &mut line)?;
            if consumed == 0 {
                break;
            }
            if !line.ends_with(b"\n") {
                break;
            }

            if let Ok(stored) = serde_json::from_slice::<StoredHookEvent>(&line) {
                let input = if stored.agent_type.as_deref() == Some("codex") {
                    codex_input::Signal::from_payload(&stored.payload)
                } else {
                    None
                };
                events.push(QueuedEvent {
                    event: map_hook_event(stored),
                    input,
                });
            }
            *cursor += consumed as u64;
            line.clear();
        }

        if *cursor != started_at {
            self.persist_cursor(*cursor)?;
        }
        Ok(events)
    }

    /// Truncates a spool whose every event is already in the database, at most once per process.
    ///
    /// The spool is a transport between the hook CLI and this process, not a record: once its
    /// events are saved it is dead weight, and it used to grow without bound — into hundreds of
    /// megabytes that every restart parsed again from byte zero. Called after the batch is saved
    /// and only when the cursor sits at the end of the file. At startup that is also the moment no
    /// hook can be writing, because the terminals have not been restored yet.
    pub fn compact_spool_once(&self) -> Result<(), HookError> {
        if self.compacted.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        let mut cursor = self.cursor.lock().map_err(|_| HookError::LockPoisoned)?;
        let Ok(metadata) = fs::metadata(&self.event_file) else {
            return Ok(());
        };
        if *cursor != metadata.len() || metadata.len() < SPOOL_COMPACT_THRESHOLD_BYTES {
            return Ok(());
        }
        File::create(&self.event_file)?;
        *cursor = 0;
        self.persist_cursor(*cursor)
    }

    fn persist_cursor(&self, cursor: u64) -> Result<(), HookError> {
        fs::write(&self.cursor_file, cursor.to_string())?;
        Ok(())
    }
}

pub fn capture_hook_event_from_cli() -> Result<(), HookError> {
    let arguments = std::env::args().skip(2).collect::<Vec<_>>();
    let event_file =
        argument_value(&arguments, EVENT_FILE_FLAG).ok_or(HookError::InvalidArguments)?;
    let terminal_id =
        argument_value(&arguments, TERMINAL_ID_FLAG).ok_or(HookError::InvalidArguments)?;
    let payload = read_hook_payload("TERMEXO_CLAUDE_RUNTIME_REVISION")?;
    append_stored_event(&event_file, terminal_id, "claude", payload)
}

fn read_hook_payload(revision_variable: &str) -> Result<Value, HookError> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let mut payload = serde_json::from_str(&input).unwrap_or_else(|_| json!({ "raw": input }));
    if let (Some(fields), Some(revision)) = (
        payload.as_object_mut(),
        env::var(revision_variable)
            .ok()
            .and_then(|s| s.parse::<u64>().ok()),
    ) {
        fields.insert("runtime_revision".into(), revision.into());
    }
    Ok(payload)
}

pub fn capture_codex_hook_event_from_cli() -> Result<(), HookError> {
    let event_file = env::var(TERMEXO_CODEX_EVENT_FILE).map_err(|_| HookError::InvalidArguments)?;
    let terminal_id =
        env::var(TERMEXO_CODEX_TERMINAL_ID).map_err(|_| HookError::InvalidArguments)?;
    let payload = read_hook_payload("TERMEXO_CODEX_RUNTIME_REVISION")?;
    append_stored_event(&event_file, terminal_id, "codex", payload)?;
    println!("{{}}");
    Ok(())
}

pub fn capture_grok_hook_event_from_cli() -> Result<(), HookError> {
    // The hook file is global, but only a Grok process launched by Termexo has these variables.
    let Some((event_file, terminal_id)) = env::var(TERMEXO_GROK_EVENT_FILE)
        .ok()
        .zip(env::var(TERMEXO_GROK_TERMINAL_ID).ok())
    else {
        return Ok(());
    };
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let incoming: Value = serde_json::from_str(&input)?;
    let revision = env::var("TERMEXO_GROK_RUNTIME_REVISION")
        .ok()
        .and_then(|s| s.parse().ok());
    append_stored_event(
        &event_file,
        terminal_id,
        "grok",
        grok_hook_payload(&incoming, revision),
    )
}

fn grok_hook_payload(incoming: &Value, revision: Option<u64>) -> Value {
    let mut payload = serde_json::Map::new();
    // Never spool the prompt, tool input, or assistant message sent to a Grok hook.
    for field in [
        "sessionId",
        "promptId",
        "notificationType",
        "notification_type",
        "reason",
        "error",
        "toolName",
        "subagentType",
    ] {
        if let Some(value) = incoming.get(field) {
            payload.insert(field.into(), value.clone());
        }
    }
    // Grok serializes camelCase and may add snake_case aliases for other clients.
    if let Some(hook) = incoming
        .get("hookEventName")
        .or_else(|| incoming.get("hook_event_name"))
    {
        payload.insert("hook_event_name".into(), hook.clone());
    }
    if let (Some(revision), Some(mode)) = (revision, grok_permission_mode(incoming)) {
        payload.insert("permission_mode".into(), mode.into());
        payload.insert("runtime_revision".into(), revision.into());
    }
    Value::Object(payload)
}

fn is_subagent_hook(payload: &Value, hook: &str) -> bool {
    let child_fields = [
        "agentId",
        "agent_id",
        "subagentId",
        "subagent_id",
        "subagentType",
        "subagent_type",
    ];
    matches!(hook, "SubagentStart" | "SubagentStop")
        || child_fields
            .iter()
            .any(|key| !payload[*key].is_null() && payload[*key] != "")
}

fn grok_permission_mode(payload: &Value) -> Option<&str> {
    let hook = payload
        .get("hookEventName")
        .or_else(|| payload.get("hook_event_name"))?
        .as_str()?;
    if hook.is_empty() || is_subagent_hook(payload, hook) {
        return None;
    }
    payload
        .get("permissionMode")
        .or_else(|| payload.get("permission_mode"))?
        .as_str()
        .filter(|mode| known_permission_mode(mode) || matches!(*mode, "ask" | "always-approve"))
}

pub fn capture_kimi_hook_event_from_cli() -> Result<(), HookError> {
    let Some((event_file, terminal_id)) = env::var(TERMEXO_KIMI_EVENT_FILE)
        .ok()
        .zip(env::var(TERMEXO_KIMI_TERMINAL_ID).ok())
    else {
        return Ok(());
    };
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let incoming: Value = if input.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(&input).unwrap_or_else(|_| json!({}))
    };
    let mut payload = serde_json::Map::new();
    // CLI argument names the hook event reliably even if a payload omits `hook_event_name`.
    if let Some(event_arg) = env::args().nth(2).filter(|value| !value.trim().is_empty()) {
        payload.insert("hook_event_name".into(), Value::String(event_arg));
    }
    for field in [
        "hook_event_name",
        "event",
        "session_id",
        "sessionId",
        "tool_name",
        "toolName",
        "notification_type",
        "notificationType",
        "sink",
        "severity",
        "stop_hook_active",
        "reason",
    ] {
        if let Some(value) = incoming.get(field) {
            payload.insert(field.into(), value.clone());
        }
    }
    append_stored_event(&event_file, terminal_id, "kimi", Value::Object(payload))
}

/// Records one Antigravity status update and prints the line the CLI should show.
///
/// The CLI runs this whenever the agent's state changes, piping the state as JSON on stdin and
/// taking the status line back on stdout. It is the only push-based state feed agy offers — hooks
/// exist, but they fire around tools and invocations rather than describing what the agent is
/// doing — and it is a child of the terminal's own process, so the terminal it belongs to comes
/// from the environment rather than from anything in the payload.
pub fn capture_antigravity_status_from_cli() -> Result<(), HookError> {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let payload: Value = serde_json::from_str(&input).unwrap_or_else(|_| json!({ "raw": input }));

    // A legacy global installation can still run for agy sessions Termexo did not start, which
    // carry none of its environment. Those have no terminal to attribute the state to: the line
    // is still drawn, and only the recording is skipped. Failing them instead would have the CLI
    // report an error on every update and disable the status line after thirty of them.
    let terminal = env::var(TERMEXO_ANTIGRAVITY_EVENT_FILE)
        .ok()
        .zip(env::var(TERMEXO_ANTIGRAVITY_TERMINAL_ID).ok());
    let user_command = env::var(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND).ok();
    let suppress_output = env::var(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS)
        .ok()
        .is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"));

    // Printed first: a failure to record the event must not also cost the user their status line.
    let output = render_antigravity_status_output(
        &input,
        &payload,
        user_command.as_deref(),
        suppress_output,
    );
    if !output.is_empty() {
        let mut stdout = std::io::stdout();
        let _ = stdout.write_all(&output);
        let _ = stdout.flush();
    }
    if let Some((event_file, terminal_id)) = terminal {
        persist_antigravity_tokens(&event_file, &terminal_id, &payload);
        if let Err(error) = record_antigravity_status(&event_file, terminal_id, payload) {
            eprintln!("{error}");
        }
    }
    Ok(())
}

fn render_antigravity_status_output(
    raw_input: &str,
    payload: &Value,
    user_command: Option<&str>,
    suppress_output: bool,
) -> Vec<u8> {
    if let Some(command) = user_command.map(str::trim).filter(|cmd| !cmd.is_empty()) {
        if let Some(output) = forward_antigravity_status_command(command, raw_input) {
            return output;
        }
    }
    if suppress_output {
        return Vec::new();
    }
    format!("{}\n", antigravity_status_line(payload)).into_bytes()
}

fn forward_antigravity_status_command(command: &str, stdin_payload: &str) -> Option<Vec<u8>> {
    let expanded = expand_leading_tilde_in_command(command);
    #[cfg(windows)]
    let mut child = {
        use std::os::windows::process::CommandExt;
        let mut cmd = hidden_command("cmd.exe");
        cmd.raw_arg(format!("/S /C \"{expanded}\""));
        cmd
    };
    #[cfg(not(windows))]
    let mut child = {
        let mut cmd = hidden_command("/bin/sh");
        cmd.args(["-c", &expanded]);
        cmd
    };
    // Prevent accidental recursion if the user's command somehow calls back into Termexo.
    child.env_remove(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND);
    child.env_remove(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS);

    match crate::process::run_with_stdin_and_timeout(
        &mut child,
        stdin_payload.as_bytes(),
        ANTIGRAVITY_USER_STATUS_TIMEOUT,
    ) {
        Ok(output) if output.status.success() => Some(output.stdout),
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if !stderr.trim().is_empty() {
                eprintln!("Antigravity 自定义 statusLine 执行失败：{}", stderr.trim());
            }
            None
        }
        Err(error) => {
            eprintln!("无法执行 Antigravity 自定义 statusLine：{error}");
            None
        }
    }
}

/// Expands a leading `~` in a status-line shell command the same way `agy` does.
fn expand_leading_tilde_in_command(command: &str) -> String {
    let trimmed = command.trim();
    let Some(home) = crate::platform::home_dir() else {
        return trimmed.to_owned();
    };
    let home_str = home.to_string_lossy();
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        let sep = if trimmed.starts_with("~\\") { "\\" } else { "/" };
        let (path_tail, remainder) = match rest.find(char::is_whitespace) {
            Some(index) => (&rest[..index], &rest[index..]),
            None => (rest, ""),
        };
        let joined = format!("{home_str}{sep}{path_tail}");
        if home_str.contains(char::is_whitespace) {
            #[cfg(windows)]
            return format!("\"{joined}\"{remainder}");
            #[cfg(not(windows))]
            return format!("{}{remainder}", crate::platform::shell_quote(&joined));
        }
        return format!("{joined}{remainder}");
    }
    for quote in ['"', '\''] {
        if let Some(after_quote) = trimmed.strip_prefix(quote) {
            if let Some(rest) = after_quote
                .strip_prefix("~/")
                .or_else(|| after_quote.strip_prefix("~\\"))
            {
                let sep = if after_quote.starts_with("~\\") {
                    "\\"
                } else {
                    "/"
                };
                return format!("{quote}{home_str}{sep}{rest}");
            }
        }
    }
    trimmed.to_owned()
}

/// Persists Antigravity's live `context_window` token counters on every status-line tick (~300 ms
/// while streaming) into a compact per-terminal JSON file so real-time token burn telemetry stays
/// fresh without flooding the hook event spool.
fn persist_antigravity_tokens(event_file: &str, terminal_id: &str, payload: &Value) {
    let Some(cw) = payload.get("context_window").and_then(Value::as_object) else {
        return;
    };
    let input_tokens = cw
        .get("total_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = cw
        .get("total_output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let current = cw.get("current_usage").and_then(Value::as_object);
    let cached_tokens = current
        .and_then(|u| u.get("cache_read_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(
            current
                .and_then(|u| u.get("cache_creation_input_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0),
        );
    let total_tokens = input_tokens.saturating_add(output_tokens);
    let used_percentage = cw.get("used_percentage").and_then(Value::as_f64);
    if total_tokens == 0 && used_percentage.is_none() {
        return;
    }
    let data_dir = Path::new(event_file)
        .parent()
        .unwrap_or_else(|| Path::new(""));
    let target = crate::token_usage::antigravity_token_file(data_dir, terminal_id);
    let record = json!({
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "cachedTokens": cached_tokens,
        "totalTokens": total_tokens,
        "usedPercentage": used_percentage,
        "updatedAt": unix_timestamp_millis(),
    });
    if let Ok(bytes) = serde_json::to_vec(&record) {
        let tmp = target.with_extension("json.tmp");
        if fs::write(&tmp, &bytes).is_ok() {
            let _ = fs::rename(&tmp, &target);
        }
    }
}

/// What the status CLI remembers about a terminal between two of its runs.
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AntigravityStatusMemory {
    state: String,
    tool_confirmation_pending: bool,
    conversation_id: Option<String>,
    /// Whether the agent worked since it was last idle, which is what makes the next `idle` the
    /// end of a turn rather than the prompt it reached at launch.
    worked_since_idle: bool,
}

impl AntigravityStatusMemory {
    /// The memory after `payload`, given what was remembered before it.
    fn after(previous: Option<&Self>, payload: &Value) -> Self {
        let state = antigravity_state(payload);
        let worked_since_idle = if is_antigravity_working_state(state) {
            true
        } else if state == ANTIGRAVITY_IDLE_STATE || is_antigravity_starting_state(state) {
            // A launch starts from nothing, even when this terminal's last run ended mid-turn.
            false
        } else {
            previous.is_some_and(|memory| memory.worked_since_idle)
        };
        Self {
            state: state.into(),
            tool_confirmation_pending: antigravity_confirmation_pending(payload),
            conversation_id: antigravity_conversation_id(payload).map(str::to_owned),
            worked_since_idle,
        }
    }

    /// Whether two memories describe the same status, which is all the terminal can show.
    fn reports_same_status(&self, other: &Self) -> bool {
        self.state == other.state
            && self.tool_confirmation_pending == other.tool_confirmation_pending
            && self.conversation_id == other.conversation_id
    }
}

/// Records a status update unless it repeats the last one, marking an `idle` that ends a turn.
///
/// agy runs the status script every few hundred milliseconds while it streams, each time with the
/// same state: a seven-second turn once put 23 identical events in the spool and pushed the ones
/// that mattered out of the window the interface reads. The memory is best effort — a missing or
/// unreadable file only costs a repeated event — and it is saved after the event is appended, so
/// a failed append is retried by the next update instead of being taken for already recorded.
fn record_antigravity_status(
    event_file: &str,
    terminal_id: String,
    mut payload: Value,
) -> Result<(), HookError> {
    let memory_file = antigravity_status_memory_file(event_file, &terminal_id);
    let previous = fs::read(&memory_file)
        .ok()
        .and_then(|content| serde_json::from_slice::<AntigravityStatusMemory>(&content).ok());
    let current = AntigravityStatusMemory::after(previous.as_ref(), &payload);
    if previous.as_ref() == Some(&current) {
        return Ok(());
    }
    if !previous
        .as_ref()
        .is_some_and(|memory| memory.reports_same_status(&current))
    {
        if current.state == ANTIGRAVITY_IDLE_STATE {
            let turn_completed = previous
                .as_ref()
                .is_some_and(|memory| memory.worked_since_idle);
            let approval_declined = previous
                .as_ref()
                .is_some_and(|memory| memory.tool_confirmation_pending);
            if let Some(object) = payload.as_object_mut() {
                object.insert(
                    ANTIGRAVITY_TURN_COMPLETED_FIELD.into(),
                    turn_completed.into(),
                );
                object.insert(
                    ANTIGRAVITY_APPROVAL_DECLINED_FIELD.into(),
                    approval_declined.into(),
                );
            }
        }
        append_stored_event(event_file, terminal_id, "antigravity", payload)?;
    }
    fs::write(&memory_file, serde_json::to_vec(&current)?)?;
    Ok(())
}

fn safe_terminal_filename_id(terminal_id: &str) -> String {
    let sanitized: String = terminal_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        "default".into()
    } else {
        sanitized
    }
}

/// The memory file for a terminal, beside the spool; the id is reduced to characters that are safe
/// in a file name, since it arrives through the environment of a process Termexo does not control.
fn antigravity_status_memory_file(event_file: &str, terminal_id: &str) -> PathBuf {
    let safe_id = safe_terminal_filename_id(terminal_id);
    Path::new(event_file)
        .parent()
        .unwrap_or_else(|| Path::new(""))
        .join(format!(
            "{ANTIGRAVITY_STATUS_MEMORY_PREFIX}{safe_id}.{ANTIGRAVITY_STATUS_MEMORY_EXTENSION}"
        ))
}

fn antigravity_state(payload: &Value) -> &str {
    payload
        .get("agent_state")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn antigravity_confirmation_pending(payload: &Value) -> bool {
    payload
        .get("tool_confirmation_pending")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// The conversation a status belongs to. agy reports an empty string until the first prompt, which
/// is no conversation at all — taken as an id, it replaced the terminal's known session.
fn antigravity_conversation_id(payload: &Value) -> Option<&str> {
    ["conversation_id", "session_id"]
        .iter()
        .filter_map(|field| payload.get(field).and_then(Value::as_str))
        .find(|value| !value.trim().is_empty())
}

fn is_antigravity_working_state(state: &str) -> bool {
    matches!(
        state,
        "working" | "tool_use" | "thinking" | "planning" | "streaming" | "generating" | "executing"
    )
}

fn is_antigravity_starting_state(state: &str) -> bool {
    matches!(state, "initializing" | "authenticating")
}

/// The status line shown in the CLI, built from the state it just reported.
fn antigravity_status_line(payload: &Value) -> String {
    let model = payload
        .get("model")
        .and_then(|model| model.get("display_name").or_else(|| model.get("id")))
        .and_then(Value::as_str)
        .unwrap_or("Antigravity");
    let state = payload
        .get("agent_state")
        .and_then(Value::as_str)
        .unwrap_or("idle");
    ANTIGRAVITY_STATUS_LINE
        .replace("{model}", model)
        .replace("{state}", state)
}

/// Maps a status update onto the terminal states Termexo draws.
///
/// The payload describes what the agent is doing rather than what just happened, so the event type
/// is derived here: `tool_confirmation_pending` outranks the state itself, because a terminal
/// waiting for an answer is the one thing the user has to be told about.
fn map_antigravity_event(stored: StoredHookEvent) -> AgentEvent {
    let payload = &stored.payload;
    let awaiting = antigravity_confirmation_pending(payload);
    let state = antigravity_state(payload);
    let marked = |field: &str| payload.get(field).and_then(Value::as_bool).unwrap_or(false);
    let event_type = if awaiting {
        "approval.required"
    } else if state == ANTIGRAVITY_IDLE_STATE {
        // Only an `idle` the status CLI saw end a turn is a completion; the first one after launch
        // is the agent reaching its prompt, and one right after an approval prompt is a refusal.
        if marked(ANTIGRAVITY_APPROVAL_DECLINED_FIELD) {
            "agent.interrupted"
        } else if marked(ANTIGRAVITY_TURN_COMPLETED_FIELD) {
            "task.completed"
        } else {
            "session.ready"
        }
    } else if is_antigravity_starting_state(state) {
        "session.starting"
    } else {
        match state {
            "thinking" | "planning" => "agent.thinking",
            "working" | "tool_use" | "streaming" | "generating" | "executing" => "tool.started",
            "waiting_for_user" | "waiting_input" => "user.input.required",
            "rate_limited" => "agent.rate_limited",
            "error" | "failed" => "agent.failed",
            // A state this version does not know says nothing about whether the turn is over.
            _ => "agent.event",
        }
    };

    AgentEvent {
        event_key: stored.event_key,
        agent_type: "antigravity".into(),
        native_session_id: antigravity_conversation_id(payload).map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: event_type.into(),
        detail: json!({
            "agent_state": state,
            "model": payload.get("model").and_then(|model| model.get("display_name")),
            "tool_confirmation_pending": awaiting,
        }),
        created_at: stored.received_at,
    }
}

pub fn capture_codex_notification_from_cli() -> Result<(), HookError> {
    let arguments = std::env::args().skip(2).collect::<Vec<_>>();
    let invocation = CodexNotifyInvocation::parse(&arguments)?;
    let recorded = serde_json::from_str(&invocation.payload)
        .map_err(HookError::from)
        .and_then(|payload| {
            append_stored_event(
                &invocation.event_file,
                invocation.terminal_id.clone(),
                "codex",
                payload,
            )
        });
    // Forwarded whether or not the recording worked: the user's program has no stake in it.
    forward_codex_notification(&invocation.forward_to, &invocation.payload);
    recorded
}

/// The arguments Codex runs `codex-notify` with: Termexo's options, the user's own notify program
/// after [`CODEX_NOTIFY_FORWARD_FLAG`], and the JSON payload Codex appends last.
#[derive(Debug, PartialEq)]
struct CodexNotifyInvocation {
    event_file: String,
    terminal_id: String,
    forward_to: Vec<String>,
    payload: String,
}

impl CodexNotifyInvocation {
    fn parse(arguments: &[String]) -> Result<Self, HookError> {
        let (payload, options) = arguments.split_last().ok_or(HookError::InvalidArguments)?;
        let (own_options, forward_to) = match options
            .iter()
            .position(|argument| argument == CODEX_NOTIFY_FORWARD_FLAG)
        {
            Some(index) => (&options[..index], options[index + 1..].to_vec()),
            None => (options, Vec::new()),
        };
        Ok(Self {
            event_file: argument_value(own_options, EVENT_FILE_FLAG)
                .ok_or(HookError::InvalidArguments)?,
            terminal_id: argument_value(own_options, TERMINAL_ID_FLAG)
                .ok_or(HookError::InvalidArguments)?,
            forward_to,
            payload: payload.clone(),
        })
    }
}

/// Starts the user's notify program the way Codex would have: its own arguments, then the payload.
///
/// Not waited on and with no handle inherited, so a slow or hung program never holds up the hook or
/// the pipes Codex reads it through; a program that cannot start is reported and otherwise ignored.
fn forward_codex_notification(forward_to: &[String], payload: &str) -> Option<std::process::Child> {
    let (program, arguments) = forward_to.split_first()?;
    let spawned = hidden_command(program)
        .args(arguments)
        .arg(payload)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match spawned {
        Ok(child) => Some(child),
        Err(error) => {
            eprintln!("无法转发 Codex 通知到 {program}：{error}");
            None
        }
    }
}

fn append_stored_event(
    event_file: &str,
    terminal_id: String,
    agent_type: &str,
    payload: Value,
) -> Result<(), HookError> {
    let received_at = unix_timestamp_millis();
    let event = StoredHookEvent {
        event_key: format!("{received_at}-{}", std::process::id()),
        agent_type: Some(agent_type.into()),
        terminal_id,
        received_at,
        payload,
    };

    if let Some(parent) = Path::new(&event_file).parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(event_file)?;
    let mut serialized = serde_json::to_vec(&event)?;
    serialized.push(b'\n');
    file.write_all(&serialized)?;
    Ok(())
}

fn map_hook_event(stored: StoredHookEvent) -> AgentEvent {
    if stored.agent_type.as_deref() == Some("codex") {
        return map_codex_event(stored);
    }
    if stored.agent_type.as_deref() == Some("antigravity") {
        return map_antigravity_event(stored);
    }
    if matches!(stored.agent_type.as_deref(), Some("opencode" | "pi" | "amp")) {
        return map_normalized_event(stored);
    }
    if stored.agent_type.as_deref() == Some("grok") {
        return map_grok_event(stored);
    }
    if stored.agent_type.as_deref() == Some("kimi") {
        return map_kimi_event(stored);
    }

    let hook_name = stored
        .payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or("Unknown");
    let event_type = match hook_name {
        "SessionStart" => session_start_event_type(&stored.payload),
        "UserPromptSubmit" => "agent.thinking",
        "PreToolUse" => "tool.started",
        "PostToolUse" => "tool.completed",
        "PostToolUseFailure" => "tool.failed",
        "PermissionRequest" => claude_permission_event_type(&stored.payload),
        // Never a status of its own. `permission_prompt` follows the `PermissionRequest` of the
        // same prompt by seconds and names no tool, so it could only turn a question back into an
        // approval; `idle_prompt` arrives a minute after `Stop`, when the completion has long been
        // announced, and would announce the same finished turn a second time.
        "Notification" => "agent.notification",
        "Stop" => "task.completed",
        "StopFailure" => stop_failure_event_type(&stored.payload),
        "SessionEnd" => session_end_event_type(&stored.payload),
        _ => "agent.event",
    };

    AgentEvent {
        event_key: stored.event_key,
        agent_type: "claude".into(),
        native_session_id: stored
            .payload
            .get("session_id")
            .and_then(Value::as_str)
            .map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: event_type.into(),
        detail: permission_detail(&stored.payload),
        created_at: stored.received_at,
    }
}

fn known_permission_mode(mode: &str) -> bool {
    matches!(
        mode,
        "default" | "plan" | "auto" | "acceptEdits" | "dontAsk" | "bypassPermissions"
    )
}

/// Claude and Codex both report a native mode. Do not infer a sandbox policy from it.
fn permission_detail(payload: &Value) -> Value {
    let mut detail = compact_detail(payload);
    // Subagents can have different permission policies. Never display one as the main session.
    if payload["agent_id"].is_null()
        && !matches!(
            payload["hook_event_name"].as_str(),
            None | Some("SubagentStart" | "SubagentStop")
        )
        && payload["type"] != "agent-turn-complete"
    {
        if let Some(mode) = payload["permission_mode"]
            .as_str()
            .filter(|mode| known_permission_mode(mode))
        {
            detail["permission_mode"] = mode.into();
        }
    }
    detail
}

/// Keeps only what the UI reads from a hook payload, with long strings cut short.
fn compact_detail(payload: &Value) -> Value {
    let Some(object) = payload.as_object() else {
        return Value::Null;
    };
    let mut compact = serde_json::Map::new();
    for key in DETAIL_FIELDS {
        if let Some(value) = object.get(key) {
            compact.insert(key.into(), truncate_detail_value(value));
        }
    }
    // Child identifiers are deliberately not sent to the UI. Exclude their model before
    // discarding the identifiers, including Codex notifications from unrelated threads.
    let hook = payload["hook_event_name"].as_str().unwrap_or_default();
    if is_subagent_hook(payload, hook) || payload["type"] == "agent-turn-complete" {
        compact.remove("model");
    } else if let Some(effort) = ["reasoning_effort", "model_reasoning_effort", "effort"]
        .iter()
        .find_map(|key| payload[*key].as_str())
        .filter(|level| {
            crate::config::CODEX_REASONING_EFFORT_LEVELS.contains(level)
                || crate::config::CLAUDE_EFFORT_LEVELS.contains(level)
                || matches!(*level, "off" | "on")
        })
    {
        compact.insert("effort".into(), effort.into());
    }
    Value::Object(compact)
}

fn truncate_detail_value(value: &Value) -> Value {
    let Some(text) = value.as_str() else {
        return value.clone();
    };
    if text.len() <= DETAIL_VALUE_LIMIT {
        return value.clone();
    }
    let mut end = DETAIL_VALUE_LIMIT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Value::String(format!("{}…", &text[..end]))
}

fn map_normalized_event(stored: StoredHookEvent) -> AgentEvent {
    AgentEvent {
        event_key: stored.event_key,
        agent_type: stored.agent_type.unwrap_or_else(|| "opencode".into()),
        native_session_id: stored
            .payload
            .get("native_session_id")
            .and_then(Value::as_str)
            .map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: stored
            .payload
            .get("event_type")
            .and_then(Value::as_str)
            .unwrap_or("agent.notification")
            .into(),
        detail: compact_detail(stored.payload.get("detail").unwrap_or(&stored.payload)),
        created_at: stored.received_at,
    }
}

fn map_grok_event(stored: StoredHookEvent) -> AgentEvent {
    let payload = &stored.payload;
    let hook = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let notification = payload
        .get("notificationType")
        .or_else(|| payload.get("notification_type"))
        .and_then(Value::as_str);
    let event_type = if payload
        .get("subagentType")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
    {
        "agent.notification"
    } else {
        match hook {
            "SessionStart" => "session.ready",
            "UserPromptSubmit" => "agent.thinking",
            "PreToolUse" => "tool.started",
            "PostToolUse" => "tool.completed",
            "PostToolUseFailure" => "tool.failed",
            "Stop" => match payload.get("reason").and_then(Value::as_str) {
                Some("end_turn" | "completed" | "stop") => "task.completed",
                Some("cancelled" | "interrupted") => "agent.interrupted",
                Some("error" | "failed") => "agent.failed",
                _ => "agent.notification",
            },
            "StopFailure" => stop_failure_event_type(payload),
            "StopCancelled" => "agent.interrupted",
            "SessionEnd" => "session.ended",
            "Notification" if notification == Some("permission_prompt") => "approval.required",
            "Notification" if notification == Some("idle_prompt") => "agent.idle",
            _ => "agent.notification",
        }
    };
    let mut detail = json!({
        "source": hook,
        "prompt_id": payload.get("promptId"),
        "tool_name": payload.get("toolName"),
    });
    if let (Some(mode), Some(revision)) = (
        grok_permission_mode(payload),
        payload["runtime_revision"].as_u64(),
    ) {
        detail["permission_mode"] = mode.into();
        detail["runtime_revision"] = revision.into();
    }
    AgentEvent {
        event_key: stored.event_key,
        agent_type: "grok".into(),
        native_session_id: payload
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: event_type.into(),
        detail,
        created_at: stored.received_at,
    }
}

fn map_kimi_event(stored: StoredHookEvent) -> AgentEvent {
    let payload = &stored.payload;
    let hook = payload
        .get("hook_event_name")
        .or_else(|| payload.get("event"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let notification = payload
        .get("notification_type")
        .or_else(|| payload.get("notificationType"))
        .or_else(|| payload.get("sink"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let event_type = match hook {
        "PreToolUse" => "tool.started",
        "PostToolUse" => "tool.completed",
        "Stop" => "task.completed",
        "Notification" if notification.contains("permission") || notification.contains("approval") => {
            "approval.required"
        }
        "Notification" if notification.contains("idle") || notification.contains("input") => {
            "agent.idle"
        }
        _ => "agent.notification",
    };
    AgentEvent {
        event_key: stored.event_key,
        agent_type: "kimi".into(),
        native_session_id: payload
            .get("session_id")
            .or_else(|| payload.get("sessionId"))
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: event_type.into(),
        detail: json!({
            "source": hook,
            "tool_name": payload.get("tool_name").or_else(|| payload.get("toolName")),
        }),
        created_at: stored.received_at,
    }
}

fn merge_opencode_plugin_config(
    existing_config: Option<&str>,
    plugin_url: &str,
    v2: bool,
) -> Result<String, HookError> {
    let mut config = match existing_config.filter(|value| !value.trim().is_empty()) {
        Some(value) => serde_json::from_str::<Value>(value)
            .map_err(|error| HookError::InvalidOpenCodeConfig(error.to_string()))?,
        None => json!({}),
    };
    let object = config
        .as_object_mut()
        .ok_or_else(|| HookError::InvalidOpenCodeConfig("配置内容必须是 JSON 对象".into()))?;
    let field = if v2 { "plugins" } else { "plugin" };
    let plugins = object.entry(field).or_insert_with(|| json!([]));
    let plugins = plugins
        .as_array_mut()
        .ok_or_else(|| HookError::InvalidOpenCodeConfig(format!("{field} 字段必须是数组")))?;
    if !plugins.iter().any(|plugin| {
        plugin.as_str() == Some(plugin_url)
            || plugin
                .as_array()
                .and_then(|values| values.first())
                .and_then(Value::as_str)
                == Some(plugin_url)
    }) {
        plugins.push(Value::String(plugin_url.into()));
    }
    serde_json::to_string(&config).map_err(HookError::from)
}

fn write_grok_hook_config(directory: &Path, executable: &Path) -> Result<(), HookError> {
    fs::create_dir_all(directory)?;
    let path = directory.join("termexo-status.json");
    if path.exists() && !fs::read_to_string(&path)?.contains("grok-hook") {
        return Err(HookError::GrokHookPathOccupied(path.display().to_string()));
    }
    let command = grok_hook_command(executable);
    let hook = json!({"type": "command", "command": command, "timeout": 10});
    let group = json!([{"hooks": [hook.clone()]}]);
    let mut events = serde_json::Map::new();
    for name in [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "StopFailure",
        "StopCancelled",
        "SessionEnd",
    ] {
        events.insert(name.into(), group.clone());
    }
    events.insert(
        "Notification".into(),
        json!([
            {"matcher": "idle_prompt|permission_prompt", "hooks": [hook]}
        ]),
    );
    fs::write(path, serde_json::to_vec(&json!({"hooks": events}))?)?;
    Ok(())
}

fn grok_hook_command(executable: &Path) -> String {
    #[cfg(windows)]
    {
        // Grok executes Windows hooks in PowerShell: a quoted path is only a string until
        // the call operator invokes it. Literal quoting also protects $ and apostrophes.
        format!(
            "& '{}' grok-hook",
            executable.to_string_lossy().replace('\'', "''")
        )
    }
    #[cfg(not(windows))]
    {
        format!("{} grok-hook", command_quote(&executable.to_string_lossy()))
    }
}

fn kimi_hook_command(executable: &Path, event: &str) -> String {
    #[cfg(windows)]
    {
        format!(
            "\"{}\" kimi-hook {}",
            executable.to_string_lossy().replace('"', "\\\""),
            event
        )
    }
    #[cfg(not(windows))]
    {
        format!(
            "{} kimi-hook {}",
            command_quote(&executable.to_string_lossy()),
            event
        )
    }
}

fn write_kimi_hook_config(home: &Path, executable: &Path) -> Result<(), HookError> {
    fs::create_dir_all(home)?;
    let path = home.join("config.toml");
    let existing = match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(HookError::Io(error)),
    };
    let mut block = String::from(KIMI_HOOK_BEGIN);
    for event in ["PreToolUse", "PostToolUse", "Stop", "Notification"] {
        let command = toml_literal(&kimi_hook_command(executable, event))?;
        block.push_str(&format!(
            "[[hooks]]\nevent = \"{event}\"\ncommand = {command}\ntimeout = 10\n\n"
        ));
    }
    block.push_str(KIMI_HOOK_END);

    let updated = if let (Some(start), Some(end_marker)) =
        (existing.find(KIMI_HOOK_BEGIN), existing.find(KIMI_HOOK_END))
    {
        let end = end_marker + KIMI_HOOK_END.len();
        format!("{}{block}{}", &existing[..start], &existing[end..])
    } else if existing.is_empty() {
        block
    } else if existing.ends_with('\n') {
        format!("{existing}\n{block}")
    } else {
        format!("{existing}\n\n{block}")
    };

    if updated != existing {
        fs::write(&path, updated)?;
    }
    Ok(())
}

const OPENCODE_PLUGIN_TEMPLATE: &str = include_str!("opencode-plugin.mjs");

fn map_codex_event(stored: StoredHookEvent) -> AgentEvent {
    let event_type = match stored.payload.get("type").and_then(Value::as_str) {
        // Reported for whichever thread just finished, which is not always the task the user is
        // watching: the CLI runs its own catch-up recap on a thread of its own, and a side
        // conversation gets one too. Neither raises the `Stop` hook, which fires only when the
        // main turn ends — so completion is taken from that, and this only records the notice.
        // Treating it as a completion announced "done" while the agent was still working.
        Some("agent-turn-complete") => "agent.notification",
        _ => match stored
            .payload
            .get("hook_event_name")
            .and_then(Value::as_str)
        {
            Some("SessionStart") => session_start_event_type(&stored.payload),
            Some("UserPromptSubmit" | "PreCompact" | "PostCompact" | "SubagentStart") => {
                "agent.thinking"
            }
            Some("PreToolUse") => "tool.started",
            Some("PermissionRequest") => "approval.required",
            Some("PostToolUse") => {
                if codex_tool_failed(&stored.payload) {
                    "tool.failed"
                } else {
                    "tool.completed"
                }
            }
            Some("SubagentStop") => "agent.thinking",
            Some("Stop") => "task.completed",
            // Raised on Esc and on a rejected approval: the turn is abandoned and the CLI is back
            // at its prompt, which is neither a failure nor a finished task.
            Some("Interrupt") => "agent.interrupted",
            Some("SessionEnd") => session_end_event_type(&stored.payload),
            _ => "agent.notification",
        },
    };
    AgentEvent {
        event_key: stored.event_key,
        agent_type: "codex".into(),
        // `session_id` only, which every hook event carries and which names the rollout the CLI
        // can resume. The `notify` payload carries `thread-id` instead, and that is the thread of
        // the turn that just ended — usually the session, but a side conversation gets its own,
        // and no rollout is written for one. Taking it first meant the last turn before a restart
        // could leave the terminal resuming an id that does not exist, which the CLI answers with
        // "No saved session found" and a terminal stuck at its shell prompt.
        native_session_id: stored
            .payload
            .get("session_id")
            .and_then(Value::as_str)
            .map(str::to_owned),
        terminal_id: stored.terminal_id,
        event_type: event_type.into(),
        detail: permission_detail(&stored.payload),
        created_at: stored.received_at,
    }
}

fn codex_tool_failed(payload: &Value) -> bool {
    let response = payload.get("tool_response").unwrap_or(&Value::Null);
    response
        .get("is_error")
        .or_else(|| response.get("isError"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || response
            .get("success")
            .and_then(Value::as_bool)
            .is_some_and(|success| !success)
        || response
            .get("exit_code")
            .or_else(|| response.get("exitCode"))
            .and_then(Value::as_i64)
            .is_some_and(|exit_code| exit_code != 0)
        || response
            .get("status")
            .and_then(Value::as_str)
            .is_some_and(|status| matches!(status, "error" | "failed"))
}

/// `SessionStart` for a CLI that is at its prompt (`startup`, `resume`, `clear`) or, after a
/// compaction, still in the middle of the task it was compacting for. Claude Code and Codex share
/// the field and its values.
fn session_start_event_type(payload: &Value) -> &'static str {
    match payload.get("source").and_then(Value::as_str) {
        Some(SESSION_START_COMPACT_SOURCE) => "agent.thinking",
        _ => "session.ready",
    }
}

/// `SessionEnd` for a session that is over, except the one `/clear` ends: that is replaced by a
/// new session at once, and taking it for an exit flashed the terminal to stopped and recorded a
/// failed task.
fn session_end_event_type(payload: &Value) -> &'static str {
    match payload.get("reason").and_then(Value::as_str) {
        Some(SESSION_END_CLEAR_REASON) => "agent.notification",
        _ => "session.ended",
    }
}

/// A Claude Code permission prompt, which for `AskUserQuestion` is a question waiting for an
/// answer rather than a tool waiting for approval.
fn claude_permission_event_type(payload: &Value) -> &'static str {
    match payload.get("tool_name").and_then(Value::as_str) {
        Some(CLAUDE_QUESTION_TOOL) => "user.input.required",
        _ => "approval.required",
    }
}

/// Classifies a failed turn by its structured `error` code, falling back to the error's own
/// description when the code does not say. What the model last wrote is never consulted.
fn stop_failure_event_type(payload: &Value) -> &'static str {
    let code = payload.get("error").and_then(Value::as_str);
    let description = STOP_FAILURE_DETAIL_FIELDS
        .iter()
        .filter_map(|field| payload.get(field).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    code.and_then(classify_stop_failure)
        .or_else(|| classify_stop_failure(&description))
        .unwrap_or("agent.failed")
}

/// A retryable class for an error code or description, or `None` when it names neither.
fn classify_stop_failure(text: &str) -> Option<&'static str> {
    let normalized = text.to_ascii_lowercase().replace(['-', ' '], "_");
    let contains_any = |markers: &[&str]| markers.iter().any(|marker| normalized.contains(marker));
    // A status code only counts as a word of its own, never as digits inside a request id.
    let names_status = normalized
        .split(|character: char| !character.is_ascii_alphanumeric())
        .any(|word| RATE_LIMIT_STATUS_CODES.contains(&word));
    if contains_any(&RATE_LIMIT_ERROR_MARKERS) || names_status {
        return Some("agent.rate_limited");
    }
    contains_any(&TIMEOUT_ERROR_MARKERS).then_some("agent.timeout")
}

fn argument_value(arguments: &[String], name: &str) -> Option<String> {
    arguments
        .windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| pair[1].clone())
}

fn command_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\\\""))
}

fn codex_hook_command(_executable: &Path) -> String {
    #[cfg(windows)]
    {
        // The desktop supplies its bundled Node on the terminal PATH. Write events in one
        // lightweight process instead of starting PowerShell and the full desktop executable
        // before and after every tool. Late expansion keeps file URL escapes and path quoting
        // out of the npm shim, and also works when Codex invokes hooks through PowerShell.
        // --eval=0 leaves the hook's stdin for the module instead of parsing it as JavaScript.
        "cmd.exe /D /V:ON /C node --import=!TERMEXO_CODEX_HOOK_MODULE! --eval=0".into()
    }
    #[cfg(not(windows))]
    {
        format!(
            "{} codex-hook-event",
            command_quote(&_executable.to_string_lossy())
        )
    }
}

/// Wraps a value as a TOML literal string, which survives the Windows npm `.cmd` shim intact.
pub(crate) fn toml_literal(value: &str) -> Result<String, HookError> {
    (!value.contains("'''"))
        .then(|| format!("'''{value}'''"))
        .ok_or(HookError::InvalidCodexConfigValue)
}

fn unix_timestamp_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    #[test]
    fn recovers_codex_completion_from_rollout_when_no_hook_spool_exists() {
        let directory = test_directory("codex-rollout-fallback");
        let store = HookEventStore::new(&directory).unwrap();
        let rollout = directory.join("main-session.jsonl");
        fs::write(&rollout, "").unwrap();
        store
            .watch_codex_rollout("terminal", "main-session", rollout.clone())
            .unwrap();
        fs::write(directory.join("side-session.jsonl"),
            "{\"timestamp\":\"2026-10-07T10:23:11.208Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"side-turn\"}}\n").unwrap();
        assert!(store.read_new_events().unwrap().is_empty());
        fs::write(&rollout,
            "{\"timestamp\":\"2026-10-07T10:23:11.208Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"main-turn\"}}\n").unwrap();
        let events = store.read_new_events().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "task.completed");
        assert_eq!(events[0].native_session_id.as_deref(), Some("main-session"));
        assert!(store.read_new_events().unwrap().is_empty());
        store.forget_codex_rollout("terminal");
        assert!(store.codex.lock().unwrap().rollouts.is_empty());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn keeps_working_codex_hooks_primary_instead_of_announcing_completion_twice() {
        let directory = test_directory("codex-rollout-hooks");
        let store = HookEventStore::new(&directory).unwrap();
        let rollout = directory.join("main-session.jsonl");
        fs::write(&rollout, "").unwrap();
        store
            .watch_codex_rollout("terminal", "main-session", rollout.clone())
            .unwrap();
        append_stored_event(
            &store.event_file.to_string_lossy(),
            "terminal".into(),
            "codex",
            json!({"hook_event_name":"Stop","session_id":"main-session"}),
        )
        .unwrap();
        fs::write(&rollout,
            "{\"timestamp\":\"2026-10-07T10:23:11.208Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"main-turn\"}}\n").unwrap();
        let events = store.read_new_events().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "task.completed");
        assert_eq!(events[0].detail["hook_event_name"], "Stop");
        fs::remove_dir_all(directory).unwrap();
    }
    use super::*;

    #[cfg(windows)]
    #[test]
    fn grok_hook_runs_in_powershell_with_special_paths_and_preserves_stdin() {
        use std::process::Stdio;

        let directory = std::env::temp_dir().join(format!(
            "Termexo's $app & hooks-{}",
            crate::remote::token::generate_token().unwrap()
        ));
        fs::create_dir_all(&directory).unwrap();
        let executable = directory.join("termexo.cmd");
        fs::write(
            &executable,
            "@echo off\r\nif not \"%~1\"==\"grok-hook\" exit /b 2\r\nset /p HOOK_PAYLOAD=\r\necho %HOOK_PAYLOAD%\r\n",
        )
        .unwrap();
        write_grok_hook_config(&directory, &executable).unwrap();
        let config: Value =
            serde_json::from_slice(&fs::read(directory.join("termexo-status.json")).unwrap())
                .unwrap();
        let command = config["hooks"]["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        let mut child = hidden_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", command])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let payload = br#"{"hook_event_name":"SessionStart","sessionId":"test-session"}"#;
        child.stdin.take().unwrap().write_all(payload).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            serde_json::from_slice::<Value>(payload).unwrap()
        );
        fs::remove_file(executable).unwrap();
        fs::remove_file(directory.join("termexo-status.json")).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    /// The Node this repository pins, which is the one its own scripts run.
    fn pinned_node() -> Option<PathBuf> {
        let node = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()?
            .join("apps")
            .join("desktop-ui")
            .join("node_modules")
            .join("node")
            .join("bin")
            .join(if cfg!(windows) { "node.exe" } else { "node" });
        node.is_file().then_some(node)
    }

    #[test]
    fn amp_status_tracks_only_the_foreground_thread() {
        let Some(node) = pinned_node() else {
            eprintln!("跳过 Amp 插件回放：未找到仓库固定的 Node，请先安装前端依赖。");
            return;
        };
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/hooks/amp-status.replay.mjs");
        let output = std::process::Command::new(node)
            .arg(script)
            .output()
            .expect("无法运行 Amp 插件回放");
        assert!(
            output.status.success(),
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        );
    }

    /// The plugin decides what an OpenCode terminal's status says, and the reading that matters
    /// is invisible at the moment it happens: OpenCode goes idle at the end of every step of its
    /// own loop. Taking the first of those for a finished turn announced completion several times
    /// per turn, and again while the agent sat waiting for an answer.
    ///
    /// The check is a replay of a recorded session, which only Node can run.
    #[test]
    fn the_opencode_plugin_reads_a_session_the_way_the_terminal_shows_it() {
        let Some(node) = pinned_node() else {
            eprintln!("跳过 OpenCode 插件回放：未找到仓库固定的 Node，请先安装前端依赖。");
            return;
        };
        let hooks = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("hooks");
        let output = std::process::Command::new(node)
            .arg(hooks.join("opencode-plugin.replay.mjs"))
            .arg(hooks.join("opencode-plugin.mjs"))
            .output()
            .expect("无法运行 Node 回放脚本");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn test_directory(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("termexo-{name}-{unique}"))
    }

    #[test]
    fn pi_runtime_is_private_and_routes_normalized_events_without_payloads() {
        let directory = test_directory("pi-runtime");
        let store = HookEventStore::new(&directory).unwrap();
        let extension = store.prepare_pi_runtime("terminal-1").unwrap();
        let source = fs::read_to_string(&extension).unwrap();
        assert!(Path::new(&extension).starts_with(directory.join("runtime")));
        assert!(source.contains("\"terminal-1\""));
        assert!(!source.contains("__EVENT_FILE__"));
        assert!(store.prepare_pi_runtime("../outside").is_err());
        let event = map_hook_event(stored_event(
            Some("pi"),
            json!({
                "native_session_id": "pi-session", "event_type": "agent.interrupted",
                "detail": {"tool_name": "read", "apiKey": "private-key"}
            }),
        ));
        assert_eq!(event.agent_type, "pi");
        assert_eq!(event.native_session_id.as_deref(), Some("pi-session"));
        assert_eq!(event.event_type, "agent.interrupted");
        assert_eq!(event.detail["tool_name"], "read");
        assert!(event.detail.get("apiKey").is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    /// A spooled event the way the hook CLIs write one, for tests that only care about the payload.
    fn stored_event(agent_type: Option<&str>, payload: Value) -> StoredHookEvent {
        StoredHookEvent {
            event_key: "event-under-test".into(),
            agent_type: agent_type.map(str::to_owned),
            terminal_id: "terminal-1".into(),
            received_at: 10,
            payload,
        }
    }

    fn mapped_event_type(agent_type: Option<&str>, payload: Value) -> String {
        map_hook_event(stored_event(agent_type, payload)).event_type
    }

    #[test]
    fn records_claude_notifications_without_changing_the_status() {
        // Recorded from Claude Code 2.1.270: the permission notice arrives about six seconds after
        // the `PermissionRequest` of the same prompt and names no tool; the idle notice arrives a
        // minute after `Stop`.
        let permission = map_hook_event(stored_event(
            None,
            json!({
                "hook_event_name": "Notification",
                "message": "Claude needs your permission",
                "notification_type": "permission_prompt",
                "prompt_id": "544a4ea5-939c-409a-ad93-8c558637c327",
                "session_id": "695ab811-bf24-4f10-93c4-3a0b5a266478"
            }),
        ));
        let idle = mapped_event_type(
            None,
            json!({
                "hook_event_name": "Notification",
                "message": "Claude is waiting for your input",
                "notification_type": "idle_prompt",
                "session_id": "80545410-08b6-482a-a6ce-bbe8b2d7a155"
            }),
        );

        assert_eq!(permission.event_type, "agent.notification");
        assert_eq!(
            permission.native_session_id.as_deref(),
            Some("695ab811-bf24-4f10-93c4-3a0b5a266478")
        );
        assert_eq!(idle, "agent.notification");
    }

    #[test]
    fn keeps_only_the_main_claude_session_permission_mode() {
        for (agent, mode, expected) in [
            (None, "auto", Some("auto")),
            (None, "default", Some("default")),
            (Some("child"), "bypassPermissions", None),
            (None, "other", None),
        ] {
            let event = map_hook_event(stored_event(
                None,
                json!({
                    "hook_event_name":"PreToolUse","runtime_revision":3,"agent_id":agent,
                    "permission_mode":mode, "tool_input":{"command":"private"}
                }),
            ));
            assert_eq!(
                event.detail.get("permission_mode").and_then(Value::as_str),
                expected
            );
            assert_eq!(event.detail["runtime_revision"], 3);
            assert!(event.detail.get("tool_input").is_none());
        }
    }

    #[test]
    fn codex_reports_only_a_known_main_session_mode_without_tool_content() {
        for (hook, agent, mode, expected) in [
            ("SessionStart", None, "default", Some("default")),
            ("UserPromptSubmit", None, "plan", Some("plan")),
            ("PreToolUse", None, "acceptEdits", Some("acceptEdits")),
            ("PermissionRequest", None, "dontAsk", Some("dontAsk")),
            ("Stop", None, "bypassPermissions", Some("bypassPermissions")),
            ("SubagentStop", None, "bypassPermissions", None),
            ("PreToolUse", Some("child"), "bypassPermissions", None),
            ("PostToolUse", None, "unknown", None),
        ] {
            let event = map_hook_event(stored_event(
                Some("codex"),
                json!({
                    "hook_event_name": hook, "runtime_revision": 4, "agent_id": agent,
                    "permission_mode": mode, "tool_input": {"command":"private"}
                }),
            ));
            assert_eq!(event.detail["permission_mode"].as_str(), expected);
            assert_eq!(event.detail["runtime_revision"], 4);
            assert!(event.detail.get("tool_input").is_none());
        }
        let notice = map_hook_event(stored_event(
            Some("codex"),
            json!({"type":"agent-turn-complete","permission_mode":"default"}),
        ));
        assert!(notice.detail.get("permission_mode").is_none());
    }

    #[test]
    fn maps_a_claude_question_to_waiting_for_input_and_a_tool_prompt_to_approval() {
        let permission_request = |tool_name: &str| {
            json!({
                "hook_event_name": "PermissionRequest",
                "permission_mode": "default",
                "session_id": "695ab811-bf24-4f10-93c4-3a0b5a266478",
                "tool_input": {},
                "tool_name": tool_name
            })
        };

        assert_eq!(
            mapped_event_type(None, permission_request("AskUserQuestion")),
            "user.input.required"
        );
        assert_eq!(
            mapped_event_type(None, permission_request("PowerShell")),
            "approval.required"
        );
    }

    #[test]
    fn keeps_a_session_cleared_with_the_clear_command_alive() {
        let session_end = |reason: &str| {
            json!({
                "hook_event_name": "SessionEnd",
                "reason": reason,
                "session_id": "b8bc112c-7b5f-4e03-ba68-46ec52018783"
            })
        };

        // `/clear` ends the session and starts the next one in the same breath.
        assert_eq!(
            mapped_event_type(None, session_end("clear")),
            "agent.notification"
        );
        assert_eq!(
            mapped_event_type(None, session_end("prompt_input_exit")),
            "session.ended"
        );
    }

    #[test]
    fn maps_session_start_sources_to_a_ready_or_a_working_terminal() {
        let cases = [
            (Some("startup"), "session.ready"),
            (Some("resume"), "session.ready"),
            (Some("clear"), "session.ready"),
            (None, "session.ready"),
            (Some("compact"), "agent.thinking"),
        ];

        for agent_type in [None, Some("codex")] {
            for (source, expected_event_type) in cases {
                let mut payload = json!({
                    "hook_event_name": "SessionStart",
                    "model": "claude-opus-5",
                    "session_id": "f61ad6cc-8d33-4135-9fec-30103c0c7e31"
                });
                if let Some(source) = source {
                    payload["source"] = json!(source);
                }

                assert_eq!(
                    mapped_event_type(agent_type, payload),
                    expected_event_type,
                    "{agent_type:?} {source:?}"
                );
            }
        }
    }

    #[test]
    fn maps_rate_limit_stop_failures_to_retryable_events() {
        let stored = StoredHookEvent {
            event_key: "event-rate-limit".into(),
            agent_type: None,
            terminal_id: "terminal-1".into(),
            received_at: 10,
            payload: json!({
                "hook_event_name": "StopFailure",
                "session_id": "session-1",
                "error": "rate_limit",
                "error_details": "429 Too Many Requests"
            }),
        };

        let event = map_hook_event(stored);

        assert_eq!(event.event_type, "agent.rate_limited");
    }

    #[test]
    fn maps_timeout_stop_failures_to_waiting_events() {
        let stored = StoredHookEvent {
            event_key: "event-timeout".into(),
            agent_type: None,
            terminal_id: "terminal-1".into(),
            received_at: 10,
            payload: json!({
                "hook_event_name": "StopFailure",
                "error_details": "API request timed out"
            }),
        };

        let event = map_hook_event(stored);

        assert_eq!(event.event_type, "agent.timeout");
    }

    #[test]
    fn classifies_stop_failures_by_the_error_rather_than_the_reply() {
        let stop_failure = |error: Option<&str>, last_assistant_message: &str| {
            let mut payload = json!({
                "hook_event_name": "StopFailure",
                "last_assistant_message": last_assistant_message,
                "session_id": "feeeb4c6-f6f0-433d-ac4d-8f630f7d5a33"
            });
            if let Some(error) = error {
                payload["error"] = json!(error);
            }
            payload
        };

        // Recorded: a missing model and a refused connection are failures, whatever the reply says.
        assert_eq!(
            mapped_event_type(
                None,
                stop_failure(
                    Some("model_not_found"),
                    "There's an issue with the selected model. Retry after the 429 timeout."
                )
            ),
            "agent.failed"
        );
        assert_eq!(
            mapped_event_type(
                None,
                stop_failure(
                    Some("server_error"),
                    "API Error: Connection refused — a firewall or proxy may be blocking it"
                )
            ),
            "agent.failed"
        );
        assert_eq!(
            mapped_event_type(
                None,
                stop_failure(None, "Request timed out after 429 retries")
            ),
            "agent.failed"
        );
        for code in ["rate_limit", "overloaded_error", "Too-Many-Requests", "429"] {
            assert_eq!(
                mapped_event_type(None, stop_failure(Some(code), "")),
                "agent.rate_limited",
                "{code}"
            );
        }
        for code in ["timeout", "request_timed_out"] {
            assert_eq!(
                mapped_event_type(None, stop_failure(Some(code), "")),
                "agent.timeout",
                "{code}"
            );
        }

        // A code that does not say defers to the error's own description, never to the reply.
        let mut unknown = stop_failure(Some("unknown"), "");
        unknown["error_details"] = json!("upstream returned 529 Overloaded");
        assert_eq!(mapped_event_type(None, unknown), "agent.rate_limited");
        let mut request_id = stop_failure(Some("server_error"), "");
        request_id["error_details"] = json!("request req_14290 failed");
        assert_eq!(mapped_event_type(None, request_id), "agent.failed");
    }

    #[test]
    fn writes_isolated_claude_hook_settings() {
        let directory = test_directory("hooks");
        let store = HookEventStore::new(&directory).unwrap();

        let runtime = store.prepare_claude_runtime("terminal-1").unwrap();
        let settings =
            serde_json::from_str::<Value>(&fs::read_to_string(runtime.settings_path).unwrap())
                .unwrap();

        assert!(settings.pointer("/hooks/SessionStart/0").is_some());
        assert!(settings.pointer("/hooks/PermissionRequest/0").is_some());
        assert!(settings.pointer("/hooks/SessionEnd/0").is_some());
        assert!(settings.get("fastMode").is_none());
        for fast in [true, false] {
            let updated = store
                .prepare_claude_runtime_with_speed("terminal-1", Some(fast))
                .unwrap();
            let scoped: Value =
                serde_json::from_str(&fs::read_to_string(updated.settings_path).unwrap()).unwrap();
            assert_eq!(scoped["fastMode"], fast);
            assert_eq!(scoped["hooks"], settings["hooks"]);
        }

        fs::remove_dir_all(directory).unwrap();
    }

    /// macOS reads the subscription allowance from the status line, but never takes the user's own.
    #[cfg(target_os = "macos")]
    #[test]
    fn registers_the_allowance_status_line_unless_the_user_has_one() {
        let directory = test_directory("hooks-status-line");
        let store = HookEventStore::new(&directory).unwrap();

        let runtime = store.prepare_claude_runtime("terminal-1").unwrap();
        let settings =
            serde_json::from_str::<Value>(&fs::read_to_string(runtime.settings_path).unwrap())
                .unwrap();

        match settings.pointer("/statusLine/command").and_then(Value::as_str) {
            Some(command) => {
                assert!(!crate::claude_status::user_has_status_line());
                assert!(command.contains("claude-status --event-file"));
            }
            None => assert!(crate::claude_status::user_has_status_line()),
        }
        fs::remove_dir_all(directory).unwrap();
    }

    /// The argument list a `notify=[…]` override makes Codex run, read back the way Codex reads it.
    fn notify_override_arguments(config: &str) -> Vec<String> {
        #[derive(Deserialize)]
        struct Override {
            notify: Vec<String>,
        }
        toml::from_str::<Override>(config).unwrap().notify
    }

    #[test]
    fn builds_a_codex_notify_override_for_the_terminal() {
        let directory = test_directory("codex-notify");
        let store = HookEventStore::new(&directory).unwrap();

        let config = store.codex_notify_config("terminal-9", &[]).unwrap();
        let arguments = notify_override_arguments(&config);

        assert!(config.starts_with("notify=["));
        assert!(config.contains("'''"));
        assert_eq!(arguments[1], "codex-notify");
        assert!(arguments.contains(&"terminal-9".to_owned()));
        assert!(!arguments.contains(&CODEX_NOTIFY_FORWARD_FLAG.to_owned()));

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn carries_the_users_notify_program_through_the_override_and_back() {
        let directory = test_directory("codex-notify-forward");
        let store = HookEventStore::new(&directory).unwrap();
        let forward_to = vec![
            r"C:\Program Files\Codex Tools\codex-computer-use.exe".to_owned(),
            "turn-ended".to_owned(),
            "--terminal-id".to_owned(),
        ];
        let payload = r#"{"type":"agent-turn-complete","thread-id":"01a09ac5-93b1-7650-9dad-50ae3ec8a998","last-assistant-message":"C:\\Program Files done"}"#;

        let config = store
            .codex_notify_config("terminal-9", &forward_to)
            .unwrap();
        // Codex runs the array and appends the payload; the executable and the subcommand are what
        // `main` consumes before the capture sees the rest.
        let mut arguments = notify_override_arguments(&config);
        arguments.push(payload.into());
        let invocation = CodexNotifyInvocation::parse(&arguments[2..]).unwrap();

        assert_eq!(
            invocation,
            CodexNotifyInvocation {
                event_file: store.event_file.to_string_lossy().into_owned(),
                terminal_id: "terminal-9".into(),
                // An argument of the user's that looks like one of Termexo's own stays theirs.
                forward_to: forward_to.clone(),
                payload: payload.into(),
            }
        );

        // Without a forwarded program the payload is still the last argument.
        let mut arguments =
            notify_override_arguments(&store.codex_notify_config("t", &[]).unwrap());
        arguments.push(payload.into());
        let invocation = CodexNotifyInvocation::parse(&arguments[2..]).unwrap();
        assert!(invocation.forward_to.is_empty());
        assert_eq!(invocation.payload, payload);

        // A program that cannot be written as a TOML literal is dropped, not the launch.
        let unwritable = vec!["C:\\odd'''name.exe".to_owned()];
        let config = store
            .codex_notify_config("terminal-9", &unwritable)
            .unwrap();
        assert!(!notify_override_arguments(&config).contains(&CODEX_NOTIFY_FORWARD_FLAG.to_owned()));

        assert!(matches!(
            CodexNotifyInvocation::parse(&[]),
            Err(HookError::InvalidArguments)
        ));

        fs::remove_dir_all(directory).unwrap();
    }

    /// Runs the forwarding for real: a program in a directory with spaces in its name receives its
    /// own arguments and then the payload, byte for byte.
    #[test]
    fn forwards_a_codex_notification_to_the_users_program() {
        let Some(node) = pinned_node() else {
            eprintln!("跳过 Codex notify 转发测试：未找到仓库固定的 Node，请先安装前端依赖。");
            return;
        };
        let directory = test_directory("codex notify forward");
        fs::create_dir_all(&directory).unwrap();
        let output = directory.join("received payload.json");
        let payload = r#"{"type":"agent-turn-complete","input-messages":["say \"hi\" in C:\\Program Files"]}"#;
        let forward_to = vec![
            node.to_string_lossy().into_owned(),
            "-e".into(),
            "require('fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))"
                .into(),
            output.to_string_lossy().into_owned(),
        ];

        let mut child =
            forward_codex_notification(&forward_to, payload).expect("node should start");
        assert!(child.wait().unwrap().success());
        let received =
            serde_json::from_str::<Vec<String>>(&fs::read_to_string(&output).unwrap()).unwrap();

        assert_eq!(received, vec![payload.to_owned()]);
        assert!(forward_codex_notification(&[], payload).is_none());

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn builds_codex_lifecycle_hook_overrides_and_terminal_environment() {
        let directory = test_directory("codex-hooks");
        let store = HookEventStore::new(&directory).unwrap();

        let configs = store.codex_hook_configs().unwrap();
        let environment = store
            .codex_hook_environment("terminal-11")
            .into_iter()
            .collect::<std::collections::HashMap<_, _>>();

        assert_eq!(configs.len(), CODEX_HOOK_EVENTS.len());
        assert!(configs
            .iter()
            .any(|config| config.starts_with("hooks.PermissionRequest=")));
        assert!(configs
            .iter()
            .any(|config| config.starts_with("hooks.Interrupt=")));
        assert!(configs.iter().all(|config| config.contains("command=")));
        for config in &configs {
            let value: toml::Value = toml::from_str(config).unwrap();
            let event = config
                .split_once('=')
                .unwrap()
                .0
                .strip_prefix("hooks.")
                .unwrap();
            let handler = &value["hooks"][event][0]["hooks"][0];
            assert_eq!(handler["type"].as_str(), Some("command"));
            assert_eq!(handler["timeout"].as_integer(), Some(10));
            assert_eq!(
                handler["command"].as_str().unwrap(),
                codex_hook_command(&std::env::current_exe().unwrap())
            );
        }
        assert_eq!(
            environment
                .get(TERMEXO_CODEX_TERMINAL_ID)
                .map(String::as_str),
            Some("terminal-11")
        );
        assert_eq!(
            environment.get(TERMEXO_CODEX_EVENT_FILE).map(PathBuf::from),
            Some(store.event_file.clone())
        );

        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn codex_hooks_survive_the_npm_shim_and_preserve_hook_stdin() {
        let directory = test_directory("Program Files Termexo's $app & 中文");
        fs::create_dir_all(&directory).unwrap();
        let store = HookEventStore::new(&directory).unwrap();
        let shim = directory.join("codex.cmd");
        fs::write(
            &shim,
            "@echo off\r\n:args\r\nif \"%~1\"==\"\" exit /b 0\r\nif not \"%~1\"==\"-c\" exit /b 2\r\necho %~2\r\nshift\r\nshift\r\ngoto args\r\n",
        )
        .unwrap();
        let configs = store.codex_hook_configs().unwrap();
        let arguments = configs
            .iter()
            .map(|config| format!("-c '{}'", config.replace('\'', "''")))
            .collect::<Vec<_>>()
            .join(" ");
        let launch = format!(
            "& '{}' {arguments}",
            shim.to_string_lossy().replace('\'', "''"),
        );
        let output = hidden_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &launch])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let received = String::from_utf8(output.stdout).unwrap();
        assert_eq!(received.lines().collect::<Vec<_>>(), configs);

        let config = &configs[0];
        let value: toml::Value = toml::from_str(config).unwrap();
        let command = value["hooks"]["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        let mut child = hidden_command("cmd.exe")
            .args(["/D", "/S", "/C", command])
            .envs(store.codex_hook_environment("terminal-large-hook"))
            .env("TERMEXO_CODEX_RUNTIME_REVISION", "7")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let payload = json!({
            "hook_event_name": "SessionStart",
            "session_id": "test-session",
            "tool_response": "中文\nquoted 'text' & $variables".repeat(20000),
        });
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({})
        );
        let mut stored: StoredHookEvent =
            serde_json::from_str(fs::read_to_string(&store.event_file).unwrap().trim()).unwrap();
        let revision = stored
            .payload
            .as_object_mut()
            .unwrap()
            .remove("runtime_revision");
        assert_eq!(revision, Some(json!(7)));
        assert_eq!(stored.payload, payload);
        assert_eq!(stored.agent_type.as_deref(), Some("codex"));
        assert_eq!(stored.terminal_id, "terminal-large-hook");
        assert!(!command.contains("powershell"));

        // Codex can invoke the same hook from a PowerShell session. In particular, a bare
        // data: URL in a command is split at ';' by PowerShell before Node sees it.
        let mut powershell = hidden_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", command])
            .envs(store.codex_hook_environment("terminal-powershell-hook"))
            .env_remove("TERMEXO_CODEX_RUNTIME_REVISION")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        powershell
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .unwrap();
        let output = powershell.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({})
        );
        let events = fs::read_to_string(&store.event_file).unwrap();
        let stored: StoredHookEvent = serde_json::from_str(events.lines().last().unwrap()).unwrap();
        assert_eq!(stored.terminal_id, "terminal-powershell-hook");
        assert_eq!(stored.payload, payload);

        let output = hidden_command("cmd.exe")
            .args(["/D", "/S", "/C", command])
            .envs(store.codex_hook_environment("terminal-large-hook"))
            .env(
                TERMEXO_CODEX_HOOK_MODULE,
                "file:///missing/termexo-codex-hook.mjs",
            )
            .output()
            .unwrap();
        assert!(
            !output.status.success(),
            "missing hook module must report failure"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn writes_an_isolated_opencode_plugin_and_merges_inline_config() {
        let directory = test_directory("opencode-plugin");
        let store = HookEventStore::new(&directory).unwrap();

        let runtime = store
            .prepare_opencode_runtime(
                "terminal-open",
                Some("ses_open"),
                Some(r#"{"theme":"system","plugin":["existing-plugin"]}"#),
                1,
            )
            .unwrap();
        let config = serde_json::from_str::<Value>(&runtime.config_content).unwrap();
        let plugins = config["plugin"].as_array().unwrap();
        let generated_url = plugins.last().and_then(Value::as_str).unwrap();
        let generated_path = Url::parse(generated_url).unwrap().to_file_path().unwrap();
        let plugin = fs::read_to_string(generated_path).unwrap();

        assert_eq!(config["theme"], "system");
        assert_eq!(plugins[0], "existing-plugin");
        assert!(plugin.contains("terminal-open"));
        assert!(plugin.contains("ses_open"));
        assert!(plugin.contains("permission.asked"));
        assert!(plugin.contains("question.asked"));
        assert!(plugin.contains("message.part.updated"));
        assert!(!plugin.contains("__EVENT_FILE__"));

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn writes_an_opencode_v2_plugin_directory_with_the_v2_config_key() {
        let directory = test_directory("opencode-v2-plugin");
        let store = HookEventStore::new(&directory).unwrap();
        let runtime = store
            .prepare_opencode_runtime(
                "terminal-v2",
                None,
                Some(r#"{"theme":"system","plugins":["existing-plugin"]}"#),
                2,
            )
            .unwrap();
        let config: Value = serde_json::from_str(&runtime.config_content).unwrap();
        let plugins = config["plugins"].as_array().unwrap();
        let plugin_url = plugins.last().and_then(Value::as_str).unwrap();
        let plugin_directory = Url::parse(plugin_url).unwrap().to_file_path().unwrap();
        assert!(plugin_directory.is_dir());
        assert_eq!(config["theme"], "system");
        assert_eq!(plugins[0], "existing-plugin");
        assert_eq!(config.get("plugin"), None);
        assert_eq!(
            serde_json::from_slice::<Value>(
                &fs::read(plugin_directory.join("package.json")).unwrap()
            )
            .unwrap()["main"],
            "index.js"
        );
        let plugin = fs::read_to_string(plugin_directory.join("index.js")).unwrap();
        assert!(plugin.contains("termexo.status"));
        assert!(plugin.contains("ctx.event.subscribe"));
        assert!(!plugin.contains("__EVENT_FILE__"));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn writes_grok_hooks_without_replacing_an_unrelated_file() {
        let directory = test_directory("grok-hooks");
        let hooks = directory.join("hooks");
        let executable = directory.join("termexo.exe");
        write_grok_hook_config(&hooks, &executable).unwrap();
        let path = hooks.join("termexo-status.json");
        let config: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        for event in [
            "SessionStart",
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "Stop",
            "StopFailure",
            "StopCancelled",
            "SessionEnd",
            "Notification",
        ] {
            assert!(config["hooks"][event].is_array(), "{event}");
        }
        assert!(config["hooks"]["Stop"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .contains("grok-hook"));
        fs::write(&path, "user hook").unwrap();
        assert!(matches!(
            write_grok_hook_config(&hooks, &executable),
            Err(HookError::GrokHookPathOccupied(_))
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), "user hook");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn grok_reports_main_mode_from_either_spelling_and_only_uses_the_host_revision() {
        for mode in [
            "default",
            "auto",
            "ask",
            "always-approve",
            "bypassPermissions",
        ] {
            let incoming = json!({
                "hookEventName":"PreToolUse", "sessionId":"session", "permissionMode":mode,
                "permission_mode":"plan", "runtime_revision":777, "toolInput":{"command":"private"},
                "prompt":"private"
            });
            let sanitized = grok_hook_payload(&incoming, Some(6));
            assert!(!sanitized.to_string().contains("private"));
            let event = map_hook_event(stored_event(Some("grok"), sanitized));
            assert_eq!(event.event_type, "tool.started");
            assert_eq!(event.detail["permission_mode"], mode);
            assert_eq!(event.detail["runtime_revision"], 6);
            let unbound = grok_hook_payload(&incoming, None);
            assert!(unbound.get("permission_mode").is_none());
            assert!(unbound.get("runtime_revision").is_none());
        }
        let mut main = json!({"hook_event_name":"UserPromptSubmit", "permission_mode":"plan"});
        assert_eq!(grok_hook_payload(&main, Some(1))["permission_mode"], "plan");
        for key in ["agentId", "subagentType", "subagent_id", "subagent_type"] {
            let mut child = main.clone();
            child[key] = "explore".into();
            assert!(grok_hook_payload(&child, Some(1))
                .get("permission_mode")
                .is_none());
        }
        main["permission_mode"] = "unrecognized".into();
        assert!(grok_hook_payload(&main, Some(1))
            .get("permission_mode")
            .is_none());
    }

    #[test]
    fn maps_grok_lifecycle_to_terminal_states() {
        for (hook, extra, expected) in [
            ("SessionStart", json!({}), "session.ready"),
            ("UserPromptSubmit", json!({}), "agent.thinking"),
            ("PreToolUse", json!({}), "tool.started"),
            ("PostToolUse", json!({}), "tool.completed"),
            ("Stop", json!({"reason":"end_turn"}), "task.completed"),
            ("Stop", json!({"reason":"shutdown"}), "agent.notification"),
            (
                "StopFailure",
                json!({"error":"rate_limit"}),
                "agent.rate_limited",
            ),
            ("StopCancelled", json!({}), "agent.interrupted"),
            ("SessionEnd", json!({}), "session.ended"),
            (
                "Notification",
                json!({"notificationType":"idle_prompt"}),
                "agent.idle",
            ),
            (
                "Notification",
                json!({"notificationType":"permission_prompt"}),
                "approval.required",
            ),
        ] {
            let mut payload = json!({"hook_event_name": hook, "sessionId": "grok-session"});
            payload
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let event = map_hook_event(stored_event(Some("grok"), payload));
            assert_eq!(event.event_type, expected, "{hook}");
            assert_eq!(event.native_session_id.as_deref(), Some("grok-session"));
        }
        let child = map_hook_event(stored_event(
            Some("grok"),
            json!({
                "hook_event_name": "StopCancelled",
                "sessionId": "grok-session",
                "subagentType": "explore"
            }),
        ));
        assert_eq!(child.event_type, "agent.notification");
    }

    #[test]
    fn maps_normalized_opencode_events_and_session_ids() {
        let event = map_hook_event(StoredHookEvent {
            event_key: "event-opencode-approval".into(),
            agent_type: Some("opencode".into()),
            terminal_id: "terminal-open".into(),
            received_at: 10,
            payload: json!({
                "event_type": "approval.required",
                "native_session_id": "ses_open",
                "detail": {
                    "source": "permission.asked",
                    "title": "执行命令"
                }
            }),
        });

        assert_eq!(event.agent_type, "opencode");
        assert_eq!(event.event_type, "approval.required");
        assert_eq!(event.native_session_id.as_deref(), Some("ses_open"));
        assert_eq!(event.detail["source"], "permission.asked");
    }

    /// A status update in the shape agy 1.2.2 pipes to the status script.
    fn antigravity_status(state: &str, conversation_id: &str, pending: bool) -> Value {
        let mut payload = json!({
            "agent_state": state,
            "context_window": { "context_window_size": 1048576, "used_percentage": 0 },
            "conversation_id": conversation_id,
            "model": { "display_name": "Gemini 3.8 Flash (Low)", "id": "Gemini 3.8 Flash (Low)" },
            "product": "antigravity",
            "session_id": conversation_id,
            "version": "1.2.2"
        });
        if pending {
            payload["tool_confirmation_pending"] = json!(true);
        }
        payload
    }

    #[test]
    fn maps_antigravity_startup_and_unknown_states_without_completing_anything() {
        for state in ["authenticating", "initializing"] {
            let event = map_hook_event(stored_event(
                Some("antigravity"),
                antigravity_status(state, "", false),
            ));
            assert_eq!(event.event_type, "session.starting", "{state}");
            // An empty id is no conversation, and must not replace the one the terminal knows.
            assert_eq!(event.native_session_id, None, "{state}");
        }

        let unknown = map_hook_event(stored_event(
            Some("antigravity"),
            antigravity_status("summarizing", "6a8bf1a3-120b-47df-8fd6-1e470eb4192e", false),
        ));
        assert_eq!(unknown.event_type, "agent.event");
        assert_eq!(
            unknown.native_session_id.as_deref(),
            Some("6a8bf1a3-120b-47df-8fd6-1e470eb4192e")
        );

        // An `idle` the status CLI did not mark as ending a turn is the agent reaching its prompt.
        assert_eq!(
            mapped_event_type(Some("antigravity"), antigravity_status("idle", "", false)),
            "session.ready"
        );
    }

    #[test]
    fn records_each_antigravity_status_once_and_completes_only_a_turn_that_worked() {
        let directory = test_directory("antigravity-status");
        let store = HookEventStore::new(&directory).unwrap();
        let event_file = store.event_file.to_string_lossy().into_owned();
        let conversation = "6a8bf1a3-120b-47df-8fd6-1e470eb4192e";
        let report = |state: &str, conversation_id: &str, pending: bool| {
            record_antigravity_status(
                &event_file,
                "terminal-agy".into(),
                antigravity_status(state, conversation_id, pending),
            )
            .unwrap();
        };
        let mapped_types = || {
            store
                .read_new_events()
                .unwrap()
                .into_iter()
                .map(|event| event.event_type)
                .collect::<Vec<_>>()
        };

        // The approval run as agy reported it, with the repeats it sends every ~300 ms while it
        // streams.
        report("authenticating", "", false);
        report("idle", "", false);
        report("idle", "", false);
        report("working", conversation, false);
        report("working", conversation, false);
        report("working", conversation, false);
        report("tool_use", conversation, true);
        report("tool_use", conversation, true);
        report("working", conversation, false);
        report("idle", conversation, false);
        report("idle", conversation, false);
        assert_eq!(
            mapped_types(),
            [
                "session.starting",
                "session.ready",
                "tool.started",
                "approval.required",
                "tool.started",
                "task.completed",
            ]
        );

        // Idle again with nothing done since the last idle is not a second completion.
        report("idle", "", false);
        assert_eq!(mapped_types(), ["session.ready"]);

        // A relaunch after a run that ended mid-turn starts from nothing.
        report("working", conversation, false);
        report("authenticating", "", false);
        report("idle", "", false);
        assert_eq!(
            mapped_types(),
            ["tool.started", "session.starting", "session.ready"]
        );

        // Declining the approval drops agy straight back to its prompt: interrupted, not finished.
        report("working", conversation, false);
        report("tool_use", conversation, true);
        report("idle", conversation, false);
        assert_eq!(
            mapped_types(),
            ["tool.started", "approval.required", "agent.interrupted"]
        );

        // Memory that cannot be read only costs a repeated event, never the event itself.
        let memory = antigravity_status_memory_file(&event_file, "terminal-agy");
        assert_eq!(memory.parent(), store.event_file.parent());
        fs::write(&memory, b"{ not json").unwrap();
        report("idle", "", false);
        assert_eq!(mapped_types(), ["session.ready"]);

        // Clearing memory on relaunch lets a resumed conversation report ready again even when it
        // opens directly into the same idle state it ended on.
        report("idle", conversation, false);
        assert_eq!(mapped_types(), ["session.ready"]);
        store.reset_antigravity_status_memory("terminal-agy");
        report("idle", conversation, false);
        assert_eq!(mapped_types(), ["session.ready"]);

        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn keeps_the_antigravity_memory_file_inside_the_spool_directory() {
        let memory =
            antigravity_status_memory_file(r"C:\Termexo\claude-hook-events.jsonl", r"..\x:y");

        assert_eq!(
            memory,
            Path::new(r"C:\Termexo").join("antigravity-status-___x_y.json")
        );
    }

    #[test]
    fn records_a_codex_thread_completion_without_completing_the_task() {
        let stored = StoredHookEvent {
            event_key: "event-codex-complete".into(),
            agent_type: Some("codex".into()),
            terminal_id: "terminal-codex".into(),
            received_at: 10,
            payload: json!({
                "type": "agent-turn-complete",
                "thread-id": "thread-1",
                "turn-id": "turn-1"
            }),
        };

        let event = map_hook_event(stored);

        assert_eq!(event.agent_type, "codex");
        // A finished thread is not a finished task: the CLI reports one for its own catch-up
        // recap and for side conversations, neither of which the user is waiting on.
        assert_eq!(event.event_type, "agent.notification");
        // Nor is that thread a session the CLI can be resumed into.
        assert_eq!(event.native_session_id, None);
    }

    #[test]
    fn maps_the_codex_stop_hook_to_a_completed_agent_event() {
        let stored = StoredHookEvent {
            event_key: "event-codex-stop-status".into(),
            agent_type: Some("codex".into()),
            terminal_id: "terminal-codex".into(),
            received_at: 12,
            payload: json!({
                "hook_event_name": "Stop",
                "session_id": "01a08a3d-48f6-7b02-b701-b99a1b89e5dc"
            }),
        };

        let event = map_hook_event(stored);

        assert_eq!(event.event_type, "task.completed");
    }

    #[test]
    fn takes_the_codex_session_from_a_hook_event_rather_than_the_thread_of_a_turn() {
        let stored = StoredHookEvent {
            event_key: "event-codex-stop".into(),
            agent_type: Some("codex".into()),
            terminal_id: "terminal-codex".into(),
            received_at: 11,
            payload: json!({
                "hook_event_name": "Stop",
                "session_id": "01a08a3d-48f6-7b02-b701-b99a1b89e5dc"
            }),
        };

        let event = map_hook_event(stored);

        assert_eq!(
            event.native_session_id.as_deref(),
            Some("01a08a3d-48f6-7b02-b701-b99a1b89e5dc")
        );
    }

    #[test]
    fn maps_codex_lifecycle_hooks_to_terminal_events() {
        let cases = [
            ("SessionStart", "session.ready"),
            ("UserPromptSubmit", "agent.thinking"),
            ("PreToolUse", "tool.started"),
            ("PermissionRequest", "approval.required"),
            ("PostToolUse", "tool.completed"),
            ("PreCompact", "agent.thinking"),
            ("PostCompact", "agent.thinking"),
            ("SubagentStart", "agent.thinking"),
            ("SubagentStop", "agent.thinking"),
            ("Stop", "task.completed"),
            ("Interrupt", "agent.interrupted"),
            ("SessionEnd", "session.ended"),
        ];
        // Every hook Termexo registers has a mapping of its own rather than the fallback.
        assert_eq!(cases.len(), CODEX_HOOK_EVENTS.len());

        for (hook_name, expected_event_type) in cases {
            let event = map_hook_event(StoredHookEvent {
                event_key: format!("event-{hook_name}"),
                agent_type: Some("codex".into()),
                terminal_id: "terminal-codex".into(),
                received_at: 10,
                payload: json!({
                    "hook_event_name": hook_name,
                    "session_id": "session-codex"
                }),
            });

            assert_eq!(event.event_type, expected_event_type, "{hook_name}");
            assert_eq!(event.native_session_id.as_deref(), Some("session-codex"));
        }
    }

    #[test]
    fn maps_failed_codex_tools_to_failure_events() {
        let event = map_hook_event(StoredHookEvent {
            event_key: "event-tool-failed".into(),
            agent_type: Some("codex".into()),
            terminal_id: "terminal-codex".into(),
            received_at: 10,
            payload: json!({
                "hook_event_name": "PostToolUse",
                "session_id": "session-codex",
                "tool_response": { "success": false }
            }),
        });

        assert_eq!(event.event_type, "tool.failed");
    }

    #[test]
    fn model_updates_only_describe_the_main_session() {
        for agent in [None, Some("codex")] {
            let mut payload = json!({
                "hook_event_name": "PreToolUse",
                "model": "selected",
                "runtime_revision": 3,
                "effort": "high",
                "tool_input": {"effort": "low"}
            });
            let main = map_hook_event(stored_event(agent, payload.clone()));
            assert_eq!(main.detail["model"], "selected");
            assert_eq!(main.detail["effort"], "high");
            assert!(main.detail.get("tool_input").is_none());
            payload["agent_id"] = "child".into();
            let child = map_hook_event(stored_event(agent, payload));
            assert!(child.detail.get("model").is_none());
            assert!(child.detail.get("effort").is_none());
            assert_eq!(child.detail["runtime_revision"], 3);
        }
        for extra in [
            json!({"hook_event_name": "SubagentStop"}),
            json!({"subagent_type": "research"}),
            json!({"type": "agent-turn-complete"}),
        ] {
            let mut payload = json!({"model": "other", "reasoning_effort": "high"});
            payload
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let detail = compact_detail(&payload);
            assert!(detail.get("model").is_none());
            assert!(detail.get("effort").is_none());
        }
        assert_eq!(
            compact_detail(&json!({"model_reasoning_effort":"ultra"}))["effort"],
            "ultra"
        );
        assert!(compact_detail(&json!({"effort":"free text"}))
            .get("effort")
            .is_none());
    }

    #[test]
    fn keeps_only_the_fields_the_ui_reads_and_cuts_long_values() {
        let long_error = "x".repeat(DETAIL_VALUE_LIMIT + 100);
        let detail = compact_detail(&json!({
            "hook_event_name": "PostToolUse",
            "tool_name": "Bash",
            "tool_input": { "command": "the whole command line" },
            "tool_response": "megabytes of output",
            "cwd": "C:/somewhere",
            "error_details": long_error,
        }));

        assert_eq!(detail["tool_name"], "Bash");
        assert_eq!(detail["hook_event_name"], "PostToolUse");
        // The bulk of a hook payload is what the tool was given and what it produced; neither is
        // ever displayed, and together they made an event 6 KB on average.
        assert!(detail.get("tool_input").is_none());
        assert!(detail.get("tool_response").is_none());
        assert!(detail.get("cwd").is_none());
        let cut = detail["error_details"].as_str().unwrap();
        assert!(cut.ends_with('…'), "{cut}");
        assert!(cut.len() < DETAIL_VALUE_LIMIT + '…'.len_utf8() + 1);
    }

    #[test]
    fn remembers_the_read_position_across_restarts() {
        let directory = test_directory("cursor-persist");
        let store = HookEventStore::new(&directory).unwrap();
        let event_file = store.event_file.to_string_lossy().into_owned();
        append_stored_event(
            &event_file,
            "terminal-1".into(),
            "claude",
            json!({ "hook_event_name": "SessionStart" }),
        )
        .unwrap();
        assert_eq!(store.read_new_events().unwrap().len(), 1);

        // A fresh store is a restart: it carries on from where the last one stopped rather than
        // parsing the whole spool again from byte zero.
        let restarted = HookEventStore::new(&directory).unwrap();
        assert!(restarted.read_new_events().unwrap().is_empty());
        append_stored_event(
            &event_file,
            "terminal-1".into(),
            "claude",
            json!({ "hook_event_name": "Stop" }),
        )
        .unwrap();
        let events = restarted.read_new_events().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "task.completed");
    }

    #[test]
    fn compacts_a_drained_spool_once_and_leaves_a_small_one_alone() {
        let directory = test_directory("spool-compact");
        let store = HookEventStore::new(&directory).unwrap();
        let event_file = store.event_file.to_string_lossy().into_owned();
        append_stored_event(
            &event_file,
            "terminal-1".into(),
            "claude",
            json!({ "hook_event_name": "SessionStart" }),
        )
        .unwrap();
        store.read_new_events().unwrap();

        // Drained, but small: not worth touching.
        store.compact_spool_once().unwrap();
        assert!(fs::metadata(&store.event_file).unwrap().len() > 0);

        // Drained and past the threshold: truncated, with the cursor back at the start so the
        // next hook's event is the first thing read.
        let store = HookEventStore::new(&directory).unwrap();
        let padding = "p".repeat(SPOOL_COMPACT_THRESHOLD_BYTES as usize);
        append_stored_event(
            &event_file,
            "terminal-1".into(),
            "claude",
            json!({ "hook_event_name": "Stop", "message": padding }),
        )
        .unwrap();
        store.read_new_events().unwrap();
        store.compact_spool_once().unwrap();
        assert_eq!(fs::metadata(&store.event_file).unwrap().len(), 0);
        assert_eq!(*store.cursor.lock().unwrap(), 0);

        append_stored_event(
            &event_file,
            "terminal-1".into(),
            "claude",
            json!({ "hook_event_name": "SessionStart" }),
        )
        .unwrap();
        assert_eq!(store.read_new_events().unwrap().len(), 1);
        // The one chance per process is spent: a later drain never truncates again.
        store.compact_spool_once().unwrap();
        assert!(fs::metadata(&store.event_file).unwrap().len() > 0);
    }

    #[test]
    fn waits_for_a_complete_hook_event_before_advancing_the_cursor() {
        let directory = test_directory("partial-hook");
        let store = HookEventStore::new(&directory).unwrap();
        let stored = StoredHookEvent {
            event_key: "event-partial".into(),
            agent_type: None,
            terminal_id: "terminal-1".into(),
            received_at: 10,
            payload: json!({
                "hook_event_name": "SessionStart",
                "session_id": "session-1"
            }),
        };
        let serialized = serde_json::to_vec(&stored).unwrap();
        let split = serialized.len() / 2;
        fs::write(&store.event_file, &serialized[..split]).unwrap();

        assert!(store.read_new_events().unwrap().is_empty());

        let mut file = OpenOptions::new()
            .append(true)
            .open(&store.event_file)
            .unwrap();
        file.write_all(&serialized[split..]).unwrap();
        file.write_all(b"\n").unwrap();
        drop(file);

        let events = store.read_new_events().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_key, "event-partial");
        assert_eq!(events[0].native_session_id.as_deref(), Some("session-1"));
        assert!(store.read_new_events().unwrap().is_empty());

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn antigravity_runtime_settings_merges_user_status_line_and_sets_environment() {
        let directory = std::env::temp_dir().join(format!(
            "termexo-agy-runtime-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        let store = HookEventStore::new(&directory).unwrap();
        let user_status = json!({
            "type": "command",
            "command": "my-status-script --json",
            "padding": 1,
            "stack_with_default": true
        });
        let runtime = store
            .prepare_antigravity_runtime_with(
                "term-42",
                Path::new(r"C:\Termexo\termexo.exe"),
                Some(&user_status),
                None,
            )
            .unwrap();

        assert!(store.is_termexo_antigravity_settings_path(&runtime.settings_path));
        assert!(!store.is_termexo_antigravity_settings_path("/tmp/user.settings.json"));
        assert_eq!(
            runtime.user_status_command.as_deref(),
            Some("my-status-script --json")
        );
        assert!(!runtime.suppress_output);

        let written: Value =
            serde_json::from_str(&fs::read_to_string(&runtime.settings_path).unwrap()).unwrap();
        assert_eq!(
            written["statusLine"]["padding"].as_u64(),
            Some(1)
        );
        assert_eq!(
            written["statusLine"]["stack_with_default"].as_bool(),
            Some(true)
        );
        assert!(written["statusLine"]["command"]
            .as_str()
            .unwrap()
            .contains("agy-status"));

        let mut env_map = store.antigravity_environment("term-42");
        HookEventStore::apply_antigravity_status_environment(&mut env_map, &runtime);
        assert_eq!(
            env_map
                .get(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND)
                .map(String::as_str),
            Some("my-status-script --json")
        );
        assert!(!env_map.contains_key(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS));

        // When no custom statusLine is configured, suppress_output replaces the user command.
        let default_runtime = store
            .prepare_antigravity_runtime_with(
                "term-42",
                Path::new(r"C:\Termexo\termexo.exe"),
                None,
                None,
            )
            .unwrap();
        HookEventStore::apply_antigravity_status_environment(&mut env_map, &default_runtime);
        assert!(!env_map.contains_key(TERMEXO_ANTIGRAVITY_USER_STATUS_COMMAND));
        assert_eq!(
            env_map
                .get(TERMEXO_ANTIGRAVITY_STATUS_SUPPRESS)
                .map(String::as_str),
            Some("1")
        );

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn render_antigravity_status_output_forwards_user_command_and_honors_suppress() {
        let payload = json!({
            "model": { "display_name": "Gemini 4 Neon (High)" },
            "agent_state": "working"
        });
        let raw_input = serde_json::to_string(&payload).unwrap();

        // Suppressed mode emits nothing so agy's native built-in status line renders untouched.
        assert!(render_antigravity_status_output(&raw_input, &payload, None, true).is_empty());

        // Legacy / unsuppressed mode falls back to Termexo's compact status line.
        let fallback = String::from_utf8(render_antigravity_status_output(
            &raw_input, &payload, None, false,
        ))
        .unwrap();
        assert_eq!(fallback.trim(), "Gemini 4 Neon (High) · working");

        // User statusLine command receives stdin JSON and its stdout is returned verbatim.
        #[cfg(windows)]
        let echo_command = "findstr \"agent_state\"";
        #[cfg(not(windows))]
        let echo_command = "cat";
        let forwarded = String::from_utf8(render_antigravity_status_output(
            &raw_input,
            &payload,
            Some(echo_command),
            false,
        ))
        .unwrap();
        assert!(
            forwarded.contains("\"agent_state\":\"working\""),
            "expected forwarded stdout to contain stdin JSON, got: {forwarded:?}"
        );
    }

    /// The scratch directory a manual hook-lab run works in, and the terminal id it reports as.
    const HOOK_LAB_DIRECTORY_ENV: &str = "TERMEXO_HOOK_LAB";
    const HOOK_LAB_EXECUTABLE_ENV: &str = "TERMEXO_HOOK_EXE";
    const HOOK_LAB_TERMINAL_ID: &str = "hook-lab-terminal";

    /// Manual verification aid rather than a regression test: writes the hook wiring a terminal
    /// launch gets, pointed at a scratch spool, so a real CLI can be driven against it outside the
    /// app. The generated commands name this test binary, so they are retargeted at the
    /// `termexo.exe` given in `TERMEXO_HOOK_EXE`.
    #[test]
    #[ignore = "manual hook lab; needs TERMEXO_HOOK_LAB and TERMEXO_HOOK_EXE"]
    fn hook_lab_writes_launch_wiring() {
        let directory = PathBuf::from(env::var(HOOK_LAB_DIRECTORY_ENV).expect("TERMEXO_HOOK_LAB"));
        let executable = env::var(HOOK_LAB_EXECUTABLE_ENV).expect("TERMEXO_HOOK_EXE");
        let store = HookEventStore::new(&directory).unwrap();
        let current = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let retarget = |text: &str| {
            text.replace(
                &current.replace('\\', "\\\\"),
                &executable.replace('\\', "\\\\"),
            )
            .replace(&current, &executable)
        };

        let claude = store.prepare_claude_runtime(HOOK_LAB_TERMINAL_ID).unwrap();
        let settings = fs::read_to_string(&claude.settings_path).unwrap();
        fs::write(&claude.settings_path, retarget(&settings)).unwrap();
        let opencode = store
            .prepare_opencode_runtime(HOOK_LAB_TERMINAL_ID, None, None, 1)
            .unwrap();

        // Forwarding to the notify program the lab's Codex home configures, as a launch would.
        let codex_notify = store
            .codex_notify_config(
                HOOK_LAB_TERMINAL_ID,
                &crate::agent::CodexCliAdapter::new().configured_notify_command(),
            )
            .unwrap();

        let wiring = json!({
            "terminalId": HOOK_LAB_TERMINAL_ID,
            "eventFile": store.event_file,
            "claudeSettings": claude.settings_path,
            "codexNotifyOverride": retarget(&codex_notify),
            "codexHookOverrides": HookEventStore::codex_hook_configs_for_executable(Path::new(&executable))
                .unwrap()
                .iter()
                .map(|value| retarget(value))
                .collect::<Vec<_>>(),
            "codexEnvironment": store.codex_hook_environment(HOOK_LAB_TERMINAL_ID).into_iter().collect::<HashMap<_, _>>(),
            "openCodeConfigContent": opencode.config_content,
            "antigravityEnvironment": store.antigravity_environment(HOOK_LAB_TERMINAL_ID),
        });
        fs::write(
            directory.join("wiring.json"),
            serde_json::to_vec_pretty(&wiring).unwrap(),
        )
        .unwrap();
    }

    /// Manual verification aid: maps a scratch spool through the same reader the app uses and
    /// writes the resulting agent events next to it. The cursor is dropped before and after, so
    /// the same capture can be replayed as often as needed.
    #[test]
    #[ignore = "manual hook lab; needs TERMEXO_HOOK_LAB"]
    fn hook_lab_replays_a_spool() {
        let directory = PathBuf::from(env::var(HOOK_LAB_DIRECTORY_ENV).expect("TERMEXO_HOOK_LAB"));
        let cursor = directory.join("claude-hook-events.cursor");
        let _ = fs::remove_file(&cursor);
        let events = HookEventStore::new(&directory)
            .unwrap()
            .read_new_events()
            .unwrap();
        fs::write(
            directory.join("mapped-events.json"),
            serde_json::to_vec_pretty(&events).unwrap(),
        )
        .unwrap();
        let _ = fs::remove_file(&cursor);
    }
}
