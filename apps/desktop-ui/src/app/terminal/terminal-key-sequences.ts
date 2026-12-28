import type { AgentType } from '../core/models/workspace.models';

/** xterm encodes Shift+Enter as a plain CR. Use the CLI's existing multiline binding. */
export const ALT_ENTER = '\x1b\r';

export function agentNewline(agent: AgentType): string {
  // Grok uses Ctrl+J to scroll. Claude and OpenCode also accept Alt+Enter.
  // The remaining agents use Ctrl+J, just like their touch shortcut.
  return agent === 'claude' || agent === 'grok' || agent === 'opencode' ? ALT_ENTER : '\n';
}

/** Reverse tab (CSI Z), what a terminal sends for Shift+Tab. */
export const REVERSE_TAB_SEQUENCE = '\x1b[Z';

/**
 * Escape, the key both Claude Code and Codex CLI advertise as "esc to interrupt".
 *
 * It stops the turn the agent is running without ending the session, so the transcript stays
 * resumable — unlike Ctrl+C, which quits the CLI.
 */
export const AGENT_INTERRUPT_SEQUENCE = '\x1b';
export const AMP_INTERRUPT_SEQUENCE = '\x1b\x1b';

/** The four arrow keys in both forms; the application form is the one DECCKM selects. */
const CURSOR_KEY_SEQUENCES = {
  normal: { up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D' },
  application: { up: '\x1bOA', down: '\x1bOB', right: '\x1bOC', left: '\x1bOD' },
} as const;

export type CursorDirection = keyof typeof CURSOR_KEY_SEQUENCES.normal;

/**
 * The arrow keys as the program in the terminal currently expects them.
 *
 * A full-screen agent switches to application cursor keys, and an arrow sent in the other form
 * reaches it as a stray escape followed by letters instead of a move through its menu.
 */
export function cursorKeySequences(
  applicationCursorKeys: boolean,
): Readonly<Record<CursorDirection, string>> {
  return applicationCursorKeys ? CURSOR_KEY_SEQUENCES.application : CURSOR_KEY_SEQUENCES.normal;
}

/** A key on the touch keypad, which stands in for the keys a phone keyboard does not have. */
export type QuickKey =
  | 'escape'
  | 'doubleEscape'
  | 'tab'
  | 'shiftTab'
  | 'backspace'
  | 'enter'
  | 'ctrlC'
  | 'ctrlO'
  | 'ctrlR'
  | 'ctrlS'
  | 'ctrlT'
  | 'ctrlP'
  | 'ctrlL'
  | 'ctrlJ'
  | 'ctrlXThenM'
  | 'shiftLeft'
  | 'pageUp'
  | 'pageDown'
  | 'home'
  | 'end'
  | CursorDirection;

interface KeyLike {
  readonly type: string;
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/**
 * Returns the sequence a key event should write to the PTY, or null to let xterm handle it.
 *
 * xterm 6 emits nothing for Shift+Tab, so agents that cycle modes with it — Claude Code among
 * them — never receive the key. Other modifier combinations are left alone: Ctrl+Shift+Tab is a
 * tab-switching shortcut, not terminal input.
 */
export function terminalKeySequence(event: KeyLike): string | null {
  if (event.type !== 'keydown' || event.key !== 'Tab' || !event.shiftKey) {
    return null;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }
  return REVERSE_TAB_SEQUENCE;
}

/** Clipboard paste belongs to the terminal input, including full-screen agent prompts. */
export function terminalPasteShortcut(event: KeyLike, browser = false): boolean {
  if (event.type !== 'keydown' || event.altKey) {
    return false;
  }
  if (event.metaKey) return browser && !event.ctrlKey && event.key.toLowerCase() === 'v';
  return (
    (event.ctrlKey && event.key.toLowerCase() === 'v') ||
    (!event.ctrlKey && event.shiftKey && event.key === 'Insert')
  );
}

/** The highest tab position `Alt`+digit can reach, one per digit key. */
const MAX_DIRECT_TAB_INDEX = 9;

/** A tab action the workbench performs instead of the focused terminal consuming the key. */
export type WorkbenchShortcut =
  | { readonly action: 'openTabSwitcher' }
  | { readonly action: 'openSessionCenter' }
  | { readonly action: 'openPromptLibrary' }
  | { readonly action: 'openWorkCenter' }
  /** Moves the selection `delta` tabs along the strip, wrapping at both ends. */
  | { readonly action: 'cycleTab'; readonly delta: -1 | 1 }
  /** Moves the active terminal itself `delta` positions along the strip. */
  | { readonly action: 'moveTab'; readonly delta: -1 | 1 }
  /** Selects the tab at this zero-based position. */
  | { readonly action: 'selectTab'; readonly index: number };

/**
 * Returns the workbench action a key event triggers, or null when the terminal owns the key.
 *
 * A focused terminal sees these combinations first. Recognising them here lets the panel refuse
 * them — so xterm never writes them to the PTY — while the shell acts on the same event as it
 * bubbles, without the two ends keeping separate lists that could drift apart.
 */
export function workbenchShortcut(event: KeyLike): WorkbenchShortcut | null {
  if (event.type !== 'keydown' || event.metaKey) {
    return null;
  }

  if (event.ctrlKey && !event.altKey) {
    if (event.shiftKey && event.key === ' ') return { action: 'openTabSwitcher' };
    if (event.shiftKey && event.key.toLowerCase() === 'h') return { action: 'openSessionCenter' };
    if (event.shiftKey && event.key.toLowerCase() === 'p') return { action: 'openPromptLibrary' };
    if (event.shiftKey && event.key.toLowerCase() === 'k') return { action: 'openWorkCenter' };
    if (event.key === 'Tab') {
      return { action: 'cycleTab', delta: event.shiftKey ? -1 : 1 };
    }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      const delta = event.key === 'PageDown' ? 1 : -1;
      return { action: event.shiftKey ? 'moveTab' : 'cycleTab', delta };
    }
  }

  // Alt alone: Ctrl+Alt+digit is AltGr on several keyboard layouts and types a character.
  if (event.altKey && !event.ctrlKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
    const index = Number(event.key) - 1;
    return index < MAX_DIRECT_TAB_INDEX ? { action: 'selectTab', index } : null;
  }

  return null;
}
