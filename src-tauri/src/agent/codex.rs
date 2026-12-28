use super::cli::{command_paths, query_command as cli_command};
use crate::platform::{paths_equal, shell_invoke, shell_quote};
use crate::process::run_with_timeout;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::Value;
use thiserror::Error;

use super::{
    AgentAdapter, AgentInstallation, AgentLaunchSpec, AgentSession, CodexLaunchOptions,
    CodexSubagent,
};

const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const AGENT_TYPE: &str = "codex";
const CONFIG_FILE_NAME: &str = "config.toml";
const SESSION_STATUS: &str = "HISTORICAL";
const MAX_TITLE_LENGTH: usize = 96;
const CODEX_PATH_ENV: &str = "TERMEXO_CODEX_PATH";
const LEGACY_CODEX_PATH_ENV: &str = "AGENTDOCK_CODEX_PATH";
const HOOKS_ENABLED_CONFIG: &str = "features.hooks=true";
const BYPASS_HOOK_TRUST_FLAG: &str = "--dangerously-bypass-hook-trust";
pub(crate) const AUTO_CONFIRM_FLAG: &str = "--approve-for-me";
pub(crate) const FULL_APPROVAL_FLAG: &str = "--dangerously-bypass-approvals-and-sandbox";
pub(crate) const MANUAL_APPROVAL_FLAG: &str = "--ask-for-approval on-request";

#[derive(Debug, Error)]
pub enum CodexError {
    #[error("Codex CLI is not installed")]
    NotInstalled,
    #[error("Codex session access failed for {path}: {source}")]
    SessionIo {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("这是 Codex 子会话。请刷新会话中心，并从「恢复主会话」继续。")]
    SubagentResume,
}

#[derive(Debug, Default)]
pub struct CodexCliAdapter {
    executable_override: Option<PathBuf>,
    codex_home_override: Option<PathBuf>,
}

