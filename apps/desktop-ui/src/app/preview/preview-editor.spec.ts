import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStateService } from '../core/services/app-state.service';
import { ProjectPreviewService } from '../core/services/project-preview.service';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { WindowControlsService } from '../core/services/window-controls.service';
import { WindowCloseDialogComponent } from '../dialogs/window-close-dialog';
import { ProjectPreviewPanelComponent } from './project-preview-panel';

describe('desktop file editing', () => {
  const path = 'D:/worktrees/说明.md';
  const disk = { path, kind: 'markdown', outsideProject: true, content: '# Hello', revision: 'v1' };
  const write = vi.fn();
  const read = vi.fn();
  const invoke = vi.fn((command: string, args: unknown) => {
    if (command === 'save_local_preview') return write(args);
    if (command === 'read_local_preview' || command === 'read_project_preview') return read(args);
    return Promise.resolve();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    read.mockResolvedValue(disk);
    write.mockResolvedValue({ status: 'saved', revision: 'v2' });
    TestBed.configureTestingModule({
      providers: [{
        provide: AppStateService,
        useValue: {
          workspaces: () => [{ id: 'w', projectPath: 'D:/项目' }],
          activeWorkspace: () => ({ id: 'w' }),
        },
      }],
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.removeItem('termexo.workbenchPreferences.v1');
  });

  it('checks on explicit tab reselection, foreground focus and workspace return independently', async () => {
    const { service, tab, fixture, element } = await open();
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({ ...disk, content: '# Updated', revision: 'r2' });
    service.activate(tab.id);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(element.querySelector('h1')?.textContent).toContain('Updated'));
    prefs.update({ refreshOnFocus: false });
    await fixture.whenStable();
    service.activate(tab.id);
    window.dispatchEvent(new Event('focus'));
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(2);
    fixture.componentRef.setInput('inWorkspace', false);
    await fixture.whenStable();
    fixture.componentRef.setInput('inWorkspace', true);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(3);
    prefs.update({ refreshOnFocus: true, refreshOnWorkspace: false });
    fixture.componentRef.setInput('inWorkspace', false);
    await fixture.whenStable();
    fixture.componentRef.setInput('inWorkspace', true);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event('focus'));
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(4);
    fixture.componentRef.setInput('focused', false);
    await fixture.whenStable();
    window.dispatchEvent(new Event('focus'));
    service.activate(tab.id);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(4);
    fixture.componentRef.setInput('focused', true);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('uses the folder switch only for actual directory changes, not a listing refresh', async () => {
    const { tab, fixture } = await open();
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    prefs.update({ refreshOnFocus: false });
    const enter = async (path: string) => {
      tab.directory.set({ path, entries: [], truncated: false, outsideProject: true });
      await fixture.whenStable();
    };
    await enter('D:/worktrees');
    expect(read).toHaveBeenCalledTimes(2);
    await enter('D:/worktrees');
    expect(read).toHaveBeenCalledTimes(2);
    prefs.update({ refreshOnWorkspace: false });
    await enter('D:/worktrees/docs');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('preserves source selection and scrolling on in-place disk refresh', async () => {
    const { tab, fixture, element } = await open();
    await fixture.whenStable();
    const code = element.querySelector('textarea')!;
    expect(code.readOnly).toBe(false);
    code.setSelectionRange(2, 5);
    code.scrollTop = 72;
    read.mockResolvedValue({ ...disk, revision: 'v3', content: '# Hello again\n\nMore lines' });
    await tab.refreshFile();
    await fixture.whenStable();
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(element.querySelector('textarea')).toBe(code);
    expect(code.value).toContain('More lines');
    expect([code.selectionStart, code.selectionEnd, code.scrollTop]).toEqual([2, 5, 72]);
  });

  it('resumes refresh from a clean Markdown preview and protects draft previews until saved', async () => {
    const { service, tab, fixture, click, type } = await open();
    await click('[data-testid=preview-split]');
    await click('[data-testid=preview-read]');
    expect(tab.editor.editing()).toBe(false);
    await click('[data-testid=preview-edit]');
    await type('# Draft');
    await click('[data-testid=preview-read]');
    service.activate(tab.id);
    await fixture.whenStable();
    expect(read).toHaveBeenCalledTimes(1);
    expect(tab.editor.draft()).toBe('# Draft');
    await click('[data-testid=preview-save]');
    expect(tab.editor.editing()).toBe(false);
    read.mockResolvedValue({ ...disk, revision: 'v3', content: '# New version' });
    service.activate(tab.id);
    await vi.waitFor(() => expect(tab.file()?.content).toBe('# New version'));
  });

  it('keeps the current snapshot on refresh failure and retries without hiding the document', async () => {
    const { service, tab, fixture, element, click } = await open();
    read.mockRejectedValueOnce(new Error('disk busy'));
    service.activate(tab.id);
    await vi.waitFor(() => expect(element.querySelector('.notice.error button')).toBeTruthy());
    expect(element.querySelector('.markdown')?.textContent).toContain('Hello');
    read.mockResolvedValueOnce({ ...disk, revision: 'v3', content: '# Reloaded' });
    await click('.notice.error button');
    await fixture.whenStable();
    expect(element.querySelector('.notice.error')).toBeNull();
    expect(element.querySelector('.markdown')?.textContent).toContain('Reloaded');
  });

  it('runs a timer only for visible files outside edit mode and stops it at zero', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { tab, fixture, click, type } = await open();
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      await vi.advanceTimersByTimeAsync(10000);
      expect(read).toHaveBeenCalledTimes(1);
      prefs.update({ refreshSeconds: 2, refreshOnFocus: false });
      await fixture.whenStable();
      await vi.advanceTimersByTimeAsync(1999);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(2000);
      expect(read).toHaveBeenCalledTimes(3);
      prefs.update({ refreshSeconds: 0 });
      await fixture.whenStable();
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(3);
      await click('[data-testid=preview-split]');
      await type('local draft');
      prefs.update({ refreshSeconds: 1, refreshOnFocus: true });
      await fixture.whenStable();
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(3);
      expect(tab.editor.draft()).toBe('local draft');
      expect(tab.editor.pending()).toBeNull();
    } finally {
      hidden.mockRestore();
    }
  });

  it('warns before exit, keeps background available and blocks exit while saving', () => {
    const resolveClosePrompt = vi.fn();
    TestBed.overrideProvider(WindowControlsService, {
      useValue: { closePromptBusy: () => false, closePromptError: () => false, resolveClosePrompt },
    });
    const fixture = TestBed.createComponent(WindowCloseDialogComponent);
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    const exit = element.querySelector<HTMLButtonElement>('.choice.exit')!;
    expect(exit.querySelector('.draft-warning')).toBeNull();
    fixture.componentRef.setInput('hasUnsaved', true);
    fixture.detectChanges();
    const warning = exit.querySelector('.draft-warning')!;
    const message = warning.textContent;
    expect(message).toBeTruthy();
    expect(message).not.toContain('preview.exitWarning');
    expect(exit.disabled).toBe(false);
    fixture.componentRef.setInput('saving', true);
    fixture.detectChanges();
    expect(exit.disabled).toBe(true);
    expect(warning.textContent).not.toBe(message);
    exit.click();
    expect(resolveClosePrompt).not.toHaveBeenCalled();
    element.querySelector<HTMLButtonElement>('.choice.background')!.click();
    expect(resolveClosePrompt).toHaveBeenCalledWith('background', false);
  });

  it('edits Markdown beside a live, sanitized preview without losing the draft or selection', async () => {
    const { tab, element, click, type } = await open();
    await click('[data-testid=preview-split]');
    const source = '# Live\n\n**before** <script>unsafe()</script>';
    const code = await type(source);
    const panes = element.querySelector('.document-panes.split')!;
    expect(panes.firstElementChild?.contains(code)).toBe(true);
    expect(panes.lastElementChild?.matches('.markdown')).toBe(true);
    expect(panes.querySelector('strong')?.textContent).toBe('before');
    expect(panes.querySelector('.markdown script')).toBeNull();
    await type(source.replace('before', 'after'));
    expect(panes.querySelector('strong')?.textContent).toBe('after');
    code.setSelectionRange(2, 6);
    await click('[data-testid=preview-read]');
    expect(code.closest('.code-body')?.hasAttribute('hidden')).toBe(true);
    await click('[data-testid=preview-edit]');
    expect(element.querySelector('textarea')).toBe(code);
    expect(element.querySelector('.markdown')).toBeNull();
    expect([code.selectionStart, code.selectionEnd]).toEqual([2, 6]);
    await click('[data-testid=preview-split]');
    expect(tab.editor.dirty()).toBe(true);
    expect(write).not.toHaveBeenCalled();
    await click('[data-testid=preview-save]');
    expect(tab.file()?.content).toBe(code.value);
    expect(element.querySelector('.document-panes.split .markdown strong')?.textContent).toBe('after');
  });

  async function open() {
    const service = TestBed.inject(ProjectPreviewService);
    const tab = await service.openUserPath('w', path);
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.componentRef.setInput('session', tab);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const button = (selector: string) => element.querySelector<HTMLButtonElement>(selector)!;
    const click = async (selector: string) => {
      button(selector).click();
      await fixture.whenStable();
    };
    const type = async (text: string) => {
      const code = element.querySelector('textarea')!;
      code.value = text;
      code.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      return code;
    };
    return { service, tab, fixture, element, button, click, type };
  }

  it('opens editable Markdown in split mode and saves with Ctrl+S without moving the caret', async () => {
    const { tab, element, click, type, button, fixture } = await open();
    expect(element.querySelector('.markdown')?.textContent).toContain('Hello');
    expect(element.querySelector('[data-testid=preview-outside]')).not.toBeNull();
    expect(element.querySelector('.document-panes.split textarea')?.hasAttribute('readonly')).toBe(false);
    expect(button('[data-testid=preview-save]').disabled).toBe(true);
    const text = '# Hello\n\n正文 🐱';
    const code = await type(text);
    expect(code.readOnly).toBe(false);
    expect(tab.editor.dirty()).toBe(true);
    expect(button('[data-testid=preview-save]').disabled).toBe(false);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await click('[data-testid=preview-read]');
    expect(element.querySelector('.markdown')?.textContent).toContain('正文 🐱');
    await click('[data-testid=preview-edit]');
    const input = element.querySelector('textarea')!;
    expect(input.value).toBe(text);
    input.setSelectionRange(5, 5);
    const key = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(key);
    await fixture.whenStable();
    expect(key.defaultPrevented).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'w', path, expectedRevision: 'v1', content: text,
    });
    expect(input.selectionStart).toBe(5);
    expect(tab.file()?.content).toBe(text);
    expect(tab.editor.dirty()).toBe(false);
    expect(button('[data-testid=preview-save]').disabled).toBe(true);
    await click('.editor-finish');
    expect(element.querySelector('.markdown')?.textContent).toContain('正文 🐱');
    expect(element.querySelector('[data-testid=preview-edit]')).not.toBeNull();
  });

  it('exposes the current save policy, opens its settings and reflects changes on a saved tab', async () => {
    const { element, fixture, click, type } = await open();
    const status = () => element.querySelector('.edit-status')?.textContent ?? '';
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    const requested = vi.fn();
    fixture.componentInstance.preferencesRequested.subscribe(requested);
    expect(status()).toContain('3');
    await type('first');
    expect(status()).toContain('3');
    await click('[data-testid=preview-save]');
    expect(status()).not.toContain('3');
    await click('[data-testid=preview-save-settings]');
    expect(requested).toHaveBeenCalledOnce();
    const saved = status();
    prefs.update({ autoSaveSeconds: 0 });
    await fixture.whenStable();
    expect(status()).not.toBe(saved);
    expect(status()).not.toContain('3');
    prefs.update({ autoSaveSeconds: 8 });
    await fixture.whenStable();
    expect(status()).toContain('8');
  });

  it('debounces each tab, respects IME and the disabled setting, and pauses on conflicts', async () => {
    const { tab, service } = await open();
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    const second = await service.openUserPath('w', path);
    TestBed.tick();
    vi.useFakeTimers();
    tab.editor.change('first');
    await vi.advanceTimersByTimeAsync(2500);
    tab.editor.change('final');
    second.editor.composition(true);
    second.editor.change('intermediate');
    await vi.advanceTimersByTimeAsync(2999);
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: 'final', expectedRevision: 'v1' }));
    prefs.update({ autoSaveSeconds: 0 });
    TestBed.tick();
    second.editor.composition(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(write).toHaveBeenCalledTimes(1);
    write.mockResolvedValueOnce({ status: 'conflict' });
    prefs.update({ autoSaveSeconds: 1 });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(second.editor.conflict()).toBe(true);
    second.editor.change('my copy');
    await vi.advanceTimersByTimeAsync(5000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(second.editor.draft()).toBe('my copy');
  });

  it('saves new input after a slow write with the new revision, and never after discard', async () => {
    const { tab } = await open();
    TestBed.tick();
    vi.useFakeTimers();
    let finish!: () => void;
    write.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ status: 'saved', revision: 'changed' });
    }));
    tab.editor.change('one');
    await vi.advanceTimersByTimeAsync(3000);
    tab.editor.change('two');
    await vi.advanceTimersByTimeAsync(4000);
    expect(write).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'two', expectedRevision: 'changed' }));
    tab.editor.change('discard');
    tab.close();
    await tab.editor.resolve('discard');
    await vi.advanceTimersByTimeAsync(3000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('highlights the same HTML through a terminal path and the project tree before opening settings', async () => {
    const service = TestBed.inject(ProjectPreviewService);
    const html = { kind: 'text', path: 'D:/项目/docs/report.html', content: '<main>\n  Report\n</main>', revision: 'r1' };
    read.mockResolvedValue(html);
    const tab = await service.openUserPath('w', 'report.html', { workingDirectory: 'D:/项目/docs' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    const root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('session', tab);
    fixture.detectChanges();
    const tokens = () => root.querySelector('.syntax-layer')!.innerHTML;
    const first = tokens();
    expect(first).toContain('hljs-name');
    expect(root.querySelector('.fold-button')?.getAttribute('aria-label')).not.toContain('keys.');
    await service.openFromTree('w', html.path, true);
    fixture.componentRef.setInput('session', service.activeTab());
    fixture.detectChanges();
    expect(tokens()).toBe(first);
    expect(root.querySelector('textarea')!.readOnly).toBe(false);
  });

  it('folds by gutter and custom shortcut, edits after a block and saves the full file', async () => {
    const content = 'function f() {\n  return 42;\n}\nlet x = f();';
    read.mockResolvedValueOnce({ ...disk, kind: 'text', path: 'D:/worktrees/app.ts', content });
    const { element, click, fixture, tab } = await open();
    const code = element.querySelector('textarea')!;
    expect(code.readOnly).toBe(false);
    await click('.fold-button');
    expect(code.value).toBe('function f() {\nlet x = f();');
    expect(element.querySelector('.gutter > span')!.textContent).toBe('1\n4');
    code.value += ' // note';
    code.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(tab.editor.draft()).toBe(content + ' // note');
    await click('[data-testid=preview-save]');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ content: content + ' // note' }));
    const keys = TestBed.inject(WorkbenchShortcutsService);
    try {
      expect(keys.assign('unfoldCode', 'F8')).toBeNull();
      code.setSelectionRange(0, 0);
      code.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true }));
      await fixture.whenStable();
      expect(code.value).toBe(content + ' // note');
      expect(code.selectionStart).toBe(0);
      code.dispatchEvent(new KeyboardEvent('keydown', { key: '{', code: 'BracketLeft', ctrlKey: true, shiftKey: true, bubbles: true }));
      await fixture.whenStable();
      expect(code.value).not.toContain('return');
    } finally {
      keys.reset();
    }
  });

  it('keeps the original caret and undoes edits across folds, saves and re-opening a block', async () => {
    const content = 'function f() {\n  return 42;\n}\nlet x = f();';
    read.mockResolvedValueOnce({ ...disk, kind: 'text', path: 'D:/worktrees/app.ts', content });
    const { click, type, element, tab, fixture } = await open();
    const code = await type(content + ' // hello');
    const undo = async (shiftKey = false) => {
      const key = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey, bubbles: true, cancelable: true });
      code.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(true);
      await fixture.whenStable();
    };
    await click('.fold-button');
    expect(element.querySelector('.fold-hint button')?.textContent).toContain('2');
    expect(code.selectionStart).toBe(code.value.length);
    await undo();
    expect(tab.editor.draft()).toBe(content);
    expect(code.value).not.toContain('return');
    expect(tab.editor.dirty()).toBe(false);
    await undo(true);
    await click('[data-testid=preview-save]');
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ content: content + ' // hello' }));
    await type(code.value + ' again');
    await click('.fold-hint button');
    expect(code.value).toBe(content + ' // hello again');
    await undo();
    expect(code.value).toBe(content + ' // hello');
    expect(tab.editor.dirty()).toBe(false);
    await undo();
    expect(code.value).toBe(content);
    expect(tab.editor.dirty()).toBe(true);
  });

  it('moves focus synchronously before rapid find or jump input can reach the editable file', async () => {
    const { element, tab } = await open();
    const code = element.querySelector('textarea')!;
    code.focus();
    const press = (key: string) => document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, ctrlKey: key !== 'Escape', bubbles: true, cancelable: true }),
    );
    press('f');
    expect(document.activeElement).toBe(element.querySelector('.find-bar input'));
    press('g');
    expect(document.activeElement).toBe(element.querySelector('.line-bar input'));
    expect(element.querySelector('.find-bar')).toBeNull();
    press('Escape');
    expect(document.activeElement).toBe(code);
    expect(tab.editor.dirty()).toBe(false);
  });

  it('keeps unrelated blocks closed during a search and maps the match to its real line', async () => {
    const content = 'function f() {\n  first();\n}\nfunction g() {\n  second();\n}\nlast();';
    read.mockResolvedValueOnce({ ...disk, kind: 'text', path: 'D:/worktrees/app.ts', content });
    const { click, element, fixture } = await open();
    const code = element.querySelector('textarea')!;
    await click('.fold-button');
    await click('.fold-button[aria-expanded=true]');
    code.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
    await fixture.whenStable();
    const search = element.querySelector<HTMLInputElement>('.find-bar input')!;
    for (const word of ['last', 'second']) {
      search.value = word;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await fixture.whenStable();
      expect(code.value.slice(code.selectionStart, code.selectionEnd)).toBe(word);
      expect(element.querySelector('.content-status')?.textContent).toContain(word === 'last' ? '7' : '5');
      expect(element.querySelectorAll('.fold-hint button').length).toBe(word === 'last' ? 2 : 1);
      expect(code.value).not.toContain('first');
    }
  });

  it('cuts exactly the copied source across folds, including a folded tail, and restores it on undo', async () => {
    const content = 'const text = "😀";\nfunction f() {\n  return text;\n}';
    read.mockResolvedValueOnce({ ...disk, kind: 'text', path: 'D:/worktrees/app.ts', content });
    const { click, element, fixture, tab } = await open();
    const code = element.querySelector('textarea')!;
    await click('.fold-button');
    const setData = vi.fn();
    const clipboard = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { setData } });
      code.dispatchEvent(event);
      return event.defaultPrevented;
    };
    code.setSelectionRange(code.value.length - 1, code.value.length);
    expect(clipboard('copy')).toBe(false);
    code.select();
    expect(clipboard('copy')).toBe(true);
    expect(setData).toHaveBeenCalledWith('text/plain', content);
    expect(clipboard('cut')).toBe(true);
    await fixture.whenStable();
    expect(setData).toHaveBeenCalledTimes(2);
    expect(setData).toHaveBeenLastCalledWith('text/plain', content);
    expect(tab.editor.draft()).toBe('');
    code.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    await fixture.whenStable();
    expect(code.value).toBe(content);
    expect(tab.editor.dirty()).toBe(false);
  });

  it('reveals a folded block on boundary deletion without deleting or selecting the hidden text', async () => {
    const content = 'function f() {\n  keep();\n}\nnext();';
    read.mockResolvedValueOnce({ ...disk, kind: 'text', path: 'D:/worktrees/app.ts', content });
    const { element, click, fixture, tab } = await open();
    const code = element.querySelector('textarea')!;
    await click('.fold-button');
    const newline = code.value.indexOf('\n');
    code.setRangeText('', newline, newline + 1, 'start');
    code.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(code.value).toBe(content);
    expect(code.selectionStart).toBe(code.selectionEnd);
    expect(tab.editor.dirty()).toBe(false);
  });

  it('asks before refreshing, preserves changes on Escape and waits for save before closing', async () => {
    const { tab, fixture, click, type, element } = await open();
    await click('[data-testid=preview-edit]');
    await type('draft');
    await click('.header-actions .editor-finish + button');
    expect(read).toHaveBeenCalledTimes(1);
    const confirm = element.querySelector('dialog')!;
    expect(confirm.textContent).toContain(path);
    confirm.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    expect(element.querySelector('dialog')).toBeNull();
    expect(tab.editor.draft()).toBe('draft');
    write.mockRejectedValueOnce('access denied');
    await click('.header-actions button:last-child');
    await click('dialog .editor-save');
    expect(element.querySelector('.editor-error')?.textContent).toContain('access denied');
    expect(tab.open()).toBe(true);
    expect(tab.editor.draft()).toBe('draft');
    await click('.header-actions button:last-child');
    await click('dialog .editor-save');
    expect(write).toHaveBeenCalledTimes(2);
    expect(tab.open()).toBe(false);
  });

  it('keeps the draft on conflict and reloads the disk version only after explicit discard', async () => {
    const { tab, service, click, type, element } = await open();
    await click('[data-testid=preview-edit]');
    await type('local draft');
    write.mockResolvedValueOnce({ status: 'conflict' });
    read.mockResolvedValue({ ...disk, content: '# changed externally', revision: 'v3' });
    await click('[data-testid=preview-save]');
    expect(element.querySelector('.editor-error')).not.toBeNull();
    expect(tab.editor.draft()).toBe('local draft');
    expect(element.querySelector<HTMLButtonElement>('[data-testid=preview-save]')?.disabled).toBe(true);
    const save = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    element.querySelector('textarea')!.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    await click('.editor-error button:first-of-type');
    expect(service.activeTab()?.file()?.content).toBe('# changed externally');
    expect(service.activeTab()).not.toBe(tab);
    service.activate(tab.id);
    await click('.editor-error button:last-of-type');
    expect(element.querySelector('dialog .editor-save')).toBeNull();
    await click('dialog .discard');
    expect(tab.editor.editing()).toBe(true);
    expect(tab.editor.dirty()).toBe(false);
    expect(tab.editor.draft()).toBe('# changed externally');
    expect(tab.file()?.content).toBe('# changed externally');
    expect(write).toHaveBeenCalledTimes(1);
    expect(element.querySelector('.editor-error')).toBeNull();
  });
});
