import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import type { BackgroundSessionResolution, ClaudeBackgroundSession } from './core/models/agent.models';
import { CLI_NATIVE_PROFILE_ID } from './core/models/launch-model-choice';
import type { TerminalSession } from './core/models/workspace.models';
import { AgentService } from './core/services/agent.service';
import { AppStateService } from './core/services/app-state.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { TerminalRestoreService } from './core/services/terminal-restore.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('desktop restore preparation', () => {
  let app: {
    prepareRestoredTerminal(terminal: TerminalSession): Promise<boolean>;
    backgroundSessions(): readonly ClaudeBackgroundSession[];
    resolveBackgroundSessions(value: BackgroundSessionResolution): void;
  };
  let state: AppStateService;
  let restore: TerminalRestoreService;
  let terminals: TerminalSession[];
  const agents = {
    sessions: signal([]), events: signal([]), modelProfiles: signal([]), accountProfiles: signal([]),
    providerQuotas: signal([]), refreshProviderQuotas: vi.fn(async () => undefined),
    inspectClaudeBackgroundSessions: vi.fn(), inspectClaudeBackgroundSession: vi.fn(),
    stopClaudeBackgroundSession: vi.fn(), prepareLaunch: vi.fn(),
  };
  const busy = (id: string) => ({ sessionId: id, shortId: id + '-cli', busy: true });

  beforeEach(async () => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize').mockResolvedValue(undefined);
    agents.prepareLaunch.mockResolvedValue({ command: 'claude' });
    agents.inspectClaudeBackgroundSession.mockResolvedValue(null);
    agents.inspectClaudeBackgroundSessions.mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: {
          save: vi.fn().mockResolvedValue(undefined), stageRestore: vi.fn(),
        } },
        { provide: AgentService, useValue: agents },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance as unknown as typeof app;
    state = TestBed.inject(AppStateService);
    restore = TestBed.inject(TerminalRestoreService);
    await state.createWorkspace('Demo', 'D:/demo');
    terminals = ['one', 'two', 'three'].map(name => state.createTerminal({
      agentType: 'claude', name, command: 'claude', profileId: CLI_NATIVE_PROFILE_ID,
      autoConfirm: name === 'one' || undefined,
      claudePermissionMode: name === 'two' ? 'acceptEdits' : undefined,
      nativeSessionId: name, workingDirectory: 'D:/demo', model: 'default',
    })!);
    restore.begin(terminals, t => app.prepareRestoredTerminal(t));
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'liveTerminals').mockResolvedValue(new Map());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('asks once about busy sessions, checks an idle one again at admission and launches only requested tabs', async () => {
    restore.setMode('batch');
    agents.inspectClaudeBackgroundSessions.mockResolvedValue([busy('one'), busy('two'), { ...busy('three'), busy: false }]);
    const first = app.prepareRestoredTerminal(terminals[0]);
    const second = app.prepareRestoredTerminal(terminals[1]);
    await vi.waitFor(() => expect(app.backgroundSessions()).toEqual([busy('one'), busy('two')]));
    expect(agents.inspectClaudeBackgroundSessions).toHaveBeenCalledExactlyOnceWith(['one', 'two', 'three']);
    expect(agents.prepareLaunch).not.toHaveBeenCalled();
    app.resolveBackgroundSessions('attach');
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(agents.prepareLaunch).toHaveBeenCalledTimes(2);
    expect(agents.prepareLaunch).toHaveBeenCalledWith(expect.objectContaining({ attachShortId: 'two-cli' }));
    for (const [request] of agents.prepareLaunch.mock.calls) {
      expect(request.autoConfirm).toBeUndefined();
      expect(request.claudePermissionMode).toBeUndefined();
      expect(request.skipPermissions).toBeUndefined();
    }
    expect(agents.stopClaudeBackgroundSession).not.toHaveBeenCalled();
    agents.inspectClaudeBackgroundSession.mockResolvedValue(busy('three'));
    const third = app.prepareRestoredTerminal(terminals[2]);
    await vi.waitFor(() => expect(app.backgroundSessions()).toEqual([busy('three')]));
    app.resolveBackgroundSessions('skip');
    await expect(third).resolves.toBe(false);
    expect(agents.stopClaudeBackgroundSession).not.toHaveBeenCalled();
    expect(agents.prepareLaunch).toHaveBeenCalledTimes(2);
  });

  it('avoids inspecting hidden tabs on demand and serializes overlapping decisions', async () => {
    restore.setMode('on-demand');
    agents.inspectClaudeBackgroundSession.mockImplementation(async (id: string) => busy(id));
    const first = app.prepareRestoredTerminal(terminals[0]);
    const second = app.prepareRestoredTerminal(terminals[1]);
    await vi.waitFor(() => expect(app.backgroundSessions()).toEqual([busy('one')]));
    app.resolveBackgroundSessions('skip');
    await expect(first).resolves.toBe(false);
    expect(app.backgroundSessions()).toEqual([busy('two')]);
    app.resolveBackgroundSessions('fork');
    await expect(second).resolves.toBe(true);
    expect(agents.prepareLaunch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ forkSession: true, claudePermissionMode: 'acceptEdits' }));
    expect(agents.inspectClaudeBackgroundSessions).not.toHaveBeenCalled();
    expect(agents.inspectClaudeBackgroundSession).toHaveBeenCalledTimes(2);
  });

  it('reuses legacy Auto when starting a new process for the same session', async () => {
    await expect(app.prepareRestoredTerminal(terminals[0])).resolves.toBe(true);
    expect(agents.prepareLaunch).toHaveBeenCalledWith(expect.objectContaining({ autoConfirm: true }));
  });

  it('adopts a terminal started by another client without launching another CLI', async () => {
    const terminal = terminals[2];
    vi.mocked(TestBed.inject(TerminalGatewayService).liveTerminals).mockResolvedValue(new Map([[terminal.id, 8]]));
    await expect(app.prepareRestoredTerminal(terminal)).resolves.toBe(true);
    expect(state.activeWorkspace()!.terminals.find(t => t.id === terminal.id)?.runtimeRevision).toBe(8);
    expect(agents.prepareLaunch).not.toHaveBeenCalled();
    expect(agents.inspectClaudeBackgroundSessions).not.toHaveBeenCalled();
  });
});
