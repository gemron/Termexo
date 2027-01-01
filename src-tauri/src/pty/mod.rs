pub mod backend;
mod clipboard_image;
mod colour_query;
pub(crate) mod mail;
#[cfg(windows)]
mod startup_cursor;
#[cfg(unix)]
mod unix_lifecycle;
#[cfg(windows)]
mod windows_lifecycle;

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
#[cfg(unix)]
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use crate::runtime::AppHandle;
use avt::parser::{EdScope, Function, Parser};
use avt::terminal::{BufferType, Terminal};
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::commands::terminal::{TerminalStartRequest, TerminalStartResult};
use crate::pty::colour_query::{ColourQueryResponder, InvalidColour, TerminalPalette};
use crate::remote::{
    RemoteEventHub, EVENT_TERMINAL_EXIT, EVENT_TERMINAL_OUTPUT, EVENT_TERMINAL_RESIZED,
};

/// How much of what has scrolled off a terminal is kept for a client that attaches or reloads.
///
/// Counted in lines rather than bytes, because what is kept is the screen itself: a line costs
/// what its characters cost, where the stream that drew it also cost every redraw of it.
///
/// A kept line is a row of cells, not the text of one, so the budget is real memory: at a wide
/// desktop grid this is roughly 4.5 MB per terminal, and every open terminal pays it. Six hundred
/// lines is around twenty screens on a phone and a handful on a desktop, which is as far back as
/// anyone scrolls after a reload.
const MAX_SCROLLBACK_ROWS: usize = 600;

/// Ends a replayed line, clearing the attributes so they cannot bleed into the line after it.
const END_OF_LINE: &str = "\x1b[m\r\n";
const RESET_ATTRIBUTES: &str = "\x1b[m";
const ENTER_ALTERNATE_SCREEN: &str = "\x1b[?1049h";
const HIDE_CURSOR: &str = "\x1b[?25l";

/// The private modes a reloading client has to be put back into.
///
/// The screen model tracks what was drawn, not how the terminal reports input, so these are read
/// off the stream instead. They are the ones that change what a keypress or a click becomes:
/// mouse reporting in each encoding an agent might ask for, focus reporting, and bracketed paste.
/// Losing the mouse ones is what stops a phone scrolling an agent's viewer after a reload.
const TRACKED_PRIVATE_MODES: &[u16] = &[1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 2004];

/// Longest unfinished escape sequence held back for the read that completes it.
///
/// A mode sequence is a dozen bytes at most; anything longer is not one being split across reads,
/// so holding it would only grow without bound on output that never completes a sequence.
const MAX_PENDING_SEQUENCE: usize = 64;

/// Puts the keypad back into application mode, which the screen model does not restore either.
const APPLICATION_KEYPAD: &str = "\x1b=";

/// Grid a terminal falls back to when no viewer has claimed a size, matching the VT default.
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;

/// A terminal whose process is still running, as a loading client needs to see it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTerminal {
    pub terminal_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub runtime_revision: u64,
}

#[derive(Debug, Error)]
pub enum PtyError {
    #[error("terminal {0} was not found")]
    NotFound(String),
    #[error("failed to create PTY: {0}")]
    Open(String),
    #[error("failed to start shell: {0}")]
    Spawn(String),
    #[error("PTY operation failed: {0}")]
    Backend(String),
    #[error("terminal I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    InvalidColour(#[from] InvalidColour),
}

/// The PTY's input, shared by the viewers typing into it and the reader answering colour queries.
type SharedWriter = Arc<Mutex<Box<dyn Write + Send>>>;

/// The colours each terminal is drawn in, by terminal id.
type Palettes = Arc<Mutex<HashMap<String, TerminalPalette>>>;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutputEvent {
    terminal_id: String,
    runtime_revision: u64,
    /// Position of this chunk in the terminal's output stream. A client that just replayed the
    /// scrollback uses it to drop the live events the replay already contained.
    sequence: u64,
    data: String,
}

/// Reports that a terminal's process ended, so the UI stops presenting it as running.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExitEvent {
    terminal_id: String,
    runtime_revision: u64,
    exit_code: i32,
    success: bool,
    intentional: bool,
}

/// Omitting this argument keeps the full ANSI replay used by the desktop and older clients.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ScrollbackRequest {
    Screen {
        #[serde(default, rename = "includeScrollback")]
        include_scrollback: bool,
    },
    Resume {
        stream: String,
        sequence: u64,
    },
    History,
}

/// What a client needs to catch up with a terminal it was not connected to.
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalScrollback {
    /// Independent of revision counters that can be reused after restarting a host.
    #[serde(skip_serializing_if = "Option::is_none")]
    instance_id: Option<String>,
    /// ANSI redraw, missed output when delta is set, or plain text for the history reader.
    pub data: String,
    /// Sequence of the last chunk contained in `data`.
    pub sequence: u64,
    pub runtime_revision: u64,
    /// The grid that produced this screen or delta. A suspended viewer may have missed a resize.
    #[serde(skip_serializing_if = "Option::is_none")]
    grid: Option<TerminalViewport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stream: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    delta: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    history_rows: Option<usize>,
}

impl TerminalScrollback {
    /// A terminal the backend does not know about replays as nothing at all.
    pub fn empty() -> Self {
        Self::default()
    }
}

// Keep recent PTY reads only after a remote viewer has requested a screen. Bounding the
// chunk count as well as bytes prevents one-byte writes from growing an unbounded queue.
const MAX_RESUME_BYTES: usize = 64 * 1024;
const MAX_RESUME_CHUNKS: usize = 256;

struct ResumeWindow {
    stream: String,
    chunks: VecDeque<String>,
    bytes: usize,
}

impl ResumeWindow {
    fn new() -> Option<Self> {
        // A new process or grid must never accept a cursor from the previous one, even
        // when it has the same terminal id, revision and sequence after a host restart.
        Some(Self {
            stream: termexo_relay_protocol::secret::random_base64url(16).ok()?,
            chunks: VecDeque::new(),
            bytes: 0,
        })
    }

    fn push(&mut self, text: String) {
        self.bytes += text.len();
        self.chunks.push_back(text);
        while self.bytes > MAX_RESUME_BYTES || self.chunks.len() > MAX_RESUME_CHUNKS {
            self.bytes -= self.chunks.pop_front().unwrap().len();
        }
    }

    fn missing(&self, stream: &str, sequence: u64, last: u64) -> Option<String> {
        let count = last.checked_sub(sequence)?;
        if stream != self.stream || count > self.chunks.len() as u64 {
            return None;
        }
        Some(
            self.chunks
                .iter()
                .skip(self.chunks.len() - count as usize)
                .map(String::as_str)
                .collect(),
        )
    }
}

/// The input modes a reloading client has to be put back into.
///
/// The screen model describes what was drawn; it does not describe how the terminal reports a
/// click, a paste or a keypad key. Those are read off the output stream here, because a client
/// that comes back without them looks fine and behaves wrongly — a phone silently loses the
/// ability to scroll an agent's viewer.
#[derive(Default)]
struct InputModes {
    enabled: std::collections::BTreeSet<u16>,
    keypad_application: bool,
    /// Whether a program has taken the alternate screen, which decides whether history is shown
    /// behind it. The screen model does not report this either.
    alternate_screen: bool,
    /// A sequence cut in half by the end of a read, kept for the read that finishes it.
    carry: Vec<u8>,
}

impl InputModes {
    /// Reads the mode changes out of one chunk of terminal output.
    fn observe(&mut self, chunk: &[u8]) {
        let mut data = std::mem::take(&mut self.carry);
        data.extend_from_slice(chunk);
        let mut index = 0;
        while let Some(offset) = data[index..].iter().position(|byte| *byte == 0x1b) {
            let start = index + offset;
            match self.read_sequence(&data[start..]) {
                Some(used) => index = start + used,
                None => {
                    if data.len() - start <= MAX_PENDING_SEQUENCE {
                        self.carry = data[start..].to_vec();
                    }
                    return;
                }
            }
        }
    }

    /// Applies one sequence and reports its length, or `None` when the read ended inside it.
    fn read_sequence(&mut self, data: &[u8]) -> Option<usize> {
        match data.get(1)? {
            b'=' => {
                self.keypad_application = true;
                Some(2)
            }
            b'>' => {
                self.keypad_application = false;
                Some(2)
            }
            b'[' => self.read_csi(data),
            // Every other sequence is one this does not track. Stepping over the escape byte is
            // enough, because the scan only ever looks for the next one.
            _ => Some(1),
        }
    }

    fn read_csi(&mut self, data: &[u8]) -> Option<usize> {
        let private = data.get(2)? == &b'?';
        let params_start = if private { 3 } else { 2 };
        let mut index = params_start;
        loop {
            let byte = *data.get(index)?;
            if byte.is_ascii_digit() || byte == b';' {
                index += 1;
                continue;
            }
            if private && (byte == b'h' || byte == b'l') {
                let enable = byte == b'h';
                for part in data[params_start..index].split(|byte| *byte == b';') {
                    if let Some(mode) = std::str::from_utf8(part).ok().and_then(|t| t.parse().ok())
                    {
                        self.set(mode, enable);
                    }
                }
            }
            return Some(index + 1);
        }
    }

    fn set(&mut self, mode: u16, enable: bool) {
        // Both spellings of the alternate screen are tracked on their own, because entering it is
        // written once, ahead of the grid, rather than restored alongside the input modes.
        if matches!(mode, 1047 | 1049) {
            self.alternate_screen = enable;
            return;
        }
        if !TRACKED_PRIVATE_MODES.contains(&mode) {
            return;
        }
        if enable {
            self.enabled.insert(mode);
        } else {
            self.enabled.remove(&mode);
        }
    }

    /// The sequences that put a terminal that has seen nothing into these modes.
    fn formatted(&self) -> String {
        let mut out = String::new();
        if self.keypad_application {
            out.push_str(APPLICATION_KEYPAD);
        }
        for mode in &self.enabled {
            out.push_str(&format!("\x1b[?{mode}h"));
        }
        out
    }
}

/// The SGR parameters that select one colour, as a foreground or a background.
fn colour_parameters(colour: avt::Color, background: bool) -> String {
    let base: u16 = if background { 40 } else { 30 };
    match colour {
        avt::Color::Indexed(index) if index < 8 => format!("{}", base + u16::from(index)),
        avt::Color::Indexed(index) if index < 16 => format!("{}", base + 60 + u16::from(index - 8)),
        avt::Color::Indexed(index) => format!("{};5;{index}", base + 8),
        avt::Color::RGB(rgb) => format!("{};2;{};{};{}", base + 8, rgb.r, rgb.g, rgb.b),
    }
}

/// The sequence that selects a pen, written from a known-reset state so it never inherits.
fn pen_sequence(pen: &avt::Pen) -> String {
    if pen.is_default() {
        return RESET_ATTRIBUTES.to_owned();
    }
    let mut parts = vec![String::from("0")];
    for (active, code) in [
        (pen.is_bold(), "1"),
        (pen.is_faint(), "2"),
        (pen.is_italic(), "3"),
        (pen.is_underline(), "4"),
        (pen.is_blink(), "5"),
        (pen.is_inverse(), "7"),
        (pen.is_strikethrough(), "9"),
    ] {
        if active {
            parts.push(code.to_owned());
        }
    }
    if let Some(colour) = pen.foreground() {
        parts.push(colour_parameters(colour, false));
    }
    if let Some(colour) = pen.background() {
        parts.push(colour_parameters(colour, true));
    }
    format!("\x1b[{}m", parts.join(";"))
}

/// One line of history, with the attributes it was drawn in, clipped to the grid's width.
///
/// A line kept from before a resize stays as wide as the grid it was written for, so writing it
/// out in full would wrap onto a second line in a narrower terminal — and every wrapped line
/// pushes what follows down, including the visible grid the redraw has to land exactly on.
fn line_sequence(line: &avt::Line, cols: u16) -> String {
    let mut out = String::new();
    let mut current: Option<avt::Pen> = None;
    let mut width = 0usize;
    for cell in line.cells() {
        // A wide character owns two cells and the second holds no character of its own; writing
        // it would put a stray space after every wide glyph.
        if cell.width() == 0 {
            continue;
        }
        width += usize::from(cell.width());
        if width > usize::from(cols) {
            break;
        }
        if current.as_ref() != Some(cell.pen()) {
            out.push_str(&pen_sequence(cell.pen()));
            current = Some(cell.pen().clone());
        }
        out.push(cell.char());
    }
    out
}

/// The screen a terminal is showing, kept so a client can be handed the picture rather than the
/// instructions that painted it.
///
/// Replaying the raw output stream cannot be made to work. The buffer has to be bounded, and a cut
/// anywhere leaves the replay starting mid-frame: the cursor position, character attributes,
/// scroll region and screen mode that everything after the cut was written against all sit in the
/// part that was dropped. The client's emulator runs those instructions against whatever it
/// happens to have instead, which is what put duplicated frames, misplaced cursors and rewrapped
/// lines on a reloaded page.
///
/// Parsing the stream here keeps one screen that is always whole, and [`OutputHistory::snapshot`]
/// describes it as a redraw that stands on its own. A resize costs nothing either: the screen is
/// re-laid out at the new grid the way the terminal in front of the user is, rather than being
/// thrown away for having been drawn at the old one.
struct OutputHistory {
    parser: Parser,
    screen: Terminal,
    /// Tracked separately because the screen model does not describe how input is reported.
    modes: InputModes,
    /// Rejoins a character split across two reads, because the screen is fed text, not bytes.
    text: Utf8Reassembler,
    last_sequence: u64,
    resume: Option<ResumeWindow>,
    /// The grid the screen is kept at, so it can be rebuilt without asking a parser that panicked.
    rows: u16,
    cols: u16,
}

