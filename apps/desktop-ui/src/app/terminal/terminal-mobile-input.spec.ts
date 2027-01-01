import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { TerminalMobileInputComponent } from './terminal-mobile-input';

describe('mobile terminal input', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());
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

  it('uses the backspace button to edit a draft at its caret and to erase in the terminal when empty', () => {
    const { fixture, view, send } = create();
    const quickKey = vi.fn();
    fixture.componentInstance.quickKey.subscribe(quickKey);
    const input = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const backspace = fixture.nativeElement.querySelector('[data-quick-key="backspace"]') as HTMLButtonElement;

    input.value = '中👩‍💻末';
    input.dispatchEvent(new Event('input'));
    input.setSelectionRange(input.value.length - 1, input.value.length - 1);
    backspace.click();
    expect(view.text()).toBe('中末');
    expect(input.selectionStart).toBe(1);
    expect(quickKey).not.toHaveBeenCalled();

    input.select();
    backspace.click();
    expect(view.text()).toBe('');
    backspace.click();
    expect(quickKey).toHaveBeenCalledExactlyOnceWith('backspace');
    expect(send).not.toHaveBeenCalled();
  });

  it('pastes a remote image into the terminal and waits for a separate send', async () => {
    const { fixture, view, send } = create();
    const pasteImage = vi.fn().mockResolvedValue(undefined);
    const sendRaw = vi.fn().mockResolvedValue(undefined);
    fixture.componentRef.setInput('pasteImage', pasteImage);
    fixture.componentRef.setInput('sendRaw', sendRaw);
    fixture.detectChanges();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const image = new File(['fixture'], 'image.png', { type: 'image/png' });
    const paste = new Event('paste', { cancelable: true, bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [image], items: [] } });
    textarea.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(pasteImage).toHaveBeenCalledExactlyOnceWith(image);
    expect(sendRaw).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await view.send();
    expect(sendRaw).toHaveBeenCalledExactlyOnceWith('\r');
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

  it('enables and sends live Android/iOS IME text during active composition without dropping words', async () => {
    const { fixture, view, send } = create();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const sendButton = fixture.nativeElement.querySelector('button[type="submit"]') as HTMLButtonElement;
    document.body.append(fixture.nativeElement);
    textarea.focus();

    // Simulate Android predictive / Pinyin keyboard starting composition and updating textarea value.
    textarea.dispatchEvent(new Event('compositionstart'));
    textarea.value = '你好world';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(sendButton.disabled).toBe(false);
    expect(view.text()).toBe('你好world');

    await view.send();
    fixture.detectChanges();
    expect(send).toHaveBeenCalledExactlyOnceWith('你好world');
    expect(view.text()).toBe('');
    expect(textarea.value).toBe('');
    fixture.nativeElement.remove();
  });

  it('sends on Android soft-keyboard beforeinput insertLineBreak after keydown 229', async () => {
    const { fixture, send } = create();
    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = 'check status';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Android virtual keyboard emits keydown(keyCode=229) followed by beforeinput(insertLineBreak).
    const keydown = new KeyboardEvent('keydown', { key: 'Unidentified' });
    Object.defineProperty(keydown, 'keyCode', { value: 229 });
    textarea.dispatchEvent(keydown);

    const beforeInput = new InputEvent('beforeinput', {
      inputType: 'insertLineBreak',
      cancelable: true,
    });
    textarea.dispatchEvent(beforeInput);
    await Promise.resolve();

    expect(beforeInput.defaultPrevented).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith('check status');
  });

  it('emits inline quick-bar keys and recalls previously sent messages in order', async () => {
    const { fixture, view, send } = create();
    const emittedKeys: string[] = [];
    fixture.componentInstance.quickKey.subscribe((key) => emittedKeys.push(key));
    fixture.detectChanges();

    const escBtn = fixture.nativeElement.querySelector('[data-quick-key="escape"]') as HTMLButtonElement;
    const enterBtn = fixture.nativeElement.querySelector('[data-quick-key="enter"]') as HTMLButtonElement;
    escBtn.click();
    enterBtn.click();
    expect(emittedKeys).toEqual(['escape', 'enter']);

    // History button appears after sending messages and walks backward through them.
    expect(fixture.nativeElement.querySelector('[data-testid="mobile-history-prev"]')).toBeNull();
    view.text.set('first prompt');
    await view.send();
    view.text.set('second prompt');
    await view.send();
    fixture.detectChanges();
    expect(send).toHaveBeenCalledTimes(2);

    const historyBtn = fixture.nativeElement.querySelector(
      '[data-testid="mobile-history-prev"]',
    ) as HTMLButtonElement;
    expect(historyBtn).not.toBeNull();
    historyBtn.click();
    fixture.detectChanges();
    expect(view.text()).toBe('second prompt');

    historyBtn.click();
    fixture.detectChanges();
    expect(view.text()).toBe('first prompt');
  });

  it('clears the draft optimistically on send and restores it if delivery fails', async () => {
    let fail!: (error: Error) => void;
    const { fixture, view } = create(
      vi.fn(() => new Promise<void>((_, reject) => { fail = reject; })),
    );
    view.text.set('deploy now');
    const pending = view.send();
    fixture.detectChanges();
    // Immediately cleared for 0ms perceived latency.
    expect(view.text()).toBe('');

    fail(new Error('network lost'));
    await pending;
    fixture.detectChanges();
    expect(view.text()).toBe('deploy now');
    expect(fixture.nativeElement.querySelector('.send-error')).not.toBeNull();
  });

  it('collapses and restores the shortcut bar and remembers the preference', () => {
    const { fixture } = create();
    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="mobile-quickbar-toggle"]',
    ) as HTMLButtonElement;
    expect(fixture.nativeElement.querySelector('.quick-bar')).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.quick-bar')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    const restored = create();
    expect(restored.fixture.nativeElement.querySelector('.quick-bar')).toBeNull();

    (
      restored.fixture.nativeElement.querySelector(
        '[data-testid="mobile-quickbar-toggle"]',
      ) as HTMLButtonElement
    ).click();
    restored.fixture.detectChanges();
    expect(restored.fixture.nativeElement.querySelector('.quick-bar')).not.toBeNull();
  });
});
