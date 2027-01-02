use super::cli::{command_paths, query_command};
use crate::platform::{paths_equal, shell_invoke, shell_quote};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::Value;
use thiserror::Error;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use super::{AgentAdapter, AgentInstallation, AgentLaunchSpec, AgentSession, KimiLaunchOptions};
use crate::process::run_with_timeout;

const AGENT_TYPE: &str = "kimi";
pub(crate) const AUTO_CONFIRM_FLAG: &str = "--auto";
pub(crate) const YOLO_MODE_FLAG: &str = "--yolo";
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const KIMI_PATH_ENV: &str = "TERMEXO_KIMI_PATH";
const KIMI_HOME_ENV: &str = "KIMI_CODE_HOME";
const DEFAULT_TITLE: &str = "Kimi Code 会话";

#[derive(Debug, Error)]
pub enum KimiError {
    #[error("未安装 Kimi Code CLI")]
    NotInstalled,
    #[error("无法读取 Kimi Code 会话：{0}")]
    SessionIo(#[from] std::io::Error),
}

#[derive(Debug, Default)]
pub struct KimiAdapter {
    executable_override: Option<PathBuf>,
    home_override: Option<PathBuf>,
}

impl KimiAdapter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_home(home: PathBuf) -> Self {
        Self {
            executable_override: None,
            home_override: Some(home),
        }
    }

    #[cfg(test)]
    fn with_paths(executable: PathBuf, home: PathBuf) -> Self {
        Self {
            executable_override: Some(executable),
            home_override: Some(home),
        }
    }

    fn find_executable(&self) -> Option<PathBuf> {
        if let Some(executable) = &self.executable_override {
            return crate::platform::is_executable_file(executable).then(|| executable.clone());
        }
        let mut candidates = Vec::new();
        if let Some(configured) = env::var_os(KIMI_PATH_ENV) {
            candidates.push(PathBuf::from(configured));
        }
        #[cfg(windows)]
        {
            candidates.extend(command_paths("kimi.exe"));
            candidates.extend(command_paths("kimi.cmd"));
            if let Some(user_profile) = env::var_os("USERPROFILE") {
                candidates.push(PathBuf::from(&user_profile).join(".local/bin/kimi.exe"));
                candidates.push(PathBuf::from(&user_profile).join(".kimi-code/bin/kimi.exe"));
            }
            if let Some(app_data) = env::var_os("APPDATA") {
                candidates.push(PathBuf::from(app_data).join("npm/kimi.cmd"));
            }
        }
        #[cfg(not(windows))]
        {
            candidates.extend(command_paths("kimi"));
            if let Some(home) = crate::platform::home_dir() {
                candidates.push(home.join(".local/bin/kimi"));
                candidates.push(home.join(".kimi-code/bin/kimi"));
            }
        }
        candidates
            .into_iter()
            .find(|path| crate::platform::is_executable_file(path))
    }

    fn home(&self) -> Option<PathBuf> {
        self.home_override.clone().or_else(|| {
            env::var_os(KIMI_HOME_ENV)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .or_else(|| crate::platform::home_dir().map(|path| path.join(".kimi-code")))
        })
    }

    fn version(&self, executable: &Path) -> Option<String> {
        let mut command = query_command(executable);
        command.arg("--version");
        let output = run_with_timeout(&mut command, VERSION_TIMEOUT).ok()?;
        if !output.status.success() {
            return None;
        }
        let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        (!version.is_empty()).then_some(version)
    }
}

impl AgentAdapter for KimiAdapter {
    type Error = KimiError;
    type LaunchOptions = KimiLaunchOptions;

    fn detect(&self) -> Result<AgentInstallation, Self::Error> {
        let Some(executable) = self.find_executable() else {
            return Ok(AgentInstallation {
                agent_type: AGENT_TYPE.into(),
                installed: false,
                executable_path: None,
                version: None,
                healthy: false,
                diagnostic: "未检测到 Kimi Code CLI，请先安装后重试。".into(),
            });
        };
        let version = self.version(&executable);
        let healthy = version.is_some();
        Ok(AgentInstallation {
            agent_type: AGENT_TYPE.into(),
            installed: true,
            executable_path: Some(executable.to_string_lossy().into_owned()),
            version,
            healthy,
            diagnostic: if healthy {
                "Kimi Code CLI 可用".into()
            } else {
                "已找到 Kimi Code CLI，但版本检测失败。".into()
            },
        })
    }

