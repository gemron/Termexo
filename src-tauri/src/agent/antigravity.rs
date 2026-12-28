use super::cli::command_paths;
use crate::platform::{paths_equal, shell_invoke, shell_quote};
use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use thiserror::Error;

use super::{AgentAdapter, AgentInstallation, AgentLaunchSpec, AgentSession};
use crate::process::{hidden_command, run_with_timeout};

pub(crate) const AUTO_CONFIRM_FLAG: &str = "--dangerously-skip-permissions";
pub(crate) const AUTO_MODE_FLAG: &str = "--mode accept-edits";
const AGENT_TYPE: &str = "antigravity";
const SESSION_STATUS: &str = "HISTORICAL";
const ANTIGRAVITY_PATH_ENV: &str = "TERMEXO_ANTIGRAVITY_PATH";

/// The installer registers the binary here and does not put it on PATH by default, so a lookup
/// that only searched PATH would report a working installation as missing.
const INSTALL_SUBDIRECTORY: &[&str] = &["agy", "bin"];

/// The CLI rewrites its own binary in the background, which a control plane should not have
/// happening underneath a running terminal.
const DISABLE_AUTO_UPDATE_ENV: &str = "AGY_CLI_DISABLE_AUTO_UPDATE";

const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
/// Listing models reaches the service, so it is given longer than a local version check.
const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(45);
const SETTINGS_FLAG: &str = "--settings";
const INTERACTIVE_PROMPT_FLAG: &str = "--prompt-interactive";

/// Cached `--settings` capability probes keyed by executable path and last-modified time,
/// so upgrading `agy` in place automatically refreshes capability detection.
static SETTINGS_FLAG_CACHE: OnceLock<Mutex<HashMap<(PathBuf, Option<SystemTime>), bool>>> =
    OnceLock::new();

/// Conversations are summarised in one database beside the transcripts.
///
/// Reading it directly rather than driving the CLI keeps listing fast and works while signed out:
/// the only command that lists conversations is the interactive session picker.
const SUMMARY_DATABASE: &str = "conversation_summaries.db";

#[derive(Debug, Error)]
pub enum AntigravityError {
    #[error("未检测到 Antigravity CLI（agy），请先安装后重试。")]
    NotInstalled,
    #[error("Antigravity CLI 执行失败：{0}")]
    CommandFailed(String),
    #[error("读取 Antigravity 会话失败：{0}")]
    SessionRead(String),
}

/// One Antigravity allowance window.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct AntigravityUsageBucket {
    #[serde(default)]
    pub name: String,
    /// How much of the window is left, from 0 to 1.
    #[serde(default)]
    pub remaining_fraction: Option<f64>,
    #[serde(default)]
    pub reset_time: Option<String>,
}

/// Models that share one allowance.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct AntigravityUsageGroup {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub buckets: Vec<AntigravityUsageBucket>,
}

/// The allowance groups reported by the Antigravity HTTP endpoint.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct AntigravityUsage {
    #[serde(default)]
    pub groups: Vec<AntigravityUsageGroup>,
}

/// One model the CLI offers, as `agy models` reports it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityModel {
    /// The value `--model` accepts.
    pub slug: String,
    /// The name shown in the CLI, which is also what its own settings file records.
    pub display_name: String,
}

#[derive(Default)]
pub struct AntigravityAdapter {
    executable_override: Option<PathBuf>,
    /// Overridden in tests so the summary database can be pointed at a fixture.
    data_directory_override: Option<PathBuf>,
}

