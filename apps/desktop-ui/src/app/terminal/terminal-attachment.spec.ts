import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Terminal } from '@xterm/xterm';
import { I18nService } from '../core/i18n/i18n.service';
import type { TerminalSession } from '../core/models/workspace.models';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { splitReplayChunks, TerminalPanelComponent } from './terminal-panel';

interface AttachmentHandlers {
  terminal: Terminal;
  viewReady: boolean;
  runtimeReady: boolean;
  connectionNotice(): string | null;
  initializeRuntime(): Promise<void>;
  setIdle(): void;
  handleOutput(data: string, replayed?: boolean): void;
  scheduleActivation(): void;
  replayGate: { replaying: boolean };
}

describe('terminal view attachment', () => {
  let fixture: ComponentFixture<TerminalPanelComponent>;
  let handlers: AttachmentHandlers;
  let reconnect: () => void;
  const stopOutput = vi.fn();
  const stopResize = vi.fn();
  const gateway = {
    connect: vi.fn(),
    onResized: vi.fn(),
    start: vi.fn(),
    replayInitial: vi.fn(),
    redraw: vi.fn(),
    resize: vi.fn(),
    setPalette: vi.fn(),
    onReconnected: vi.fn(),
    write: vi.fn(),
  };
  const session: TerminalSession = {
    id: 'attached-agent',
    name: 'Agent',
    agentType: 'claude',
    status: 'STARTING',
    shell: 'powershell.exe',
    workingDirectory: 'C:\\',
    model: '',
    branch: '',
    runtimeRevision: 1,
  };

  function remote(): void {
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.10.11', secure: false });
    document.head.append(marker);
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    gateway.connect.mockResolvedValue(stopOutput);
    gateway.onResized.mockResolvedValue(stopResize);
    gateway.start.mockResolvedValue({ attached: true, runtimeRevision: 0, cols: 80, rows: 24 });
    gateway.replayInitial.mockResolvedValue(undefined);
    gateway.redraw.mockResolvedValue(undefined);
    gateway.resize.mockResolvedValue(undefined);
    gateway.write.mockResolvedValue(undefined);
    gateway.onReconnected.mockImplementation((handler) => {
      reconnect = handler;
      return () => undefined;
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: TerminalGatewayService, useValue: gateway },
        { provide: PtyBackendService, useValue: { backend: signal(null) } },
      ],
    });
    TestBed.overrideComponent(TerminalPanelComponent, { set: { template: '' } });
    vi.spyOn(TerminalPanelComponent.prototype, 'ngAfterViewInit').mockImplementation(
      () => undefined,
    );
    await TestBed.compileComponents();
    TestBed.inject(I18nService).setPreference('en');
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', session);
    handlers = fixture.componentInstance as unknown as AttachmentHandlers;
    vi.spyOn(handlers.terminal, 'writeln').mockImplementation(() => undefined);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
    handlers?.terminal.dispose();
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    document.querySelectorAll('meta[name="termexo-remote"]').forEach((node) => node.remove());
    vi.restoreAllMocks();
  });

  it('reports the actual running revision so the desktop accepts output again', async () => {
    const attached = vi.fn();
    fixture.componentInstance.runtimeAttached.subscribe(attached);
    await handlers.initializeRuntime();
    expect(attached).toHaveBeenCalledExactlyOnceWith({
      terminalId: session.id,
      runtimeRevision: 0,
    });
    expect(handlers.runtimeReady).toBe(true);
    expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('never focuses the moving xterm input on touch, including explicit terminal taps', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    try {
      fixture.destroy();
      handlers.terminal.dispose();
      delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
      fixture = TestBed.createComponent(TerminalPanelComponent);
      fixture.componentRef.setInput('session', session);
      fixture.componentRef.setInput('active', true);
      handlers = fixture.componentInstance as unknown as AttachmentHandlers;
      const focus = vi.spyOn(handlers.terminal, 'focus').mockImplementation(() => undefined);
      vi.spyOn(handlers.terminal, 'write').mockImplementation(() => undefined);
      fixture.detectChanges();
      handlers.viewReady = true;
      for (let i = 0; i < 3; i++) {
        handlers.handleOutput('output');
        handlers.scheduleActivation();
        fixture.componentRef.setInput('session', { ...session, status: i % 2 ? 'THINKING' : 'RUNNING' });
        fixture.detectChanges();
      }
      expect(focus).not.toHaveBeenCalled();
      fixture.componentInstance.focus();
      expect(focus).not.toHaveBeenCalled();
      const textarea = document.createElement('textarea');
      document.body.append(textarea);
      vi.spyOn(handlers.terminal, 'textarea', 'get').mockReturnValue(textarea);
      const blur = vi.spyOn(textarea, 'blur');
      (handlers as unknown as { disableMobileTerminalInput(): void }).disableMobileTerminalInput();
      expect(textarea.disabled).toBe(true);
      expect(textarea.readOnly).toBe(true);
      expect(textarea.inputMode).toBe('none');
      expect(textarea.tabIndex).toBe(-1);
      expect(blur).toHaveBeenCalledOnce();
      textarea.remove();
    } finally {
      if (descriptor) Object.defineProperty(window, 'matchMedia', descriptor);
      else Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  it('sends mobile drafts and Enter as separate PTY writes and tracks runtimeReady reactively', async () => {
    const mobile = fixture.componentInstance as unknown as {
      mobileInputDisabled(): boolean;
      sendMobileText(text: string): Promise<void>;
      sendMobileRaw(data: string): Promise<void>;
    };
    expect(mobile.mobileInputDisabled()).toBe(true);
    handlers.runtimeReady = true;
    expect(mobile.mobileInputDisabled()).toBe(false);

    vi.spyOn(handlers.terminal, 'modes', 'get').mockReturnValue({
      ...handlers.terminal.modes,
      bracketedPasteMode: true,
    });
    vi.spyOn(handlers.terminal, 'scrollToBottom').mockImplementation(() => undefined);

    // Multi-line text uses bracketed paste with LF newlines, followed by a separate Enter write.
    await mobile.sendMobileText('first\nsecond');
    expect(gateway.write).toHaveBeenNthCalledWith(1, session, '\x1b[200~first\nsecond\x1b[201~');
    expect(gateway.write).toHaveBeenNthCalledWith(2, session, '\r');
    expect(gateway.write).toHaveBeenCalledTimes(2);
    gateway.write.mockClear();

    // Single-line slash commands and regular prompts bypass bracketed paste and submit separately.
    await mobile.sendMobileText('/compact');
    expect(gateway.write).toHaveBeenNthCalledWith(1, session, '/compact');
    expect(gateway.write).toHaveBeenNthCalledWith(2, session, '\r');
    expect(gateway.write).toHaveBeenCalledTimes(2);
    gateway.write.mockClear();

    await mobile.sendMobileRaw('/');
    expect(gateway.write).toHaveBeenCalledExactlyOnceWith(session, '/');
    gateway.write.mockRejectedValueOnce(new Error('connection lost'));
    await expect(mobile.sendMobileText('retry')).rejects.toThrow('connection lost');
  });

  it('skips full backend redraw on rows-only resize and redraws only when column width changes', async () => {
    let resizedHandler!: (event: { terminalId: string; cols: number; rows: number }) => void;
    gateway.onResized.mockImplementation(async (cb) => {
      resizedHandler = cb;
      return stopResize;
    });
    await handlers.initializeRuntime();
    gateway.redraw.mockClear();

    // Rows-only change (e.g. mobile soft keyboard opening): no CLEAR_SCREEN redraw.
    resizedHandler({ terminalId: session.id, cols: 80, rows: 14 });
    expect(handlers.terminal.rows).toBe(14);
    expect(gateway.redraw).not.toHaveBeenCalled();

    // Column width change: triggers backend redraw so wrapped lines stay aligned.
    resizedHandler({ terminalId: session.id, cols: 48, rows: 14 });
    expect(handlers.terminal.cols).toBe(48);
    expect(gateway.redraw).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('does not claim PTY size from an unfocused window', async () => {
    handlers.runtimeReady = true;
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const claim = (fixture.componentInstance as unknown as {
      claimTerminalSize(): Promise<void>;
    });
    await claim.claimTerminalSize();
    expect(gateway.resize).not.toHaveBeenCalled();
  });

  it('does not re-initialize when adopting a live revision, but re-attaches on a genuine restart', async () => {
    handlers.viewReady = true;
    gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 2, cols: 80, rows: 24 });
    await handlers.initializeRuntime();
    expect(gateway.start).toHaveBeenCalledTimes(1);

    // Adopting the exact revision returned by gateway.start must be a no-op.
    fixture.componentRef.setInput('session', { ...session, runtimeRevision: 2 });
    fixture.detectChanges();
    expect(gateway.start).toHaveBeenCalledTimes(1);

    // Moving to a brand-new revision (genuine restart) resets and re-initializes.
    gateway.start.mockResolvedValueOnce({ attached: false, runtimeRevision: 3, cols: 80, rows: 24 });
    fixture.componentRef.setInput('session', { ...session, runtimeRevision: 3 });
    fixture.detectChanges();
    await vi.waitFor(() => expect(gateway.start).toHaveBeenCalledTimes(2));
  });

  it('opens a new Codex without a task as idle, and preserves a turn reported during attachment', async () => {
    const codex = { ...session, agentType: 'codex' as const, nativeSessionId: undefined };
    fixture.componentRef.setInput('session', codex);
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    await handlers.initializeRuntime();
    expect(statuses).toHaveBeenCalledExactlyOnceWith({ terminalId: codex.id, status: 'IDLE' });
    statuses.mockClear();
    fixture.componentRef.setInput('session', codex);
    gateway.replayInitial.mockImplementationOnce(async () => {
      fixture.componentRef.setInput('session', { ...codex, status: 'THINKING' });
    });
    await handlers.initializeRuntime();
    expect(statuses).not.toHaveBeenCalled();
  });

  it('manually corrects only working status without calling the PTY or completing a task', () => {
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    fixture.componentRef.setInput('session', { ...session, status: 'RUNNING' });
    handlers.setIdle();
    expect(statuses).toHaveBeenCalledExactlyOnceWith({ terminalId: session.id, status: 'IDLE' });
    expect(gateway.start).not.toHaveBeenCalled();
    statuses.mockClear();
    fixture.componentRef.setInput('session', { ...session, status: 'WAITING_APPROVAL' });
    handlers.setIdle();
    expect(statuses).not.toHaveBeenCalled();
  });

  it('keeps a phone connection error local and retries when the bridge reconnects', async () => {
    remote();
    handlers.viewReady = true;
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.start.mockRejectedValueOnce(new Error('Connection closed'));
    await handlers.initializeRuntime();
    expect(handlers.connectionNotice()).toContain('Connection closed');
    expect(statuses).not.toHaveBeenCalled();
    expect(stopOutput).toHaveBeenCalledOnce();
    expect(stopResize).toHaveBeenCalledOnce();
    reconnect();
    await vi.waitFor(() => expect(handlers.runtimeReady).toBe(true));
    expect(handlers.connectionNotice()).toBeNull();
    expect(statuses).not.toHaveBeenCalled();
    expect(gateway.start).toHaveBeenCalledTimes(2);
  });

  it('reports a genuine desktop launch failure as FAILED', async () => {
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.start.mockRejectedValueOnce(new Error('Shell not found'));
    await handlers.initializeRuntime();
    expect(statuses).toHaveBeenCalledExactlyOnceWith({ terminalId: session.id, status: 'FAILED' });
    expect(handlers.terminal.writeln).toHaveBeenCalledWith(
      expect.stringContaining('Shell not found'),
    );
  });

  it('does not confuse a desktop event subscription error with an agent failure', async () => {
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.onResized.mockRejectedValueOnce(new Error('Event bridge unavailable'));
    await handlers.initializeRuntime();
    expect(statuses).not.toHaveBeenCalled();
    expect(handlers.connectionNotice()).toContain('Event bridge unavailable');
    expect(stopOutput).toHaveBeenCalledOnce();
    expect(gateway.start).not.toHaveBeenCalled();
  });

  function remotePanel(): void {
    fixture.destroy();
    handlers.terminal.dispose();
    remote();
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', { ...session, agentType: 'shell', status: 'RUNNING' });
    handlers = fixture.componentInstance as unknown as AttachmentHandlers;
    fixture.detectChanges();
  }

  it('coalesces remote output while delivering every live chunk to the output readers once', () => {
    remotePanel();
    let frame!: FrameRequestCallback;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frame = callback; return 1; });
    const write = vi.spyOn(handlers.terminal, 'write').mockImplementation(() => undefined);
    const captured = vi.fn();
    fixture.componentInstance.outputCaptured.subscribe(captured);
    handlers.handleOutput('\x1b[2J');
    handlers.handleOutput('answer');
    expect(write).not.toHaveBeenCalled();
    expect(captured.mock.calls).toEqual([[{ terminalId: session.id, data: '\x1b[2J' }], [{ terminalId: session.id, data: 'answer' }]]);
    frame(0);
    expect(write).toHaveBeenCalledExactlyOnceWith('\x1b[2Janswer');
  });

  it('keeps replay input suppression until the complete remote history has been parsed', () => {
    remotePanel();
    let frame!: FrameRequestCallback;
    let parsed: (() => void) | undefined;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frame = callback; return 1; });
    const write = vi.spyOn(handlers.terminal, 'write').mockImplementation((_data, callback) => { parsed = callback; });
    const captured = vi.fn();
    fixture.componentInstance.outputCaptured.subscribe(captured);
    handlers.handleOutput('first half', true);
    handlers.handleOutput('second half', true);
    frame(0);
    expect(write.mock.calls[0][0]).toBe('first halfsecond half');
    expect(handlers.replayGate.replaying).toBe(true);
    expect(captured).not.toHaveBeenCalled();
    parsed?.();
    expect(handlers.replayGate.replaying).toBe(false);
  });

  it('leaves desktop writes immediate', () => {
    const write = vi.spyOn(handlers.terminal, 'write').mockImplementation(() => undefined);
    handlers.handleOutput('local output');
    expect(write).toHaveBeenCalledExactlyOnceWith('local output');
  });

  it.each(['COMPLETED', 'FAILED', 'STOPPED'] as const)('replays a %s common operation without executing its command again', async (status) => {
    fixture.componentRef.setInput('session', { ...session, agentType: 'shell', commonActionId: 'build', status });
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    await handlers.initializeRuntime();
    expect(gateway.connect).toHaveBeenCalledOnce();
    expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(gateway.start).not.toHaveBeenCalled();
    expect(statuses).not.toHaveBeenCalled();
  });

  it('does not trigger a duplicate redraw when terminal-resized fires before initial replay finishes', async () => {
    let resizedHandler!: (event: { terminalId: string; cols: number; rows: number }) => void;
    gateway.onResized.mockImplementation(async (cb) => {
      resizedHandler = cb;
      return stopResize;
    });
    gateway.replayInitial.mockImplementationOnce(async () => {
      // Simulate the backend broadcasting a column resize while the initial connect is settling.
      resizedHandler({ terminalId: session.id, cols: 46, rows: 24 });
    });
    await handlers.initializeRuntime();
    expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(gateway.redraw).not.toHaveBeenCalled();
    expect(handlers.terminal.cols).toBe(46);

    // Subsequent column resizes after initial replay still trigger redraw normally.
    resizedHandler({ terminalId: session.id, cols: 60, rows: 24 });
    expect(gateway.redraw).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('attaches hidden remote terminals lazily only when they become visible', async () => {
    fixture.destroy();
    handlers.terminal.dispose();
    remote();
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', { ...session, status: 'RUNNING' });
    fixture.componentRef.setInput('visible', false);
    handlers = fixture.componentInstance as unknown as AttachmentHandlers;
    vi.spyOn(handlers.terminal, 'writeln').mockImplementation(() => undefined);
    handlers.viewReady = true;
    fixture.detectChanges();

    expect(gateway.connect).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.replayInitial).not.toHaveBeenCalled();

    // Switching to the tab attaches it on demand.
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id));
  });

  it('streams large remote replays across animation frames without reordering live output', () => {
    remotePanel();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const written: string[] = [];
    const callbacks: Array<(() => void) | undefined> = [];
    vi.spyOn(handlers.terminal, 'write').mockImplementation((data, callback) => {
      written.push(String(data));
      callbacks.push(callback);
    });

    const line = '0123456789'.repeat(100) + '\n';
    const largeReplay = line.repeat(40); // ~40 KB > 24 KB chunk size
    expect(splitReplayChunks(largeReplay).length).toBeGreaterThan(1);

    handlers.handleOutput(largeReplay, true);
    handlers.handleOutput('LIVE_TAIL', false);
    // First RAF flushes TerminalOutputBuffer -> starts chunk 1 of chunked replay.
    frames.shift()?.(0);
    expect(written.length).toBe(1);
    expect(handlers.replayGate.replaying).toBe(true);

    // Drain remaining replay chunks across animation frames.
    while (callbacks.length > 0 || frames.length > 0) {
      const cb = callbacks.shift();
      cb?.();
      const nextFrame = frames.shift();
      nextFrame?.(0);
    }

    expect(handlers.replayGate.replaying).toBe(false);
    expect(written.join('')).toBe(largeReplay + 'LIVE_TAIL');
    expect(written[written.length - 1]).toBe('LIVE_TAIL');
  });
});