impl OutputHistory {
    fn new(cols: u16, rows: u16) -> Self {
        let (rows, cols) = (rows.max(1), cols.max(1));
        Self {
            parser: Parser::new(),
            screen: Self::build_screen(rows, cols),
            modes: InputModes::default(),
            text: Utf8Reassembler::default(),
            last_sequence: 0,
            resume: None,
            rows,
            cols,
        }
    }

    fn build_screen(rows: u16, cols: u16) -> Terminal {
        Terminal::new(
            (usize::from(cols), usize::from(rows)),
            Some(MAX_SCROLLBACK_ROWS),
        )
    }

    fn draw(&mut self, text: &str) {
        // avt 0.18 parses ED 3 but ignores it in Terminal::execute. Use its streaming
        // parser so a clear can straddle reads or precede new scrollback in this read.
        for ch in text.chars() {
            let Some(op) = self.parser.feed(ch) else {
                continue;
            };
            if matches!(op, Function::Ed(EdScope::SavedLines)) {
                self.erase_saved_lines();
            } else {
                self.screen.execute(op);
            }
        }
        // Mirror Vt::feed_str's scrollback limit. We do not consume the evicted rows.
        drop(self.screen.gc());
    }

    fn erase_saved_lines(&mut self) {
        // The alternate buffer has no scrollback. Its clear must leave the shell intact.
        if self.screen.active_buffer_type() != BufferType::Primary {
            return;
        }
        // A reconnect must not receive a suffix containing output from before the clear.
        self.resume = None;
        if self.screen.lines().nth(usize::from(self.rows)).is_none() {
            return;
        }
        // avt exposes no in-place erase. Its state dump includes the visible grid,
        // wrap flags, cursor, pen and modes, but deliberately omits scrolled-off rows.
        let mut fresh = Self::build_screen(self.rows, self.cols);
        for op in self.screen.dump() {
            fresh.execute(op);
        }
        self.screen = fresh;
    }

    /// Runs an operation against the parsed screen, rebuilding the screen if the parser panics.
    ///
    /// A terminal model is a large state machine with invariants a resize can break, and one that
    /// asserts them rather than repairing them takes the whole terminal down with it: an unwind
    /// poisons the mutex the screen lives behind, and a poisoned mutex is permanent — every later
    /// read fails, so the terminal never redraws again while its PTY keeps running with nothing
    /// able to reach it. That is how a terminal ended up showing an empty screen marked "stopped"
    /// with its agent still alive.
    ///
    /// Discarding one terminal's scrollback is the cheaper failure by a wide margin, so the screen
    /// is started again at the same grid and the terminal carries on.
    fn guard<T>(&mut self, during: &str, operation: impl FnOnce(&mut Self) -> T) -> Option<T> {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| operation(self))) {
            Ok(value) => Some(value),
            Err(_) => {
                tracing::warn!(
                    during,
                    rows = self.rows,
                    cols = self.cols,
                    "terminal screen parser panicked; its scrollback was discarded"
                );
                self.parser = Parser::new();
                self.screen = Self::build_screen(self.rows, self.cols);
                self.resume = None;
                None
            }
        }
    }

    /// Draws a chunk onto the screen and returns the sequence assigned to it.
    ///
    /// The sequence advances even when the draw failed, because the chunk was still published to
    /// every client; a client that reads the screen afterwards must not be told it is older.
    fn push(&mut self, chunk: &[u8]) -> u64 {
        let alternate = self.modes.alternate_screen;
        self.modes.observe(chunk);
        // The screen is fed text rather than bytes, so the half of a character that arrived in
        // this read waits for the read that finishes it. Decoding each half on its own would turn
        // both into replacement characters and lose the character from the screen entirely — and a
        // full-width one occupies two columns where its replacement occupies one, so everything
        // after it on the line would shift as well.
        let complete = self.text.accept(chunk);
        let text = String::from_utf8_lossy(&complete).into_owned();
        if self
            .guard("drawing output", |history| history.draw(&text))
            .is_none()
        {
            // The rebuilt screen has never seen this chunk, and it is the newest thing the
            // terminal drew, so it is worth starting the fresh screen from.
            self.guard("redrawing output after a reset", |history| {
                history.draw(&text)
            });
        }
        if alternate != self.modes.alternate_screen {
            self.resume = None;
        } else if let Some(window) = &mut self.resume {
            window.push(text);
        }
        self.last_sequence += 1;
        self.last_sequence
    }

    /// Follows the PTY's grid, so a replay is always drawn for the size the client will show it at.
    fn resize(&mut self, cols: u16, rows: u16) {
        if (self.cols, self.rows) != (cols.max(1), rows.max(1)) {
            self.resume = None;
        }
        self.rows = rows.max(1);
        self.cols = cols.max(1);
        let (rows, cols) = (self.rows, self.cols);
        self.guard("resizing the screen", |history| {
            history.screen.resize(usize::from(cols), usize::from(rows));
            drop(history.screen.gc());
        });
    }

    /// Describes the screen as output that reproduces it on a terminal that has seen nothing.
    ///
    /// The lines are written in the order the terminal produced them — what has scrolled off
    /// first, then the visible grid — so the client's own scrollback ends up holding the history
    /// exactly as this one does. The visible grid, the cursor and the alternate screen come from
    /// the parser's own dump; the input modes are appended because it does not track them.
    fn snapshot(&mut self, runtime_revision: u64) -> TerminalScrollback {
        self.read(runtime_revision, None)
    }

    fn read(
        &mut self,
        runtime_revision: u64,
        request: Option<ScrollbackRequest>,
    ) -> TerminalScrollback {
        let mut result = TerminalScrollback {
            sequence: self.last_sequence,
            runtime_revision,
            ..Default::default()
        };
        let alternate = self.modes.alternate_screen;
        if matches!(request, Some(ScrollbackRequest::History)) {
            // A separate, selectable text view lets live output continue during a slow read.
            // Don't expose the primary buffer while a full-screen program owns the terminal.
            if !alternate {
                result.data = self
                    .guard("reading terminal history", |history| {
                        let mut text = String::new();
                        for line in history.screen.lines() {
                            text.push_str(line.text().trim_end());
                            text.push('\n');
                        }
                        text.truncate(text.trim_end().len());
                        text
                    })
                    .unwrap_or_default();
            }
            return result;
        }
        // Read dimensions under the same history lock as the cursor, content and sequence.
        // Plain history and the legacy desktop replay keep their existing wire format.
        let remote_envelope = request.is_some();
        let screen_only = matches!(
            request,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false
            }) | Some(ScrollbackRequest::Resume { .. })
        );
        if remote_envelope {
            result.grid = Some(TerminalViewport {
                cols: self.cols,
                rows: self.rows,
            });
        }
        if let (Some(ScrollbackRequest::Resume { stream, sequence }), Some(window)) =
            (&request, &self.resume)
        {
            if let Some(data) = window.missing(stream, *sequence, self.last_sequence) {
                result.stream = Some(window.stream.clone());
                result.delta = true;
                result.data = data;
                return result;
            }
        }
        let modes = self.modes.formatted();
        // Reading the screen walks it the same way drawing does, so it is guarded the same way:
        // a redraw that cannot be produced costs this client its history, not the terminal.
        if let Some((data, history_rows)) = self.guard("reading the screen", |history| {
            let screen = &history.screen;
            let history_rows = if alternate {
                0
            } else {
                screen.lines().count().saturating_sub(screen.view().count())
            };
            (
                Self::encode(screen, &modes, alternate, history_rows, screen_only),
                history_rows,
            )
        }) {
            result.data = data.unwrap_or_default();
            if remote_envelope {
                if self.resume.is_none() {
                    self.resume = ResumeWindow::new();
                }
                result.stream = self.resume.as_ref().map(|window| window.stream.clone());
                result.history_rows = Some(history_rows);
            }
        }
        result
    }

    /// Encodes the screen, or `None` when the terminal has drawn nothing worth replaying.
    ///
    /// Every row of the grid is written, including the blank ones, so the cursor lands on the row
    /// it belongs to. The parser's own dump is not used: it writes from wherever the cursor is and
    /// leaves trailing blank rows out, which only reproduces a screen when nothing precedes it —
    /// and replayed history always does.
    fn encode(
        screen: &Terminal,
        modes: &str,
        alternate: bool,
        scrolled_off: usize,
        screen_only: bool,
    ) -> Option<String> {
        let (cols, _) = screen.size();
        let cols = cols as u16;

        // A terminal that has drawn nothing replays as nothing. A view that is starting a terminal
        // rather than joining one would otherwise be sent a screenful of blank lines, pushing the
        // notice it had already written for itself out of sight.
        if scrolled_off == 0 && screen.lines().all(|line| line.text().trim().is_empty()) {
            return None;
        }

        let mut data = String::new();
        // A program drawing on the alternate screen owns the whole grid, and a real terminal shows
        // no scrollback behind it either.
        if alternate {
            data.push_str(ENTER_ALTERNATE_SCREEN);
        } else if !screen_only {
            for line in screen.lines().take(scrolled_off) {
                data.push_str(&line_sequence(line, cols));
                data.push_str(END_OF_LINE);
            }
        }

        // The last visible row deliberately ends without a newline: that leaves the client's
        // viewport sitting on the grid rather than scrolled one row past it.
        for (index, line) in screen.view().enumerate() {
            if index > 0 {
                data.push_str(END_OF_LINE);
            }
            data.push_str(&line_sequence(line, cols));
        }

        let cursor = screen.cursor();
        data.push_str(RESET_ATTRIBUTES);
        data.push_str(&format!("\x1b[{};{}H", cursor.row + 1, cursor.col + 1));
        if !cursor.visible {
            data.push_str(HIDE_CURSOR);
        }
        data.push_str(modes);
        Some(data)
    }
}

fn lock_recovering<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    match lock.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            tracing::warn!(
                "terminal manager lock had been poisoned by an earlier panic; recovered"
            );
            poisoned.into_inner()
        }
    }
}

struct TerminalMaster {
    master: Box<dyn MasterPty + Send>,
    /// The viewer currently driving this terminal's size, and the grid it asked for.
    ///
    /// A PTY has one size and the agent draws for it, so the size has to belong to somebody. It
    /// belongs to whoever last worked in the terminal: focusing it from a phone hands the grid to
    /// the phone, focusing it back on the desktop hands it back. Every other viewer renders that
    /// grid, scrolling if their window cannot hold it.
    active_viewport: Option<(String, TerminalViewport)>,
    /// The grid the PTY was last actually resized to. A viewer reporting the size it already has
    /// must not be read as a change, or every report would re-lay out the screen kept for replay.
    applied_viewport: Option<TerminalViewport>,
}

fn pack_viewport(viewport: TerminalViewport) -> u32 {
    (u32::from(viewport.cols.max(1)) << 16) | u32::from(viewport.rows.max(1))
}

fn unpack_viewport(packed: u32) -> TerminalViewport {
    if packed == 0 {
        return TerminalViewport {
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
        };
    }
    TerminalViewport {
        cols: ((packed >> 16) as u16).max(1),
        rows: ((packed & 0xffff) as u16).max(1),
    }
}

struct PtyProcess {
    // Close the job before the PTY master, whose cleanup may wait on child processes.
    #[cfg(windows)]
    job: Option<windows_lifecycle::ProcessJob>,
    #[cfg(unix)]
    session_leader: Option<Arc<AtomicU32>>,
    writer: SharedWriter,
    /// Serializes async input writes per terminal in FIFO order off the main thread.
    write_gate: Arc<tokio::sync::Mutex<()>>,
    /// Per-terminal PTY master and viewport state so resizing never holds the global session map.
    viewport: Arc<Mutex<TerminalMaster>>,
    /// Lock-free mirror of `applied_viewport` (`(cols << 16) | rows`) for `attachment()`.
    applied_size: Arc<AtomicU32>,
    /// The child itself is owned by the exit watcher, which blocks on it; closing a terminal only
    /// ever needs to kill it.
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// Shared with the waiter so a requested stop is not mistaken for a failed launch.
    stop_requested: Arc<AtomicBool>,
    /// Which launch of this terminal is running. A reconnect with a newer revision must replace
    /// the process rather than attach to the previous one.
    runtime_revision: u64,
    instance_id: Option<String>,
    history: Arc<Mutex<OutputHistory>>,
    /// A unique handle per launch. Plain text pastes never create a directory.
    clipboard_images: Arc<Mutex<Option<tempfile::TempDir>>>,
}

impl PtyProcess {
    fn stop(&mut self) -> Result<(), PtyError> {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            return job
                .terminate()
                .map_err(|error| PtyError::Backend(error.to_string()));
        }
        #[cfg(unix)]
        if self.session_leader.is_some() {
            return self.unix_session_leader().map_or(Ok(()), |leader| {
                normalize_kill_result(unix_lifecycle::stop_sessions(&[leader]))
            });
        }
        normalize_kill_result(self.killer.kill())
    }

    #[cfg(unix)]
    fn unix_session_leader(&self) -> Option<libc::pid_t> {
        self.session_leader
            .as_ref()
            .and_then(|pid| libc::pid_t::try_from(pid.load(Ordering::Acquire)).ok())
            .filter(|&pid| pid > 1)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
struct TerminalViewport {
    cols: u16,
    rows: u16,
}

/// Reports the size a terminal settled on, so every viewer can match its emulator to the PTY.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalResizedEvent {
    terminal_id: String,
    cols: u16,
    rows: u16,
}