impl CodexCliAdapter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_home(codex_home: PathBuf) -> Self {
        Self {
            executable_override: None,
            codex_home_override: Some(codex_home),
        }
    }

    #[cfg(test)]
    fn with_paths(executable: PathBuf, codex_home: PathBuf) -> Self {
        Self {
            executable_override: Some(executable),
            codex_home_override: Some(codex_home),
        }
    }

    fn find_executable(&self) -> Option<PathBuf> {
        if let Some(executable) = self.executable_override.as_ref() {
            return crate::platform::is_executable_file(executable).then(|| executable.clone());
        }

        let mut candidates = Vec::new();
        if let Some(configured) =
            env::var_os(CODEX_PATH_ENV).or_else(|| env::var_os(LEGACY_CODEX_PATH_ENV))
        {
            candidates.push(PathBuf::from(configured));
        }

        #[cfg(windows)]
        {
            candidates.extend(command_paths("codex.exe"));
            candidates.extend(command_paths("codex.cmd"));
            if let Some(app_data) = env::var_os("APPDATA") {
                candidates.push(PathBuf::from(app_data).join("npm").join("codex.cmd"));
            }
            if let Some(user_profile) = env::var_os("USERPROFILE") {
                candidates.push(
                    PathBuf::from(user_profile)
                        .join(".local")
                        .join("bin")
                        .join("codex.exe"),
                );
            }
        }

        #[cfg(not(windows))]
        {
            candidates.extend(command_paths("codex"));
        }

        candidates
            .into_iter()
            .find(|path| crate::platform::is_executable_file(path))
    }

    fn read_version(&self, executable: &Path) -> Option<String> {
        let output =
            run_with_timeout(cli_command(executable).arg("--version"), VERSION_TIMEOUT).ok()?;

        if !output.status.success() {
            return None;
        }
        let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        (!version.is_empty()).then_some(version)
    }

    fn codex_home(&self) -> PathBuf {
        if let Some(home) = self.codex_home_override.as_ref() {
            return home.clone();
        }
        if let Some(configured) = env::var_os("CODEX_HOME") {
            return PathBuf::from(configured);
        }
        home_directory()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".codex")
    }

    fn scan_directory(
        &self,
        directory: &Path,
        project_path: Option<&str>,
    ) -> Result<Vec<AgentSession>, CodexError> {
        if !directory.exists() {
            return Ok(Vec::new());
        }

        let mut rollout_paths = Vec::new();
        collect_rollouts(directory, &mut rollout_paths)?;
        let titles = read_session_titles(&self.codex_home().join("session_index.jsonl"));
        let mut sessions = rollout_paths
            .into_iter()
            .filter_map(|path| match parse_session(&path, &titles) {
                Ok(Some(session)) => Some(session),
                Ok(None) => None,
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "skipping Codex rollout");
                    None
                }
            })
            .filter(|session| match project_path {
                Some(expected) => session
                    .project_path
                    .as_deref()
                    .is_some_and(|actual| paths_equal(actual, expected)),
                None => true,
            })
            .collect::<Vec<_>>();
        sessions.sort_by_key(|session| Reverse(session.last_used_at));
        Ok(sessions)
    }

    /// Inspect the rollout header before a standalone TUI tries to resume it.
    pub fn resumable_transcript_path(
        &self,
        session_id: &str,
    ) -> Result<Option<PathBuf>, CodexError> {
        let Some(path) = self.session_transcript_path(session_id)? else {
            return Ok(None);
        };
        let file = File::open(&path).map_err(|source| CodexError::SessionIo {
            path: path.display().to_string(),
            source,
        })?;
        for line in BufReader::new(file).lines().take(16) {
            let line = line.map_err(|source| CodexError::SessionIo {
                path: path.display().to_string(),
                source,
            })?;
            let Ok(record) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(meta) = session_metadata(&record) {
                if codex_subagent(meta).is_some() {
                    return Err(CodexError::SubagentResume);
                }
                break;
            }
        }
        Ok(Some(path))
    }

    pub fn session_transcript_path(&self, session_id: &str) -> Result<Option<PathBuf>, CodexError> {
        let session_id = session_id.trim();
        if session_id.is_empty() {
            return Ok(None);
        }
        let directory = self.codex_home().join("sessions");
        if !directory.exists() {
            return Ok(None);
        }
        let mut rollouts = Vec::new();
        collect_rollouts(&directory, &mut rollouts)?;
        Ok(rollouts.into_iter().find(|path| {
            path.file_stem()
                .and_then(|stem| stem.to_str())
                .is_some_and(|stem| stem.ends_with(session_id))
        }))
    }

    /// The `notify` program this Codex home's config sets, as the argument list Codex would run.
    ///
    /// Termexo's own `notify` override replaces it for the terminals it launches, so it is read here
    /// to be run on the user's behalf. Empty when the config is missing, unreadable or sets none:
    /// forwarding is a courtesy and never a reason to refuse a launch.
    pub fn configured_notify_command(&self) -> Vec<String> {
        let path = self.codex_home().join(CONFIG_FILE_NAME);
        match fs::read_to_string(&path) {
            Ok(config) => parse_notify_command(&config).unwrap_or_else(|error| {
                tracing::warn!(
                    target: "termexo::agent",
                    path = %path.display(),
                    %error,
                    "无法读取 Codex 配置中的 notify 程序"
                );
                Vec::new()
            }),
            Err(_) => Vec::new(),
        }
    }
}

/// The part of a Codex `config.toml` the notify forwarding needs; every other key is ignored.
#[derive(Deserialize)]
struct NotifyConfig {
    #[serde(default)]
    notify: Vec<String>,
}

fn parse_notify_command(config: &str) -> Result<Vec<String>, toml::de::Error> {
    let notify = toml::from_str::<NotifyConfig>(config)?.notify;
    let names_program = notify
        .first()
        .is_some_and(|program| !program.trim().is_empty());
    Ok(if names_program { notify } else { Vec::new() })
}

impl AgentAdapter for CodexCliAdapter {
    type Error = CodexError;
    type LaunchOptions = CodexLaunchOptions;

