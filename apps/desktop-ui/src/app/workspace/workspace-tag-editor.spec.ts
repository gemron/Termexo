import { TestBed } from '@angular/core/testing';
import { WorkspaceTagEditorComponent } from './workspace-tag-editor';

describe('WorkspaceTagEditorComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(WorkspaceTagEditorComponent);
    fixture.componentRef.setInput('tags', ['111']);
    fixture.componentRef.setInput('available', ['111', 'UI', '研发']);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const input = root.querySelector('input')!;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, root, type, input, value: () => fixture.componentInstance.value() };
  }

  it('accepts Chinese separators, Enter and pending text on save without duplicating tags', () => {
    const { type, input, value, fixture } = setup();
    type(' 研发，111, UI、Research team；研发');
    expect(value()).toEqual(['111', '研发', 'UI', 'Research team']);
    expect(input.value).toBe('');
    type('new');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(input.value).toBe('');
    type(' last ');
    expect(value()).toEqual(['111', '研发', 'UI', 'Research team', 'new', 'last']);
  });

  it('pastes multiple lines, keeps spaces and ignores Enter during IME composition', () => {
    const { input, value, fixture } = setup();
    const paste = new Event('paste', { cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: () => 'UI\r\nTeam Z,111\n研发' },
    });
    input.dispatchEvent(paste);
    fixture.detectChanges();
    expect(paste.defaultPrevented).toBe(true);
    expect(value()).toEqual(['111', 'UI', 'Team Z', '研发']);
    input.value = '中';
    input.dispatchEvent(new InputEvent('input', { isComposing: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    expect(value()).not.toContain('中');
    input.dispatchEvent(new Event('compositionend'));
    expect(value().at(-1)).toBe('中');
  });

  it('reuses a suggestion and removes chips from the draft without mutating the saved value', () => {
    const { fixture, root, input, value } = setup();
    const button = (css: string) => root.querySelector<HTMLButtonElement>(css)!;
    button('.suggestions .chip').click();
    fixture.detectChanges();
    expect(value()).toEqual(['111', 'UI']);
    button('.tag-box .chip').click();
    fixture.detectChanges();
    expect(value()).toEqual(['UI']);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }));
    expect(value()).toEqual([]);
    expect(fixture.componentInstance.tags()).toEqual(['111']);
  });
});
