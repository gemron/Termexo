import { matchesTodoTerminal, type TodoTask, type TodoWorkspaceSnapshot } from './todo.models';
import type { AgentType, TerminalSession, TerminalStatus, Workspace } from './workspace.models';

export const WORK_GROUPS = ['attention', 'review', 'running', 'done', 'other'] as const;
export type WorkGroup = (typeof WORK_GROUPS)[number];
type RestoreStatus = 'WAITING_RESTORE' | 'RESTORE_FAILED';
export type WorkStatus = TerminalStatus | RestoreStatus | 'REVIEW' | 'TIMEOUT' | 'UNCONFIRMED';

export interface WorkItem {
  /** Opaque, window-local occurrence identity. Never resolve a target by its display name. */
  key: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  agentType: AgentType;
  terminalName?: string;
  destination: { kind: 'terminal' | 'task'; id: string };
  group: WorkGroup;
  status: WorkStatus;
  since?: number;
}

/** Reading one occurrence leaves the terminal status and pending work intact. */
export function isUnreadWorkItem(item: WorkItem, viewed: ReadonlySet<string>): boolean {
  return (item.group === 'attention' || item.group === 'review' || item.group === 'done') &&
    !viewed.has(item.key);
}

export interface WorkOverview {
  items: WorkItem[];
  attention: number;
  review: number;
  unavailable: string[];
}

export interface StatusOccurrence {
  sequence: number;
  since: number;
  timedOut?: boolean;
}

function terminalGroup(status: TerminalStatus | RestoreStatus): WorkGroup {
  switch (status) {
    case 'WAITING_APPROVAL':
    case 'WAITING_INPUT':
    case 'RATE_LIMITED':
    case 'FAILED':
    case 'RESTORE_FAILED':
      return 'attention';
    case 'STARTING':
    case 'THINKING':
    case 'RUNNING':
      return 'running';
    case 'COMPLETED':
      return 'done';
    default:
      return 'other';
  }
}

function runKey(task: TodoTask): (string | number | undefined)[] {
  return [
    task.id,
    task.agentType,
    task.attempts,
    task.runCount,
    task.startedAt,
    task.terminalId,
    task.nativeSessionId,
  ];
}

export function taskItem(workspace: Workspace, task: TodoTask): WorkItem {
  const review = task.stage === 'completed';
  return {
    key: JSON.stringify([
      workspace.id,
      'task',
      ...runKey(task),
      task.stage,
      task.executionState,
      task.completedAt,
      ...(task.promptDeliveryState === 'unconfirmed' ? ['unconfirmed', task.promptOperationId] : []),
    ]),
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    title: task.title,
    agentType: task.agentType,
    destination: { kind: 'task', id: task.id },
    group: review ? 'review' : 'attention',
    status: review ? 'REVIEW' : task.promptDeliveryState === 'unconfirmed' ? 'UNCONFIRMED' : 'FAILED',
    since: (review ? task.completedAt : undefined) ?? task.updatedAt,
  };
}

/**
 * Read the same terminal and board snapshots as the workbench. A task and the
 * terminal executing it are one run. Completed tasks remain independently
 * reviewable even after their old terminal is closed or reused.
 */
export function collectWork(
  workspaces: readonly Workspace[],
  boards: Readonly<Record<string, TodoWorkspaceSnapshot>>,
  occurrence: (terminalId: string) => StatusOccurrence | undefined,
  unavailableBoards: ReadonlySet<string> = new Set(),
  restoreStatus?: (terminal: TerminalSession) => RestoreStatus | undefined,
): WorkOverview {
  const items: WorkItem[] = [];
  const unavailable: string[] = [];
  for (const workspace of workspaces) {
    const board = boards[workspace.id];
    const valid =
      !unavailableBoards.has(workspace.id) && (!board || board.workspaceId === workspace.id);
    if (!valid) unavailable.push(workspace.name);
    const tasks = valid && board ? board.tasks : [];
    const executing = new Map<string, TodoTask>();
    const finished = new Map<string, TodoTask>();
    const terminals = new Map(workspace.terminals.map((t) => [t.id, t]));
    for (const task of tasks) {
      if (task.childRefs?.length && task.stage !== 'completed') continue;
      const terminal = task.terminalId && terminals.get(task.terminalId);
      if (task.stage === 'completed') items.push(taskItem(workspace, task));
      if (!terminal || !matchesTodoTerminal(task, terminal)) continue;
      // More than one task can refer to a reused terminal. Only its latest
      // binding can describe the current run, never a historical failure.
      if (task.stage === 'todo') continue;
      const bindings = task.stage === 'executing' ? executing : finished;
      const previous = bindings.get(terminal.id);
      if (
        !previous ||
        (previous.startedAt ?? previous.updatedAt) < (task.startedAt ?? task.updatedAt)
      ) {
        bindings.set(terminal.id, task);
      }
    }

    const linkedFailures = new Set<string>();
    for (const terminal of terminals.values()) {
      const current = executing.get(terminal.id);
      // Queued restores have no process. The saved status and its clock belong to another run.
      const restore = restoreStatus?.(terminal);
      const status = restore ?? terminal.status;
      const group = terminalGroup(status);
      const change = restore ? undefined : occurrence(terminal.id);
      const previous = finished.get(terminal.id);
      // A subsequent, unbound turn can finish in the very same CLI session.
      if (
        group === 'done' &&
        !current &&
        previous &&
        (!change || !previous.completedAt || change.since <= previous.completedAt)
      )
        continue;
      if (current?.promptDeliveryState === 'unconfirmed') {
        linkedFailures.add(current.id);
        items.push(taskItem(workspace, current));
        continue;
      }
      if (current?.executionState === 'failed') {
        linkedFailures.add(current.id);
        // Prefer a live recovery prompt. A delivery failure or a lost
        // process with no prompt belongs on the task board instead.
        if (group !== 'attention') {
          items.push(taskItem(workspace, current));
          continue;
        }
      }
      items.push({
        key: JSON.stringify([
          workspace.id,
          'terminal',
          terminal.id,
          terminal.agentType,
          terminal.runtimeRevision ?? 0,
          terminal.nativeSessionId,
          status,
          change?.sequence,
          ...(current ? runKey(current) : []),
        ]),
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        title: current?.title || terminal.name,
        terminalName: current?.title && current.title !== terminal.name ? terminal.name : undefined,
        agentType: terminal.agentType,
        destination: { kind: 'terminal', id: terminal.id },
        group,
        status: status === 'WAITING_INPUT' && change?.timedOut ? 'TIMEOUT' : status,
        since: change?.since ?? (group === 'running' ? current?.startedAt : undefined),
      });
    }
    for (const task of tasks) {
      if (
        !task.childRefs?.length && task.stage === 'executing' &&
        (task.executionState === 'failed' || task.promptDeliveryState === 'unconfirmed') &&
        !linkedFailures.has(task.id)
      ) {
        items.push(taskItem(workspace, task));
      }
    }
  }

  return orderedWork(items, unavailable);
}

/** Merge workspace slices without recreating occurrences in unaffected workspaces. */
export function orderedWork(items: WorkItem[], unavailable: string[]): WorkOverview {
  items.sort((a, b) => {
    if (a.group !== b.group) return WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group);
    if (a.since === undefined || b.since === undefined) {
      return Number(a.since === undefined) - Number(b.since === undefined);
    }
    return a.group === 'attention' || a.group === 'review' ? a.since - b.since : b.since - a.since;
  });
  return {
    items,
    attention: items.filter((item) => item.group === 'attention').length,
    review: items.filter((item) => item.group === 'review').length,
    unavailable,
  };
}
