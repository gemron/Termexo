import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TodoWorkspaceSnapshot } from '../models/todo.models';
import type { Workspace } from '../models/workspace.models';
import { TodoRepository } from './todo.repository';
import { TodoService } from './todo.service';

class FakeTodoRepository extends TodoRepository {
  readonly snapshots = new Map<string, TodoWorkspaceSnapshot>();
  failSave = false;

  override enabled(): boolean {
    return true;
  }
  override async list(): Promise<TodoWorkspaceSnapshot[]> {
    return [...this.snapshots.values()].map((snapshot) => structuredClone(snapshot));
  }
  override async save(snapshot: TodoWorkspaceSnapshot): Promise<void> {
    if (this.failSave) throw new Error('database unavailable');
    this.snapshots.set(snapshot.workspaceId, structuredClone(snapshot));
  }
  override async delete(workspaceId: string): Promise<void> {
    this.snapshots.delete(workspaceId);
  }
  override async watch(): Promise<() => void> {
    return () => undefined;
  }
}

const workspace = {
  id: 'workspace-1',
  name: 'App',
  projectPath: 'D:/app',
  projectType: 'Local',
  activeBranch: 'main',
  favorite: false,
  lastOpenedAt: 1,
  layout: 'single',
  terminals: [],
} as Workspace;

