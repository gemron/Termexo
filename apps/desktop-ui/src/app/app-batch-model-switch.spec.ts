import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { batchTargets, type BatchRequest } from './core/models/batch-model-switch';
import { CLI_NATIVE_PROFILE_ID } from './core/models/launch-model-choice';
import { AgentService } from './core/services/agent.service';
import { AppStateService } from './core/services/app-state.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('batch model switching across workspaces', () => {
  let app: App;
  let state: AppStateService;
  let agents: AgentService;
  let gateway: TerminalGatewayService;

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
    gateway = TestBed.inject(TerminalGatewayService);
    vi.spyOn(gateway, 'close').mockResolvedValue(undefined);
    vi.spyOn(gateway, 'start').mockImplementation(async (terminal, cols, rows) => ({
      attached: false,
      runtimeRevision: terminal.runtimeRevision ?? 0,
      cols,
      rows,
    }));
    vi.spyOn(agents, 'prepareCodexLaunch').mockImplementation(async ({ model }) => ({
      command: 'codex --model ' + model,
      executablePath: 'codex',
    }));
    await state.createWorkspace('Demo', '/demo');
  });

  afterEach(() => vi.restoreAllMocks());

  function terminal(id: string) {
    return state
      .workspaces()
      .flatMap((workspace) => workspace.terminals)
      .find((t) => t.id === id)!;
  }

  function codex(id: string, model = 'first') {
    state.createTerminal({
      id,
      agentType: 'codex',
      profileId: CLI_NATIVE_PROFILE_ID,
      model,
      command: 'codex --model ' + model,
      accountProfileId: id + '-account',
      nativeSessionId: id + '-session',
    });
    state.updateTerminalStatus(id, 'IDLE');
    return terminal(id);
  }

  function codexRequest(): BatchRequest {
    return {
      agent: 'codex',
      profileId: CLI_NATIVE_PROFILE_ID,
      model: 'second',
      targets: batchTargets(state.workspaces()).filter((t) => t.terminal.agentType === 'codex'),
    };
  }

  it('restarts only changed Codex sessions under their own workspace, account and session', async () => {
    const background = state.activeWorkspace()!;
    const first = codex('background');
    const unchanged = codex('already-there', 'second');
    const foreground = (await state.createWorkspace('Other', '/other'))!;
    const second = codex('foreground');
    const claude = state.createTerminal({ agentType: 'claude', model: 'sonnet' })!;
    const shell = state.createTerminal({ agentType: 'shell' })!;
    const handoff = vi.spyOn(agents, 'prepareSessionContextHandoff');

    app['openBatchModelSwitch']('codex');
    expect(app['batchModelAgent']()).toBe('codex');
    await app['switchBatchModels'](codexRequest());

    expect(agents.prepareCodexLaunch).toHaveBeenCalledTimes(2);
    expect(handoff).not.toHaveBeenCalled();
    expect(gateway.close).toHaveBeenCalledTimes(2);
    expect(gateway.start).toHaveBeenCalledTimes(2);
    for (const [original, owner] of [
      [first, background],
      [second, foreground],
    ] as const) {
      expect(agents.prepareCodexLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          terminalId: original.id,
          workspaceId: owner.id,
          sessionId: original.nativeSessionId,
          accountProfileId: original.accountProfileId,
          profileId: CLI_NATIVE_PROFILE_ID,
          model: 'second',
        }),
      );
      expect(gateway.close).toHaveBeenCalledWith(original.id, true);
      const replacement = {
        id: original.id,
        model: 'second',
        runtimeRevision: 1,
        accountProfileId: original.accountProfileId,
        nativeSessionId: original.nativeSessionId,
      };
      expect(gateway.start).toHaveBeenCalledWith(
        expect.objectContaining(replacement),
        expect.any(Number),
        expect.any(Number),
        owner.id,
      );
      expect(terminal(original.id)).toMatchObject(replacement);
    }
    for (const other of [unchanged, claude, shell]) {
      expect(terminal(other.id)).toEqual(other);
    }
    expect(state.activeWorkspace()?.id).toBe(foreground.id);
    expect(state.activeTerminal()?.id).toBe(shell.id);
    expect(app['batchModelAgent']()).toBeNull();
    expect(app['batchFailures']().size).toBe(0);
  });

  it('keeps a failed preparation intact, continues, and clears the error on retry', async () => {
    const failed = codex('failed');
    const next = codex('next');
    vi.mocked(agents.prepareCodexLaunch).mockRejectedValueOnce(new Error('provider unavailable'));

    app['openBatchModelSwitch']('codex');
    await app['switchBatchModels'](codexRequest());

    expect(gateway.close).toHaveBeenCalledExactlyOnceWith(next.id, true);
    expect(gateway.start).toHaveBeenCalledTimes(1);
    expect(terminal(failed.id)).toEqual(failed);
    expect(terminal(next.id).model).toBe('second');
    expect(app['batchFailures']()).toEqual(new Map([[failed.id, 'provider unavailable']]));
    expect(app['batchProgress']()).toBeNull();
    expect(app['batchModelAgent']()).toBe('codex');

    await app['switchBatchModels'](codexRequest());

    expect(gateway.close).toHaveBeenCalledTimes(2);
    expect(gateway.close).toHaveBeenLastCalledWith(failed.id, true);
    expect(terminal(failed.id).model).toBe('second');
    expect(terminal(next.id).runtimeRevision).toBe(1);
    expect(app['batchFailures']().size).toBe(0);
    expect(app['batchModelAgent']()).toBeNull();
  });

  it('blocks both opening and a stale confirmation after the connection becomes read-only', async () => {
    const original = codex('remote');
    const request = codexRequest();
    app['remoteConnection'].readOnly.set(true);
    app['openBatchModelSwitch']('codex');
    expect(app['batchModelAgent']()).toBeNull();

    app['remoteConnection'].readOnly.set(false);
    app['openBatchModelSwitch']('codex');
    expect(app['batchModelAgent']()).toBe('codex');
    app['remoteConnection'].readOnly.set(true);
    await app['switchBatchModels'](request);

    expect(agents.prepareCodexLaunch).not.toHaveBeenCalled();
    expect(gateway.close).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    expect(terminal(original.id)).toEqual(original);
  });

  it('does not close a terminal that starts thinking during launch preparation', async () => {
    const original = codex('busy');
    vi.mocked(agents.prepareCodexLaunch).mockImplementationOnce(async () => {
      state.updateTerminalStatus(original.id, 'THINKING');
      return { command: 'codex --model second', executablePath: 'codex' };
    });

    app['openBatchModelSwitch']('codex');
    await app['switchBatchModels'](codexRequest());

    expect(gateway.close).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    expect(terminal(original.id)).toEqual({ ...original, status: 'THINKING' });
    expect(app['batchFailures']().has(original.id)).toBe(true);
  });

  it('restores the original model and account if the replacement PTY cannot start', async () => {
    const original = codex('rollback');
    vi.mocked(gateway.start).mockRejectedValueOnce(new Error('start failed'));

    app['openBatchModelSwitch']('codex');
    await app['switchBatchModels'](codexRequest());

    expect(gateway.start).toHaveBeenCalledTimes(2);
    expect(terminal(original.id)).toMatchObject({
      model: original.model,
      command: original.command,
      accountProfileId: original.accountProfileId,
      nativeSessionId: original.nativeSessionId,
      runtimeRevision: 2,
      status: 'IDLE',
    });
    expect(app['batchFailures']().get(original.id)).toContain('start failed');
  });

  it('does not send startup input to a different runtime adopted during a switch', async () => {
    const original = codex('adopted');
    vi.mocked(gateway.start).mockResolvedValueOnce({
      attached: true,
      runtimeRevision: 12,
      cols: 80,
      rows: 24,
    });
    const startup = vi.spyOn(app['agentStartup'], 'arm');
    app['openBatchModelSwitch']('codex');
    await app['switchBatchModels'](codexRequest());
    expect(gateway.close).toHaveBeenCalledTimes(1);
    expect(startup).not.toHaveBeenCalled();
    expect(app['batchFailures']().has(original.id)).toBe(true);
  });

  it.each(['opencode', 'antigravity', 'pi', 'grok', 'kimi'] as const)(
    'relaunches %s with its requested model and keeps the session',
    async (agent) => {
      const session = state.createTerminal({
        agentType: agent,
        model: 'first',
        nativeSessionId: 'native-session',
        accountProfileId: 'work',
      })!;
      state.updateTerminalStatus(session.id, 'IDLE');
      app['openBatchModelSwitch'](agent);
      await app['switchBatchModels']({
        agent,
        model: 'second',
        targets: batchTargets(state.workspaces()),
      });
      expect(terminal(session.id)).toMatchObject({
        model: 'second',
        status: 'IDLE',
        runtimeRevision: 1,
        nativeSessionId: 'native-session',
        accountProfileId: 'work',
        command: expect.stringContaining('second'),
      });
      expect(gateway.start).toHaveBeenCalledTimes(1);
    },
  );

  it('switches the Amp model on a new thread and hands off the previous context', async () => {
    const from = state.createTerminal({
      agentType: 'amp', model: 'high', nativeSessionId: 'T-original',
    })!;
    state.updateTerminalStatus(from.id, 'IDLE');
    const handoff = vi.spyOn(agents, 'prepareSessionContextHandoff').mockResolvedValue({
      documentPath: '/demo/context.md',
      messageCount: 2,
      hasTranscript: false,
      hasScrollback: true,
      prompt: 'Read the previous context',
    });
    const prepare = vi.spyOn(agents, 'prepareAmpLaunch');
    const startup = vi.spyOn(app['agentStartup'], 'arm');
    app['openBatchModelSwitch']('amp');
    await app['switchBatchModels']({
      agent: 'amp', model: 'vendor/model', targets: batchTargets(state.workspaces()),
    });
    expect(handoff).toHaveBeenCalledWith(expect.objectContaining({ nativeSessionId: 'T-original' }));
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
      terminalId: from.id, model: 'vendor/model', sessionId: undefined,
    }));
    expect(terminal(from.id).nativeSessionId).toBeUndefined();
    expect(terminal(from.id).command).toContain('--model');
    expect(startup).toHaveBeenCalledOnce();
  });

  it('hands off Claude context across providers without resuming a foreign session', async () => {
    const original = state.createTerminal({
      agentType: 'claude',
      profileId: CLI_NATIVE_PROFILE_ID,
      model: 'sonnet',
      nativeSessionId: 'claude-session',
      accountProfileId: 'work-account',
      mcpProfileId: 'tools',
    })!;
    state.updateTerminalStatus(original.id, 'IDLE');
    const profile = {
      id: 'other-provider',
      name: 'Other',
      provider: 'Custom',
      isDefault: false,
      hasCredential: true,
      claudeEnabled: true,
      claudeModel: 'other-model',
      claudeBaseUrl: 'https://example.test/claude',
      codexEnabled: false,
      codexModel: '',
    };
    vi.spyOn(agents, 'modelProfiles').mockReturnValue([profile]);
    const handoff = vi.spyOn(agents, 'prepareSessionContextHandoff').mockResolvedValue({
      documentPath: '/demo/context.md',
      messageCount: 2,
      hasTranscript: true,
      hasScrollback: false,
      prompt: 'Read the exported context',
    });
    const prepare = vi.spyOn(agents, 'prepareLaunch').mockResolvedValue({
      command: 'claude',
      executablePath: 'claude',
      initialPromptHandled: true,
    });

    app['openBatchModelSwitch']('claude');
    await app['switchBatchModels']({
      agent: 'claude',
      profileId: profile.id,
      model: profile.claudeModel,
      targets: batchTargets(state.workspaces()),
    });

    expect(handoff).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        reason: 'model_switch',
        sourceAgentType: 'claude',
        targetAgentType: 'claude',
        sourceTerminalId: original.id,
        nativeSessionId: original.nativeSessionId,
        sourceAccountProfileId: original.accountProfileId,
      }),
    );
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        terminalId: original.id,
        profileId: profile.id,
        accountProfileId: original.accountProfileId,
        mcpProfileId: original.mcpProfileId,
        sessionId: undefined,
        initialPrompt: 'Read the exported context',
      }),
    );
    expect(gateway.close).toHaveBeenCalledExactlyOnceWith(original.id, true);
    expect(gateway.start).toHaveBeenCalledTimes(1);
    expect(terminal(original.id)).toMatchObject({
      profileId: profile.id,
      model: profile.claudeModel,
      nativeSessionId: undefined,
      accountProfileId: original.accountProfileId,
      mcpProfileId: original.mcpProfileId,
    });
    expect(app['batchFailures']().size).toBe(0);
  });
});
