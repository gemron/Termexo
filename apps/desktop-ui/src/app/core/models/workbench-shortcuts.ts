/** Kept independent of Angular so both xterm and the window handler use the same rules. */
type SimpleCommand = 'openTabSwitcher' | 'openSessionCenter' | 'openPromptLibrary' | 'openWorkCenter' |
  'closeTab' | 'toggleLeft' | 'toggleRight' | 'foldCode' | 'unfoldCode';

export type WorkbenchShortcut =
  | { [K in SimpleCommand]: { action: K } }[SimpleCommand]
  | { action: 'cycleTab' | 'moveTab'; delta: -1 | 1 }
  | { action: 'selectTab'; index: number };

export interface ShortcutDefinition {
  id: string;
  label: string;
  keys: string;
  command: WorkbenchShortcut;
}

export const TAB_SHORTCUTS: ShortcutDefinition[] = [
  { id: 'closeTab', label: 'keys.close', keys: 'Ctrl+Shift+X', command: { action: 'closeTab' } },
  { id: 'nextTab', label: 'keys.next', keys: 'Ctrl+Tab', command: { action: 'cycleTab', delta: 1 } },
  { id: 'previousTab', label: 'keys.previous', keys: 'Ctrl+Shift+Tab', command: { action: 'cycleTab', delta: -1 } },
  { id: 'nextAlt', label: 'keys.nextAlt', keys: 'Ctrl+PageDown', command: { action: 'cycleTab', delta: 1 } },
  { id: 'previousAlt', label: 'keys.previousAlt', keys: 'Ctrl+PageUp', command: { action: 'cycleTab', delta: -1 } },
  { id: 'moveLeft', label: 'keys.left', keys: 'Ctrl+Shift+PageUp', command: { action: 'moveTab', delta: -1 } },
  { id: 'moveRight', label: 'keys.right', keys: 'Ctrl+Shift+PageDown', command: { action: 'moveTab', delta: 1 } },
];

export const EDITOR_SHORTCUTS: ShortcutDefinition[] = [
  { id: 'foldCode', label: 'keys.foldCode', keys: 'Ctrl+Shift+[', command: { action: 'foldCode' } },
  { id: 'unfoldCode', label: 'keys.unfoldCode', keys: 'Ctrl+Shift+]', command: { action: 'unfoldCode' } },
];

export const TOOL_SHORTCUTS: ShortcutDefinition[] = [
  { id: 'toggleLeft', label: 'keys.toggleLeft', keys: 'Ctrl+Shift+B', command: { action: 'toggleLeft' } },
  { id: 'toggleRight', label: 'keys.toggleRight', keys: 'Ctrl+Shift+E', command: { action: 'toggleRight' } },
  { id: 'openTabSwitcher', label: 'terminal.openTabSwitcher', keys: 'Ctrl+Shift+Space', command: { action: 'openTabSwitcher' } },
  { id: 'openWorkCenter', label: 'workCenter.title', keys: 'Ctrl+Shift+K', command: { action: 'openWorkCenter' } },
  { id: 'openSessionCenter', label: 'terminal.sessionCenter', keys: 'Ctrl+Shift+H', command: { action: 'openSessionCenter' } },
  { id: 'openPromptLibrary', label: 'prompt.open', keys: 'Ctrl+Shift+P', command: { action: 'openPromptLibrary' } },
];

export const DIRECT_SHORTCUTS = Array.from({ length: 9 }, (_, index): ShortcutDefinition => ({
  id: 'tab' + (index + 1), label: 'keys.select', keys: 'Alt+' + (index + 1), command: { action: 'selectTab', index },
}));

export const SHORTCUTS = [...TOOL_SHORTCUTS, ...EDITOR_SHORTCUTS, ...TAB_SHORTCUTS, ...DIRECT_SHORTCUTS];
export type ShortcutBindings = Readonly<Record<string, string>>;
export const DEFAULT_BINDINGS: ShortcutBindings = Object.fromEntries(SHORTCUTS.map(def => [def.id, def.keys]));

