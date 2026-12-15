import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import type { AgentEvent } from './core/models/agent.models';
import { AgentService } from './core/services/agent.service';
import { AppStateService } from './core/services/app-state.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('Amp CLI workbench integration', () => {
  let app: App;
  let state: AppStateService;
  let agents: AgentService;

  beforeEach(async () => {
    vi.spyOn(
      App.prototype as unknown as { initialize(): Promise<void> },
      'initialize',
    ).mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance;
    state = TestBed.inject(AppStateService);
    agents = TestBed.inject(AgentService);
    agents['setInstallation']({
      agentType: 'amp',
      healthy: true,
      installed: true,
      diagnostic: 'Amp CLI',
    });
    await state.createWorkspace('Demo', '/demo');
  });

  afterEach(() => vi.restoreAllMocks());

  function ready(id: string, thread: string, revision = 0): AgentEvent {
    return {
      eventKey: id + thread,
      agentType: 'amp',
      terminalId: id,
      nativeSessionId: thread,
      createdAt: Date.now() + 100,
      eventType: 'session.ready',
      detail: { runtime_revision: revision },
    };
  }

  it('opens Amp from the launcher and preserves a manually selected directory', async () => {
    await app['launchAgent']('amp');
    expect(app['ampLaunchOpen']()).toBe(true);
    app['selectedTerminalDirectory'].set('/demo/sub');
    await app['launchAmp']({ name: 'Amp review', model: 'high' });
    expect(app['ampLaunchOpen']()).toBe(false);
    expect(state.activeTerminal()).toMatchObject({
      name: 'Amp review',
      agentType: 'amp',
      workingDirectory: '/demo/sub',
      model: 'high',
      command: expect.stringContaining('--mode'),
    });
    expect(state.activeTerminal()?.accountProfileId).toBeUndefined();
  });

  it('restores each terminal by its own thread and never borrows the checkout’s latest thread', async () => {
    const first = state.createTerminal({ agentType: 'amp', nativeSessionId: 'T-first' })!;
    const second = state.createTerminal({ agentType: 'amp' })!;
    const blank = state.createTerminal({ agentType: 'amp' })!;
    vi.spyOn(agents, 'events').mockReturnValue([
      ready(second.id, 'T-second'),
      ready(blank.id, 'T-stale', 4),
      ready('unrelated', 'T-another'),
    ]);
    await app['refreshRestoredNativeModelLaunches']('amp');
    const command = (id: string) =>
      state.activeWorkspace()!.terminals.find((t) => t.id === id)?.command;
    expect(command(first.id)).toContain('T-first');
    expect(command(second.id)).toContain('T-second');
    expect(command(blank.id)).toBe('amp');
  });

  it('ignores late events from another launch while accepting a foreground thread change', () => {
    const terminal = state.createTerminal({ agentType: 'amp', nativeSessionId: 'T-one' })!;
    state.applyAgentEvent(ready(terminal.id, 'T-stale', 3));
    expect(state.activeTerminal()?.nativeSessionId).toBe('T-one');
    state.applyAgentEvent(ready(terminal.id, 'T-two'));
    expect(state.activeTerminal()?.nativeSessionId).toBe('T-two');
  });
});
