import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { globalNoticeKey } from './core/models/terminal-notifications';
import { AgentService } from './core/services/agent.service';
import { RemoteConnectionService } from './core/services/remote-connection.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { AppStateService } from './core/services/app-state.service';
import { TodoService } from './core/services/todo.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('desktop work center integration', () => {
  let app: App;
  let state: AppStateService;
  let todos: TodoService;
  let origin: string;
  let target: string;

  function entry(id: string) {
    return app['workCenter'].overview().items.find((row) => row.destination.id === id)!;
  }

  function createTask() {
    return todos.createTask(target, {
      projectId: todos.projectsFor(target)[0].id,
      title: 'Review the preview',
      description: 'Inspect',
      acceptanceCriteria: 'Does not scroll to the end',
      agentType: 'codex',
      priority: 'high',
      workingDirectory: '',
      profileId: 'test',
      modelName: '',
    })!;
  }

  beforeEach(async () => {
    localStorage.clear();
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
    todos = TestBed.inject(TodoService);
    origin = (await state.createWorkspace('Source', 'D:/one'))!.id;
    target = (await state.createWorkspace('Destination', 'D:/two'))!.id;
    await todos.initialize(state.workspaces());
    app['workspacesLoaded'].set(true);
    state.createTerminal({ id: 'one', agentType: 'shell' }, origin);
    state.createTerminal({ id: 'two', agentType: 'codex' }, origin);
    state.createTerminal({ id: 'three', agentType: 'claude', name: 'Review' }, target);
    state.createTerminal({ id: 'four', agentType: 'codex' }, target);
    app['selectSidebarTerminal']({ workspaceId: origin, terminalId: 'one' });
    TestBed.tick();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('does not finish a paste or send Enter after a quick reconnect', async () => {
    const remote = TestBed.inject(RemoteConnectionService);
    const gateway = TestBed.inject(TerminalGatewayService);
    const write = vi.spyOn(gateway, 'write').mockImplementation(async () => {
      remote.connectionEpoch.update((epoch) => epoch + 1);
    });
    await expect(app['writeTerminalSequence']('two', ['draft', '\r'])).rejects.toMatchObject({
      completedWrites: 1,
      notSent: true,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'two' }), 'draft', {
      guardRuntimeRevision: true,
    });
  });

  it.each(['directory', 'workspace', 'connection'])(
    'drops a prepared memory launch after a %s change',
    async (what) => {
      const before = state
        .workspaces()
        .flatMap((workspace) => workspace.terminals.map((tab) => tab.id));
      app['selectedTerminalDirectory'].set('D:/one');
      const prepare = vi
        .spyOn(TestBed.inject(AgentService), 'prepareLaunch')
        .mockImplementation(async () => {
          if (what === 'directory') app['selectedTerminalDirectory'].set('D:/other');
          if (what === 'workspace')
            app['selectSidebarTerminal']({ workspaceId: target, terminalId: 'three' });
          if (what === 'connection')
            TestBed.inject(RemoteConnectionService).connectionEpoch.update((e) => e + 1);
          return { command: 'claude', executablePath: 'claude' };
        });
      await app['launchClaude']({ name: 'Memory test', personalMemory: 'Only in the origin' });
      expect(prepare).toHaveBeenCalledOnce();
      expect(
        state.workspaces().flatMap((workspace) => workspace.terminals.map((tab) => tab.id)),
      ).toEqual(before);
      expect(app['launchingClaude']()).toBe(false);
    },
  );

  it('returns from a successful diagnosis to the exact cross-workspace task and ignores stale terminal IDs', () => {
    const task = createTask();
    const originTask = { kind: 'task', workspaceId: target, id: task.id } as const;
    app['openDiagnostics']({
      source: 'work-center',
      returnTo: originTask,
      focusChecks: ['account', 'network'],
    });
    expect(app['settingsInitialTab']()).toBe('diagnostics');
    expect(app['diagnosticContext']()?.returnTo).toEqual(originTask);
    app['returnToIssue'](originTask);
    TestBed.tick();
    expect(app['settingsOpen']()).toBe(false);
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(app['workDetailRequest']()?.destination).toEqual({ kind: 'task', id: task.id });
    const open = vi.spyOn(
      app as unknown as { openTodoTerminal(id: string): void },
      'openTodoTerminal',
    );
    app['returnToIssue']({ kind: 'terminal', workspaceId: target, id: 'one' });
    expect(open).not.toHaveBeenCalled();
  });

  it('reads only the prompt visited from the sidebar and retires it when Claude resumes', () => {
    const center = app['workCenter'];
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    app['selectSidebarTerminal']({ workspaceId: target, terminalId: 'three' });
    expect(center.unreadTerminalIds()).toEqual(new Set(['four']));
    expect(center.count()).toBe(2);
    app['handleTerminalStatus']({ terminalId: 'three', status: 'THINKING' });
    expect(entry('three').group).toBe('running');
    expect(center.count()).toBe(1);
    app['selectWorkspace'](origin);
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    expect(center.unreadCount()).toBe(2);
    app['selectSidebarWorkspace'](target);
    expect(center.unreadTerminalIds()).toEqual(new Set(['four']));
  });

  it('registers desktop restores before the boards load and leaves adopted terminals alone', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.spyOn(state, 'initialize').mockResolvedValue(undefined);
    vi.spyOn(state, 'isAdoptedTerminal').mockImplementation((id) => id === 'one');
    const stopped = new Error('Stop at task board loading');
    vi.spyOn(
      app as unknown as { loadTaskBoards(): Promise<void> },
      'loadTaskBoards',
    ).mockRejectedValueOnce(stopped);
    await expect(app['startWorkbench']()).rejects.toBe(stopped);
    expect(entry('one')).toMatchObject({ status: 'STARTING', group: 'running' });
    expect(entry('three')).toMatchObject({ status: 'WAITING_RESTORE', group: 'other' });
  });

  it('tracks queued restores across workspaces and opens a failed restore for manual retry', async () => {
    const restore = app['restore'];
    const center = app['workCenter'];
    const workspace = state.workspaces().find((w) => w.id === target)!;
    const terminal = workspace.terminals.find((t) => t.id === 'three')!;
    const prepare = vi.fn(async () => true).mockResolvedValueOnce(false);
    restore.setMode('on-demand');
    restore.begin(workspace.terminals, prepare);
    expect(entry('three')).toMatchObject({ group: 'other', status: 'WAITING_RESTORE' });
    expect(entry('four').group).toBe('other');
    expect(entry('one')).toMatchObject({ group: 'running', status: 'STARTING' });
    expect(center.unreadCount()).toBe(0);
    expect(prepare).not.toHaveBeenCalled();

    restore.update(state.workspaces(), workspace, ['three'], 'three');
    expect(restore.state(terminal)).toBe('preparing');
    expect(entry('three').status).toBe('WAITING_RESTORE');
    await vi.waitFor(() => expect(entry('three').status).toBe('RESTORE_FAILED'));
    const failed = entry('three');
    expect(failed.group).toBe('attention');
    expect(center.count()).toBe(1);
    expect(center.unreadCount()).toBe(1);
    app['openWorkItem'](failed);
    TestBed.tick();
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(state.activeTerminal()?.id).toBe('three');
    expect(prepare).toHaveBeenCalledOnce();
    expect(center.unreadCount()).toBe(0);
    expect(center.count()).toBe(1);

    restore.retry(terminal);
    await vi.waitFor(() => expect(restore.state(terminal)).toBeUndefined());
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(entry('three')).toMatchObject({ group: 'running', status: 'STARTING' });
    expect(entry('four').status).toBe('WAITING_RESTORE');
    expect(center.count()).toBe(0);
    expect(center.resolve(failed)).toBeUndefined();
    state.updateTerminalStatus('three', 'IDLE');
    expect(entry('three').group).toBe('other');
  });

  it('switches to a named project only on explicit action and rejects stale selections', () => {
    app['switchWorkProject']({ id: target, name: 'Old name' });
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(app['projectPanel']()).toBeNull();
    app['switchWorkProject']({ id: target, name: 'Destination' });
    TestBed.tick();
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(app['projectPanel']()?.page).toBe('notes');
    app['projectPanel'].set(null);
    app['returnFromWorkCenter']();
    expect(state.activeWorkspace()?.id).toBe(origin);
  });

  it('opens a new template task in its own workspace only and never starts it', () => {
    const task = createTask();
    app['openProjectPanel']({ page: 'workflows' });
    app['openProjectTask'](task.id);
    expect(app['workDetailRequest']()).toBeNull();
    expect(app['projectPanel']()).toBeTruthy();
    app['selectWorkspace'](target);
    TestBed.tick();
    app['openProjectPanel']({ page: 'workflows' });
    app['openProjectTask'](task.id);
    TestBed.tick();
    expect(app['workDetailRequest']()?.destination).toEqual({ kind: 'task', id: task.id });
    expect(app['projectPanel']()).toBeNull();
    expect(todos.task(task.id)?.stage).toBe('todo');
  });

  it('opens a cross-project approval without answering it, then restores the focused split', () => {
    app['dock'].arrange('columns');
    app['selectTerminal']('two');
    TestBed.tick();
    const original = structuredClone(app['dock'].layout());
    expect(app['dock'].insets().size).toBe(2);
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    const item = entry('three');
    app['globalNoticeOpen'].set(true);
    app['openWorkItem'](item);
    TestBed.tick();
    expect(app['globalNoticeOpen']()).toBe(false);
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(state.activeTerminal()).toMatchObject({ id: 'three', status: 'WAITING_APPROVAL' });
    expect(app['workCenter'].viewed().has(item.key)).toBe(true);
    expect(app['workCenter'].count()).toBe(1);
    expect(app['globalTerminalNotices']()).toHaveLength(1);
    app['returnFromWorkCenter']();
    TestBed.tick();
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(state.activeTerminal()?.id).toBe('two');
    expect(app['dock'].layout()).toEqual(original);
    expect(app['workCenter'].count()).toBe(1);
  });

  it('shares bulk read state with the bell without changing terminals, tasks, focus or awaiting work', () => {
    const center = app['workCenter'];
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    state.updateTerminalStatus('four', 'COMPLETED');
    const task = createTask();
    todos.markCompleted(task.id);
    const board = todos.task(task.id);
    const notices = app['globalTerminalNotices']();
    app['globalNoticeOpen'].set(true);
    expect(center.unreadCount()).toBe(3);
    expect(center.count()).toBe(2);
    app['markWorkRead'](app['noticeUnreadKeys']());
    expect(app['markedRead']()).toBe(2);
    expect(app['noticeUnreadKeys']()).toEqual([]);
    expect(center.unreadTerminalIds().size).toBe(0);
    expect(center.unreadCount()).toBe(1);
    center.markRead([entry(task.id).key]);
    expect(center.unreadCount()).toBe(0);
    expect(center.count()).toBe(2);
    expect(todos.task(task.id)).toEqual(board);
    expect(app['globalTerminalNotices']()).toEqual(notices);
    expect(entry('three').status).toBe('WAITING_APPROVAL');
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(app['globalNoticeOpen']()).toBe(true);
  });

  it('never marks a newer occurrence read when a rendered batch is stale', () => {
    const center = app['workCenter'];
    state.updateTerminalStatus('three', 'WAITING_INPUT');
    state.updateTerminalStatus('four', 'COMPLETED');
    const batch = app['noticeUnreadKeys']();
    expect(batch).toHaveLength(2);
    state.updateTerminalStatus('three', 'RUNNING');
    state.updateTerminalStatus('three', 'WAITING_INPUT');
    app['markWorkRead'](batch);
    expect(app['markedRead']()).toBe(1);
    expect(center.unreadTerminalIds()).toEqual(new Set(['three']));
    expect(center.viewed()).toEqual(new Set([entry('four').key]));
    expect(center.markRead(batch)).toBe(0);
    expect(center.unreadCount()).toBe(1);
    expect(app['noticeUnreadKeys']()).toEqual([entry('three').key]);
  });

  it('reads only the selected occurrence from the bell or work center and never clears a waiting status', () => {
    const center = app['workCenter'];
    state.updateTerminalStatus('three', 'COMPLETED');
    state.updateTerminalStatus('four', 'WAITING_APPROVAL');
    expect(center.unreadCount()).toBe(2);
    expect(center.count()).toBe(1);
    const completion = app['globalTerminalNotices']().find(
      (notice) => notice.terminalId === 'three',
    )!;
    app['openGlobalTerminalNotice'](completion);
    TestBed.tick();
    expect(center.unreadTerminalIds()).toEqual(new Set(['four']));
    expect(center.unreadCount()).toBe(1);
    app['openWorkItem'](entry('four'));
    TestBed.tick();
    expect(center.unreadCount()).toBe(0);
    expect(center.count()).toBe(1);
    expect(state.activeTerminal()?.status).toBe('WAITING_APPROVAL');
    state.updateTerminalStatus('three', 'RUNNING');
    expect(center.unreadCount()).toBe(0);
    state.updateTerminalStatus('three', 'COMPLETED');
    expect(center.unreadCount()).toBe(1);
    app['openGlobalTerminalNotice'](completion);
    expect(center.unreadCount()).toBe(1);
    expect(center.unreadTerminalIds()).toEqual(new Set(['three']));
  });

  it('retains a wait across duplicate hooks and ignores late events without resetting elapsed time', () => {
    const time = Date.now() + 20;
    const hook = (eventType: string, createdAt: number) =>
      state.applyAgentEvent({
        eventKey: 'event-' + createdAt,
        agentType: 'claude',
        terminalId: 'three',
        nativeSessionId: 'session-a',
        eventType,
        detail: {},
        createdAt,
      });
    hook('approval.required', time);
    const initial = entry('three');
    app['workCenter'].resolve(initial);
    hook('approval.required', time + 30);
    hook('task.completed', time + 10);
    expect(entry('three')).toMatchObject({
      status: 'WAITING_APPROVAL',
      key: initial.key,
      since: time,
    });
    expect(app['workCenter'].viewed().has(initial.key)).toBe(true);
    expect(app['workCenter'].count()).toBe(1);
  });

  it('distinguishes explicit provider timeouts from human input without changing old terminal statuses', () => {
    const now = Date.now() + 50;
    const event = {
      terminalId: 'three',
      agentType: 'claude' as const,
      eventKey: 'timeout',
      eventType: 'agent.timeout',
      createdAt: now,
      detail: {},
    };
    state.applyAgentEvent(event);
    const timeout = entry('three');
    expect(timeout.status).toBe('TIMEOUT');
    expect(app['globalTerminalNotices']()[0].status).toBe('WAITING_INPUT');
    state.applyAgentEvent({
      ...event,
      eventKey: 'question',
      eventType: 'user.input.required',
      createdAt: now + 1,
    });
    expect(entry('three').status).toBe('WAITING_INPUT');
    expect(app['workCenter'].resolve(timeout)).toBeUndefined();
  });

  it('retains a Codex question during parallel tool calls while another answer is pending', () => {
    const now = Date.now() + 50;
    const event = {
      terminalId: 'four',
      agentType: 'codex' as const,
      eventKey: 'input',
      eventType: 'user.input.required',
      createdAt: now,
      detail: {},
    };
    app['applyAgentEvent'](event);
    const prompt = entry('four');
    app['applyAgentEvent']({
      ...event,
      eventKey: 'tool',
      eventType: 'tool.started',
      createdAt: now + 10,
      detail: { input_pending: true },
    });
    expect(entry('four').key).toBe(prompt.key);
    expect(app['workCenter'].count()).toBe(1);
    app['applyAgentEvent']({
      ...event,
      eventKey: 'resume',
      eventType: 'agent.thinking',
      createdAt: now + 20,
    });
    expect(app['workCenter'].count()).toBe(0);
  });

  it('separates consecutive questions even within a single clock tick and rejects the old selection', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    const first = entry('four');
    app['workCenter'].resolve(first);
    state.updateTerminalStatus('four', 'RUNNING');
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    const second = entry('four');
    expect(second.key).not.toBe(first.key);
    expect(app['workCenter'].viewed().size).toBe(0);
    expect(app['workCenter'].count()).toBe(1);
    const warn = vi.spyOn(app as unknown as { workItemChanged(): void }, 'workItemChanged');
    app['openWorkItem'](first);
    expect(warn).toHaveBeenCalledOnce();
    expect(state.activeWorkspace()?.id).toBe(origin);
    app['openWorkItem'](second);
    expect(state.activeTerminal()?.id).toBe('four');
  });

  it('never redirects a stale entry to a new process or a new terminal with the same label', () => {
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    const old = entry('three');
    const oldNotice = app['globalTerminalNotices']()[0];
    state.adoptTerminalRuntime('three', 4);
    expect(app['workCenter'].resolve(old)).toBeUndefined();
    app['openGlobalTerminalNotice'](oldNotice);
    app['clearTerminalNotice'](oldNotice);
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(entry('three').status).toBe('WAITING_APPROVAL');
    const restarted = entry('three');
    state.removeTerminal('three');
    state.createTerminal({ id: 'another', agentType: 'claude', name: 'Review' }, target);
    state.updateTerminalStatus('another', 'WAITING_APPROVAL');
    app['openWorkItem'](restarted);
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(app['workCenter'].count()).toBe(1);
    expect(app['workCenter'].viewed().size).toBe(0);
  });

  it('rejects an obsolete notice if another window changed sessions without changing status', () => {
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    const old = app['globalTerminalNotices']()[0];
    const workspace = state.workspaces().find((w) => w.id === target)!;
    state.applyExternalWorkspace({
      ...workspace,
      terminals: workspace.terminals.map((t) =>
        t.id === 'three' ? { ...t, nativeSessionId: 'new-session' } : t,
      ),
    });
    app['clearTerminalNotice'](old);
    app['openGlobalTerminalNotice'](old);
    expect(entry('three').status).toBe('WAITING_APPROVAL');
    expect(state.activeWorkspace()?.id).toBe(origin);
  });

  it('does not change workspaces on return if the original process was replaced', () => {
    app['openWorkItem'](entry('three'));
    state.adoptTerminalRuntime('one', 5);
    app['returnFromWorkCenter']();
    expect(state.activeTerminal()?.id).toBe('three');
    expect(app['workOrigin']()).toBeNull();
  });

  it('uses the board for reviews, cancelling pending requests after leaving the tab', () => {
    const task = createTask();
    todos.markCompleted(task.id);
    const review = entry(task.id);
    app['openWorkItem'](review);
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(app['workspaceView']()).toBe('tasks');
    expect(app['workDetailRequest']()?.key).toBe(review.key);
    expect(todos.task(task.id)?.stage).toBe('completed');
    app['selectTerminal']('four');
    TestBed.tick();
    expect(app['workDetailRequest']()).toBeNull();
    todos.verifyTask(task.id);
    expect(app['workCenter'].resolve(review)).toBeUndefined();
    expect(app['workCenter'].count()).toBe(0);
  });

  it('keeps rows in other workspaces stable when one workspace changes', () => {
    const task = createTask();
    todos.markCompleted(task.id);
    const review = entry(task.id);
    const terminal = entry('one');
    state.updateTerminalStatus('one', 'WAITING_INPUT');
    expect(entry('one')).not.toBe(terminal);
    expect(entry(task.id)).toBe(review);
    const question = entry('one');
    todos.verifyTask(task.id);
    expect(entry(task.id)).toBeUndefined();
    expect(entry('one')).toBe(question);
  });

  it('does not recalculate the overview or clear a question on background output', () => {
    const task = createTask();
    todos.beginExecution(task.id, { terminalId: 'four' });
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    const old = app['workCenter'].overview();
    for (let i = 0; i < 20; i++) todos.captureTerminalOutput('four', 'private ' + i);
    expect(app['workCenter'].overview()).toBe(old);
    expect(entry('four').title).toBe(task.title);
    expect(app['workCenter'].count()).toBe(1);
    expect(todos.task(task.id)?.outputTail).toContain('private 19');
    expect(JSON.stringify(old)).not.toContain('private');
  });

  it('keeps a valid notification navigable but will not follow a resolved notification', () => {
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    const notice = app['globalTerminalNotices']()[0];
    app['openGlobalTerminalNotice'](notice);
    expect(state.activeTerminal()?.id).toBe('three');
    expect(app['workCenter'].viewed().has(entry('three').key)).toBe(true);
    app['selectWorkspace'](origin);
    state.updateTerminalStatus('three', 'RUNNING');
    app['openGlobalTerminalNotice'](notice);
    expect(state.activeWorkspace()?.id).toBe(origin);
  });

  it('prevents an old floating notice from opening or dismissing the next prompt', () => {
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    const first = app['globalTerminalNotices']()[0];
    const oldId = 'terminal:' + globalNoticeKey(first);
    app['openAttentionBanner'](first);
    expect(app['attentionBanner']()).toBeNull();
    app['returnFromWorkCenter']();
    state.updateTerminalStatus('four', 'RUNNING');
    state.updateTerminalStatus('four', 'WAITING_INPUT');
    expect(app['attentionBanner']()?.target.terminalId).toBe('four');
    app['openNotifiedTerminal']('four', target, oldId);
    app['clearTerminalNotice'](first);
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(entry('four').status).toBe('WAITING_INPUT');
    expect(app['workCenter'].count()).toBe(1);
    expect(app['workCenter'].viewed().size).toBe(0);
    const second = app['globalTerminalNotices']()[0];
    expect(globalNoticeKey(second)).not.toBe(globalNoticeKey(first));
    app['openNotifiedTerminal']('four', target, 'terminal:' + globalNoticeKey(second));
    expect(state.activeTerminal()?.id).toBe('four');
    expect(app['workCenter'].viewed().has(entry('four').key)).toBe(true);
  });

  it('opens live work on a standalone server without exposing local project records', () => {
    Object.assign(app, { remoteMode: true, standaloneServer: true });
    state.updateTerminalStatus('three', 'WAITING_INPUT');
    expect(app['workCenterEnabled']).toBe(true);
    expect(app['projectIdentity']()).toBe('');
    app['openProjectPanel']();
    expect(app['projectPanel']()).toBe(null);
    app['openWorkItem'](entry('three'));
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(app['activeTerminalId']()).toBe('three');
  });

  it('disables the local work center on remote and read-only views, including a stale click', () => {
    const item = entry('three');
    const modes = app as unknown as { remoteMode: boolean };
    modes.remoteMode = true;
    expect(app['workCenterEnabled']).toBe(false);
    app['openWorkItem'](item);
    modes.remoteMode = false;
    vi.spyOn(app['remoteConnection'], 'readOnly').mockReturnValue(true);
    expect(app['workCenterEnabled']).toBe(false);
    app['openWorkItem'](item);
    expect(state.activeWorkspace()?.id).toBe(origin);
    expect(app['workCenter'].viewed().size).toBe(0);
  });

  it('recovers failed board reads without blocking terminals or restarting the application', async () => {
    const read = vi.spyOn(todos, 'initialize').mockRejectedValueOnce(new Error('private path'));
    const startup = vi.spyOn(state, 'initialize');
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    await app['loadTaskBoards']();
    expect(app['workProblem']()).toBe('tasks');
    const ensure = vi.spyOn(todos, 'ensureWorkspace');
    app['openWorkItem'](entry('three'));
    expect(state.activeTerminal()?.id).toBe('three');
    expect(ensure).not.toHaveBeenCalled();
    await app['retryWorkCenter']();
    expect(read).toHaveBeenCalledTimes(2);
    expect(startup).not.toHaveBeenCalled();
    expect(app['workProblem']()).toBeNull();
  });

  it('blocks a merge before any workspace is moved if either task board is unreadable', async () => {
    const merge = vi.spyOn(state, 'mergeWorkspaces');
    app['workspacePendingMerge'].set(state.activeWorkspace());
    for (const id of [origin, target]) {
      todos['unreadable'].set(new Set([id]));
      await app['confirmWorkspaceMerge'](target);
    }
    expect(merge).not.toHaveBeenCalled();
    expect(state.workspaces()).toHaveLength(2);
  });

  it('reopens the overview after selecting a notice from the bell without clearing other reminders', () => {
    state.updateTerminalStatus('three', 'WAITING_APPROVAL');
    state.updateTerminalStatus('four', 'COMPLETED');
    app['toggleWorkCenter']();
    app['showNoticeList'].set(true);
    app['openGlobalTerminalNotice'](app['globalTerminalNotices']()[0]);
    TestBed.tick();
    expect(app['globalNoticeOpen']()).toBe(false);
    app['toggleWorkCenter']();
    expect(app['globalNoticeOpen']()).toBe(true);
    expect(app['showNoticeList']()).toBe(false);
    expect(app['workCenter'].unreadTerminalIds()).toEqual(new Set(['four']));
    expect(app['workCenter'].count()).toBe(1);
  });

  it('toggles the work center with Ctrl+Shift+K and opens common actions from server queue', () => {
    expect(app['globalNoticeOpen']()).toBe(false);
    const shortcut = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    app['handleWindowKeydown'](shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
    expect(app['globalNoticeOpen']()).toBe(true);

    app['openQueueCommonActions'](target);
    expect(state.activeWorkspace()?.id).toBe(target);
    expect(app['workspaceView']()).toBe('common-actions');
  });
});
