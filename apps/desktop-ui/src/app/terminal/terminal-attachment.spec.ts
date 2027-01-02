import { signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Terminal } from '@xterm/xterm';
import { I18nService } from '../core/i18n/i18n.service';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import type { TerminalSession } from '../core/models/workspace.models';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { TerminalModelService } from '../core/services/terminal-model.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { splitReplayChunks, TerminalPanelComponent } from './terminal-panel';

interface AttachmentHandlers {
  terminal: Terminal;
  viewReady: WritableSignal<boolean>;
  runtimeReady: boolean;
  connectionNotice(): string | null;
  initializeRuntime(): Promise<void>;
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
    isPaneAttachment: vi.fn(),
    replayInitial: vi.fn(),
    setVisible: vi.fn(),
    redraw: vi.fn(),
    loadScrollback: vi.fn(),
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
    gateway.loadScrollback.mockResolvedValue(false);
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

  it('syncs parsed Codex status changes after split writes and rechecks a revealed tab', async () => {
    const target = { ...session, agentType: 'codex' as const, model: 'initial' };
    fixture.componentRef.setInput('session', target);
    fixture.detectChanges();
    const reports = TestBed.inject(TerminalModelService);
    const write = (data: string) => new Promise<void>(done => handlers.terminal.write(data, done));
    const divider = '─'.repeat(45) + '\r\n';
    await write('old output\r\n'.repeat(40) + divider + '› Ask Codex\r\n' + divider +
      'GPT-6.3 Astra xhigh · /work\r\n? for shortcuts\x1b[3A');
    await vi.waitFor(() => expect(reports.view(target)).toMatchObject({
      model: 'gpt-6.3-astra', effort: 'xhigh', fastMode: false,
    }));
    handlers.terminal.scrollToTop();
    await write('\x1b[2B\r\x1b[2K\x1b[1mGPT-6.2 ');
    await write('Sol low fast\x1b[0m · /work\x1b[2A');
    await vi.waitFor(() => expect(reports.view(target)).toMatchObject({
      model: 'gpt-6.2-sol', effort: 'low', fastMode: true,
    }));
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    await write('\x1b[2B\r\x1b[2KGPT-6.2 Sol medium · /work\x1b[2A');
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(reports.view(target)).toMatchObject({
      model: 'gpt-6.2-sol', effort: 'medium', fastMode: false,
    }));
    expect(gateway.write).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('reads the live Claude footer after an ANSI redraw, never replayed approval text', async () => {
    const permissions = TestBed.inject(AgentPermissionsService);
    const flush = () => new Promise<void>(resolve => handlers.terminal.write('\x1b[0m', resolve));
    const redraw = '\x1b[2J\x1b[2;1H❯ \x1b[5;1H';
    const backToInput = '\x1b[2;3H';
    permissions.beginModeSwitch(session);
    handlers.handleOutput(redraw + '⏵⏵ bypass permissions on (shift+tab to cycle)' + backToInput, true);
    await flush();
    handlers.handleOutput('\x1b[?25h');
    await flush();
    expect(permissions.approvalState(session).source).toBe('pending');
    handlers.handleOutput(redraw + '  \x1b[33m⏵⏵ auto mo');
    await flush();
    expect(permissions.approvalState(session).source).toBe('pending');
    handlers.handleOutput('de on\x1b[0m (shift+tab to cycle) · ← for agents' + backToInput);
    await flush();
    expect(permissions.approvalState(session)).toMatchObject({ mode: 'auto', source: 'screen' });
    expect(permissions.claudeDetails(session)?.mode).toBeUndefined();
    handlers.handleOutput(redraw + '⏵⏵ bypass permissions on (shift+tab to cycle)' + backToInput);
    await flush();
    expect(permissions.approvalState(session).mode).toBe('auto');
  });

  it('follows Claude Code 2.1.358 differential ConPTY footer updates with the cursor on row 24', async () => {
    const permissions = TestBed.inject(AgentPermissionsService);
    handlers.terminal.resize(80, 24);
    // ConPTY preserves individual cells with cursor-right rather than reprinting the entire label.
    await new Promise<void>(resolve => handlers.terminal.write(
      '\x1b[24;3H⏸ manual mode on · ? for shortcuts · ← for agents\x1b[4;2H', resolve,
    ));
    for (const [redraw, mode] of [
      ['⏵⏵ \x1b[1Cccept e\x1b[1Cits on\x1b[1C(shift+tab to cycle) · ← for agents', 'acceptEdits'],
      ['⏸ plan mod\x1b[1C on (shift+tab \x1b[1Co cycle)\x1b[K\x1b[43C', 'plan'],
      ['⏵⏵ auto mode on (shift+tab to cycle)', 'auto'],
      ['⏸ m\x1b[1Cnual mode on · ? for short\x1b[1Cuts\x1b[K\x1b[44C', 'default'],
    ]) {
      permissions.beginModeSwitch(session);
      handlers.handleOutput('\x1b[24;3H' + redraw);
      await new Promise<void>(resolve => handlers.terminal.write('\x1b[0m', resolve));
      expect(permissions.approvalState(session), mode).toMatchObject({ mode, source: 'screen' });
      expect(permissions.claudeDetails(session)?.mode).toBeUndefined();
    }
  });

  it('starts hidden desktop CLIs at the measured grid but honors the grid returned by the host', async () => {
    const restore = TestBed.inject(TerminalRestoreService);
    restore.rememberGrid({ cols: 198, rows: 58 });
    restore.rememberGrid({ cols: 2, rows: 1 });
    fixture.componentRef.setInput('visible', false);
    await handlers.initializeRuntime();
    expect(gateway.start.mock.calls[0].slice(1, 3)).toEqual([198, 58]);
    expect(handlers.terminal.cols).toBe(80);
    expect(handlers.terminal.rows).toBe(24);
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
      handlers.viewReady.set(true);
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

  it('keeps multiline mobile input intact when an attached agent has not replayed mode 2004', async () => {
    handlers.runtimeReady = true;
    vi.spyOn(handlers.terminal, 'modes', 'get').mockReturnValue({
      ...handlers.terminal.modes, bracketedPasteMode: false,
    });
    vi.spyOn(handlers.terminal, 'scrollToBottom').mockImplementation(() => undefined);
    const mobile = fixture.componentInstance as unknown as { sendMobileText(text: string): Promise<void> };
    await mobile.sendMobileText('line one\r\nline two\r');
    expect(gateway.write).toHaveBeenNthCalledWith(1, session, '\x1b[200~line one\nline two\n\x1b[201~');
    expect(gateway.write).toHaveBeenNthCalledWith(2, session, '\r');
    expect(gateway.write).toHaveBeenCalledTimes(2);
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

  it('reclaims desktop width when a hidden desktop tab was shrunk by a phone while off-screen', async () => {
    let resizedHandler!: (event: { terminalId: string; cols: number; rows: number }) => void;
    gateway.onResized.mockImplementation(async (cb) => {
      resizedHandler = cb;
      return stopResize;
    });
    gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 1, cols: 140, rows: 40 });
    const panel = fixture.componentInstance as unknown as AttachmentHandlers & {
      fitAddon: { proposeDimensions(): { cols: number; rows: number } | undefined };
      claimTerminalSize(): Promise<void>;
      redrawForOwnGrid(): Promise<void>;
    };
    vi.spyOn(panel.fitAddon, 'proposeDimensions').mockReturnValue({ cols: 140, rows: 40 });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    fixture.componentRef.setInput('visible', true);
    fixture.componentRef.setInput('active', true);
    fixture.detectChanges();
    await panel.initializeRuntime();
    expect(panel.terminal.cols).toBe(140);

    // Hide the desktop tab, then simulate a phone claiming 48x28 on the shared PTY.
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    gateway.resize.mockClear();
    gateway.redraw.mockClear();

    resizedHandler({ terminalId: session.id, cols: 48, rows: 28 });
    // Hidden desktop view defers xterm resize (stays 140), while tracking backend ptyGrid = 48x28.
    expect(panel.terminal.cols).toBe(140);

    // Returning to the desktop tab must still claim 140x40 against the backend instead of
    // short-circuiting because local terminal.cols already equals 140.
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await panel.redrawForOwnGrid();
    expect(gateway.resize).toHaveBeenCalledWith(session.id, 140, 40, true);

    // When the backend emits the restored 140x40 width, the visible desktop tab redraws cleanly.
    gateway.redraw.mockClear();
    resizedHandler({ terminalId: session.id, cols: 140, rows: 40 });
    expect(gateway.redraw).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('does not re-initialize when adopting a live revision, but re-attaches on a genuine restart', async () => {
    handlers.viewReady.set(true);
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

  it.each([
    ['codex', 'FAILED', 'IDLE'],
    ['shell', 'STOPPED', 'RUNNING'],
  ] as const)('clears an inherited %s %s only after spawning a new process', async (agentType, status, expected) => {
    const saved = { ...session, agentType, status, nativeSessionId: 'saved-session' };
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    fixture.componentRef.setInput('session', saved);
    gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 1, cols: 80, rows: 24 });
    await handlers.initializeRuntime();
    expect(statuses).not.toHaveBeenCalled();

    gateway.start.mockResolvedValueOnce({ attached: false, runtimeRevision: 1, cols: 80, rows: 24 });
    await handlers.initializeRuntime();
    expect(statuses).toHaveBeenCalledExactlyOnceWith({ terminalId: saved.id, status: expected });
  });

  it('retains a failure reported by the newly started Codex during replay', async () => {
    const saved = { ...session, agentType: 'codex', status: 'FAILED' };
    fixture.componentRef.setInput('session', saved);
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.start.mockResolvedValueOnce({ attached: false, runtimeRevision: 1, cols: 80, rows: 24 });
    gateway.replayInitial.mockImplementationOnce(async () => {
      fixture.componentRef.setInput('session', { ...saved, status: 'FAILED' });
    });
    await handlers.initializeRuntime();
    expect(statuses).not.toHaveBeenCalled();
  });

  it('does not overwrite a live Codex error while the parent is still rendering the launch', async () => {
    fixture.componentRef.setInput('session', { ...session, agentType: 'codex', status: 'FAILED' });
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.start.mockResolvedValueOnce({ attached: false, runtimeRevision: 1, cols: 80, rows: 24 });
    gateway.replayInitial.mockImplementationOnce(async () => {
      handlers.handleOutput('■ {"type":"error","status":400,"error":{}}');
    });
    await handlers.initializeRuntime();
    expect(statuses).toHaveBeenCalledExactlyOnceWith({ terminalId: session.id, status: 'FAILED' });
  });

  it('keeps a phone connection error local and retries when the bridge reconnects', async () => {
    remote();
    handlers.viewReady.set(true);
    const statuses = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(statuses);
    gateway.start.mockRejectedValueOnce(new Error('Connection closed'));
    gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 1, cols: 80, rows: 24 });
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

  it('keeps a secondary desktop attachment failure and retry local to that pane', async () => {
    const original = window.location.href;
    window.history.replaceState(null, '', '#pane=0123456789abcdef0123456789abcdef');
    try {
      const statuses = vi.fn();
      fixture.componentInstance.statusChanged.subscribe(statuses);
      gateway.isPaneAttachment.mockReturnValue(true);
      gateway.start.mockRejectedValueOnce(new Error('Session closed'));
      await handlers.initializeRuntime();
      expect(handlers.connectionNotice()).toContain('Session closed');
      expect(gateway.replayInitial).not.toHaveBeenCalled();
      await handlers.initializeRuntime();
      expect(handlers.runtimeReady).toBe(true);
      expect(handlers.connectionNotice()).toBeNull();
      expect(gateway.replayInitial).toHaveBeenCalledOnce();
      expect(statuses).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', original);
    }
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
    handlers.viewReady.set(true);
    fixture.detectChanges();

    expect(gateway.connect).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.replayInitial).not.toHaveBeenCalled();

    // Switching to the tab attaches it on demand.
    gateway.start.mockRejectedValueOnce(new Error('Attachment interrupted'));
    gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 1, cols: 80, rows: 24 });
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(handlers.connectionNotice()).toContain('Attachment interrupted'));
    fixture.detectChanges();
    expect(gateway.start).toHaveBeenCalledOnce();

    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(handlers.runtimeReady).toBe(true));
    expect(gateway.start).toHaveBeenCalledTimes(2);
    expect(handlers.connectionNotice()).toBeNull();
    expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id);

    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    expect(gateway.setVisible).toHaveBeenLastCalledWith(session.id, false);
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    expect(gateway.setVisible).toHaveBeenLastCalledWith(session.id, true);
    expect(gateway.start).toHaveBeenCalledTimes(2);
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

    // A short disconnect might finish while the preceding screen is still being painted.
    handlers.handleOutput('MISSED', true);
    handlers.handleOutput('NEW', false);
    frames.shift()?.(0);
    expect(written.length).toBe(1);

    // Drain remaining replay chunks across animation frames.
    while (callbacks.length > 0 || frames.length > 0) {
      const cb = callbacks.shift();
      cb?.();
      const nextFrame = frames.shift();
      nextFrame?.(0);
    }

    expect(handlers.replayGate.replaying).toBe(false);
    expect(written.join('')).toBe(largeReplay + 'LIVE_TAILMISSEDNEW');
    expect(written.slice(-3)).toEqual(['LIVE_TAIL', 'MISSED', 'NEW']);
  });

  it('ignores late xterm callbacks after one large replay replaces another', () => {
    remotePanel();
    const panel = fixture.componentInstance as unknown as {
      writeOutput(data: string, replayed: boolean): void;
      cancelPendingReplayChunks(): void;
    };
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    const parsed: Array<() => void> = [];
    vi.spyOn(handlers.terminal, 'write').mockImplementation((_data, callback) => {
      if (callback) parsed.push(callback);
    });
    panel.writeOutput('a'.repeat(32_000), true);
    panel.writeOutput('stale', false);
    panel.cancelPendingReplayChunks();
    panel.writeOutput('b'.repeat(32_000), true);
    parsed[0]();
    expect(frame).not.toHaveBeenCalled();
    expect(handlers.replayGate.replaying).toBe(true);
    parsed[1]();
    expect(frame).toHaveBeenCalledOnce();
    panel.cancelPendingReplayChunks();
    expect(handlers.replayGate.replaying).toBe(false);
  });

  it('uses the host grid for wide Codex cursor updates after a phone resumes without a resize event', async () => {
    remotePanel();
    gateway.start.mockResolvedValue({ attached: true, runtimeRevision: 1, cols: 49, rows: 36 });
    await handlers.initializeRuntime();
    const [, , output, , view] = gateway.connect.mock.calls[0] as Parameters<TerminalGatewayService['connect']>;
    expect(view!.grid()).toEqual({ cols: 49, rows: 36 });
    const text = '从顶部滚到底，成功选中第14个终端。';
    const update = text.match(/\d+|./gu)!.map((pair, index) => `\x1b[${52 + index * 2}G${pair}`).join('');
    view!.prepareSnapshot({ cols: 120, rows: 24 });
    output('\x18\x1bc\x1b[3;1H', true);
    output(update + '\x1b[4;52HRunning hook\x1b[4;79H27', false);
    await vi.waitFor(() => {
      const buffer = handlers.terminal.buffer.active;
      expect(buffer.getLine(2)?.translateToString(true).trim()).toBe(text);
      expect(buffer.getLine(3)?.translateToString(true).trim()).toMatch(/^Running hook +27$/);
    });
    expect(gateway.resize).not.toHaveBeenCalled();
    expect(gateway.write).not.toHaveBeenCalled();
  });

  it('discards both queued live data and unfinished replay chunks when a fresh screen supersedes them', async () => {
    remotePanel();
    await handlers.initializeRuntime();
    const [, , output, , view] = gateway.connect.mock.calls[0] as Parameters<TerminalGatewayService['connect']>;
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    const write = vi.spyOn(handlers.terminal, 'write').mockImplementation(() => undefined);
    output('a'.repeat(32_000), true);
    frames.shift()?.(0);
    expect(handlers.replayGate.replaying).toBe(true);
    output('pending tail', false);
    frames.shift()?.(0);
    output('pending frame', false);
    view!.prepareSnapshot(view!.grid());
    expect(handlers.replayGate.replaying).toBe(false);
    write.mock.calls[0][1]?.();
    output('replacement', true);
    output('live', false);
    while (frames.length) frames.shift()?.(0);
    expect(write.mock.calls.slice(1).map(([data]) => data)).toEqual(['replacement', 'live']);
  });

  it('fits stable mobile heights without replaying the history or resizing for the keyboard', async () => {
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    const viewportDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const windowHeightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const composer = document.createElement('textarea');
    const viewport = { height: 740, scale: 1 };
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: () => ({ matches: true }),
      });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
      function setHeights(layoutHeight: number, visibleHeight = layoutHeight) {
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: layoutHeight });
        viewport.height = visibleHeight;
      }
      setHeights(740);
      document.body.append(composer);
      fixture.destroy();
      handlers.terminal.dispose();
      remote();
      fixture = TestBed.createComponent(TerminalPanelComponent);
      fixture.componentRef.setInput('session', { ...session, status: 'FAILED' });
      fixture.componentRef.setInput('visible', true);
      fixture.componentRef.setInput('active', true);
      fixture.detectChanges();

      const panel = fixture.componentInstance as unknown as AttachmentHandlers & {
        fitAddon: { proposeDimensions(): { cols: number; rows: number } | undefined };
        fitTerminal(): void;
        mobileInputDisabled(): boolean;
        sendMobileRaw(data: string): Promise<void>;
        claimTerminalSize(): Promise<void>;
        container(): { nativeElement: HTMLElement };
      };
      vi.spyOn(panel.terminal, 'writeln').mockImplementation(() => undefined);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);

      let width = 376;
      let height = 620;
      let scrollHeight = 620;
      const host = document.createElement('div');
      Object.defineProperty(host, 'offsetWidth', { configurable: true, get: () => width });
      Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => height });
      Object.defineProperty(host, 'scrollHeight', { configurable: true, get: () => scrollHeight });
      vi.spyOn(panel, 'container').mockReturnValue({ nativeElement: host });

      let proposed = { cols: 46, rows: 38 };
      vi.spyOn(panel.fitAddon, 'proposeDimensions').mockImplementation(() => proposed);
      gateway.start.mockResolvedValueOnce({ attached: true, runtimeRevision: 1, cols: 46, rows: 38 });
      let resized!: (event: { terminalId: string; cols: number; rows: number }) => void;
      gateway.onResized.mockImplementation(async (callback) => {
        resized = callback;
        return stopResize;
      });
      panel.viewReady.set(true);

      let finishReplay!: () => void;
      gateway.replayInitial.mockImplementationOnce(() => new Promise<void>((resolve) => {
        finishReplay = resolve;
      }));
      const attaching = panel.initializeRuntime();
      await vi.waitFor(() => expect(gateway.replayInitial).toHaveBeenCalledOnce());
      expect(panel.mobileInputDisabled()).toBe(false);
      await panel.sendMobileRaw('/');
      expect(gateway.write).toHaveBeenCalledExactlyOnceWith({ ...session, status: 'FAILED' }, '/');
      expect(gateway.resize).not.toHaveBeenCalled();
      finishReplay();
      await attaching;
      gateway.resize.mockClear();

      // A queued fit from a browser toolbar must not go out after the Android keyboard opens.
      setHeights(760);
      height = 640;
      proposed = { cols: 46, rows: 40 };
      panel.fitTerminal();
      composer.focus();
      setHeights(420);
      height = 300;
      proposed = { cols: 46, rows: 18 };
      panel.fitTerminal();
      await panel.claimTerminalSize();
      await vi.advanceTimersByTimeAsync(400);

      expect(gateway.resize).not.toHaveBeenCalled();
      expect(host.scrollTop).toBe(320);

      // The keyboard can close without blurring the composer or restoring the exact old height.
      setHeights(748);
      height = 628;
      proposed = { cols: 48, rows: 39 };
      panel.fitTerminal();
      await vi.advanceTimersByTimeAsync(400);
      expect(gateway.resize).toHaveBeenCalledExactlyOnceWith(session.id, 46, 39);
      resized({ terminalId: session.id, cols: 46, rows: 39 });
      expect(panel.terminal.rows).toBe(39);
      expect(gateway.redraw).not.toHaveBeenCalled();
      expect(gateway.replayInitial).toHaveBeenCalledExactlyOnceWith(session.id);
      expect(host.scrollTop).toBe(0);

      // The iOS visual viewport can shrink while the layout viewport stays in place.
      gateway.resize.mockClear();
      composer.blur();
      scrollHeight = 780;
      host.scrollTop = 32;
      setHeights(760, 420);
      height = 300;
      proposed = { cols: 46, rows: 18 };
      panel.fitTerminal();
      await vi.advanceTimersByTimeAsync(400);
      expect(gateway.resize).not.toHaveBeenCalled();
      expect(host.scrollTop).toBe(32);

      setHeights(740);
      height = 620;
      proposed = { cols: 46, rows: 38 };
      panel.fitTerminal();
      await vi.advanceTimersByTimeAsync(400);
      expect(gateway.resize).toHaveBeenCalledExactlyOnceWith(session.id, 46, 38);
      resized({ terminalId: session.id, cols: 46, rows: 38 });
      expect(gateway.redraw).not.toHaveBeenCalled();
      expect(host.scrollTop).toBe(32);

      // Rotating the phone to landscape changes width -> triggers PTY resize cleanly.
      width = 830;
      setHeights(420);
      height = 320;
      proposed = { cols: 102, rows: 20 };
      panel.fitTerminal();
      await vi.advanceTimersByTimeAsync(400);

      expect(gateway.resize).toHaveBeenCalledWith(session.id, 102, 20);
      handlers = panel;
    } finally {
      vi.useRealTimers();
      composer.remove();
      if (matchMediaDescriptor) Object.defineProperty(window, 'matchMedia', matchMediaDescriptor);
      else Reflect.deleteProperty(window, 'matchMedia');
      if (viewportDescriptor) Object.defineProperty(window, 'visualViewport', viewportDescriptor);
      else Reflect.deleteProperty(window, 'visualViewport');
      if (windowHeightDescriptor) Object.defineProperty(window, 'innerHeight', windowHeightDescriptor);
    }
  });

  it.each(['claude', 'codex', 'shell'] as const)(
    'keeps a %s reader on the same line across a hidden-tab redraw',
    async (agentType) => {
      fixture.componentRef.setInput('session', { ...session, agentType });
      fixture.detectChanges();
      const terminal = handlers.terminal;
      const lines = Array.from({ length: 160 }, (_, i) => `Review row ${i + 1}`);
      await new Promise<void>((resolve) => terminal.write(lines.join('\r\n'), resolve));
      terminal.scrollToLine(91);
      fixture.componentRef.setInput('visible', false);
      fixture.detectChanges();
      handlers.handleOutput('\r\nWorker updated');
      fixture.componentRef.setInput('visible', true);
      fixture.detectChanges();
      const redraw = (rows: string[]) =>
        handlers.handleOutput('\x1b[H\x1b[2J\x1b[3J' + rows.join('\r\n'), true);
      redraw([...lines, 'Worker updated']);
      await vi.waitFor(() => {
        expect(handlers.replayGate.replaying).toBe(false);
        expect(terminal.buffer.active.viewportY).toBe(91);
      });

      // The host may retain fewer history rows than the local emulator.
      redraw([...lines.slice(10), 'Worker updated', 'More output']);
      await vi.waitFor(() => {
        const buffer = terminal.buffer.active;
        expect(handlers.replayGate.replaying).toBe(false);
        expect(buffer.getLine(buffer.viewportY)?.translateToString(true)).toBe('Review row 92');
      });
      terminal.scrollToBottom();
      redraw([...lines, 'New tail']);
      await vi.waitFor(() => {
        expect(handlers.replayGate.replaying).toBe(false);
        expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY);
      });
    },
  );

  it('keeps a remote reader on the same row when a resume requires a full reset', async () => {
    remotePanel();
    await handlers.initializeRuntime();
    const [, , output, , view] = gateway.connect.mock.calls[0] as Parameters<
      TerminalGatewayService['connect']
    >;
    const rows = Array.from({ length: 120 }, (_, i) => 'line ' + i).join('\r\n');
    const terminal = handlers.terminal;
    await new Promise<void>((resolve) => terminal.write(rows, resolve));
    expect(view?.readingHistory?.()).toBe(false);
    terminal.scrollToLine(39);
    expect(view?.readingHistory?.()).toBe(true);
    view!.prepareSnapshot({ cols: 80, rows: 24 });
    output('\x18\x1bc' + rows + '\r\nAfter resume', true);
    await vi.waitFor(() => {
      const buffer = terminal.buffer.active;
      expect(buffer.getLine(buffer.length - 1)?.translateToString(true)).toBe('After resume');
      expect(buffer.viewportY).toBe(39);
    });
  });

  it('hydrates remote ANSI scrollback on wheel-up instead of opening the history snapshot modal', async () => {
    remotePanel();
    fixture.componentRef.setInput('session', { ...session, agentType: 'antigravity', status: 'IDLE' });
    fixture.detectChanges();
    const panel = fixture.componentInstance as unknown as AttachmentHandlers & {
      handleCustomWheel(event: WheelEvent): boolean;
      historyOpen(): boolean;
    };
    await panel.initializeRuntime();
    const [, , output, onSync, view] = gateway.connect.mock.calls[0] as Parameters<TerminalGatewayService['connect']>;
    onSync?.('ready', 40);

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    gateway.loadScrollback.mockImplementationOnce(async () => {
      view!.prepareSnapshot({ cols: 80, rows: 24 });
      const lines = Array.from({ length: 60 }, (_, idx) => `line ${idx + 1}`).join('\r\n');
      output('\x18\x1bc' + lines, true);
      return true;
    });

    const wheelUp = new WheelEvent('wheel', { deltaY: -100, deltaMode: WheelEvent.DOM_DELTA_PIXEL });
    expect(panel.handleCustomWheel(wheelUp)).toBe(false);
    expect(gateway.loadScrollback).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(panel.historyOpen()).toBe(false);

    await Promise.resolve();
    while (frames.length) frames.shift()?.(0);
    await vi.waitFor(() => {
      const buffer = panel.terminal.buffer.active;
      expect(buffer.baseY).toBeGreaterThan(20);
      expect(buffer.viewportY).toBe(buffer.baseY - 3);
    });
    expect(panel.historyOpen()).toBe(false);

    // Once hydrated, reaching the very top of scrollback stays in the live terminal.
    panel.terminal.scrollToTop();
    expect(panel.handleCustomWheel(wheelUp)).toBe(true);
    expect(gateway.loadScrollback).toHaveBeenCalledTimes(1);
    expect(panel.historyOpen()).toBe(false);
  });

  it('suppresses unpressed DECSET 1003 hover reports on remote while keeping wheel and drag input', async () => {
    remotePanel();
    fixture.componentRef.setInput('session', { ...session, agentType: 'codex', status: 'IDLE' });
    fixture.detectChanges();
    const panel = fixture.componentInstance as unknown as AttachmentHandlers & {
      handleUserInput(data: string): Promise<void>;
    };
    const captured = vi.fn();
    fixture.componentInstance.inputCaptured.subscribe(captured);

    await panel.handleUserInput('\x1b[<35;40;12M');
    await panel.handleUserInput('\x1b[<39;41;12M');
    expect(gateway.write).not.toHaveBeenCalled();
    expect(captured).not.toHaveBeenCalled();

    await panel.handleUserInput('\x1b[<64;40;12M');
    await panel.handleUserInput('\x1b[<32;40;12M');
    await panel.handleUserInput('\x1b[<0;40;12M');
    expect(gateway.write).toHaveBeenCalledTimes(3);
    expect(gateway.write).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: session.id }), '\x1b[<64;40;12M');
    expect(gateway.write).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: session.id }), '\x1b[<32;40;12M');
    expect(gateway.write).toHaveBeenNthCalledWith(3, expect.objectContaining({ id: session.id }), '\x1b[<0;40;12M');
  });

  it('reports line-mode wheel events above the Codex composer and forwards host-margin wheels', () => {
    remotePanel();
    fixture.componentRef.setInput('session', { ...session, agentType: 'codex', status: 'IDLE' });
    fixture.detectChanges();
    const panel = fixture.componentInstance as unknown as AttachmentHandlers & {
      reportWheel(rows: number, pointer?: { x: number; y: number }): void;
      handleHostWheel(event: WheelEvent): void;
      container(): { nativeElement: HTMLElement };
    };

    const host = document.createElement('div');
    const xterm = document.createElement('div');
    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    Object.defineProperty(screen, 'clientHeight', { configurable: true, value: 270 });
    vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue({
      left: 10, top: 20, width: 480, height: 270, right: 490, bottom: 290, x: 10, y: 20, toJSON: () => ({}),
    });
    xterm.append(viewport, screen);
    host.append(xterm);
    vi.spyOn(panel.terminal, 'element', 'get').mockReturnValue(xterm);
    vi.spyOn(panel.terminal, 'rows', 'get').mockReturnValue(18);
    vi.spyOn(panel.terminal, 'modes', 'get').mockReturnValue({
      ...panel.terminal.modes, mouseTrackingMode: 'any',
    });
    vi.spyOn(panel, 'container').mockReturnValue({ nativeElement: host });

    const dispatched: WheelEvent[] = [];
    viewport.addEventListener('wheel', (event) => dispatched.push(event));

    // Touch wheel originating over Codex's bottom composer clamps upward and uses DOM_DELTA_LINE.
    panel.reportWheel(-1, { x: 200, y: 280 });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].deltaMode).toBe(WheelEvent.DOM_DELTA_LINE);
    expect(dispatched[0].deltaY).toBe(-1);
    expect(dispatched[0].clientX).toBe(200);
    expect(dispatched[0].clientY).toBeLessThan(180);

    // A trusted wheel landing in the surrounding `.terminal-host` margin still reaches the terminal.
    let prevented = false;
    let stopped = false;
    const marginWheel = {
      isTrusted: true,
      target: host,
      deltaX: 0,
      deltaY: -120,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      clientX: 700,
      clientY: 400,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    } as unknown as WheelEvent;
    panel.handleHostWheel(marginWheel);
    expect(prevented).toBe(true);
    expect(stopped).toBe(true);
    expect(dispatched).toHaveLength(2);
    expect(dispatched[1].deltaMode).toBe(WheelEvent.DOM_DELTA_LINE);
    expect(dispatched[1].deltaY).toBe(-1);
    expect(dispatched[1].clientX).toBe(489);
    expect(dispatched[1].clientY).toBeLessThan(180);
  });

  it('skips hidden DomRenderer writes to avoid display:none WidthCache reflows and disposes lost WebGL only once visible', () => {
    const write = vi.spyOn(handlers.terminal, 'write').mockImplementation(() => undefined);
    const disposeLost = vi.fn();
    const captured = vi.fn();
    fixture.componentInstance.outputCaptured.subscribe(captured);

    const panel = fixture.componentInstance as unknown as {
      viewReady: { set(v: boolean): void };
      rendererPending: boolean;
      webglAddon?: { dispose: () => void };
      lostWebglAddon?: { dispose: () => void };
      wroteWhileHidden: boolean;
    };
    panel.viewReady.set(true);
    panel.rendererPending = false;
    panel.webglAddon = undefined;
    panel.lostWebglAddon = { dispose: disposeLost };

    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();

    handlers.handleOutput('streaming hidden output');
    // Output observers still receive the chunk, but xterm DomRenderer is not driven while hidden.
    expect(captured).toHaveBeenCalledExactlyOnceWith({
      terminalId: session.id,
      data: 'streaming hidden output',
    });
    expect(write).not.toHaveBeenCalled();
    expect(panel.wroteWhileHidden).toBe(true);
    expect(disposeLost).not.toHaveBeenCalled();

    // Revealing the tab disposes any deferred lost WebGL addon and triggers a clean redraw.
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    expect(disposeLost).toHaveBeenCalledOnce();
    expect(panel.lostWebglAddon).toBeUndefined();
  });
});