type ShortcutEvent = Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> &
  Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'code' | 'getModifierState' | 'target'>>;

// Hard reservations are for OS / input-method switches, not IDE conventions.
const reserved = new Set([
  'Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Meta+Tab', 'Meta+Shift+Tab',
  'Meta+Space', 'Meta+Q', 'Ctrl+Space', 'Ctrl+Alt+Delete',
]);
const modifiers = ['Ctrl', 'Alt', 'Meta', 'Shift'];
const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/;
const regularKey = /^(?:[A-Z0-9]|Tab|Space|PageUp|PageDown|Home|End|Arrow(?:Left|Right|Up|Down)|Backspace|Delete|Insert|Enter|Plus|[.,;'/\\=\x60\[\]\-])$/;

// A binding for an editing shortcut is usable on the workbench, but yields to
// editors and the PTY (in particular Ctrl+C, Ctrl+V and Ctrl+Shift+V).
export function editingShortcut(keys: string): boolean {
  return /^(?:Ctrl|Meta)\+(?:[ACFGSVXYZ]|Shift\+[CVZ])$/.test(keys) || keys === 'Shift+Insert';
}

export function validShortcut(keys: string): boolean {
  if (reserved.has(keys)) return false;
  const parts = keys.split('+');
  const key = parts.pop()!;
  // Accept only one canonical order, including for persisted overrides.
  let previous = -1;
  for (const part of parts) {
    const index = modifiers.indexOf(part);
    if (index <= previous) return false;
    previous = index;
  }
  if (functionKey.test(key) || keys === 'Shift+Insert') return true;
  return !!parts.length && parts[0] !== 'Shift' && regularKey.test(key);
}

const shiftedPunctuation: Record<string, string> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '\x60',
};

export function shortcutKeys(event: ShortcutEvent): string | null {
  if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229 ||
      event.getModifierState?.('AltGraph') || event.key === 'Dead') return null;
  if (!event.ctrlKey && !event.altKey && !event.metaKey && !functionKey.test(event.key) &&
      !(event.shiftKey && event.key === 'Insert')) return null;
  // Some layouts produce a printable symbol on AltGr without reporting AltGraph.
  // Do not turn a digit-row or letter composition into a punctuation binding.
  if (event.ctrlKey && event.altKey && /^Key[A-Z]$|^Digit[0-9]$/.test(event.code ?? '') &&
      event.key.length === 1 && !/^[a-z0-9]$/i.test(event.key)) return null;
  let key = event.key;
  if (/^[a-z]$/.test(key)) key = key.toUpperCase();
  if (key === ' ') key = 'Space';
  if (event.shiftKey && event.code) {
    if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(-1);
    else if (Object.hasOwn(shiftedPunctuation, event.code)) key = shiftedPunctuation[event.code];
  }
  if (key === '+') key = 'Plus';
  const keys = (event.ctrlKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') +
    (event.metaKey ? 'Meta+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
  return validShortcut(keys) ? keys : null;
}

export function workbenchShortcut(
  event: ShortcutEvent, bindings = DEFAULT_BINDINGS, inTerminal = false,
): Exclude<WorkbenchShortcut, { action: 'foldCode' | 'unfoldCode' }> | null {
  const keys = shortcutKeys(event);
  if (!keys) return null;
  const command = SHORTCUTS.find(def => bindings[def.id] === keys)?.command;
  // These bindings are local to the source editor. Never intercept PTY input.
  if (!command || command.action === 'foldCode' || command.action === 'unfoldCode') return null;
  if (editingShortcut(keys)) {
    const target = event.target;
    if (inTerminal || (target instanceof Element && target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .xterm',
    ))) return null;
    if (/^(?:Ctrl|Meta)\+(?:Shift\+)?[CX]$/.test(keys) && window.getSelection()?.toString()) return null;
  }
  return command;
}
