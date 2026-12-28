//! A capability for one already-running PTY. Holding a link must not keep the
//! process alive, or follow a replacement that reuses a tab id or revision.
use super::{lock_recovering, OutputHistory, PtyManager};
use serde::Serialize;
use std::io::Write;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, Weak,
};
use std::time::Duration;

pub(crate) const CLOSED: &str = "terminal_closed";
const RECENT_LINES: usize = 160;

#[derive(Clone)]
pub(crate) struct MailTerminal {
    history: Weak<Mutex<OutputHistory>>,
    writer: Weak<Mutex<Box<dyn Write + Send>>>,
    stopped: Weak<AtomicBool>,
}

#[derive(Serialize)]
pub(crate) struct MailScreen {
    pub sequence: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

impl PtyManager {
    pub(crate) fn mail_terminal(&self, id: &str) -> Option<MailTerminal> {
        let sessions = lock_recovering(&self.sessions);
        let session = sessions.get(id)?;
        let terminal = MailTerminal {
            history: std::sync::Arc::downgrade(&session.history),
            writer: std::sync::Arc::downgrade(&session.writer),
            stopped: std::sync::Arc::downgrade(&session.stop_requested),
        };
        terminal.live().then_some(terminal)
    }
}

impl MailTerminal {
    pub(crate) fn live(&self) -> bool {
        self.stopped
            .upgrade()
            .is_some_and(|s| !s.load(Ordering::Acquire))
            && self.writer.strong_count() != 0
            && self.history.strong_count() != 0
    }

    pub(crate) fn screen(&self, since: Option<u64>) -> Result<MailScreen, &'static str> {
        let history = self.history.upgrade().ok_or(CLOSED)?;
        let mut history = lock_recovering(&history);
        if !self.live() {
            return Err(CLOSED);
        }
        let sequence = history.last_sequence;
        let alternate = history.modes.alternate_screen;
        let text = if since == Some(sequence) {
            None
        } else {
            // Only rendered text reaches the reply page. Never forward terminal
            // escape sequences, clickable links, file actions or clipboard requests.
            Some(
                history
                    .guard("reading the mail screen", |history| {
                        let screen = &history.screen;
                        let skip = screen.lines().count().saturating_sub(if alternate {
                            screen.view().count()
                        } else {
                            RECENT_LINES
                        });
                        screen
                            .lines()
                            .skip(skip)
                            .map(|l| l.text().trim_end().to_string())
                            .collect::<Vec<_>>()
                            .join("\n")
                            .trim_end()
                            .to_string()
                    })
                    .ok_or("screen_unavailable")?,
            )
        };
        Ok(MailScreen { sequence, text })
    }

