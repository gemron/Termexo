import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStateService } from '../core/services/app-state.service';
import { ProjectPreviewService } from '../core/services/project-preview.service';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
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
    const source = element.querySelector<HTMLButtonElement>('.content-tools > .icon-button')!;
    source.click();
    await fixture.whenStable();
    const code = element.querySelector('textarea')!;
    expect(code.readOnly).toBe(true);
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

  it('starts in preview, renders the draft and saves with Ctrl+S without moving the caret', async () => {
    const { tab, element, click, type, button, fixture } = await open();
    expect(element.querySelector('.markdown')?.textContent).toContain('Hello');
    expect(element.querySelector('[data-testid=preview-outside]')).not.toBeNull();
    await click('[data-testid=preview-edit]');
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
    await click('.editor-error button:first-of-type');
    expect(service.activeTab()?.file()?.content).toBe('# changed externally');
    expect(service.activeTab()).not.toBe(tab);
    service.activate(tab.id);
    await click('.editor-error button:last-of-type');
    expect(element.querySelector('dialog .editor-save')).toBeNull();
    await click('dialog .discard');
    expect(tab.editor.editing()).toBe(false);
    expect(tab.file()?.content).toBe('# changed externally');
    expect(write).toHaveBeenCalledTimes(1);
    expect(element.querySelector('.editor-error')).toBeNull();
  });
});
