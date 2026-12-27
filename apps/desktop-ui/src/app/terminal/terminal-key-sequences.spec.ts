import {
  AGENT_INTERRUPT_SEQUENCE,
  type QuickKey,
  REVERSE_TAB_SEQUENCE,
  terminalKeySequence,
  terminalPasteShortcut,
  workbenchShortcut,
} from './terminal-key-sequences';
import { quickKeySequence } from './terminal-quick-key-sequences';

describe('quickKeySequence', () => {
  it('sends the same bytes a keyboard would for the keys a phone lacks', () => {
    expect(quickKeySequence('escape', false)).toBe(AGENT_INTERRUPT_SEQUENCE);
    expect(quickKeySequence('shiftTab', false)).toBe(REVERSE_TAB_SEQUENCE);
    expect(quickKeySequence('tab', false)).toBe('\t');
    expect(quickKeySequence('backspace', false)).toBe('\x7f');
    expect(quickKeySequence('enter', false)).toBe('\r');
    expect(quickKeySequence('ctrlC', false)).toBe('\x03');
  });

  it('sends arrows in the normal cursor-key form by default', () => {
    expect(quickKeySequence('up', false)).toBe('\x1b[A');
    expect(quickKeySequence('down', false)).toBe('\x1b[B');
    expect(quickKeySequence('right', false)).toBe('\x1b[C');
    expect(quickKeySequence('left', false)).toBe('\x1b[D');
  });

  it('switches arrows to the application form a full-screen agent asks for', () => {
    expect(quickKeySequence('up', true)).toBe('\x1bOA');
    expect(quickKeySequence('down', true)).toBe('\x1bOB');
    expect(quickKeySequence('right', true)).toBe('\x1bOC');
    expect(quickKeySequence('left', true)).toBe('\x1bOD');
  });

  it('keeps keys that have no application form unchanged under DECCKM', () => {
    expect(quickKeySequence('escape', true)).toBe(AGENT_INTERRUPT_SEQUENCE);
    expect(quickKeySequence('enter', true)).toBe('\r');
  });
});