impl AntigravityAdapter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Locate the installed binary without running it. The quota HTTP client only needs its
    /// bundled desktop OAuth metadata when a saved access token expires.
    pub(crate) fn executable_path(&self) -> Option<PathBuf> {
        self.find_executable()
    }

    #[cfg(test)]
    fn with_data_directory(directory: PathBuf) -> Self {
        Self {
            executable_override: None,
            data_directory_override: Some(directory),
        }
    }

    fn find_executable(&self) -> Option<PathBuf> {
        if let Some(executable) = self.executable_override.as_ref() {
            return crate::platform::is_executable_file(executable).then(|| executable.clone());
        }

        let mut candidates = Vec::new();
        if let Some(configured) = env::var_os(ANTIGRAVITY_PATH_ENV) {
            candidates.push(PathBuf::from(configured));
        }

        #[cfg(windows)]
        {
            if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
                let mut path = PathBuf::from(local_app_data);
                path.extend(INSTALL_SUBDIRECTORY);
                candidates.push(path.join("agy.exe"));
            }
            candidates.extend(command_paths("agy.exe"));
            candidates.extend(command_paths("agy.cmd"));
        }

        #[cfg(not(windows))]
        {
            if let Some(home) = env::var_os("HOME") {
                let mut path = PathBuf::from(home).join(".local");
                path.extend(INSTALL_SUBDIRECTORY);
                candidates.push(path.join("agy"));
            }
            candidates.extend(command_paths("agy"));
        }

        candidates
            .into_iter()
            .find(|path| crate::platform::is_executable_file(path))
    }

    /// The directory holding the CLI's own state, which is where conversations are summarised.
    fn data_directory(&self) -> Option<PathBuf> {
        if let Some(directory) = self.data_directory_override.as_ref() {
            return Some(directory.clone());
        }
        let home = crate::platform::home_dir()?;
        Some(PathBuf::from(home).join(".gemini").join("antigravity-cli"))
    }

    fn run(&self, arguments: &[&str], timeout: Duration) -> Result<Output, AntigravityError> {
        let executable = self
            .find_executable()
            .ok_or(AntigravityError::NotInstalled)?;
        let mut command = hidden_command(&executable);
        command.args(arguments);
        // Keeping the updater out of a control plane's terminals: it rewrites the binary in the
        // background, and a launch that raced it would be starting a file being replaced.
        command.env(DISABLE_AUTO_UPDATE_ENV, "true");
        run_with_timeout(&mut command, timeout)
            .map_err(|error| AntigravityError::CommandFailed(error.to_string()))
    }

    fn read_version(&self) -> Option<String> {
        let output = self.run(&["--version"], VERSION_TIMEOUT).ok()?;
        if !output.status.success() {
            return None;
        }
        let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        (!version.is_empty()).then_some(version)
    }

    /// The models this installation offers, newest first as the CLI orders them.
    ///
    /// Each line is `slug<tab>Display Name`; the progress line the CLI prints goes to stderr and
    /// so never reaches this.
    pub fn list_models(&self) -> Result<Vec<AntigravityModel>, AntigravityError> {
        let output = self.run(&["models"], MODEL_LIST_TIMEOUT)?;
        if !output.status.success() {
            return Err(AntigravityError::CommandFailed(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ));
        }
        Ok(parse_models(&String::from_utf8_lossy(&output.stdout)))
    }

    /// Probes whether the installed `agy` binary accepts `--settings` for per-session overrides.
    pub fn supports_settings_flag(&self) -> bool {
        let Some(executable) = self.find_executable() else {
            return false;
        };
        let modified = executable.metadata().and_then(|meta| meta.modified()).ok();
        let cache_key = (executable.clone(), modified);
        let cache = SETTINGS_FLAG_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(guard) = cache.lock() {
            if let Some(&supported) = guard.get(&cache_key) {
                return supported;
            }
        }
        let supported = self
            .run(&["--help"], VERSION_TIMEOUT)
            .map(|output| {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                supports_settings_flag_in_help(&stdout) || supports_settings_flag_in_help(&stderr)
            })
            .unwrap_or(false);
        if let Ok(mut guard) = cache.lock() {
            guard.insert(cache_key, supported);
        }
        supported
    }

    /// Extracts an existing `--settings` argument value from a launch command, if present.
    pub fn extract_settings_arg(command: &str) -> Option<String> {
        find_settings_arg(command).map(|found| found.value)
    }

    /// Ensures the launch command carries `--settings <settings_path>`, replacing any existing
    /// `--settings` argument rather than duplicating it.
    pub fn ensure_settings_arg(command: &mut String, settings_path: &str) {
        let replacement = format!("{SETTINGS_FLAG} {}", shell_quote(settings_path));
        if let Some(found) = find_settings_arg(command) {
            command.replace_range(found.span_start..found.span_end, &replacement);
        } else {
            command.push(' ');
            command.push_str(&replacement);
        }
    }
}