/// Whether a viewer's report should become the terminal's size.
///
/// A claim is the user working in that view — focusing the terminal there — and always wins. A
/// plain report is a window that merely changed shape; it only counts when that window already
/// owns the terminal, so a background client resizing itself never disturbs the one in use.
fn should_apply_viewport(active_viewer: Option<&str>, viewer_id: &str, claim: bool) -> bool {
    claim || active_viewer == Some(viewer_id)
}

/// Only a genuine grid change warrants resizing the PTY and broadcasting `terminal-resized`.
///
/// On Windows ConPTY, calling `master.resize` with identical dimensions still triggers a full
/// console clear/redraw sequence, making remote terminals flicker or appear to re-initialize.
fn should_resize_pty(applied: Option<TerminalViewport>, next: TerminalViewport) -> bool {
    applied != Some(next)
}

pub struct PtyManager {
    sessions: Mutex<HashMap<String, PtyProcess>>,
    /// Serializes `start` and `close` per terminal id so spawning or stopping one PTY never
    /// holds `sessions` or blocks unrelated terminals.
    lifecycle_locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    /// Kept apart from the sessions: a terminal is drawn in its colours before its process starts,
    /// and still after a relaunch replaces the process under the same id.
    palettes: Palettes,
    hub: Arc<RemoteEventHub>,
}

impl PtyManager {
    pub fn new(hub: Arc<RemoteEventHub>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            lifecycle_locks: Mutex::new(HashMap::new()),
            palettes: Arc::default(),
            hub,
        }
    }

    fn lifecycle_lock(&self, terminal_id: &str) -> Arc<Mutex<()>> {
        let mut locks = lock_recovering(&self.lifecycle_locks);
        if let Some(existing) = locks.get(terminal_id).and_then(Weak::upgrade) {
            return existing;
        }
        if locks.len() >= 64 {
            locks.retain(|_, weak| weak.strong_count() > 0);
        }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(terminal_id.to_owned(), Arc::downgrade(&lock));
        lock
    }

    /// Returns this terminal's FIFO write gate so async IPC writes preserve keystroke ordering
    /// without executing on the WebView main thread.
    pub(crate) fn write_gate(&self, terminal_id: &str) -> Option<Arc<tokio::sync::Mutex<()>>> {
        lock_recovering(&self.sessions)
            .get(terminal_id)
            .map(|session| Arc::clone(&session.write_gate))
    }

    /// Records the colours a terminal is drawn in, which the PTY answers colour queries with.
    pub fn set_palette(
        &self,
        terminal_id: &str,
        foreground: &str,
        background: &str,
    ) -> Result<(), PtyError> {
        let palette = TerminalPalette::from_hex(foreground, background)?;
        lock_recovering(&self.palettes).insert(terminal_id.to_owned(), palette);
        Ok(())
    }

    /// Drops the colours of a terminal that is gone for good.
    pub fn forget_palette(&self, terminal_id: &str) {
        lock_recovering(&self.palettes).remove(terminal_id);
    }

    /// Returns the running launch and its actual grid together, without changing the process.
    pub fn attachment(&self, terminal_id: &str) -> Result<Option<TerminalStartResult>, PtyError> {
        let sessions = lock_recovering(&self.sessions);
        Ok(sessions.get(terminal_id).map(|session| {
            let viewport = unpack_viewport(session.applied_size.load(Ordering::Acquire));
            TerminalStartResult {
                attached: true,
                runtime_revision: session.runtime_revision,
                cols: viewport.cols,
                rows: viewport.rows,
            }
        }))
    }

    /// Every terminal with a process still running, and which launch of it that is.
    ///
    /// A client that loads has no other way to tell an app that just started — where nothing is
    /// running and every terminal has to be launched — from a window that merely reloaded, or a
    /// second client joining, where relaunching would kill the agents mid-task.
    pub fn live_terminals(&self) -> Result<Vec<LiveTerminal>, PtyError> {
        let sessions = lock_recovering(&self.sessions);
        Ok(sessions
            .iter()
            .map(|(terminal_id, session)| LiveTerminal {
                terminal_id: terminal_id.clone(),
                runtime_revision: session.runtime_revision,
                instance_id: session.instance_id.clone(),
            })
            .collect())
    }

    /// Describes one terminal's screen, without holding the session map while doing it.
    ///
    /// Taking the snapshot is the only real work here — walking the scrolled-off lines and
    /// encoding a redraw — and the session map is what every terminal's input, output, resize and
    /// launch has to pass through. Holding it for the duration put all of them behind one
    /// terminal's redraw, so two clients each redrawing what the other's resize announced was
    /// enough to keep the map busy continuously and stall both ends. The history is reached
    /// through its own handle, so the map is released before any of that begins.
    pub fn read_scrollback(&self, terminal_id: &str) -> Result<TerminalScrollback, PtyError> {
        self.read_scrollback_with(terminal_id, None)
    }

    pub fn read_scrollback_with(
        &self,
        terminal_id: &str,
        request: Option<ScrollbackRequest>,
    ) -> Result<TerminalScrollback, PtyError> {
        let (history, runtime_revision, instance_id) = {
            let sessions = lock_recovering(&self.sessions);
            let Some(session) = sessions.get(terminal_id) else {
                return Ok(TerminalScrollback::empty());
            };
            (
                session.history.clone(),
                session.runtime_revision,
                session.instance_id.clone(),
            )
        };
        let mut history = lock_recovering(&history);
        let mut snapshot = match request {
            None => return Ok(history.snapshot(runtime_revision)),
            Some(request) => history.read(runtime_revision, Some(request)),
        };
        snapshot.instance_id = instance_id;
        Ok(snapshot)
    }

    /// Starts the terminal's process, or reports `false` when one is already running under this id.
    pub fn start(
        &self,
        request: TerminalStartRequest,
        app: AppHandle,
        environment: HashMap<String, String>,
    ) -> Result<bool, PtyError> {
        let lifecycle = self.lifecycle_lock(&request.terminal_id);
        let _lifecycle_guard = lock_recovering(&lifecycle);
        if lock_recovering(&self.sessions).contains_key(&request.terminal_id) {
            return Ok(false);
        }

        let pair = native_pty_system()
            .openpty(PtySize {
                rows: request.rows.max(1),
                cols: request.cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| PtyError::Open(error.to_string()))?;

        let shell = crate::platform::resolve_shell(&request.shell);
        let mut command = CommandBuilder::new(&shell);
        command.cwd(&request.working_directory);
        // The viewer supplies a real terminal even when the host advertises TERM=dumb.
        // Explicit process overrides still take precedence over this default.
        command.env("TERM", "xterm-256color");
        let managed_bins = crate::agent_transfer::installed_bins()
            .filter(|_| !environment.keys().any(|k| k.eq_ignore_ascii_case("PATH")));
        if let Some(bins) = &managed_bins {
            if let Ok(path) = crate::agent_transfer::path_with_bins(bins) {
                command.env("PATH", path);
            }
        }
        for (key, value) in environment {
            command.env(key, value);
        }
        let initial_command = request.command.as_deref().filter(|value| !value.is_empty());
        let hidden_command = initial_command.filter(|_| request.hide_initial_command);
        #[cfg(windows)]
        let agent_command = hidden_command.and_then(|command| {
            if request.account_login || !is_powershell(&shell) {
                return None;
            }
            windows_lifecycle::agent_shell_command(command, request.agent_type.as_deref()?)
        });
        #[cfg(windows)]
        let hidden_command = agent_command.as_deref().or(hidden_command);
        #[cfg(windows)]
        let mut job =
            windows_lifecycle::ProcessJob::new(hidden_command.is_some() && is_powershell(&shell))
                .map_err(PtyError::Spawn)?;
        #[cfg(windows)]
        let gated_command = hidden_command.and_then(|command| {
            let codex = request.agent_type.as_deref() == Some("codex") && !request.account_login;
            job.gate_command(command, codex)
        });
        #[cfg(windows)]
        let hidden_command = gated_command.as_deref().or(hidden_command);
        let command_started_without_echo = configure_shell(&mut command, &shell, hidden_command);
        #[cfg(unix)]
        if let Some(bins) = &managed_bins {
            restore_managed_bins(&mut command, &shell, bins);
        }

        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| PtyError::Spawn(error.to_string()))?;
        #[cfg(unix)]
        let session_leader = child.process_id().map(|pid| Arc::new(AtomicU32::new(pid)));
        #[cfg(windows)]
        {
            let attached = child
                .as_raw_handle()
                .ok_or_else(|| {
                    std::io::Error::other("the terminal shell did not provide a process handle")
                })
                .and_then(|process| job.attach(process));
            if let Err(error) = attached {
                let _ = child.clone_killer().kill();
                return Err(PtyError::Spawn(error.to_string()));
            }
        }
        drop(pair.slave);
        let killer = child.clone_killer();
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| PtyError::Backend(error.to_string()))?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|error| PtyError::Backend(error.to_string()))?;
        #[cfg(windows)]
        job.release_startup()?;

        if let Some(initial_command) = initial_command.filter(|_| !command_started_without_echo) {
            let typed_line = typed_initial_command(&app, &request.terminal_id, initial_command);
            writer.write_all(typed_line.as_bytes())?;
            writer.write_all(line_ending().as_bytes())?;
            writer.flush()?;
        }

        let writer: SharedWriter = Arc::new(Mutex::new(writer));
        let history = Arc::new(Mutex::new(OutputHistory::new(
            request.cols.max(1),
            request.rows.max(1),
        )));
        spawn_reader(
            TerminalReader {
                terminal_id: request.terminal_id.clone(),
                runtime_revision: request.runtime_revision,
                app: app.clone(),
                hub: self.hub.clone(),
                history: history.clone(),
                palettes: self.palettes.clone(),
                writer: writer.clone(),
            },
            reader,
        );
        let stop_requested = Arc::new(AtomicBool::new(false));
        spawn_exit_watcher(
            request.terminal_id.clone(),
            request.runtime_revision,
            app,
            self.hub.clone(),
            child,
            stop_requested.clone(),
            request.instruction_file,
            #[cfg(unix)]
            session_leader.clone(),
        );

        let initial_viewport = TerminalViewport {
            cols: request.cols.max(1),
            rows: request.rows.max(1),
        };
        lock_recovering(&self.sessions).insert(
            request.terminal_id,
            PtyProcess {
                #[cfg(windows)]
                job: Some(job),
                #[cfg(unix)]
                session_leader,
                writer,
                write_gate: Arc::new(tokio::sync::Mutex::new(())),
                viewport: Arc::new(Mutex::new(TerminalMaster {
                    master: pair.master,
                    // Whoever launched the terminal is working in it, so it starts out theirs.
                    active_viewport: Some((request.viewer_id.clone(), initial_viewport)),
                    // The PTY was opened at this grid, so nothing has moved yet.
                    applied_viewport: Some(initial_viewport),
                })),
                applied_size: Arc::new(AtomicU32::new(pack_viewport(initial_viewport))),
                killer,
                stop_requested,
                runtime_revision: request.runtime_revision,
                instance_id: termexo_relay_protocol::secret::random_base64url(16).ok(),
                history,
                clipboard_images: Arc::default(),
            },
        );
        Ok(true)
    }

    pub(crate) fn write_for_launch(
        &self,
        terminal_id: &str,
        runtime_revision: Option<u64>,
        data: &[u8],
    ) -> Result<(), PtyError> {
        // Keep this particular writer alive, without blocking the entire sessions map
        // while waiting for the application on the other end of a slow pipe.
        let writer = {
            let mut sessions = lock_recovering(&self.sessions);
            let session = sessions
                .get_mut(terminal_id)
                .filter(|session| runtime_revision.is_none_or(|r| session.runtime_revision == r))
                .ok_or_else(|| PtyError::NotFound(terminal_id.into()))?;
            #[cfg(windows)]
            if let Some(job) = &mut session.job {
                job.note_input(data);
            }
            session.writer.clone()
        };
        let mut writer = lock_recovering(&writer);
        writer.write_all(data)?;
        writer.flush()?;
        Ok(())
    }

    /// Stages an image for this launch only, then sends its path as one terminal paste.
    pub fn paste_image(
        &self,
        terminal_id: &str,
        runtime_revision: u64,
        encoded: &str,
        shell_argument: bool,
    ) -> Result<Option<String>, PtyError> {
        self.paste_image_with(terminal_id, runtime_revision, shell_argument, || {
            clipboard_image::decode_image(encoded).map(Some)
        })
        .map(|staged| staged.map(|(name, _)| name))
    }

    #[cfg(all(windows, feature = "desktop"))]
    pub fn paste_windows_clipboard_image(
        &self,
        terminal_id: &str,
        runtime_revision: u64,
    ) -> Result<Option<(String, Vec<u8>)>, PtyError> {
        self.paste_image_with(
            terminal_id,
            runtime_revision,
            false,
            clipboard_image::windows::read_image,
        )
    }

    fn paste_image_with(
        &self,
        terminal_id: &str,
        runtime_revision: u64,
        shell_argument: bool,
        read: impl FnOnce() -> std::io::Result<Option<Vec<u8>>>,
    ) -> Result<Option<(String, Vec<u8>)>, PtyError> {
        let images = lock_recovering(&self.sessions)
            .get(terminal_id)
            .filter(|session| session.runtime_revision == runtime_revision)
            .map(|session| session.clipboard_images.clone())
            .ok_or_else(|| PtyError::NotFound(terminal_id.into()))?;

        // Clipboard contention, bitmap conversion and disk I/O must not block other terminals.
        let Some(bytes) = read()? else {
            return Ok(None);
        };
        let staged = {
            let mut directory = lock_recovering(&images);
            let directory = match directory.as_ref() {
                Some(directory) => directory,
                None => directory.insert(
                    tempfile::Builder::new()
                        .prefix("termexo-clipboard-")
                        .tempdir()?,
                ),
            };
            clipboard_image::stage_image(directory.path(), &bytes)?
        };

        let mut sessions = lock_recovering(&self.sessions);
        let session = sessions
            .get_mut(terminal_id)
            .filter(|session| Arc::ptr_eq(&session.clipboard_images, &images))
            .ok_or_else(|| PtyError::NotFound(terminal_id.into()))?;
        let bracketed = lock_recovering(&session.history)
            .modes
            .enabled
            .contains(&2004);
        let data = clipboard_image::paste_sequence(&staged, shell_argument, bracketed)?;
        // Only the generated basename is needed to recognize a CLI echo. Never let
        // terminal output supply an arbitrary filesystem path for an image preview.
        let name = staged.file_name().unwrap().to_string_lossy().into_owned();
        staged.keep().map_err(|error| error.error)?;
        #[cfg(windows)]
        if let Some(job) = &mut session.job {
            job.note_input(data.as_bytes());
        }
        // A large text paste may still own this writer. Do not block unrelated terminals.
        let writer = session.writer.clone();
        drop(sessions);
        let mut writer = lock_recovering(&writer);
        writer.write_all(data.as_bytes())?;
        writer.flush()?;
        Ok(Some((name, bytes)))
    }

    /// Sizes a terminal to a viewer's window, when that viewer is the one driving it.
    ///
    /// `claim` marks the user actually working in this view, which takes the terminal over; a
    /// report without it is a window that merely changed shape and is ignored unless it already
    /// owns the terminal.
    pub fn resize(
        &self,
        terminal_id: &str,
        viewer_id: &str,
        cols: u16,
        rows: u16,
        claim: bool,
        app: &AppHandle,
    ) -> Result<(), PtyError> {
        let (viewport, applied_size, history) = {
            let sessions = lock_recovering(&self.sessions);
            let session = sessions
                .get(terminal_id)
                .ok_or_else(|| PtyError::NotFound(terminal_id.into()))?;
            (
                Arc::clone(&session.viewport),
                Arc::clone(&session.applied_size),
                Arc::clone(&session.history),
            )
        };
        let resized = {
            let mut master = lock_recovering(&viewport);
            let active = master.active_viewport.as_ref().map(|(id, _)| id.as_str());
            if !should_apply_viewport(active, viewer_id, claim) {
                return Ok(());
            }
            let next = TerminalViewport {
                cols: cols.max(1),
                rows: rows.max(1),
            };
            master.active_viewport = Some((viewer_id.to_owned(), next));
            // A viewer reporting the grid the PTY already has changes nothing: avoid redundant
            // `master.resize` calls that make ConPTY emit full-screen redraws to remote viewers.
            if !should_resize_pty(master.applied_viewport, next) {
                return Ok(());
            }
            master
                .master
                .resize(PtySize {
                    rows: next.rows,
                    cols: next.cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|error| PtyError::Backend(error.to_string()))?;
            master.applied_viewport = Some(next);
            applied_size.store(pack_viewport(next), Ordering::Release);
            if let Ok(mut history) = history.lock() {
                history.resize(next.cols, next.rows);
            }
            next
        };
        let event = TerminalResizedEvent {
            terminal_id: terminal_id.to_owned(),
            cols: resized.cols,
            rows: resized.rows,
        };
        self.hub.publish(EVENT_TERMINAL_RESIZED, &event);
        crate::runtime::emit_local(app, EVENT_TERMINAL_RESIZED, &event);
        Ok(())
    }

    /// Releases every terminal a departing viewer was driving.
    ///
    /// The PTY keeps the grid it is on — resizing it with nobody to size it for would reshape what
    /// the remaining viewers are reading. The next view the user works in takes it over.
    pub fn remove_viewer(&self, viewer_id: &str, _app: &AppHandle) {
        let viewports: Vec<Arc<Mutex<TerminalMaster>>> = {
            let Ok(sessions) = self.sessions.lock() else {
                return;
            };
            sessions
                .values()
                .map(|session| Arc::clone(&session.viewport))
                .collect()
        };
        for viewport in viewports {
            let Ok(mut master) = viewport.lock() else {
                continue;
            };
            if master
                .active_viewport
                .as_ref()
                .is_some_and(|(id, _)| id == viewer_id)
            {
                master.active_viewport = None;
            }
        }
    }

    pub fn close(&self, terminal_id: &str) -> Result<(), PtyError> {
        self.close_matching(terminal_id, None).map(|_| ())
    }

    /// Claim a completed Codex launch without ever closing a replacement PTY.
    pub(crate) fn finish_codex_update(
        &self,
        terminal_id: &str,
        revision: u64,
    ) -> Result<bool, PtyError> {
        self.close_matching(terminal_id, Some(revision))
    }

    fn close_matching(
        &self,
        terminal_id: &str,
        update_revision: Option<u64>,
    ) -> Result<bool, PtyError> {
        let lifecycle = self.lifecycle_lock(terminal_id);
        let _lifecycle_guard = lock_recovering(&lifecycle);
        let (mut closed, was_stopping) = {
            let mut sessions = lock_recovering(&self.sessions);
            let Some(session) = sessions.get(terminal_id) else {
                return Ok(false);
            };
            if let Some(revision) = update_revision {
                if session.runtime_revision != revision {
                    return Ok(false);
                }
                #[cfg(windows)]
                if !session.job.as_ref().is_some_and(|job| job.codex_returned()) {
                    return Ok(false);
                }
                #[cfg(not(windows))]
                return Ok(false);
            }
            let was_stopping = session.stop_requested.swap(true, Ordering::AcqRel);
            let closed = sessions.remove(terminal_id).expect("checked above");
            (closed, was_stopping)
        };

        if let Err(error) = closed.stop() {
            closed
                .stop_requested
                .store(was_stopping, Ordering::Release);
            lock_recovering(&self.sessions).insert(terminal_id.to_owned(), closed);
            return Err(error);
        }

        // Remove staged clipboard images immediately before releasing handles in the background.
        let _ = lock_recovering(&closed.clipboard_images).take();
        // ConPTY's ClosePseudoConsole can block waiting for OpenConsole / output pipe teardown.
        // The process tree is already terminated above; drop the PTY handles off the IPC thread.
        if let Err(error) = thread::Builder::new()
            .name("pty-close".into())
            .spawn(move || drop(closed))
        {
            tracing::warn!(%error, "could not spawn pty cleanup thread; dropping synchronously");
        }
        Ok(true)
    }

    #[cfg(windows)]
    pub fn stop_process_trees(&self) {
        for terminal in lock_recovering(&self.sessions).values_mut() {
            terminal.stop_requested.store(true, Ordering::Release);
            if let Some(job) = terminal.job.take() {
                // Closing the last handle terminates the job, including detached services.
                drop(job);
            }
        }
    }

    #[cfg(unix)]
    pub fn stop_process_trees(&self) {
        let sessions = lock_recovering(&self.sessions);
        let leaders = sessions
            .values()
            .filter_map(|terminal| {
                terminal.stop_requested.store(true, Ordering::Release);
                terminal.unix_session_leader()
            })
            .collect::<Vec<_>>();
        if let Err(error) = unix_lifecycle::stop_sessions(&leaders) {
            tracing::warn!(%error, "could not stop a terminal process group on exit");
        }
    }
}

