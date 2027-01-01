import { TestBed } from '@angular/core/testing';
import { WorkbenchPreferencesService } from './workbench-preferences.service';

import { TerminalSession } from '../models/workspace.models';
import { terminalEventMatchesSession, TerminalGatewayService } from './terminal-gateway.service';
import { RemoteConnectionService } from './remote-connection.service';
import { AgentPermissionsService } from './agent-permissions.service';

describe('terminal runtime event matching', () => {
  it('accepts events from the active PTY revision', () => {
    expect(
      terminalEventMatchesSession(
        { terminalId: 'terminal-1', runtimeRevision: 2 },
        { id: 'terminal-1', runtimeRevision: 2 },
      ),
    ).toBe(true);
  });

  it('rejects delayed events from the PTY replaced during a model switch', () => {
    expect(
      terminalEventMatchesSession(
        { terminalId: 'terminal-1', runtimeRevision: 1 },
        { id: 'terminal-1', runtimeRevision: 2 },
      ),
    ).toBe(false);
  });

  it('treats a missing persisted revision as the initial PTY revision', () => {
    expect(
      terminalEventMatchesSession(
        { terminalId: 'terminal-1', runtimeRevision: 0 },
        { id: 'terminal-1' },
      ),
    ).toBe(true);
  });
});

