//! portable-pty opens ConPTY with INHERIT_CURSOR. Windows waits for a reply before
//! starting the shell, even when no viewer has subscribed yet. Each fresh PTY has
//! an empty screen. Answer once here, before replay or a second window can see it.

const CURSOR: &[u8] = b"\x1b[6n";
const RESTORE: &[u8] = b"\x1b[1t";
const ATTRIBUTES: &[u8] = b"\x1b[c";

#[derive(Default)]
pub(super) struct StartupCursor {
    pending: Vec<u8>,
    restored: bool,
    expect_attributes: bool,
    done: bool,
}

impl StartupCursor {
    /// Only match the opening handshake. Subsequent queries belong to the application.
    /// The bundled OpenConsole prefixes the cursor query with a restore and asks
    /// for primary device attributes. The inbox version may send only the cursor query.
    pub(super) fn accept(&mut self, mut data: Vec<u8>, mut reply: impl FnMut(&[u8])) -> Vec<u8> {
        if self.done {
            return data;
        }
        if !self.pending.is_empty() {
            self.pending.append(&mut data);
            data = std::mem::take(&mut self.pending);
        }
        let mut display = Vec::new();
        if !self.restored && data.starts_with(RESTORE) {
            self.restored = true;
            display.extend(data.drain(..RESTORE.len()));
        }
        if !self.expect_attributes {
            if data.starts_with(CURSOR) {
                reply(b"\x1b[1;1R");
                data.drain(..CURSOR.len());
                self.expect_attributes = self.restored;
            } else if CURSOR.starts_with(&data) || (!self.restored && RESTORE.starts_with(&data)) {
                self.pending = data;
                return display;
            }
        }
        if self.expect_attributes {
            if data.starts_with(ATTRIBUTES) {
                // Match xterm's primary device attributes for TERM=xterm-256color.
                reply(b"\x1b[?1;2c");
                data.drain(..ATTRIBUTES.len());
            } else if ATTRIBUTES.starts_with(&data) {
                self.pending = data;
                return display;
            }
        }
        self.done = true;
        if display.is_empty() {
            data
        } else {
            display.extend(data);
            display
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "desktop"))]
    #[test]
    fn headless_shell_runs_before_a_browser_attaches() {
        use crate::headless::runtime::Host;
        use crate::pty::{PtyManager, RemoteEventHub};
        use std::time::{Duration, Instant};

        let directory = tempfile::tempdir().unwrap();
        let host = Host::default();
        let manager = PtyManager::new(std::sync::Arc::new(RemoteEventHub::new()));
        let request = serde_json::from_value(serde_json::json!({
            "terminalId": "no-viewer", "shell": "powershell.exe",
            "workingDirectory": directory.path(), "cols": 80, "rows": 24,
            "command": "Write-Output ('ready-' + (20 + 17))", "hideInitialCommand": true
        }))
        .unwrap();
        assert!(manager
            .start(request, host.handle(), Default::default())
            .unwrap());
        let until = Instant::now() + Duration::from_secs(15);
        let output = loop {
            let output = manager.read_scrollback("no-viewer").unwrap().data;
            if output.contains("ready-37") || Instant::now() >= until {
                break output;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        manager.close("no-viewer").unwrap();
        assert!(
            output.contains("ready-37"),
            "shell did not answer: {output:?}"
        );
        assert!(!output.contains("\x1b[6n"));
    }

    #[test]
    fn starts_without_a_viewer_and_leaves_later_queries_alone() {
        for (input, expected, response) in [
            ("\x1b[6n$ \x1b[6n", "$ \x1b[6n", "\x1b[1;1R"),
            (
                "\x1b[1t\x1b[6n\x1b[c\x1b[?1004h$ \x1b[c",
                "\x1b[1t\x1b[?1004h$ \x1b[c",
                "\x1b[1;1R\x1b[?1;2c",
            ),
            ("\x1b[1t\x1b[6nPrompt", "\x1b[1tPrompt", "\x1b[1;1R"),
            ("\x1b[1;1H\x1b[6n", "\x1b[1;1H\x1b[6n", ""),
            ("app\x1b[6n", "app\x1b[6n", ""),
        ] {
            for size in 1..=input.len() {
                let mut cursor = StartupCursor::default();
                let mut replies = Vec::new();
                let mut display = Vec::new();
                for chunk in input.as_bytes().chunks(size) {
                    display.extend(
                        cursor.accept(chunk.to_vec(), |reply| replies.extend_from_slice(reply)),
                    );
                }
                assert_eq!(display, expected.as_bytes());
                assert_eq!(replies, response.as_bytes());
            }
        }
    }
}
