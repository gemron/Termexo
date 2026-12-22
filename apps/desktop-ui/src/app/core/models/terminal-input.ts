import { stripTerminalControl } from './terminal-output';

/**
 * How Termexo hands a prepared prompt to an Agent terminal.
 *
 * Claude Code and Codex CLI both read their input as whole PTY chunks, so a clear key, a bracketed
 * paste and the Enter that submits it collapse into a single keystroke when they travel in one
 * write: the agent either keeps the Enter as pasted text and never runs the prompt, or honours only
 * the leading clear key and drops everything after it. Writing them apart, with a pause for the
 * terminal UI to repaint, keeps every step its own key event.
 */

/** How long to wait between the writes that make up one prompt delivery. */
export const TERMINAL_INPUT_SETTLE_MS = 120;
/** Codex defers large/multiline pastes before accepting a submit key. */
export const TERMINAL_PASTE_SETTLE_MS = 1_000;
/** Observe the composer for long Codex submissions; short prompts keep the normal delay. */
export const CODEX_LONG_PROMPT_CHARS = 500;
const CODEX_PASTE_TIMEOUT_MS = 4_000;
/** Ctrl+U, so a prompt never lands behind whatever the input already held. */
export const TERMINAL_CLEAR_INPUT_KEY = '\x15';
/** Enter, which submits whatever the input currently holds. */
export const TERMINAL_SUBMIT_KEY = '\r';

export const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';
/** Control characters an agent input cannot represent; newlines survive inside a paste. */
const UNSUPPORTED_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** Wraps a prompt so multi-line text arrives as one insertion instead of many submissions. */
export function bracketedPaste(content: string): string {
  const safeContent = content.replace(/\r\n?/g, '\n').replace(UNSUPPORTED_CONTROL, '');
  return `${BRACKETED_PASTE_START}${safeContent}${BRACKETED_PASTE_END}`;
}

/** The ordered writes that place `content` in an Agent input, optionally submitting it. */
export function terminalPromptWrites(content: string, submit: boolean): string[] {
  const writes = [TERMINAL_CLEAR_INPUT_KEY, bracketedPaste(content)];
  return submit ? [...writes, TERMINAL_SUBMIT_KEY] : writes;
}

/** Match the CLI launch argument for generated instructions only. ConPTY can
 * split a Codex paste at a newline. Preserve user drafts and clipboard text. */
export function generatedAgentPrompt(agent: string, prompt: string): string {
  return agent === 'codex' ? prompt.replace(/\r\n?|\n/g, ' ') : prompt;
}

/** Focus, cursor-position, and device-attribute replies emitted by xterm without a keystroke. */
const TERMINAL_QUERY_REPLY = /^\x1b(?:\[[IO]|\[[\d;?>]*[Rc])$/;

/**
 * A completed PTY write only means the pipe accepted the bytes. Codex on Windows
 * can still be collecting a paste when the normal submit delay expires. Observe
 * the live composer repaint, including markers split across reads, before Enter.
 */
export class CodexPromptPaste {
  private readonly suffix: string;
  private tail = '';
  private painted = false;
  private resume?: () => void;
  private phase: 'clearing' | 'pasting' | 'submitted' | 'interrupted' = 'clearing';

  get state() {
    return this.phase;
  }

  constructor(prompt: string) {
    // Shorter messages appear as text instead of a collapsed paste. Ignore
    // spacing that the TUI may have drawn with cursor movement.
    this.suffix = prompt.slice(-32).replace(/\s/g, '').slice(-16);
  }

  beginPaste(): void {
    this.phase = 'pasting';
  }

  /** Keep terminal query replies separate from real input during clear and paste. */
  userInput(data: string): void {
    if (this.phase === 'submitted' || this.phase === 'interrupted') return;
    if (TERMINAL_QUERY_REPLY.test(data)) return;
    this.phase = this.phase === 'pasting' && data === TERMINAL_SUBMIT_KEY ? 'submitted' : 'interrupted';
    this.resume?.();
  }

  observe(data: string): void {
    if (this.phase !== 'pasting' || this.painted) return;
    this.tail = (this.tail + data.slice(-2048)).slice(-2048);
    const text = stripTerminalControl(this.tail).replace(/\s/g, '');
    if (!/\[PastedContent[\d,]+chars?\]/i.test(text) &&
        !(this.suffix.length >= 12 && text.includes(this.suffix))) return;
    this.painted = true;
    this.resume?.();
  }

  /** Some versions render the text directly. Never wait indefinitely or retry Enter. */
  async settle(): Promise<void> {
    await new Promise<void>((resolve) => {
      if (this.painted || this.phase !== 'pasting') return resolve();
      const timeout = window.setTimeout(resolve, CODEX_PASTE_TIMEOUT_MS);
      this.resume = () => {
        window.clearTimeout(timeout);
        resolve();
      };
    });
    await new Promise<void>((resolve) => window.setTimeout(resolve, TERMINAL_INPUT_SETTLE_MS));
  }
}