/// Reconciles portable-pty 0.9's inverted Windows kill result.
///
/// `WinChildKiller::kill` reads as:
///
/// ```ignore
/// let res = unsafe { TerminateProcess(handle, 1) };
/// let err = IoError::last_os_error();
/// if res != 0 { Err(err) } else { Ok(()) }
/// ```
///
/// `TerminateProcess` returns non-zero on success, so the branches are the wrong way round: a
/// terminated process is reported as `Err` carrying whatever `GetLastError` happened to hold —
/// 0 when nothing had failed, but just as often a stale code left by an unrelated earlier call,
/// which is how closing a terminal surfaced "句柄无效 (os error 6)" and "已到文件结尾 (os error 38)".
/// Every error on this path therefore means the process is gone, which is all closing asked for.
/// A genuine failure is unfortunately indistinguishable, since it arrives as `Ok`.
fn normalize_kill_result(result: std::io::Result<()>) -> Result<(), PtyError> {
    #[cfg(windows)]
    {
        if let Err(error) = result {
            tracing::debug!(%error, "终端进程已终止（portable-pty 以错误形式报告成功）");
        }
        Ok(())
    }
    #[cfg(not(windows))]
    match result {
        // The exit watcher may have reaped a short-lived command before its tab is closed.
        Err(error) if error.raw_os_error() == Some(libc::ESRCH) => Ok(()),
        other => other.map_err(|error| PtyError::Backend(error.to_string())),
    }
}

/// Waits for the terminal's process and reports how it ended.
///
/// This is how a failed agent launch becomes visible: a missing executable, a rejected key, or a
/// CLI that exits immediately all leave the PTY open with nothing running behind it. Without this
/// the terminal keeps its running state forever and the user is never told.
fn spawn_exit_watcher(
    terminal_id: String,
    runtime_revision: u64,
    app: AppHandle,
    hub: Arc<RemoteEventHub>,
    mut child: Box<dyn Child + Send>,
    stop_requested: Arc<AtomicBool>,
    instruction_file: Option<tempfile::NamedTempFile>,
    #[cfg(unix)] session_leader: Option<Arc<AtomicU32>>,
) {
    thread::spawn(move || {
        let (exit_code, success) = match child.wait() {
            Ok(status) => (status.exit_code() as i32, status.success()),
            Err(error) => {
                tracing::warn!(%terminal_id, %error, "failed to wait for terminal process");
                (-1, false)
            }
        };
        drop(instruction_file);
        #[cfg(unix)]
        if let Some(leader) = session_leader {
            leader.store(0, Ordering::Release);
        }
        let event = TerminalExitEvent {
            terminal_id,
            runtime_revision,
            exit_code,
            success,
            intentional: stop_requested.swap(true, Ordering::AcqRel),
        };
        if !event.intentional {
            hub.email.observe(None, |tracker| {
                tracker.exit(&event.terminal_id, event.success)
            });
        }
        hub.publish(EVENT_TERMINAL_EXIT, &event);
        crate::runtime::emit_local(&app, EVENT_TERMINAL_EXIT, &event);
    });
}

/// Reassembles the characters a PTY read split in half.
///
/// A read returns whatever bytes happened to be ready, so a multi-byte character — and every CJK
/// one is three bytes — can straddle two of them. Decoding each read on its own turns both halves
/// into replacement characters and destroys the character for every client at once. The damage
/// does not stop at the glyph: a full-width character occupies two columns where its replacement
/// occupies one, so the rest of that line shifts a column left and the agent's next redraw, which
/// positions itself by the columns it believes it wrote, lands on top of the shifted remains.
///
/// Holding an incomplete tail back until the read that finishes it keeps the stream whole. The
/// held bytes move into the next chunk for the replay buffer as well, so history and live events
/// stay describing exactly the same stream.
#[derive(Default)]
struct Utf8Reassembler {
    carry: Vec<u8>,
}

impl Utf8Reassembler {
    /// The bytes that are now safe to decode, with any half-finished character kept back.
    fn accept(&mut self, chunk: &[u8]) -> Vec<u8> {
        let mut data = std::mem::take(&mut self.carry);
        data.extend_from_slice(chunk);
        let complete = match std::str::from_utf8(&data) {
            Ok(_) => data.len(),
            // `error_len` is None only where the bytes ran out mid-character, which the next read
            // completes. A genuinely invalid sequence is passed on to be decoded lossily instead,
            // because no later byte will ever make it valid and carrying it would stall the
            // stream.
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            Err(_) => data.len(),
        };
        self.carry = data.split_off(complete);
        data
    }
}

/// Everything the thread reading a terminal's output needs besides the output itself.
struct TerminalReader {
    terminal_id: String,
    runtime_revision: u64,
    app: AppHandle,
    hub: Arc<RemoteEventHub>,
    history: Arc<Mutex<OutputHistory>>,
    palettes: Palettes,
    writer: SharedWriter,
}

impl TerminalReader {
    fn reply(&self, bytes: &[u8]) {
        let mut writer = lock_recovering(&self.writer);
        if let Err(error) = writer.write_all(bytes).and_then(|()| writer.flush()) {
            tracing::warn!(terminal_id = %self.terminal_id, %error, "could not answer a terminal query");
        }
    }

    /// Answers the colour queries in a chunk and returns what is left for the viewers.
    fn answer_colour_queries(&self, responder: &mut ColourQueryResponder, chunk: &[u8]) -> Vec<u8> {
        let palette = lock_recovering(&self.palettes)
            .get(&self.terminal_id)
            .copied();
        let answered = responder.answer(chunk, palette);
        if !answered.replies.is_empty() {
            self.reply(&answered.replies);
        }
        answered.display
    }
}

/// Adaptive coalescing window for PTY bursts: the first chunk after idle emits immediately
/// (0 ms interactive typing latency), while rapid follow-up micro-chunks merge into larger
/// frames to cut WebView IPC, remote WebSocket traffic, and ResumeWindow chunk churn.
const OUTPUT_COALESCE_WINDOW: Duration = Duration::from_millis(8);
const OUTPUT_COALESCE_MAX_BYTES: usize = 24 * 1024;
const OUTPUT_COALESCE_CHANNEL_CAPACITY: usize = 64;

