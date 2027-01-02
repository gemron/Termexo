use std::cmp::Reverse;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;
use thiserror::Error;

use super::cli::{append_option, command_paths, query_command};
use super::{AgentAdapter, AgentInstallation, AgentLaunchSpec, AgentSession};
use crate::platform::{is_executable_file, paths_equal, shell_invoke, shell_quote};
use crate::process::run_with_timeout;

const AGENT_TYPE: &str = "amp";
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmpLaunchOptions {
    pub effort: Option<String>,
    pub fast_mode: Option<bool>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub continue_last: bool,
    #[serde(default)]
    pub pick_thread: bool,
    #[serde(default)]
    pub approval_level: Option<super::ApprovalLevel>,
}

#[derive(Debug, Error)]
pub enum AmpError {
    #[error("未检测到 Amp CLI，请先安装后重试。")]
    NotInstalled,
    #[error("Amp 线程 ID 无效。")]
    InvalidThread,
    #[error("Amp 模式或模型名称无效。")]
    InvalidModel,
    #[error("无法读取 Amp 会话：{0}")]
    SessionIo(#[from] std::io::Error),
}

#[derive(Default)]
pub struct AmpAdapter {
    session_directory: Option<PathBuf>,
    #[cfg(test)]
    executable: Option<PathBuf>,
}

impl AmpAdapter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_session_directory(directory: PathBuf) -> Self {
        Self {
            session_directory: Some(directory),
            #[cfg(test)]
            executable: None,
        }
    }

    fn find_executable(&self) -> Option<PathBuf> {
        #[cfg(test)]
        if let Some(path) = &self.executable {
            return is_executable_file(path).then(|| path.clone());
        }
        let mut candidates = Vec::new();
        if let Some(path) = env::var_os("TERMEXO_AMP_PATH") {
            candidates.push(PathBuf::from(path));
        }
        #[cfg(windows)]
        {
            candidates.extend(command_paths("amp.exe"));
            candidates.extend(command_paths("amp.cmd"));
            if let Some(app_data) = env::var_os("APPDATA") {
                candidates.push(PathBuf::from(app_data).join("npm/amp.cmd"));
            }
        }
        #[cfg(unix)]
        candidates.extend(command_paths("amp"));
        if let Some(home) = crate::platform::home_dir() {
            let name = if cfg!(windows) { "amp.exe" } else { "amp" };
            candidates.push(home.join(".amp/bin").join(name));
            candidates.push(home.join(".local/bin").join(name));
        }
        candidates.into_iter().find(|path| is_executable_file(path))
    }

    fn version(executable: &Path) -> Option<String> {
        let mut command = query_command(executable);
        let output = run_with_timeout(command.arg("--version"), VERSION_TIMEOUT).ok()?;
        if !output.status.success() {
            return None;
        }
        Self::parse_version(&String::from_utf8_lossy(&output.stdout))
    }

    /// Fetch only the selected thread, and only for an explicit context handoff.
    /// The CLI owns account selection. A sign-in or network error leaves the PTY fallback usable.
    pub(crate) fn export_thread(&self, id: &str) -> Option<serde_json::Value> {
        if !valid_thread_id(id) {
            return None;
        }
        let mut command = query_command(&self.find_executable()?);
        let output = run_with_timeout(
            command.args(["threads", "export", id]),
            Duration::from_secs(15),
        )
        .ok()?;
        if !output.status.success() {
            return None;
        }
        let thread: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
        if thread
            .get("id")
            .and_then(|v| v.as_str())
            .is_some_and(|actual| actual != id)
        {
            return None;
        }
        Some(thread)
    }

    fn parse_version(output: &str) -> Option<String> {
        // Amp also prints release time and age. The npm version includes the git suffix.
        output
            .split_whitespace()
            .map(|word| word.trim_start_matches('v'))
            .find(|word| word.starts_with(|c: char| c.is_ascii_digit()) && word.contains('.'))
            .map(str::to_owned)
    }
}

impl AgentAdapter for AmpAdapter {
    type Error = AmpError;
    type LaunchOptions = AmpLaunchOptions;