impl AgentAdapter for AntigravityAdapter {
    type Error = AntigravityError;
    type LaunchOptions = super::AntigravityLaunchOptions;

    fn detect(&self) -> Result<AgentInstallation, Self::Error> {
        let Some(executable) = self.find_executable() else {
            return Ok(AgentInstallation {
                agent_type: AGENT_TYPE.into(),
                installed: false,
                executable_path: None,
                version: None,
                healthy: false,
                diagnostic: "未检测到 Antigravity CLI（agy），请先安装后重试。".into(),
            });
        };
        let version = self.read_version();
        let healthy = version.is_some();
        Ok(AgentInstallation {
            agent_type: AGENT_TYPE.into(),
            installed: true,
            executable_path: Some(executable.to_string_lossy().into_owned()),
            version,
            healthy,
            diagnostic: if healthy {
                "Antigravity CLI 可用".into()
            } else {
                "已找到 Antigravity CLI，但版本检测失败。".into()
            },
        })
    }

    fn list_sessions(&self, project_path: Option<&str>) -> Result<Vec<AgentSession>, Self::Error> {
        let Some(directory) = self.data_directory() else {
            return Ok(Vec::new());
        };
        let database = directory.join(SUMMARY_DATABASE);
        if !database.is_file() {
            return Ok(Vec::new());
        }
        read_sessions(&database, &directory, project_path)
    }

