import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { TerminalPromptCapture } from './core/models/prompt-assets';
import { AppStateService } from './core/services/app-state.service';
import { PromptAssetService } from './core/services/prompt-asset.service';
import { RemoteConnectionService } from './core/services/remote-connection.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('prompt library delivery', () => {
  const write = vi.fn().mockResolvedValue(undefined);
  let app: App;
  let state: AppStateService;
  let assets: PromptAssetService;

  beforeEach(async () => {
    window.localStorage.clear();
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize')
      .mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance;
    state = TestBed.inject(AppStateService);
    assets = TestBed.inject(PromptAssetService);
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'write').mockImplementation(write);
    vi.spyOn(app as unknown as { settleTerminalInput(): Promise<void> }, 'settleTerminalInput')
      .mockResolvedValue(undefined);
    await state.createWorkspace('Console', '/app/console');
    state.createTerminal({ id: 'c', name: 'Review', agentType: 'codex' });
    state.updateTerminalStatus('c', 'IDLE');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    write.mockClear();
  });

  const key = (key: string, isComposing = false) => app['handleWindowKeydown'](
    new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true, isComposing }),
  );

  it('opens from Sessions, inserts multiline text without Enter and returns to the agent', async () => {
    key('H', true);
    expect(app['workspaceView']()).toBe('terminal');
    key('H');
    expect(app['workspaceView']()).toBe('sessions');
    key('P');
    expect(app['promptTarget']()?.name).toBe('Review');
    await app['fillLibraryPrompt']('first\nsecond');
    expect(write.mock.calls.map(([, data]) => data)).toEqual(['\x15', '\x1b[200~first\nsecond\x1b[201~']);
    expect(assets.hasDraft('c')).toBe(true);
    expect(app['promptLibraryOpen']()).toBeNull();
    expect(app['workspaceView']()).toBe('terminal');
  });

  it('keeps the old draft and allows a retry after a failed paste', async () => {
    await assets.setDraft(state.activeWorkspace()!, state.activeTerminal()!, 'in progress');
    app['openPromptLibrary']();
    expect(app['promptTargetHasDraft']()).toBe(true);
    write.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    await expect(app['fillLibraryPrompt']('replacement')).rejects.toThrow('offline');
    expect(assets.draftForTerminal('c')?.content).toBe('in progress');
    expect(app['promptLibraryOpen']()).toBeTruthy();
    await app['fillLibraryPrompt']('replacement');
    expect(write).toHaveBeenCalledTimes(6);
  });

  it('replaces both sides of the cursor after moving to the start of a draft', async () => {
    const input = new TerminalPromptCapture();
    for (const data of ['oldtail', '\x1b[H']) {
      input.consume(data);
      app['handleTerminalInput']({ terminalId: 'c', data });
    }
    app['openPromptLibrary']();
    await app['fillLibraryPrompt']('new');
    for (const [, data] of write.mock.calls) expect(input.consume(data).submitted).toEqual([]);
    expect(input.draft).toBe('new');
  });

  it.each(['read only', 'changed terminal', 'exit', 'restart'])(
    'aborts between clearing and pasting after a change to %s',
    async (change) => {
      app['openPromptLibrary']();
      write.mockImplementationOnce(async () => {
        if (change === 'read only') TestBed.inject(RemoteConnectionService).readOnly.set(true);
        if (change === 'changed terminal') state.createTerminal({ id: 'd', agentType: 'claude' });
        if (change === 'exit') state.markTerminalExited('c', 'COMPLETED');
        if (change === 'restart') state.adoptTerminalRuntime('c', 1);
      });
      await expect(app['fillLibraryPrompt']('never paste')).rejects.toThrow();
      expect(write).toHaveBeenCalledTimes(1);
      expect(assets.hasDraft('c')).toBe(false);
      expect(app['promptLibraryOpen']()).toBeTruthy();
    },
  );

  it('allows saving to a workspace but never pastes into a login or shell terminal', async () => {
    for (const agentType of ['shell', 'claude'] as const) {
      state.createTerminal({ id: agentType, agentType, accountLogin: agentType === 'claude' });
      state.updateTerminalStatus(agentType, 'IDLE');
      key('p');
      expect(app['promptTarget']()).toBeNull();
      await expect(app['fillLibraryPrompt']('never paste')).rejects.toThrow();
      await app['saveLibraryFavorite']('New prompt ' + agentType);
      app['closePromptLibrary']();
    }
    expect(assets.assets()).toHaveLength(2);
    expect(write).not.toHaveBeenCalled();
  });
});