    fn detect(&self) -> Result<AgentInstallation, AmpError> {
        let executable = self.find_executable();
        let version = executable.as_deref().and_then(Self::version);
        let diagnostic = match (&executable, &version) {
            (None, _) => AmpError::NotInstalled.to_string(),
            (_, None) => "已找到 Amp CLI，但版本检测失败。".into(),
            _ => "Amp CLI 可用".into(),
        };
        Ok(AgentInstallation {
            agent_type: AGENT_TYPE.into(),
            installed: executable.is_some(),
            executable_path: executable.map(|path| path.to_string_lossy().into_owned()),
            healthy: version.is_some(),
            version,
            diagnostic,
        })
    }

    fn list_sessions(&self, project_path: Option<&str>) -> Result<Vec<AgentSession>, AmpError> {
        // Amp's own thread list is account-wide and requires a network request. The status
        // plugin indexes only the threads seen in Termexo, scoped to their actual local cwd.
        let Some(directory) = self.session_directory.as_ref().filter(|dir| dir.is_dir()) else {
            return Ok(Vec::new());
        };
        let mut sessions = Vec::new();
        for entry in fs::read_dir(directory)?.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else { continue };
            let Ok(record) = serde_json::from_slice::<ThreadRecord>(&bytes) else {
                continue;
            };
            if !valid_thread_id(&record.id)
                || path.file_stem().and_then(|name| name.to_str()) != Some(&record.id)
                || project_path.is_some_and(|expected| !paths_equal(expected, &record.cwd))
            {
                continue;
            }
            sessions.push(record.into_session());
        }
        sessions.sort_by_key(|session| Reverse(session.last_used_at));
        Ok(sessions)
    }

    fn build_launch_command(
        &self,
        options: &AmpLaunchOptions,
    ) -> Result<AgentLaunchSpec, AmpError> {
        let executable = self.find_executable().ok_or(AmpError::NotInstalled)?;
        let executable_path = executable.to_string_lossy().into_owned();
        let mut command = shell_invoke(&executable_path);
        if let Some(id) = options
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            if !valid_thread_id(id) {
                return Err(AmpError::InvalidThread);
            }
            command.push_str(" threads continue ");
            command.push_str(&shell_quote(id));
        } else if options.continue_last {
            command.push_str(" threads continue --last");
        } else if options.pick_thread {
            command.push_str(" threads continue");
        } else if let Some(model) = options
            .model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
        {
            // A mode may be a custom plugin label with spaces. Only pass a single literal
            // argument, including when an npm .cmd shim forwards it through cmd.exe.
            if model.starts_with('-')
                || model.len() > 256
                || !model
                    .chars()
                    .all(|ch| ch.is_alphanumeric() || " ./_:@+-".contains(ch))
                || model.split('/').any(|part| part.trim().is_empty())
            {
                return Err(AmpError::InvalidModel);
            }
            let flag = if model.contains('/') {
                "--model"
            } else {
                "--mode"
            };
            append_option(&mut command, flag, Some(model));
            if flag == "--model" {
                let effort = options.effort.as_deref().filter(|v| {
                    matches!(
                        *v,
                        "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
                    )
                });
                append_option(&mut command, "--effort", effort);
            }
        }
        if options.fast_mode == Some(true)
            && !options.continue_last
            && !options.pick_thread
            && options
                .session_id
                .as_deref()
                .unwrap_or_default()
                .trim()
                .is_empty()
        {
            command.push_str(" --fast");
        }
        Ok(AgentLaunchSpec {
            command,
            executable_path,
            base_command: None,
            initial_prompt_handled: false,
        })
    }
}