    fn build_launch_command(
        &self,
        options: &super::AntigravityLaunchOptions,
    ) -> Result<AgentLaunchSpec, Self::Error> {
        let executable = self
            .find_executable()
            .ok_or(AntigravityError::NotInstalled)?;
        let mut command = shell_invoke(&executable.to_string_lossy());
        append_option(
            &mut command,
            "--conversation",
            options.session_id.as_deref(),
        );
        if options.continue_last && options.session_id.as_deref().is_none_or(str::is_empty) {
            command.push_str(" --continue");
        }
        append_option(&mut command, "--model", options.model.as_deref());
        append_option(&mut command, "--effort", options.effort.as_deref());
        append_option(&mut command, SETTINGS_FLAG, options.settings_path.as_deref());
        match options.approval_level {
            Some(super::ApprovalLevel::Full) => {
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            Some(super::ApprovalLevel::Auto) => {
                command.push(' ');
                command.push_str(AUTO_MODE_FLAG);
            }
            Some(super::ApprovalLevel::Manual) => {}
            None if options.auto_confirm => {
                // Legacy auto_confirm mapped to full bypass on Antigravity.
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            None => {}
        }
        let normalized_prompt = options
            .initial_prompt
            .as_deref()
            .map(crate::session_context::normalize_cli_prompt)
            .filter(|prompt| !prompt.is_empty());
        let base_command = normalized_prompt.as_ref().map(|_| command.clone());
        let initial_prompt_handled = normalized_prompt.is_some();
        append_option(
            &mut command,
            INTERACTIVE_PROMPT_FLAG,
            normalized_prompt.as_deref(),
        );
        Ok(AgentLaunchSpec {
            command,
            executable_path: executable.to_string_lossy().into_owned(),
            base_command,
            initial_prompt_handled,
        })
    }
}

/// Reads the conversation summaries, newest first.
///
/// The database belongs to the CLI and may be open in another process, so it is opened read-only
/// and a failure to read is reported rather than treated as "no sessions" — an empty session list
/// and an unreadable one mean very different things to somebody looking for their work.
fn read_sessions(
    database: &Path,
    data_directory: &Path,
    project_path: Option<&str>,
) -> Result<Vec<AgentSession>, AntigravityError> {
    let connection = rusqlite::Connection::open_with_flags(
        database,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|error| AntigravityError::SessionRead(error.to_string()))?;

    // The timestamp carries more precision than SQLite parses, so it is trimmed to seconds before
    // being converted; the fractional part is of no use to a session list.
    let mut statement = connection
        .prepare(
            "SELECT conversation_id, title, preview, step_count, workspace_uris,
                    CAST(strftime('%s', substr(last_modified_time, 1, 19)) AS INTEGER)
             FROM conversation_summaries
             WHERE killed = 0
             ORDER BY last_modified_time DESC",
        )
        .map_err(|error| AntigravityError::SessionRead(error.to_string()))?;

    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<i64>>(5)?,
            ))
        })
        .map_err(|error| AntigravityError::SessionRead(error.to_string()))?;

    let mut sessions = Vec::new();
    for row in rows {
        let (id, title, preview, steps, workspaces, seconds) =
            row.map_err(|error| AntigravityError::SessionRead(error.to_string()))?;
        let workspace = first_workspace_path(&workspaces);
        if let Some(wanted) = project_path.filter(|path| !path.trim().is_empty()) {
            if !workspace
                .as_deref()
                .is_some_and(|path| paths_equal(path, wanted))
            {
                continue;
            }
        }
        let last_used = seconds.unwrap_or_default() * 1000;
        sessions.push(AgentSession {
            id: id.clone(),
            agent_type: AGENT_TYPE.into(),
            native_session_id: id.clone(),
            account_profile_id: None,
            project_path: workspace,
            model_name: None,
            // A conversation is only given a title once it has been named, so the first thing
            // that was said stands in for one until then.
            title: pick_title(&title, &preview, &id),
            summary: (!preview.trim().is_empty()).then(|| preview.clone()),
            branch: None,
            status: SESSION_STATUS.into(),
            message_count: steps.max(0) as u32,
            transcript_path: transcript_path(data_directory, &id),
            created_at: last_used,
            last_used_at: last_used,
            codex_subagent: None,
        });
    }
    Ok(sessions)
}

fn pick_title(title: &str, preview: &str, id: &str) -> String {
    for candidate in [title.trim(), preview.trim()] {
        if !candidate.is_empty() {
            return candidate.to_owned();
        }
    }
    id.to_owned()
}

