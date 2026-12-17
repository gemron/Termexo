import { WorkspaceRepository } from './workspace.repository';

describe('WorkspaceRepository', () => {
  const legacyStorageKey = 'agentdock.workspaces.v1';
  const storageKey = 'termexo.workspaces.v1';

  beforeEach(() => {
    localStorage.clear();
  });

  it('migrates legacy browser workspaces when they are first read', async () => {
    const workspaces = [{ id: 'workspace-1', name: 'Existing workspace' }];
    localStorage.setItem(legacyStorageKey, JSON.stringify(workspaces));

    const stored = await new WorkspaceRepository().list();

    expect(stored).toEqual(workspaces);
    expect(localStorage.getItem(storageKey)).toBe(JSON.stringify(workspaces));
    expect(localStorage.getItem(legacyStorageKey)).toBeNull();
  });

  it('clears invalid workspace data from both namespaces', async () => {
    localStorage.setItem(legacyStorageKey, 'not-json');

    const stored = await new WorkspaceRepository().list();

    expect(stored).toEqual([]);
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(localStorage.getItem(legacyStorageKey)).toBeNull();
  });

  it('deletes a browser workspace without removing the remaining entries', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify([
        { id: 'workspace-1', name: 'First' },
        { id: 'workspace-2', name: 'Second' },
      ]),
    );
    const repository = new WorkspaceRepository();

    await repository.delete('workspace-1');

    expect(await repository.list()).toEqual([{ id: 'workspace-2', name: 'Second' }]);
  });

  it('coalesces prepared commands with the first status and never overwrites a newer save', async () => {
    vi.useFakeTimers();
    try {
      const repository = new WorkspaceRepository();
      const workspace = { id: 'a', name: 'preparing' } as Parameters<WorkspaceRepository['save']>[0];
      const writes = vi.spyOn(Storage.prototype, 'setItem');
      repository.stageRestore(workspace);
      repository.stageRestore({ ...workspace, name: 'prepared' });
      await repository.save({ ...workspace, name: 'running' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(await repository.list()).toEqual([{ ...workspace, name: 'running' }]);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('flushes slow launches and discards staged writes on deletion and bulk replacement', async () => {
    vi.useFakeTimers();
    try {
      const repository = new WorkspaceRepository();
      const workspace = { id: 'a', name: 'saved' } as Parameters<WorkspaceRepository['save']>[0];
      repository.stageRestore(workspace);
      await repository.flush();
      expect(await repository.list()).toEqual([workspace]);
      repository.stageRestore({ ...workspace, name: 'stale' });
      await repository.saveAll([workspace]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await repository.list()).toEqual([workspace]);
      repository.stageRestore({ ...workspace, name: 'slow' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await repository.list()).toEqual([{ ...workspace, name: 'slow' }]);
      repository.stageRestore(workspace);
      await repository.delete(workspace.id);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await repository.list()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes desktop writes and ignores a delayed save for a deleted workspace', async () => {
    const commands: string[] = [];
    let releaseSave!: () => void;
    const saveBlocked = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const runtime = globalThis as unknown as Record<string, unknown>;
    runtime['__TAURI_INTERNALS__'] = {
      invoke: vi.fn(async (command: string) => {
        commands.push(command);
        if (command === 'save_workspace') {
          await saveBlocked;
        }
      }),
    };

    try {
      const repository = new WorkspaceRepository();
      const workspace = { id: 'workspace-1', name: 'Race candidate' } as Parameters<
        WorkspaceRepository['save']
      >[0];

      const initialSave = repository.save(workspace);
      await vi.waitFor(() => expect(commands).toEqual(['save_workspace']));

      const deletion = repository.delete(workspace.id);
      const delayedSave = repository.save(workspace);
      await Promise.resolve();
      expect(commands).toEqual(['save_workspace']);

      releaseSave();
      await Promise.all([initialSave, deletion, delayedSave]);

      expect(commands).toEqual(['save_workspace', 'delete_workspace']);
    } finally {
      delete runtime['__TAURI_INTERNALS__'];
    }
  });
});