fn valid_thread_id(id: &str) -> bool {
    id.strip_prefix("T-").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 128
            && suffix
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-')
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadRecord {
    id: String,
    cwd: String,
    title: Option<String>,
    model: Option<String>,
    created_at: i64,
    last_used_at: i64,
    #[serde(default)]
    message_count: u32,
}

impl ThreadRecord {
    fn into_session(self) -> AgentSession {
        AgentSession {
            id: format!("amp:{}", self.id),
            agent_type: AGENT_TYPE.into(),
            title: self
                .title
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| format!("Amp · {}", self.id)),
            transcript_path: format!("amp://threads/{}", self.id),
            native_session_id: self.id,
            account_profile_id: None,
            project_path: Some(self.cwd),
            model_name: self.model,
            summary: None,
            branch: None,
            status: "HISTORICAL".into(),
            message_count: self.message_count,
            created_at: self.created_at,
            last_used_at: self.last_used_at,
            codex_subagent: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn launch(options: serde_json::Value) -> Result<String, AmpError> {
        let path = env::current_exe().unwrap();
        let prefix = shell_invoke(&path.to_string_lossy());
        let adapter = AmpAdapter {
            executable: Some(path),
            ..Default::default()
        };
        let spec = adapter.build_launch_command(&serde_json::from_value(options).unwrap())?;
        Ok(spec.command.strip_prefix(&prefix).unwrap().to_owned())
    }

    #[test]
    fn detects_full_amp_npm_version_without_release_date() {
        assert_eq!(
            AmpAdapter::parse_version("Amp CLI 0.0.1797350443-g96fc4e (2026-12-15, 1 day ago)")
                .as_deref(),
            Some("0.0.1797350443-g96fc4e"),
        );
        assert!(AmpAdapter::parse_version("not installed").is_none());
    }

    #[test]
    fn speed_and_effort_only_apply_to_supported_new_threads() {
        assert_eq!(
            launch(json!({"model":"openai/gpt", "effort":"high","fastMode":true})).unwrap(),
            " --model 'openai/gpt' --effort 'high' --fast"
        );
        assert_eq!(
            launch(json!({"model":"high","effort":"high","fastMode":false})).unwrap(),
            " --mode 'high'"
        );
        assert_eq!(
            launch(json!({"continueLast":true,"effort":"high","fastMode":true})).unwrap(),
            " threads continue --last"
        );
    }

    #[test]
    fn new_threads_distinguish_mode_from_provider_model() {
        assert_eq!(launch(json!({})).unwrap(), "");
        for mode in ["medium", "claude-code", "Review Changes"] {
            assert_eq!(
                launch(json!({"model": mode})).unwrap(),
                format!(" --mode {}", shell_quote(mode))
            );
        }
        assert_eq!(
            launch(json!({"model":"  vendor/model-2.3  "})).unwrap(),
            format!(" --model {}", shell_quote("vendor/model-2.3")),
        );
        for model in [
            "--help",
            "x\nwhoami",
            "foo;bar",
            "x&y",
            "vendor/",
            "a%HOME%",
        ] {
            assert!(matches!(
                launch(json!({"model": model})),
                Err(AmpError::InvalidModel)
            ));
        }
    }

    #[test]
    fn continue_uses_exact_id_before_last_or_picker_and_omits_model_flags() {
        let id = "T-01234567-8901-2345-6789-0123456789ab";
        assert_eq!(
            launch(json!({"sessionId":id,"continueLast":true,"pickThread":true,"model":"high"}))
                .unwrap(),
            format!(" threads continue {}", shell_quote(id)),
        );
        assert_eq!(
            launch(json!({"continueLast":true})).unwrap(),
            " threads continue --last"
        );
        assert_eq!(
            launch(json!({"pickThread":true})).unwrap(),
            " threads continue"
        );
        for id in [
            "--last",
            "T-",
            "../T-id",
            "T-id;exit",
            "T-a/b",
            "other-agent-id",
        ] {
            assert!(matches!(
                launch(json!({"sessionId":id})),
                Err(AmpError::InvalidThread)
            ));
        }
    }

    #[test]
    fn session_index_is_scoped_ordered_and_tolerates_partial_records() {
        let root = tempfile::tempdir().unwrap();
        let adapter = AmpAdapter::with_session_directory(root.path().to_owned());
        for (id, cwd, time) in [
            ("T-1", "alpha", 10),
            ("T-2", "beta", 30),
            ("T-3", "alpha", 20),
        ] {
            let value = json!({
                "id":id, "cwd":cwd, "title":"Review", "model":"vendor/model",
                "createdAt":1, "lastUsedAt":time, "messageCount":4,
            });
            fs::write(root.path().join(format!("{id}.json")), value.to_string()).unwrap();
        }
        fs::write(root.path().join("T-bad.json"), "{").unwrap();
        fs::copy(
            root.path().join("T-1.json"),
            root.path().join("T-wrong.json"),
        )
        .unwrap();
        fs::copy(root.path().join("T-1.json"), root.path().join("T-1.tmp")).unwrap();
        assert_eq!(adapter.list_sessions(None).unwrap().len(), 3);
        let local = adapter.list_sessions(Some("alpha")).unwrap();
        assert_eq!(local.len(), 2);
        assert_eq!(local[0].native_session_id, "T-3");
        assert_eq!(local[0].agent_type, "amp");
        assert_eq!(local[0].message_count, 4);
        assert_eq!(local[1].id, "amp:T-1");
    }
}
