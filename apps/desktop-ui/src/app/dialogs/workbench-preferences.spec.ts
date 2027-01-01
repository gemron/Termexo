import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService, SUPPORTED_LANGUAGES } from '../core/i18n/i18n.service';
import '../core/i18n/workbench-preferences.i18n';
import { DEFAULT_BINDINGS, SHORTCUTS, shortcutKeys, validShortcut, workbenchShortcut } from '../core/models/workbench-shortcuts';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { ShortcutsPanelComponent } from './shortcuts-panel';
import { WorkbenchPreferencesPanelComponent } from './workbench-preferences-panel';

const prefsKey = 'termexo.workbenchPreferences.v1';
const keysKey = 'termexo.workbenchShortcuts.v1';

describe('workbench preferences', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
    TestBed.inject(I18nService).setPreference('zh-CN');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(prefsKey);
    localStorage.removeItem(keysKey);
  });

  it('protects native editor actions from new and persisted folding shortcuts', () => {
    localStorage.setItem(keysKey, JSON.stringify({ foldCode: 'Ctrl+S', unfoldCode: 'Meta+V', toggleLeft: 'F8' }));
    const fixture = TestBed.createComponent(ShortcutsPanelComponent);
    const keys = TestBed.inject(WorkbenchShortcutsService);
    fixture.detectChanges();
    expect(keys.bindings()).toMatchObject({ foldCode: 'Ctrl+Shift+[', unfoldCode: 'Ctrl+Shift+]', toggleLeft: 'F8' });
    const row = fixture.nativeElement.querySelector('[data-shortcut=foldCode]') as HTMLElement;
    expect(row.closest('section')?.querySelector('h4')?.textContent).toContain('源码编辑器');
    const capture = row.querySelector<HTMLButtonElement>('.capture')!;
    capture.click();
    capture.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    fixture.detectChanges();
    expect(row.querySelector('[role=alert]')?.textContent).toContain('编辑操作');
    for (const shortcut of ['Ctrl+S', 'Ctrl+F', 'Ctrl+G', 'Ctrl+C', 'Meta+V', 'Ctrl+Shift+Z', 'Shift+Insert']) {
      expect(keys.assign('unfoldCode', shortcut)).toBe('editorReserved');
    }
    expect(keys.assign('foldCode', 'F7')).toBeNull();
  });

  it('records, detects conflicts, cancels, unbinds and restores a shortcut', () => {
    const fixture = TestBed.createComponent(ShortcutsPanelComponent);
    const prefs = TestBed.inject(WorkbenchShortcutsService);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const row = root.querySelector('[data-shortcut=toggleRight]')!;
    const capture = row.querySelector<HTMLButtonElement>('.capture')!;
    const press = (key: string, modifiers: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, ...modifiers, cancelable: true, bubbles: true });
      capture.dispatchEvent(event);
      fixture.detectChanges();
      return event;
    };
    expect(root.querySelectorAll('[data-shortcut]')).toHaveLength(SHORTCUTS.length);
    capture.click();
    press('k', { ctrlKey: true, shiftKey: true });
    expect(row.querySelector('[role=alert]')?.textContent).toContain('工作中心');
    expect(prefs.bindings()['toggleRight']).toBe('Ctrl+Shift+E');
    press('F4', { altKey: true });
    expect(row.querySelector('[role=alert]')?.textContent).toContain('Ctrl+Alt+K');
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(row.querySelector('[role=alert]')).toBeNull();
    capture.click();
    const event = press('j', { ctrlKey: true, shiftKey: true });
    expect(prefs.aria('toggleRight')).toBe('Control+Shift+J');
    expect(prefs.hint('toggleRight')).toBe(' · Ctrl+Shift+J');
    expect(workbenchShortcut(event, prefs.bindings())).toEqual({ action: 'toggleRight' });
    expect(JSON.parse(localStorage.getItem(keysKey)!)).toEqual({ toggleRight: 'Ctrl+Shift+J' });
    const [clear, restore] = row.querySelectorAll<HTMLButtonElement>('.icon-action');
    clear.click();
    fixture.detectChanges();
    expect(prefs.aria('toggleRight')).toBeNull();
    expect(prefs.hint('toggleRight')).toBe('');
    expect(workbenchShortcut(event, prefs.bindings())).toBeNull();
    restore.click();
    expect(prefs.bindings()).toEqual(DEFAULT_BINDINGS);
    expect(localStorage.getItem(keysKey)).toBeNull();
  });

  it('records, persists and dispatches IDE keys through the same path, including Ctrl+W', () => {
    const fixture = TestBed.createComponent(ShortcutsPanelComponent);
    const service = TestBed.inject(WorkbenchShortcutsService);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('[data-shortcut=closeTab]') as HTMLElement;
    const button = row.querySelector<HTMLButtonElement>('.capture')!;
    for (const [keys, init] of [
      ['Ctrl+W', { key: 'w', ctrlKey: true }],
      ['Ctrl+Shift+W', { key: 'W', ctrlKey: true, shiftKey: true }],
      ['Meta+W', { key: 'w', metaKey: true }],
      ['Ctrl+Alt+W', { key: 'w', ctrlKey: true, altKey: true }],
      ['Ctrl+Alt+Shift+F12', { key: 'F12', ctrlKey: true, altKey: true, shiftKey: true }],
      ['Ctrl+/', { key: '/', ctrlKey: true }],
      ['Ctrl+Shift+/', { key: '?', code: 'Slash', ctrlKey: true, shiftKey: true }],
      ['Ctrl+Shift+1', { key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true }],
      ['Shift+F6', { key: 'F6', shiftKey: true }],
      ['F6', { key: 'F6' }],
    ] as const) {
      button.click();
      const event = new KeyboardEvent('keydown', { ...init, cancelable: true, bubbles: true });
      button.dispatchEvent(event);
      fixture.detectChanges();
      expect(row.querySelector('[role=alert]')).toBeNull();
      expect(service.bindings()['closeTab']).toBe(keys);
      if (keys === 'Ctrl+W') expect(row.querySelector('.key-scope')?.textContent).toContain('终端');
      expect(JSON.parse(localStorage.getItem(keysKey)!).closeTab).toBe(keys);
      window.dispatchEvent(new StorageEvent('storage', { key: keysKey }));
      const pressed = new KeyboardEvent('keydown', init);
      expect(workbenchShortcut(pressed, service.bindings(), true)).toEqual({ action: 'closeTab' });
      expect(workbenchShortcut(pressed, service.bindings())).toEqual({ action: 'closeTab' });
      expect(workbenchShortcut(pressed, DEFAULT_BINDINGS)).toBeNull();
    }
  });

  it('keeps editing, copy, paste and PTY interrupts available when their keys are rebound', () => {
    const fixture = TestBed.createComponent(ShortcutsPanelComponent);
    const service = TestBed.inject(WorkbenchShortcutsService);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('[data-shortcut=toggleRight]') as HTMLElement;
    for (const init of [
      { key: 'c', ctrlKey: true }, { key: 's', ctrlKey: true }, { key: 'v', metaKey: true },
      { key: 'V', ctrlKey: true, shiftKey: true }, { key: 'Insert', shiftKey: true },
    ]) {
      const e = new KeyboardEvent('keydown', init);
      expect(service.assign('toggleRight', shortcutKeys(e)!)).toBeNull();
      fixture.detectChanges();
      expect(row.querySelector('.key-scope')?.textContent).toContain('剪贴板');
      expect(workbenchShortcut(e, service.bindings())).toEqual({ action: 'toggleRight' });
      expect(workbenchShortcut(e, service.bindings(), true)).toBeNull();
      document.createElement('textarea').dispatchEvent(e);
      expect(workbenchShortcut(e, service.bindings())).toBeNull();
    }
  });

  it('rejects plain typing, composition, AltGr, system switches and malformed overrides', () => {
    for (const init of [
      { key: 'a' }, { key: 'A', shiftKey: true }, { key: 'F6', isComposing: true },
      { key: 'q', altKey: true, isComposing: true }, { key: 'Dead', ctrlKey: true },
      { key: 'F4', altKey: true }, { key: 'Tab', shiftKey: true }, { key: ' ', ctrlKey: true },
    ]) expect(shortcutKeys(new KeyboardEvent('keydown', init))).toBeNull();
    const altGr = new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, altKey: true });
    vi.spyOn(altGr, 'getModifierState').mockImplementation(key => key === 'AltGraph');
    expect(shortcutKeys(altGr)).toBeNull();
    expect(shortcutKeys(new KeyboardEvent('keydown', {
      key: ']', code: 'Digit9', ctrlKey: true, altKey: true,
    }))).toBeNull();
    for (const keys of ['Alt+Ctrl+W', 'Ctrl+Ctrl+W', 'Ctrl++W', 'Shift+Q', 'F0', 'F25', 'Ctrl+Backdoor']) {
      expect(validShortcut(keys)).toBe(false);
    }
    expect(new Set(Object.values(DEFAULT_BINDINGS)).size).toBe(SHORTCUTS.length);
  });

  it('keeps global shortcuts usable in a terminal and leaves editor shortcuts to the PTY', () => {
    for (const { keys, command } of SHORTCUTS) {
      const parts = keys.split('+');
      const event = new KeyboardEvent('keydown', {
        key: parts.at(-1) === 'Space' ? ' ' : parts.at(-1),
        ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'),
      });
      const local = command.action === 'foldCode' || command.action === 'unfoldCode';
      expect(workbenchShortcut(event, DEFAULT_BINDINGS, true), keys).toEqual(local ? null : command);
    }
  });

  it('synchronizes other windows, ignores malformed data and keeps controls usable without storage', () => {
    localStorage.setItem(keysKey, JSON.stringify({ nextTab: '', toggleLeft: 'Alt+Q', closeTab: 'w' }));
    const service = TestBed.inject(WorkbenchShortcutsService);
    expect(service.bindings()).toMatchObject({ nextTab: '', toggleLeft: 'Alt+Q', closeTab: 'Ctrl+Shift+X' });
    localStorage.setItem(keysKey, JSON.stringify({ toggleLeft: 'Ctrl+Shift+K' }));
    window.dispatchEvent(new StorageEvent('storage', { key: keysKey }));
    expect(service.bindings()).toEqual(DEFAULT_BINDINGS);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    service.assign('toggleLeft', 'Alt+Q');
    expect(service.hint('toggleLeft')).toContain('Alt+Q');
    expect(service.storageFailed()).toBe(true);
  });

  it('keeps customized bindings that predate the folding shortcuts', () => {
    localStorage.setItem(keysKey, JSON.stringify({ toggleLeft: 'Ctrl+Shift+[', nextTab: 'F6' }));
    expect(TestBed.inject(WorkbenchShortcutsService).bindings()).toMatchObject({
      toggleLeft: 'Ctrl+Shift+[', nextTab: 'F6', foldCode: '', unfoldCode: 'Ctrl+Shift+]',
    });
  });

  it('stores valid second counts and independent switches, preserving a valid value on bad input', () => {
    const fixture = TestBed.createComponent(WorkbenchPreferencesPanelComponent);
    const service = TestBed.inject(WorkbenchPreferencesService);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const seconds = root.querySelector<HTMLInputElement>('[data-testid=refresh-seconds]')!;
    expect(service.settings()).toEqual({
      phoneHome: 'attention', refreshOnFocus: true, refreshOnWorkspace: true, refreshSeconds: 0, autoSaveSeconds: 3, claudeRenderer: 'default',
    });
    const delay = root.querySelector<HTMLInputElement>('[data-testid=auto-save-seconds]')!;
    for (const value of ['5', '-1', '0']) {
      delay.value = value;
      delay.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(service.settings().autoSaveSeconds).toBe(value === '0' ? 0 : 5);
    }
    root.querySelector<HTMLInputElement>('[data-testid=refresh-focus]')!.click();
    const set = (value: string) => {
      seconds.value = value;
      seconds.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    set('3');
    expect(service.settings()).toMatchObject({ refreshOnFocus: false, refreshOnWorkspace: true, refreshSeconds: 3 });
    for (const invalid of ['-1', '0.5', '', '9999999999']) {
      set(invalid);
      expect(seconds.value).toBe('3');
      expect(root.querySelector('[role=alert]')).toBeTruthy();
    }
    set('0');
    expect(root.querySelector('[role=alert]')).toBeNull();
    const home = root.querySelector<HTMLSelectElement>('[data-testid=phone-home]')!;
    home.value = 'terminal';
    home.dispatchEvent(new Event('change'));
    expect(JSON.parse(localStorage.getItem(prefsKey)!)).toMatchObject({ phoneHome: 'terminal' });
    const renderer = root.querySelector<HTMLSelectElement>('[data-testid=claude-renderer]')!;
    renderer.value = 'fullscreen';
    renderer.dispatchEvent(new Event('change'));
    expect(JSON.parse(localStorage.getItem(prefsKey)!)).toMatchObject({ refreshSeconds: 0, claudeRenderer: 'fullscreen' });
    localStorage.setItem(prefsKey, '{');
    window.dispatchEvent(new StorageEvent('storage', { key: prefsKey }));
    expect(service.settings()).toMatchObject({ refreshSeconds: 0, claudeRenderer: 'default' });
  });

  it('has visible labels in every supported language', () => {
    const i18n = TestBed.inject(I18nService);
    for (const { code } of SUPPORTED_LANGUAGES) {
      i18n.setPreference(code);
      for (const id of ['keys.title', 'keys.help', 'workPrefs.title', 'workPrefs.files', ...SHORTCUTS.map(s => s.label)]) {
        expect(i18n.t(id)).not.toBe(id);
      }
    }
  });
});
