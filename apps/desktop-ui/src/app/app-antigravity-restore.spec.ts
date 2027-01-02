import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { AGENT_STARTUP_QUIET_MS } from './core/models/agent-startup';
import type { AgentEvent, AgentSession, AntigravityLaunchRequest } from './core/models/agent.models';
import type { ApprovalLevel } from './core/models/approval.models';
import type { HandoffProgress } from './core/models/handoff-progress';
import { TERMINAL_INPUT_SETTLE_MS, TERMINAL_PASTE_SETTLE_MS, terminalPromptWrites } from './core/models/terminal-input';
import { ANTIGRAVITY_DEFAULT_MODEL, type TerminalSession } from './core/models/workspace.models';
import { AgentStartupService } from './core/services/agent-startup.service';
import { AgentPermissionsService } from './core/services/agent-permissions.service';
import { AgentService } from './core/services/agent.service';
import { AppStateService } from './core/services/app-state.service';
import { CodexUpdateService } from './core/services/codex-update.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { WorkspaceRepository } from './core/services/workspace.repository';
import type { ResumeSessionValue } from './dialogs/session-center-dialog';

describe('Antigravity session restore and resume', () => {
  let app: {
    applyAgentEvent(event: AgentEvent): void;
    terminalTabTitle(terminal: TerminalSession): string;
    refreshRestoredNativeModelLaunches(agentType: 'grok' | 'pi' | 'antigravity'): Promise<void>;
    resumeAgent(value: ResumeSessionValue): Promise<boolean>;
    switchTerminalTuning(request: { terminalId: string; effort?: string; fastMode?: boolean }): Promise<void>;
    switchTerminalApprovalLevel(request: { terminalId: string; level: ApprovalLevel }): Promise<void>;
    openTerminalHandoff(terminalId: string): void;
    confirmTerminalHandoff(value: ResumeSessionValue): Promise<void>;
    handleTerminalOutput(event: { terminalId: string; data: string }): void;
    terminalHandoffError(): string | null;
    terminalHandoffProgress(): HandoffProgress | null;
    centerHandoffProgress(): HandoffProgress | null;
    terminalHandoff(): { session: ResumeSessionValue['session'] } | null;
  };
  let state: AppStateService;
  let prepareAntigravityLaunch: ReturnType<typeof vi.fn>;
  let prepareCodexLaunch: ReturnType<typeof vi.fn>;
  let prepareSessionContextHandoff: ReturnType<typeof vi.fn>;
  let sessions: ReturnType<typeof signal<AgentSession[]>>;
  let events: ReturnType<typeof signal<AgentEvent[]>>;

  beforeEach(async () => {
    vi.spyOn(
      App.prototype as unknown as { initialize(): Promise<void> },
      'initialize',
    ).mockResolvedValue(undefined);
    sessions = signal<AgentSession[]>([]);
    events = signal<AgentEvent[]>([]);
    prepareAntigravityLaunch = vi.fn(async (request: AntigravityLaunchRequest) => ({
      command: request.sessionId
        ? `agy --conversation '${request.sessionId}'`
        : request.continueLast
          ? 'agy --continue'
          : 'agy',
      executablePath: 'agy',
    }));
    prepareCodexLaunch = vi.fn().mockResolvedValue({ command: 'codex', executablePath: 'codex' });
    prepareSessionContextHandoff = vi.fn().mockResolvedValue({
      documentPath: 'handoff.md',
      messageCount: 3,
      hasTranscript: true,
      hasScrollback: true,
      prompt: 'Continue from the exported context.',
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
        {
          provide: AgentService,
          useValue: {
            sessions: sessions.asReadonly(),
            events: events.asReadonly(),
            providerQuotas: signal([]).asReadonly(),
            refreshProviderQuotas: vi.fn().mockResolvedValue(undefined),
            modelProfiles: signal([]).asReadonly(),
            accountProfiles: signal([]).asReadonly(),
            prepareAntigravityLaunch,
            listAntigravityModels: vi.fn().mockResolvedValue([]),
            prepareLaunch: vi.fn().mockResolvedValue({
              command: 'claude --permission-mode acceptEdits --resume saved', executablePath: 'claude',
            }),
            prepareCodexLaunch,
            detectCodex: vi.fn().mockResolvedValue(undefined),
            prepareSessionContextHandoff,
          },
        },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance as unknown as typeof app;
    state = TestBed.inject(AppStateService);
    await state.createWorkspace('Termexo', 'D:\\devlop\\Termexo');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('automatically resumes a restored Antigravity terminal by its saved conversation id', async () => {
    const workspace = state.activeWorkspace()!;
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY',
      command: 'agy',
      model: ANTIGRAVITY_DEFAULT_MODEL,
      nativeSessionId: 'conv-saved-1',
      workingDirectory: 'D:\\devlop\\Termexo',
      autoConfirm: true,
    })!;

    await app.refreshRestoredNativeModelLaunches('antigravity');

    expect(prepareAntigravityLaunch).toHaveBeenCalledExactlyOnceWith({
      terminalId: terminal.id,
      workspaceId: workspace.id,
      workingDirectory: 'D:\\devlop\\Termexo',
      sessionId: 'conv-saved-1',
      continueLast: false,
      model: undefined,
      autoConfirm: true,
    });
    const updated = state.activeWorkspace()!.terminals.find((item) => item.id === terminal.id)!;
    expect(updated.command).toBe("agy --conversation 'conv-saved-1'");
    expect(updated.nativeSessionId).toBe('conv-saved-1');
  });

  it('recovers the latest Antigravity conversation id from synced events and preserves explicit model', async () => {
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY Explicit',
      command: 'agy',
      model: 'gemini-3.8-flash-high',
      workingDirectory: 'D:\\devlop\\Termexo',
    })!;
    events.set([
      {
        eventKey: 'evt-1',
        agentType: 'antigravity',
        nativeSessionId: 'conv-from-event',
        terminalId: terminal.id,
        eventType: 'task.completed',
        detail: {},
        createdAt: Date.now(),
      },
    ]);

    await app.refreshRestoredNativeModelLaunches('antigravity');

    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: terminal.id,
        sessionId: 'conv-from-event',
        continueLast: false,
        model: 'gemini-3.8-flash-high',
      }),
    );
    const updated = state.activeWorkspace()!.terminals.find((item) => item.id === terminal.id)!;
    expect(updated.nativeSessionId).toBe('conv-from-event');
  });

  it('falls back to --continue when a restored Antigravity terminal has no recorded conversation id', async () => {
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY No Id',
      command: 'agy',
      model: ANTIGRAVITY_DEFAULT_MODEL,
      workingDirectory: 'D:\\devlop\\Termexo',
    })!;

    await app.refreshRestoredNativeModelLaunches('antigravity');

    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: terminal.id,
        sessionId: undefined,
        continueLast: true,
        model: undefined,
      }),
    );
    const updated = state.activeWorkspace()!.terminals.find((item) => item.id === terminal.id)!;
    expect(updated.command).toBe('agy --continue');
  });

  it('skips adopted Antigravity terminals that are still running', async () => {
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY Live',
      command: 'agy',
      model: ANTIGRAVITY_DEFAULT_MODEL,
      nativeSessionId: 'conv-live',
    })!;
    vi.spyOn(state, 'isAdoptedTerminal').mockImplementation((id) => id === terminal.id);

    await app.refreshRestoredNativeModelLaunches('antigravity');

    expect(prepareAntigravityLaunch).not.toHaveBeenCalled();
  });

  it('resumes a historical Antigravity session via prepareAntigravityLaunch', async () => {
    await app.resumeAgent({
      session: {
        id: 'conv-history',
        agentType: 'antigravity',
        nativeSessionId: 'conv-history',
        projectPath: 'D:\\devlop\\Termexo',
        title: 'Resume AGY',
        status: 'HISTORICAL',
        messageCount: 3,
        transcriptPath: 'transcript.jsonl',
        createdAt: 1_700_000_000_000,
        lastUsedAt: 1_700_000_100_000,
      },
      autoConfirm: true,
    });

    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        workingDirectory: 'D:\\devlop\\Termexo',
        sessionId: 'conv-history',
        approvalLevel: 'full',
      }),
    );
    const created = state.activeWorkspace()!.terminals.at(-1)!;
    expect(created.agentType).toBe('antigravity');
    expect(created.nativeSessionId).toBe('conv-history');
    expect(created.model).toBe(ANTIGRAVITY_DEFAULT_MODEL);
    expect(created.command).toBe("agy --conversation 'conv-history'");
  });

  describe('cross-Agent prompt delivery', () => {
    const prompt = '请阅读 handoff.md。\r\n' + '最近的会话摘录。'.repeat(120) + '\n接手当前进度并等待下一步指令。';

    async function handoff(
      route: 'terminal' | 'history', targetAgentType: 'codex' | 'antigravity' = 'codex', upgrade = false,
    ) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const startup = TestBed.inject(AgentStartupService);
      const write = vi.spyOn(TestBed.inject(TerminalGatewayService), 'write').mockResolvedValue(undefined);
      prepareSessionContextHandoff.mockResolvedValue({ prompt, hasTranscript: true, documentPath: 'handoff.md' });
      const agentType = targetAgentType === 'codex' ? 'antigravity' : 'codex';
      const nativeSessionId = 'source-conversation';
      if (route === 'terminal') {
        const source = state.createTerminal({ agentType, name: 'Source', nativeSessionId })!;
        app.openTerminalHandoff(source.id);
        await app.confirmTerminalHandoff({ session: app.terminalHandoff()!.session, targetAgentType });
        expect(state.activeWorkspace()!.terminals[0].id).toBe(source.id);
      } else {
        await app.resumeAgent({
          session: {
            id: 'history', agentType, nativeSessionId, projectPath: 'D:\\devlop\\Termexo',
            title: 'History', status: 'HISTORICAL', messageCount: 3, transcriptPath: 'transcript.jsonl',
            createdAt: 1_700_000_000_000, lastUsedAt: 1_700_000_100_000,
          },
          targetAgentType,
        });
      }
      expect(prepareSessionContextHandoff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sourceAgentType: agentType, nativeSessionId, targetAgentType,
        reason: route === 'terminal' ? 'terminal_handoff' : 'cross_agent',
      }));
      const terminal = state.activeWorkspace()!.terminals.at(-1)!;
      expect(terminal.agentType).toBe(targetAgentType);
      expect(terminal.nativeSessionId).toBeUndefined();
      const launch = targetAgentType === 'codex' ? prepareCodexLaunch : prepareAntigravityLaunch;
      expect(launch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: undefined, initialPrompt: prompt }));
      const terminalId = terminal.id;
      const output = (data: string) => app.handleTerminalOutput({ terminalId, data });
      expect(write).not.toHaveBeenCalled();
      state.updateTerminalStatus(terminalId, 'IDLE');
      startup.markRuntimeStarted(terminalId);
      if (upgrade) {
        const gateway = TestBed.inject(TerminalGatewayService);
        const updates = TestBed.inject(CodexUpdateService);
        const workspaceId = state.activeWorkspace()!.id;
        vi.spyOn(gateway, 'finishCodexUpdate').mockResolvedValue(true);
        const start = vi.spyOn(gateway, 'start').mockImplementation(async (next, cols, rows) => ({
          runtimeRevision: next.runtimeRevision!, cols, rows, attached: false,
        }));
        await updates.handle(terminal, workspaceId, 'installing', 93, 31);
        await vi.advanceTimersByTimeAsync(75_000);
        expect(write).not.toHaveBeenCalled();
        const finished = updates.handle(terminal, workspaceId, 'restarting', 93, 31);
        await vi.advanceTimersByTimeAsync(100);
        await finished;
        expect(start).toHaveBeenCalledOnce();
        expect(start.mock.calls[0][0].runtimeRevision).toBe((terminal.runtimeRevision ?? 0) + 1);
        expect(write).not.toHaveBeenCalled();
      }
      output('? for shortcuts');
      await vi.advanceTimersByTimeAsync(AGENT_STARTUP_QUIET_MS + TERMINAL_INPUT_SETTLE_MS);
      return { terminalId, output, startup, write, writes: () => write.mock.calls.map(([, data]) => data) };
    }

    it.each(['terminal', 'history'] as const)('submits a delayed Codex paste only to the new terminal via %s', async (route) => {
      const { terminalId, output, write, writes, startup } = await handoff(route);
      expect(startup.handoffProgress(terminalId)?.stage).toBe('sending');
      expect(app.centerHandoffProgress()).toBeNull();
      expect(app.terminalHandoffProgress()).toBeNull();
      const message = prompt.replace(/\r?\n/g, ' ');
      await vi.advanceTimersByTimeAsync(1_600);
      expect(writes()).toEqual(terminalPromptWrites(message, false));
      output(route === 'terminal' ? '[Pasted Content 1004 chars]' : message.slice(-20));
      await vi.advanceTimersByTimeAsync(TERMINAL_INPUT_SETTLE_MS);
      expect(writes()).toEqual(terminalPromptWrites(message, true));
      expect(write.mock.calls.every(([target]) => target.id === terminalId)).toBe(true);
      expect(state.activeWorkspace()!.terminals.at(-1)!.status).toBe('THINKING');
      expect(startup.handoffProgress(terminalId)).toBeNull();
      await vi.advanceTimersByTimeAsync(40_000);
      expect(write).toHaveBeenCalledTimes(3);
    });

    it('delivers a queued handoff to the upgraded Codex runtime only once', async () => {
      const { output, writes, write } = await handoff('terminal', 'codex', true);
      const message = prompt.replace(/\r?\n/g, ' ');
      await vi.advanceTimersByTimeAsync(1_600);
      expect(writes()).toEqual(terminalPromptWrites(message, false));
      output('[Pasted Content 1004 chars]');
      await vi.advanceTimersByTimeAsync(65_000);
      expect(writes()).toEqual(terminalPromptWrites(message, true));
      const current = state.activeWorkspace()!.terminals.at(-1)!;
      expect(write.mock.calls.every(([target]) => target.runtimeRevision === current.runtimeRevision)).toBe(true);
    });

    it('passes a native handoff through an upgrade without an extra paste or saved prompt', async () => {
      prepareCodexLaunch.mockResolvedValue({ command: 'codex once', baseCommand: 'codex', initialPromptHandled: true });
      const { write } = await handoff('history', 'codex', true);
      expect(prepareCodexLaunch).toHaveBeenLastCalledWith(expect.objectContaining({ initialPrompt: prompt }));
      expect(state.activeWorkspace()!.terminals.at(-1)!.command).toBe('codex');
      expect(write).not.toHaveBeenCalled();
    });

    it('never pastes or sends another Enter when the launch already includes the context', async () => {
      prepareCodexLaunch.mockResolvedValue({ command: 'codex once', baseCommand: 'codex', initialPromptHandled: true });
      const { write } = await handoff('history');
      await vi.advanceTimersByTimeAsync(40_000);
      expect(write).not.toHaveBeenCalled();
      expect(state.activeWorkspace()!.terminals.at(-1)!.command).toBe('codex');
    });

    it('keeps the original multiline handoff when switching from Codex to Antigravity', async () => {
      const { writes } = await handoff('terminal', 'antigravity');
      await vi.advanceTimersByTimeAsync(TERMINAL_PASTE_SETTLE_MS);
      expect(writes()).toEqual(terminalPromptWrites(prompt, true));
    });

    it('does not submit into a replacement runtime or mark it as thinking', async () => {
      const { terminalId, writes } = await handoff('terminal');
      state.adoptTerminalRuntime(terminalId, 42);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(writes()).toHaveLength(2);
      expect(state.activeWorkspace()!.terminals.at(-1)!.status).not.toBe('THINKING');
    });

    it('does not finish an obsolete handoff after the same terminal is rearmed', async () => {
      const { terminalId, startup, writes } = await handoff('history');
      const next = { submit: vi.fn(), confirm: vi.fn(), onFailed: vi.fn() };
      startup.arm(terminalId, next);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(writes()).toHaveLength(2);
      expect(startup.awaitingTerminalIds()).toEqual([terminalId]);
      expect(next.onFailed).not.toHaveBeenCalled();
      expect(state.activeWorkspace()!.terminals.at(-1)!.status).not.toBe('THINKING');
    });
  });

  it('keeps one clock through slow preparation, launch and terminal startup', async () => {
    const source = state.createTerminal({ agentType: 'antigravity', name: 'Source' })!;
    app.openTerminalHandoff(source.id);
    const value: ResumeSessionValue = { session: app.terminalHandoff()!.session, targetAgentType: 'codex' };
    let finishRead!: () => void;
    let finishLaunch!: () => void;
    const read = new Promise<void>((resolve) => (finishRead = resolve));
    const launch = new Promise<void>((resolve) => (finishLaunch = resolve));
    prepareSessionContextHandoff.mockImplementationOnce(async () => {
      await read;
      return { prompt: 'Handoff', hasTranscript: true };
    });
    prepareCodexLaunch.mockImplementationOnce(async () => {
      await launch;
      return { command: 'codex once', baseCommand: 'codex', initialPromptHandled: true };
    });

    const pending = app.confirmTerminalHandoff(value);
    const startedAt = app.terminalHandoffProgress()!.startedAt;
    expect(app.terminalHandoffProgress()).toEqual({ stage: 'context', startedAt });
    expect(app.centerHandoffProgress()).toBeNull();
    await app.confirmTerminalHandoff(value);
    expect(prepareSessionContextHandoff).toHaveBeenCalledOnce();
    finishRead();
    await vi.waitFor(() => expect(app.terminalHandoffProgress()).toEqual({
      stage: 'launch', target: 'Codex CLI', startedAt,
    }));
    finishLaunch();
    await pending;

    const startup = TestBed.inject(AgentStartupService);
    const target = state.activeWorkspace()!.terminals.at(-1)!;
    expect(app.terminalHandoffProgress()).toBeNull();
    expect(startup.handoffProgress(source.id)).toBeNull();
    expect(startup.handoffProgress(target.id)).toEqual({ stage: 'waiting', target: 'Codex CLI', startedAt });
    startup.cancel(target.id);
    expect(startup.handoffProgress(target.id)).toBeNull();
  });

  it('keeps a failed handoff open, redacts credentials and creates just one terminal on retry', async () => {
    const source = state.createTerminal({ agentType: 'antigravity', name: 'AGY Live' })!;
    app.openTerminalHandoff(source.id);
    const session = app.terminalHandoff()!.session;
    const value: ResumeSessionValue = { session, targetAgentType: 'codex' };
    prepareCodexLaunch.mockRejectedValueOnce(new Error('Offline, api_key=example_secret'));
    await app.confirmTerminalHandoff(value);
    expect(app.terminalHandoffError()).toBe('Offline, api_key=[REDACTED]');
    expect(app.terminalHandoffProgress()).toBeNull();
    expect(app.terminalHandoff()?.session).toBe(session);
    expect(state.activeWorkspace()!.terminals.map(t => t.id)).toEqual([source.id]);

    await app.confirmTerminalHandoff(value);
    expect(app.terminalHandoffError()).toBeNull();
    expect(app.terminalHandoff()).toBeNull();
    expect(state.activeWorkspace()!.terminals.map(t => t.agentType)).toEqual(['antigravity', 'codex']);
  });

  it.each(['codex', 'antigravity'] as const)(
    'hands a live Antigravity terminal to %s without reusing its native session',
    async (targetAgentType) => {
      const source = state.createTerminal({
        agentType: 'antigravity',
        name: 'AGY Live',
        nativeSessionId: 'conv-live-handoff',
        workingDirectory: 'D:\\devlop\\Termexo-worktree',
      })!;

      await app.resumeAgent({
        session: { terminalId: source.id, agentType: 'antigravity', title: source.name },
        targetAgentType,
      });

      expect(prepareSessionContextHandoff).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sourceTerminalId: source.id,
          nativeSessionId: 'conv-live-handoff',
          targetAgentType,
          reason: 'terminal_handoff',
          projectPath: source.workingDirectory,
        }),
      );
      const prepareLaunch = targetAgentType === 'codex' ? prepareCodexLaunch : prepareAntigravityLaunch;
      expect(prepareLaunch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId: undefined, initialPrompt: 'Continue from the exported context.' }),
      );
      const terminals = state.activeWorkspace()!.terminals;
      expect(terminals).toContainEqual(expect.objectContaining({ id: source.id }));
      expect(terminals.at(-1)).toEqual(expect.objectContaining({
        agentType: targetAgentType,
        workingDirectory: source.workingDirectory,
        nativeSessionId: undefined,
      }));
    },
  );

  it('applies full to an unconfigured old session and preserves its original effort', async () => {
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'antigravity', command: "agy --effort 'high'", nativeSessionId: 'saved', autoConfirm: false,
    })!;
    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'full' });
    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'saved', approvalLevel: 'full', effort: 'high',
    }));
    expect(state.activeTerminal()?.approvalLevel).toBe('full');
  });

  it('keeps an unidentified or busy conversation open', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    for (const nativeSessionId of [undefined, 'busy']) {
      const terminal = state.createTerminal({
        agentType: 'antigravity', command: 'agy --continue', nativeSessionId, approvalLevel: 'auto',
      })!;
      state.updateTerminalStatus(terminal.id, nativeSessionId ? 'RUNNING' : 'IDLE');
      await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'manual' });
    }
    expect(close).not.toHaveBeenCalled();
    expect(prepareAntigravityLaunch).not.toHaveBeenCalled();
  });

  it('rechecks for new work before closing the original process', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'antigravity', nativeSessionId: 'live', approvalLevel: 'manual',
    })!;
    prepareAntigravityLaunch.mockImplementationOnce(async () => {
      state.updateTerminalStatus(terminal.id, 'THINKING');
      return { command: 'agy', executablePath: 'agy' };
    });
    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'auto' });
    expect(close).not.toHaveBeenCalled();
    expect(state.activeTerminal()?.approvalLevel).toBe('manual');
  });

  it('reapplies the saved Claude level after a native change, without touching a matching session', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'claude', nativeSessionId: 'saved', approvalLevel: 'full',
      command: 'claude --dangerously-skip-permissions --resume saved',
    })!;
    const report = (mode: string, at: number) => TestBed.inject(AgentPermissionsService).observe([{
      terminalId: terminal.id, agentType: 'claude', eventType: 'agent.thinking', eventKey: String(at),
      createdAt: at, detail: { permission_mode: mode, runtime_revision: terminal.runtimeRevision ?? 0 },
    }]);
    const request = { terminalId: terminal.id, level: 'full' as const };
    report('bypassPermissions', 1);
    await app.switchTerminalApprovalLevel(request);
    expect(close).not.toHaveBeenCalled();
    const prepare = vi.mocked(TestBed.inject(AgentService).prepareLaunch);
    prepare.mockResolvedValueOnce({ command: terminal.command!, executablePath: 'claude' });
    report('auto', 2);
    await app.switchTerminalApprovalLevel(request);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 'saved', approvalLevel: 'full', terminalId: terminal.id,
    }));
    expect(close).toHaveBeenCalledExactlyOnceWith(terminal.id, true);
    expect(state.activeTerminal()?.nativeSessionId).toBe('saved');
    expect(TestBed.inject(AgentPermissionsService).approvalState(state.activeTerminal()!).source).toBe('launch');
  });

  it('keeps the original PTY if a same-level Codex reapply cannot prepare the saved session', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', nativeSessionId: 'missing', approvalLevel: 'auto',
    })!;
    prepareCodexLaunch.mockRejectedValueOnce(new Error('No saved session found'));
    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'auto' });
    expect(prepareCodexLaunch).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'missing', requireSession: true, approvalLevel: 'auto',
    }));
    expect(close).not.toHaveBeenCalled();
    expect(state.activeTerminal()?.approvalLevel).toBe('auto');
  });

  it.each(['native', 'acceptEdits', 'auto'] as const)('retains Claude context and effort when switching to %s', async level => {
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'claude', model: 'glm-5.2', nativeSessionId: 'saved', profileId: 'glm',
      effort: 'high', context1m: false, mcpProfileId: 'active', approvalLevel: 'manual',
    })!;
    const prepare = vi.mocked(TestBed.inject(AgentService).prepareLaunch);
    const command = level === 'native' ? 'claude --resume saved' : 'claude --permission-mode ' + level + ' --resume saved';
    prepare.mockResolvedValueOnce({ command, executablePath: 'claude' });
    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level });
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'saved', effort: 'high', context1m: false, approvalLevel: level,
      mcpProfileId: 'active', model: 'glm-5.2',
    }));
    expect(state.activeTerminal()).toMatchObject({ approvalLevel: level, nativeSessionId: 'saved', command });
  });

  it('applies toolbar effort to the model selected inside Codex, even when returning to launch effort', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', model: 'gpt-6.3-astra', nativeSessionId: 'saved',
      effort: 'high', approvalLevel: 'manual',
    })!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    app.applyAgentEvent({
      terminalId: terminal.id, nativeSessionId: 'saved', agentType: 'codex', createdAt: Date.now(),
      eventKey: 'changed', eventType: 'session.ready',
      detail: { runtime_revision: terminal.runtimeRevision ?? 0, model: 'gpt-6.2-sol', reasoning_effort: 'low' },
    });
    expect(app.terminalTabTitle(terminal)).toContain('gpt-6.2-sol · low');
    await app.switchTerminalTuning({ terminalId: terminal.id, effort: 'low' });
    expect(close).not.toHaveBeenCalled();
    expect(prepareCodexLaunch).not.toHaveBeenCalled();
    expect(state.activeTerminal()).toMatchObject({ model: 'gpt-6.3-astra', effort: 'high' });
    await app.switchTerminalTuning({ terminalId: terminal.id, effort: 'high' });
    expect(prepareCodexLaunch).toHaveBeenCalledWith(expect.objectContaining({
      model: 'gpt-6.2-sol', reasoningEffort: 'high', sessionId: 'saved', approvalLevel: 'manual',
    }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(state.activeTerminal()).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' });
  });

  it('keeps the current session open if its CLI changed models during preparation', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', model: 'gpt-6.3-astra', nativeSessionId: 'saved', effort: 'high',
    })!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    prepareCodexLaunch.mockImplementationOnce(async () => {
      app.applyAgentEvent({
        terminalId: terminal.id, nativeSessionId: 'saved', agentType: 'codex', createdAt: Date.now(),
        eventKey: 'changed', eventType: 'session.ready',
        detail: { runtime_revision: terminal.runtimeRevision ?? 0, model: 'gpt-6.2-sol' },
      });
      return { command: 'codex', executablePath: 'codex' };
    });
    await app.switchTerminalTuning({ terminalId: terminal.id, effort: 'medium' });
    expect(prepareCodexLaunch).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('maps an Antigravity display name to the requested effort without falling back to the old model', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'antigravity', model: 'old', nativeSessionId: 'saved', effort: 'medium',
    })!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    app.applyAgentEvent({
      terminalId: terminal.id, nativeSessionId: 'saved', agentType: 'antigravity', createdAt: Date.now(),
      eventKey: 'new-model', eventType: 'session.ready', detail: { model: 'Gemini Neon (High)' },
    });
    const change = { terminalId: terminal.id, effort: 'low' };
    await app.switchTerminalTuning(change);
    expect(close).not.toHaveBeenCalled();
    expect(prepareAntigravityLaunch).not.toHaveBeenCalled();
    vi.mocked(TestBed.inject(AgentService).listAntigravityModels).mockResolvedValue([
      { slug: 'neon-high', displayName: 'Gemini Neon (High)' },
      { slug: 'neon-low', displayName: 'Gemini Neon (Low)' },
    ]);
    await app.switchTerminalTuning(change);
    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(expect.objectContaining({
      model: 'neon-low', effort: 'low', sessionId: 'saved',
    }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(state.activeTerminal()).toMatchObject({ model: 'neon-low', effort: 'low' });
  });

  it('resumes only the chosen Codex session and preserves approvals when changing speed', async () => {
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', model: 'gpt-6.3-astra', nativeSessionId: 'saved',
      effort: 'high', fastMode: true, mcpProfileIds: ['mcp-task'], approvalLevel: 'manual',
    })!;
    const change = { terminalId: terminal.id, effort: 'xhigh', fastMode: false };
    await app.switchTerminalTuning(change);
    expect(prepareCodexLaunch).not.toHaveBeenCalled();
    state.updateTerminalStatus(terminal.id, 'IDLE');
    await app.switchTerminalTuning(change);
    expect(prepareCodexLaunch).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'saved', requireSession: true, reasoningEffort: 'xhigh', fastMode: false,
      approvalLevel: 'manual', mcpProfileIds: ['mcp-task'], model: 'gpt-6.3-astra',
    }));
    expect(state.activeTerminal()).toMatchObject({
      approvalLevel: 'manual', nativeSessionId: 'saved', effort: 'xhigh', fastMode: false,
    });
  });

  it('never closes a session without a resume ID to change the effort', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({ agentType: 'codex', effort: 'medium' })!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    await app.switchTerminalTuning({ terminalId: terminal.id, effort: 'high' });
    expect(close).not.toHaveBeenCalled();
    expect(prepareCodexLaunch).not.toHaveBeenCalled();
  });

  it('requires the original Codex transcript and preserves launch settings', async () => {
    vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', model: 'custom-model', nativeSessionId: 'saved',
      effort: 'xhigh', mcpProfileIds: ['mcp-task'], approvalLevel: 'manual',
    })!;
    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'auto' });
    expect(prepareCodexLaunch).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'saved', requireSession: true, reasoningEffort: 'xhigh',
      mcpProfileIds: ['mcp-task'], model: 'custom-model',
    }));
  });

  it('switches a live terminal approval level in place while preserving its native session', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    prepareAntigravityLaunch.mockResolvedValueOnce({
      command: "agy --conversation 'conv-live' --mode accept-edits",
      executablePath: 'agy',
    });
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY Live',
      command: "agy --conversation 'conv-live' --dangerously-skip-permissions",
      model: ANTIGRAVITY_DEFAULT_MODEL,
      nativeSessionId: 'conv-live',
      approvalLevel: 'full',
    })!;

    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'auto' });

    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: terminal.id,
        sessionId: 'conv-live',
        approvalLevel: 'auto',
      }),
    );
    expect(close).toHaveBeenCalledWith(terminal.id, true);
    const updated = state.activeWorkspace()!.terminals.find((item) => item.id === terminal.id)!;
    expect(updated.approvalLevel).toBe('auto');
    expect(updated.nativeSessionId).toBe('conv-live');
    expect(updated.command).toBe("agy --conversation 'conv-live' --mode accept-edits");
  });

  it('saves queued tuning for restore and does not touch the PTY', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    const terminal = state.createTerminal({
      agentType: 'codex', nativeSessionId: 'saved', model: 'gpt-6.3-astra',
      approvalLevel: 'manual', effort: 'high', fastMode: true,
    })!;
    const restore = (app as unknown as { restore: { inactive(session: unknown): boolean } }).restore;
    vi.spyOn(restore, 'inactive').mockReturnValue(true);
    prepareCodexLaunch.mockResolvedValueOnce({ command: 'codex resume saved', executablePath: 'codex' });
    await app.switchTerminalTuning({terminalId: terminal.id});
    const updated = state.activeTerminal()!;
    expect(updated.command).toBe('codex resume saved');
    expect(updated.fastMode).toBeUndefined();
    expect(updated.effort).toBeUndefined();
    expect(updated.approvalLevel).toBe('manual');
    expect(close).not.toHaveBeenCalled();
  });

  it('updates an inactive queued terminal approval level and command without closing a PTY', async () => {
    const close = vi.spyOn(TestBed.inject(TerminalGatewayService), 'close').mockResolvedValue(undefined);
    prepareAntigravityLaunch.mockResolvedValueOnce({
      command: "agy --conversation 'conv-queued'",
      executablePath: 'agy',
    });
    const terminal = state.createTerminal({
      agentType: 'antigravity',
      name: 'AGY Queued',
      command: "agy --conversation 'conv-queued' --dangerously-skip-permissions",
      model: ANTIGRAVITY_DEFAULT_MODEL,
      nativeSessionId: 'conv-queued',
      approvalLevel: 'full',
    })!;
    const restore = (app as unknown as { restore: { inactive(session: unknown): boolean } }).restore;
    vi.spyOn(restore, 'inactive').mockReturnValue(true);

    await app.switchTerminalApprovalLevel({ terminalId: terminal.id, level: 'manual' });

    expect(prepareAntigravityLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalId: terminal.id,
        sessionId: 'conv-queued',
        approvalLevel: 'manual',
      }),
    );
    expect(close).not.toHaveBeenCalled();
    const updated = state.activeWorkspace()!.terminals.find((item) => item.id === terminal.id)!;
    expect(updated.approvalLevel).toBe('manual');
    expect(updated.command).toBe("agy --conversation 'conv-queued'");
  });
});
