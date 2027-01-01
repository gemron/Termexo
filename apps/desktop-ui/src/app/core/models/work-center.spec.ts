import { describe, expect, it } from 'vitest';
import type { TodoTask, TodoWorkspaceSnapshot } from './todo.models';
import { collectWork, taskItem } from './work-center';
import type { AgentType, TerminalSession, TerminalStatus, Workspace } from './workspace.models';

function terminal(
  id: string,
  status: TerminalStatus,
  agentType: AgentType = 'codex',
): TerminalSession {
  return {
    id,
    status,
    agentType,
    name: 'Terminal ' + id,
    shell: 'bash',
    model: '',
    branch: 'main',
    workingDirectory: '/private/path',
  };
}

function workspace(id: string, ...terminals: TerminalSession[]): Workspace {
  return {
    id,
    name: 'Project ' + id,
    projectPath: '/private/path',
    projectType: 'Local',
    activeBranch: 'main',
    favorite: false,
    lastOpenedAt: 1,
    layout: 'single',
    terminals,
  };
}

function task(fields: Partial<TodoTask> = {}): TodoTask {
  return {
    id: 'job',
    workspaceId: 'w',
    projectId: 'project',
    title: 'Fix preview',
    description: 'private',
    acceptanceCriteria: 'private',
    priority: 'high',
    stage: 'executing',
    sortOrder: 1,
    agentType: 'codex',
    profileId: 'private',
    modelName: '',
    terminalId: 'term',
    executionState: 'running',
    promptDeliveryState: 'delivered',
    attempts: 1,
    recurring: false,
    runCount: 0,
    validations: [],
    createdAt: 10,
    startedAt: 20,
    updatedAt: 30,
    outputTail: 'private',
    lastError: 'private',
    ...fields,
  };
}

function board(...tasks: TodoTask[]): Record<string, TodoWorkspaceSnapshot> {
  return { w: { version: 1, workspaceId: 'w', tasks, projects: [] } };
}

const unknownTime = () => undefined;