    fn detect(&self) -> Result<AgentInstallation, Self::Error> {
        let Some(executable) = self.find_executable() else {
            return Ok(AgentInstallation {
                agent_type: AGENT_TYPE.into(),
                installed: false,
                executable_path: None,
                version: None,
                healthy: false,
                diagnostic: "未检测到 Codex CLI，请先安装后重试。".into(),
            });
        };

        let version = self.read_version(&executable);
        let healthy = version.is_some();
        Ok(AgentInstallation {
            agent_type: AGENT_TYPE.into(),
            installed: true,
            executable_path: Some(executable.to_string_lossy().into_owned()),
            version,
            healthy,
            diagnostic: if healthy {
                "Codex CLI 可用".into()
            } else {
                "已找到 Codex CLI，但版本检测失败。".into()
            },
        })
    }

    fn list_sessions(&self, project_path: Option<&str>) -> Result<Vec<AgentSession>, Self::Error> {
        self.scan_directory(&self.codex_home().join("sessions"), project_path)
    }

    fn build_launch_command(
        &self,
        options: &CodexLaunchOptions,
    ) -> Result<AgentLaunchSpec, Self::Error> {
        let executable = self.find_executable().ok_or(CodexError::NotInstalled)?;
        let mut command = shell_invoke(&executable.to_string_lossy());
        append_option(&mut command, "-c", options.notify_config.as_deref());
        for provider_config in &options.provider_configs {
            append_option(&mut command, "-c", Some(provider_config));
        }
        for hook_config in &options.hook_configs {
            append_option(&mut command, "-c", Some(hook_config));
        }
        append_option(&mut command, "-c", Some(HOOKS_ENABLED_CONFIG));
        command.push(' ');
        command.push_str(BYPASS_HOOK_TRUST_FLAG);
        match options.approval_level {
            Some(super::ApprovalLevel::Full) => {
                command.push(' ');
                command.push_str(FULL_APPROVAL_FLAG);
            }
            Some(super::ApprovalLevel::Auto) => {
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            Some(super::ApprovalLevel::Manual) => {
                command.push(' ');
                command.push_str(MANUAL_APPROVAL_FLAG);
            }
            None if options.auto_confirm => {
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            None => {}
        }
        if let Some(session_id) = options
            .session_id
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            command.push_str(" resume ");
            command.push_str(&shell_quote(session_id));
        }
        append_option(&mut command, "--model", options.model.as_deref());
        let normalized_prompt = options
            .initial_prompt
            .as_deref()
            .map(crate::session_context::normalize_cli_prompt)
            .filter(|prompt| !prompt.is_empty());
        let base_command = normalized_prompt.as_ref().map(|_| command.clone());
        let initial_prompt_handled = normalized_prompt.is_some();
        if let Some(prompt) = normalized_prompt.as_deref() {
            command.push_str(" -- ");
            command.push_str(&shell_quote(prompt));
        }

        Ok(AgentLaunchSpec {
            command,
            executable_path: executable.to_string_lossy().into_owned(),
            base_command,
            initial_prompt_handled,
        })
    }
}

fn collect_rollouts(directory: &Path, output: &mut Vec<PathBuf>) -> Result<(), CodexError> {
    let entries = fs::read_dir(directory).map_err(|source| CodexError::SessionIo {
        path: directory.display().to_string(),
        source,
    })?;
    for entry in entries {
        let entry = entry.map_err(|source| CodexError::SessionIo {
            path: directory.display().to_string(),
            source,
        })?;
        let path = entry.path();
        if path.is_dir() {
            collect_rollouts(&path, output)?;
        } else if path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("jsonl"))
        {
            output.push(path);
        }
    }
    Ok(())
}

