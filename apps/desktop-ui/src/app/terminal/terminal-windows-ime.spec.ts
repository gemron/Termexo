import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import type { TerminalSession } from '../core/models/workspace.models';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { TerminalPanelComponent } from './terminal-panel';

describe('Windows terminal IME', () => {
  let fixture: ComponentFixture<TerminalPanelComponent>;
  let textarea: HTMLTextAreaElement;
  const write = vi.fn();
  const session: TerminalSession = {
    id: 'ime-test',
    name: 'Claude Code',
    agentType: 'claude',
    status: 'IDLE',
    shell: 'powershell.exe',
    workingDirectory: 'C:\\',
    model: '',
    branch: '',
  };

  beforeEach(async () => {
    write.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TerminalGatewayService,
          useValue: { write, setPalette: vi.fn(), setVisible: vi.fn(), onReconnected: () => () => undefined },
        },
        { provide: PtyBackendService, useValue: { backend: signal(null) } },
        // The remote marker selects the IME path. Loading the real WebSocket bridge here
        // can leave a dynamic import running after the test environment is destroyed.
        { provide: RemoteConnectionService, useValue: { readOnly: signal(false) } },
      ],
    });
    // Use xterm's actual textarea and onData path without starting a native process.
    TestBed.overrideComponent(TerminalPanelComponent, {
      set: { template: '<div #terminal></div>' },
    });
    await TestBed.compileComponents();
  });

  function openPanel(platform = 'Windows NT 10.0; Win64; x64'): void {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${platform})`);
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', session);
    fixture.componentRef.setInput('visible', false);
    vi.spyOn(
      fixture.componentInstance as unknown as { initializeRuntime(): Promise<void> },
      'initializeRuntime',
    ).mockResolvedValue(undefined);
    fixture.detectChanges();
    if (!document.querySelector('meta[name="termexo-remote"]')) {
      expect(fixture.nativeElement.querySelector('textarea.xterm-helper-textarea')).toBeNull();
    }
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    textarea = fixture.nativeElement.querySelector('textarea.xterm-helper-textarea');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  }

  afterEach(() => {
    fixture?.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function composition(type: string, data = ''): void {
    textarea.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
  }

  function update(text: string, prefix = ''): void {
    composition('compositionupdate', text);
    textarea.value = prefix + text;
    textarea.dispatchEvent(
      new InputEvent('input', {
        inputType: 'insertCompositionText',
        data: text,
        isComposing: true,
        bubbles: true,
        composed: true,
      }),
    );
    // xterm measures the updated composition span after the browser changes the textarea.
    vi.advanceTimersByTime(1);
  }

  function keydown(key: string, keyCode: number, isComposing = true): boolean {
    return textarea.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        keyCode,
        isComposing,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  function enter(modifiers: KeyboardEventInit) {
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...modifiers };
    textarea.dispatchEvent(new KeyboardEvent('keydown', key));
    textarea.dispatchEvent(new KeyboardEvent('keyup', key));
  }

  it.each([
    ['claude', '\x1b\r'], ['grok', '\x1b\r'], ['opencode', '\x1b\r'],
    ['codex', '\n'], ['pi', '\n'], ['amp', '\n'], ['antigravity', '\n'], ['kimi', '\n'],
  ] as const)('sends one multiline key on Shift+Enter in %s without submitting', (agentType, data) => {
    openPanel();
    fixture.componentRef.setInput('session', { ...session, agentType, status: 'WAITING_INPUT' });
    fixture.detectChanges();
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    const submit = vi.spyOn(fixture.componentInstance['pastedImages'], 'submit');
    enter({ shiftKey: true });
    expect(write.mock.calls.map(([, bytes]) => bytes)).toEqual([data]);
    expect(submit).not.toHaveBeenCalled();
    expect(statuses).not.toHaveBeenCalled();
    enter({});
    expect(write.mock.calls.map(([, bytes]) => bytes)).toEqual([data, '\r']);
    expect(submit).toHaveBeenCalledOnce();
  });

  it('keeps Alt+Enter out of submission tracking and leaves composition confirmation to the IME', () => {
    openPanel();
    const submit = vi.spyOn(fixture.componentInstance['pastedImages'], 'submit');
    enter({ altKey: true });
    enter({ shiftKey: true, isComposing: true });
    composition('compositionstart');
    enter({ shiftKey: true });
    expect(write.mock.calls.map(([, bytes]) => bytes)).toEqual(['\x1b\r']);
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not remap shell, login or common action terminals', () => {
    openPanel();
    for (const change of [{ agentType: 'shell' }, { accountLogin: true }, { commonActionId: 'run' }]) {
      fixture.componentRef.setInput('session', { ...session, ...change });
      fixture.detectChanges();
      enter({ shiftKey: true });
    }
    expect(write.mock.calls.map(([, bytes]) => bytes)).toEqual(['\r', '\r', '\r']);
  });

  it.each([
    ['H', 'Hello World.'],
    ['例如 Hello World。', '例如 Hello World。'],
    ['明天下午三点，改成四点去图书馆', '明天下午四点去图书馆看书。'],
  ])('sends only the final dictation after a virtual key interrupts "%s"', (draft, final) => {
    openPanel();
    composition('compositionstart');
    update(draft);
    expect(keydown('Unidentified', 252)).toBe(true);
    vi.advanceTimersByTime(600);
    expect(write).not.toHaveBeenCalled();
    update(final);
    composition('compositionend', final);
    vi.advanceTimersByTime(1);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, final);
  });

  it('does not flush intermediate revisions of one long dictation', () => {
    openPanel();
    composition('compositionstart');
    for (const revision of ['明天下午', '明天下午3点', '明天下午3点，不对，改成4点']) {
      update(revision);
      keydown('Unidentified', 252, false);
      vi.advanceTimersByTime(600);
    }
    const final = '明天下午4点，我们一起去图书馆看书。';
    update(final);
    composition('compositionend', final);
    vi.advanceTimersByTime(1);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, final);
  });

  it('discards a canceled draft even when WebView reports only the key name or number', () => {
    openPanel();
    composition('compositionstart');
    update('取消这句话');
    keydown('Unidentified', 0, false);
    keydown('Process', 252, false);
    update('');
    composition('compositionend');
    vi.advanceTimersByTime(1);
    expect(write).not.toHaveBeenCalled();
  });

  function shiftToggle(type: 'keydown' | 'keyup', process: boolean, right = false): void {
    textarea.dispatchEvent(new KeyboardEvent(type, {
      key: process ? 'Process' : 'Shift', code: right ? 'ShiftRight' : 'ShiftLeft',
      keyCode: process ? 229 : 16, shiftKey: type === 'keydown', bubbles: true, cancelable: true,
    }));
  }

  // Chromium can report only a composed insertText pair when Sogou switches to English.
  // The composed flag is essential here. xterm handles non-composed events on its own.
  function insertText(text: string, composed = true, type = 'insertText'): void {
    const init = { data: text, inputType: type, composed, bubbles: true, isComposing: false };
    if (!textarea.dispatchEvent(new InputEvent('beforeinput', { ...init, cancelable: true }))) return;
    textarea.value += text;
    textarea.dispatchEvent(new InputEvent('input', init));
  }

  it.each([
    { process: false, delay: 0, right: false, text: 'abc' },
    { process: true, delay: 20, right: false, text: 'test-aa' },
    { process: false, delay: 0, right: true, text: 'src/app_spec.test.ts' },
    { process: true, delay: 5, right: true, text: 'a+b@example.com' },
    { process: true, delay: 30, right: true, text: 'Test123' },
    { process: true, delay: 0, right: false, text: 'x' },
  ])('delivers a standalone Sogou Shift commit exactly once with %o', ({ process, delay, right, text }) => {
    openPanel();
    shiftToggle('keydown', process, right);
    vi.advanceTimersByTime(delay);
    insertText(text);
    shiftToggle('keyup', false, right);
    vi.advanceTimersByTime(250);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, text);
  });

  it.each(['test-aa', 'test_aa', 'v1.2.3', '--help', 'C:\\src\\a-b.ts'])(
    'recovers a cleared Shift commit of %s without duplicating its late insertText', (text) => {
      openPanel();
      composition('compositionstart');
      update(text);
      shiftToggle('keydown', true);
      update('');
      composition('compositionend');
      vi.advanceTimersByTime(12);
      shiftToggle('keyup', false);
      insertText(text);
      vi.advanceTimersByTime(200);
      expect(write).toHaveBeenCalledExactlyOnceWith(session, text);
    },
  );

  it.each(['test-aa\r', 'test-aa\n', 'test\taa', '\x1b[Z', 'test aa', '--', '123.4'])(
    'does not restore an ambiguous or control-bearing Shift draft %j', (text) => {
      openPanel();
      composition('compositionstart');
      update(text);
      shiftToggle('keydown', true);
      update('');
      composition('compositionend');
      shiftToggle('keyup', false);
      vi.advanceTimersByTime(200);
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('lets xterm win for immediate insertText with both Shift key variants', () => {
    openPanel();
    shiftToggle('keydown', false);
    insertText('first', false);
    shiftToggle('keyup', false);
    shiftToggle('keydown', true);
    insertText('second');
    vi.advanceTimersByTime(1);
    shiftToggle('keyup', false);
    expect(write.mock.calls.map(([, text]) => text)).toEqual(['first', 'second']);
  });

  it('does not treat a new identical gesture as a duplicate', () => {
    openPanel();
    for (let index = 0; index < 2; index++) {
      shiftToggle('keydown', false);
      insertText('abc');
      shiftToggle('keyup', false);
      vi.advanceTimersByTime(1);
    }
    expect(write.mock.calls.map(([, text]) => text)).toEqual(['abc', 'abc']);
  });

  it.each(['paste', 'control', 'blur', 'shortcut', 'other key', 'still composing'])(
    'never reconstructs unrelated input after Shift: %s', (cause) => {
      openPanel();
      shiftToggle('keydown', false);
      if (cause === 'blur') textarea.dispatchEvent(new FocusEvent('blur'));
      if (cause === 'other key') keydown('a', 65, false);
      if (cause === 'shortcut') keydown('Tab', 9, false);
      if (cause === 'still composing') composition('compositionstart');
      insertText(cause === 'control' ? 'cmd\r' : 'draft', true, cause === 'paste' ? 'insertFromPaste' : 'insertText');
      vi.advanceTimersByTime(5);
      const expected = cause === 'shortcut' ? ['\t'] : cause === 'other key' ? ['a'] : [];
      expect(write.mock.calls.map(([, text]) => text)).toEqual(expected);
    });

  it('recovers delayed text following an empty preedit with no visible draft', () => {
    openPanel();
    composition('compositionstart');
    shiftToggle('keydown', true);
    composition('compositionend');
    vi.advanceTimersByTime(22);
    insertText('sogou');
    shiftToggle('keyup', false);
    vi.advanceTimersByTime(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'sogou');
  });

  it('does not duplicate a Shift draft that is also committed as insertText after keyup', () => {
    openPanel();
    composition('compositionstart');
    update('sogou');
    shiftToggle('keydown', true);
    update('');
    composition('compositionend');
    vi.advanceTimersByTime(16);
    shiftToggle('keyup', false);
    insertText('sogou');
    vi.advanceTimersByTime(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'sogou');
  });

  it('does not swallow another identical input after an ordinary composition', () => {
    openPanel();
    composition('compositionstart');
    update('ok');
    update('');
    composition('compositionend', 'ok');
    vi.advanceTimersByTime(10);
    insertText('ok');
    vi.advanceTimersByTime(200);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['ok', 'ok']);
  });

  it('does not lose the final text when the Shift draft and native commit differ', () => {
    openPanel();
    composition('compositionstart');
    update('hello');
    shiftToggle('keydown', true);
    update('');
    composition('compositionend');
    insertText('Hello');
    shiftToggle('keyup', false);
    vi.advanceTimersByTime(200);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'Hello');
  });

  it('does not duplicate a Process commit when a navigation key follows immediately', () => {
    openPanel();
    shiftToggle('keydown', true);
    insertText('check');
    shiftToggle('keyup', false);
    keydown('ArrowLeft', 37, false);
    vi.advanceTimersByTime(200);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['check', '\x1b[D']);
  });

  it('does not send a delayed DEL after a Process commit and Enter with prior text', () => {
    openPanel();
    shiftToggle('keydown', false);
    insertText('first');
    shiftToggle('keyup', false);
    vi.advanceTimersByTime(30);
    shiftToggle('keydown', true);
    insertText('second');
    shiftToggle('keyup', false);
    keydown('Enter', 13, false);
    vi.advanceTimersByTime(200);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['first', 'second', '\r']);
  });

  it('leaves a non-Latin native insert and normal Process typing to xterm', () => {
    openPanel();
    shiftToggle('keydown', true);
    insertText('中文');
    shiftToggle('keyup', false);
    vi.advanceTimersByTime(25);
    keydown('Process', 229, false);
    insertText('!');
    vi.advanceTimersByTime(25);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['中文', '!']);
  });

  it.each([true, false])('places an insertText-only commit before an immediate Enter (Process: %s)', process => {
    openPanel();
    shiftToggle('keydown', process);
    insertText('check');
    shiftToggle('keyup', false);
    keydown('Enter', 13, false);
    vi.advanceTimersByTime(200);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['check', '\r']);
  });

  it.each([true, false])('forwards Shift-committed Latin text once (cleared textarea: %s)', cleared => {
    openPanel();
    composition('compositionstart');
    update('test');
    keydown('Shift', 16);
    if (cleared) update('');
    composition('compositionend', cleared ? '' : 'test');
    vi.advanceTimersByTime(2);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'test');
  });

  it('does not revive an English draft on blur after Shift', () => {
    openPanel();
    composition('compositionstart');
    update('test');
    keydown('Shift', 16);
    textarea.dispatchEvent(new FocusEvent('blur'));
    update('');
    composition('compositionend');
    vi.advanceTimersByTime(2);
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    { key: 'Process', keyCode: 229, shiftKey: true },
    { key: 'Process', code: 'Unidentified', keyCode: 229, shiftKey: true },
    { key: 'Unidentified', keyCode: 16 },
    { key: 'Process', keyCode: 229, code: 'ShiftRight' },
  ])('recovers Shift reported by the IME as %o', (key) => {
    openPanel();
    composition('compositionstart');
    update('test');
    textarea.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, isComposing: true }));
    update('');
    composition('compositionend');
    vi.advanceTimersByTime(2);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'test');
  });

  it.each([false, true])('recovers a Shift release after empty compositionend (late keydown: %s)', late => {
    openPanel();
    composition('compositionstart');
    update('termexo');
    keydown('Process', 229);
    update('');
    composition('compositionend');
    vi.advanceTimersByTime(25);
    expect(write).not.toHaveBeenCalled();
    if (late) keydown('Shift', 16, false);
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', keyCode: 16, bubbles: true }));
    vi.advanceTimersByTime(300);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'termexo');
  });

  it('uses committed text if WebView clears the textarea without exposing a Shift event', () => {
    openPanel();
    composition('compositionstart');
    update('te');
    textarea.value = '';
    composition('compositionend', 'test');
    vi.advanceTimersByTime(2);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'test');
  });

  it('keeps an IME input draft when compositionupdate carries no data', () => {
    openPanel();
    composition('compositionstart');
    textarea.value = 'hello';
    textarea.dispatchEvent(new InputEvent('input', {
      data: 'hello', inputType: 'insertCompositionText', isComposing: true, bubbles: true,
    }));
    keydown('Shift', 16);
    textarea.value = '';
    composition('compositionend');
    vi.advanceTimersByTime(2);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, 'hello');
  });

  it.each(['Escape', 'Backspace', 'blur', 'timeout', 'new composition', 'Shift+Tab'])(
    'never resurrects an abandoned draft after %s', (cause) => {
      openPanel();
      composition('compositionstart');
      update('test');
      if (cause === 'Escape') keydown('Process', 229);
      if (cause === 'Escape' || cause === 'Backspace') {
        textarea.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Process', code: cause, keyCode: 229, bubbles: true,
        }));
      }
      update('');
      composition('compositionend');
      if (cause === 'blur') textarea.dispatchEvent(new FocusEvent('blur'));
      if (cause === 'timeout') vi.advanceTimersByTime(500);
      if (cause === 'new composition') composition('compositionstart');
      if (cause === 'Shift+Tab') {
        textarea.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Tab', keyCode: 9, shiftKey: true, bubbles: true, cancelable: true,
        }));
      }
      textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', keyCode: 16, bubbles: true }));
      vi.advanceTimersByTime(300);
      expect(write.mock.calls.map(([, data]) => data)).toEqual(cause === 'Shift+Tab' ? ['\x1b[Z'] : []);
    },
  );

  it('preserves a cleared Shift commit before Enter in the same event loop turn', () => {
    openPanel();
    composition('compositionstart');
    update('test');
    keydown('Shift', 16);
    update('');
    composition('compositionend');
    keydown('Enter', 13, false);
    vi.advanceTimersByTime(2);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['test', '\r']);
  });

  it('defers to the final native selection if it differs from the Shift draft', () => {
    openPanel();
    composition('compositionstart');
    update('test');
    keydown('Shift', 16);
    composition('compositionend', 'test');
    textarea.value = '测试';
    vi.advanceTimersByTime(2);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, '测试');
  });

  it('keeps two deliberate identical Shift commits followed by Enter', () => {
    openPanel();
    for (let i = 0; i < 2; i++) {
      composition('compositionstart');
      update('test', textarea.value);
      keydown('Shift', 16);
      composition('compositionend', 'test');
      vi.advanceTimersByTime(2);
    }
    keydown('Enter', 13, false);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['test', 'test', '\r']);
  });

  it('keeps two deliberate identical commits and a following Enter', () => {
    openPanel();
    for (let i = 0; i < 2; i++) {
      const prefix = textarea.value;
      composition('compositionstart');
      update('nihao', prefix);
      keydown('Process', 229);
      update('你好', prefix);
      composition('compositionend', '你好');
      vi.advanceTimersByTime(1);
    }
    keydown('Enter', 13, false);
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['你好', '你好', '\r']);
  });

  it('stops filtering on focus loss, including a missing compositionend', () => {
    openPanel();
    const key = new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 252 });
    const handler = fixture.componentInstance['handleCustomKey'];
    expect(handler(key)).toBe(true);
    composition('compositionstart');
    expect(handler(key)).toBe(false);
    textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(handler(key)).toBe(true);
  });

  it('honors live custom shortcuts before xterm encodes the keystroke', () => {
    openPanel();
    const shortcuts = TestBed.inject(WorkbenchShortcutsService);
    const handler = fixture.componentInstance['handleCustomKey'];
    const key = (key: string) => new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true });
    try {
      expect(handler(key('K'))).toBe(false);
      expect(shortcuts.assign('openWorkCenter', 'Ctrl+Shift+U')).toBeNull();
      expect(handler(key('K'))).toBe(true);
      expect(handler(key('U'))).toBe(false);
      expect(shortcuts.assign('openWorkCenter', '')).toBeNull();
      expect(handler(key('U'))).toBe(true);
    } finally {
      shortcuts.reset();
    }
  });

  it('honors the native composing flag and leaves regular keys alone', () => {
    openPanel();
    const handler = fixture.componentInstance['handleCustomKey'];
    const virtual = { key: 'Unidentified', keyCode: 252, isComposing: true };
    expect(handler(new KeyboardEvent('keydown', virtual))).toBe(false);
    expect(handler(new KeyboardEvent('keyup', virtual))).toBe(true);
    composition('compositionstart');
    expect(handler(new KeyboardEvent('keydown', { key: 'ArrowLeft', keyCode: 37 }))).toBe(true);
    composition('compositionend');
    expect(handler(new KeyboardEvent('keydown', { ...virtual, isComposing: false }))).toBe(true);
  });

  it('leaves the Windows remote workbench unchanged', () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: 'test', secure: true });
    document.head.appendChild(marker);
    try {
      openPanel();
      composition('compositionstart');
      const key = new KeyboardEvent('keydown', {
        key: 'Unidentified',
        keyCode: 252,
        isComposing: true,
      });
      expect(fixture.componentInstance['handleCustomKey'](key)).toBe(true);
    } finally {
      marker.remove();
    }
  });

  it('leaves other desktop platforms to their existing IME handlers', () => {
    openPanel('X11; Linux x86_64');
    composition('compositionstart');
    const key = new KeyboardEvent('keydown', {
      key: 'Unidentified',
      keyCode: 252,
      isComposing: true,
    });
    expect(fixture.componentInstance['handleCustomKey'](key)).toBe(true);
  });
});
