import { signal, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import type { GitTask } from './core/models/git-agent';
import type { RepositoryOverview } from './core/models/git.models';
import { terminalPromptWrites } from './core/models/terminal-input';
import { AgentService } from './core/services/agent.service';
import { AgentStartupService, type AgentStartupRequest } from './core/services/agent-startup.service';
import { AppStateService } from './core/services/app-state.service';
import { GitService } from './core/services/git.service';
import { PromptAssetService } from './core/services/prompt-asset.service';
import { RemoteConnectionService } from './core/services/remote-connection.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { WorkspaceRepository } from './core/services/workspace.repository';
import './git/git-workbench.i18n';

interface GitFlow {
  sendGitTask(task: GitTask): Promise<void>;
  pendingGitLaunch: Signal<GitTask | null>;
  selectedTerminalDirectory: Signal<string | null>;
  closeCodexLaunch(): void;
  launchCodex(value: { name: string }): Promise<void>;
  armStartupDialogs(terminalId: string, task?: GitTask): void;
  revealCreatedTerminal(terminalId: string): void;
  settleTerminalInput(): Promise<void>;
  refreshAccountsFor(): void;
  showToast(message: string): void;
}

const repository: RepositoryOverview = {
  available: true, root: 'D:/other', branch: 'feature', head: 'abc123', detached: false,
  changes: [], commits: [], baselineCaptured: false, historyRewritten: false, watched: false, diagnostic: '',
};

describe('Git task delivery', () => {
  let flow: GitFlow;
  let state: AppStateService;
  let task: GitTask;
  let terminalId: string;
  const live = new Map<string, number>();
  const startup = { arm: vi.fn(), cancel: vi.fn(), markRuntimeStarted: vi.fn(), awaitingTerminalIds: signal<string[]>([]) };
  const write = vi.fn().mockResolvedValue(undefined);

  beforeEach(async () => {
    vi.clearAllMocks();
    live.clear();
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize').mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [
      { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      { provide: AgentStartupService, useValue: startup },
    ] });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    flow = TestBed.createComponent(App).componentInstance as unknown as GitFlow;
    vi.spyOn(flow, 'refreshAccountsFor').mockImplementation(() => undefined);
    vi.spyOn(flow, 'revealCreatedTerminal').mockImplementation(() => undefined);
    vi.spyOn(flow, 'showToast').mockImplementation(() => undefined);
    vi.spyOn(flow, 'settleTerminalInput').mockResolvedValue(undefined);
    state = TestBed.inject(AppStateService);
    const gateway = TestBed.inject(TerminalGatewayService);
    vi.spyOn(gateway, 'liveTerminals').mockResolvedValue(live);
    vi.spyOn(gateway, 'write').mockImplementation(write);
    vi.spyOn(TestBed.inject(GitService), 'readOverview').mockResolvedValue(repository);
    await state.createWorkspace('Project', 'D:/project');
    const terminal = state.createTerminal({ agentType: 'codex', workingDirectory: 'd:/Other/' })!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    terminalId = terminal.id;
    live.set(terminalId, terminal.runtimeRevision ?? 0);
    task = {
      workspaceId: state.activeWorkspace()!.id,
      root: repository.root, branch: repository.branch, head: repository.head, detached: false,
      agent: { id: terminalId, revision: terminal.runtimeRevision ?? 0 },
      prompt: 'Review only.\nDo not change files.',
    };
  });
  afterEach(() => vi.restoreAllMocks());

  it('checks the live repository and hands one bracketed prompt to the selected agent', async () => {
    await flow.sendGitTask(task);
    expect(TestBed.inject(GitService).readOverview).toHaveBeenCalledWith({
      workspaceId: task.workspaceId, directory: task.root,
    });
    expect(write.mock.calls.map((call) => call[1])).toEqual(terminalPromptWrites(task.prompt, true));
    expect(flow.revealCreatedTerminal).toHaveBeenCalledWith(terminalId);
  });

  it('refuses a different root, changed HEAD, restarted session, drafts and viewing links', async () => {
    await expect(flow.sendGitTask({ ...task, root: 'D:/project' })).rejects.toThrow();
    await expect(flow.sendGitTask({ ...task, head: 'def456' })).rejects.toThrow();
    live.set(terminalId, 21);
    await expect(flow.sendGitTask(task)).rejects.toThrow();
    live.set(terminalId, task.agent!.revision);
    vi.spyOn(TestBed.inject(PromptAssetService), 'hasDraft').mockReturnValueOnce(true);
    await expect(flow.sendGitTask(task)).rejects.toThrow();
    vi.spyOn(TestBed.inject(RemoteConnectionService), 'readOnly').mockReturnValue(true);
    await expect(flow.sendGitTask(task)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it('aborts before Enter if the terminal stops while pasting', async () => {
    write.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () =>
      state.updateTerminalStatus(terminalId, 'STOPPED'));
    await expect(flow.sendGitTask(task)).rejects.toThrow();
    expect(write.mock.calls.map((call) => call[1])).toEqual(terminalPromptWrites(task.prompt, false));
  });

  it('pins the launch directory, clears a cancelled task, and delivers only after startup', async () => {
    const newTask = { ...task, agent: null };
    await flow.sendGitTask(newTask);
    expect(flow.selectedTerminalDirectory()).toBe(repository.root);
    expect(flow.pendingGitLaunch()).toEqual(newTask);
    flow.closeCodexLaunch();
    expect(flow.pendingGitLaunch()).toBeNull();
    flow.armStartupDialogs(terminalId);
    await (startup.arm.mock.calls.at(-1)![1] as AgentStartupRequest).submit();
    expect(write).not.toHaveBeenCalled();
    await flow.sendGitTask(newTask);
    const agents = TestBed.inject(AgentService);
    vi.spyOn(agents, 'codexInstallation').mockReturnValue({
      healthy: true, installed: true, diagnostic: '', agentType: 'codex',
    });
    await flow.launchCodex({ name: 'Review' });
    const session = state.activeTerminal()!;
    expect(session.id).not.toBe(terminalId);
    expect(session.workingDirectory).toBe(repository.root);
    expect(flow.pendingGitLaunch()).toBeNull();
    expect(startup.arm).toHaveBeenLastCalledWith(session.id, expect.anything());
    live.set(session.id, session.runtimeRevision ?? 0);
    state.updateTerminalStatus(session.id, 'RUNNING');
    expect(write).not.toHaveBeenCalled();
    await (startup.arm.mock.calls.at(-1)![1] as AgentStartupRequest).submit();
    expect(write).toHaveBeenCalledTimes(3);
    expect(write.mock.calls.every(([target]) => target.id === session.id)).toBe(true);
  });
});
