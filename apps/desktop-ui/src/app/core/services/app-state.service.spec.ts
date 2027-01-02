import { TestBed } from '@angular/core/testing';

import { AgentEvent, chronologicalAgentEvents } from '../models/agent.models';
import {
  collectGlobalTerminalNotices,
  createAttentionBanner,
  globalNoticeKey,
  newGlobalNotices,
} from '../models/terminal-notifications';
import { TerminalStatus, Workspace } from '../models/workspace.models';
import { AppStateService } from './app-state.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { TerminalRestoreService } from './terminal-restore.service';
import { WorkspaceRepository } from './workspace.repository';

describe('AppStateService', () => {
  let service: AppStateService;
  /** Taken just before the service is created, so every earlier moment predates its load. */
  let createdAfter: number;
  const repository = {
    list: vi.fn().mockResolvedValue([]),
    save: vi.fn().mockResolvedValue(undefined),
    saveAll: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    watchChanges: vi.fn().mockResolvedValue(() => undefined),
  };
  /** Stands in for the backend's answer about which terminals still have a process. */
  const gateway = {
    liveTerminals: vi.fn().mockResolvedValue(new Map<string, number>()),
  };

  function externalWorkspace(id: string, sortOrder: number): Workspace {
    return {
      id,
      name: `External ${id}`,
      sortOrder,
      projectPath: 'D:\\dev\\external',
      projectType: 'Local project',
      activeBranch: 'main',
      favorite: false,
      lastOpenedAt: Date.now(),
      layout: 'single',
      terminals: [],
    };
  }

  /** The marker the runtime reads to tell the desktop app from the browser preview. */
  const runtime = globalThis as unknown as Record<string, unknown>;

  afterEach(() => {
    delete runtime['__TAURI_INTERNALS__'];
    document.querySelectorAll('meta[name="termexo-remote"]').forEach((node) => node.remove());
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('termexo.selectedTerminals.v1');
    window.localStorage.removeItem('termexo.workspace-organization.v1');
    repository.list.mockResolvedValue([]);
    repository.watchChanges.mockResolvedValue(() => undefined);
    gateway.liveTerminals.mockResolvedValue(new Map<string, number>());
    TestBed.configureTestingModule({
      providers: [
        AppStateService,
        { provide: WorkspaceRepository, useValue: repository },
        { provide: TerminalGatewayService, useValue: gateway },
      ],
    });
    createdAfter = Date.now();
    service = TestBed.inject(AppStateService);
  });

  it('attaches a phone to the live revision without saving or restarting other terminals', async () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.10.11', secure: false });
    document.head.append(marker);
    const stored = externalWorkspace('workspace-1', 0);
    stored.terminals = [
      {
        id: 'live-1',
        name: 'Agent',
        agentType: 'claude',
        shell: 'powershell.exe',
        workingDirectory: stored.projectPath,
        status: 'THINKING',
        model: '',
        branch: '',
        runtimeRevision: 7,
      },
    ];
    repository.list.mockResolvedValue([stored]);
    gateway.liveTerminals.mockResolvedValue(new Map([['live-1', 0]]));
    await service.initialize();
    expect(service.activeTerminal()).toEqual(
      expect.objectContaining({
        runtimeRevision: 0,
        status: 'THINKING',
      }),
    );
    await service.reloadFromRepository();
    expect(service.activeTerminal()?.runtimeRevision).toBe(0);
    expect(repository.saveAll).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('keeps queued restores and live Codex tabs on their launch across stale workspace edits', async () => {
    runtime['__TAURI_INTERNALS__'] = {};
    const saved = externalWorkspace('workspace-1', 0);
    const codex = {
      id: 'codex-17', name: 'Codex CLI 17', agentType: 'codex' as const,
      shell: 'powershell.exe', workingDirectory: saved.projectPath, status: 'FAILED' as const,
      model: 'codex', branch: 'main', nativeSessionId: 'saved-session',
    };
    saved.terminals = [
      codex,
      { ...codex, id: 'codex-24', runtimeRevision: 2 },
      { ...codex, id: 'shell', agentType: 'shell', status: 'STOPPED' },
    ];
    repository.list.mockResolvedValue([saved]);
    gateway.liveTerminals.mockResolvedValue(new Map([['codex-24', 3]]));
    await service.initialize();
    service.updateTerminalStatus('codex-24', 'IDLE');
    const restore = TestBed.inject(TerminalRestoreService);
    restore.setMode('on-demand');
    restore.begin(service.activeWorkspace()!.terminals.filter(t => t.status === 'STARTING'), vi.fn());
    repository.save.mockClear();

    // The other client only changed the label. Its old snapshot has no revision for two tabs.
    const changed = repository.watchChanges.mock.calls[0][0].changed;
    changed({ ...saved, terminals: saved.terminals.map(t => ({ ...t, name: 'Renamed ' + t.name })) });
    const current = service.activeWorkspace()!;
    restore.update([current], current, ['codex-24'], 'codex-24');
    expect(current.terminals.map(t => [t.runtimeRevision, t.status, restore.state(t)])).toEqual([
      [1, 'STARTING', 'waiting'],
      [3, 'IDLE', undefined],
      [1, 'STARTING', 'waiting'],
    ]);
    expect(current.terminals[0].name).toBe('Renamed Codex CLI 17');
    expect(repository.save).not.toHaveBeenCalled();

    // Current-launch failures and an explicit newer launch must both reach the desktop.
    changed({ ...current, terminals: [
      current.terminals[0], { ...current.terminals[1], status: 'FAILED' },
      { ...current.terminals[2], runtimeRevision: 2, status: 'RUNNING' },
    ] });
    const updated = service.activeWorkspace()!;
    expect(updated.terminals[1].status).toBe('FAILED');
    expect(updated.terminals[2]).toMatchObject({ runtimeRevision: 2, status: 'RUNNING' });
    expect(restore.state(updated.terminals[2])).toBeUndefined();
  });

  it('uses an attachment result to repair a desktop subscription after a stale workspace event', async () => {
    await service.initialize();
    const terminal = service.createTerminal({ agentType: 'shell' })!;
    const workspace = service.activeWorkspace()!;
    service.applyExternalWorkspace({
      ...workspace,
      terminals: [{ ...terminal, runtimeRevision: 1 }],
    });
    repository.save.mockClear();
    service.adoptTerminalRuntime(terminal.id, 0);
    expect(service.activeTerminal()?.runtimeRevision).toBe(0);
    expect(repository.save).not.toHaveBeenCalled();
    service.adoptTerminalRuntime(terminal.id, -1);
    expect(service.activeTerminal()?.runtimeRevision).toBe(0);
  });

  it('seeds sample workspaces for the browser preview', async () => {
    await service.initialize();

    expect(service.workspaces().length).toBeGreaterThan(0);
    expect(service.activeWorkspace()?.name).toBe('Termexo');
    expect(service.activeTerminal()?.status).toBe('STARTING');
    expect(repository.saveAll).toHaveBeenCalledOnce();
  });

  // The samples pointed at folders that do not exist on the machine running the app, and their
  // Agent terminals resumed session ids that never did either.
  it('opens empty on a first run of the desktop app', async () => {
    runtime['__TAURI_INTERNALS__'] = {};

    await service.initialize();

    expect(service.workspaces()).toEqual([]);
    expect(service.activeWorkspace()).toBeNull();
    expect(service.activeTerminal()).toBeNull();
  });

  it('makes a new workspace available only after it has been saved', async () => {
    let finishSave!: () => void;
    repository.save.mockReturnValueOnce(new Promise<void>((resolve) => (finishSave = resolve)));

    const creating = service.createWorkspace('  First project  ', '  D:\\dev\\first  ');
    expect(service.workspaces()).toEqual([]);
    expect(service.activeWorkspace()).toBeNull();
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'First project', projectPath: 'D:\\dev\\first' }),
    );

    finishSave();
    const workspace = await creating;
    expect(workspace?.name).toBe('First project');
    expect(service.workspaces()).toEqual([workspace]);
    expect(service.activeWorkspace()).toEqual(workspace);
    expect(service.activeTerminal()).toBeNull();
  });

  it('preserves the existing workspace on a failed creation and supports retry without duplicates', async () => {
    const original = await service.createWorkspace('Existing project', 'D:\\dev\\existing');
    repository.save.mockRejectedValueOnce(new Error('Disk is full'));

    await expect(service.createWorkspace('New project', 'D:\\dev\\new')).rejects.toThrow(
      'Disk is full',
    );
    expect(service.workspaces()).toEqual([original]);
    expect(service.activeWorkspace()).toEqual(original);

    const created = await service.createWorkspace('New project', 'D:\\dev\\new');
    expect(service.workspaces()).toEqual([original, created]);
    expect(service.activeWorkspace()).toEqual(created);
  });

  it('does not persist an empty project name or path', async () => {
    expect(await service.createWorkspace(' ', 'D:\\dev\\first')).toBeNull();
    expect(await service.createWorkspace('First project', ' ')).toBeNull();
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('preserves an explicit common-operation stop when its killed PTY reports failure late', async () => {
    await service.createWorkspace('Server', 'D:/test');
    const terminal = service.createTerminal({ agentType: 'shell', commonActionId: 'dev' })!;
    service.markTerminalExited(terminal.id, 'STOPPED');
    service.markTerminalExited(terminal.id, 'FAILED');
    service.updateTerminalStatus(terminal.id, 'FAILED');
    service.markTerminalExited(terminal.id, 'COMPLETED');
    expect(service.activeTerminal()?.status).toBe('STOPPED');
    const failed = service.createTerminal({ agentType: 'shell', commonActionId: 'bad' })!;
    service.markTerminalExited(failed.id, 'FAILED');
    expect(service.activeTerminal()?.status).toBe('FAILED');
  });

  it('marks persisted terminals for automatic restart', async () => {
    repository.list.mockResolvedValueOnce([
      {
        id: 'workspace-1',
        name: 'Persisted workspace',
        projectPath: 'D:\\dev\\persisted',
        projectType: 'Local project',
        activeBranch: 'main',
        favorite: false,
        lastOpenedAt: Date.now(),
        layout: 'single',
        terminals: [
          {
            id: 'terminal-1',
            name: 'Old terminal',
            workingDirectory: 'D:\\dev\\persisted',
            shell: 'powershell.exe',
            agentType: 'shell',
            status: 'RUNNING',
            model: 'Local',
            branch: 'main',
            command: 'echo restored',
          },
          {
            id: 'terminal-claude',
            name: 'Claude session',
            workingDirectory: 'D:\\dev\\persisted',
            shell: 'powershell.exe',
            agentType: 'claude',
            status: 'STOPPED',
            model: 'Claude Sonnet',
            branch: 'main',
            nativeSessionId: 'session-123',
          },
        ],
      },
    ]);

    await service.initialize();

    expect(service.activeTerminal()).toEqual(
      expect.objectContaining({
        id: 'terminal-1',
        status: 'STARTING',
        command: 'echo restored',
        workingDirectory: 'D:\\dev\\persisted',
      }),
    );
    expect(repository.saveAll).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'workspace-1',
        terminals: [
          expect.objectContaining({ id: 'terminal-1', status: 'STARTING' }),
          expect.objectContaining({
            id: 'terminal-claude',
            status: 'STARTING',
            command: "claude --resume 'session-123'",
          }),
        ],
      }),
    ]);
  });

  it('adopts a terminal the backend is still running rather than relaunching it', async () => {
    // A reloaded window and a second client both load into a backend whose terminals are still
    // working. Bumping the revision here is what `create_terminal` reads as a relaunch, and it
    // answers by killing the agent that was mid-task.
    repository.list.mockResolvedValueOnce([
      {
        id: 'workspace-1',
        name: 'Persisted workspace',
        projectPath: 'D:\dev\persisted',
        projectType: 'Local project',
        activeBranch: 'main',
        favorite: false,
        lastOpenedAt: Date.now(),
        layout: 'single',
        terminals: [
          {
            id: 'terminal-running',
            name: 'Working agent',
            workingDirectory: 'D:\dev\persisted',
            shell: 'powershell.exe',
            agentType: 'claude',
            status: 'THINKING',
            model: 'Claude Sonnet',
            branch: 'main',
            command: "claude --resume 'session-123'",
            runtimeRevision: 3,
          },
          {
            id: 'terminal-stopped',
            name: 'Closed terminal',
            workingDirectory: 'D:\dev\persisted',
            shell: 'powershell.exe',
            agentType: 'shell',
            status: 'STOPPED',
            model: 'Local',
            branch: 'main',
            command: 'echo restored',
            runtimeRevision: 1,
          },
        ],
      },
    ]);
    gateway.liveTerminals.mockResolvedValue(new Map([['terminal-running', 3]]));

    await service.initialize();

    expect(repository.saveAll).toHaveBeenCalledWith([
      expect.objectContaining({
        terminals: [
          // Left at the launch that is running, and at the status it was left in.
          expect.objectContaining({
            id: 'terminal-running',
            status: 'THINKING',
            runtimeRevision: 3,
          }),
          // Nothing is running for this one, so it still restarts.
          expect.objectContaining({
            id: 'terminal-stopped',
            status: 'STARTING',
            runtimeRevision: 2,
          }),
        ],
      }),
    ]);
    expect(service.isAdoptedTerminal('terminal-running')).toBe(true);
    expect(service.isAdoptedTerminal('terminal-stopped')).toBe(false);
  });

  it('adds a terminal to the active workspace', async () => {
    await service.initialize();

    const terminal = service.createTerminal({ agentType: 'codex', autoConfirm: true });

    expect(terminal?.agentType).toBe('codex');
    expect(terminal?.autoConfirm).toBe(true);
    expect(service.activeTerminal()?.id).toBe(terminal?.id);
    expect(repository.save).toHaveBeenCalled();
  });

  it('keeps permission choices local to the agent even if native ids collide', async () => {
    await service.initialize();
    service.createTerminal({ agentType: 'grok', nativeSessionId: 'same-id', autoConfirm: true });
    const terminal = service.createTerminal({
      agentType: 'claude', nativeSessionId: 'same-id', claudePermissionMode: 'acceptEdits',
    });
    expect(terminal?.claudePermissionMode).toBe('acceptEdits');
    expect(service.findSessionLaunchProfiles('same-id', 'claude')).toMatchObject({
      claudePermissionMode: 'acceptEdits', autoConfirm: undefined,
    });
    expect(service.findSessionLaunchProfiles('same-id', 'grok')?.autoConfirm).toBe(true);
    expect(service.findSessionLaunchProfiles('same-id', 'codex')).toBeNull();
  });

  it.each(['native', 'acceptEdits', 'auto'] as const)('restores Claude %s after closing the terminal', async approvalLevel => {
    await service.initialize();
    const tab = service.createTerminal({
      agentType: 'claude', nativeSessionId: 'claude-history', approvalLevel,
    })!;
    expect(service.findSessionLaunchProfiles('claude-history', 'claude')?.approvalLevel).toBe(approvalLevel);
    service.closeTerminal(tab.id);
    expect(service.findSessionLaunchProfiles('claude-history', 'claude')).toEqual({ approvalLevel });
    expect(service.findSessionLaunchProfiles('claude-history', 'codex')).toBeNull();
  });

  it('adds a task terminal to its requested workspace even after the user switches away', async () => {
    await service.initialize();
    const sourceWorkspace = service.activeWorkspace()!;
    const targetWorkspace = service.workspaces()[1];
    const activeTerminalId = service.activeTerminal()?.id;

    const terminal = service.createTerminal(
      { id: 'task-terminal', agentType: 'codex', name: 'Task terminal' },
      targetWorkspace.id,
    );

    expect(terminal?.id).toBe('task-terminal');
    expect(service.activeWorkspace()?.id).toBe(sourceWorkspace.id);
    expect(service.activeTerminal()?.id).toBe(activeTerminalId);
    expect(
      service
        .workspaces()
        .find((workspace) => workspace.id === targetWorkspace.id)
        ?.terminals.some((item) => item.id === terminal?.id),
    ).toBe(true);
  });

  it('persists normalized custom grid dimensions for the active workspace', async () => {
    await service.initialize();

    service.setGridDimensions(3, 8);

    expect(service.activeWorkspace()).toEqual(
      expect.objectContaining({
        layout: 'grid',
        gridColumns: 3,
        gridRows: 6,
      }),
    );
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        layout: 'grid',
        gridColumns: 3,
        gridRows: 6,
      }),
    );
  });

  it('renames a workspace and persists its normalized theme color', async () => {
    await service.initialize();
    const workspaceId = service.activeWorkspace()!.id;

    const updated = service.updateWorkspaceAppearance(workspaceId, '  Termexo Cloud  ', '#A78BFA');

    expect(updated).toBe(true);
    expect(service.activeWorkspace()).toEqual(
      expect.objectContaining({
        name: 'Termexo Cloud',
        themeColor: '#a78bfa',
      }),
    );
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: workspaceId,
        name: 'Termexo Cloud',
        themeColor: '#a78bfa',
      }),
    );
  });

  it('keeps the workspace order stable when selecting another workspace', async () => {
    await service.initialize();
    const workspaceIds = service.workspaces().map((workspace) => workspace.id);

    service.selectWorkspace(workspaceIds.at(-1)!);

    expect(service.workspaces().map((workspace) => workspace.id)).toEqual(workspaceIds);
  });

  it("restores each workspace's selected terminal when switching back", async () => {
    await service.initialize();
    const firstWorkspaceId = service.activeWorkspace()!.id;
    const firstTerminal = service.createTerminal({ agentType: 'shell' })!;
    const selectedTerminal = service.createTerminal({ agentType: 'claude' })!;
    service.selectTerminal(firstTerminal.id);
    const secondWorkspaceId = service.workspaces().at(-1)!.id;

    service.selectWorkspace(secondWorkspaceId);
    const secondTerminal = service.createTerminal({ agentType: 'codex' })!;
    service.selectWorkspace(firstWorkspaceId);
    expect(service.activeTerminal()?.id).toBe(firstTerminal.id);

    service.selectTerminal(selectedTerminal.id);
    service.selectWorkspace(secondWorkspaceId);
    expect(service.activeTerminal()?.id).toBe(secondTerminal.id);
    service.selectWorkspace(firstWorkspaceId);
    expect(service.activeTerminal()?.id).toBe(selectedTerminal.id);
    expect(JSON.parse(window.localStorage.getItem('termexo.selectedTerminals.v1')!)).toEqual(
      expect.objectContaining({
        [firstWorkspaceId]: selectedTerminal.id,
        [secondWorkspaceId]: secondTerminal.id,
      }),
    );

    repository.list.mockResolvedValueOnce(service.workspaces());
    const reopened = TestBed.runInInjectionContext(() => new AppStateService());
    await reopened.initialize();
    expect(reopened.activeTerminal()?.id).toBe(selectedTerminal.id);
    reopened.selectWorkspace(secondWorkspaceId);
    expect(reopened.activeTerminal()?.id).toBe(secondTerminal.id);
  });

  it('updates a running terminal after its workspace becomes inactive', async () => {
    await service.initialize();
    const terminal = service.createTerminal({ agentType: 'claude' })!;
    const terminalWorkspaceId = service.activeWorkspace()!.id;
    const inactiveWorkspaceId = service.workspaces().at(-1)!.id;

    service.selectWorkspace(inactiveWorkspaceId);
    service.updateTerminalStatus(terminal.id, 'COMPLETED');

    expect(service.activeWorkspace()?.id).toBe(inactiveWorkspaceId);
    expect(
      service
        .workspaces()
        .find((workspace) => workspace.id === terminalWorkspaceId)
        ?.terminals.find((item) => item.id === terminal.id)?.status,
    ).toBe('COMPLETED');
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: terminalWorkspaceId }),
    );
  });

  it('replaces a restored Codex command before the terminal runtime is mounted', async () => {
    await service.initialize();
    const terminal = service.createTerminal({
      agentType: 'codex',
      command: "codex --model 'gpt-5.6-sol'",
    })!;

    const updated = service.updateRestoredTerminalLaunch(
      terminal.id,
      "codex -c 'notify=[...]' --model 'gpt-5.6-sol'",
    );

    expect(updated).toBe(true);
    expect(service.activeTerminal()).toEqual(
      expect.objectContaining({
        id: terminal.id,
        command: "codex -c 'notify=[...]' --model 'gpt-5.6-sol'",
        status: 'STARTING',
      }),
    );
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        terminals: expect.arrayContaining([
          expect.objectContaining({ id: terminal.id, command: expect.stringContaining('notify') }),
        ]),
      }),
    );
  });

  it('persists the resolved model profile when refreshing a restored Claude launch', async () => {
    await service.initialize();
    const terminal = service.createTerminal({
      agentType: 'claude',
      command: "claude --model 'sonnet'",
      nativeSessionId: 'legacy-session',
    })!;

    const updated = service.updateRestoredTerminalLaunch(
      terminal.id,
      "claude --model 'MiniMax-M3' --resume 'legacy-session'",
      { profileId: 'claude-default', model: 'MiniMax M3' },
    );

    expect(updated).toBe(true);
    expect(service.activeTerminal()).toEqual(
      expect.objectContaining({
        id: terminal.id,
        command: "claude --model 'MiniMax-M3' --resume 'legacy-session'",
        model: 'MiniMax M3',
        profileId: 'claude-default',
        nativeSessionId: 'legacy-session',
        status: 'STARTING',
      }),
    );
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        terminals: expect.arrayContaining([
          expect.objectContaining({
            id: terminal.id,
            model: 'MiniMax M3',
            profileId: 'claude-default',
          }),
        ]),
      }),
    );
  });

  it('moves a workspace manually and persists order in local organization data', async () => {
    await service.initialize();
    repository.saveAll.mockClear();
    const workspaceIds = service.workspaces().map((workspace) => workspace.id);

    const moved = service.moveWorkspace(workspaceIds[2], -1);

    expect(moved).toBe(true);
    expect(service.workspaces().map((workspace) => workspace.id)).toEqual([
      workspaceIds[0],
      workspaceIds[2],
      workspaceIds[1],
    ]);
    expect(service.workspaces().map((workspace) => workspace.sortOrder)).toEqual([0, 1, 2]);
    expect(service.organization().workspaces[workspaceIds[2]].sortOrder).toBe(1);
    expect(repository.saveAll).not.toHaveBeenCalled();
  });

  it('inserts a dragged workspace at the requested position without rewriting workspace rows', async () => {
    await service.initialize();
    repository.saveAll.mockClear();
    const ids = service.workspaces().map((workspace) => workspace.id);

    expect(service.reorderWorkspace(ids[2], ids[0], 'before')).toBe(true);
    expect(service.workspaces().map((workspace) => workspace.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect(service.workspaces().map((workspace) => workspace.sortOrder)).toEqual([0, 1, 2]);
    expect(service.organization().workspaces[ids[2]].sortOrder).toBe(0);
    expect(repository.saveAll).not.toHaveBeenCalled();

    repository.saveAll.mockClear();
    expect(service.reorderWorkspace(ids[2], ids[0], 'before')).toBe(false);
    expect(repository.saveAll).not.toHaveBeenCalled();
  });

  it('keeps the sidebar, workspace navigation and local tags aligned without saving terminal rows', async () => {
    await service.initialize();
    repository.saveAll.mockClear();
    repository.save.mockClear();
    const ids = service.workspaces().map((w) => w.id);
    const active = service.activeWorkspace()?.id;
    service.createWorkspaceFolder('Clients');
    const group = service.organization().folders[0].id;
    service.moveWorkspaceToFolder(ids[2], group);
    service.updateWorkspaceTags(ids[2], ['UI', 'UI', ' 111 ']);
    expect(service.workspaceTags()).toEqual(['111', 'UI']);
    service.setWorkspaceSort('folders-first');
    expect(service.workspaces().map((w) => w.id)).toEqual([ids[2], ids[0], ids[1]]);
    service.setWorkspaceSort('manual');
    expect(service.workspaces().map((w) => w.id)).toEqual(ids);
    service.reorderWorkspaceEntry({
      moved: { kind: 'folder', id: group },
      target: { kind: 'workspace', id: ids[0] },
      position: 'after',
    });
    expect(service.workspaces().map((w) => w.id)).toEqual([ids[0], ids[2], ids[1]]);
    expect(service.activeWorkspace()?.id).toBe(active);
    expect(repository.saveAll).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('deletes a workspace and selects a remaining workspace', async () => {
    await service.initialize();
    const deletedWorkspace = service.activeWorkspace()!;

    const removed = await service.deleteWorkspace(deletedWorkspace.id);

    expect(removed?.id).toBe(deletedWorkspace.id);
    expect(service.workspaces().some((workspace) => workspace.id === deletedWorkspace.id)).toBe(
      false,
    );
    expect(service.activeWorkspace()).not.toBeNull();
    expect(repository.delete).toHaveBeenCalledWith(deletedWorkspace.id);
  });

  it('keeps a workspace when persistent deletion fails', async () => {
    await service.initialize();
    const workspace = service.activeWorkspace()!;
    repository.delete.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.deleteWorkspace(workspace.id)).rejects.toThrow('database unavailable');

    expect(service.workspaces().some((item) => item.id === workspace.id)).toBe(true);
    expect(service.activeWorkspace()?.id).toBe(workspace.id);
  });

  it('merges terminals into a target workspace and removes the source workspace', async () => {
    await service.initialize();
    const sourceWorkspace = service.activeWorkspace()!;
    const sourceTerminalIds = sourceWorkspace.terminals.map((terminal) => terminal.id);
    const sourceActiveTerminalId = service.activeTerminal()!.id;
    const targetWorkspace = service.workspaces()[1];
    service.selectWorkspace(targetWorkspace.id);
    const targetTerminal = service.createTerminal({ agentType: 'shell', name: 'Target shell' })!;
    service.selectWorkspace(sourceWorkspace.id);
    repository.saveAll.mockClear();
    repository.delete.mockClear();

    const merged = await service.mergeWorkspaces(sourceWorkspace.id, targetWorkspace.id);

    expect(merged?.id).toBe(targetWorkspace.id);
    expect(merged?.terminals.map((terminal) => terminal.id)).toEqual([
      targetTerminal.id,
      ...sourceTerminalIds,
    ]);
    expect(service.workspaces().some((workspace) => workspace.id === sourceWorkspace.id)).toBe(
      false,
    );
    expect(service.activeWorkspace()?.id).toBe(targetWorkspace.id);
    expect(service.activeTerminal()?.id).toBe(sourceActiveTerminalId);
    expect(service.workspaces().map((workspace) => workspace.sortOrder)).toEqual([0, 1]);
    expect(repository.saveAll).toHaveBeenCalledOnce();
    expect(repository.delete).toHaveBeenCalledWith(sourceWorkspace.id);
  });

  it('keeps both workspaces when a merge cannot delete the source', async () => {
    await service.initialize();
    const originalWorkspaces = service.workspaces();
    const sourceWorkspace = originalWorkspaces[0];
    const targetWorkspace = originalWorkspaces[1];
    repository.delete.mockRejectedValueOnce(new Error('database unavailable'));
    repository.saveAll.mockClear();

    await expect(service.mergeWorkspaces(sourceWorkspace.id, targetWorkspace.id)).rejects.toThrow(
      'database unavailable',
    );

    expect(service.workspaces()).toEqual(originalWorkspaces);
    expect(service.activeWorkspace()?.id).toBe(sourceWorkspace.id);
    expect(repository.saveAll).toHaveBeenCalledTimes(2);
    expect(repository.saveAll).toHaveBeenLastCalledWith(originalWorkspaces);
  });

  it('restarts a Claude terminal with a new profile without changing the CLI type', async () => {
    await service.initialize();
    const shell = service.createTerminal({ agentType: 'shell' });
    const claude = service.createTerminal({
      agentType: 'claude',
      command: 'claude --model sonnet',
      profileId: 'claude-default',
      nativeSessionId: 'old-session',
    });

    const switched = service.restartTerminalWithProfile(
      claude!.id,
      "claude --model 'deepseek-v4-pro[1m]'",
      { model: 'DeepSeek V4 Pro', profileId: 'deepseek' },
    );

    expect(switched).toBe(true);
    expect(
      service.activeWorkspace()?.terminals.find((terminal) => terminal.id === claude?.id),
    ).toEqual(
      expect.objectContaining({
        agentType: 'claude',
        command: "claude --model 'deepseek-v4-pro[1m]'",
        model: 'DeepSeek V4 Pro',
        profileId: 'deepseek',
        nativeSessionId: undefined,
        runtimeRevision: 1,
        status: 'STARTING',
      }),
    );
    expect(
      service.activeWorkspace()?.terminals.find((terminal) => terminal.id === shell?.id)?.model,
    ).toBe('Local');
  });

  it('restarts a background terminal without changing either workspace selection or account', async () => {
    const background = (await service.createWorkspace('Background', '/background'))!;
    const target = service.createTerminal({
      agentType: 'claude',
      accountProfileId: 'work',
      mcpProfileId: 'tools',
      model: 'sonnet',
      command: 'claude --model sonnet',
    })!;
    const neighbor = service.createTerminal({ agentType: 'claude', model: 'sonnet' })!;
    const foreground = (await service.createWorkspace('Foreground', '/foreground'))!;
    const selected = service.createTerminal({ agentType: 'claude', model: 'sonnet' })!;
    repository.save.mockClear();

    const switched = service.restartTerminalWithProfile(
      target.id,
      'claude --model opus',
      { model: 'opus', profileId: 'anthropic' },
      background.id,
    );

    expect(switched).toBe(true);
    expect(service.activeWorkspace()?.id).toBe(foreground.id);
    expect(service.activeTerminal()).toBe(selected);
    const updated = service.workspaces().find((workspace) => workspace.id === background.id)!;
    expect(updated.terminals).toEqual([
      expect.objectContaining({
        id: target.id,
        command: 'claude --model opus',
        model: 'opus',
        profileId: 'anthropic',
        accountProfileId: 'work',
        mcpProfileId: 'tools',
        runtimeRevision: 1,
        status: 'STARTING',
      }),
      neighbor,
    ]);
    expect(repository.save).toHaveBeenCalledExactlyOnceWith(updated);
    service.selectWorkspace(background.id);
    expect(service.activeTerminal()?.id).toBe(neighbor.id);
  });

  it('never restarts a terminal outside the requested or default workspace', async () => {
    const background = (await service.createWorkspace('Background', '/background'))!;
    const other = service.createTerminal({ agentType: 'codex', model: 'old' })!;
    await service.createWorkspace('Foreground', '/foreground');
    const selected = service.createTerminal({ agentType: 'codex', model: 'old' })!;
    const original = service.workspaces();
    const change = { model: 'new' };
    repository.save.mockClear();

    expect(service.restartTerminalWithProfile(other.id, 'codex', change)).toBe(false);
    for (const wrongId of [background.id, 'missing', '']) {
      expect(service.restartTerminalWithProfile(selected.id, 'codex', change, wrongId)).toBe(false);
    }
    expect(service.workspaces()).toBe(original);
    expect(service.activeTerminal()).toBe(selected);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('restarts a terminal on another account, keeping the model it was already running', async () => {
    await service.initialize();
    const claude = service.createTerminal({
      agentType: 'claude',
      command: 'claude --model sonnet',
      profileId: 'claude-default',
      accountProfileId: 'claude-system',
      nativeSessionId: 'old-session',
    });

    const switched = service.restartTerminalWithProfile(claude!.id, 'claude --model sonnet', {
      model: 'Claude Sonnet',
      profileId: 'claude-default',
      accountProfileId: 'claude-work',
    });

    expect(switched).toBe(true);
    expect(
      service.activeWorkspace()?.terminals.find((terminal) => terminal.id === claude?.id),
    ).toEqual(
      expect.objectContaining({
        accountProfileId: 'claude-work',
        model: 'Claude Sonnet',
        profileId: 'claude-default',
        // The account owns the transcript directory, so the old session cannot carry over.
        nativeSessionId: undefined,
        runtimeRevision: 1,
      }),
    );
  });

  it('keeps the account a terminal is signed in as when only its model changes', async () => {
    await service.initialize();
    const claude = service.createTerminal({
      agentType: 'claude',
      command: 'claude --model sonnet',
      accountProfileId: 'claude-work',
    });

    service.restartTerminalWithProfile(claude!.id, 'claude --model opus', {
      model: 'Claude Opus',
      profileId: 'anthropic',
    });

    expect(
      service.activeWorkspace()?.terminals.find((terminal) => terminal.id === claude?.id)
        ?.accountProfileId,
    ).toBe('claude-work');
  });

  it('moves terminal tabs manually and persists the new order', async () => {
    await service.initialize();
    const first = service.createTerminal({ agentType: 'shell', name: 'First' })!;
    const second = service.createTerminal({ agentType: 'codex', name: 'Second' })!;
    repository.save.mockClear();

    const moved = service.moveTerminal(second.id, -1);

    expect(moved).toBe(true);
    const ids = service.activeWorkspace()!.terminals.map((terminal) => terminal.id);
    expect(ids.indexOf(second.id)).toBe(ids.indexOf(first.id) - 1);
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        terminals: expect.arrayContaining([
          expect.objectContaining({ id: first.id }),
          expect.objectContaining({ id: second.id }),
        ]),
      }),
    );
  });

  it('drops a dragged tab at its target position and rejects a no-op drop', async () => {
    await service.initialize();
    const first = service.createTerminal({ agentType: 'shell', name: 'First' })!;
    const second = service.createTerminal({ agentType: 'codex', name: 'Second' })!;
    const third = service.createTerminal({ agentType: 'claude', name: 'Third' })!;
    const count = service.activeWorkspace()!.terminals.length;

    expect(service.reorderTerminal(first.id, count - 1)).toBe(true);
    expect(
      service
        .activeWorkspace()!
        .terminals.slice(-3)
        .map((terminal) => terminal.id),
    ).toEqual([second.id, third.id, first.id]);

    expect(service.reorderTerminal(first.id, count - 1)).toBe(false);
    expect(service.reorderTerminal(first.id, count)).toBe(false);
  });

  it('activates the neighbouring tab when the active terminal is closed', async () => {
    await service.initialize();
    const first = service.createTerminal({ agentType: 'shell', name: 'First' })!;
    const second = service.createTerminal({ agentType: 'codex', name: 'Second' })!;
    const third = service.createTerminal({ agentType: 'claude', name: 'Third' })!;

    service.selectTerminal(second.id);
    service.closeTerminal(second.id);
    expect(service.activeTerminal()?.id).toBe(third.id);

    // Closing the last tab has no tab to its right, so the one before it takes over.
    service.closeTerminal(third.id);
    expect(service.activeTerminal()?.id).toBe(first.id);
  });

  it('applies Claude hook events to the matching terminal', async () => {
    await service.initialize();
    const terminal = service.createTerminal({
      id: 'terminal-claude',
      agentType: 'claude',
    });

    service.applyAgentEvent({
      eventKey: 'event-1',
      agentType: 'claude',
      terminalId: 'terminal-claude',
      nativeSessionId: 'session-1',
      eventType: 'approval.required',
      detail: {},
      createdAt: Date.now(),
    });

    expect(terminal?.id).toBe('terminal-claude');
    expect(service.activeTerminal()?.status).toBe('WAITING_APPROVAL');
    expect(service.activeTerminal()?.nativeSessionId).toBe('session-1');
  });

  it('binds an OpenCode terminal to the native session reported by its plugin', async () => {
    await service.initialize();
    service.createTerminal({
      id: 'terminal-opencode',
      agentType: 'opencode',
    });

    service.applyAgentEvent({
      eventKey: 'event-opencode-1',
      agentType: 'opencode',
      terminalId: 'terminal-opencode',
      nativeSessionId: 'ses_opencode',
      eventType: 'user.input.required',
      detail: { source: 'question.asked' },
      createdAt: Date.now(),
    });

    expect(service.activeTerminal()?.status).toBe('WAITING_INPUT');
    expect(service.activeTerminal()?.nativeSessionId).toBe('ses_opencode');
  });

  it('ignores hook events from a different Agent even when the terminal ID matches', async () => {
    await service.initialize();
    service.createTerminal({ id: 'terminal-codex', agentType: 'codex' });

    service.applyAgentEvent({
      eventKey: 'event-claude',
      agentType: 'claude',
      terminalId: 'terminal-codex',
      nativeSessionId: 'claude-session',
      eventType: 'task.completed',
      detail: {},
      createdAt: Date.now(),
    });

    expect(service.activeTerminal()?.status).toBe('STARTING');
    expect(service.activeTerminal()?.nativeSessionId).toBeUndefined();
  });

  it('applies a workspace another client saved without writing it back', async () => {
    await service.initialize();
    const existingCount = service.workspaces().length;
    repository.save.mockClear();
    repository.saveAll.mockClear();

    service.applyExternalWorkspace(externalWorkspace('external-1', 99));

    expect(service.workspaces()).toHaveLength(existingCount + 1);
    expect(service.workspaces().at(-1)?.id).toBe('external-1');
    // Sort order is renormalized locally; echoing the change back would overwrite its author.
    expect(service.workspaces().map((workspace) => workspace.sortOrder)).toEqual(
      service.workspaces().map((_, index) => index),
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.saveAll).not.toHaveBeenCalled();
  });

  it('drops a workspace another client deleted without writing it back', async () => {
    await service.initialize();
    const removedId = service.workspaces()[0].id;
    const survivingId = service.workspaces()[1].id;
    repository.save.mockClear();
    repository.saveAll.mockClear();
    repository.delete.mockClear();

    service.removeExternalWorkspace(removedId);

    expect(service.workspaces().some((workspace) => workspace.id === removedId)).toBe(false);
    expect(service.activeWorkspace()?.id).toBe(survivingId);
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.saveAll).not.toHaveBeenCalled();
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('subscribes to workspace changes made outside this client', async () => {
    await service.initialize();

    expect(repository.watchChanges).toHaveBeenCalledOnce();
  });

  describe('hook event ordering', () => {
    const terminalId = 'terminal-claude';
    /** A moment after the service loaded, from which each test lays out its own timeline. */
    let base: number;

    function hookEvent(
      eventType: string,
      createdAt: number,
      eventTerminalId = terminalId,
    ): AgentEvent {
      return {
        eventKey: `${eventTerminalId}:${eventType}:${createdAt}`,
        agentType: 'claude',
        terminalId: eventTerminalId,
        eventType,
        detail: {},
        createdAt,
      };
    }

    function statusOf(id = terminalId): TerminalStatus | undefined {
      return service
        .workspaces()
        .flatMap((workspace) => workspace.terminals)
        .find((terminal) => terminal.id === id)?.status;
    }

    /** Runs a local write, such as the user pressing Enter, at a chosen moment. */
    function atTime(time: number, write: () => void): void {
      vi.setSystemTime(time);
      write();
    }

    beforeEach(async () => {
      base = Date.now() + 1_000;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(base);
      await service.initialize();
      service.createTerminal({ id: terminalId, agentType: 'claude' });
    });

    afterEach(() => {
      vi.useRealTimers();
      document.querySelectorAll('meta[name="termexo-remote"]').forEach((node) => node.remove());
    });

    it('applies a batch by when each hook fired, whatever order it arrived in', () => {
      const batch = [
        hookEvent('approval.required', base + 2_000),
        hookEvent('tool.completed', base + 1_500),
      ];

      for (const event of chronologicalAgentEvents(batch)) {
        service.applyAgentEvent(event);
      }

      expect(statusOf()).toBe('WAITING_APPROVAL');
    });

    it('ignores an event that fired before the status it would replace', () => {
      service.applyAgentEvent(hookEvent('approval.required', base + 5_000));
      const late = hookEvent('tool.completed', base + 4_000);

      expect(service.isSupersededAgentEvent(late)).toBe(true);
      service.applyAgentEvent(late);

      expect(statusOf()).toBe('WAITING_APPROVAL');
    });

    it('keeps a local write over a hook that fired before it, and applies later ones at once', () => {
      // The user answers the prompt; the permission request drained afterwards is already settled.
      atTime(base + 3_000, () => service.updateTerminalStatus(terminalId, 'THINKING'));
      service.applyAgentEvent(hookEvent('approval.required', base + 2_500));
      expect(statusOf()).toBe('THINKING');

      service.applyAgentEvent(hookEvent('approval.required', base + 3_500));
      expect(statusOf()).toBe('WAITING_APPROVAL');
    });

    it('announces a background Codex question once until the last answer arrives', () => {
      const id = 'codex-questions';
      service.createTerminal({ id, name: 'Codex Tests', agentType: 'codex' });
      service.selectTerminal(terminalId);
      const notices = () =>
        collectGlobalTerminalNotices(service.workspaces()).filter(
          (notice) => notice.terminalId === id,
        );
      const apply = (type: string, time: number, detail: AgentEvent['detail'] = {}) =>
        service.applyAgentEvent({
          ...hookEvent(type, base + time, id),
          agentType: 'codex',
          detail,
        });

      apply('tool.started', 1);
      expect(notices()).toHaveLength(0);
      apply('user.input.required', 2, { tool_name: 'request_user_input_async' });
      expect(createAttentionBanner(notices())?.target).toMatchObject({
        terminalId: id,
        terminalName: 'Codex Tests',
        status: 'WAITING_INPUT',
      });
      expect(newGlobalNotices(notices(), new Set())).toHaveLength(1);
      const previous = new Set(notices().map(globalNoticeKey));
      for (const [index, type] of [
        'tool.started',
        'tool.completed',
        'tool.failed',
        'agent.thinking',
      ].entries()) {
        apply(type, 3 + index, { input_pending: true });
        expect(statusOf(id)).toBe('WAITING_INPUT');
        expect(newGlobalNotices(notices(), previous)).toEqual([]);
      }
      expect(service.activeTerminal()?.id).toBe(terminalId);
      apply('approval.required', 7);
      expect(statusOf(id)).toBe('WAITING_APPROVAL');
      apply('tool.completed', 8, { input_pending: true });
      expect(statusOf(id)).toBe('WAITING_INPUT');
      apply('agent.thinking', 9, { hook_event_name: 'UserPromptSubmit' });
      expect(statusOf(id)).toBe('THINKING');
      expect(createAttentionBanner(notices())).toBeNull();
      apply('user.input.required', 10);
      expect(newGlobalNotices(notices(), new Set())).toHaveLength(1);
      apply('agent.interrupted', 11);
      expect(notices()).toEqual([]);
    });

    it('isolates Codex questions from an older launch and accepts legacy hooks', () => {
      const id = 'codex-restarted';
      service.createTerminal({ id, agentType: 'codex' });
      service.adoptTerminalRuntime(id, 3);
      const event = (type: string, time: number, revision?: number): AgentEvent => ({
        ...hookEvent(type, base + time, id),
        agentType: 'codex',
        detail: revision === undefined ? {} : { runtime_revision: revision },
      });
      service.applyAgentEvent(event('user.input.required', 1, 2));
      expect(statusOf(id)).toBe('STARTING');
      service.applyAgentEvent(event('user.input.required', 2, 3));
      service.applyAgentEvent(event('agent.thinking', 3, 2));
      expect(statusOf(id)).toBe('WAITING_INPUT');
      service.applyAgentEvent(event('agent.thinking', 4));
      expect(statusOf(id)).toBe('THINKING');
    });

    it('ignores late Codex readiness after a turn started without hiding real later events', () => {
      const id = 'new-codex';
      service.createTerminal({ id, agentType: 'codex' });
      const event = (type: string, time: number) => ({
        ...hookEvent(type, base + time, id),
        agentType: 'codex' as const,
      });
      service.applyAgentEvent(event('session.ready', 100));
      expect(statusOf(id)).toBe('IDLE');
      for (const status of [
        'THINKING',
        'RUNNING',
        'WAITING_APPROVAL',
        'WAITING_INPUT',
        'FAILED',
        'RATE_LIMITED',
        'COMPLETED',
      ] as const) {
        atTime(base + 200, () => service.updateTerminalStatus(id, status));
        service.applyAgentEvent(event('session.ready', 300));
        expect(statusOf(id)).toBe(status);
      }
      service.applyAgentEvent(event('agent.thinking', 400));
      expect(statusOf(id)).toBe('THINKING');
    });

    it('persists a manual idle correction, rejects old hook replay and accepts new activity', () => {
      atTime(base + 1000, () => service.updateTerminalStatus(terminalId, 'RUNNING'));
      repository.save.mockClear();
      atTime(base + 3000, () => service.updateTerminalStatus(terminalId, 'IDLE'));
      expect(statusOf()).toBe('IDLE');
      expect(repository.save).toHaveBeenCalled();
      service.applyAgentEvent(hookEvent('tool.started', base + 2000));
      expect(statusOf()).toBe('IDLE');
      service.applyAgentEvent(hookEvent('agent.thinking', base + 4000));
      expect(statusOf()).toBe('THINKING');
      service.applyAgentEvent(hookEvent('task.completed', base + 5000));
      expect(statusOf()).toBe('COMPLETED');
    });

    it('keeps a pending approval visible while another tool starts', () => {
      service.applyAgentEvent(hookEvent('approval.required', base + 1_000));
      // A parallel subagent's PreToolUse: the gated tool's own start fired before its request.
      service.applyAgentEvent(hookEvent('tool.started', base + 1_400));
      expect(statusOf()).toBe('WAITING_APPROVAL');

      atTime(base + 2_000, () => service.updateTerminalStatus(terminalId, 'THINKING'));
      service.applyAgentEvent(hookEvent('tool.started', base + 2_100));
      expect(statusOf()).toBe('RUNNING');
    });

    it('uses a delayed idle report only while the agent is still active', () => {
      service.applyAgentEvent(hookEvent('agent.thinking', base + 1_000));
      service.applyAgentEvent(hookEvent('agent.idle', base + 2_000));
      expect(statusOf()).toBe('IDLE');

      service.applyAgentEvent(hookEvent('task.completed', base + 3_000));
      service.applyAgentEvent(hookEvent('agent.idle', base + 4_000));
      expect(statusOf()).toBe('COMPLETED');

      service.applyAgentEvent(hookEvent('agent.thinking', base + 5_000));
      service.applyAgentEvent(hookEvent('agent.failed', base + 6_000));
      service.applyAgentEvent(hookEvent('agent.idle', base + 7_000));
      expect(statusOf()).toBe('FAILED');
    });

    it('ignores a Grok turn ending delivered after a newer prompt', () => {
      const grokId = 'terminal-grok';
      service.createTerminal({ id: grokId, agentType: 'grok' });
      const grokEvent = (eventType: string, createdAt: number, promptId: string): AgentEvent => ({
        ...hookEvent(eventType, createdAt, grokId),
        agentType: 'grok',
        detail: {
          source: eventType === 'agent.thinking' ? 'UserPromptSubmit' : 'Stop',
          prompt_id: promptId,
        },
      });

      service.applyAgentEvent(grokEvent('agent.thinking', base + 1_000, 'first'));
      service.applyAgentEvent(grokEvent('agent.thinking', base + 2_000, 'second'));
      service.applyAgentEvent(grokEvent('task.completed', base + 3_000, 'first'));
      expect(statusOf(grokId)).toBe('THINKING');

      service.applyAgentEvent(grokEvent('task.completed', base + 4_000, 'second'));
      expect(statusOf(grokId)).toBe('COMPLETED');
    });

    it('ignores hooks that arrive after the process exited, until the terminal is relaunched', () => {
      service.applyAgentEvent(hookEvent('agent.thinking', base + 500));
      atTime(base + 1_000, () => service.markTerminalExited(terminalId, 'FAILED'));

      // Antigravity reports idle twice after its PTY closed; Claude's Stop can also land late.
      service.applyAgentEvent(hookEvent('task.completed', base + 1_400));
      service.applyAgentEvent(hookEvent('task.completed', base + 2_500));
      expect(statusOf()).toBe('FAILED');
      expect(service.hasTerminalExited(terminalId)).toBe(true);

      atTime(base + 3_000, () =>
        service.restartTerminalWithProfile(terminalId, 'claude', { model: 'sonnet' }),
      );
      expect(service.hasTerminalExited(terminalId)).toBe(false);
      service.applyAgentEvent(hookEvent('session.ready', base + 4_000));
      expect(statusOf()).toBe('IDLE');
    });

    it('writes a hook status only when it changes the terminal', () => {
      repository.save.mockClear();

      service.applyAgentEvent(hookEvent('tool.started', base + 1_000));
      service.applyAgentEvent(hookEvent('tool.started', base + 1_100));
      expect(repository.save).toHaveBeenCalledOnce();

      service.applyAgentEvent(hookEvent('tool.completed', base + 1_200));
      expect(repository.save).toHaveBeenCalledTimes(2);
      expect(statusOf()).toBe('THINKING');
    });

    it('keeps hook statuses in memory on a remote client, leaving the record to the desktop', () => {
      const marker = document.createElement('meta');
      marker.setAttribute('name', 'termexo-remote');
      marker.setAttribute('content', JSON.stringify({ version: '0.0.0', secure: true }));
      document.head.append(marker);
      repository.save.mockClear();

      service.applyAgentEvent(hookEvent('approval.required', base + 1_000));

      expect(statusOf()).toBe('WAITING_APPROVAL');
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('does not let an older hook undo a status another client changed', () => {
      service.applyAgentEvent(hookEvent('approval.required', base + 1_000));
      const workspace = service
        .workspaces()
        .find((item) => item.terminals.some((terminal) => terminal.id === terminalId))!;

      atTime(base + 5_000, () =>
        service.applyExternalWorkspace({
          ...workspace,
          terminals: workspace.terminals.map((terminal) =>
            terminal.id === terminalId ? { ...terminal, status: 'THINKING' } : terminal,
          ),
        }),
      );
      service.applyAgentEvent(hookEvent('approval.required', base + 3_000));

      expect(statusOf()).toBe('THINKING');
    });
  });

  describe('hook events around a reload', () => {
    function persistedTerminal(id: string, status: TerminalStatus, runtimeRevision: number) {
      return {
        id,
        name: id,
        workingDirectory: 'D:\\dev\\persisted',
        shell: 'powershell.exe',
        agentType: 'claude' as const,
        status,
        model: 'Claude Sonnet',
        branch: 'main',
        runtimeRevision,
      };
    }

    function reloadEvent(terminalId: string, eventType: string, createdAt: number): AgentEvent {
      return {
        eventKey: `${terminalId}:${eventType}:${createdAt}`,
        agentType: 'claude',
        terminalId,
        eventType,
        detail: {},
        createdAt,
      };
    }

    function statusOf(id: string): TerminalStatus | undefined {
      return service
        .workspaces()
        .flatMap((workspace) => workspace.terminals)
        .find((terminal) => terminal.id === id)?.status;
    }

    beforeEach(async () => {
      repository.list.mockResolvedValueOnce([
        {
          id: 'workspace-1',
          name: 'Persisted workspace',
          projectPath: 'D:\\dev\\persisted',
          projectType: 'Local project',
          activeBranch: 'main',
          favorite: false,
          lastOpenedAt: Date.now(),
          layout: 'single',
          terminals: [
            persistedTerminal('terminal-running', 'THINKING', 3),
            persistedTerminal('terminal-restored', 'COMPLETED', 1),
          ],
        },
      ]);
      gateway.liveTerminals.mockResolvedValue(new Map([['terminal-running', 3]]));
      await service.initialize();
    });

    it('drops what the previous process of a restarted terminal reported', () => {
      service.applyAgentEvent(reloadEvent('terminal-restored', 'task.completed', createdAfter - 1));

      expect(statusOf('terminal-restored')).toBe('STARTING');
    });

    it('still applies what a terminal that kept running reported while no window listened', () => {
      // Long before the reload: already reflected in the status that was saved.
      service.applyAgentEvent(
        reloadEvent('terminal-running', 'task.completed', createdAfter - 60_000),
      );
      expect(statusOf('terminal-running')).toBe('THINKING');

      service.applyAgentEvent(
        reloadEvent('terminal-running', 'approval.required', createdAfter - 1_000),
      );
      expect(statusOf('terminal-running')).toBe('WAITING_APPROVAL');
    });

    it('never regresses a live terminal runtimeRevision when a stale external workspace save arrives on remote', async () => {
      const marker = document.createElement('meta');
      marker.name = 'termexo-remote';
      marker.content = JSON.stringify({ version: '0.18.2', secure: false });
      document.head.append(marker);
      try {
        repository.list.mockResolvedValueOnce([
          {
            id: 'workspace-1',
            name: 'Persisted workspace',
            projectPath: 'D:\\dev\\persisted',
            projectType: 'Local project',
            activeBranch: 'main',
            favorite: false,
            lastOpenedAt: Date.now(),
            layout: 'single',
            terminals: [persistedTerminal('terminal-running', 'RUNNING', 0)],
          },
        ]);
        gateway.liveTerminals.mockResolvedValue(new Map([['terminal-running', 2]]));
        const remoteState = TestBed.runInInjectionContext(() => new AppStateService());
        await remoteState.initialize();
        expect(remoteState.workspaces()[0].terminals[0].runtimeRevision).toBe(2);

        // Host saves workspace with a stale runtimeRevision (0) while switching focus/tabs.
        remoteState.applyExternalWorkspace({
          ...remoteState.workspaces()[0],
          lastOpenedAt: Date.now() + 1_000,
          terminals: [persistedTerminal('terminal-running', 'THINKING', 0)],
        });
        expect(remoteState.workspaces()[0].terminals[0].runtimeRevision).toBe(2);
        expect(remoteState.workspaces()[0].terminals[0].status).toBe('THINKING');

        // A genuine restart on host moves runtimeRevision forward to 3 and IS accepted.
        remoteState.applyExternalWorkspace({
          ...remoteState.workspaces()[0],
          terminals: [persistedTerminal('terminal-running', 'STARTING', 3)],
        });
        expect(remoteState.workspaces()[0].terminals[0].runtimeRevision).toBe(3);
      } finally {
        marker.remove();
      }
    });
  });
});
