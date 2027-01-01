import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerTodoTranslations } from '../i18n/todo.i18n';
import { AgentService } from './agent.service';
import { AgentStartupService } from './agent-startup.service';
import { AppStateService } from './app-state.service';
import { PersonalMemoryService } from './personal-memory.service';
import { PromptAssetService } from './prompt-asset.service';
import { RemoteConnectionService } from './remote-connection.service';
import { TaskRunnerService, type TaskRunnerHost } from './task-runner.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { TodoService } from './todo.service';

describe('TaskRunnerService', () => {
  let runner: TaskRunnerService;
  let state: AppStateService;
  let todos: TodoService;
  let agents: AgentService;
  let agentStartup: AgentStartupService;
  let gateway: TerminalGatewayService;
  let host: TaskRunnerHost;

  beforeEach(() => {
    registerTodoTranslations();
    window.localStorage.clear();
    TestBed.configureTestingModule({});
    runner = TestBed.inject(TaskRunnerService);
    state = TestBed.inject(AppStateService);
    todos = TestBed.inject(TodoService);
    agents = TestBed.inject(AgentService);
    agentStartup = TestBed.inject(AgentStartupService);
    gateway = TestBed.inject(TerminalGatewayService);
    vi.spyOn(TestBed.inject(PromptAssetService), 'setDraft').mockResolvedValue(undefined as never);
    vi.spyOn(TestBed.inject(PromptAssetService), 'captureInput').mockImplementation(
      () => undefined,
    );

    host = {
      loadTodoTranslations: vi.fn(async () => undefined),
      showToast: vi.fn(),
      openModelCredentialSettings: vi.fn(),
      reclaimBackgroundSession: vi.fn(async () => ({ proceed: true, forkSession: false })),
      mountWorkspace: vi.fn(),
      revealCreatedTerminal: vi.fn(),
      shouldRevealLaunchedTerminal: vi.fn(() => false),
      deliverTerminalPrompt: vi.fn(async () => undefined),
      writeTerminalSequence: vi.fn(async () => undefined),
      onTerminalStatus: vi.fn(),
    };
    runner.configure(host);
  });

  async function seedWorkspaceAndTask(
    agentType: 'claude' | 'opencode' = 'opencode',
    preferredTerminalId?: string,
  ) {
    const workspace = (await state.createWorkspace('Shop', 'D:\\work\\shop'))!;
    const board = todos.ensureWorkspace(workspace);
    const task = todos.createTask(workspace.id, {
      projectId: board.projects[0].id,
      title: 'Fix order total',
      description: 'Show 0.30 CNY',
      acceptanceCriteria: '10 + 20 cents shows 0.30',
      priority: 'high',
      workingDirectory: workspace.projectPath,
      agentType,
      profileId: '',
      modelName: 'default',
      preferredTerminalId,
    })!;
    return { workspace, task };
  }

  it.each([
    ['zero writes', new Error('permission denied'), 'failed'],
    [
      'partial write',
      Object.assign(new Error('paste failed'), { completedWrites: 1 }),
      'unconfirmed',
    ],
    ['lost acknowledgement', new Error('timeout'), 'unconfirmed'],
  ])('distinguishes %s and never retries implicitly', async (_, error, expected) => {
    const { workspace, task } = await seedWorkspaceAndTask();
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'T',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    todos.updateTask(task.id, {
      ...task,
      workingDirectory: workspace.projectPath,
      preferredTerminalId: terminal.id,
    });
    vi.mocked(host.deliverTerminalPrompt).mockRejectedValueOnce(error);
    await runner.executeTask(task.id);
    expect(todos.task(task.id)?.promptDeliveryState).toBe(expected);
    if (expected === 'unconfirmed') {
      const current = todos.task(task.id)!;
      await runner.executeTask(task.id);
      expect(host.deliverTerminalPrompt).toHaveBeenCalledOnce();
      await runner.resend(task.id, current.promptOperationId, current.pendingPrompt!);
      expect(todos.task(task.id)?.promptDeliveryState).toBe('delivered');
      expect(todos.task(task.id)?.promptOperationId).not.toBe(current.promptOperationId);
    }
  });

  it('prefixes a reused terminal once without copying private notes to task history or assets', async () => {
    const { workspace, task } = await seedWorkspaceAndTask();
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'Review',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    todos.updateTask(task.id, {
      ...task,
      workingDirectory: workspace.projectPath,
      preferredTerminalId: terminal.id,
    });
    const memory = TestBed.inject(PersonalMemoryService);
    memory.select(task.id, { projectId: task.projectId, text: 'Secret recipe' });
    vi.mocked(host.deliverTerminalPrompt).mockRejectedValueOnce(new Error('timeout'));
    await runner.executeTask(task.id, 'Main task');
    expect(host.deliverTerminalPrompt).toHaveBeenCalledExactlyOnceWith(
      terminal.id,
      'Secret recipe\n\nMain task',
      true,
      expect.any(Function),
    );
    expect(todos.task(task.id)?.pendingPrompt).toBe('Main task');
    expect(JSON.stringify(todos.snapshots())).not.toContain('Secret recipe');
    expect(TestBed.inject(PromptAssetService).setDraft).not.toHaveBeenCalled();
    expect(memory.selection(task.id, task.projectId)).toBeUndefined();
  });

  it('never writes when a different window holds the claim', async () => {
    const { workspace, task } = await seedWorkspaceAndTask();
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'T',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    todos.updateTask(task.id, {
      ...task,
      workingDirectory: workspace.projectPath,
      preferredTerminalId: terminal.id,
    });
    vi.spyOn(todos, 'claimDelivery').mockResolvedValue({ kind: 'busy' });
    const refresh = vi.spyOn(todos, 'refreshBoards');
    await runner.executeTask(task.id);
    expect(refresh).toHaveBeenCalledOnce();
    expect(host.deliverTerminalPrompt).not.toHaveBeenCalled();
  });

  it('does not submit a pending startup after a lost connection, even if already reconnected', async () => {
    const { task } = await seedWorkspaceAndTask();
    vi.spyOn(agents, 'prepareOpenCodeLaunch').mockResolvedValue({ command: 'opencode' } as never);
    const arm = vi.spyOn(agentStartup, 'arm');
    await runner.executeTask(task.id);
    const handlers = arm.mock.calls[0][1];
    TestBed.inject(RemoteConnectionService).connectionEpoch.update((epoch) => epoch + 1);
    await expect(handlers.submit()).rejects.toThrow();
    expect(host.deliverTerminalPrompt).not.toHaveBeenCalled();
  });

  it('drops actions that cross a connection change while translations load', async () => {
    const { task } = await seedWorkspaceAndTask();
    const remote = TestBed.inject(RemoteConnectionService);
    vi.mocked(host.loadTodoTranslations).mockImplementation(async () => {
      remote.connectionEpoch.update((value) => value + 1);
    });
    const request = {
      taskId: task.id,
      feedback: 'Please retry',
      description: 'New task',
      acceptanceCriteria: 'Tests',
    };
    const reject = vi.spyOn(todos, 'rejectValidation');
    const amend = vi.spyOn(todos, 'amendExecution');
    const launch = vi.spyOn(agents, 'prepareOpenCodeLaunch');
    await runner.executeTask(task.id);
    await runner.continueTask(request);
    await runner.amendTask(request);
    await runner.resumeTask(task.id);
    expect(reject).not.toHaveBeenCalled();
    expect(amend).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(host.deliverTerminalPrompt).not.toHaveBeenCalled();
    expect(todos.task(task.id)?.stage).toBe('todo');
    expect(todos.task(task.id)?.attempts).toBe(0);
  });

  it('launches distinct task IDs together in an inactive workspace without stealing focus', async () => {
    const { task, workspace } = await seedWorkspaceAndTask();
    const second = todos.createTask(workspace.id, {
      ...task,
      title: 'Check tests',
      workingDirectory: workspace.projectPath,
    })!;
    const other = (await state.createWorkspace('Current', 'D:/current'))!;
    const prepare = vi
      .spyOn(agents, 'prepareOpenCodeLaunch')
      .mockResolvedValue({ command: 'opencode' } as never);
    await Promise.all([
      runner.executeTask(task.id),
      runner.executeTask(second.id),
      runner.executeTask(task.id),
    ]);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(host.mountWorkspace).toHaveBeenCalledWith(workspace.id);
    expect(state.activeWorkspace()?.id).toBe(other.id);
    expect(state.workspaces().find((item) => item.id === workspace.id)?.terminals).toHaveLength(2);
    expect(runner.busyTaskIds().size).toBe(0);
  });

  it('launches a new terminal and arms startup prompt delivery', async () => {
    const { workspace, task } = await seedWorkspaceAndTask('opencode');
    const prepareSpy = vi
      .spyOn(agents, 'prepareOpenCodeLaunch')
      .mockResolvedValue({ command: 'opencode' } as never);
    const armSpy = vi.spyOn(agentStartup, 'arm');

    await runner.executeTask(task.id);

    expect(prepareSpy).toHaveBeenCalledOnce();
    expect(armSpy).toHaveBeenCalledOnce();
    expect(host.mountWorkspace).toHaveBeenCalledWith(workspace.id);
    const updated = todos.task(task.id)!;
    expect(updated.stage).toBe('executing');
    expect(updated.terminalId).toBeTruthy();
    expect(runner.isBusy()).toBe(false);
    expect(runner.busyTaskId()).toBeNull();
  });

  it('reuses an idle terminal, delivers the prompt, and prevents duplicate launches while busy', async () => {
    const { workspace } = await seedWorkspaceAndTask('opencode');
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'OC-1',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    const board = todos.ensureWorkspace(workspace);
    const task = todos.createTask(workspace.id, {
      projectId: board.projects[0].id,
      title: 'Reuse terminal task',
      description: 'Verify reuse',
      acceptanceCriteria: 'Passes tests',
      priority: 'medium',
      workingDirectory: workspace.projectPath,
      agentType: 'opencode',
      profileId: '',
      modelName: 'default',
      preferredTerminalId: terminal.id,
    })!;

    let releaseDelivery!: () => void;
    const deliveryGate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    host.deliverTerminalPrompt = vi.fn(() => deliveryGate);

    const first = runner.executeTask(task.id);
    await vi.waitFor(() => expect(runner.busyTaskId()).toBe(task.id));
    // Duplicate click while busy must be ignored.
    await runner.executeTask(task.id);
    expect(host.deliverTerminalPrompt).toHaveBeenCalledTimes(1);

    releaseDelivery();
    await first;

    const updated = todos.task(task.id)!;
    expect(updated.promptDeliveryState).toBe('delivered');
    expect(updated.terminalId).toBe(terminal.id);
    expect(runner.isBusy()).toBe(false);
  });

  it('stops a running task by interrupting the PTY, then resumes and amends in the same terminal', async () => {
    const { workspace } = await seedWorkspaceAndTask('opencode');
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'OC-2',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    const board = todos.ensureWorkspace(workspace);
    const task = todos.createTask(workspace.id, {
      projectId: board.projects[0].id,
      title: 'Lifecycle task',
      description: 'Initial',
      acceptanceCriteria: 'Done',
      priority: 'medium',
      workingDirectory: workspace.projectPath,
      agentType: 'opencode',
      profileId: '',
      modelName: 'default',
      preferredTerminalId: terminal.id,
    })!;
    const writeSpy = vi.spyOn(gateway, 'write').mockResolvedValue(undefined);

    await runner.executeTask(task.id);
    await runner.interruptTask(task.id);

    expect(todos.task(task.id)!.executionState).toBe('stopped');
    expect(writeSpy).toHaveBeenCalledOnce();

    state.updateTerminalStatus(terminal.id, 'IDLE');
    await runner.resumeTask(task.id);
    expect(todos.task(task.id)!.executionState).toBe('running');
    expect(host.deliverTerminalPrompt).toHaveBeenCalledTimes(2);

    await runner.amendTask({
      taskId: task.id,
      feedback: 'Also handle 0.00',
      description: 'Updated description',
      acceptanceCriteria: 'Done with 0.00',
    });
    expect(host.deliverTerminalPrompt).toHaveBeenCalledTimes(3);
    expect(vi.mocked(host.deliverTerminalPrompt).mock.calls[2][1]).toContain('Also handle 0.00');
  });

  it('continues a rejected completed task in the same live terminal', async () => {
    const { workspace } = await seedWorkspaceAndTask('opencode');
    const terminal = state.createTerminal(
      {
        agentType: 'opencode',
        name: 'OC-3',
        command: 'opencode',
        model: 'default',
        workingDirectory: workspace.projectPath,
      },
      workspace.id,
    )!;
    state.updateTerminalStatus(terminal.id, 'IDLE');
    const board = todos.ensureWorkspace(workspace);
    const task = todos.createTask(workspace.id, {
      projectId: board.projects[0].id,
      title: 'Continuation task',
      description: 'Initial',
      acceptanceCriteria: 'Done',
      priority: 'high',
      workingDirectory: workspace.projectPath,
      agentType: 'opencode',
      profileId: '',
      modelName: 'default',
      preferredTerminalId: terminal.id,
    })!;

    await runner.executeTask(task.id);
    todos.handleTerminalStatus(terminal.id, 'COMPLETED');
    state.updateTerminalStatus(terminal.id, 'COMPLETED');
    expect(todos.task(task.id)!.stage).toBe('completed');

    await runner.continueTask({
      taskId: task.id,
      feedback: 'Still fails negative numbers',
      description: 'Initial',
      acceptanceCriteria: 'Handles negative numbers',
    });

    const updated = todos.task(task.id)!;
    expect(updated.stage).toBe('executing');
    expect(host.deliverTerminalPrompt).toHaveBeenCalledTimes(2);
    expect(vi.mocked(host.deliverTerminalPrompt).mock.calls[1][1]).toContain(
      'Still fails negative numbers',
    );
  });
});
