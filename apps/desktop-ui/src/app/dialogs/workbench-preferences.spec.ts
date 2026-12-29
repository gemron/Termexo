import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService, SUPPORTED_LANGUAGES } from '../core/i18n/i18n.service';
import '../core/i18n/workbench-preferences.i18n';
import { DEFAULT_BINDINGS, SHORTCUTS, shortcutKeys, workbenchShortcut } from '../core/models/workbench-shortcuts';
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
    press('s', { ctrlKey: true });
    expect(row.querySelector('[role=alert]')?.textContent).toContain('剪贴板');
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

  it('does not capture plain typing, composition, reserved editing keys or AltGr', () => {
    for (const init of [
      { key: 'a' }, { key: 'A', shiftKey: true }, { key: 'a', ctrlKey: true, altKey: true },
      { key: 'q', altKey: true, isComposing: true }, { key: 'w', ctrlKey: true },
      { key: 'v', metaKey: true }, { key: 'C', ctrlKey: true, shiftKey: true },
      { key: 'F4', altKey: true }, { key: 'Tab', shiftKey: true },
    ]) expect(shortcutKeys(new KeyboardEvent('keydown', init))).toBeNull();
    expect(new Set(Object.values(DEFAULT_BINDINGS)).size).toBe(SHORTCUTS.length);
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

  it('stores valid second counts and independent switches, preserving a valid value on bad input', () => {
    const fixture = TestBed.createComponent(WorkbenchPreferencesPanelComponent);
    const service = TestBed.inject(WorkbenchPreferencesService);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const seconds = root.querySelector<HTMLInputElement>('[data-testid=refresh-seconds]')!;
    expect(service.settings()).toEqual({
      refreshOnFocus: true, refreshOnWorkspace: true, refreshSeconds: 0, claudeRenderer: 'default',
    });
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
    const renderer = root.querySelector('select')!;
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