    pub(crate) fn reply(
        &self,
        action: &str,
        text: &str,
        agent: &str,
        valid: impl Fn() -> bool,
    ) -> Result<(), &'static str> {
        let data = match action {
            "up" => "\x1b[A",
            "down" => "\x1b[B",
            "left" => "\x1b[D",
            "right" => "\x1b[C",
            "enter" => "\r",
            "escape" => "\x1b",
            "tab" => "\t",
            "backspace" => "\x7f",
            "text"
                if !text.trim().is_empty()
                    && text.len() <= 16 * 1024
                    && !text.chars().any(|c| c.is_control() && c != '\n') =>
            {
                text
            }
            _ => return Err("invalid_reply"),
        };
        let paste = action == "text"
            && data.contains('\n')
            && self
                .history
                .upgrade()
                .is_some_and(|h| lock_recovering(&h).modes.enabled.contains(&2004));
        if data.contains('\n') && !paste {
            return Err("single_line_required");
        }
        let writer = self.writer.upgrade().ok_or(CLOSED)?;
        let mut writer = lock_recovering(&writer);
        if !self.live() || !valid() {
            return Err(CLOSED);
        }
        let frame = if paste {
            format!("\x1b[200~{data}\x1b[201~")
        } else {
            data.to_owned()
        };
        writer
            .write_all(frame.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| CLOSED)?;
        if action == "text" {
            // Match the mobile workbench. Agent TUIs may treat an Enter in the
            // same chunk as part of a paste. This runs on a blocking thread.
            // Keep the pair ordered, including against other PTY writers.
            let settle_ms = match (paste, agent) {
                (false, _) => 40,
                (true, "codex") => 350,
                (true, _) => 120,
            };
            std::thread::sleep(Duration::from_millis(settle_ms));
            if !self.live() || !valid() {
                return Err(CLOSED);
            }
            writer
                .write_all(b"\r")
                .and_then(|_| writer.flush())
                .map_err(|_| CLOSED)?;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) fn fixture() -> (MailTerminal, impl Sized, std::sync::Arc<Mutex<Vec<u8>>>) {
    use std::sync::Arc;
    struct Capture(Arc<Mutex<Vec<u8>>>);
    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let captured = Arc::new(Mutex::new(vec![]));
    let writer: super::SharedWriter = Arc::new(Mutex::new(Box::new(Capture(captured.clone()))));
    let stopped = Arc::new(AtomicBool::new(false));
    let mut history = OutputHistory::new(80, 24);
    history.push(b"Agent \x1b[1;34mneeds your input\x1b[m\r\n> ");
    let history = Arc::new(Mutex::new(history));
    let handle = MailTerminal {
        history: Arc::downgrade(&history),
        writer: Arc::downgrade(&writer),
        stopped: Arc::downgrade(&stopped),
    };
    (handle, (writer, stopped, history), captured)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn erase_saved_lines_also_clears_the_reply_page_history() {
        let (target, _owner, _) = fixture();
        let history = target.history.upgrade().unwrap();
        lock_recovering(&history).push(&b"old output\r\n".repeat(36));
        let old = target.screen(None).unwrap();
        assert!(old.text.unwrap().contains("old output"));
        lock_recovering(&history).push(b"\x1b[H\x1b[2J\x1b[3Jnew prompt");
        let new = target.screen(Some(old.sequence)).unwrap();
        assert_eq!(new.text.as_deref(), Some("new prompt"));
    }

    #[test]
    fn submits_pastes_separately_and_rechecks_the_lease_before_enter() {
        let (target, _owner, input) = fixture();
        target
            .history
            .upgrade()
            .unwrap()
            .lock()
            .unwrap()
            .push(b"\x1b[?2004h");
        target
            .reply("text", "first\nsecond", "claude", || true)
            .unwrap();
        assert_eq!(*input.lock().unwrap(), b"\x1b[200~first\nsecond\x1b[201~\r");
        input.lock().unwrap().clear();
        let valid = std::cell::Cell::new(true);
        assert!(target
            .reply("text", "draft", "codex", || valid.replace(false))
            .is_err());
        assert_eq!(*input.lock().unwrap(), b"draft");
    }

    #[test]
    fn only_rendered_text_and_a_single_explicit_submission_reach_the_link() {
        let (target, owner, input) = fixture();
        let screen = target.screen(None).unwrap();
        assert_eq!(screen.text.unwrap(), "Agent needs your input\n>");
        assert!(target.screen(Some(screen.sequence)).unwrap().text.is_none());
        assert!(target
            .reply("text", "skip\nsecond command", "codex", || true)
            .is_err());
        assert!(target
            .reply("text", "escape\x1b[A", "codex", || true)
            .is_err());
        assert!(target.reply("text", "expired", "codex", || false).is_err());
        target.reply("up", "", "codex", || true).unwrap();
        target.reply("text", "回答", "codex", || true).unwrap();
        assert_eq!(*input.lock().unwrap(), "\x1b[A回答\r".as_bytes());
        drop(owner);
        assert!(!target.live());
        assert!(target.reply("enter", "", "codex", || true).is_err());
        assert!(target.screen(None).is_err());
    }
}