/// Where the CLI writes the conversation's transcript.
fn transcript_path(data_directory: &Path, conversation_id: &str) -> String {
    data_directory
        .join("brain")
        .join(conversation_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl")
        .to_string_lossy()
        .into_owned()
}

/// The first workspace a conversation was opened against, as a native path.
///
/// The column holds file URIs, which must be decoded into native paths before comparison.
fn first_workspace_path(workspace_uris: &str) -> Option<String> {
    let uris: Vec<String> = serde_json::from_str(workspace_uris).ok()?;
    uris.into_iter().find_map(|uri| file_uri_to_path(&uri))
}

fn file_uri_to_path(uri: &str) -> Option<String> {
    url::Url::parse(uri)
        .ok()?
        .to_file_path()
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

fn parse_models(output: &str) -> Vec<AntigravityModel> {
    output
        .lines()
        .filter_map(|line| {
            let (slug, display) = line.split_once('\t').or_else(|| line.split_once("  "))?;
            let slug = slug.trim();
            let display = display.trim();
            (!slug.is_empty() && !display.is_empty()).then(|| AntigravityModel {
                slug: slug.to_owned(),
                display_name: display.to_owned(),
            })
        })
        .collect()
}

fn append_option(command: &mut String, flag: &str, value: Option<&str>) {
    if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
        command.push(' ');
        command.push_str(flag);
        command.push(' ');
        command.push_str(&shell_quote(value));
    }
}

fn supports_settings_flag_in_help(help: &str) -> bool {
    help.split_whitespace().any(|token| {
        token == SETTINGS_FLAG
            || token.starts_with("--settings=")
            || token.trim_end_matches([',', ':']) == SETTINGS_FLAG
    })
}

struct SettingsArgMatch {
    span_start: usize,
    span_end: usize,
    value: String,
}

fn find_settings_arg(command: &str) -> Option<SettingsArgMatch> {
    let tokens = scan_shell_tokens(command);
    for index in 0..tokens.len() {
        let token = &tokens[index];
        if token.value == SETTINGS_FLAG {
            let next = tokens.get(index + 1)?;
            return Some(SettingsArgMatch {
                span_start: token.start,
                span_end: next.end,
                value: next.value.clone(),
            });
        }
        if let Some(rest) = token.value.strip_prefix("--settings=") {
            return Some(SettingsArgMatch {
                span_start: token.start,
                span_end: token.end,
                value: rest.to_owned(),
            });
        }
    }
    None
}

struct ShellToken {
    start: usize,
    end: usize,
    value: String,
}

fn scan_shell_tokens(input: &str) -> Vec<ShellToken> {
    let bytes = input.as_bytes();
    let mut index = 0;
    let mut tokens = Vec::new();
    while index < bytes.len() {
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        let start = index;
        let mut value = String::new();
        while index < bytes.len() && !bytes[index].is_ascii_whitespace() {
            match bytes[index] {
                b'\'' => {
                    index += 1;
                    while index < bytes.len() {
                        if bytes[index] == b'\'' {
                            // PowerShell escapes `'` as `''` inside single quotes.
                            if index + 1 < bytes.len() && bytes[index + 1] == b'\'' {
                                value.push('\'');
                                index += 2;
                            } else {
                                index += 1;
                                break;
                            }
                        } else {
                            let ch = input[index..].chars().next().unwrap();
                            value.push(ch);
                            index += ch.len_utf8();
                        }
                    }
                }
                b'"' => {
                    index += 1;
                    while index < bytes.len() {
                        if bytes[index] == b'"' {
                            index += 1;
                            break;
                        } else if bytes[index] == b'\\' && index + 1 < bytes.len() {
                            let next = bytes[index + 1];
                            if next == b'"' || next == b'\\' {
                                value.push(next as char);
                                index += 2;
                                continue;
                            }
                            value.push('\\');
                            index += 1;
                        } else {
                            let ch = input[index..].chars().next().unwrap();
                            value.push(ch);
                            index += ch.len_utf8();
                        }
                    }
                }
                b'\\' if index + 1 < bytes.len() && bytes[index + 1] == b'\'' => {
                    // POSIX shell_quote emits `'\''` when escaping single quotes.
                    value.push('\'');
                    index += 2;
                }
                _ => {
                    let ch = input[index..].chars().next().unwrap();
                    value.push(ch);
                    index += ch.len_utf8();
                }
            }
        }
        tokens.push(ShellToken {
            start,
            end: index,
            value,
        });
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::AntigravityLaunchOptions;

    fn summary_database(directory: &Path, rows: &[(&str, &str, &str, i64, &str)]) {
        let connection = rusqlite::Connection::open(directory.join(SUMMARY_DATABASE)).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE conversation_summaries (
                     conversation_id TEXT, title TEXT NOT NULL DEFAULT '',
                     preview TEXT NOT NULL DEFAULT '', step_count INTEGER NOT NULL DEFAULT 0,
                     last_modified_time DATETIME NOT NULL, workspace_uris TEXT NOT NULL,
                     killed INTEGER NOT NULL DEFAULT 0)",
            )
            .unwrap();
        for (id, title, preview, steps, workspace) in rows {
            connection
                .execute(
                    "INSERT INTO conversation_summaries
                     (conversation_id, title, preview, step_count, last_modified_time,
                      workspace_uris, killed)
                     VALUES (?1, ?2, ?3, ?4, '2026-09-11 16:46:08.6884507+00:00', ?5, 0)",
                    rusqlite::params![id, title, preview, steps, workspace],
                )
                .unwrap();
        }
    }

    fn temporary_directory(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("termexo-agy-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn a_missing_summary_database_lists_nothing_rather_than_failing() {
        let directory = temporary_directory("no-database");
        let adapter = AntigravityAdapter::with_data_directory(directory);

        assert!(adapter.list_sessions(None).unwrap().is_empty());
    }

    #[test]
    fn sessions_are_read_from_the_summary_database() {
        let directory = temporary_directory("sessions");
        summary_database(
            &directory,
            &[(
                "dec7618f-85d9-439e-b3a8-bd6429774085",
                "",
                "hi",
                4,
                r#"["file:///C:/Users/gemro"]"#,
            )],
        );
        let adapter = AntigravityAdapter::with_data_directory(directory);

        let sessions = adapter.list_sessions(None).unwrap();

        assert_eq!(sessions.len(), 1);
        let session = &sessions[0];
        assert_eq!(session.agent_type, AGENT_TYPE);
        assert_eq!(
            session.native_session_id,
            "dec7618f-85d9-439e-b3a8-bd6429774085"
        );
        assert_eq!(session.message_count, 4);
        // An unnamed conversation is listed by what was said in it, not by its id.
        assert_eq!(session.title, "hi");
        assert_eq!(session.last_used_at, 1_789_145_168_000);
        assert!(session.transcript_path.contains("transcript.jsonl"));
    }

    /// A workspace only wants the conversations that belong to it.
    #[cfg(windows)] // asserts Windows paths or PowerShell syntax
    #[test]
    fn sessions_are_filtered_by_the_workspace_they_were_opened_against() {
        let directory = temporary_directory("filter");
        summary_database(
            &directory,
            &[
                (
                    "one",
                    "",
                    "mine",
                    1,
                    r#"["file:///C:/Users/gemro/project"]"#,
                ),
                ("two", "", "other", 1, r#"["file:///D:/elsewhere"]"#),
            ],
        );
        let adapter = AntigravityAdapter::with_data_directory(directory);

        let sessions = adapter
            .list_sessions(Some("C:\\Users\\gemro\\project"))
            .unwrap();

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].native_session_id, "one");
    }

    #[test]
    fn a_file_uri_becomes_a_native_path() {
        let path = first_workspace_path(r#"["file:///C:/Users/gemro/my%20project"]"#).unwrap();

        if cfg!(windows) {
            assert_eq!(path, "C:\\Users\\gemro\\my project");
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_workspace_uris_decode_unicode_and_preserve_filename_characters() {
        let expected = "/tmp/Project's 中文 # %/";
        let uri = url::Url::from_directory_path(expected).unwrap();
        assert!(paths_equal(
            &file_uri_to_path(uri.as_str()).unwrap(),
            expected
        ));
        assert_eq!(file_uri_to_path("file:///"), Some("/".into()));
        assert_eq!(file_uri_to_path("https://example.com/tmp/project"), None);
    }

    #[test]
    fn models_are_read_as_slug_and_display_name() {
        let models = parse_models(
            "gemini-3.8-flash-high\tGemini 3.8 Flash (High)\n\
             claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)\n\
             \n",
        );

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].slug, "gemini-3.8-flash-high");
        assert_eq!(models[0].display_name, "Gemini 3.8 Flash (High)");
    }

    #[test]
    fn a_resumed_conversation_is_launched_by_id() {
        let executable = temporary_directory("launch").join("agy.exe");
        std::fs::write(&executable, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = AntigravityAdapter {
            executable_override: Some(executable),
            data_directory_override: None,
        };

        let spec = adapter
            .build_launch_command(&AntigravityLaunchOptions {
                initial_prompt: None,
                session_id: Some("abc-123".into()),
                model: Some("gemini-3.8-flash-high".into()),
                effort: None,
                settings_path: None,
                continue_last: false,
                auto_confirm: false,
                approval_level: None,
            })
            .unwrap();

        assert!(spec.command.contains("--conversation 'abc-123'"));
        assert!(spec.command.contains("--model 'gemini-3.8-flash-high'"));
        // Resuming a named conversation must not also ask for the most recent one.
        assert!(!spec.command.contains("--continue"));
    }

    #[test]
    fn continuing_without_an_id_asks_for_the_most_recent_conversation() {
        let executable = temporary_directory("continue").join("agy.exe");
        std::fs::write(&executable, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = AntigravityAdapter {
            executable_override: Some(executable),
            data_directory_override: None,
        };

        let spec = adapter
            .build_launch_command(&AntigravityLaunchOptions {
                initial_prompt: None,
                session_id: None,
                model: None,
                effort: None,
                settings_path: None,
                continue_last: true,
                auto_confirm: true,
                approval_level: None,
            })
            .unwrap();

        assert!(spec.command.contains("--continue"));
        assert!(spec.command.contains("--dangerously-skip-permissions"));
    }

    #[test]
    fn launch_command_includes_settings_path_when_provided() {
        let executable = temporary_directory("settings-arg").join("agy.exe");
        std::fs::write(&executable, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = AntigravityAdapter {
            executable_override: Some(executable),
            data_directory_override: None,
        };

        let spec = adapter
            .build_launch_command(&AntigravityLaunchOptions {
                initial_prompt: Some("Continue\n  handoff".into()),
                session_id: None,
                model: None,
                effort: None,
                settings_path: Some("/tmp/antigravity-term-1.settings.json".into()),
                continue_last: false,
                auto_confirm: false,
                approval_level: None,
            })
            .unwrap();

        assert!(spec
            .command
            .contains("--settings '/tmp/antigravity-term-1.settings.json'"));
        assert!(spec.initial_prompt_handled);
        assert!(spec
            .command
            .ends_with(" --prompt-interactive 'Continue handoff'"));
        assert!(!spec
            .base_command
            .as_deref()
            .unwrap()
            .contains(" --prompt-interactive "));
    }

    #[test]
    fn ensure_settings_arg_appends_or_replaces_existing_settings_flag() {
        let mut command = String::from("& 'C:\\agy\\agy.exe' --continue");
        assert_eq!(AntigravityAdapter::extract_settings_arg(&command), None);

        AntigravityAdapter::ensure_settings_arg(&mut command, r"C:\runtime\agy-1.settings.json");
        assert_eq!(
            AntigravityAdapter::extract_settings_arg(&command).as_deref(),
            Some(r"C:\runtime\agy-1.settings.json")
        );

        AntigravityAdapter::ensure_settings_arg(&mut command, r"C:\runtime\agy-2.settings.json");
        assert_eq!(command.matches("--settings").count(), 1);
        assert_eq!(
            AntigravityAdapter::extract_settings_arg(&command).as_deref(),
            Some(r"C:\runtime\agy-2.settings.json")
        );

        let mut inline_cmd =
            String::from("agy --settings='{\"verbosity\":\"low\"}' --model gemini");
        assert_eq!(
            AntigravityAdapter::extract_settings_arg(&inline_cmd).as_deref(),
            Some("{\"verbosity\":\"low\"}")
        );
        AntigravityAdapter::ensure_settings_arg(&mut inline_cmd, "/tmp/merged.json");
        assert_eq!(inline_cmd.matches("--settings").count(), 1);
        assert!(inline_cmd.contains("--model gemini"));
    }

    #[test]
    fn supports_settings_flag_detects_flag_in_help_output() {
        assert!(supports_settings_flag_in_help(
            "  --sandbox    Run in sandbox\n  --settings   Settings for this session only\n"
        ));
        assert!(!supports_settings_flag_in_help(
            "  --sandbox    Run in sandbox\n  --model      Model for session\n"
        ));
    }
}
