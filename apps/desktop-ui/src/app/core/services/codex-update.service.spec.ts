import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_STARTUP_QUIET_MS, AGENT_STARTUP_TIMEOUT_MS } from '../models/agent-startup';
import { AgentStartupService } from './agent-startup.service';
import { AgentService } from './agent.service';
import { AppStateService } from './app-state.service';
import { CodexUpdateService } from './codex-update.service';
import { RemoteConnectionService } from './remote-connection.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { WorkspaceRepository } from './workspace.repository';

describe('Codex self-update recovery', () => {
  const prepare = vi.fn();
  const finish = vi.fn();
  const start = vi.fn();
  const write = vi.fn();
  let state: AppStateService;
  let service: CodexUpdateService;
  let startup: AgentStartupService;

  beforeEach(async () => {
    vi.resetAllMocks();
    prepare.mockResolvedValue({ command: 'codex resume current' });
    finish.mockResolvedValue(true);
    start.mockImplementation(async (terminal) => ({ runtimeRevision: terminal.runtimeRevision }));
    TestBed.configureTestingModule({ providers: [
      { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      { provide: AgentService, useValue: { prepareCodexLaunch: prepare, detectCodex: vi.fn().mockResolvedValue(undefined) } },
      { provide: TerminalGatewayService, useValue: { finishCodexUpdate: finish, start, write } },
    ] });
    state = TestBed.inject(AppStateService);
    service = TestBed.inject(CodexUpdateService);
    startup = TestBed.inject(AgentStartupService);
    await state.createWorkspace('Project', 'D:\\project');
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(sessionId?: string) {
    const workspace = state.activeWorkspace()!;
    const original = state.createTerminal({
      agentType: 'codex', name: 'Project Codex', command: 'codex', workingDirectory: 'D:\\project\\worktree',
      nativeSessionId: sessionId, accountProfileId: 'account', profileId: 'profile',
      model: 'gpt-6.2-sol', autoConfirm: true,
    })!;
    const id = original.id;
    const revision = original.runtimeRevision ?? 0;
    state.updateTerminalStatus(id, 'IDLE');
    const current = () => state.workspaces().find((w) => w.id === workspace.id)!.terminals.find((t) => t.id === id)!;
    const run = (phase: 'installing' | 'restarting' | 'failed') =>
      service.handle(original, workspace.id, phase, 97, 31);
    return { workspace, original, current, id, revision, run };
  }

  it('only reclaims the exited launch, preserving the exact conversation and focus across workspaces', async () => {
    const { original, id, revision, workspace, current, run } = setup('current');
    finish.mockResolvedValueOnce(false);
    await run('installing');
    expect(service.current(original)?.phase).toBe('installing');
    await state.createWorkspace('Other', 'D:\\other');
    const other = state.createTerminal({ agentType: 'codex', nativeSessionId: 'unrelated' })!;
    const delivery = run('restarting');
    await run('restarting');
    await vi.advanceTimersByTimeAsync(100);
    expect(prepare).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    await delivery;
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledWith(id, revision);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      terminalId: id, workspaceId: workspace.id, sessionId: 'current', requireSession: true,
      profileId: 'profile', accountProfileId: 'account', model: 'gpt-6.2-sol', autoConfirm: true,
    }));
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id, nativeSessionId: 'current', runtimeRevision: revision + 1,
      workingDirectory: original.workingDirectory, name: original.name, status: 'STARTING',
    }), 97, 31, workspace.id);
    expect(current().status).toBe('IDLE');
    expect(state.activeTerminal()?.id).toBe(other.id);
    expect(write).not.toHaveBeenCalled();
    await service.handle(current(), workspace.id, 'restarting', 97, 31);
    expect(service.current(current())?.phase).toBe('failed');
    expect(start).toHaveBeenCalledOnce();
  });

  it('freezes the startup deadline during npm, then waits for the new composer before submitting once', async () => {
    const { run, id, revision } = setup();
    const request = { confirm: vi.fn(), submit: vi.fn(), onFailed: vi.fn(), afterCodexUpdate: vi.fn() };
    startup.arm(id, request);
    startup.markRuntimeStarted(id);
    startup.ingest(id, 'Update available!\n› 1. Update now (runs npm install -g @openai/codex)\n  2. Skip this version');
    await run('installing');
    startup.ingest(id, 'npm WARN cleanup EPERM\n? for shortcuts');
    await vi.advanceTimersByTimeAsync(AGENT_STARTUP_TIMEOUT_MS * 2);
    expect(request.confirm).not.toHaveBeenCalled();
    expect(request.submit).not.toHaveBeenCalled();
    const delivery = run('restarting');
    await vi.advanceTimersByTimeAsync(100);
    await delivery;
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined, requireSession: false }));
    expect(request.afterCodexUpdate).toHaveBeenCalledExactlyOnceWith(revision + 1, false);
    startup.ingest(id, 'Update available!\n› 1. Update now (runs npm install -g @openai/codex)\n  2. Skip');
    await vi.advanceTimersByTimeAsync(AGENT_STARTUP_QUIET_MS + 100);
    expect(request.confirm).not.toHaveBeenCalled();
    startup.ingest(id, 'PS D:\\project> ');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request.submit).not.toHaveBeenCalled();
    startup.ingest(id, '? for shortcuts');
    await vi.advanceTimersByTimeAsync(AGENT_STARTUP_QUIET_MS + AGENT_STARTUP_TIMEOUT_MS);
    expect(request.submit).toHaveBeenCalledOnce();
    expect(request.onFailed).not.toHaveBeenCalled();
  });

  it('keeps a one-shot cross-Agent handoff out of the saved command', async () => {
    const { id, current, run } = setup();
    startup.arm(id, { confirm: vi.fn(), submit: vi.fn(), onFailed: vi.fn(), initialPrompt: 'read handoff.md' });
    prepare.mockResolvedValue({ command: 'codex -- one-time', baseCommand: 'codex', initialPromptHandled: true });
    const delivery = run('restarting');
    await vi.advanceTimersByTimeAsync(100);
    await delivery;
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ initialPrompt: 'read handoff.md' }));
    expect(current().command).toBe('codex');
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['missing session', 'launch failed'])('stops on %s without a fresh-session fallback', async (reason) => {
    const { id, current, run } = setup('must-exist');
    const request = { confirm: vi.fn(), submit: vi.fn(), onFailed: vi.fn() };
    startup.arm(id, request);
    (reason === 'missing session' ? prepare : start).mockRejectedValueOnce(new Error(reason));
    const delivery = run('restarting');
    await vi.advanceTimersByTimeAsync(100);
    await delivery;
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'must-exist', requireSession: true }));
    expect(start).toHaveBeenCalledTimes(reason === 'missing session' ? 0 : 1);
    expect(current().nativeSessionId).toBe('must-exist');
    expect(state.hasTerminalExited(id)).toBe(true);
    expect(service.current(current())?.phase).toBe('failed');
    expect(service.ownsIntentionalExit(current())).toBe(reason === 'missing session');
    expect(request.onFailed).toHaveBeenCalledOnce();
    expect(request.submit).not.toHaveBeenCalled();
  });

  it('times out safely if the replacement never shows a composer', async () => {
    const { run, id } = setup();
    const request = { confirm: vi.fn(), submit: vi.fn(), onFailed: vi.fn() };
    startup.arm(id, request);
    const delivery = run('restarting');
    await vi.advanceTimersByTimeAsync(100);
    await delivery;
    startup.ingest(id, 'PS D:\\project> ');
    await vi.advanceTimersByTimeAsync(AGENT_STARTUP_TIMEOUT_MS);
    expect(request.onFailed).toHaveBeenCalledOnce();
    expect(request.submit).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['failed', 'unverified', 'closed', 'superseded', 'read-only', 'login', 'shell'])(
    'does not relaunch a %s terminal or deliver a pending prompt to PowerShell', async (reason) => {
      const { id, original, workspace, run } = setup('original');
      const request = { confirm: vi.fn(), submit: vi.fn(), onFailed: vi.fn() };
      startup.arm(id, request);
      startup.markRuntimeStarted(id);
      if (reason === 'shell' || reason === 'login') {
        await service.handle({ ...original, agentType: reason === 'shell' ? 'shell' : 'codex',
          accountLogin: reason === 'login' }, workspace.id, 'restarting', 97, 31);
        expect(finish).not.toHaveBeenCalled();
        return;
      }
      await run('installing');
      finish.mockResolvedValue(false);
      const delivery = run(reason === 'failed' ? 'failed' : 'restarting');
      if (reason === 'closed') state.removeTerminal(id);
      if (reason === 'superseded') state.adoptTerminalRuntime(id, 42);
      if (reason === 'read-only') vi.spyOn(TestBed.inject(RemoteConnectionService), 'readOnly').mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(AGENT_STARTUP_TIMEOUT_MS * 2);
      await delivery;
      expect(request.submit).not.toHaveBeenCalled();
      expect(startup.awaitingTerminalIds()).not.toContain(id);
      expect(prepare).not.toHaveBeenCalled();
      if (reason !== 'unverified') expect(finish).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
    },
  );
});
