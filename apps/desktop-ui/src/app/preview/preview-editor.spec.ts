import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStateService } from '../core/services/app-state.service';
import { ProjectPreviewService } from '../core/services/project-preview.service';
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
  afterEach(() => vi.unstubAllGlobals());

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
    await click('.content-tools > .mode-button');
    expect(element.querySelector('.markdown')?.textContent).toContain('正文 🐱');
    await click('.content-tools > .mode-button');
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
    await click('.editor-begin');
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
    await click('.editor-begin');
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