fn read_session_titles(path: &Path) -> HashMap<String, String> {
    let Ok(file) = File::open(path) else {
        return HashMap::new();
    };
    BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
        .filter_map(|value| {
            let id = value.get("id")?.as_str()?.trim();
            let title = value.get("thread_name")?.as_str()?;
            let title = sanitize_title(title);
            (!id.is_empty() && !title.is_empty()).then(|| (id.to_owned(), title))
        })
        .collect()
}

fn parse_session(
    path: &Path,
    titles: &HashMap<String, String>,
) -> Result<Option<AgentSession>, CodexError> {
    let file = File::open(path).map_err(|source| CodexError::SessionIo {
        path: path.display().to_string(),
        source,
    })?;
    let metadata = file.metadata().map_err(|source| CodexError::SessionIo {
        path: path.display().to_string(),
        source,
    })?;

    let mut native_session_id = None;
    let mut subagent = None;
    let mut project_path = None;
    let mut model_name = None;
    let mut branch = None;
    let mut first_user_message = None;
    let mut message_count = 0_u32;

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("session_meta") => {
                // A forked rollout may also contain inherited metadata from its parent.
                if native_session_id.is_none() {
                    if let Some(meta) = session_metadata(&value) {
                        native_session_id =
                            meta.get("id").and_then(Value::as_str).map(str::to_owned);
                        subagent = codex_subagent(meta);
                    }
                }
                project_path = project_path.or_else(|| {
                    value
                        .pointer("/payload/cwd")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
                branch = branch.or_else(|| {
                    value
                        .pointer("/payload/git/branch")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
                model_name = model_name.or_else(|| {
                    value
                        .pointer("/payload/model_provider")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
            }
            Some("turn_context") => {
                if let Some(model) = value.pointer("/payload/model").and_then(Value::as_str) {
                    model_name = Some(model.to_owned());
                }
                project_path = project_path.or_else(|| {
                    value
                        .pointer("/payload/cwd")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                });
            }
            Some("response_item")
                if value.pointer("/payload/type").and_then(Value::as_str) == Some("message") =>
            {
                let role = value.pointer("/payload/role").and_then(Value::as_str);
                if matches!(role, Some("user" | "assistant")) {
                    message_count = message_count.saturating_add(1);
                }
                if role == Some("user") && first_user_message.is_none() {
                    // Sanitized before truncating, so markup does not eat the visible budget
                    // and an all-markup prompt falls through to the default title below.
                    first_user_message = extract_codex_message(&value)
                        .map(|text| truncate_title(&sanitize_title(&text)));
                }
            }
            _ => {}
        }
    }

    let Some(native_session_id) = native_session_id else {
        return Ok(None);
    };
    let created_at = metadata
        .created()
        .or_else(|_| metadata.modified())
        .map(system_time_millis)
        .unwrap_or_default();
    let last_used_at = metadata
        .modified()
        .map(system_time_millis)
        .unwrap_or(created_at);
    let title = titles
        .get(&native_session_id)
        .cloned()
        .or(first_user_message)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("Codex 会话 {}", short_id(&native_session_id)));

    Ok(Some(AgentSession {
        id: format!("codex:{native_session_id}"),
        agent_type: AGENT_TYPE.into(),
        native_session_id,
        account_profile_id: None,
        project_path,
        model_name,
        title,
        summary: None,
        branch,
        status: SESSION_STATUS.into(),
        message_count,
        transcript_path: path.to_string_lossy().into_owned(),
        created_at,
        last_used_at,
        codex_subagent: subagent,
    }))
}

fn session_metadata(record: &Value) -> Option<&Value> {
    if record.get("type").and_then(Value::as_str) != Some("session_meta") {
        return None;
    }
    let meta = record.get("payload")?;
    let id = meta.get("id")?.as_str()?;
    (!id.trim().is_empty()).then_some(meta)
}

fn codex_subagent(meta: &Value) -> Option<CodexSubagent> {
    let spawn_parent = meta.pointer("/source/subagent/thread_spawn/parent_thread_id");
    let parent = [spawn_parent, meta.get("parent_thread_id")]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .find(|id| !id.is_empty() && Some(*id) != meta.get("id").and_then(Value::as_str));
    let is_subagent = meta.pointer("/source/subagent").is_some()
        || meta.pointer("/source/internal").is_some()
        || matches!(
            meta.get("thread_source").and_then(Value::as_str),
            Some("subagent" | "guardian_review" | "memory_consolidation")
        )
        || parent.is_some();
    is_subagent.then(|| CodexSubagent {
        parent_session_id: parent.map(str::to_owned),
    })
}

fn extract_codex_message(value: &Value) -> Option<String> {
    value
        .pointer("/payload/content")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|item| {
            matches!(
                item.get("type").and_then(Value::as_str),
                Some("input_text" | "text")
            )
            .then(|| item.get("text").and_then(Value::as_str).map(str::to_owned))
            .flatten()
        })
}

fn truncate_title(value: &str) -> String {
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut characters = normalized.chars();
    let title = characters
        .by_ref()
        .take(MAX_TITLE_LENGTH)
        .collect::<String>();
    if characters.next().is_some() {
        format!("{title}…")
    } else {
        title
    }
}

/// Strips prompt-instruction markup out of a session title.
///
/// Task-launched sessions open with an injected prompt carrying AGENTS.md instructions, so
/// both Codex's own `thread_name` summary and the first user message can read as raw
/// instruction text (`# headings`, `<INSTRUCTIONS>`, `<!-- comments -->`). Titles are for
/// humans, so markup goes and only the words stay; an all-markup title counts as no title
/// and the caller falls through to the next source.
fn sanitize_title(value: &str) -> String {
    strip_xml_tags(&strip_xml_comments(value))
        .split_whitespace()
        // Markdown header markers, not content: `## CodeGraph` reads as `CodeGraph`.
        // Kept attached (`C#`, `#hashtag`) they are content and stay.
        .filter(|word| !word.chars().all(|character| character == '#'))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Removes `<!-- ... -->` spans; an unterminated comment drops whatever follows it.
fn strip_xml_comments(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("<!--") {
        result.push_str(&rest[..start]);
        rest = match rest[start..].find("-->") {
            Some(end) => &rest[start + end + 3..],
            None => return result,
        };
    }
    result.push_str(rest);
    result
}

/// Removes `<tag>` spans, keeping the words around them apart.
fn strip_xml_tags(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('<') {
        match rest[start..].find('>') {
            Some(end) => {
                result.push_str(&rest[..start]);
                result.push(' ');
                rest = &rest[start + end + 1..];
            }
            // A bare `<` with no closer is text (as in `a < b`), not markup.
            None => break,
        }
    }
    result.push_str(rest);
    result
}

fn short_id(session_id: &str) -> &str {
    session_id.get(..8).unwrap_or(session_id)
}

fn system_time_millis(value: SystemTime) -> i64 {
    value
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn home_directory() -> Option<PathBuf> {
    crate::platform::home_dir()
}

fn append_option(command: &mut String, flag: &str, value: Option<&str>) {
    if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
        command.push(' ');
        command.push_str(flag);
        command.push(' ');
        command.push_str(&shell_quote(value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn test_directory(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        env::temp_dir().join(format!("termexo-codex-{name}-{unique}"))
    }

    #[test]
    fn scans_codex_rollouts_and_preserves_them() {
        let directory = test_directory("sessions");
        let sessions = directory
            .join("sessions")
            .join("2026")
            .join("07")
            .join("27");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            directory.join("session_index.jsonl"),
            r#"{"id":"019f9978-f46b-7d50-93b6-927b7eefcb1f","thread_name":"Implement Codex adapter","updated_at":"2026-07-27T10:00:00Z"}"#,
        )
        .unwrap();
        let transcript =
            sessions.join("rollout-2026-07-27T10-00-00-019f9978-f46b-7d50-93b6-927b7eefcb1f.jsonl");
        let mut file = File::create(&transcript).unwrap();
        writeln!(
            file,
            r#"{{"timestamp":"2026-07-27T10:00:00Z","type":"session_meta","payload":{{"id":"019f9978-f46b-7d50-93b6-927b7eefcb1f","cwd":"/work/Termexo","model_provider":"openai","git":{{"branch":"main"}}}}}}"#
        )
        .unwrap();
        writeln!(
            file,
            r#"{{"type":"turn_context","payload":{{"model":"gpt-5.6-sol"}}}}"#
        )
        .unwrap();
        writeln!(
            file,
            r#"{{"type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"Build the adapter"}}]}}}}"#
        )
        .unwrap();
        let original = fs::read_to_string(&transcript).unwrap();

        let executable = directory.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
        fs::write(&executable, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = CodexCliAdapter::with_paths(executable, directory.clone());
        let sessions = adapter.list_sessions(Some("/work/Termexo/")).unwrap();

        assert_eq!(sessions.len(), 1);
        assert_eq!(
            sessions[0].native_session_id,
            "019f9978-f46b-7d50-93b6-927b7eefcb1f"
        );
        assert_eq!(sessions[0].title, "Implement Codex adapter");
        assert_eq!(sessions[0].model_name.as_deref(), Some("gpt-5.6-sol"));
        assert_eq!(sessions[0].message_count, 1);
        assert_eq!(fs::read_to_string(&transcript).unwrap(), original);

        #[cfg(unix)]
        assert!(adapter
            .list_sessions(Some("/work/termexo"))
            .unwrap()
            .is_empty());

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn strips_instruction_markup_from_session_titles() {
        assert_eq!(
            sanitize_title(
                "# AGENTS.md instructions for D:\\devlop\\Termexo <INSTRUCTIONS> <!-- CODEGRAPH_START --> ## CodeGraph"
            ),
            "AGENTS.md instructions for D:\\devlop\\Termexo CodeGraph"
        );
        assert_eq!(sanitize_title("<!-- CODEGRAPH_START -->"), "");
        assert_eq!(sanitize_title("<INSTRUCTIONS>"), "");
        // A bare `<` with no closer is text, not markup.
        assert_eq!(sanitize_title("a < b"), "a < b");
        // Attached hashes are content.
        assert_eq!(sanitize_title("Fix C# build"), "Fix C# build");
        // A normal title passes through untouched.
        assert_eq!(
            sanitize_title("Implement Codex adapter"),
            "Implement Codex adapter"
        );
    }

    #[test]
    fn all_markup_titles_fall_back_to_the_default() {
        let directory = test_directory("markup-title");
        let sessions = directory.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            directory.join("session_index.jsonl"),
            r#"{"id":"019f9978-f46b-7d50-93b6-927b7eefcb1f","thread_name":"<!-- CODEGRAPH_START -->"}"#,
        )
        .unwrap();
        let transcript = sessions.join("rollout-019f9978-f46b-7d50-93b6-927b7eefcb1f.jsonl");
        let mut file = File::create(&transcript).unwrap();
        writeln!(
            file,
            r#"{{"type":"session_meta","payload":{{"id":"019f9978-f46b-7d50-93b6-927b7eefcb1f","cwd":"D:\\dev\\Termexo"}}}}"#
        )
        .unwrap();
        writeln!(
            file,
            r#"{{"type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"<INSTRUCTIONS>"}}]}}}}"#
        )
        .unwrap();

        let executable = directory.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
        fs::write(&executable, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = CodexCliAdapter::with_paths(executable, directory.clone());
        let sessions = adapter.list_sessions(None).unwrap();

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].title, "Codex 会话 019f9978");

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn reports_whether_a_rollout_is_still_on_disk() {
        let directory = test_directory("session-exists");
        let sessions = directory
            .join("sessions")
            .join("2026")
            .join("09")
            .join("10");
        fs::create_dir_all(&sessions).unwrap();
        let id = "01a08a3d-48f6-7b02-b701-b99a1b89e5dc";
        fs::write(
            sessions.join(format!("rollout-2026-09-10T15-34-27-{id}.jsonl")),
            "{}
",
        )
        .unwrap();
        let adapter = CodexCliAdapter::with_home(directory.clone());

        assert!(adapter.resumable_transcript_path(id).unwrap().is_some());
        // The thread of a finished turn, which never had a rollout of its own.
        assert!(adapter
            .resumable_transcript_path("01a08a4f-c1f5-7e90-8290-bc91d1ddf881")
            .unwrap()
            .is_none());
        assert!(adapter.resumable_transcript_path("   ").unwrap().is_none());

        fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn lists_codex_subagents_but_rejects_standalone_resume() {
        let directory = test_directory("subagent-resume");
        let sessions = directory.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        let parent = "019f0000-0000-7000-8000-000000000001";
        let child = "019f0000-0000-7000-8000-000000000002";
        let guardian = "019f0000-0000-7000-8000-000000000003";
        let parent_record = serde_json::json!({
            "type": "session_meta",
            "payload": { "id": parent, "source": "cli", "forked_from_id": child }
        });
        let child_record = serde_json::json!({
            "type": "session_meta",
            "payload": {
                "id": child,
                "source": { "subagent": { "thread_spawn": { "parent_thread_id": parent, "depth": 1 } } }
            }
        });
        let guardian_record = serde_json::json!({
            "type": "session_meta",
            "payload": { "id": guardian, "thread_source": "guardian_review", "parent_thread_id": parent }
        });
        let parent_path = sessions.join(format!("rollout-{parent}.jsonl"));
        let child_path = sessions.join(format!("rollout-{child}.jsonl"));
        let guardian_path = sessions.join(format!("rollout-{guardian}.jsonl"));
        fs::write(&parent_path, format!("{parent_record}\n")).unwrap();
        let child_transcript = format!("{child_record}\n{parent_record}\n");
        fs::write(&child_path, &child_transcript).unwrap();
        fs::write(&guardian_path, format!("{guardian_record}\n")).unwrap();

        let adapter = CodexCliAdapter::with_home(directory.clone());
        let listed = adapter.list_sessions(None).unwrap();
        assert_eq!(listed.len(), 3);
        for id in [child, guardian] {
            let session = listed
                .iter()
                .find(|session| session.native_session_id == id)
                .unwrap();
            assert_eq!(
                session
                    .codex_subagent
                    .as_ref()
                    .and_then(|subagent| subagent.parent_session_id.as_deref()),
                Some(parent),
            );
            assert!(matches!(
                adapter.resumable_transcript_path(id),
                Err(CodexError::SubagentResume)
            ));
        }
        assert_eq!(
            adapter.resumable_transcript_path(parent).unwrap(),
            Some(parent_path)
        );
        assert_eq!(fs::read_to_string(child_path).unwrap(), child_transcript);
        fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn reads_the_notify_program_the_codex_home_configures() {
        let directory = test_directory("notify-config");
        fs::create_dir_all(&directory).unwrap();
        let adapter = CodexCliAdapter::with_home(directory.clone());

        // No config at all.
        assert!(adapter.configured_notify_command().is_empty());

        // A config without `notify`, alongside the tables a real one carries.
        fs::write(
            directory.join(CONFIG_FILE_NAME),
            "model = \"gpt-5.6-sol\"\n[projects.'D:\\devlop\\termexo']\ntrust_level = \"trusted\"\n",
        )
        .unwrap();
        assert!(adapter.configured_notify_command().is_empty());

        // The shape this user's config has: a basic-string path with escaped backslashes and
        // spaces, spread over several lines, followed by other tables.
        fs::write(
            directory.join(CONFIG_FILE_NAME),
            "model = \"gpt-5.6-sol\"\nnotify = [\n  \"C:\\\\Program Files\\\\Codex Tools\\\\codex-computer-use.exe\", # the program\n  'turn-ended',\n]\n[projects.'d:\\dev']\ntrust_level = \"trusted\"\n",
        )
        .unwrap();
        assert_eq!(
            adapter.configured_notify_command(),
            vec![
                r"C:\Program Files\Codex Tools\codex-computer-use.exe".to_owned(),
                "turn-ended".to_owned(),
            ]
        );

        // A config Codex itself could not read, and a `notify` that names no program.
        fs::write(directory.join(CONFIG_FILE_NAME), "notify = [\"unterminated").unwrap();
        assert!(adapter.configured_notify_command().is_empty());
        fs::write(directory.join(CONFIG_FILE_NAME), "notify = []\n").unwrap();
        assert!(adapter.configured_notify_command().is_empty());

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn builds_new_and_resume_commands() {
        let directory = test_directory("launch");
        fs::create_dir_all(&directory).unwrap();
        let executable = directory.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
        fs::write(&executable, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let adapter = CodexCliAdapter::with_paths(executable.clone(), directory.clone());

        let fresh = adapter
            .build_launch_command(&CodexLaunchOptions {
                initial_prompt: Some("Read project instructions; open C:\\task's notes.md; keep $() literal".into()),
                session_id: None,
                model: Some("gpt-5.6-sol".into()),
                notify_config: Some(
                    r"notify=['''C:\Program Files\Termexo\termexo.exe''','''codex-notify''']"
                        .into(),
                ),
                hook_configs: vec![
                    "hooks.UserPromptSubmit=[{hooks=[{type='command',command='termexo codex-hook-event'}]}]"
                        .into(),
                ],
                provider_configs: vec![
                    "model_provider='''termexo'''".into(),
                    "model_providers.termexo.base_url='''https://api.deepseek.com/v1'''".into(),
                ],
                auto_confirm: true,
                approval_level: None,
            })
            .unwrap();
        assert!(fresh.command.contains("-c 'notify=["));
        assert!(fresh.command.contains("codex-notify"));
        assert!(fresh.command.contains("hooks.UserPromptSubmit"));
        assert!(fresh.command.contains("codex-hook-event"));
        assert!(fresh.command.contains("-c 'features.hooks=true'"));
        assert!(fresh.command.contains("--dangerously-bypass-hook-trust"));
        assert!(fresh.command.contains("--approve-for-me"));
        assert!(fresh.command.contains("--model 'gpt-5.6-sol'"));
        // Codex resolves providers from its own config, never from OPENAI_BASE_URL.
        assert!(fresh.command.contains("-c 'model_provider="));
        assert!(fresh.command.contains("https://api.deepseek.com/v1"));
        assert!(!fresh.command.contains(" resume "));
        #[cfg(windows)]
        let prompt_suffix =
            " -- 'Read project instructions; open C:\\task''s notes.md; keep $() literal'";
        #[cfg(unix)]
        let prompt_suffix =
            " -- 'Read project instructions; open C:\\task'\\''s notes.md; keep $() literal'";
        assert!(fresh.command.ends_with(prompt_suffix));
        assert!(fresh.initial_prompt_handled);
        let base = fresh.base_command.as_deref().unwrap();
        assert!(!base.contains("Read project instructions"));
        assert_eq!(fresh.command, format!("{base}{prompt_suffix}"));

        let resumed = adapter
            .build_launch_command(&CodexLaunchOptions {
                initial_prompt: None,
                session_id: Some("019f9978-f46b-7d50-93b6-927b7eefcb1f".into()),
                model: None,
                notify_config: None,
                hook_configs: Vec::new(),
                provider_configs: Vec::new(),
                auto_confirm: false,
                approval_level: None,
            })
            .unwrap();
        assert!(resumed
            .command
            .contains("resume '019f9978-f46b-7d50-93b6-927b7eefcb1f'"));
        assert!(resumed.command.contains("-c 'features.hooks=true'"));
        assert!(resumed.command.contains("--dangerously-bypass-hook-trust"));
        assert!(!resumed.command.contains("--approve-for-me"));
        assert!(!resumed.initial_prompt_handled);
        assert!(resumed.base_command.is_none());

        fs::remove_dir_all(directory).unwrap();
    }
}
