import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppStateService } from './app-state.service';
import { CommonActionsService, validateCommonAction } from './common-actions.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { WorkspaceRepository } from './workspace.repository';
import type { Workspace } from '../models/workspace.models';

const draft = {
  name: '前端',
  command: 'npm run dev',
  workingDirectory: 'D:/项目 with spaces/web',
  description: 'package.json scripts.dev',
};

describe('CommonActionsService confirmation and execution boundaries', () => {
  let service: CommonActionsService;
  let state: AppStateService;
  const repository = {
    list: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    saveAll: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn().mockResolvedValue(undefined),
    watchChanges: vi.fn().mockResolvedValue(() => undefined),
  };
  const gateway = { liveTerminals: vi.fn(), start: vi.fn(), close: vi.fn() };

  afterEach(() => {
    document.querySelectorAll('meta[name="termexo-remote"]').forEach((item) => item.remove());
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    repository.list.mockResolvedValue([
      {
        id: 'w',
        name: 'Project',
        projectPath: 'D:/项目 with spaces',
        projectType: '',
        activeBranch: '',
        favorite: false,
        lastOpenedAt: 0,
        layout: 'single',
        terminals: [],
      } satisfies Workspace,
    ]);
    gateway.liveTerminals.mockResolvedValue(new Map());
    gateway.start.mockResolvedValue({ attached: false, runtimeRevision: 0, cols: 120, rows: 30 });
    gateway.close.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: repository },
        { provide: TerminalGatewayService, useValue: gateway },
      ],
    });
    state = TestBed.inject(AppStateService);
    await state.initialize();
    service = TestBed.inject(CommonActionsService);
    repository.save.mockClear();
  });

  it('saves pins independently of edits and keeps the saved order without running a command', async () => {
    await service.save('w', { ...draft, id: 'dev' });
    await service.save('w', { ...draft, id: 'test', command: 'npm test', pinned: true });
    const actions = () => state.activeWorkspace()!.commonActions!;
    expect(actions()[1].pinned).toBeFalsy();
    await service.setPinned('w', 'test', true);
    await service.setPinned('w', 'dev', true);
    await service.save('w', { ...draft, name: 'Renamed', id: 'dev' });
    expect(actions().filter(a => a.pinned).map(a => a.id)).toEqual(['dev', 'test']);
    expect(actions()[0].name).toBe('Renamed');
    await service.setPinned('w', 'test', false);
    expect(actions().filter(a => a.pinned).map(a => a.id)).toEqual(['dev']);
    expect(repository.save).toHaveBeenLastCalledWith(expect.objectContaining({ commonActions: actions() }));
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.close).not.toHaveBeenCalled();
  });

  it('rolls back a failed pin and permits retry without affecting the live console', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'dev' });
    const id = await service.run('w', 'dev');
    repository.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(service.setPinned('w', 'dev', true)).rejects.toThrow('disk full');
    expect(state.activeWorkspace()!.commonActions![0].pinned).toBeFalsy();
    await service.setPinned('w', 'dev', true);
    await service.setPinned('w', 'dev', false);
    expect(state.activeWorkspace()!.commonActions![0].terminalId).toBe(id);
    expect(gateway.close).not.toHaveBeenCalled();
    expect(gateway.start).toHaveBeenCalledTimes(1);
  });

  it('saves separate environment variants and launches each from its own working directory', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'dev', environment: { PORT: '4300', VALUE: '$HOME = literal' } });
    await service.save('w', { ...draft, id: 'test', environment: { PORT: '4400' } });
    expect(state.activeWorkspace()?.commonActions).toHaveLength(2);
    const id = await service.run('w', 'dev');
    const terminal = state.activeWorkspace()!.terminals.find((item) => item.id === id)!;
    expect(terminal.workingDirectory).toBe(draft.workingDirectory);
    expect(terminal.environment).toEqual({ PORT: '4300', VALUE: '$HOME = literal' });
    expect(gateway.start).toHaveBeenCalledWith(expect.objectContaining({ id: terminal.id,
      workingDirectory: terminal.workingDirectory, environment: terminal.environment }), expect.any(Number), expect.any(Number), 'w');
    expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({
      terminals: expect.arrayContaining([expect.objectContaining({ environment: terminal.environment })]),
    }));
  });

  it('stages editable proposals without saving or starting, and persists only selected validated items after confirmation', async () => {
    const requestId = service.beginRecognition('w');
    const review = service.propose(
      'w',
      requestId,
      JSON.stringify([draft, { ...draft, name: '后端', command: 'npm run server' }]),
    );
    expect(state.activeWorkspace()?.commonActions).toBeUndefined();
    expect(repository.save).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    service.editSuggestion('w', review.suggestions[0].id, { command: 'pnpm dev' });
    service.editSuggestion('w', review.suggestions[1].id, { selected: false });
    await service.confirm('w');
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);
    expect(state.activeWorkspace()?.commonActions?.[0].command).toBe('pnpm dev');
    expect(service.reviews()['w']).toBeUndefined();
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('keeps automatically identified directories and environments from AI review through confirmation and launch', async () => {
    const requestId = service.beginRecognition('w');
    const review = service.propose('w', requestId, JSON.stringify([
      { name: 'Web', command: 'pnpm dev', workingDirectory: './web', environment: { NODE_ENV: 'development', PORT: '4300' }, description: 'README and package.json' },
      { name: 'Build', command: 'pnpm build' },
    ]));
    expect(review.suggestions[0]).toMatchObject({ workingDirectory: 'D:/项目 with spaces/web', environment: { NODE_ENV: 'development', PORT: '4300' } });
    expect(review.suggestions[1]).toMatchObject({ workingDirectory: 'D:/项目 with spaces', environment: {} });
    expect(repository.save).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
    await service.confirm('w');
    const saved = state.activeWorkspace()!.commonActions![0];
    expect(saved).toMatchObject({ workingDirectory: 'D:/项目 with spaces/web', environment: { NODE_ENV: 'development', PORT: '4300' } });
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.run('w', saved.id);
    expect(gateway.start).toHaveBeenCalledWith(expect.objectContaining({ workingDirectory: saved.workingDirectory, environment: saved.environment }), 120, 30, 'w');
  });

  it('rejects cancelled or stale requests, invalid payloads and blank selections without side effects', async () => {
    const first = service.beginRecognition('w');
    service.discard('w');
    expect(() => service.propose('w', first, JSON.stringify([draft]))).toThrow();
    const current = service.beginRecognition('w');
    expect(() => service.propose('w', first, '[]')).toThrow();
    expect(() => service.propose('w', current, '{}')).toThrow();
    expect(() =>
      service.propose('w', current, JSON.stringify([{ ...draft, command: '' }])),
    ).toThrow();
    const review = service.propose('w', current, JSON.stringify([draft]));
    service.editSuggestion('w', review.suggestions[0].id, { selected: false });
    await expect(service.confirm('w')).rejects.toThrow();
    expect(repository.save).not.toHaveBeenCalled();
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('deduplicates confirmed commands and ignores AI supplied IDs and runtime bindings', async () => {
    const requestId = service.beginRecognition('w');
    service.propose(
      'w',
      requestId,
      JSON.stringify([{ ...draft, id: 'fake', terminalId: 'agent' }, draft]),
    );
    await service.confirm('w');
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);
    const saved = state.activeWorkspace()!.commonActions![0];
    expect(saved.id).not.toBe('fake');
    expect(saved.terminalId).toBeUndefined();
  });

  it('starts in its own shell, focuses an existing run, and stops/restarts using the terminal gateway', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'frontend' });
    const id = await service.run('w', 'frontend');
    expect(gateway.start).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        agentType: 'shell',
        commonActionId: 'frontend',
        command: draft.command,
        workingDirectory: draft.workingDirectory,
      }),
      120,
      30,
      'w',
    );
    gateway.liveTerminals.mockResolvedValue(new Map([[id, 0]]));
    expect(await service.run('w', 'frontend')).toBe(id);
    expect(gateway.start).toHaveBeenCalledTimes(1);
    await service.stop('w', 'frontend');
    expect(gateway.close).toHaveBeenCalledWith(id);
    expect(state.activeWorkspace()?.terminals[0].status).toBe('STOPPED');
    gateway.liveTerminals.mockResolvedValue(new Map());
    gateway.close.mockResolvedValue(undefined);
    repository.list.mockResolvedValue(state.workspaces());
    await state.initialize();
    await service.stop('w', 'frontend');
    const next = await service.run('w', 'frontend', true);
    expect(gateway.close).toHaveBeenCalledTimes(3);
    expect(next).not.toBe(id);
    expect(state.activeWorkspace()?.terminals).toHaveLength(1);
    expect(state.activeWorkspace()?.commonActions?.[0].terminalId).toBe(next);
  });

  it('waits for authoritative shutdown before restarting even when the liveness query is unavailable', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'frontend' });
    const previous = await service.run('w', 'frontend');
    gateway.liveTerminals.mockClear();
    gateway.liveTerminals.mockRejectedValue(new Error('snapshot unavailable'));
    let finishClose!: () => void;
    gateway.close.mockImplementationOnce(() => new Promise<void>((resolve) => { finishClose = resolve; }));
    const restarting = service.run('w', 'frontend', true);
    expect(gateway.close).toHaveBeenCalledWith(previous);
    expect(gateway.start).toHaveBeenCalledTimes(1);
    expect(state.activeWorkspace()?.terminals.some((item) => item.id === previous)).toBe(true);
    finishClose();
    const next = await restarting;
    expect(next).not.toBe(previous);
    expect(gateway.start).toHaveBeenCalledTimes(2);
    expect(gateway.liveTerminals).not.toHaveBeenCalled();
  });

  it('keeps a failed shutdown retryable without starting a duplicate process', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'frontend' });
    const previous = await service.run('w', 'frontend');
    gateway.close.mockRejectedValueOnce(new Error('shutdown denied'));
    await expect(service.run('w', 'frontend', true)).rejects.toThrow('shutdown denied');
    expect(state.activeWorkspace()?.terminals.some((item) => item.id === previous)).toBe(true);
    expect(state.activeWorkspace()?.commonActions?.[0].terminalId).toBe(previous);
    expect(service.busy().size).toBe(0);
    expect(gateway.start).toHaveBeenCalledTimes(1);
    const next = await service.run('w', 'frontend', true);
    expect(next).not.toBe(previous);
  });

  it('does not auto restart a saved project command when restoring workspaces', async () => {
    await service.save('w', { ...draft, id: 'frontend' });
    state.createTerminal({
      agentType: 'shell',
      commonActionId: 'frontend',
      command: draft.command,
    });
    repository.list.mockResolvedValue(state.workspaces());
    await state.initialize();
    expect(state.activeWorkspace()?.terminals[0].status).toBe('STOPPED');
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('never starts a stopped command when a remote viewer attaches, but adopts live command terminals', async () => {
    state.createTerminal({
      agentType: 'shell',
      commonActionId: 'frontend',
      command: draft.command,
    });
    const terminal = state.activeWorkspace()!.terminals[0];
    repository.list.mockResolvedValue(state.workspaces());
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = '{"version":"test","secure":true}';
    document.head.append(marker);
    await state.initialize();
    expect(state.activeWorkspace()?.terminals[0].status).toBe('STOPPED');
    repository.list.mockResolvedValue(state.workspaces());
    gateway.liveTerminals.mockResolvedValue(new Map([[terminal.id, 7]]));
    await state.initialize();
    expect(state.activeWorkspace()?.terminals[0]).toMatchObject({
      status: 'RUNNING',
      runtimeRevision: 7,
    });
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('cleans up a failed launch and releases its project lock', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'frontend' });
    gateway.start.mockRejectedValueOnce(new Error('bad cwd'));
    await expect(service.run('w', 'frontend')).rejects.toThrow('bad cwd');
    expect(state.activeWorkspace()?.terminals).toHaveLength(0);
    expect(service.busy().size).toBe(0);
    expect(state.activeWorkspace()?.commonActions?.[0].terminalId).toBeUndefined();
  });

  it('refuses control characters and relative working directories', () => {
    expect(() => validateCommonAction({ ...draft, command: 'npm dev\nrm file' })).toThrow();
    expect(() => validateCommonAction({ ...draft, workingDirectory: './web' })).toThrow();
    expect(
      validateCommonAction({ ...draft, workingDirectory: 'D:\\code dir' }).workingDirectory,
    ).toBe('D:\\code dir');
  });

  it('keeps a single pending recognition and ignores late phase updates after cancellation', () => {
    const requestId = service.beginRecognition('w', 'agent', 'starting');
    expect(() => service.beginRecognition('w', 'agent')).toThrow('正在识别');
    service.updateRecognition('w', requestId, { phase: 'reading' });
    expect(service.reviews()['w']).toMatchObject({
      terminalId: 'agent',
      phase: 'reading',
      waiting: true,
    });
    service.discard('w');
    service.updateRecognition('w', requestId, { waiting: false, error: 'late error' });
    expect(service.reviews()['w']).toBeUndefined();
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('shows only new unique suggestions while keeping their source Agent for progress navigation', async () => {
    await service.save('w', { ...draft, id: 'saved' });
    const requestId = service.beginRecognition('w', 'agent');
    const next = { ...draft, command: 'npm test' };
    const review = service.propose('w', requestId, JSON.stringify([draft, next, next]));
    expect(review.suggestions).toHaveLength(1);
    expect(review.duplicateCount).toBe(2);
    expect(review.terminalId).toBe('agent');
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('skips duplicate manual entries without overwriting the original name or saving again', async () => {
    await service.save('w', { ...draft, id: 'saved', category: 'develop' });
    await expect(
      service.save('w', { ...draft, id: 'copy', name: '副本', workingDirectory: 'd:\\项目 with spaces\\web\\' }),
    ).resolves.toBe('前端');
    expect(repository.save).toHaveBeenCalledTimes(1);
    await service.save('w', { ...draft, id: 'saved', name: '开发服务', category: 'develop' });
    expect(state.activeWorkspace()?.commonActions).toMatchObject([
      { id: 'saved', name: '开发服务', category: 'develop' },
    ]);
  });

  it('merges old entries at the first slot after restoring live consoles and leaves all terminals intact', async () => {
    const saved = {
      ...state.activeWorkspace()!,
      commonActions: [
        { ...draft, id: 'old', terminalId: 'stale' },
        { ...draft, id: 'other', environment: { PORT: '5000' } },
        { ...draft, id: 'dev', terminalId: 'live', name: '开发' },
        { ...draft, id: 'copy', terminalId: 'also-live' },
      ],
      terminals: [
        { id: 'stale', commonActionId: 'old', status: 'RUNNING' },
        { id: 'live', commonActionId: 'dev', status: 'STOPPED' },
        { id: 'also-live', commonActionId: 'copy', status: 'RUNNING' },
      ] as Workspace['terminals'],
    };
    repository.list.mockResolvedValue([saved]);
    gateway.liveTerminals.mockResolvedValue(new Map([['live', 1], ['also-live', 2]]));
    await state.initialize();
    const restored = state.activeWorkspace()!;
    expect(restored.commonActions).toEqual([saved.commonActions[2], saved.commonActions[1]]);
    expect(restored.terminals.map(({ id, status }) => [id, status])).toEqual([
      ['stale', 'STOPPED'], ['live', 'RUNNING'], ['also-live', 'RUNNING'],
    ]);
    expect(repository.saveAll).toHaveBeenLastCalledWith([restored]);
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.close).not.toHaveBeenCalled();
  });

  it('normalizes an incoming workspace without echoing a save and keeps an edit bound to its live terminal', async () => {
    const existing = { ...draft, id: 'dev', name: '开发服务', terminalId: 't' };
    state.applyExternalWorkspace({
      ...state.activeWorkspace()!,
      commonActions: [{ ...draft, id: 'old' }, { ...draft, id: 'build', command: 'build' }, existing],
      terminals: [{ id: 't', commonActionId: 'dev', status: 'RUNNING' }] as Workspace['terminals'],
    });
    expect(state.activeWorkspace()?.commonActions?.map((item) => item.id)).toEqual(['dev', 'build']);
    expect(repository.save).not.toHaveBeenCalled();
    repository.save.mockRejectedValueOnce(new Error('只读磁盘'));
    await expect(service.save('w', { ...draft, id: 'build' })).rejects.toThrow('只读磁盘');
    expect(state.activeWorkspace()?.commonActions).toHaveLength(2);
    expect(await service.save('w', { ...draft, id: 'build' })).toBe('开发服务');
    expect(state.activeWorkspace()?.commonActions).toEqual([existing]);
    expect(gateway.close).not.toHaveBeenCalled();
  });

  it('saves only visible slots in the new order, including after reload, without launching a command', async () => {
    const ids = ['a', 'hidden', 'b', 'c', 'd'];
    const entries = ids.map((id) => ({ ...draft, id, command: id }));
    await state.saveCommonActions('w', entries);
    await service.reorder('w', ['a', 'b', 'c'], 'a', 'c');
    const persisted = repository.save.mock.lastCall![0] as Workspace;
    expect(persisted.commonActions?.map((item) => item.id)).toEqual(['b', 'hidden', 'c', 'a', 'd']);
    expect(entries.map((item) => item.id)).toEqual(ids);
    repository.list.mockResolvedValue([persisted]);
    await state.reloadFromRepository();
    await service.reorder('w', ['b', 'c', 'a'], 'a', 'b');
    expect(state.activeWorkspace()?.commonActions).toEqual(entries);
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.close).not.toHaveBeenCalled();
  });

  it('ignores a no-op, rejects a stale drop and restores the original order if writing fails', async () => {
    const entries = ['a', 'b'].map((id) => ({ ...draft, id, command: id }));
    await state.saveCommonActions('w', entries);
    repository.save.mockClear();
    await service.reorder('w', ['a', 'b'], 'b', 'b');
    await expect(service.reorder('w', ['b', 'a'], 'a', 'b')).rejects.toThrow('列表已变化');
    await expect(service.reorder('w', ['a', 'missing'], 'a', 'missing')).rejects.toThrow('列表已变化');
    expect(repository.save).not.toHaveBeenCalled();
    repository.save.mockRejectedValueOnce(new Error('磁盘不可写'));
    await expect(service.reorder('w', ['a', 'b'], 'a', 'b')).rejects.toThrow('磁盘不可写');
    expect(state.activeWorkspace()?.commonActions).toBe(entries);
    expect(service.busy().size).toBe(0);
    await service.reorder('w', ['a', 'b'], 'b', 'a');
    expect(state.activeWorkspace()?.commonActions).toEqual([entries[1], entries[0]]);
  });

  it('reports the number actually added when suggestions are edited into duplicates', async () => {
    const requestId = service.beginRecognition('w');
    const review = service.propose(
      'w',
      requestId,
      JSON.stringify([draft, { ...draft, command: 'npm test' }]),
    );
    service.editSuggestion('w', review.suggestions[1].id, { command: draft.command });
    expect(await service.confirm('w')).toBe(1);
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);
  });

  it('keeps editable suggestions and releases the lock when persistence fails', async () => {
    const requestId = service.beginRecognition('w');
    service.propose('w', requestId, JSON.stringify([{ ...draft, category: 'test' }]));
    repository.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(service.confirm('w')).rejects.toThrow('disk full');
    expect(service.reviews()['w'].suggestions).toHaveLength(1);
    expect(service.busy().size).toBe(0);
    expect(state.activeWorkspace()?.commonActions).toBeUndefined();
    expect(await service.confirm('w')).toBe(1);
    expect(state.activeWorkspace()?.commonActions?.[0].category).toBe('test');
  });

  it('marks background starts running without waiting for a mounted console and preserves fast exits', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    await service.save('w', { ...draft, id: 'dev' });
    const id = await service.run('w', 'dev');
    expect(state.activeWorkspace()?.terminals.find((item) => item.id === id)?.status).toBe(
      'RUNNING',
    );
    gateway.start.mockImplementationOnce(async (terminal) => {
      state.markTerminalExited(terminal.id, 'COMPLETED');
      return { attached: false, runtimeRevision: 0, cols: 120, rows: 30 };
    });
    const completed = await service.run('w', 'dev', true);
    expect(state.activeWorkspace()?.terminals.find((item) => item.id === completed)?.status).toBe(
      'COMPLETED',
    );
    repository.list.mockResolvedValue(state.workspaces());
    await state.initialize();
    expect(state.activeWorkspace()?.terminals[0].status).toBe('COMPLETED');
  });

  it('adds validated actions directly without a recognition session, deduplicating and never auto-starting', async () => {
    const first = await service.addActions(
      'w',
      JSON.stringify([
        {
          id: 'ai-supplied-id',
          terminalId: 'agent-terminal',
          name: '前端开发',
          command: 'pnpm dev',
          workingDirectory: './web',
          environment: { PORT: '4300' },
          category: 'develop',
          description: 'web/package.json scripts.dev',
        },
        {
          name: '重复项',
          command: 'pnpm dev',
          workingDirectory: './web',
          environment: { PORT: '4300' },
        },
      ]),
      { pinned: true },
    );

    expect(first.added).toHaveLength(1);
    expect(first.skippedDuplicates).toBe(1);
    expect(first.totalActions).toBe(1);
    expect(first.added[0]).toMatchObject({
      name: '前端开发',
      command: 'pnpm dev',
      workingDirectory: 'D:/项目 with spaces/web',
      environment: { PORT: '4300' },
      category: 'develop',
      pinned: true,
    });
    expect(first.added[0].id).not.toBe('ai-supplied-id');
    expect(first.added[0].terminalId).toBeUndefined();
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);
    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(repository.flush).toHaveBeenCalledTimes(1);
    expect(gateway.start).not.toHaveBeenCalled();

    const second = await service.addActions(
      'w',
      JSON.stringify([
        {
          name: '前端开发副本',
          command: 'pnpm dev',
          workingDirectory: './web',
          environment: { PORT: '4300' },
        },
        {
          name: '后端测试',
          command: 'cargo test',
        },
      ]),
    );
    expect(second.added).toHaveLength(1);
    expect(second.added[0].workingDirectory).toBe('D:/项目 with spaces');
    expect(second.added[0].pinned).toBeUndefined();
    expect(second.skippedDuplicates).toBe(1);
    expect(second.totalActions).toBe(2);
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('updates an existing saved action in place while preserving its terminal binding and resolving relative paths', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    const { added } = await service.addActions(
      'w',
      JSON.stringify([
        {
          name: '前端开发',
          command: 'npm run dev',
          workingDirectory: './web',
          environment: { PORT: '4300', NODE_ENV: 'development' },
          category: 'develop',
          description: 'initial',
        },
        {
          name: '后端测试',
          command: 'cargo test',
          category: 'test',
        },
      ]),
      { pinned: true },
    );
    const id = added[0].id;
    const runningTerminalId = await service.run('w', id);
    gateway.start.mockClear();
    gateway.close.mockClear();

    const updated = await service.updateAction('w', id, {
      name: '前端开发 (Vite)',
      command: 'pnpm dev',
      workingDirectory: './apps/web',
      environment: {},
      description: 'switched to pnpm',
      pinned: false,
    });
    expect(updated.merged).toBe(false);
    expect(updated.action).toMatchObject({
      id,
      terminalId: runningTerminalId,
      name: '前端开发 (Vite)',
      command: 'pnpm dev',
      workingDirectory: 'D:/项目 with spaces/apps/web',
      category: 'develop',
      description: 'switched to pnpm',
    });
    expect(updated.action.environment).toBeUndefined();
    expect(updated.action.pinned).toBeUndefined();
    expect(gateway.start).not.toHaveBeenCalled();
    expect(gateway.close).not.toHaveBeenCalled();

    // Updating to match an existing duplicate merges cleanly without losing the surviving action.
    const merged = await service.updateAction('w', added[1].id, {
      command: 'pnpm dev',
      workingDirectory: './apps/web',
      environment: {},
    });
    expect(merged.merged).toBe(true);
    expect(merged.action.id).toBe(id);
    expect(state.activeWorkspace()?.commonActions).toHaveLength(1);

    await expect(service.updateAction('w', 'missing', { name: 'X' })).rejects.toThrow('不存在');
  });
});