describe('TodoService database persistence', () => {
  beforeEach(() => localStorage.clear());

  async function sendingBoard() {
    const remote = new FakeTodoRepository();
    const owner = new TodoService(remote);
    await owner.initialize([workspace]);
    const task = owner.createTask(workspace.id, {
      projectId: owner.projectsFor(workspace.id)[0].id,
      title: 'Check order status',
      agentType: 'codex',
      priority: 'high',
      workingDirectory: '',
      description: '',
      acceptanceCriteria: '',
      profileId: '',
      modelName: '',
    })!;
    owner.beginExecution(task.id, { terminalId: 'pty' });
    owner.markPromptSending(task.id, 'pty', {
      id: 'operation',
      createdAt: 1,
      runtimeRevision: 3,
      prompt: 'Check order status',
    });
    await owner.flush();
    const delivery = {
      operationId: 'operation',
      taskId: task.id,
      workspaceId: workspace.id,
      terminalId: 'pty',
      runtimeRevision: 3,
      createdAt: 1,
    };
    const open = vi
      .spyOn(remote, 'openDeliveries')
      .mockResolvedValue([{ ...delivery, state: 'claimed' }]);
    const save = vi.spyOn(remote, 'save');
    const settle = vi.spyOn(remote, 'settle');
    const saveBatch = vi
      .spyOn(remote, 'saveBatch')
      .mockResolvedValue({ kind: 'saved', revisions: [2] });
    return { remote, task, delivery, open, save, settle, saveBatch };
  }

  it('keeps another window’s live claim closed to resend until a disconnect is reported', async () => {
    const { remote, task, delivery, open, save, settle, saveBatch } = await sendingBoard();
    const viewer = new TodoService(remote);
    await viewer.initialize([workspace], { secondary: true });
    viewer.reconcileTerminals([workspace]);
    viewer.handleTerminalStatus('pty', 'COMPLETED');
    expect(viewer.task(task.id)?.promptDeliveryState).toBe('sending');
    expect(await viewer.confirmNotSent(task.id, 'operation')).toBe(false);
    expect(saveBatch).not.toHaveBeenCalled();
    open.mockResolvedValue([{ ...delivery, state: 'unconfirmed' }]);
    await viewer.refreshBoards();
    expect(viewer.task(task.id)).toMatchObject({
      promptDeliveryState: 'unconfirmed',
      pendingPrompt: 'Check order status',
    });
    expect(await viewer.confirmNotSent(task.id, 'stale')).toBe(false);
    expect(await viewer.confirmNotSent(task.id, 'operation')).toBe(true);
    expect(saveBatch).toHaveBeenCalledWith(
      [expect.objectContaining({ expectedRevision: 0 })],
      'operation',
    );
    expect(settle).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('never settles or saves on a read-only status update or retry', async () => {
    const { remote, task, delivery, open, save, settle, saveBatch } = await sendingBoard();
    open.mockResolvedValue([{ ...delivery, state: 'unconfirmed' }]);
    const viewer = new TodoService(remote);
    await viewer.initialize([workspace], { readOnly: true });
    viewer.reconcileTerminals([workspace]);
    expect(await viewer.confirmNotSent(task.id, 'operation')).toBe(false);
    viewer.handleTerminalStatus('pty', 'THINKING', undefined, { createdAt: 2, runtimeRevision: 3 });
    await viewer.retryWorkCenterSources(() => [workspace]);
    await viewer.flush();
    expect(viewer.task(task.id)?.promptDeliveryState).toBe('delivered');
    expect(save).not.toHaveBeenCalled();
    expect(saveBatch).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it('does not replay queued edits over a revision conflict and keeps the latest local copy', async () => {
    const remote = new FakeTodoRepository();
    const service = new TodoService(remote);
    await service.initialize([workspace]);
    const first = service.snapshot(workspace.id)!;
    let writes = 0;
    Object.assign(remote, {
      save: async () => {
        writes++;
        return { kind: 'conflict', workspaceId: workspace.id, snapshot: first, revision: 3 };
      },
    });
    service.createProject(workspace.id, { name: 'Phone', path: 'D:/one' });
    service.createProject(workspace.id, { name: 'Last edit', path: 'D:/two' });
    await service.flush();
    expect(writes).toBe(1);
    expect(service.snapshot(workspace.id)).toEqual(first);
    expect(service.recovery.items()[0].snapshot.projects.at(-1)?.name).toBe('Last edit');
  });

  it('does not replace a malformed legacy document with empty boards during startup', async () => {
    const repository = new FakeTodoRepository();
    const service = new TodoService(repository);
    const key = 'termexo.todos.v1';
    localStorage.setItem(key, '{"unfinished":');
    await service.initialize([workspace]);
    expect(service.unavailableBoards().has(workspace.id)).toBe(true);
    expect(repository.snapshots.size).toBe(0);
    expect(localStorage.getItem(key)).toBe('{"unfinished":');
    const repaired = { version: 1, workspaceId: workspace.id, projects: [], tasks: [] };
    localStorage.setItem(key, JSON.stringify({ [workspace.id]: repaired }));
    await service.retryWorkCenterSources(() => [workspace]);
    expect(service.unavailableBoards().size).toBe(0);
    expect(repository.snapshots.get(workspace.id)?.workspaceId).toBe(workspace.id);
  });

  it('keeps damaged boards untouched and reloads only those boards after repair', async () => {
    const other = { ...workspace, id: 'broken', name: 'Broken' };
    const repository = new FakeTodoRepository();
    const broken = {
      version: 1,
      workspaceId: other.id,
      tasks: null,
      projects: [],
    } as unknown as TodoWorkspaceSnapshot;
    repository.snapshots.set(other.id, broken);
    const service = new TodoService(repository);
    await service.initialize([workspace, other]);
    expect(service.unavailableBoards().has(other.id)).toBe(true);
    expect(() => service.ensureWorkspace(other)).toThrow();
    service.createProject(workspace.id, { name: 'Unsaved elsewhere', path: 'D:/site' });
    await service.flush();
    expect(repository.snapshots.get(other.id)).toEqual(broken);
    await service.retryWorkCenterSources(() => [workspace, other]);
    expect(service.unavailableBoards().has(other.id)).toBe(true);

    repository.snapshots.set(other.id, { ...broken, tasks: [] });
    repository.snapshots.delete(workspace.id);
    await service.retryWorkCenterSources(() => [workspace, other]);
    expect(service.unavailableBoards().size).toBe(0);
    expect(service.projectsFor(other.id).length).toBeGreaterThan(0);
    expect(service.projectsFor(workspace.id).at(-1)?.name).toBe('Unsaved elsewhere');
  });

  it('checks missed terminal events only for recovered boards, leaving active deliveries alone', async () => {
    const repository = new FakeTodoRepository();
    const other = { ...workspace, id: 'other' };
    const seed = new TodoService(repository);
    await seed.initialize([other]);
    const draft = {
      projectId: seed.projectsFor(other.id)[0].id,
      title: 'Check the build',
      agentType: 'codex' as const,
      priority: 'high' as const,
      workingDirectory: '',
      description: '',
      acceptanceCriteria: '',
      profileId: '',
      modelName: '',
    };
    const ids = ['lost', 'replaced', 'finished', 'undelivered'].map((terminalId) => {
      const id = seed.createTask(other.id, { ...draft, title: terminalId })!.id;
      seed.beginExecution(id, { terminalId, nativeSessionId: 'original' });
      if (terminalId !== 'undelivered') seed.markPromptDelivered(id, terminalId);
      return id;
    });
    await seed.flush();
    const repaired = repository.snapshots.get(other.id)!;
    repository.snapshots.set(other.id, { ...repaired, tasks: null! });
    const service = new TodoService(repository);
    await service.initialize([workspace, other]);
    const active = service.createTask(workspace.id, {
      ...draft,
      projectId: service.projectsFor(workspace.id)[0].id,
    })!;
    service.beginExecution(active.id, { terminalId: 'active' });
    service.markPromptSending(active.id, 'active');
    await service.flush();
    const before = service.snapshot(workspace.id);
    repository.snapshots.set(other.id, repaired);
    const recovered: Workspace = {
      ...other,
      terminals: ['replaced', 'finished', 'undelivered'].map((id) => ({
        id,
        name: id,
        workingDirectory: other.projectPath,
        shell: 'powershell',
        agentType: 'codex',
        status: 'COMPLETED',
        model: '',
        branch: 'main',
        nativeSessionId: id === 'replaced' ? 'different' : 'original',
      })),
    };
    await service.retryWorkCenterSources(() => [workspace, recovered]);
    expect(service.snapshot(workspace.id)).toBe(before);
    expect(service.task(active.id)?.promptDeliveryState).toBe('sending');
    for (const id of ids.slice(0, 2)) {
      expect(service.task(id)).toMatchObject({
        stage: 'executing',
        executionState: 'failed',
        lastError: 'taskFlow.error.terminalMissing',
      });
    }
    expect(service.task(ids[2])?.stage).toBe('completed');
    expect(service.task(ids[3])).toMatchObject({
      stage: 'executing',
      executionState: 'failed',
      lastError: 'taskFlow.error.promptInterrupted',
    });
    service.handleTerminalStatus('replaced', 'COMPLETED');
    expect(service.task(ids[1])?.stage).toBe('executing');
    await service.flush();
    expect(repository.snapshots.get(other.id)?.tasks.find((t) => t.id === ids[2])?.stage).toBe(
      'completed',
    );
  });

  it('retries a failed save using the current board, without discarding edits', async () => {
    const repository = new FakeTodoRepository();
    const service = new TodoService(repository);
    await service.initialize([workspace]);
    repository.failSave = true;
    service.createProject(workspace.id, { name: 'Local edits', path: 'D:/site' });
    await expect(service.flush()).rejects.toThrow('database unavailable');
    expect(service.storageError()).toBeTruthy();
    repository.failSave = false;
    await service.retryWorkCenterSources(() => [workspace]);
    expect(service.storageError()).toBeNull();
    expect(repository.snapshots.get(workspace.id)?.projects.at(-1)?.name).toBe('Local edits');
  });

  it('migrates legacy browser tasks and removes the legacy key after a database save', async () => {
    const repository = new FakeTodoRepository();
    const legacy: TodoWorkspaceSnapshot = {
      version: 1,
      workspaceId: workspace.id,
      projects: [
        {
          id: 'p',
          workspaceId: workspace.id,
          name: 'App',
          path: 'D:/app',
          color: '#fff',
          createdAt: 1,
        },
      ],
      tasks: [],
    };
    localStorage.setItem('termexo.todos.v1', JSON.stringify({ [workspace.id]: legacy }));
    const service = new TodoService(repository);
    await service.initialize([workspace]);

    expect(repository.snapshots.get(workspace.id)).toEqual(legacy);
    expect(localStorage.getItem('termexo.todos.v1')).toBeNull();
    service.createProject(workspace.id, { name: 'Website', path: 'D:/app/site' });
    await service.flush();
    expect(repository.snapshots.get(workspace.id)?.projects).toHaveLength(2);
  });

  it('opens a secondary board without writing defaults or consuming legacy data', async () => {
    const repository = new FakeTodoRepository();
    const service = new TodoService(repository);
    const legacy = JSON.stringify({ old: { workspaceId: 'old', tasks: [] } });
    localStorage.setItem('termexo.todos.v1', legacy);
    await service.initialize([workspace, { ...workspace, id: 'another' }], { secondary: true });
    expect(repository.snapshots.size).toBe(0);
    expect(localStorage.getItem('termexo.todos.v1')).toBe(legacy);
    service.createProject(workspace.id, { name: 'Website', path: 'D:/app/site' });
    await service.flush();
    expect([...repository.snapshots.keys()]).toEqual([workspace.id]);
    expect(repository.snapshots.get(workspace.id)?.projects.at(-1)?.name).toBe('Website');
  });

  it('treats SQLite as authoritative when old local storage is stale', async () => {
    const repository = new FakeTodoRepository();
    const database: TodoWorkspaceSnapshot = {
      version: 1,
      workspaceId: workspace.id,
      projects: [
        {
          id: 'db',
          workspaceId: workspace.id,
          name: 'Saved',
          path: 'D:/saved',
          color: '#fff',
          createdAt: 1,
        },
      ],
      tasks: [],
    };
    repository.snapshots.set(workspace.id, database);
    localStorage.setItem(
      'termexo.todos.v1',
      JSON.stringify({
        [workspace.id]: { ...database, projects: [{ ...database.projects[0], id: 'stale' }] },
      }),
    );

    const service = new TodoService(repository);
    await service.initialize([workspace]);
    expect(service.projectsFor(workspace.id)[0].id).toBe('db');
    service.deleteWorkspace(workspace.id);
    await service.flush();
    expect(repository.snapshots.has(workspace.id)).toBe(false);
  });

  it('keeps the legacy copy when migration cannot reach SQLite', async () => {
    const repository = new FakeTodoRepository();
    repository.failSave = true;
    const legacy: TodoWorkspaceSnapshot = {
      version: 1,
      workspaceId: workspace.id,
      projects: [
        {
          id: 'p',
          workspaceId: workspace.id,
          name: 'App',
          path: 'D:/app',
          color: '#fff',
          createdAt: 1,
        },
      ],
      tasks: [],
    };
    const contents = JSON.stringify({ [workspace.id]: legacy });
    localStorage.setItem('termexo.todos.v1', contents);
    const service = new TodoService(repository);

    await service.initialize([workspace]);
    expect(service.storageError()).toContain('database unavailable');
    expect(localStorage.getItem('termexo.todos.v1')).toBe(contents);
  });
});