describe('local work overview', () => {
  it('routes an uncertain task to attention only once, even with a live terminal', () => {
    const item = task({ promptDeliveryState: 'unconfirmed', promptOperationId: 'one' });
    const overview = collectWork([workspace('w', terminal('term','THINKING'))],board(item),unknownTime);
    expect(overview.attention).toBe(1);
    expect(overview.items).toMatchObject([{status:'UNCONFIRMED',destination:{kind:'task',id:item.id}}]);
    expect(collectWork([workspace('w')],board(item),unknownTime).attention).toBe(1);
  });

  it('finds three actionable terminals out of twenty across three projects, longest wait first', () => {
    const agents: AgentType[] = [
      'codex',
      'claude',
      'grok',
      'pi',
      'amp',
      'kimi',
      'opencode',
      'antigravity',
      'shell',
    ];
    const all = Array.from({ length: 20 }, (_, i) =>
      terminal(
        String(i),
        i === 2 ? 'WAITING_INPUT' : i === 10 ? 'WAITING_APPROVAL' : i === 17 ? 'FAILED' : 'RUNNING',
        agents[i % agents.length],
      ),
    );
    const spaces = [
      workspace('a', ...all.slice(0, 7)),
      workspace('b', ...all.slice(7, 14)),
      workspace('c', ...all.slice(14)),
    ];
    const result = collectWork(spaces, {}, (id) => ({ since: 20 - Number(id), sequence: 1 }));
    expect(result.attention).toBe(3);
    expect(result.items).toHaveLength(20);
    expect(new Set(result.items.map((item) => item.agentType))).toEqual(new Set(agents));
    expect(
      result.items.slice(0, 3).map((row) => [row.workspaceId, row.destination.id, row.status]),
    ).toEqual([
      ['c', '17', 'FAILED'],
      ['b', '10', 'WAITING_APPROVAL'],
      ['a', '2', 'WAITING_INPUT'],
    ]);
  });

  it('does not use an old status clock or task start time for a pending or failed restore', () => {
    const saved = terminal('term', 'STARTING');
    for (const status of ['WAITING_RESTORE', 'RESTORE_FAILED'] as const) {
      const result = collectWork(
        [workspace('w', saved)],
        board(task()),
        () => ({ since: 10, sequence: 1 }),
        new Set(),
        () => status,
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({ status, since: undefined, title: 'Fix preview' });
      expect(saved.status).toBe('STARTING');
    }
  });

  it('never infers a question, success or an elapsed time from an idle or disconnected process', () => {
    const result = collectWork(
      [
        workspace(
          'w',
          terminal('term', 'IDLE'),
          terminal('lost', 'DISCONNECTED'),
          terminal('closed', 'STOPPED'),
        ),
      ],
      board(task({ executionState: 'waiting' })),
      unknownTime,
    );
    expect(result.attention + result.review).toBe(0);
    expect(result.items.every((row) => row.group === 'other' && !row.since)).toBe(true);
  });

  it.each([
    'WAITING_INPUT',
    'WAITING_APPROVAL',
    'THINKING',
    'RUNNING',
    'STARTING',
    'FAILED',
    'RATE_LIMITED',
  ] as const)(
    'counts a bound task with status %s once and navigates to the original terminal',
    (status) => {
      const result = collectWork(
        [workspace('w', terminal('term', status))],
        board(task({ executionState: status === 'FAILED' ? 'failed' : 'running' })),
        unknownTime,
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        status,
        title: 'Fix preview',
        terminalName: 'Terminal term',
        destination: { kind: 'terminal', id: 'term' },
      });
      expect(JSON.stringify(result)).not.toContain('private');
    },
  );

  it('prefers a live recovery prompt over a failure from the same run', () => {
    const result = collectWork(
      [workspace('w', terminal('term', 'WAITING_APPROVAL'))],
      board(task({ executionState: 'failed' })),
      unknownTime,
    );
    expect(result.attention).toBe(1);
    expect(result.items[0]).toMatchObject({
      status: 'WAITING_APPROVAL',
      destination: { kind: 'terminal', id: 'term' },
    });
  });

  it('keeps an unsent task failure actionable on the board even when its process is idle or missing', () => {
    const failed = task({ executionState: 'failed', promptDeliveryState: 'failed' });
    for (const terminals of [[], [terminal('term', 'IDLE')], [terminal('term', 'DISCONNECTED')]]) {
      const result = collectWork([workspace('w', ...terminals)], board(failed), unknownTime);
      expect(result.attention).toBe(1);
      expect(result.items[0]).toMatchObject({
        status: 'FAILED',
        destination: { kind: 'task', id: failed.id },
      });
      expect(JSON.stringify(result)).not.toContain('private');
    }
  });

  it('keeps completed tasks reviewable without implying checks passed, including after closing the terminal', () => {
    const done = task({ stage: 'completed', executionState: 'completed', completedAt: 40 });
    for (const terminals of [[], [terminal('term', 'COMPLETED')]]) {
      const result = collectWork([workspace('w', ...terminals)], board(done), unknownTime);
      expect(result.review).toBe(1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        group: 'review',
        status: 'REVIEW',
        since: 40,
        destination: { kind: 'task', id: 'job' },
      });
      expect(
        collectWork(
          [workspace('w', ...terminals)],
          board({ ...done, stage: 'verified' }),
          unknownTime,
        ).review,
      ).toBe(0);
    }
    expect(
      collectWork([workspace('w', terminal('term', 'COMPLETED'))], {}, unknownTime).items[0].group,
    ).toBe('done');
  });

  it('shows a later standalone completion even in the same session as an older verified task', () => {
    const spaces = [workspace('w', terminal('term', 'COMPLETED'))];
    const records = board(
      task({ stage: 'verified', executionState: 'completed', completedAt: 80 }),
    );
    expect(collectWork(spaces, records, () => ({ since: 75, sequence: 2 })).items).toHaveLength(0);
    const newer = collectWork(spaces, records, () => ({ since: 85, sequence: 3 }));
    expect(newer.items).toHaveLength(1);
    expect(newer.items[0].destination).toEqual({ kind: 'terminal', id: 'term' });
    expect(newer.review).toBe(0);
  });

  it('keeps separate runs distinct when a terminal is reused by another session', () => {
    const current = { ...terminal('term', 'FAILED'), nativeSessionId: 'new' };
    const old = task({ nativeSessionId: 'old', executionState: 'failed' });
    const result = collectWork([workspace('w', current)], board(old), unknownTime);
    expect(result.attention).toBe(2);
    expect(result.items.find((i) => i.destination.kind === 'terminal')?.title).toBe(current.name);
  });

  it('excludes corrupt or mismatched boards without hiding their terminals or other projects', () => {
    const projects = [
      workspace('w', terminal('term', 'WAITING_INPUT')),
      workspace('b', terminal('x', 'RUNNING')),
    ];
    const records = board(task({ stage: 'completed' }));
    const blocked = collectWork(projects, records, unknownTime, new Set(['w']));
    expect(blocked).toMatchObject({ attention: 1, review: 0, unavailable: ['Project w'] });
    expect(blocked.items).toHaveLength(2);
    expect(
      collectWork(projects, { w: { ...records['w'], workspaceId: 'b' } }, unknownTime),
    ).toEqual(blocked);
    expect(collectWork([projects[1]], records, unknownTime).review).toBe(0);
  });

  it('uses the run, not the label or log output, as the task identity', () => {
    const project = workspace('w');
    const key = (change: Partial<TodoTask>) => taskItem(project, task(change)).key;
    expect(key({ updatedAt: 60, outputTail: 'new text', title: 'New title' })).toBe(key({}));
    for (const change of [
      { attempts: 2 },
      { runCount: 1 },
      { startedAt: 30 },
      { nativeSessionId: 'new' },
      { terminalId: 'new' },
      { stage: 'verified' as const },
    ]) {
      expect(key(change)).not.toBe(key({}));
    }
  });
});