function keyEvent(overrides: Partial<Parameters<typeof terminalKeySequence>[0]> = {}) {
  return {
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('terminalKeySequence', () => {
  it('sends reverse tab for Shift+Tab, which xterm itself never emits', () => {
    expect(terminalKeySequence(keyEvent())).toBe(REVERSE_TAB_SEQUENCE);
  });

  it('leaves plain Tab to xterm', () => {
    expect(terminalKeySequence(keyEvent({ shiftKey: false }))).toBeNull();
  });

  it('ignores keyup so the sequence is sent once per press', () => {
    expect(terminalKeySequence(keyEvent({ type: 'keyup' }))).toBeNull();
  });

  it('leaves Ctrl+Shift+Tab alone, since that switches tabs rather than typing', () => {
    expect(terminalKeySequence(keyEvent({ ctrlKey: true }))).toBeNull();
    expect(terminalKeySequence(keyEvent({ altKey: true }))).toBeNull();
    expect(terminalKeySequence(keyEvent({ metaKey: true }))).toBeNull();
  });

  it('ignores other keys', () => {
    expect(terminalKeySequence(keyEvent({ key: 'Enter' }))).toBeNull();
  });
});

describe('terminalPasteShortcut', () => {
  it('recognizes Shift+Insert without consuming other Insert combinations or keyup', () => {
    expect(terminalPasteShortcut(keyEvent({ key: 'Insert' }))).toBe(true);
    for (const modifier of [
      { shiftKey: false },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { type: 'keyup' },
    ]) {
      expect(terminalPasteShortcut(keyEvent({ key: 'Insert', ...modifier }))).toBe(false);
    }
  });
  it('recognizes Ctrl+V and Ctrl+Shift+V only on keydown', () => {
    expect(terminalPasteShortcut(keyEvent({ key: 'v', ctrlKey: true, shiftKey: false }))).toBe(
      true,
    );
    expect(terminalPasteShortcut(keyEvent({ key: 'V', ctrlKey: true }))).toBe(true);
    expect(terminalPasteShortcut(keyEvent({ key: 'v', ctrlKey: true, type: 'keyup' }))).toBe(false);
    expect(terminalPasteShortcut(keyEvent({ key: 'v', ctrlKey: true, altKey: true }))).toBe(false);
    expect(terminalPasteShortcut(keyEvent({ key: 'v', ctrlKey: false }))).toBe(false);
  });

  it('encodes agent shortcuts and leader combinations without inserting a submission', () => {
    const shortcuts: Partial<Record<QuickKey, string>> = {
      doubleEscape: '\x1b\x1b',
      ctrlS: '\x13',
      ctrlO: '\x0f',
      ctrlR: '\x12',
      ctrlT: '\x14',
      ctrlP: '\x10',
      ctrlL: '\x0c',
      ctrlJ: '\n',
      ctrlXThenM: '\x18m',
      pageUp: '\x1b[5~',
      pageDown: '\x1b[6~',
      home: '\x1b[H',
      end: '\x1b[F',
    };
    for (const [key, expected] of Object.entries(shortcuts)) {
      expect(quickKeySequence(key as QuickKey, false)).toBe(expected);
      expect(quickKeySequence(key as QuickKey, true)).toBe(expected);
      expect(expected).not.toContain('\r');
    }
  });
});

describe('workbenchShortcut', () => {
  it('keeps the agent shortcuts Ctrl+P, Ctrl+H, and Ctrl+K separate from workbench shortcuts', () => {
    for (const [key, action] of [
      ['P', 'openPromptLibrary'],
      ['h', 'openSessionCenter'],
      ['k', 'openWorkCenter'],
    ]) {
      expect(workbenchShortcut(keyEvent({ key, ctrlKey: true, shiftKey: true }))).toEqual({ action });
      expect(workbenchShortcut(keyEvent({ key, ctrlKey: true, shiftKey: false }))).toBeNull();
      expect(workbenchShortcut(keyEvent({ key, ctrlKey: true, altKey: true }))).toBeNull();
    }
  });

  it('cycles tabs with Ctrl+Tab, backwards when Shift is held', () => {
    expect(workbenchShortcut(keyEvent({ ctrlKey: true, shiftKey: false }))).toEqual({
      action: 'cycleTab',
      delta: 1,
    });
    expect(workbenchShortcut(keyEvent({ ctrlKey: true }))).toEqual({
      action: 'cycleTab',
      delta: -1,
    });
  });

  it('cycles with Ctrl+PageUp/PageDown and moves the tab when Shift is added', () => {
    expect(
      workbenchShortcut(keyEvent({ key: 'PageDown', ctrlKey: true, shiftKey: false })),
    ).toEqual({ action: 'cycleTab', delta: 1 });
    expect(workbenchShortcut(keyEvent({ key: 'PageUp', ctrlKey: true }))).toEqual({
      action: 'moveTab',
      delta: -1,
    });
  });

  it('selects a tab by position with Alt and a digit', () => {
    expect(workbenchShortcut(keyEvent({ key: '3', altKey: true, shiftKey: false }))).toEqual({
      action: 'selectTab',
      index: 2,
    });
  });

  it('leaves Ctrl+Alt+digit to the keyboard layout, where it may be AltGr', () => {
    expect(
      workbenchShortcut(keyEvent({ key: '3', altKey: true, ctrlKey: true, shiftKey: false })),
    ).toBeNull();
  });

  it('claims nothing the terminal itself uses', () => {
    expect(workbenchShortcut(keyEvent())).toBeNull();
    expect(workbenchShortcut(keyEvent({ key: 'Enter', ctrlKey: true }))).toBeNull();
    expect(workbenchShortcut(keyEvent({ ctrlKey: true, type: 'keyup' }))).toBeNull();
  });
});
