use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::{HookError, HookEventStore};
use crate::agent::ApprovalLevel;

const PLUGIN: &str = include_str!("amp-status.js");
// Amp discovers system plugins as *.ts. The source also runs as plain JS for offline replays.
const PLUGIN_NAME: &str = "termexo-status.ts";

impl HookEventStore {
    pub fn amp_session_directory(&self) -> PathBuf {
        self.runtime_directory.join("amp-sessions")
    }

    pub fn prepare_amp_runtime(
        &self,
        terminal_id: &str,
    ) -> Result<HashMap<String, String>, HookError> {
        let config = amp_config_dir().ok_or(HookError::InvalidArguments)?;
        install_plugin(&config.join("amp/plugins"))?;
        let directory = self.amp_session_directory();
        fs::create_dir_all(&directory)?;
        Ok(HashMap::from([
            ("TERMEXO_AMP_TERMINAL_ID".into(), terminal_id.into()),
            (
                "TERMEXO_AMP_EVENT_FILE".into(),
                self.event_file.to_string_lossy().into_owned(),
            ),
            (
                "TERMEXO_AMP_SESSION_DIR".into(),
                directory.to_string_lossy().into_owned(),
            ),
        ]))
    }

    /// Writes a per-terminal Amp settings override merged from the user's own settings file so
    /// changing approval levels never modifies `~/.config/amp/settings.json`.
    pub fn prepare_amp_settings(
        &self,
        terminal_id: &str,
        approval_level: Option<ApprovalLevel>,
    ) -> Result<Option<String>, HookError> {
        let Some(level) = approval_level else {
            return Ok(None);
        };
        if terminal_id.is_empty()
            || !terminal_id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            return Err(HookError::InvalidArguments);
        }
        let source_path = env::var_os("AMP_SETTINGS_FILE")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| amp_config_dir().map(|dir| dir.join("amp/settings.json")));
        self.write_amp_settings(terminal_id, level, source_path.as_deref()).map(Some)
    }

    fn write_amp_settings(
        &self,
        terminal_id: &str,
        level: ApprovalLevel,
        source_path: Option<&Path>,
    ) -> Result<String, HookError> {
        let base = match source_path.map(fs::read_to_string) {
            Some(Ok(raw)) => {
                let value: Value = serde_json::from_str(&raw)?;
                if !value.is_object() || value.get("amp.permissions").is_some_and(|v| !v.is_array()) {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid Amp settings").into());
                }
                Some(value)
            }
            Some(Err(error)) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => None,
        };
        let merged = merge_amp_settings(base, level);
        let target = self
            .runtime_directory
            .join(format!("amp-{terminal_id}-{}.settings.json", level.as_str()));
        let mut pending = tempfile::NamedTempFile::new_in(&self.runtime_directory)?;
        pending.write_all(&serde_json::to_vec_pretty(&merged)?)?;
        pending.persist(&target).map_err(|error| error.error)?;
        Ok(target.to_string_lossy().into_owned())
    }
}

fn amp_config_dir() -> Option<PathBuf> {
    env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| crate::platform::home_dir().map(|home| home.join(".config")))
}

fn merge_amp_settings(base: Option<Value>, level: ApprovalLevel) -> Value {
    let mut object = match base {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    object.insert(
        "amp.dangerouslyAllowAll".into(),
        Value::Bool(level == ApprovalLevel::Full),
    );
    if level == ApprovalLevel::Manual {
        let ask_bash = json!({ "tool": "Bash", "action": "ask" });
        let mut permissions = match object.remove("amp.permissions") {
            Some(Value::Array(items)) => items,
            _ => Vec::new(),
        };
        if permissions.first() != Some(&ask_bash) {
            permissions.insert(0, ask_bash);
        }
        object.insert("amp.permissions".into(), Value::Array(permissions));
    }
    Value::Object(object)
}

// Amp loads machine-local plugins at startup. Publish a whole file, even when two PTYs start
// together. An unrelated plugin or a user-edited copy must never be replaced.
fn install_plugin(directory: &Path) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let path = directory.join(PLUGIN_NAME);
    if !path.exists() {
        let mut pending = tempfile::NamedTempFile::new_in(directory)?;
        pending.write_all(PLUGIN.as_bytes())?;
        match pending.persist_noclobber(&path) {
            Ok(_) => return Ok(()),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.error),
        }
    }
    if fs::read_to_string(&path)?.replace("\r\n", "\n") == PLUGIN.replace("\r\n", "\n") {
        return Ok(());
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!("Amp plugin path is already in use: {}", path.display()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amp_plugin_install_is_idempotent_and_preserves_user_files() {
        let temp = tempfile::tempdir().unwrap();
        let plugins = temp.path().join("amp/plugins");
        let path = plugins.join(PLUGIN_NAME);
        install_plugin(&plugins).unwrap();
        install_plugin(&plugins).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), PLUGIN);
        fs::write(&path, "// local plugin").unwrap();
        assert_eq!(
            install_plugin(&plugins).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "// local plugin");
    }

    #[test]
    fn amp_approval_configuration_errors_do_not_replace_existing_settings() {
        let temp = tempfile::tempdir().unwrap();
        let store = HookEventStore::new(temp.path()).unwrap();
        let path = temp.path().join("settings.json");
        let write = |level| store.write_amp_settings("test", level, Some(&path));
        fs::write(&path, r#"{"amp.showCosts":true}"#).unwrap();
        let manual = write(ApprovalLevel::Manual).unwrap();
        let previous = fs::read(&manual).unwrap();
        let full = write(ApprovalLevel::Full).unwrap();
        assert_ne!(manual, full);
        for invalid in ["{", "[]", r#"{"amp.permissions":{}}"#] {
            fs::write(&path, invalid).unwrap();
            assert!(write(ApprovalLevel::Manual).is_err());
            assert_eq!(fs::read(&manual).unwrap(), previous);
        }
        fs::create_dir(store.runtime_directory.join("amp-test-auto.settings.json")).unwrap();
        fs::write(&path, "{}").unwrap();
        assert!(write(ApprovalLevel::Auto).is_err());
    }

    #[test]
    fn amp_settings_override_preserves_user_keys_across_approval_levels() {
        let user = json!({
            "amp.showCosts": true,
            "amp.permissions": [{ "tool": "Read", "action": "allow" }]
        });
        let full = merge_amp_settings(Some(user.clone()), ApprovalLevel::Full);
        assert_eq!(full["amp.dangerouslyAllowAll"], true);
        assert_eq!(full["amp.showCosts"], true);

        let auto = merge_amp_settings(Some(user.clone()), ApprovalLevel::Auto);
        assert_eq!(auto["amp.dangerouslyAllowAll"], false);
        assert_eq!(auto["amp.permissions"].as_array().unwrap().len(), 1);

        let manual = merge_amp_settings(Some(user), ApprovalLevel::Manual);
        assert_eq!(manual["amp.dangerouslyAllowAll"], false);
        let rules = manual["amp.permissions"].as_array().unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0], json!({ "tool": "Bash", "action": "ask" }));
    }
}