fn coalesce_output_stream<F>(
    receiver: mpsc::Receiver<Vec<u8>>,
    window: Duration,
    max_bytes: usize,
    mut emit: F,
) where
    F: FnMut(&[u8]),
{
    let mut last_emit: Option<Instant> = None;
    while let Ok(first) = receiver.recv() {
        let now = Instant::now();
        if first.len() >= max_bytes
            || last_emit.is_none_or(|previous| now.saturating_duration_since(previous) >= window)
        {
            emit(&first);
            last_emit = Some(now);
            continue;
        }
        let mut batch = first;
        let deadline = now + window;
        while batch.len() < max_bytes {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            match receiver.recv_timeout(remaining) {
                Ok(more) => batch.extend_from_slice(&more),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    emit(&batch);
                    return;
                }
            }
        }
        emit(&batch);
        last_emit = Some(Instant::now());
    }
}

fn spawn_reader(terminal: TerminalReader, mut reader: Box<dyn Read + Send>) {
    thread::spawn(move || {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(OUTPUT_COALESCE_CHANNEL_CAPACITY);
        let emit_terminal_id = terminal.terminal_id.clone();
        let emit_runtime_revision = terminal.runtime_revision;
        let emit_app = terminal.app.clone();
        let emit_hub = terminal.hub.clone();
        let emit_history = terminal.history.clone();
        let emit_chunk = move |chunk: &[u8]| {
            // Only drawing the chunk onto the screen needs the lock. Encoding and
            // publishing used to sit inside it as well, to keep a replay and the live
            // stream from interleaving, but the sequence number already settles that: a
            // client drops anything the snapshot it just applied already covered, however
            // the two arrive. Holding the lock for the rest starved the reads that take it
            // — a screen is read out under the same lock — and a terminal producing output
            // steadily could keep a redraw waiting indefinitely, which left that terminal
            // buffering everything it produced and showing none of it.
            let sequence = {
                let mut history = match emit_history.lock() {
                    Ok(history) => history,
                    Err(poisoned) => poisoned.into_inner(),
                };
                history.push(chunk)
            };
            let event = TerminalOutputEvent {
                terminal_id: emit_terminal_id.clone(),
                runtime_revision: emit_runtime_revision,
                sequence,
                data: String::from_utf8_lossy(chunk).into_owned(),
            };
            emit_hub.publish_output(&emit_terminal_id, &event);
            crate::runtime::emit_local(&emit_app, EVENT_TERMINAL_OUTPUT, &event);
        };
        let emitter_started = thread::Builder::new()
            .name(format!("pty-emit-{}", terminal.terminal_id))
            .stack_size(256 * 1024)
            .spawn(move || {
                coalesce_output_stream(
                    rx,
                    OUTPUT_COALESCE_WINDOW,
                    OUTPUT_COALESCE_MAX_BYTES,
                    emit_chunk,
                );
            })
            .is_ok();

        let TerminalReader {
            terminal_id,
            runtime_revision,
            app,
            hub,
            history,
            ..
        } = &terminal;
        let runtime_revision = *runtime_revision;
        let mut buffer = [0_u8; 8 * 1024];
        let mut reassembler = Utf8Reassembler::default();
        let mut colour_queries = ColourQueryResponder::default();
        #[cfg(windows)]
        let mut startup = startup_cursor::StartupCursor::default();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(bytes_read) => {
                    let chunk = reassembler.accept(&buffer[..bytes_read]);
                    #[cfg(windows)]
                    let chunk = startup.accept(chunk, |reply| terminal.reply(reply));
                    let chunk = terminal.answer_colour_queries(&mut colour_queries, &chunk);
                    if chunk.is_empty() {
                        // The read held only the start of a character or of a colour query, which
                        // the next read completes, or only colour queries, which are answered.
                        continue;
                    }
                    if emitter_started {
                        if tx.send(chunk).is_err() {
                            break;
                        }
                    } else {
                        let sequence = {
                            let mut history = match history.lock() {
                                Ok(history) => history,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            history.push(&chunk)
                        };
                        let event = TerminalOutputEvent {
                            terminal_id: terminal_id.clone(),
                            runtime_revision,
                            sequence,
                            data: String::from_utf8_lossy(&chunk).into_owned(),
                        };
                        hub.publish_output(terminal_id, &event);
                        crate::runtime::emit_local(app, EVENT_TERMINAL_OUTPUT, &event);
                    }
                }
                Err(error) => {
                    tracing::warn!(%terminal_id, %error, "terminal reader stopped");
                    break;
                }
            }
        }
    });
}

/// Shells that take `-l` to start as a login shell; an unknown one is left to start as it would.
fn accepts_login_flag(shell: &str) -> bool {
    const LOGIN_SHELLS: [&str; 6] = ["zsh", "bash", "sh", "dash", "ksh", "fish"];
    let name = shell.rsplit('/').next().unwrap_or(shell);
    LOGIN_SHELLS.contains(&name)
}

/// The longest line typed into a freshly started shell.
///
/// The terminal driver holds a line in canonical mode until the shell's own line editor takes
/// over, and it discards what passes about a thousand characters. A Codex launch with its
/// lifecycle hook overrides is several times that.
#[cfg(unix)]
const MAX_TYPED_COMMAND_LENGTH: usize = 800;

/// What to type for the initial command: the command itself, or, when it is too long to type
/// safely, a line that sources a script holding it.
#[cfg(unix)]
fn typed_initial_command(app: &AppHandle, terminal_id: &str, command: &str) -> String {
    if command.len() <= MAX_TYPED_COMMAND_LENGTH {
        return command.to_owned();
    }
    crate::platform::app_data_dir(app)
        .and_then(|directory| stage_command_script(&directory, terminal_id, command))
        .map(|script| format!(". {}", crate::platform::shell_quote(&script.to_string_lossy())))
        .unwrap_or_else(|error| {
            tracing::warn!(target: "termexo::pty", %error, "Could not stage the launch command; typing it instead");
            command.to_owned()
        })
}

#[cfg(not(unix))]
fn typed_initial_command(_app: &AppHandle, _terminal_id: &str, command: &str) -> String {
    command.to_owned()
}

