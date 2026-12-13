import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../core/i18n/i18n.service';
import { MAX_PROMPT_BYTES, redactSensitiveContent, type PromptAsset } from '../core/models/prompt-assets';
import { PromptLibraryDialogComponent } from './prompt-library-dialog';

function asset(id: string, content: string, overrides: Partial<PromptAsset> = {}): PromptAsset {
  return {
    id, content, workspaceId: 'ws', terminalName: 'Backend', agentType: 'codex',
    kind: 'history', favorite: false, pinned: false, redacted: false,
    createdAt: 1, updatedAt: 1, ...overrides,
  };
}

describe('PromptLibraryDialogComponent', () => {
  let fixture: ComponentFixture<PromptLibraryDialogComponent>;
  let host: HTMLElement;
  let fill: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
  let save: ReturnType<typeof vi.fn<(text: string) => Promise<string>>>;
  const original = asset('one', 'Review the index\nKeep the old schema.');
  const another = asset('two', 'Translate comments', { terminalName: 'Web UI', favorite: true, agentType: 'claude' });

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [PromptLibraryDialogComponent] });
    TestBed.inject(I18nService).setPreference('en');
    fixture = TestBed.createComponent(PromptLibraryDialogComponent);
    host = fixture.nativeElement;
    fill = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    save = vi.fn<(text: string) => Promise<string>>().mockResolvedValue('manual-new');
    const ref = fixture.componentRef;
    ref.setInput('assets', [original, another]);
    ref.setInput('fillPrompt', fill);
    ref.setInput('saveFavorite', save);
    ref.setInput('canSave', true);
    ref.setInput('canUse', true);
    ref.setInput('targetName', 'Workspace CLI');
    fixture.detectChanges();
  });

  function click(selector: string) {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).toBeTruthy();
    button!.click();
    fixture.detectChanges();
  }

  function input(selector: string, value: string) {
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }

  function escape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
  }

  it('navigates across pages, searches the entire library and respects IME confirmation', () => {
    function press(element: Element, key: string, init: KeyboardEventInit = {}) {
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      fixture.detectChanges();
    }
    fixture.componentRef.setInput('assets', Array.from({ length: 90 }, (_, i) => asset(String(i), 'Entry ' + i)));
    fixture.detectChanges();
    expect(host.querySelectorAll('.asset-content')).toHaveLength(40);
    press(host.querySelector('[data-id="39"]')!, 'ArrowDown');
    expect(host.querySelectorAll('.asset-content')).toHaveLength(80);
    input('input[type=search]', 'Entry 89');
    const search = host.querySelector('input')!;
    press(search, 'Enter', { isComposing: true });
    expect(host.querySelector('textarea')).toBeNull();
    press(search, 'Enter');
    const field = host.querySelector('textarea')!;
    expect(field.value).toBe('Entry 89');
    press(field, 'Enter');
    press(field, 'Enter', { ctrlKey: true, isComposing: true });
    expect(fill).not.toHaveBeenCalled();
    press(field, 'Enter', { ctrlKey: true });
    expect(fill).toHaveBeenCalledExactlyOnceWith('Entry 89');
  });

  it('filters across the source and content, resets both filters, and fills a row without opening the editor', () => {
    input('input[type=search]', 'index backend');
    expect(host.querySelectorAll('.asset-content')).toHaveLength(1);
    expect(host.querySelector('.result-count')?.textContent).toContain('1');
    click('.filters button:nth-child(4)');
    expect(host.querySelector('.asset-list')).toBeNull();
    click('.empty-library button');
    expect(host.querySelectorAll('.asset-content')).toHaveLength(2);
    expect(host.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('');
    expect(host.querySelector('footer')!.textContent).toContain('Workspace CLI');
    click('.fill-row');
    expect(fill).toHaveBeenCalledExactlyOnceWith(original.content);
    expect(host.querySelector('textarea')).toBeNull();
  });

  it('opens and edits the full copy even without an active target and protects changes on back, close and backdrop', () => {
    fixture.componentRef.setInput('canUse', false);
    fixture.detectChanges();
    const closed = vi.fn();
    fixture.componentInstance.cancelled.subscribe(closed);
    click('.asset-content');
    expect(host.querySelector('textarea')!.value).toBe(original.content);
    input('textarea', 'Revised content');
    expect(host.querySelector<HTMLButtonElement>('.fill')!.disabled).toBe(true);
    click('header .close');
    expect(closed).not.toHaveBeenCalled();
    click('.confirm-cancel');
    expect(host.querySelector('textarea')!.value).toBe('Revised content');
    host.querySelector('.backdrop')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('[role=alertdialog]')).toBeTruthy();
    escape();
    escape();
    click('.confirm-box .primary');
    expect(host.querySelector('.asset-text')!.textContent).toBe(original.content);
    expect(closed).not.toHaveBeenCalled();
    escape();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('requires a separate confirmation for replacing a draft and passes the edited text as-is', () => {
    fixture.componentRef.setInput('hasDraft', true);
    fixture.detectChanges();
    click('.asset-content');
    input('textarea', '  revised\nsecond line');
    click('.fill');
    expect(host.querySelector('[role=alertdialog]')!.textContent).toContain('Workspace CLI');
    expect(fill).not.toHaveBeenCalled();
    click('.confirm-cancel');
    click('.fill');
    click('.confirm-box .primary');
    expect(fill).toHaveBeenCalledExactlyOnceWith('  revised\nsecond line');
    expect(original.content).toBe('Review the index\nKeep the old schema.');
  });

  it('reports a failed fill and lets the user retry the same content', async () => {
    fill.mockRejectedValueOnce(new Error('Terminal disconnected'));
    click('.fill-row');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[role=alert]')!.textContent).toBe('Terminal disconnected');
    click('.fill-row');
    expect(fill).toHaveBeenCalledTimes(2);
    expect(fill).toHaveBeenLastCalledWith(original.content);
  });

  it('checks actual UTF-8 bytes and shows the redaction notice only for recognized credentials', () => {
    click('.new-prompt');
    input('textarea', '界'.repeat(Math.floor(MAX_PROMPT_BYTES / 3)) + 'X');
    expect(host.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(false);
    input('textarea', '界'.repeat(Math.ceil(MAX_PROMPT_BYTES / 3)));
    expect(host.querySelector('textarea')!.getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('.fill')!.disabled).toBe(true);
    expect(host.querySelector('#prompt-editor-hint')!.textContent).toContain('256 KiB');
    input('textarea', 'password=unit_test_secret');
    expect(host.querySelector('#prompt-editor-hint')!.textContent!.trim()).not.toBe('');
    input('textarea', 'A normal prompt');
    expect(host.querySelector('#prompt-editor-hint')!.textContent!.trim()).toBe('');
  });

  it('rejects duplicate saves, keeps failed edits and reveals the new redacted favorite across the old filters', async () => {
    let reject!: (error: Error) => void;
    save.mockImplementationOnce(() => new Promise<string>((_, fail) => { reject = fail; }));
    fixture.componentRef.setInput('canUse', false);
    fixture.detectChanges();
    input('input[type=search]', 'absent');
    click('.new-prompt');
    const text = 'Check password=unit_test_secret';
    input('textarea', text);
    click('.save');
    click('.save');
    escape();
    expect(save).toHaveBeenCalledExactlyOnceWith(text);
    expect(host.querySelector('textarea')!.value).toBe(text);
    reject(new Error('Storage unavailable'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Storage unavailable');
    save.mockImplementationOnce(async (value) => {
      const added = asset('manual-new', redactSensitiveContent(value).content, { favorite: true, redacted: true, agentType: 'manual' });
      fixture.componentRef.setInput('assets', [original, another, added]);
      return added.id;
    });
    click('.save');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('textarea')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('');
    expect(host.querySelectorAll('.asset-content')).toHaveLength(2);
    expect(host.querySelector('.just-saved .asset-text')!.textContent).toBe('Check password=[REDACTED]');
    expect(host.querySelector('.just-saved .asset-meta')!.textContent).not.toContain('History');
  });

  it('keeps favorites, pinning and confirmed deletion independent of terminal availability', () => {
    const operations = [vi.fn(), vi.fn(), vi.fn()];
    const dialog = fixture.componentInstance;
    dialog.favoriteToggled.subscribe(operations[0]);
    dialog.pinToggled.subscribe(operations[1]);
    dialog.deleted.subscribe(operations[2]);
    fixture.componentRef.setInput('canUse', false);
    fixture.detectChanges();
    click('.asset-actions button:nth-child(2)');
    click('.asset-actions button:nth-child(3)');
    click('.asset-actions .delete');
    click('.confirm-cancel');
    expect(operations[2]).not.toHaveBeenCalled();
    click('.asset-actions .delete');
    click('.confirm-box .primary');
    for (const handler of operations) expect(handler).toHaveBeenCalledExactlyOnceWith(original);
  });

  it('saves an independent copy when starring a live draft', async () => {
    fixture.componentRef.setInput('assets', [{ ...original, kind: 'draft' }]);
    fixture.detectChanges();
    const toggle = vi.fn();
    fixture.componentInstance.favoriteToggled.subscribe(toggle);
    click('.asset-actions button:nth-child(2)');
    await fixture.whenStable();
    expect(save).toHaveBeenCalledExactlyOnceWith(original.content);
    expect(toggle).not.toHaveBeenCalled();
  });

  it('offers examples in an empty library and a blank new prompt, then protects the editable example', async () => {
    fixture.componentRef.setInput('assets', []);
    fixture.detectChanges();
    expect(host.querySelectorAll('.starters button')).toHaveLength(3);
    input('input[type=search]', 'no match');
    expect(host.querySelector('.starters')).toBeNull();
    click('.empty-library button');
    click('.starters button');
    const editor = host.querySelector('textarea')!;
    await fixture.whenStable();
    expect(editor.value.length).toBeGreaterThan(30);
    expect(document.activeElement).toBe(editor);
    expect(host.querySelector('.starters')).toBeNull();
    click('.back-button');
    expect(host.querySelector('[role=alertdialog]')).toBeTruthy();
    click('.confirm-cancel');
    input('textarea', '');
    expect(host.querySelectorAll('.starters button')).toHaveLength(3);
    click('.starters button:nth-child(2)');
    expect(editor.value.length).toBeGreaterThan(30);
    click('.close');
    expect(host.querySelector('[role=alertdialog]')).toBeTruthy();
    expect(fill).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
