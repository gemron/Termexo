use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::{HookError, HookEventStore};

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
        let config = env::var_os("XDG_CONFIG_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| crate::platform::home_dir().map(|home| home.join(".config")))
            .ok_or(HookError::InvalidArguments)?;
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
}