describe('TerminalGatewayService attachment', () => {
  const runtime = globalThis as unknown as Record<string, unknown>;
  // Clears the scrollback too, so a resync's replayed history replaces the last one rather
  // than stacking on top of it.
  const CLEAR_SCREEN = '\u001b[H\u001b[2J\u001b[3J';

  let commandHandler: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  let eventHandlers: Map<string, (event: { event: string; payload: unknown }) => void>;
  let resolveScrollback: ((value: unknown) => void) | undefined;
  let outputListenCount: number;
  let service: TerminalGatewayService;

  function emitOutput(data: string, sequence: number, runtimeRevision = 3): void {
    eventHandlers.get('terminal-output')?.({
      event: 'terminal-output',
      payload: { terminalId: 'terminal-1', runtimeRevision, data, sequence },
    });
  }

  function pendingScrollback(): Promise<unknown> {
    return new Promise((resolve) => {
      resolveScrollback = resolve;
    });
  }

  beforeEach(() => {
    eventHandlers = new Map();
    resolveScrollback = undefined;
    outputListenCount = 0;
    commandHandler = (command) =>
      command === 'read_terminal_scrollback' ? pendingScrollback() : Promise.resolve(undefined);

    // Standing in for the desktop WebView bridge: the gateway must attach to a real backend
    // rather than fall back to the emulated browser shell.
    const callbacks = new Map<number, (event: { event: string; payload: unknown }) => void>();
    let nextCallbackId = 1;
    runtime['__TAURI_INTERNALS__'] = {
      transformCallback: (callback: (event: { event: string; payload: unknown }) => void) => {
        const id = nextCallbackId++;
        callbacks.set(id, callback);
        return id;
      },
      invoke: (command: string, args: Record<string, unknown>) => {
        if (command === 'plugin:event|listen') {
          if (args['event'] === 'terminal-output') {
            outputListenCount += 1;
          }
          const handler = callbacks.get(args['handler'] as number);
          if (handler) {
            eventHandlers.set(args['event'] as string, handler);
          }
          return Promise.resolve(nextCallbackId++);
        }
        return commandHandler(command, args);
      },
    };

    TestBed.configureTestingModule({});
    service = TestBed.inject(TerminalGatewayService);
  });

  afterEach(() => {
    delete runtime['__TAURI_INTERNALS__'];
  });

  it('observes one screen without taking over the main connection or writing to the PTY', async () => {
    const calls = vi.fn(async () => ({ data:'screen',sequence:5,runtimeRevision:3,grid:{cols:80,rows:24} }));
    commandHandler = calls;
    const primary = vi.fn();
    const observer = vi.fn();
    const invalid = vi.fn();
    await service.connect('terminal-1',3,primary);
    await service.replayInitial('terminal-1');
    const stop = await service.observeReadOnly('terminal-1',3,{sequence:5,onOutput:observer,onInvalidated:invalid});
    await service.readScreenSnapshot('terminal-1');
    expect(calls).toHaveBeenLastCalledWith('read_terminal_scrollback',
      {terminalId:'terminal-1',request:{kind:'screen',includeScrollback:false}});
    emitOutput('first',6);
    emitOutput('duplicate',6);
    emitOutput('stale',5);
    emitOutput('changed',7,4);
    stop();
    emitOutput('second',7);
    expect(observer).toHaveBeenCalledOnce();
    expect(invalid).toHaveBeenCalledWith('restarted');
    expect(primary.mock.calls.map(call=>call[0])).toEqual(['screen','first','second']);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(outputListenCount).toBe(1);
  });

  describe('remote screen synchronization', () => {
    const reset = '\x18\x1bc';
    const frame = { data: 'screen', sequence: 8, runtimeRevision: 3, stream: 'grid-a', historyRows: 600 };
    const write = vi.fn();
    const state = vi.fn();
    const subscribe = vi.fn();

    beforeEach(() => {
      // Keep the existing in-memory IPC fixture and opt the gateway into remote transport rules.
      Object.assign(TestBed.inject(RemoteConnectionService), {
        mode: 'remote',
        disconnected: () => false,
        setTerminalSubscriptions: subscribe,
      });
      write.mockClear();
      state.mockClear();
      subscribe.mockClear();
    });

    afterEach(() => vi.useRealTimers());

    it('requests the grid first and fetches plain history separately without pausing live output', async () => {
      const read = vi.fn().mockResolvedValue(frame);
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state);
      await service.replayInitial('terminal-1');
      expect(read).toHaveBeenCalledWith('read_terminal_scrollback', {
        terminalId: 'terminal-1', request: { kind: 'screen' },
      });
      expect(state).toHaveBeenLastCalledWith('ready', 600);
      expect(write).toHaveBeenCalledExactlyOnceWith('screen', true);
      read.mockImplementationOnce(() => pendingScrollback());
      const history = service.readHistory('terminal-1', new AbortController());
      expect(read).toHaveBeenLastCalledWith('read_terminal_scrollback', {
        terminalId: 'terminal-1', request: { kind: 'history' },
      });
      emitOutput('live', 9);
      expect(write).toHaveBeenLastCalledWith('live', false);
      resolveScrollback?.({ ...frame, data: 'previous lines' });
      await expect(history).resolves.toBe('previous lines');
      await service.readScreenPreview('other');
      expect(read).toHaveBeenLastCalledWith('read_terminal_scrollback', {
        terminalId: 'other', request: { kind: 'screen', includeScrollback: false },
      });
    });

    it('suspends hidden panes and appends the missing suffix before new live data', async () => {
      const read = vi.fn().mockResolvedValue(frame);
      commandHandler = read;
      const stop = await service.connect('terminal-1', 3, write, state);
      await service.replayInitial('terminal-1');
      await service.connect('split', 3, vi.fn());
      await service.replayInitial('split');
      expect(subscribe).toHaveBeenLastCalledWith(['terminal-1', 'split']);
      service.setVisible('terminal-1', false);
      expect(subscribe).toHaveBeenLastCalledWith(['split']);
      emitOutput('hidden', 9);
      await service.replayAll();
      expect(read).toHaveBeenCalledTimes(3);
      expect(write).toHaveBeenCalledTimes(1);
      read.mockImplementationOnce(() => pendingScrollback());
      service.setVisible('terminal-1', true);
      expect(read).toHaveBeenLastCalledWith('read_terminal_scrollback', {
        terminalId: 'terminal-1', request: { kind: 'resume', stream: 'grid-a', sequence: 8 },
      });
      emitOutput('already in delta', 10);
      emitOutput('live', 11);
      resolveScrollback?.({ ...frame, data: 'missed', sequence: 10, delta: true });
      await vi.waitFor(() => expect(write.mock.calls).toEqual([
        ['screen', true], ['missed', true], ['live', false],
      ]));
      stop();
      expect(subscribe).toHaveBeenLastCalledWith(['split']);
    });

    it('preserves an unchanged screen, replaces an expired base and forces a new grid on resize', async () => {
      const read = vi.fn()
        .mockResolvedValueOnce(frame)
        .mockResolvedValueOnce({ ...frame, data: '', delta: true })
        .mockResolvedValue({ ...frame, data: 'next', stream: 'grid-b', sequence: 20 });
      commandHandler = read;
      await service.connect('terminal-1', 3, write);
      await service.replayInitial('terminal-1');
      await service.replayAll();
      expect(write).toHaveBeenCalledTimes(1);
      await service.replayAll();
      expect(write).toHaveBeenLastCalledWith(reset + 'next', true);
      await service.redraw('terminal-1');
      expect(read.mock.calls.at(-1)?.[1].request).toEqual({ kind: 'screen' });
    });

    it('accepts a restarted stream with a smaller sequence under the same saved revision', async () => {
      commandHandler = vi.fn().mockResolvedValueOnce(frame)
        .mockResolvedValueOnce({ ...frame, stream: 'replacement', data: 'fresh', sequence: 1 });
      await service.connect('terminal-1', 3, write);
      await service.replayInitial('terminal-1');
      await service.replayAll();
      emitOutput('continued', 2);
      expect(write.mock.calls).toEqual([['screen', true], [reset + 'fresh', true], ['continued', false]]);
    });

    it.each([
      ['missing',[]],
      ['different revision',[{terminalId:'terminal-1',runtimeRevision:4}]],
      ['restarted at the same revision',[{terminalId:'terminal-1',runtimeRevision:3,instanceId:'new'}]],
    ] as const)('freezes the old view and refuses input for a %s process', async (_,live) => {
      const calls=vi.fn(async (command:string) => command === 'list_live_terminals' ? live : {...frame,instanceId:'original'});
      commandHandler=calls;
      await service.connect('terminal-1',3,write);
      await service.replayInitial('terminal-1');
      const resume=service.revalidateRemote();
      emitOutput('during check',9);
      await resume;
      emitOutput('after restart',10);
      expect(service.recovery().get('terminal-1')?.kind).toBe('ended');
      await expect(service.write({id:'terminal-1',runtimeRevision:3} as TerminalSession,'oops')).rejects.toMatchObject({notSent:true});
      expect(write.mock.calls).toEqual([['screen',true]]);
      expect(calls.mock.calls.map(args=>args[0])).toEqual(['read_terminal_scrollback','list_live_terminals']);
      expect(subscribe).toHaveBeenLastCalledWith([]);
    });

    it('revalidates a quiet read-only view and never follows a same-revision replacement',async()=>{
      const refresh = vi.fn(), invalid = vi.fn();
      const host={terminalId:'terminal-1',runtimeRevision:3,instanceId:'original'};
      commandHandler=vi.fn().mockResolvedValueOnce([host]).mockResolvedValueOnce([{...host,instanceId:'other'}]);
      await service.observeReadOnly('terminal-1',3,{instanceId:'original',onOutput:vi.fn(),onRevalidated:refresh,onInvalidated:invalid});
      await service.revalidateRemote();
      expect(refresh).toHaveBeenCalledOnce();
      await service.revalidateRemote();
      expect(invalid).toHaveBeenCalledWith('restarted');
      expect(refresh).toHaveBeenCalledOnce();
      expect(subscribe).toHaveBeenLastCalledWith([]);
    });

    it('rechecks before resuming from the exact stream and warns on a full replacement',async()=>{
      const read = vi.fn().mockResolvedValueOnce(frame)
        .mockResolvedValueOnce([{terminalId:'terminal-1',runtimeRevision:3}])
        .mockResolvedValueOnce({...frame, data:'replacement',sequence:255});
      commandHandler=read;
      await service.connect('terminal-1',3,write);
      await service.replayInitial('terminal-1');
      await service.revalidateRemote();
      expect(read.mock.calls[1][0]).toBe('list_live_terminals');
      expect(read.mock.calls[2][1].request).toEqual({kind:'resume',stream:'grid-a',sequence:8});
      expect(write).toHaveBeenLastCalledWith(reset+'replacement',true);
      expect(service.recovery().get('terminal-1')?.kind).toBe('gap');
      expect(service.inputBlocked('terminal-1')).toBe(false);
    });

    it('pauses the whole stream while the phone is locked and resumes once on return', async () => {
      const read = vi.fn().mockResolvedValueOnce(frame)
        .mockResolvedValueOnce({ ...frame, delta: true, data: 'while locked', sequence: 9 });
      commandHandler = (command,args) => command === 'list_live_terminals'
        ? Promise.resolve([{terminalId:'terminal-1',runtimeRevision:3}]) : read(command,args);
      await service.connect('terminal-1', 3, write);
      await service.replayInitial('terminal-1');
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      try {
        document.dispatchEvent(new Event('visibilitychange'));
        expect(subscribe).toHaveBeenLastCalledWith([]);
        emitOutput('in transit', 9);
        await service.replayAll();
        expect(read).toHaveBeenCalledTimes(1);
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        document.dispatchEvent(new Event('visibilitychange'));
        expect(subscribe).toHaveBeenLastCalledWith(['terminal-1']);
        await vi.waitFor(() => expect(write.mock.calls).toEqual([['screen', true], ['while locked', true]]));
        expect(read).toHaveBeenCalledTimes(2);
      } finally {
        hidden.mockRestore();
      }
    });

    it('restores a missed desktop resize before the returning phone paints the screen and live tail', async () => {
      const phone = { cols: 49, rows: 36 };
      const desktop = { cols: 120, rows: 24 };
      let grid = phone;
      const read = vi.fn().mockResolvedValueOnce({ ...frame, grid: phone })
        .mockImplementationOnce(() => pendingScrollback());
      commandHandler = (command,args) => command === 'list_live_terminals'
        ? Promise.resolve([{terminalId:'terminal-1',runtimeRevision:3}]) : read(command,args);
      await service.connect('terminal-1', 3, (data, replayed) => write(grid, data, replayed), state, {
        grid: () => grid,
        prepareSnapshot: (next) => { grid = next!; },
        refresh: vi.fn(),
      });
      await service.replayInitial('terminal-1');
      window.dispatchEvent(new Event('pagehide'));
      await service.resize('terminal-1', 2, 1);
      expect(read).toHaveBeenCalledTimes(1);
      emitOutput('ignored', 9);
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      emitOutput('already in screen', 10);
      emitOutput('live', 11);
      await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
      resolveScrollback?.({ ...frame, grid: desktop, stream: 'wide', data: 'desktop', sequence: 10 });
      await vi.waitFor(() => expect(write.mock.calls).toEqual([
        [phone, 'screen', true], [desktop, reset + 'desktop', true], [desktop, 'live', false],
      ]));
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1][1].request).toEqual({ kind: 'resume', stream: 'grid-a', sequence: 8 });
      await service.resize('terminal-1', 49, 36, true);
      expect(read).toHaveBeenLastCalledWith('resize_terminal', expect.objectContaining({
        cols: 49, rows: 36, claim: true,
      }));
    });

    it('keeps a remote reader on incremental updates and fetches history only for a replacement', async () => {
      const grid = { cols: 100, rows: 25 };
      const read = vi
        .fn()
        .mockResolvedValueOnce({ ...frame, grid })
        .mockResolvedValueOnce({ ...frame, grid, delta: true, data: 'suffix', sequence: 9 })
        .mockResolvedValueOnce({ ...frame, grid, historyRows: 50, sequence: 10 })
        .mockResolvedValueOnce({
          ...frame,
          grid,
          historyRows: 51,
          data: 'history + screen',
          sequence: 11,
        });
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state, {
        grid: () => grid,
        prepareSnapshot: vi.fn(),
        refresh: vi.fn(),
        readingHistory: () => true,
      });
      await service.replayInitial('terminal-1');
      await service.replayAll();
      expect(read).toHaveBeenCalledTimes(2);
      expect(write).toHaveBeenLastCalledWith('suffix', true);
      await service.replayAll();
      expect(read.mock.calls[3][1].request).toEqual({ kind: 'screen', includeScrollback: true });
      expect(write).toHaveBeenCalledTimes(3);
      expect(write).toHaveBeenLastCalledWith(reset + 'history + screen', true);
    });

    it('retains a matching delta but replaces even an empty delta at the wrong grid', async () => {
      const grid = { cols: 120, rows: 24 };
      let local = grid;
      const prepareSnapshot = vi.fn((next) => { local = next; });
      const refresh = vi.fn();
      const read = vi.fn()
        .mockResolvedValueOnce({ ...frame, grid })
        .mockResolvedValueOnce({ ...frame, grid, delta: true, data: 'suffix', sequence: 9 })
        .mockResolvedValueOnce({ ...frame, grid, delta: true, data: '', sequence: 9 })
        .mockResolvedValueOnce({ ...frame, grid, delta: true, data: '', sequence: 9 })
        .mockResolvedValueOnce({ ...frame, grid, data: 'whole', sequence: 9 });
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state, { grid: () => local, prepareSnapshot, refresh });
      await service.replayInitial('terminal-1');
      await service.replayAll();
      expect(refresh).not.toHaveBeenCalled();
      await service.replayAll();
      expect(refresh).toHaveBeenCalledOnce();
      expect(prepareSnapshot).toHaveBeenCalledOnce();
      local = { cols: 49, rows: 36 };
      await service.replayAll();
      expect(read.mock.calls[4][1].request).toEqual({ kind: 'screen' });
      expect(refresh).toHaveBeenCalledOnce();
      expect(local).toEqual(grid);
      expect(write.mock.calls).toEqual([['screen', true], ['suffix', true], [reset + 'whole', true]]);
    });

    it('retries an invalid grid without touching the view and still accepts a host without grid metadata', async () => {
      vi.useFakeTimers();
      const prepareSnapshot = vi.fn();
      const read = vi.fn()
        .mockResolvedValueOnce({ ...frame, grid: { cols: 0, rows: 36 } })
        .mockResolvedValueOnce(frame);
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state, {
        grid: () => ({ cols: 49, rows: 36 }), prepareSnapshot, refresh: vi.fn(),
      });
      await service.replayInitial('terminal-1');
      expect(state).toHaveBeenLastCalledWith('retrying');
      expect(prepareSnapshot).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(600);
      expect(prepareSnapshot).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(write).toHaveBeenCalledExactlyOnceWith(reset + 'screen', true);
      expect(state).toHaveBeenLastCalledWith('ready', 600);
    });

    it('does not roll back a rows-only resize that overtook a screen request', async () => {
      const before = { cols: 49, rows: 36 };
      const after = { cols: 49, rows: 18 };
      let local = before;
      const prepareSnapshot = vi.fn();
      commandHandler = vi.fn()
        .mockResolvedValueOnce({ ...frame, grid: before })
        .mockImplementationOnce(() => pendingScrollback())
        .mockResolvedValueOnce({ ...frame, grid: after, data: 'current' });
      await service.connect('terminal-1', 3, write, state, {
        grid: () => local, prepareSnapshot, refresh: vi.fn(),
      });
      await service.replayInitial('terminal-1');
      const refresh = service.redraw('terminal-1');
      local = after;
      resolveScrollback?.({ ...frame, grid: before, data: 'late' });
      await refresh;
      expect(prepareSnapshot.mock.calls).toEqual([[before], [after]]);
      expect(write.mock.calls).toEqual([['screen', true], [reset + 'current', true]]);
    });

    it('shows an idle screen arriving at 5.5 seconds without another terminal event', async () => {
      vi.useFakeTimers();
      await service.connect('terminal-1', 3, write, state);
      const initial = service.replayInitial('terminal-1');
      await vi.advanceTimersByTimeAsync(5_500);
      resolveScrollback?.(frame);
      await initial;
      expect(write).toHaveBeenCalledExactlyOnceWith('screen', true);
      expect(state).toHaveBeenLastCalledWith('ready', 600);
    });

    it('repairs a live sequence gap and skips output the repair already covered', async () => {
      const read = vi.fn().mockResolvedValueOnce(frame)
        .mockResolvedValueOnce({ ...frame, data: '9+10', sequence: 10, delta: true });
      commandHandler = read;
      await service.connect('terminal-1', 3, write);
      await service.replayInitial('terminal-1');
      emitOutput('10', 10);
      emitOutput('11', 11);
      await vi.waitFor(() => expect(write.mock.calls).toEqual([
        ['screen', true], ['9+10', true], ['11', false],
      ]));
      expect(read.mock.calls[1][1].request).toEqual({ kind: 'resume', stream: 'grid-a', sequence: 8 });
    });

    it('releases a large live burst before a stalled screen read fills phone memory', async () => {
      await service.connect('terminal-1', 3, write);
      const initial = service.replayInitial('terminal-1');
      const chunk = 'x'.repeat(8_192);
      for (let seq = 1; seq <= 64; seq++) emitOutput(chunk, seq);
      expect(write).toHaveBeenCalledTimes(64);
      emitOutput('continued', 65);
      expect(write).toHaveBeenLastCalledWith('continued', false);
      resolveScrollback?.({ ...frame, sequence: 66 });
      await initial;
      expect(write).toHaveBeenLastCalledWith(reset + 'screen', true);
    });

    it('releases live data at five seconds and cannot roll it back with a late frame', async () => {
      vi.useFakeTimers();
      await service.connect('terminal-1', 3, write, state);
      const initial = service.replayInitial('terminal-1');
      emitOutput('new', 10);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(write).toHaveBeenCalledExactlyOnceWith('new', false);
      resolveScrollback?.(frame);
      await initial;
      expect(state).toHaveBeenLastCalledWith('retrying');
      commandHandler = vi.fn().mockResolvedValue({ ...frame, data: 'current', sequence: 10 });
      await vi.advanceTimersByTimeAsync(600);
      expect(write.mock.calls).toEqual([['new', false], [reset + 'current', true]]);
    });

    it('automatically retries a lost read, stops at the limit and supports manual refresh', async () => {
      vi.useFakeTimers();
      const read = vi.fn().mockImplementation(() => new Promise(() => undefined));
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state);
      const initial = service.replayInitial('terminal-1');
      await vi.advanceTimersByTimeAsync(60_000);
      await initial;
      expect(read).toHaveBeenCalledTimes(3);
      expect(state).toHaveBeenLastCalledWith('failed');
      read.mockResolvedValue(frame);
      await service.redraw('terminal-1');
      expect(state).toHaveBeenLastCalledWith('ready', 600);
      expect(write).toHaveBeenCalledExactlyOnceWith(reset + 'screen', true);
    });

    it('drops cancelled responses and cancels retry timers when the view disappears', async () => {
      vi.useFakeTimers();
      const read = vi.fn().mockImplementationOnce(() => pendingScrollback()).mockRejectedValue(new Error('offline'));
      commandHandler = read;
      const stop = await service.connect('terminal-1', 3, write, state);
      const initial = service.replayInitial('terminal-1');
      service.setVisible('terminal-1', false);
      resolveScrollback?.(frame);
      await initial;
      expect(write).not.toHaveBeenCalled();
      service.setVisible('terminal-1', true);
      await vi.advanceTimersByTimeAsync(10);
      expect(state).toHaveBeenLastCalledWith('retrying');
      stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('hydrates full ANSI scrollback on demand while keeping delta resume working afterwards', async () => {
      const grid = { cols: 120, rows: 30 };
      const read = vi.fn()
        .mockResolvedValueOnce({ ...frame, grid })
        .mockResolvedValueOnce({ ...frame, grid, data: 'history\r\nscreen', stream: 'grid-b', sequence: 9 })
        .mockResolvedValueOnce({ ...frame, grid, delta: true, data: '\r\nmore', stream: 'grid-b', sequence: 10 });
      commandHandler = read;
      await service.connect('terminal-1', 3, write, state, {
        grid: () => grid, prepareSnapshot: vi.fn(), refresh: vi.fn(),
      });
      await service.replayInitial('terminal-1');
      await expect(service.loadScrollback('terminal-1')).resolves.toBe(true);
      expect(read).toHaveBeenNthCalledWith(2, 'read_terminal_scrollback', {
        terminalId: 'terminal-1', request: { kind: 'screen', includeScrollback: true },
      });
      expect(write).toHaveBeenLastCalledWith(reset + 'history\r\nscreen', true);
      await service.replayAll();
      expect(read).toHaveBeenNthCalledWith(3, 'read_terminal_scrollback', {
        terminalId: 'terminal-1', request: { kind: 'resume', stream: 'grid-b', sequence: 9 },
      });
      expect(write).toHaveBeenLastCalledWith('\r\nmore', true);
    });
  });

  it('waits for a pending spawn before closing and coalesces repeated operations', async () => {
    const calls: string[] = [];
    let finishStart!: (value: unknown) => void;
    let finishClose!: (value: unknown) => void;
    commandHandler = (command) => {
      calls.push(command);
      return new Promise((resolve) => {
        if (command === 'create_terminal') finishStart = resolve;
        if (command === 'close_terminal') finishClose = resolve;
      });
    };
    const started = service.start(startableSession(), 120, 30);
    const alsoStarted = service.start(startableSession(), 120, 30);
    const closed = service.close('terminal-1');
    const alsoClosed = service.close('terminal-1');
    expect(calls).toEqual(['create_terminal']);
    await expect(service.start(startableSession(), 120, 30)).rejects.toThrow('closing');
    finishStart({ attached: false, runtimeRevision: 3, cols: 120, rows: 30 });
    await Promise.all([started, alsoStarted]);
    await vi.waitFor(() => expect(calls).toEqual(['create_terminal', 'close_terminal']));
    finishClose(undefined);
    await Promise.all([closed, alsoClosed]);
  });

  it('still closes a partially failed launch', async () => {
    let failStart!: (error: unknown) => void;
    const calls: string[] = [];
    commandHandler = (command) => {
      calls.push(command);
      return command === 'create_terminal'
        ? new Promise((_resolve, reject) => { failStart = reject; })
        : Promise.resolve(undefined);
    };
    const started = service.start(startableSession(), 120, 30);
    const failed = expect(started).rejects.toThrow('spawn failed');
    const closed = service.close('terminal-1');
    failStart(new Error('spawn failed'));
    await failed;
    await closed;
    expect(calls).toEqual(['create_terminal', 'close_terminal']);
  });

  it('cleans up a duplicate close reported by an older host', async () => {
    await service.connect('terminal-1', 3, () => undefined);
    commandHandler = () => Promise.reject('terminal terminal-1 was not found');
    await expect(service.close('terminal-1')).resolves.toBeUndefined();
    const replay = vi.fn().mockResolvedValue({ data: '', sequence: 0 });
    commandHandler = replay;
    await service.redraw('terminal-1');
    expect(replay).not.toHaveBeenCalled();
  });

  it('preserves an attachment on a real close error and allows a retry', async () => {
    await service.connect('terminal-1', 3, () => undefined);
    commandHandler = () => Promise.reject(new Error('Access denied'));
    await expect(service.close('terminal-1')).rejects.toThrow('Access denied');
    const retry = vi.fn().mockResolvedValue({ data: 'still running', runtimeRevision: 3, sequence: 0 });
    commandHandler = retry;
    await service.redraw('terminal-1');
    expect(retry).toHaveBeenCalledWith('read_terminal_scrollback', expect.anything());
    await expect(service.close('terminal-1')).resolves.toBeUndefined();
  });

  it('does not preserve a model-switch baseline when a permanent close follows it', async () => {
    const flags: boolean[] = [];
    let finishClose!: (value: unknown) => void;
    commandHandler = (_command, args) => {
      flags.push(args['preserveRepositoryBaseline'] as boolean);
      return flags.length === 1
        ? new Promise((resolve) => { finishClose = resolve; })
        : Promise.resolve(undefined);
    };
    const switching = service.close('terminal-1', true);
    const closing = service.close('terminal-1', false);
    await vi.waitFor(() => expect(flags).toEqual([true]));
    finishClose(undefined);
    await Promise.all([switching, closing]);
    expect(flags).toEqual([true, false]);
  });

  it('writes the scrollback before the output that arrived while it was loading', async () => {
    const output: string[] = [];
    await service.connect('terminal-1', 3, (data) => output.push(data));

    // The window this ordering has to survive: subscribed, but the grid the history will be
    // parsed at is still being negotiated, so nothing has been written to the emulator yet.
    emitOutput('already-replayed', 7);
    emitOutput('fresh', 9);
    emitOutput('other-pty', 12, 2);
    expect(output).toEqual([]);

    const replaying = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    resolveScrollback?.({ data: 'scrollback', sequence: 8, runtimeRevision: 3 });
    await replaying;

    // Everything up to sequence 8 is part of the snapshot; only newer output is written again.
    expect(output).toEqual(['scrollback', 'fresh']);
  });

  it('subscribes to the output stream once however many terminals attach', async () => {
    // One subscription per terminal made every chunk wake every terminal and deserialise its
    // payload again, which is what stalled typing while an agent was producing output.
    commandHandler = () => Promise.resolve({ data: '', sequence: 0, runtimeRevision: 3 });

    await service.connect('terminal-1', 3, () => undefined);
    await service.connect('terminal-2', 3, () => undefined);
    await service.connect('terminal-3', 3, () => undefined);

    expect(outputListenCount).toBe(1);
  });

  it('can subscribe again after the first event bridge attempt fails', async () => {
    const internals = runtime['__TAURI_INTERNALS__'] as {
      invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
    };
    const invoke = internals.invoke;
    let failOnce = true;
    internals.invoke = (command, args) => {
      if (command === 'plugin:event|listen' && args['event'] === 'terminal-output' && failOnce) {
        failOnce = false;
        return Promise.reject(new Error('Bridge closed'));
      }
      return invoke(command, args);
    };
    await expect(service.connect('terminal-1', 3, () => undefined)).rejects.toThrow(
      'Bridge closed',
    );
    const writes: string[] = [];
    await service.connect('terminal-1', 3, (data) => writes.push(data));
    commandHandler = () => Promise.resolve({ data: 'history', runtimeRevision: 3, sequence: 1 });
    await service.replayInitial('terminal-1');
    emitOutput('live again', 2);
    expect(writes).toEqual(['history', 'live again']);
  });

  it('does not redraw a disposed view when its snapshot arrives late', async () => {
    const writes: string[] = [];
    const stop = await service.connect('terminal-1', 3, (data) => writes.push(data));
    const replaying = service.replayInitial('terminal-1');
    emitOutput('buffered', 9);
    stop();
    resolveScrollback?.({ data: 'late snapshot', runtimeRevision: 3, sequence: 8 });
    await replaying;
    expect(writes).toEqual([]);
  });

  it('marks replayed history so the output readers skip it', async () => {
    const writes: Array<{ data: string; replayed: boolean }> = [];
    await service.connect('terminal-1', 3, (data, replayed) => writes.push({ data, replayed }));

    const replaying = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    resolveScrollback?.({ data: 'history', sequence: 8, runtimeRevision: 3 });
    await replaying;
    emitOutput('live', 9);

    expect(writes).toEqual([
      { data: 'history', replayed: true },
      { data: 'live', replayed: false },
    ]);
  });

  it('ignores a snapshot belonging to a PTY this view has already replaced', async () => {
    const output: string[] = [];
    await service.connect('terminal-1', 3, (data) => output.push(data));

    const replaying = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    resolveScrollback?.({ data: 'stale', sequence: 40, runtimeRevision: 2 });
    await replaying;
    emitOutput('live', 1);

    expect(output).toEqual(['live']);
  });

  it('ignores a replay for a terminal that never attached', async () => {
    // The panel releases the buffer from its failure path too, where the attach may never have
    // reached the point of registering a connection.
    await expect(service.replayInitial('terminal-unknown')).resolves.toBeUndefined();
  });

  it('writes a reconnected terminal replacement in one chunk without an intermediate blank screen', async () => {
    const output: string[] = [];
    await service.connect('terminal-1', 3, (data) => output.push(data));
    const replaying = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    resolveScrollback?.({ data: 'scrollback', sequence: 8, runtimeRevision: 3 });
    await replaying;
    output.length = 0;
    commandHandler = () => Promise.resolve({ data: 'redrawn', sequence: 12, runtimeRevision: 3 });

    await service.replayAll();

    expect(output).toEqual([CLEAR_SCREEN + 'redrawn']);
  });

  it('releases the terminal when a redraw never comes back', async () => {
    // Everything the terminal produces waits in the buffer until a redraw ends, so a backend that
    // never answers does not merely fail to redraw — it stops the terminal showing anything at
    // all. Being behind is recoverable on the agent's next frame; being silent is not.
    vi.useFakeTimers();
    try {
      const writes: string[] = [];
      await service.connect('terminal-1', 3, (data) => writes.push(data));
      // Never resolved: the backend is holding the lock the screen is read under.
      commandHandler = () => new Promise(() => undefined);

      const replaying = service.replayInitial('terminal-1');
      emitOutput('produced while waiting', 9);
      expect(writes).toEqual([]);

      await vi.advanceTimersByTimeAsync(5_000);
      await replaying;

      expect(writes).toEqual(['produced while waiting']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('redraws a terminal from the backend screen when its grid moves', async () => {
    // A grid change makes what is on screen stale: it was drawn for the old width, and rewrapping
    // it produces something the agent never drew. Only the backend re-lays its screen out.
    const output: string[] = [];
    await service.connect('terminal-1', 3, (data) => output.push(data));
    const replaying = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    resolveScrollback?.({ data: 'drawn for 120 columns', sequence: 8, runtimeRevision: 3 });
    await replaying;
    output.length = 0;
    commandHandler = () =>
      Promise.resolve({ data: 'drawn for 80 columns', sequence: 12, runtimeRevision: 3 });

    await service.redraw('terminal-1');

    expect(output).toEqual([CLEAR_SCREEN + 'drawn for 80 columns']);
  });

  it('ignores a redraw for a terminal that never attached', async () => {
    await expect(service.redraw('terminal-unknown')).resolves.toBeUndefined();
  });

  it('folds a burst of resyncs into one redraw per terminal', async () => {
    // Resyncs arrive per dropped frame, so a reload that is still settling raises several at
    // once. Each extra pass redraws the same screen, and the redraw is itself what keeps the UI
    // thread from reading the socket — which is what raised the next resync.
    await service.connect('terminal-1', 3, () => undefined);
    let reads = 0;
    const waiting: Array<(value: unknown) => void> = [];
    commandHandler = (command) => {
      if (command !== 'read_terminal_scrollback') {
        return Promise.resolve(undefined);
      }
      reads += 1;
      return new Promise((resolve) => waiting.push(resolve));
    };
    const answerPendingReads = () => {
      for (const resolve of waiting.splice(0)) {
        resolve({ data: 'redrawn', sequence: 12, runtimeRevision: 3 });
      }
    };

    const signals = [service.replayAll(), service.replayAll(), service.replayAll()];

    // The two signals raised during the first pass do not each start one of their own.
    await vi.waitFor(() => expect(reads).toBe(1));
    answerPendingReads();
    // They are worth one follow-up between them, because the stream moved on while the pass ran.
    await vi.waitFor(() => expect(reads).toBe(2));
    answerPendingReads();
    await Promise.all(signals);

    expect(reads).toBe(2);
  });

  it('does not let a resync start a second redraw of a terminal already redrawing', async () => {
    // Two passes over one connection interleave: each releases the buffer when it finishes, so
    // live output held for the first is written into the middle of the second one's history.
    const writes: Array<{ data: string; replayed: boolean }> = [];
    await service.connect('terminal-1', 3, (data, replayed) => writes.push({ data, replayed }));

    const initial = service.replayInitial('terminal-1');
    await vi.waitFor(() => expect(resolveScrollback).toBeDefined());
    const concurrent = service.replayAll();
    emitOutput('live', 9);
    resolveScrollback?.({ data: 'history', sequence: 8, runtimeRevision: 3 });
    await Promise.all([initial, concurrent]);

    // The history is written once, and the live output that waited behind it follows it.
    expect(writes).toEqual([
      { data: 'history', replayed: true },
      { data: 'live', replayed: false },
    ]);
  });

  it.each(['native', 'acceptEdits', 'auto'] as const)('starts Claude %s with the prepared command and a compatible PTY request', async level => {
    const requests: TerminalSession[] = [];
    commandHandler = async (command, args) => {
      if (command === 'create_terminal') requests.push(args['request'] as TerminalSession);
      return { attached: false, runtimeRevision: 0 };
    };
    const command = level === 'native' ? 'claude --resume saved' : `claude --permission-mode ${level} --resume saved`;
    await service.start({ ...startableSession(), agentType: 'claude', approvalLevel: level, command }, 80, 24);
    expect(requests).toHaveLength(1);
    expect(requests[0].command).toBe(command);
    expect(requests[0].approvalLevel).toBe(level === 'auto' ? level : undefined);
  });

  it('only overrides rendering for new or resumed Claude launches with an explicit preference', async () => {
    const prefs = TestBed.inject(WorkbenchPreferencesService);
    const session: TerminalSession = {
      ...startableSession(), agentType: 'claude', command: 'claude --resume stored-id',
      environment: { SOURCE: 'kept', claude_code_disable_alternate_screen: '1' },
    };
    const environments: unknown[] = [];
    commandHandler = async (command, args) => {
      if (command === 'create_terminal') environments.push((args['request'] as TerminalSession).environment);
      return { attached: false, runtimeRevision: 0 };
    };
    try {
      await service.start(session, 80, 24);
      prefs.update({ claudeRenderer: 'fullscreen' });
      await service.start(session, 80, 24);
      for (const extra of [{ accountLogin: true }, { commonActionId: 'action' }, { agentType: 'codex' as const }]) {
        await service.start({ ...session, ...extra }, 80, 24);
      }
      prefs.update({ claudeRenderer: 'classic' });
      await service.start(session, 80, 24);
      expect(environments).toEqual([
        session.environment,
        { SOURCE: 'kept', CLAUDE_CODE_NO_FLICKER: '1', CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '0' },
        session.environment, session.environment, session.environment,
        { SOURCE: 'kept', CLAUDE_CODE_NO_FLICKER: '0', CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' },
      ]);
      expect(session.environment).toEqual({ SOURCE: 'kept', claude_code_disable_alternate_screen: '1' });
    } finally {
      prefs.update({ claudeRenderer: 'default' });
    }
  });

  it('keeps the login purpose and account identity when starting or restoring authentication', async () => {
    let startedRequest: Record<string, unknown> | undefined;
    commandHandler = async (command, args) => {
      if (command === 'create_terminal')
        startedRequest = args['request'] as Record<string, unknown>;
      return { attached: false, runtimeRevision: 0 };
    };
    await service.start(
      {
        ...startableSession(),
        command: "& 'claude.exe' auth login",
        accountLogin: true,
        accountProfileId: 'isolated-claude',
      },
      80,
      24,
      'workspace-1',
    );
    expect(startedRequest).toMatchObject({
      command: "& 'claude.exe' auth login",
      accountLogin: true,
      accountProfileId: 'isolated-claude',
      workspaceId: 'workspace-1',
    });
  });

  it('only attaches in an independent pane, even when the existing PTY has ended', async () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '#pane=0123456789abcdef0123456789abcdef');
    try {
      const commands: string[] = [];
      commandHandler = async (command) => {
        commands.push(command);
        if (command === 'attach_terminal') throw new Error('Terminal is no longer running');
        return { attached: false, runtimeRevision: 0, cols: 80, rows: 24 };
      };
      const existing = startableSession();
      await expect(service.start(existing, 80, 24)).rejects.toThrow('no longer running');
      const requested = { ...existing, id: 'created-from-task' };
      service.allowNewPaneTerminal(requested.id);
      await service.start(requested, 80, 24);
      await expect(service.start(requested, 80, 24)).rejects.toThrow('no longer running');
      expect(commands).toEqual(['attach_terminal', 'create_terminal', 'attach_terminal']);
    } finally {
      window.history.replaceState(null, '', before);
    }
  });

  it('uses a passive attachment for viewers and sends no input, viewport, palette or close commands', async () => {
    TestBed.inject(RemoteConnectionService).readOnly.set(true);
    const commands: string[] = [];
    commandHandler = async (command) => {
      commands.push(command);
      return { attached: true, runtimeRevision: 0, cols: 100, rows: 30 };
    };
    const session: TerminalSession = { id: 'viewer-terminal', name: 'Shared', agentType: 'shell',
      shell: 'powershell.exe', status: 'RUNNING', model: '', branch: '', workingDirectory: 'C:/project' };
    expect(await service.start(session, 80, 24)).toMatchObject({ attached: true, cols: 100, rows: 30 });
    await service.write(session, 'command\r');
    await expect(service.pasteImage({ ...session, agentType: 'codex' }, 0, 'png')).rejects.toThrow();
    await expect(service.pasteWindowsClipboardImage({ ...session, agentType: 'codex' }, 0)).rejects.toThrow();
    await service.resize(session.id, 80, 24, true);
    await service.setPalette(session.id, { foreground: '#ffffff', background: '#000000' });
    await service.close(session.id);
    expect(commands).toEqual(['attach_terminal']);
  });

  it('forwards scoped environment and working directory when starting or restoring a command', async () => {
    let request: Record<string, unknown> | undefined;
    commandHandler = async (command, args) => {
      if (command === 'create_terminal') request = args['request'] as Record<string, unknown>;
      return { attached: false, runtimeRevision: 0, cols: 80, rows: 24 };
    };
    const session: TerminalSession = { id: 'env-terminal', name: 'Dev', agentType: 'shell',
      shell: '', status: 'STARTING', model: '', branch: '', command: 'npm run dev',
      workingDirectory: 'D:/项目 with spaces/web', environment: { PORT: '4300', VALUE: " $HOME='literal' " } };
    await service.start(session, 80, 24, 'w');
    expect(request).toMatchObject({ environment: session.environment, workingDirectory: session.workingDirectory,
      command: session.command, workspaceId: 'w' });
  });

  const startableSession = () =>
    ({
      id: 'terminal-1',
      shell: 'powershell.exe',
      workingDirectory: 'D:\\dev\\termexo',
      runtimeRevision: 3,
      agentType: 'claude',
    }) as TerminalSession;

  it('invalidates a Claude report only when sending an actual reverse tab from a writable client', async () => {
    const permissions = TestBed.inject(AgentPermissionsService);
    const session = startableSession();
    permissions.observe([{
      terminalId: session.id, agentType: 'claude', eventType: 'tool.started',
      detail: { runtime_revision: 3, permission_mode: 'bypassPermissions' }, eventKey: 'mode', createdAt: 1,
    }]);
    const readOnly = TestBed.inject(RemoteConnectionService).readOnly;
    readOnly.set(true);
    await service.write(session, '\x1b[Z');
    readOnly.set(false);
    await service.write(session, '\x1b[200~\x1b[Z\x1b[201~');
    await service.write({ ...session, agentType: 'codex' }, '\x1b[Z');
    expect(permissions.approvalState(session).source).toBe('reported');
    await service.write(session, '\x1b[Z');
    expect(permissions.approvalState(session).source).toBe('pending');
  });

  it('invalidates Grok mode shortcuts and waits for Grok rather than interpreting Claude output', async () => {
    const permissions = TestBed.inject(AgentPermissionsService);
    const session = { ...startableSession(), agentType: 'grok' as const, approvalLevel: 'full' as const };
    const report = (mode: string, at: number, revision = 3) => permissions.observe([{
      terminalId: session.id, agentType: 'grok', eventType: 'tool.started', eventKey: String(at),
      detail: { runtime_revision: revision, permission_mode: mode }, createdAt: at,
    }]);
    report('always-approve', 1);
    await service.write(session, '\x1b[200~\x0f\x1b[201~');
    expect(permissions.approvalState(session)).toMatchObject({ source: 'reported', mode: 'always-approve' });
    await service.write(session, '\x0f');
    report('auto', 2, 2);
    permissions.observeModeFooter(session, permissions.pendingModeSwitch(session)!, 'bypassPermissions');
    expect(permissions.approvalState(session)).toMatchObject({ source: 'pending', saved: 'full' });
    report('ask', 3);
    expect(permissions.status(session)?.badge).toBe('ASK');
    await service.write(session, '\x1b[Z');
    expect(permissions.status(session)?.badge).toBe('…');
    report('auto', 4);
    expect(permissions.approvalState(session)).toMatchObject({ source: 'reported', mode: 'auto' });
  });

  it('restores the last reported mode if Shift+Tab fails, unless a newer report arrived', async () => {
    const permissions = TestBed.inject(AgentPermissionsService);
    const session = startableSession();
    const report = (at: number, mode: string) => permissions.observe([{
      terminalId: session.id, agentType: 'claude', eventType: 'tool.started',
      detail: { runtime_revision: 3, permission_mode: mode }, eventKey: String(at), createdAt: at,
    }]);
    report(1, 'acceptEdits');
    commandHandler = async () => { throw new Error('offline'); };
    await expect(service.write(session, '\x1b[Z')).rejects.toThrow('offline');
    expect(permissions.approvalState(session).mode).toBe('acceptEdits');
    commandHandler = async () => {
      report(2, 'default');
      throw new Error('offline');
    };
    await expect(service.write(session, '\x1b[Z', { guardRuntimeRevision: true })).rejects.toThrow('offline');
    expect(permissions.approvalState(session).mode).toBe('default');
  });

  it('guards a short file reference against an intervening relaunch', async () => {
    commandHandler = vi.fn().mockResolvedValue(undefined);
    const session = startableSession();
    const data = '\x1b[200~@a.log \x1b[201~';
    await service.write(session, data, { guardRuntimeRevision: true });
    expect(commandHandler).toHaveBeenCalledExactlyOnceWith('write_terminal_bulk', {
      terminalId: session.id, runtimeRevision: 3, data,
    });
  });

  it('orders Enter behind a slow one-shot paste without delaying another terminal', async () => {
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const calls = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined);
    commandHandler = calls;
    const session = startableSession();
    const data = '\x1b[200~' + 'large🙂\n'.repeat(60_000) + '\x1b[201~';
    const paste = service.write(session, data);
    const enter = service.write(session, '\r');
    await service.write({ ...session, id: 'second' }, 'x');
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls).toHaveBeenNthCalledWith(1, 'write_terminal_bulk', { terminalId: session.id, runtimeRevision: 3, data });
    expect(calls).toHaveBeenNthCalledWith(2, 'write_terminal', { terminalId: 'second', data: 'x' });
    release();
    await Promise.all([paste, enter]);
    expect(calls).toHaveBeenNthCalledWith(3, 'write_terminal_bulk', { terminalId: session.id, runtimeRevision: 3, data: '\r' });
  });

  it('does not hold a new launch behind a paste on the previous PTY', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const calls = vi.fn().mockReturnValueOnce(blocked).mockResolvedValue(undefined);
    commandHandler = calls;
    const session = startableSession();
    const paste = service.write(session, 'x'.repeat(4096));
    const replacement = service.write({ ...session, runtimeRevision: 4 }, 'a');
    expect(calls).toHaveBeenLastCalledWith('write_terminal', { terminalId: session.id, data: 'a' });
    release();
    await Promise.all([paste, replacement]);
  });

  it('does not submit after a failed paste and accepts a subsequent independent retry', async () => {
    const calls = vi.fn().mockRejectedValueOnce(new Error('disconnected')).mockResolvedValue(undefined);
    commandHandler = calls;
    const session = startableSession();
    const results = await Promise.allSettled([service.write(session, 'p'.repeat(4096)), service.write(session, '\r')]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toHaveBeenCalledOnce();
    await service.write(session, 'a');
    expect(calls).toHaveBeenLastCalledWith('write_terminal', { terminalId: session.id, data: 'a' });
  });

  it('routes desktop Codex images to the attached PTY without shell quoting', async () => {
    commandHandler = vi.fn().mockResolvedValue('image-123.png');
    const session = { ...startableSession(), agentType: 'codex' as const };
    await expect(service.pasteImage(session, 3, 'iVBORw0KGgo=')).resolves.toBe('image-123.png');
    expect(commandHandler).toHaveBeenCalledExactlyOnceWith('paste_terminal_image', {
      terminalId: session.id, runtimeRevision: 3, imageBase64: 'iVBORw0KGgo=', shellArgument: false,
    });
  });

  it('only requests the host clipboard for a local Codex chat and its attached revision', async () => {
    const receipt = { name: 'image-123.png', png: 'iVBORw0KGgo=' };
    commandHandler = vi.fn().mockResolvedValue(receipt);
    const session = { ...startableSession(), agentType: 'codex' as const };
    await expect(service.pasteWindowsClipboardImage({ ...session, agentType: 'shell' }, 3)).rejects.toThrow();
    await expect(service.pasteWindowsClipboardImage({ ...session, accountLogin: true }, 3)).rejects.toThrow();
    await expect(service.pasteWindowsClipboardImage(session, 3)).resolves.toEqual(receipt);
    expect(commandHandler).toHaveBeenCalledExactlyOnceWith('paste_windows_clipboard_image', {
      terminalId: session.id, runtimeRevision: 3,
    });
  });

  it('reports whether the backend adopted a PTY that was already running', async () => {
    commandHandler = () => Promise.resolve({ attached: true, cols: 120, rows: 30 });

    await expect(service.start(startableSession(), 80, 24)).resolves.toEqual({
      attached: true,
      runtimeRevision: 3,
      cols: 120,
      rows: 30,
    });
  });

  /**
   * Joining a running terminal means drawing the grid the agent already draws for, which the
   * joining window rarely matches — a phone attaching to a terminal the desktop sized, say.
   */
  it('reports the grid the running terminal uses rather than the size requested', async () => {
    commandHandler = () => Promise.resolve({ attached: true, cols: 130, rows: 44 });

    const result = await service.start(startableSession(), 47, 20);

    expect(result.cols).toBe(130);
    expect(result.rows).toBe(44);
  });

  /** The PTY answers colour queries itself, so it has to be told the colours the terminal uses. */
  it('hands the terminal colours to the backend', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    commandHandler = (command, args) => {
      calls.push([command, args]);
      return Promise.resolve(undefined);
    };

    await service.setPalette('terminal-1', { foreground: '#d5dcda', background: '#070a09' });

    expect(calls).toEqual([
      [
        'set_terminal_palette',
        { terminalId: 'terminal-1', foreground: '#d5dcda', background: '#070a09' },
      ],
    ]);
  });

  /** A backend that reports no size leaves the caller with the one it asked for. */
  it('falls back to the requested size when the backend reports none', async () => {
    commandHandler = () => Promise.resolve({ attached: false });

    await expect(service.start(startableSession(), 80, 24)).resolves.toEqual({
      attached: false,
      runtimeRevision: 3,
      cols: 80,
      rows: 24,
    });
  });

  for (const actualRevision of [0, 4]) {
    it(`follows the actual PTY revision ${actualRevision} when a saved row is stale`, async () => {
      const writes: string[] = [];
      await service.connect('terminal-1', 3, (data) => writes.push(data));
      commandHandler = (command) =>
        Promise.resolve(
          command === 'create_terminal'
            ? { attached: true, runtimeRevision: actualRevision, cols: 48, rows: 20 }
            : { data: 'current screen', runtimeRevision: actualRevision, sequence: 2 },
        );
      const attached = await service.start(startableSession(), 120, 30);
      expect(attached.runtimeRevision).toBe(actualRevision);
      await service.replayInitial('terminal-1');
      emitOutput('typed on phone', 3, actualRevision);
      emitOutput('desktop input echo', 4, actualRevision);
      emitOutput('delayed old process', 100, 3);
      expect(writes).toEqual(['current screen', 'typed on phone', 'desktop input echo']);
    });
  }

  it('does not retarget a replacement view when an earlier attachment finishes late', async () => {
    let finishStart!: (value: unknown) => void;
    commandHandler = () =>
      new Promise((resolve) => {
        finishStart = resolve;
      });
    await service.connect('terminal-1', 3, () => undefined);
    const starting = service.start(startableSession(), 120, 30);
    const writes: string[] = [];
    await service.connect('terminal-1', 4, (data) => writes.push(data));
    finishStart({ attached: true, runtimeRevision: 0, cols: 48, rows: 20 });
    await starting;
    commandHandler = () =>
      Promise.resolve({ data: 'new process', runtimeRevision: 4, sequence: 1 });
    await service.replayInitial('terminal-1');
    emitOutput('fresh', 2, 4);
    expect(writes).toEqual(['new process', 'fresh']);
  });
});
