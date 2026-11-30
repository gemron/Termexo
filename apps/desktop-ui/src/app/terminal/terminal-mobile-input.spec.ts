import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { TerminalMobileInputComponent } from './terminal-mobile-input';

describe('mobile terminal input', () => {
  function create(send = vi.fn().mockResolvedValue(undefined)) {
    const fixture = TestBed.createComponent(TerminalMobileInputComponent);
    fixture.componentRef.setInput('sendText', send);
    fixture.detectChanges();
    const view = fixture.componentInstance as unknown as {
      text: { (): string; set(value: string): void }; send(): Promise<void>; onKeydown(event: KeyboardEvent): void;
    };
    return { fixture, view, send };
  }

  it('keeps focus and a newly typed draft while a send is awaiting acknowledgement', async () => {
    let finish!: () => void;
    const { fixture, view, send } = create(vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })));
    await fixture.whenStable();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    document.body.append(fixture.nativeElement);
    textarea.focus();
    view.text.set('first');
    const pending = view.send();
    await view.send();
    fixture.detectChanges();
    expect(textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(textarea);
    view.text.set('next draft');
    finish();
    await pending;
    expect(send).toHaveBeenCalledExactlyOnceWith('first');
    expect(view.text()).toBe('next draft');
    fixture.nativeElement.remove();
  });

  it('retains failed messages and blocks sending when disconnected or read-only', async () => {
    const { fixture, view, send } = create(vi.fn().mockRejectedValue(new Error('disconnected')));
    view.text.set('retry me');
    await view.send();
    expect(view.text()).toBe('retry me');
    fixture.detectChanges();
    fixture.componentRef.setInput('disabled', true);
    await view.send();
    expect(send).toHaveBeenCalledOnce();
  });

  it('uses Enter to send while preserving IME confirmation and Shift+Enter', async () => {
    const { view, send } = create();
    view.text.set('message');
    view.onKeydown(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    view.onKeydown(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    expect(send).not.toHaveBeenCalled();
    view.onKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    await Promise.resolve();
    expect(send).toHaveBeenCalledExactlyOnceWith('message');
    expect(view.text()).toBe('');
  });

  it('shows filtered slash-command hints when typing / and supports selection and direct CLI trigger', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const sendRaw = vi.fn().mockResolvedValue(undefined);
    const fixture = TestBed.createComponent(TerminalMobileInputComponent);
    fixture.componentRef.setInput('agentType', 'claude');
    fixture.componentRef.setInput('sendText', send);
    fixture.componentRef.setInput('sendRaw', sendRaw);
    fixture.detectChanges();

    const trigger = fixture.nativeElement.querySelector(
      '[data-testid="mobile-slash-trigger"]',
    ) as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();

    let options = fixture.nativeElement.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThan(5);

    const view = fixture.componentInstance as unknown as {
      text: { (): string; set(value: string): void };
      onTextChange(value: string): void;
      onKeydown(event: KeyboardEvent): void;
    };
    view.onTextChange('/comp');
    fixture.detectChanges();
    options = fixture.nativeElement.querySelectorAll('[role="option"]');
    expect(options.length).toBe(1);
    expect(options[0].textContent).toContain('/compact');

    // Tab applies the highlighted command with a trailing space (acceptsArgs: true).
    view.onKeydown(new KeyboardEvent('keydown', { key: 'Tab' }));
    fixture.detectChanges();
    expect(view.text()).toBe('/compact ');
    expect(fixture.nativeElement.querySelector('[role="listbox"]')).toBeNull();

    // Opening slash menu again and clicking the live CLI trigger writes raw '/' directly.
    view.onTextChange('/');
    fixture.detectChanges();
    const liveBtn = fixture.nativeElement.querySelector(
      '[data-testid="mobile-slash-live"]',
    ) as HTMLButtonElement;
    liveBtn.click();
    await Promise.resolve();
    expect(sendRaw).toHaveBeenCalledExactlyOnceWith('/');
    expect(view.text()).toBe('');
  });
});