    fn list_sessions(&self, project_path: Option<&str>) -> Result<Vec<AgentSession>, Self::Error> {
        let Some(home) = self.home() else {
            return Ok(Vec::new());
        };
        let mut index_work_dirs: HashMap<String, String> = HashMap::new();
        let mut candidate_dirs: Vec<(String, PathBuf)> = Vec::new();
        let mut seen = HashSet::new();

        // Read global session_index.jsonl first so workDir metadata is available even when
        // state.json omits it.
        let index_path = home.join("session_index.jsonl");
        if let Ok(file) = File::open(&index_path) {
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let Some(session_id) = entry
                    .get("sessionId")
                    .or_else(|| entry.get("session_id"))
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                else {
                    continue;
                };
                if let Some(work_dir) = entry
                    .get("workDir")
                    .or_else(|| entry.get("work_dir"))
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                {
                    index_work_dirs.insert(session_id.to_owned(), work_dir.to_owned());
                }
                if let Some(session_dir) = entry
                    .get("sessionDir")
                    .or_else(|| entry.get("session_dir"))
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                {
                    let dir = PathBuf::from(session_dir);
                    let resolved = if dir.is_absolute() {
                        dir
                    } else {
                        home.join(dir)
                    };
                    if resolved.is_dir() && seen.insert(session_id.to_owned()) {
                        candidate_dirs.push((session_id.to_owned(), resolved));
                    }
                }
            }
        }

        // Also scan sessions/<workDirKey>/<sessionId> on disk in case index entries are absent.
        let sessions_root = home.join("sessions");
        if sessions_root.is_dir() {
            for group in fs::read_dir(&sessions_root)?.flatten() {
                if !group.path().is_dir() {
                    continue;
                }
                for entry in fs::read_dir(group.path())?.flatten() {
                    let path = entry.path();
                    if !path.is_dir() {
                        continue;
                    }
                    let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
                        continue;
                    };
                    if seen.insert(id.clone()) {
                        candidate_dirs.push((id, path));
                    }
                }
            }
        }

        let mut sessions = Vec::new();
        for (session_id, session_dir) in candidate_dirs {
            let Some(session) = read_session(
                &session_id,
                &session_dir,
                index_work_dirs.get(&session_id).map(String::as_str),
            ) else {
                continue;
            };
            if project_path.is_some_and(|expected| {
                !session
                    .project_path
                    .as_deref()
                    .is_some_and(|actual| paths_equal(actual, expected))
            }) {
                continue;
            }
            sessions.push(session);
        }

        sessions.sort_by_key(|session| Reverse(session.last_used_at));
        Ok(sessions)
    }

    fn build_launch_command(
        &self,
        options: &KimiLaunchOptions,
    ) -> Result<AgentLaunchSpec, Self::Error> {
        let executable = self.find_executable().ok_or(KimiError::NotInstalled)?;
        let mut command = shell_invoke(&executable.to_string_lossy());
        if let Some(session_id) = options
            .session_id
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            command.push_str(" --session ");
            command.push_str(&shell_quote(session_id));
        } else if options.continue_last {
            command.push_str(" --continue");
        }
        if let Some(model) = options
            .model
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            command.push_str(" --model ");
            command.push_str(&shell_quote(model));
        }
        match options.effort.as_deref() {
            Some("on") => command.push_str(" --thinking"),
            Some("off") => command.push_str(" --no-thinking"),
            _ => {}
        }
        match options.approval_level {
            Some(super::ApprovalLevel::Full) => {
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            Some(super::ApprovalLevel::Auto) => {
                command.push(' ');
                command.push_str(YOLO_MODE_FLAG);
            }
            Some(super::ApprovalLevel::Manual) => {}
            None if options.auto_confirm => {
                command.push(' ');
                command.push_str(AUTO_CONFIRM_FLAG);
            }
            None => {}
        }
        Ok(AgentLaunchSpec {
            command,
            executable_path: executable.to_string_lossy().into_owned(),
            base_command: None,
            initial_prompt_handled: false,
        })
    }
}

