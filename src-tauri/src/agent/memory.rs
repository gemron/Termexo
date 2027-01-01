//! Personal instructions are held in the consume-once launch store. Neither the
//! serializable command nor the shell's history ever contains the Markdown.
use super::AgentLaunchSpec;
use crate::platform::shell_quote;
use std::io::Write;
use std::path::Path;
use tempfile::NamedTempFile;

pub struct Instructions {
    agent: &'static str,
    base: String,
    payload: String,
    batch: bool,
}

fn codex_config(text: &str) -> String {
    use std::fmt::Write;
    // A TOML string rather than a literal CLI prompt. Escape shell metacharacters
    // and whitespace even inside quotes, because .cmd shims reparse their arguments.
    let mut config = String::from("developer_instructions=\"");
    for ch in text.chars() {
        if ch.is_ascii() && !(ch.is_ascii_alphanumeric() || "-_:./,".contains(ch)) {
            write!(config, "\\u{:04x}", ch as u32).unwrap();
        } else {
            config.push(ch);
        }
    }
    config.push('"');
    config
}

impl Instructions {
    pub fn prepare(
        agent: &'static str,
        spec: &AgentLaunchSpec,
        memory: Option<String>,
    ) -> Result<Option<Self>, String> {
        let Some(text) = memory.filter(|v| !v.trim().is_empty()) else {
            return Ok(None);
        };
        if text.contains('\0') {
            return Err("memory.invalidText".into());
        }
        let batch = cfg!(windows)
            && Path::new(&spec.executable_path)
                .extension()
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
                });
        let payload = match agent {
            "claude" | "pi" => text,
            "codex" => codex_config(&text),
            "grok" if !batch => text,
            _ => return Err("memory.unavailable".into()),
        };
        let base = spec.base_command.as_ref().unwrap_or(&spec.command).clone();
        // The native CLI must still receive one complete argument. Reject explicitly
        // at the platform boundary rather than silently losing the end of a note.
        if matches!(agent, "codex" | "grok") {
            let size = if cfg!(windows) {
                (payload.encode_utf16().count() + base.encode_utf16().count()) * 2
            } else {
                payload.len() + base.len()
            };
            let limit = if batch {
                14_000
            } else if cfg!(windows) {
                55_000
            } else {
                120_000
            };
            if size > limit {
                return Err("memory.argumentLimit".into());
            }
        }
        Ok(Some(Self {
            agent,
            base,
            payload,
            batch,
        }))
    }

    pub fn stage(
        self,
        agent: Option<&str>,
        command: Option<&str>,
    ) -> Result<(String, NamedTempFile), String> {
        if agent != Some(self.agent) || command != Some(self.base.as_str()) {
            return Err("memory.launchChanged".into());
        }
        let mut file = tempfile::Builder::new()
            .prefix("termexo-instructions-")
            .suffix(".md")
            .tempfile()
            .map_err(|e| e.to_string())?;
        file.write_all(self.payload.as_bytes())
            .map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        let path = file.path().to_str().ok_or("memory.invalidPath")?;
        if path.contains(['\n', '\r', '‘', '’', '“', '”'])
            || (self.batch && path.contains(['%', '&', '!', '|', '<', '>', '^']))
        {
            return Err("memory.invalidPath".into());
        }
        let quoted = shell_quote(path);
        let suffix = match self.agent {
            "claude" => format!(" --append-system-prompt-file {quoted}"),
            "pi" => format!(" --append-system-prompt {quoted}"),
            "codex" | "grok" => {
                let flag = if self.agent == "codex" {
                    "-c"
                } else {
                    "--rules"
                };
                #[cfg(windows)]
                {
                    let read = format!("[System.IO.File]::ReadAllText({quoted})");
                    let legacy = format!(r#"{read}.Replace('"','\"')"#);
                    // PowerShell 7.3+ preserves embedded double quotes for native
                    // programs. Batch files still use legacy parsing by default.
                    let value = if self.batch {
                        format!("({legacy})")
                    } else {
                        format!("$(if ($PSNativeCommandArgumentPassing -in 'Standard','Windows') {{ {read} }} else {{ {legacy} }})")
                    };
                    format!(" {flag} {value}")
                }
                #[cfg(not(windows))]
                {
                    format!(" {flag} \"$(cat {quoted})\"")
                }
            }
            _ => return Err("memory.unavailable".into()),
        };
        Ok((suffix, file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> AgentLaunchSpec {
        AgentLaunchSpec {
            command: "agent --model a".into(),
            executable_path: "agent.exe".into(),
            base_command: None,
            initial_prompt_handled: false,
        }
    }

    #[test]
    fn unsafe_characters_round_trip_as_one_toml_value() {
        let original = "标题\n\"quotes\" ' \\ $() | & <file> ^ % ! \r\n🧩";
        let value = codex_config(original);
        assert!(!value.contains(['\n', '\r', ' ', '&', '|', '$', '%']));
        let parsed = toml::from_str::<toml::Table>(&value).unwrap();
        assert_eq!(parsed["developer_instructions"].as_str(), Some(original));
    }

    #[test]
    fn instructions_are_private_one_shot_files_matched_to_the_exact_command() {
        for (agent, flag) in [
            ("claude", "--append-system-prompt-file"),
            ("pi", "--append-system-prompt"),
            ("codex", "-c"),
            ("grok", "--rules"),
        ] {
            let spec = spec();
            assert!(Instructions::prepare(agent, &spec, None).unwrap().is_none());
            let secret = "一条笔记\\ hello ' \"\r\n\n";
            let prepare = || {
                Instructions::prepare(agent, &spec, Some(secret.into()))
                    .unwrap()
                    .unwrap()
            };
            assert!(prepare().stage(Some(agent), Some("other")).is_err());
            let (argument, temp) = prepare().stage(Some(agent), Some(&spec.command)).unwrap();
            let path = temp.path().to_owned();
            assert!(!argument.contains(secret));
            assert!(!serde_json::to_string(&spec).unwrap().contains("笔记"));
            assert!(argument.starts_with(&format!(" {flag} ")));
            let contents = std::fs::read_to_string(&path).unwrap();
            if agent == "codex" {
                assert_eq!(
                    toml::from_str::<toml::Table>(&contents).unwrap()["developer_instructions"]
                        .as_str(),
                    Some(secret)
                );
            } else {
                assert_eq!(contents, secret);
            }
            drop(temp);
            assert!(!path.exists());
        }
    }
}