/// Writes the command to a script only its owner can read, overwritten by the next launch of the
/// same terminal.
#[cfg(unix)]
fn stage_command_script(
    data_directory: &Path,
    terminal_id: &str,
    command: &str,
) -> Result<PathBuf, String> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let directory = data_directory.join("runtime");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let safe_id: String = terminal_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect();
    let path = directory.join(format!("launch-{safe_id}.sh"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
        .map_err(|error| error.to_string())?;
    file.set_permissions(std::fs::Permissions::from_mode(0o600))
        .and_then(|_| writeln!(file, "{command}"))
        .map_err(|error| error.to_string())?;
    Ok(path)
}

fn is_powershell(shell: &str) -> bool {
    let shell = shell.to_ascii_lowercase();
    shell.contains("powershell") || shell.ends_with("pwsh") || shell.ends_with("pwsh.exe")
}

/// A login profile can replace PATH completely (e.g. BusyBox /etc/profile).
/// Read that profile first, then run the interactive shell with the managed
/// bins restored. No command is typed into the PTY or written to a dotfile.
/// Paths are passed as data, even if the user's directory contains quotes.
#[cfg(unix)]
fn restore_managed_bins(command: &mut CommandBuilder, shell: &str, bins: &[PathBuf]) {
    if !accepts_login_flag(shell) {
        return;
    }
    let Ok(prefix) = std::env::join_paths(bins) else {
        return;
    };
    command.env("TERMEXO_AGENT_BINS", prefix);
    if shell.rsplit('/').next() == Some("fish") {
        command.args(["-C", r#"set -gx PATH (string split : -- "$TERMEXO_AGENT_BINS") $PATH; set -e TERMEXO_AGENT_BINS"#]);
    } else {
        command.args([
            "-c",
            r#"case "$PATH" in "$TERMEXO_AGENT_BINS":*) ;; *) export PATH="$TERMEXO_AGENT_BINS${PATH:+:$PATH}" ;; esac; unset TERMEXO_AGENT_BINS; exec "$0" -i"#,
            shell,
        ]);
    }
}

fn configure_shell(
    command: &mut CommandBuilder,
    shell: &str,
    hidden_initial_command: Option<&str>,
) -> bool {
    if is_powershell(shell) {
        command.args(["-NoLogo", "-NoProfile"]);
        if let Some(initial_command) = hidden_initial_command {
            command.args(["-NoExit", "-Command"]);
            command.arg(initial_command);
            return true;
        }
    } else if cfg!(unix) && accepts_login_flag(shell) {
        // A login shell reads the user's profile, which is where PATH and the agents' environment
        // are set up; a terminal inside an app bundle would otherwise start without them.
        command.arg("-l");
    }
    // Only PowerShell can run the initial command without echoing it; on Unix it is typed into
    // the PTY afterwards, so the user sees it, which is what a terminal normally does.
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_long_launch_command_is_sourced_from_a_private_script() {
        use std::os::unix::fs::PermissionsExt;

        let directory = std::env::temp_dir().join(format!("termexo-launch-{}", std::process::id()));
        let command = format!("printf '%s' '{}'", "x".repeat(5000));

        let script = stage_command_script(&directory, "terminal-1", &command).unwrap();

        assert_eq!(
            std::fs::metadata(&script).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!(
                ". {}",
                crate::platform::shell_quote(&script.to_string_lossy())
            ))
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), "x".repeat(5000));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_terminal_id_cannot_steer_the_script_path() {
        let directory =
            std::env::temp_dir().join(format!("termexo-launch-id-{}", std::process::id()));

        let script = stage_command_script(&directory, "../../evil", "true").unwrap();

        assert_eq!(script.parent().unwrap(), directory.join("runtime"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[derive(Debug, Clone)]
    struct AttachmentKiller;

    #[derive(Debug, Clone)]
    struct ClosingKiller {
        calls: Arc<std::sync::atomic::AtomicUsize>,
        fail_once: Arc<AtomicBool>,
    }

    impl ChildKiller for ClosingKiller {
        fn kill(&mut self) -> std::io::Result<()> {
            self.calls.fetch_add(1, Ordering::AcqRel);
            if self.fail_once.swap(false, Ordering::AcqRel) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "kill denied",
                ));
            }
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(self.clone())
        }
    }

    fn close_test_process(killer: ClosingKiller) -> PtyProcess {
        let pair = native_pty_system()
            .openpty(PtySize {
                cols: 80,
                rows: 24,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        PtyProcess {
            #[cfg(windows)]
            job: None,
            #[cfg(unix)]
            session_leader: None,
            writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
            write_gate: Arc::new(tokio::sync::Mutex::new(())),
            viewport: Arc::new(Mutex::new(TerminalMaster {
                master: pair.master,
                active_viewport: None,
                applied_viewport: None,
            })),
            applied_size: Arc::new(AtomicU32::new(0)),
            killer: Box::new(killer),
            stop_requested: Arc::new(AtomicBool::new(false)),
            runtime_revision: 0,
            instance_id: Some("test-process".into()),
            history: Arc::new(Mutex::new(OutputHistory::new(80, 24))),
            clipboard_images: Arc::default(),
        }
    }

    #[test]
    fn codex_update_never_reclaims_an_unverified_process() {
        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let calls = Arc::default();
        let process = close_test_process(ClosingKiller {
            calls: Arc::clone(&calls),
            fail_once: Arc::default(),
        });
        lock_recovering(&manager.sessions).insert("codex".into(), process);
        assert!(!manager.finish_codex_update("codex", 0).unwrap());
        assert!(manager.attachment("codex").unwrap().is_some());
        assert_eq!(calls.load(Ordering::Acquire), 0);
    }

    #[cfg(windows)]
    #[test]
    fn codex_update_retires_only_the_matching_powershell_after_the_shim_exits() {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use windows::Win32::System::Threading::CREATE_NO_WINDOW;

        let temp = tempfile::tempdir().unwrap();
        std::fs::write(
            temp.path().join("test codex.cmd"),
            "@echo off\r\necho Updating Codex via `npm install -g @openai/codex`...\r\n\
             echo npm WARN cleanup EPERM\r\necho Update ran successfully! Please restart Codex.\r\nexit /b 0\r\n",
        )
        .unwrap();
        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let mut job = windows_lifecycle::ProcessJob::new(true).unwrap();
        let gated = job.gate_command("& '.\\test codex.cmd'", true).unwrap();
        let shell = "powershell.exe";
        let mut cmd = CommandBuilder::new(shell);
        cmd.cwd(temp.path());
        assert!(configure_shell(&mut cmd, shell, Some(&gated)));
        // Run PowerShell headlessly with an open piped stdin so `-NoExit` keeps the shell alive
        // without relying on Windows Server 2022's inbox ConPTY teardown in CI.
        let mut child = Command::new(shell)
            .args(&cmd.get_argv()[1..])
            .current_dir(temp.path())
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        job.attach(AsRawHandle::as_raw_handle(&child)).unwrap();
        let _keep_stdin_open = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let output = std::thread::spawn(move || {
            let mut data = Vec::new();
            let _ = stdout.read_to_end(&mut data);
            String::from_utf8_lossy(&data).into_owned()
        });
        job.release_startup().unwrap();
        let start = std::time::Instant::now();
        while !job.codex_returned() && start.elapsed().as_secs() < 15 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(job.codex_returned());
        assert!(
            child.try_wait().unwrap().is_none(),
            "PowerShell must remain open"
        );
        let calls = Arc::default();
        let mut process = close_test_process(ClosingKiller {
            calls: Arc::clone(&calls),
            fail_once: Arc::default(),
        });
        process.job = Some(job);
        process.runtime_revision = 5;
        lock_recovering(&manager.sessions).insert("codex".into(), process);
        assert!(!manager.finish_codex_update("codex", 4).unwrap());
        assert!(manager.finish_codex_update("codex", 5).unwrap());
        assert!(!manager.finish_codex_update("codex", 5).unwrap());
        assert_eq!(calls.load(Ordering::Acquire), 0);
        child.wait().unwrap();
        let output = output.join().unwrap();
        assert!(output.contains("Please restart Codex."), "{output:?}");
    }

    #[test]
    fn reading_the_clipboard_is_bound_to_one_launch_even_if_its_revision_is_reused() {
        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let launch = || {
            let mut session = close_test_process(ClosingKiller {
                calls: Arc::default(),
                fail_once: Arc::default(),
            });
            session.runtime_revision = 7;
            lock_recovering(&manager.sessions).insert("paste".into(), session);
        };
        launch();
        assert!(manager
            .paste_image_with("paste", 6, false, || panic!("stale clipboard request"))
            .is_err());
        assert!(manager
            .paste_image_with("paste", 7, false, || Ok(None))
            .unwrap()
            .is_none());
        let images = lock_recovering(&manager.sessions)["paste"]
            .clipboard_images
            .clone();
        assert!(lock_recovering(&images).is_none());
        let result = manager.paste_image_with("paste", 7, false, || {
            // Restart while the clipboard is being read, without holding the sessions lock.
            manager.close("paste").unwrap();
            launch();
            Ok(Some(b"\x89PNG\r\n\x1a\nfixture".to_vec()))
        });
        assert!(matches!(result, Err(PtyError::NotFound(_))));
        let old = lock_recovering(&images);
        assert_eq!(old.as_ref().unwrap().path().read_dir().unwrap().count(), 0);
        manager.close("paste").unwrap();
    }

    #[test]
    fn bulk_input_keeps_the_target_revision_without_locking_other_terminals() {
        struct SlowWriter {
            manager: std::sync::Weak<PtyManager>,
            bytes: Arc<Mutex<Vec<u8>>>,
        }

        impl Write for SlowWriter {
            fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
                assert!(self.manager.upgrade().unwrap().sessions.try_lock().is_ok());
                // A short write forces write_all to feed the rest without losing the closing tag.
                lock_recovering(&self.bytes).write(&data[..data.len().min(4093)])
            }

            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let manager = Arc::new(PtyManager::new(Arc::new(RemoteEventHub::new())));
        let mut session = close_test_process(ClosingKiller {
            calls: Arc::default(),
            fail_once: Arc::default(),
        });
        let bytes = Arc::new(Mutex::new(Vec::new()));
        session.writer = Arc::new(Mutex::new(Box::new(SlowWriter {
            manager: Arc::downgrade(&manager),
            bytes: bytes.clone(),
        })));
        session.runtime_revision = 5;
        lock_recovering(&manager.sessions).insert("bulk".into(), session);
        let paste = format!("\x1b[200~{}\x1b[201~", "中文🙂\nsecond\n".repeat(65_536));
        assert!(manager.write_for_launch("bulk", Some(4), b"old").is_err());
        manager
            .write_for_launch("bulk", Some(5), paste.as_bytes())
            .unwrap();
        assert_eq!(lock_recovering(&bytes).as_slice(), paste.as_bytes());
        manager.close("bulk").unwrap();
    }

    #[test]
    fn remote_image_paste_targets_the_running_revision_without_submitting() {
        #[derive(Clone)]
        struct CapturedInput(Arc<Mutex<Vec<u8>>>);

        impl Write for CapturedInput {
            fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
                lock_recovering(&self.0).write(data)
            }

            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let mut session = close_test_process(ClosingKiller {
            calls: Arc::default(),
            fail_once: Arc::default(),
        });
        let input = CapturedInput(Arc::default());
        session.writer = Arc::new(Mutex::new(Box::new(input.clone())));
        session.runtime_revision = 5;
        lock_recovering(&session.history).push(b"\x1b[?2004h");
        lock_recovering(&manager.sessions).insert("clipboard-test".into(), session);

        let png = "iVBORw0KGgo=";
        assert!(manager
            .paste_image("clipboard-test", 4, png, false)
            .is_err());
        assert!(lock_recovering(&input.0).is_empty());
        let name = manager
            .paste_image("clipboard-test", 5, png, false)
            .unwrap()
            .unwrap();

        let pasted = String::from_utf8(lock_recovering(&input.0).clone()).unwrap();
        let path = pasted
            .strip_prefix("\x1b[200~")
            .unwrap()
            .strip_suffix("\x1b[201~")
            .unwrap();
        assert_eq!(
            std::path::Path::new(path).file_name().unwrap(),
            name.as_str()
        );
        assert_eq!(std::fs::read(path).unwrap(), b"\x89PNG\r\n\x1a\n");
        let receipt = manager
            .paste_image_with("clipboard-test", 5, false, || Ok(None))
            .unwrap();
        assert!(receipt.is_none());
        assert_eq!(lock_recovering(&input.0).as_slice(), pasted.as_bytes());
        let (second, bytes) = manager
            .paste_image_with("clipboard-test", 5, false, || {
                Ok(Some(b"\x89PNG\r\n\x1a\nsecond".to_vec()))
            })
            .unwrap()
            .unwrap();
        assert_ne!(second, name);
        assert_eq!(bytes, b"\x89PNG\r\n\x1a\nsecond");
        assert_eq!(
            bytes,
            std::fs::read(std::path::Path::new(path).with_file_name(second)).unwrap()
        );
        manager.close("clipboard-test").unwrap();
        assert!(!std::path::Path::new(path).exists());
    }

    #[test]
    fn concurrent_and_repeated_closes_are_idempotent() {
        let manager = Arc::new(PtyManager::new(Arc::new(RemoteEventHub::new())));
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let process = close_test_process(ClosingKiller {
            calls: calls.clone(),
            fail_once: Arc::new(AtomicBool::new(false)),
        });
        lock_recovering(&manager.sessions).insert("closing".into(), process);
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let manager = manager.clone();
                let barrier = barrier.clone();
                thread::spawn(move || {
                    barrier.wait();
                    manager.close("closing")
                })
            })
            .collect();
        barrier.wait();
        for worker in workers {
            assert!(worker.join().unwrap().is_ok());
        }
        assert!(manager.close("closing").is_ok());
        assert!(manager.close("never-started").is_ok());
        assert_eq!(calls.load(Ordering::Acquire), 1);
        assert!(manager.attachment("closing").unwrap().is_none());
    }

    #[cfg(not(windows))]
    #[test]
    fn a_failed_close_keeps_the_process_and_can_be_retried() {
        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let process = close_test_process(ClosingKiller {
            calls: calls.clone(),
            fail_once: Arc::new(AtomicBool::new(true)),
        });
        let stopping = process.stop_requested.clone();
        lock_recovering(&manager.sessions).insert("retry".into(), process);
        assert!(manager.close("retry").is_err());
        assert!(manager.attachment("retry").unwrap().is_some());
        assert!(!stopping.load(Ordering::Acquire));
        assert!(manager.close("retry").is_ok());
        assert!(manager.attachment("retry").unwrap().is_none());
        assert_eq!(calls.load(Ordering::Acquire), 2);
    }

    #[test]
    fn closing_a_terminal_releases_sessions_before_stop_and_drops_handles_off_thread() {
        struct LockCheckingKiller {
            manager: std::sync::Weak<PtyManager>,
            drop_gate: Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>,
        }

        impl std::fmt::Debug for LockCheckingKiller {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("LockCheckingKiller")
            }
        }

        impl Clone for LockCheckingKiller {
            fn clone(&self) -> Self {
                Self {
                    manager: self.manager.clone(),
                    drop_gate: None,
                }
            }
        }

        impl ChildKiller for LockCheckingKiller {
            fn kill(&mut self) -> std::io::Result<()> {
                assert!(
                    self.manager.upgrade().unwrap().sessions.try_lock().is_ok(),
                    "closing must not hold the global sessions lock during process termination"
                );
                Ok(())
            }

            fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
                Box::new(self.clone())
            }
        }

        impl Drop for LockCheckingKiller {
            fn drop(&mut self) {
                if let Some((entered, release)) = self.drop_gate.take() {
                    entered.wait();
                    release.wait();
                }
            }
        }

        let manager = Arc::new(PtyManager::new(Arc::new(RemoteEventHub::new())));
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        let mut session = close_test_process(ClosingKiller {
            calls: Arc::default(),
            fail_once: Arc::default(),
        });
        session.killer = Box::new(LockCheckingKiller {
            manager: Arc::downgrade(&manager),
            drop_gate: Some((entered.clone(), release.clone())),
        });
        lock_recovering(&manager.sessions).insert("slow-close".into(), session);

        // `close()` must return immediately without waiting for ConPTY / process handle drop.
        manager.close("slow-close").unwrap();
        assert!(manager.attachment("slow-close").unwrap().is_none());
        entered.wait();
        release.wait();
    }

    impl ChildKiller for AttachmentKiller {
        fn kill(&mut self) -> std::io::Result<()> {
            panic!("attaching a viewer must not kill a running terminal");
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(self.clone())
        }
    }

    #[test]
    fn attachment_keeps_the_running_revision_and_grid_after_a_phone_disconnects() {
        let manager = PtyManager::new(Arc::new(RemoteEventHub::new()));
        let pair = native_pty_system()
            .openpty(PtySize {
                cols: 48,
                rows: 20,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut history = OutputHistory::new(48, 20);
        history.push(b"still running");
        lock_recovering(&manager.sessions).insert(
            "shared".into(),
            PtyProcess {
                #[cfg(windows)]
                job: None,
                #[cfg(unix)]
                session_leader: None,
                writer: Arc::new(Mutex::new(pair.master.take_writer().unwrap())),
                write_gate: Arc::new(tokio::sync::Mutex::new(())),
                viewport: Arc::new(Mutex::new(TerminalMaster {
                    master: pair.master,
                    // Disconnecting the driving viewer releases ownership, but does not resize the PTY.
                    active_viewport: None,
                    applied_viewport: Some(TerminalViewport { cols: 48, rows: 20 }),
                })),
                applied_size: Arc::new(AtomicU32::new(pack_viewport(TerminalViewport {
                    cols: 48,
                    rows: 20,
                }))),
                killer: Box::new(AttachmentKiller),
                stop_requested: Arc::new(AtomicBool::new(false)),
                runtime_revision: 0,
                instance_id: Some("test-process".into()),
                history: Arc::new(Mutex::new(history)),
                clipboard_images: Arc::default(),
            },
        );

        for _ in 0..2 {
            let attached = manager.attachment("shared").unwrap().unwrap();
            assert!(attached.attached);
            assert_eq!(attached.runtime_revision, 0);
            assert_eq!((attached.cols, attached.rows), (48, 20));
            assert_eq!(
                serde_json::to_value(&attached).unwrap()["runtimeRevision"],
                0
            );
        }
        assert!(manager
            .read_scrollback("shared")
            .unwrap()
            .data
            .contains("still running"));
        assert!(manager.attachment("absent").unwrap().is_none());
    }

    #[test]
    fn a_character_split_across_two_reads_survives_whole() {
        // Three bytes for one ideograph, cut where an 8 KiB read would happen to end.
        let text = "\u{6587}\u{4ef6}";
        let bytes = text.as_bytes();
        let (head, tail) = bytes.split_at(4);
        let mut reassembler = Utf8Reassembler::default();

        let first = reassembler.accept(head);
        let second = reassembler.accept(tail);

        // The half character is held back rather than published as a replacement.
        assert_eq!(String::from_utf8_lossy(&first), "\u{6587}");
        assert_eq!(String::from_utf8_lossy(&second), "\u{4ef6}");
        // And nothing is invented or lost: the two together are the original stream.
        assert_eq!([first, second].concat(), bytes);
    }

    #[test]
    fn a_read_holding_only_half_a_character_publishes_nothing_yet() {
        let bytes = "\u{6587}".as_bytes();
        let mut reassembler = Utf8Reassembler::default();

        assert!(reassembler.accept(&bytes[..2]).is_empty());
        assert_eq!(reassembler.accept(&bytes[2..]), bytes);
    }

    #[test]
    fn bytes_that_can_never_become_a_character_are_passed_on_rather_than_held() {
        let mut reassembler = Utf8Reassembler::default();

        // A stray 0xFF is invalid wherever it lands, so carrying it would stall the stream.
        let published = reassembler.accept(&[b'a', 0xFF, b'b']);

        assert_eq!(published, vec![b'a', 0xFF, b'b']);
        assert!(reassembler.carry.is_empty());
    }

    /// The user working in a view hands it the terminal, whoever held it before.
    #[test]
    fn working_in_a_view_hands_it_the_terminal() {
        assert!(should_apply_viewport(Some("desktop"), "phone", true));
        assert!(should_apply_viewport(None, "phone", true));
    }

    /// A window that merely changed shape keeps sizing the terminal only while it owns it, so a
    /// background client relaying out itself never reshapes what the user is reading elsewhere.
    #[test]
    fn a_reshaped_background_window_does_not_take_the_terminal() {
        assert!(!should_apply_viewport(Some("desktop"), "phone", false));
        assert!(!should_apply_viewport(None, "phone", false));
    }

    /// The view that owns the terminal keeps it through its own resizes — dragging the desktop
    /// window wider has to widen the agent with it.
    #[test]
    fn the_owning_view_keeps_the_terminal_when_it_resizes() {
        assert!(should_apply_viewport(Some("desktop"), "desktop", false));
    }

    #[test]
    fn unchanged_viewport_skips_pty_resize() {
        let grid = TerminalViewport { cols: 80, rows: 24 };
        assert!(should_resize_pty(None, grid));
        assert!(!should_resize_pty(Some(grid), grid));
        assert!(should_resize_pty(
            Some(grid),
            TerminalViewport { cols: 80, rows: 30 }
        ));
    }

    #[test]
    fn powershell_consumes_hidden_initial_commands() {
        let mut powershell = CommandBuilder::new("powershell.exe");
        assert!(configure_shell(
            &mut powershell,
            "powershell.exe",
            Some("codex")
        ));

        let mut pwsh = CommandBuilder::new("pwsh");
        assert!(configure_shell(&mut pwsh, "pwsh", Some("codex")));
    }

    #[cfg(unix)]
    #[test]
    fn only_shells_known_to_take_it_get_the_login_flag() {
        for (shell, expected) in [
            ("/bin/zsh", true),
            ("/opt/homebrew/bin/fish", true),
            ("/usr/bin/env", false),
            ("/opt/homebrew/bin/nu", false),
        ] {
            let mut command = CommandBuilder::new(shell);
            configure_shell(&mut command, shell, Some("codex"));
            assert_eq!(command.get_argv().len() == 2, expected, "{shell}");
        }
    }

    #[test]
    fn other_shells_keep_using_pty_input() {
        let mut bash = CommandBuilder::new("bash");
        assert!(!configure_shell(&mut bash, "bash", Some("codex")));
    }

    #[test]
    fn powershell_without_hidden_command_keeps_using_pty_input() {
        let mut powershell = CommandBuilder::new("powershell.exe");
        assert!(!configure_shell(&mut powershell, "powershell.exe", None));
    }

    /// portable-pty inverts `TerminateProcess`'s result on Windows, so every error it produces
    /// there is a success carrying whatever `GetLastError` held at the time. Treating any of them
    /// as a failure aborts the relaunch meant to replace the process.
    #[cfg(windows)]
    #[test]
    fn every_windows_kill_error_means_the_process_was_terminated() {
        // 0 "success", 6 invalid handle, 38 end of file — all observed in practice.
        for code in [0, 5, 6, 38] {
            let result = normalize_kill_result(Err(std::io::Error::from_raw_os_error(code)));

            assert!(result.is_ok(), "os error {code} should not fail the close");
        }
    }

    /// Only platforms whose kill result is trustworthy can report one.
    #[cfg(not(windows))]
    #[test]
    fn preserves_real_terminal_kill_errors() {
        let result = normalize_kill_result(Err(std::io::Error::from_raw_os_error(5)));

        assert!(matches!(result, Err(PtyError::Backend(_))));
    }

    #[cfg(unix)]
    #[test]
    fn closing_an_already_exited_terminal_succeeds() {
        let result = normalize_kill_result(Err(std::io::Error::from_raw_os_error(libc::ESRCH)));

        assert!(result.is_ok());
    }

    /// Feeds a snapshot to a terminal that has seen nothing, the way a reloading client does.
    fn replay_into(snapshot: &str, cols: u16, rows: u16) -> avt::Vt {
        let mut client = avt::Vt::builder()
            .size(usize::from(cols), usize::from(rows))
            .scrollback_limit(MAX_SCROLLBACK_ROWS)
            .build();
        client.feed_str(snapshot);
        client
    }

    /// The grid a terminal is showing right now, which is what a redraw has to reproduce exactly.
    fn visible_grid<'a>(view: impl Iterator<Item = &'a avt::Line>) -> Vec<String> {
        view.map(|line| line.text().trim_end().to_owned()).collect()
    }

    /// What a terminal is showing, with the trailing blank lines a comparison does not care about.
    fn shown(text: Vec<String>) -> Vec<String> {
        let mut lines: Vec<String> = text
            .into_iter()
            .map(|line| line.trim_end().to_owned())
            .collect();
        while lines.last().is_some_and(|line| line.is_empty()) {
            lines.pop();
        }
        lines
    }

    #[test]
    fn sequences_increase_by_one_per_chunk() {
        let mut history = OutputHistory::new(20, 4);

        assert_eq!(history.push(b"a"), 1);
        assert_eq!(history.push(b"b"), 2);
        assert_eq!(history.snapshot(3).sequence, 2);
        assert_eq!(history.snapshot(3).runtime_revision, 3);
    }

    #[test]
    fn remote_screen_skips_old_rows_but_preserves_grid_and_cursor() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"one\r\n\x1b[31mtwo\x1b[0m\r\nthree\r\nfour\r\nfive");
        let screen = history.read(
            3,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        assert_eq!(screen.runtime_revision, 3);
        assert_eq!(screen.sequence, 1);
        assert_eq!((history.cols, history.rows), (20, 3));
        assert_eq!(screen.history_rows, Some(2));
        assert_eq!(
            serde_json::to_value(&screen).unwrap()["grid"],
            serde_json::json!({ "cols": 20, "rows": 3 })
        );
        assert!(!screen.data.contains("one"));
        let client = replay_into(&screen.data, 20, 3);
        assert_eq!(
            visible_grid(client.view()),
            visible_grid(history.screen.view())
        );
        assert_eq!(client.cursor(), history.screen.cursor());
        let text = history.read(3, Some(ScrollbackRequest::History));
        assert!(text.grid.is_none());
        assert_eq!(text.data, "one\ntwo\nthree\nfour\nfive");
        assert_eq!(text.sequence, screen.sequence);
        let legacy = serde_json::to_value(history.snapshot(3)).unwrap();
        assert!(legacy["data"].as_str().unwrap().contains("one"));
        assert_eq!(legacy.as_object().unwrap().len(), 3);
    }

    #[test]
    fn remote_screen_can_hydrate_ansi_scrollback_while_keeping_resume_stream() {
        let screen_only: ScrollbackRequest = serde_json::from_str(r#"{"kind":"screen"}"#).unwrap();
        assert!(matches!(
            screen_only,
            ScrollbackRequest::Screen {
                include_scrollback: false
            }
        ));
        let with_scrollback: ScrollbackRequest =
            serde_json::from_str(r#"{"kind":"screen","includeScrollback":true}"#).unwrap();
        assert!(matches!(
            with_scrollback,
            ScrollbackRequest::Screen {
                include_scrollback: true
            }
        ));

        let mut history = OutputHistory::new(20, 3);
        history.push(b"one\r\n\x1b[31mtwo\x1b[0m\r\nthree\r\nfour\r\nfive");
        let hydrated = history.read(3, Some(with_scrollback));
        assert_eq!(hydrated.history_rows, Some(2));
        assert_eq!(hydrated.grid, Some(TerminalViewport { cols: 20, rows: 3 }));
        assert!(hydrated.stream.is_some());
        assert!(!hydrated.delta);

        let client = replay_into(&hydrated.data, 20, 3);
        let lines: Vec<String> = client
            .lines()
            .map(|line| line.text().trim_end().to_owned())
            .collect();
        assert_eq!(lines, ["one", "two", "three", "four", "five"]);

        history.push(b"\r\nsix");
        let delta = history.read(3, resume_from(&hydrated));
        assert!(delta.delta);
        assert_eq!(delta.data, "\r\nsix");
        assert_eq!(delta.stream, hydrated.stream);
    }

    #[test]
    fn remote_first_screen_cost_is_independent_of_scrollback_depth() {
        let mut history = OutputHistory::new(160, 40);
        let row = (0..20)
            .map(|n| format!("\x1b[38;2;{};120;232mabcdefgh", n * 10))
            .collect::<String>();
        for index in 0..640 {
            if index > 0 {
                history.push(b"\r\n");
            }
            history.push(row.as_bytes());
        }
        let full = history.snapshot(1);
        let first = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        assert_eq!(first.history_rows, Some(600));
        assert_eq!(
            visible_grid(replay_into(&first.data, 160, 40).view()),
            visible_grid(history.screen.view())
        );
        let wire_bytes =
            |snapshot: &TerminalScrollback| serde_json::to_vec(snapshot).unwrap().len();
        eprintln!(
            "640-row ANSI test: full {} bytes, screen {} bytes",
            wire_bytes(&full),
            wire_bytes(&first)
        );
        assert!(wire_bytes(&first) * 14 < wire_bytes(&full));
    }

    fn resume_from(snapshot: &TerminalScrollback) -> Option<ScrollbackRequest> {
        Some(ScrollbackRequest::Resume {
            stream: snapshot.stream.clone().unwrap(),
            sequence: snapshot.sequence,
        })
    }

    #[test]
    fn remote_resume_only_sends_the_contiguous_suffix_for_this_grid() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"before");
        assert!(history.resume.is_none());
        let base = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        let unchanged = history.read(1, resume_from(&base));
        assert!(unchanged.delta && unchanged.data.is_empty());
        assert_eq!(unchanged.grid, base.grid);
        history.push(b" and ");
        history.push("之后".as_bytes());
        let delta = history.read(1, resume_from(&base));
        assert!(delta.delta);
        assert_eq!(delta.grid, base.grid);
        assert_eq!(delta.data, " and 之后");
        assert_eq!(delta.sequence, 3);
        assert_eq!(delta.stream, base.stream);
        let client = replay_into(&(base.data.clone() + &delta.data), 20, 3);
        assert_eq!(
            visible_grid(client.view()),
            visible_grid(history.screen.view())
        );
        history.resize(32, 4);
        let resized = history.read(1, resume_from(&base));
        assert!(!resized.delta);
        assert_eq!(resized.grid, Some(TerminalViewport { cols: 32, rows: 4 }));
        assert_ne!(resized.stream, base.stream);
        assert!(resized.data.contains("before"));
        let mut other = OutputHistory::new(32, 4);
        other.push(b"new terminal");
        assert!(!other.read(1, resume_from(&resized)).delta);
        history.push(b"\x1b[?1049heditor");
        let alt = history.read(1, resume_from(&resized));
        assert!(!alt.delta);
        assert_eq!(alt.history_rows, Some(0));
        assert!(history
            .read(1, Some(ScrollbackRequest::History))
            .data
            .is_empty());
    }

    #[test]
    fn a_phone_missing_a_resize_rejoins_at_the_grid_that_encoded_the_screen() {
        let mut history = OutputHistory::new(49, 36);
        let phone = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        assert_eq!(phone.grid, Some(TerminalViewport { cols: 49, rows: 36 }));
        history.resize(120, 24);
        history.push("\x1b[3;52H从顶部滚到底，成功选中第14个终端。".as_bytes());
        let resumed = history.read(1, resume_from(&phone));
        assert!(!resumed.delta);
        let grid = resumed.grid.unwrap();
        assert_eq!((grid.cols, grid.rows), (120, 24));
        let client = replay_into(&resumed.data, grid.cols, grid.rows);
        assert_eq!(
            visible_grid(client.view()),
            visible_grid(history.screen.view())
        );
        assert_eq!(client.cursor(), history.screen.cursor());

        // A resize may also be the only change since the viewer went to sleep.
        history.resize(120, 18);
        let shorter = history.read(1, resume_from(&resumed));
        assert!(!shorter.delta);
        assert_eq!(shorter.sequence, resumed.sequence);
        assert_eq!(
            shorter.grid,
            Some(TerminalViewport {
                cols: 120,
                rows: 18
            })
        );
    }

    #[test]
    fn remote_resume_falls_back_when_either_bound_would_leave_a_gap() {
        let mut history = OutputHistory::new(20, 3);
        let base = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        for _ in 0..=MAX_RESUME_CHUNKS {
            history.push(b"x");
        }
        let fresh = history.read(1, resume_from(&base));
        assert!(!fresh.delta);
        assert!(fresh.data.contains('x'));
        let mut window = ResumeWindow::new().unwrap();
        window.push("a".repeat(MAX_RESUME_BYTES));
        window.push("b".to_owned());
        assert_eq!(window.bytes, 1);
        assert_eq!(window.missing(&window.stream, 0, 2), None);
        assert_eq!(window.missing(&window.stream, 1, 2).as_deref(), Some("b"));
        assert_eq!(window.missing(&window.stream, 3, 2), None);
        assert_eq!(window.missing("other", 1, 2), None);
    }

    /// Replaying a screen has to survive whatever an agent draws, not just the cases someone
    /// thought to write down — a terminal that redraws, resizes and writes wide characters is
    /// exactly where the previous parser asserted its way out of a usable terminal.
    #[test]
    fn a_snapshot_reproduces_the_screen_across_many_random_sessions() {
        // xorshift, so a failure is reproducible from the round number alone.
        let mut state = 0x2026_09_11_u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };

        for round in 0..300 {
            let mut history = OutputHistory::new(80, 24);
            for _ in 0..30 {
                match next() % 7 {
                    0 => history.push(
                        format!("\x1b[3{}m混合 output 中文\x1b[0m\r\n", next() % 8).as_bytes(),
                    ),
                    1 => history.push(format!("\x1b[{}A\x1b[K", 1 + next() % 20).as_bytes()),
                    2 => history
                        .push(format!("\x1b[{};{}H", 1 + next() % 24, 1 + next() % 80).as_bytes()),
                    3 => history.push(b"\x1b[?1049h"),
                    4 => history.push(b"\x1b[?1049l"),
                    5 => {
                        history.resize(40 + (next() % 200) as u16, 10 + (next() % 40) as u16);
                        0
                    }
                    _ => history
                        .push(format!("{}\r\n", "x".repeat((next() % 100) as usize)).as_bytes()),
                };
            }

            let snapshot = history.snapshot(1);
            let (rows, cols) = (history.rows, history.cols);
            let client = replay_into(&snapshot.data, cols, rows);
            // The visible grid is compared, not the scrollback: a line kept from before a resize
            // stays at the width it was written at, so replaying it wraps where the stored line
            // does not. Every client wraps it the same way, so what they show still agrees — it is
            // only the backend's own copy that holds the longer line.
            assert_eq!(
                visible_grid(client.view()),
                visible_grid(history.screen.view()),
                "round {round} did not reproduce the screen"
            );
        }
    }

    /// A mode sequence can be cut in half by a read boundary the same way a character can, and
    /// losing one is silent: the terminal looks right and stops reporting the mouse.
    #[test]
    fn a_mode_sequence_split_across_reads_is_still_seen() {
        let mut history = OutputHistory::new(20, 4);

        history.push(b"\x1b[?1000h\x1b[?10");
        history.push(b"06h\x1b[?2004hprompt");

        let restored = history.modes.formatted();
        assert!(restored.contains("\x1b[?1000h"));
        assert!(restored.contains("\x1b[?1006h"));
        assert!(restored.contains("\x1b[?2004h"));
    }

    #[test]
    fn a_mode_the_program_turned_off_is_not_restored() {
        let mut history = OutputHistory::new(20, 4);

        history.push(b"\x1b[?1000h\x1b[?1006h");
        history.push(b"\x1b[?1000l");

        let restored = history.modes.formatted();
        assert!(!restored.contains("\x1b[?1000h"));
        assert!(restored.contains("\x1b[?1006h"));
    }

    /// Runs something that panics without the default hook printing a backtrace for it.
    fn quietly<T>(body: impl FnOnce() -> T) -> std::thread::Result<T> {
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(body));
        std::panic::set_hook(hook);
        result
    }

    /// The parser asserts invariants a resize can break, and an unwind out of one would poison the
    /// mutex the screen lives behind — permanently, for the life of the process. That is what left
    /// a terminal showing an empty screen marked "stopped" while its agent kept running.
    #[test]
    fn a_panicking_screen_operation_costs_the_scrollback_not_the_terminal() {
        let mut history = OutputHistory::new(20, 4);
        history.push(b"drawn before the parser gave up");

        let result = quietly(|| {
            let mut history = OutputHistory::new(20, 4);
            history.push(b"first");
            let outcome = history.guard("a parser that panics", |_| panic!("parser gave up"));
            assert!(outcome.is_none());
            // The screen was rebuilt at the same grid, so the terminal keeps working.
            assert_eq!(history.push(b"drawn after"), 2);
            history.snapshot(1).data
        });

        let replayed = result.expect("the panic must not escape the guard");
        assert!(replayed.contains("drawn after"));
        // The sequence keeps counting, so a client can still tell what it has already seen.
        assert_eq!(history.push(b"and the original history is unaffected"), 2);
    }

    /// A poisoned lock stays poisoned, so refusing it would disable every terminal for good.
    #[test]
    fn a_poisoned_lock_is_recovered_rather_than_refused() {
        let lock = Mutex::new(String::from("still here"));

        let _ = quietly(|| {
            let _guard = lock.lock().expect("first lock succeeds");
            panic!("a holder panicked");
        });

        assert!(lock.lock().is_err(), "the lock should now be poisoned");
        assert_eq!(*lock_recovering(&lock), "still here");
    }

    #[test]
    fn a_terminal_that_has_drawn_nothing_replays_as_nothing() {
        let mut history = OutputHistory::new(20, 4);

        assert!(history.snapshot(1).data.is_empty());

        history.push(b"first output");

        assert!(history.snapshot(1).data.contains("first output"));
    }

    /// The whole point of replaying a screen rather than a stream: what the client ends up showing
    /// is what the terminal is showing, cell for cell.
    #[test]
    fn a_replayed_snapshot_reproduces_the_screen() {
        let mut history = OutputHistory::new(20, 4);
        history.push(b"\x1b[31mred\x1b[0m\r\nplain\r\n\x1b[1;32mbold green\x1b[0m");

        let snapshot = history.snapshot(1);

        let client = replay_into(&snapshot.data, 20, 4);
        assert_eq!(shown(client.text()), shown(history.screen.text()));
        assert_eq!(client.cursor(), history.screen.cursor());
    }

    /// A cut in the middle of a frame is exactly what replaying a raw stream could not survive.
    #[test]
    fn a_snapshot_taken_mid_frame_still_replays_whole() {
        let mut history = OutputHistory::new(20, 4);
        // A redraw split across reads, the second half of which has not arrived yet.
        history.push(b"\x1b[H\x1b[2Jfirst line\r\nsecond li");

        let client = replay_into(&history.snapshot(1).data, 20, 4);

        assert_eq!(shown(client.text()), shown(history.screen.text()));
        assert!(shown(client.text())
            .iter()
            .any(|line| line.contains("second li")));
    }

    #[test]
    fn lines_that_scrolled_off_are_replayed_above_the_screen() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"one\r\ntwo\r\nthree\r\nfour\r\nfive");

        let snapshot = history.snapshot(1);

        // The visible grid holds the last three lines; the first two are only in the scrollback.
        let client = replay_into(&snapshot.data, 20, 3);
        let history_and_screen: Vec<String> = client
            .lines()
            .map(|line| line.text().trim_end().to_owned())
            .collect();
        assert_eq!(history_and_screen, ["one", "two", "three", "four", "five"]);
        assert_eq!(client.view().count(), 3);
    }

    #[test]
    fn erase_saved_lines_keeps_cleared_output_out_of_split_and_remote_replays() {
        let mut history = OutputHistory::new(100, 20);
        history.push(&b"old\r\n".repeat(60));
        let full = || {
            Some(ScrollbackRequest::Screen {
                include_scrollback: true,
            })
        };
        let before = history.read(1, full());
        assert_eq!(before.history_rows, Some(41));

        // PowerShell clear via ConPTY, split between two PTY reads, then a short resumed prompt.
        history.push(b"\x1b[1;1H\x1b[H\x1b[2J\x1b[3");
        history.push(b"Jnew\r\nprompt");
        assert_eq!(
            history.read(1, Some(ScrollbackRequest::History)).data,
            "new\nprompt"
        );
        let resumed = history.read(1, resume_from(&before));
        assert!(!resumed.delta);
        assert_eq!(resumed.history_rows, Some(0));
        assert!(!resumed.data.contains("old"));

        for (cols, rows) in [(48, 20), (48, 28), (100, 20)] {
            history.resize(cols, rows);
            let client = replay_into(&history.snapshot(1).data, cols, rows);
            assert_eq!(client.lines().count(), usize::from(rows));
            assert_eq!(shown(client.text()), ["new", "prompt"]);
            let remote = history.read(1, full());
            assert_eq!(remote.history_rows, Some(0));
            assert!(!remote.data.contains("old"));
        }
    }

    #[test]
    fn erase_saved_lines_preserves_the_view_and_subsequent_scrollback() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"old\r\none\r\ntwo\r\n\x1b[31mthree\x1b[?25l\x1b[?2004h");
        let cursor = history.screen.cursor();
        history.push(b"\x1b[3J");
        assert_eq!(history.screen.cursor(), cursor);
        assert_eq!(history.screen.lines().count(), 3);
        assert_eq!(
            history.read(1, Some(ScrollbackRequest::History)).data,
            "one\ntwo\nthree"
        );
        history.push(b"!\r\nfour");
        let snapshot = history.snapshot(1);
        let client = replay_into(&snapshot.data, 20, 3);
        assert_eq!(shown(client.text()), ["one", "two", "three!", "four"]);
        assert!(!client.cursor().visible);
        assert!(snapshot.data.contains("\x1b[?2004h"));
        assert!(snapshot.data.contains("\x1b[0;31mthree!"));
    }

    #[test]
    fn erase_saved_lines_preserves_wide_cells_pending_wrap_and_saved_cursor() {
        let mut history = OutputHistory::new(8, 3);
        let mut control = avt::Vt::new(8, 3);
        let output = "old\r\n12345678中文\x1b[32m\x1b7\r\nabcdefgh";
        control.feed_str(output);
        history.push(output.as_bytes());
        assert!(history.screen.lines().count() > 3);
        history.push(b"\x1b[3J");
        assert_eq!(history.screen.lines().count(), 3);
        // A clear should have no effect on the next printable character or DECRC.
        for suffix in ["", "续", "\x1b8!"] {
            control.feed_str(suffix);
            history.push(suffix.as_bytes());
            assert_eq!(history.screen.cursor(), control.cursor());
            assert!(history.screen.view().eq(control.view()));
        }
    }

    #[test]
    fn erase_saved_lines_invalidates_a_resume_even_before_the_first_scroll() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"start");
        let before = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: false,
            }),
        );
        history.push(b" more\x1b[H\x1b[2J\x1b[3J");
        let cleared = history.read(1, resume_from(&before));
        assert!(!cleared.delta);
        assert_eq!(cleared.history_rows, Some(0));
        assert!(cleared.data.is_empty());
        history.push(b"fresh");
        let next = history.read(1, resume_from(&cleared));
        assert!(next.delta);
        assert_eq!(next.data, "fresh");
    }

    #[test]
    fn erase_saved_lines_takes_effect_in_order_within_a_single_read() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"old\r\nold\r\nold\r\nold\x1b[H\x1b[2J\x1b[3Ja\r\nb\r\nc\r\nd\r\ne");
        let remote = history.read(
            1,
            Some(ScrollbackRequest::Screen {
                include_scrollback: true,
            }),
        );
        assert_eq!(remote.history_rows, Some(2));
        assert_eq!(
            shown(replay_into(&remote.data, 20, 3).text()),
            ["a", "b", "c", "d", "e"]
        );
    }

    #[test]
    fn erase_saved_lines_does_not_confuse_screen_erasure_or_an_alternate_buffer() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"saved\r\na\r\nb\r\nc\x1b[H\x1b[2Jshell");
        assert_eq!(
            history.read(1, Some(ScrollbackRequest::History)).data,
            "saved\nshell"
        );
        history.push(b"\x1b[?1049h\x1b[3Jeditor\x1b[?1049l");
        assert_eq!(
            history.read(1, Some(ScrollbackRequest::History)).data,
            "saved\nshell"
        );
    }

    /// Input modes decide how the client's keyboard and mouse report, so a reload has to restore
    /// them — losing mouse tracking is what stops a phone scrolling an agent's viewer.
    #[test]
    fn input_modes_survive_the_replay() {
        let mut history = OutputHistory::new(20, 4);
        history.push(b"\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25lprompt");

        // avt models the screen, not how input is reported, so the modes are read back from the
        // snapshot the way a client's own tracker would see them.
        let mut restored = InputModes::default();
        restored.observe(history.snapshot(1).data.as_bytes());

        assert_eq!(restored.formatted(), history.modes.formatted());
        for mode in ["\u{1b}[?1000h", "\u{1b}[?1006h", "\u{1b}[?2004h"] {
            assert!(restored.formatted().contains(mode), "missing {mode:?}");
        }
        let client = replay_into(&history.snapshot(1).data, 20, 4);
        assert!(!client.cursor().visible);
    }

    /// A program on the alternate screen owns the whole grid, and nothing sits behind it.
    #[test]
    fn the_alternate_screen_replays_without_the_scrollback_behind_it() {
        let mut history = OutputHistory::new(20, 3);
        history.push(b"shell one\r\nshell two\r\nshell three\r\nshell four\r\n");
        history.push(b"\x1b[?1049heditor");

        let client = replay_into(&history.snapshot(1).data, 20, 3);

        // The alternate screen owns the whole grid. avt keeps the normal screen underneath it, so
        // the alternate grid is what `lines()` describes while `text()` still describes the one
        // beneath — which is also why no scrollback is replayed behind it.
        let alternate: Vec<String> = client
            .lines()
            .map(|line| line.text().trim_end().to_owned())
            .collect();
        assert!(alternate.iter().any(|line| line.contains("editor")));
        assert!(!alternate.iter().any(|line| line.contains("shell")));
    }

    #[test]
    fn a_resize_re_lays_out_the_screen_instead_of_discarding_it() {
        let mut history = OutputHistory::new(40, 4);
        history.push(b"kept across the resize");
        let sequence = history.last_sequence;

        history.resize(20, 4);

        assert!(history.snapshot(1).data.contains("kept across"));
        // The stream keeps counting, so a client can still tell what it has already seen.
        assert_eq!(history.last_sequence, sequence);
        assert_eq!(history.push(b" and after it"), sequence + 1);
    }

    #[test]
    fn multi_byte_characters_split_across_chunks_survive_the_replay() {
        let mut history = OutputHistory::new(20, 4);
        let encoded = "中".as_bytes();

        history.push(&encoded[..1]);
        history.push(&encoded[1..]);

        assert!(history.snapshot(1).data.contains('中'));
    }

    #[test]
    fn adaptive_coalescing_emits_idle_first_chunk_immediately_and_batches_bursts() {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
        let producer = thread::spawn(move || {
            tx.send(b"first".to_vec()).unwrap();
            tx.send(b"-a".to_vec()).unwrap();
            tx.send(b"-b".to_vec()).unwrap();
            tx.send(b"-c".to_vec()).unwrap();
            drop(tx);
        });
        let mut emitted = Vec::new();
        coalesce_output_stream(rx, Duration::from_millis(25), 1024, |chunk| {
            emitted.push(String::from_utf8_lossy(chunk).into_owned());
        });
        producer.join().unwrap();

        assert_eq!(emitted.concat(), "first-a-b-c");
        assert_eq!(emitted.first().map(String::as_str), Some("first"));
        assert!(
            emitted.len() <= 2,
            "burst chunks should merge into a single flush on EOF, got {emitted:?}"
        );
    }

    #[test]
    fn an_unknown_terminal_replays_as_nothing() {
        let scrollback = TerminalScrollback::empty();

        assert!(scrollback.data.is_empty());
        assert_eq!(scrollback.sequence, 0);
        assert_eq!(scrollback.runtime_revision, 0);
    }
}

fn line_ending() -> &'static str {
    if cfg!(windows) {
        "\r\n"
    } else {
        "\n"
    }
}
