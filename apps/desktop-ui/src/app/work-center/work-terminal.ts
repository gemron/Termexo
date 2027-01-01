import type { WorkStatus, WorkItem } from '../core/models/work-center';
import { matchesTodoTerminal, type TodoWorkspaceSnapshot } from '../core/models/todo.models';
import {
  TERMINAL_STATUS_META,
  type Workspace,
  type TerminalSession,
} from '../core/models/workspace.models';

export interface PeekTarget {
  workspaceId: string;
  workspaceName: string;
  terminalId: string;
  terminalName: string;
  workingDirectory: string;
  runtimeRevision: number;
}

export function workTerminal(
  item: WorkItem,
  workspaces: readonly Workspace[],
  boards: Readonly<Record<string, TodoWorkspaceSnapshot>>,
): TerminalSession | undefined {
  const workspace = workspaces.find((w) => w.id === item.workspaceId);
  if (!workspace) return;
  if (item.destination.kind === 'terminal')
    return workspace.terminals.find((t) => t.id === item.destination.id);
  const task = boards[item.workspaceId]?.tasks.find((t) => t.id === item.destination.id);
  if (!task) return;
  const terminal = workspace.terminals.find(
    (t) => t.id === (task.reviewTerminalId ?? task.terminalId),
  );
  if (
    !terminal ||
    !matchesTodoTerminal(
      task.reviewTerminalId ? { ...task, terminalId: task.reviewTerminalId } : task,
      terminal,
    )
  )
    return;
  if (
    !task.reviewTerminalId &&
    task.promptRuntimeRevision != null &&
    task.promptRuntimeRevision !== (terminal.runtimeRevision ?? 0)
  )
    return;
  return terminal;
}

export function peekTarget(
  workspace: Pick<Workspace, 'id' | 'name'>,
  terminal: TerminalSession,
): PeekTarget {
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    terminalId: terminal.id,
    terminalName: terminal.name,
    workingDirectory: terminal.workingDirectory,
    runtimeRevision: terminal.runtimeRevision ?? 0,
  };
}

export function workStatusLabel(status: WorkStatus): string {
  if (status === 'WAITING_RESTORE') return 'restore.waiting';
  if (status === 'RESTORE_FAILED') return 'workCenter.restoreFailed';
  if (status === 'UNCONFIRMED') return 'delivery.pending';
  if (status === 'TIMEOUT') return 'workCenter.timeout';
  return status === 'REVIEW' ? 'workCenter.review' : TERMINAL_STATUS_META[status].labelKey;
}