fn read_session(
    session_id: &str,
    session_dir: &Path,
    indexed_work_dir: Option<&str>,
) -> Option<AgentSession> {
    let state_path = session_dir.join("state.json");
    let wire_path = session_dir.join("agents").join("main").join("wire.jsonl");
    let state = fs::read(&state_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());

    if state.is_none() && !wire_path.is_file() {
        return None;
    }

    let work_dir = state
        .as_ref()
        .and_then(|value| {
            value
                .get("workDir")
                .or_else(|| value.get("work_dir"))
                .or_else(|| value.get("cwd"))
                .and_then(Value::as_str)
        })
        .filter(|value| !value.trim().is_empty())
        .or(indexed_work_dir)
        .map(str::to_owned);

    let last_prompt = state
        .as_ref()
        .and_then(|value| {
            value
                .get("lastPrompt")
                .or_else(|| value.get("last_prompt"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    let title = state
        .as_ref()
        .and_then(|value| value.get("title").and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| last_prompt.clone())
        .unwrap_or_else(|| DEFAULT_TITLE.to_owned());

    let model_name = state
        .as_ref()
        .and_then(|value| {
            value
                .get("model")
                .or_else(|| value.get("modelName"))
                .or_else(|| value.get("model_name"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    let modified = file_modified_ms(&wire_path)
        .or_else(|| file_modified_ms(&state_path))
        .unwrap_or_default();

    let created_at = state
        .as_ref()
        .and_then(|value| {
            parse_timestamp(value.get("createdAt").or_else(|| value.get("created_at")))
        })
        .unwrap_or(modified);
    let last_used_at = state
        .as_ref()
        .and_then(|value| {
            parse_timestamp(value.get("updatedAt").or_else(|| value.get("updated_at")))
        })
        .unwrap_or(modified.max(created_at));

    let message_count = count_wire_turns(&wire_path);
    let transcript_path = if wire_path.is_file() {
        wire_path
    } else {
        state_path
    };

    Some(AgentSession {
        id: format!("{AGENT_TYPE}:{session_id}"),
        agent_type: AGENT_TYPE.into(),
        native_session_id: session_id.to_owned(),
        account_profile_id: None,
        project_path: work_dir,
        model_name,
        title,
        summary: last_prompt,
        branch: None,
        status: "HISTORICAL".into(),
        message_count,
        transcript_path: transcript_path.to_string_lossy().into_owned(),
        created_at,
        last_used_at,
        codex_subagent: None,
    })
}

fn file_modified_ms(path: &Path) -> Option<i64> {
    path.metadata()
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as i64)
}

fn parse_timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if let Some(number) = value.as_i64() {
        return Some(if number < 10_000_000_000 {
            number * 1000
        } else {
            number
        });
    }
    let text = value.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    OffsetDateTime::parse(text, &Rfc3339)
        .ok()
        .map(|dt| (dt.unix_timestamp_nanos() / 1_000_000) as i64)
}

fn count_wire_turns(wire_path: &Path) -> u32 {
    let Ok(file) = File::open(wire_path) else {
        return 0;
    };
    let mut count = 0u32;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let event_type = value.get("type").and_then(Value::as_str).unwrap_or_default();
        if matches!(event_type, "turn.prompt" | "turn.ended") {
            count = count.saturating_add(1);
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(windows)]
    #[test]
    fn builds_kimi_launch_flags_and_reads_sessions() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = env::temp_dir().join(format!("termexo-kimi-{unique}"));
        let executable = root.join("kimi.exe");
        let home = root.join("home");
        let session_dir = home.join("sessions/work-key/sess-kimi-1");
        let wire_dir = session_dir.join("agents/main");
        fs::create_dir_all(&wire_dir).unwrap();
        fs::write(&executable, "").unwrap();
        fs::write(
            home.join("session_index.jsonl"),
            format!(
                r#"{{"sessionId":"sess-kimi-1","sessionDir":"sessions/work-key/sess-kimi-1","workDir":"D:\\dev\\Termexo"}}"#
            ),
        )
        .unwrap();
        fs::write(
            session_dir.join("state.json"),
            r#"{"title":"Implement Kimi integration","lastPrompt":"Wire Kimi Code CLI","createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-02T12:00:00Z","model":"kimi-k3-pro"}"#,
        )
        .unwrap();
        fs::write(
            wire_dir.join("wire.jsonl"),
            "{\"type\":\"turn.prompt\",\"input\":\"Wire Kimi Code CLI\"}\n{\"type\":\"turn.ended\"}\n",
        )
        .unwrap();

        let adapter = KimiAdapter::with_paths(executable, home);

        for continue_last in [false, true] {
            let launch = adapter
                .build_launch_command(&KimiLaunchOptions {
                    effort: None,
                    session_id: None,
                    model: None,
                    continue_last,
                    auto_confirm: true,
                    approval_level: None,
                })
                .unwrap();
            assert!(launch.command.ends_with(" --auto"));
            assert_eq!(launch.command.contains(" --continue"), continue_last);
            assert!(!launch.command.contains("--yolo"));
        }
        let resumed = adapter
            .build_launch_command(&KimiLaunchOptions {
                effort: None,
                session_id: Some("sess'quoted".into()),
                model: Some("kimi-k3-pro".into()),
                continue_last: true,
                auto_confirm: true,
                approval_level: None,
            })
            .unwrap();
        assert!(resumed.command.contains("--session 'sess''quoted'"));
        assert!(!resumed.command.contains("--continue"));
        assert!(resumed.command.contains("--model 'kimi-k3-pro' --auto"));

        let continued = adapter
            .build_launch_command(&KimiLaunchOptions {
                effort: None,
                session_id: None,
                model: None,
                continue_last: true,
                auto_confirm: false,
                approval_level: None,
            })
            .unwrap();
        assert!(continued.command.contains("--continue"));
        assert!(!continued.command.contains("--auto"));

        let sessions = adapter.list_sessions(Some("D:/dev/Termexo")).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].native_session_id, "sess-kimi-1");
        assert_eq!(sessions[0].title, "Implement Kimi integration");
        assert_eq!(sessions[0].model_name.as_deref(), Some("kimi-k3-pro"));
        assert_eq!(sessions[0].message_count, 2);

        let other = adapter.list_sessions(Some("D:/dev/Other")).unwrap();
        assert!(other.is_empty());

        fs::remove_dir_all(root).unwrap();
    }
}
