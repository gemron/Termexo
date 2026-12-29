/** Kept independent of Angular so both xterm and the window handler use the same rules. */
type SimpleCommand = 'openTabSwitcher' | 'openSessionCenter' | 'openPromptLibrary' | 'openWorkCenter' |
  'closeTab' | 'toggleLeft' | 'toggleRight';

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

export const SHORTCUTS = [...TOOL_SHORTCUTS, ...TAB_SHORTCUTS, ...DIRECT_SHORTCUTS];
export type ShortcutBindings = Readonly<Record<string, string>>;
export const DEFAULT_BINDINGS: ShortcutBindings = Object.fromEntries(SHORTCUTS.map(def => [def.id, def.keys]));

type ShortcutEvent = Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> &
  Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'code'>>;

const reserved = new Set([
  'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+A', 'Ctrl+F', 'Ctrl+G', 'Ctrl+S', 'Ctrl+W',
  'Ctrl+Shift+C', 'Ctrl+Shift+V', 'Ctrl+Shift+W', 'Ctrl+Shift+T', 'Ctrl+Shift+N',
  'Meta+C', 'Meta+V', 'Meta+X', 'Meta+Z', 'Meta+A', 'Meta+F', 'Meta+G', 'Meta+S', 'Meta+W', 'Meta+Q',
  'Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Meta+Tab', 'Meta+Space', 'Ctrl+Space',
]);

export function validShortcut(keys: string): boolean {
  return /^(?:Ctrl|Alt|Meta)\+(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Tab|Space|PageUp|PageDown|Home|End|Arrow(?:Left|Right|Up|Down))$/.test(keys)
    && !reserved.has(keys);
}

export function shortcutKeys(event: ShortcutEvent): string | null {
  if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229) return null;
  // A single primary modifier keeps ordinary typing, Shift+Tab and AltGr input available.
  if (Number(event.ctrlKey) + Number(event.altKey) + Number(event.metaKey) !== 1) return null;
  const modifier = event.ctrlKey ? 'Ctrl+' : event.altKey ? 'Alt+' : 'Meta+';
  let key = event.key === ' ' ? 'Space' : event.key;
  if (/^[a-z]$/.test(key)) key = key.toUpperCase();
  if (event.shiftKey && /^Digit[0-9]$/.test(event.code ?? '')) key = event.code!.slice(-1);
  const keys = modifier + (event.shiftKey ? 'Shift+' : '') + key;
  return validShortcut(keys) ? keys : null;
}

export function workbenchShortcut(event: ShortcutEvent, bindings = DEFAULT_BINDINGS): WorkbenchShortcut | null {
  const keys = shortcutKeys(event);
  return keys ? SHORTCUTS.find(def => bindings[def.id] === keys)?.command ?? null : null;
}
