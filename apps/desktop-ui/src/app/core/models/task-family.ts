import { approvedTask } from '../../project/task-acceptance';
import type { TodoChildRef, TodoTask, TodoWorkspaceSnapshot } from './todo.models';

type TaskResolver = (ref: TodoChildRef) => TodoTask | null | undefined;

export function summarizeParentTask(parent: TodoTask, resolve: TaskResolver) {
  const rows = (parent.childRefs ?? []).map((ref) => {
    const child = resolve(ref);
    const task =
      child?.parentRef?.taskId === parent.id &&
      child.parentRef.workspaceId === parent.workspaceId &&
      !child.childRefs?.length
        ? child
        : null;
    const approved = approvedTask(task ?? undefined);
    const unconfirmed = task?.promptDeliveryState === 'unconfirmed';
    const failed = !unconfirmed && task?.executionState === 'failed';
    const running =
      task?.stage === 'executing' && !failed && !unconfirmed && task.executionState !== 'stopped';
    return { ref, task, approved, failed, running, unconfirmed };
  });
  const required = rows.filter((row) => row.task && row.task.required !== false);
  const missingCount = rows.filter((row) => !row.task).length;
  const requiredApproved = required.filter((row) => row.approved).length;
  return {
    rows,
    missingCount,
    requiredApproved,
    requiredTotal: required.length,
    failedCount: rows.filter((row) => row.failed).length,
    unconfirmedCount: rows.filter((row) => row.unconfirmed).length,
    runningCount: rows.filter((row) => row.running).length,
    optionalWarnings: rows.filter(
      (row) => row.task?.required === false && (row.failed || row.unconfirmed),
    ).length,
    ready:
      !parent.cancelledAt &&
      rows.length > 0 &&
      !missingCount &&
      required.length === requiredApproved,
  };
}

/** Review is a projection of live evidence. Reading a foreign board never causes a save. */
export function projectParentReviews(
  boards: Record<string, TodoWorkspaceSnapshot>,
  unavailable: ReadonlySet<string>,
) {
  const parents = Object.values(boards).filter((board) =>
    board.tasks.some((task) => task.childRefs?.length),
  );
  if (!parents.length) return boards;
  const next = { ...boards };
  const index = new Map(
    Object.values(boards)
      .filter((board) => !unavailable.has(board.workspaceId))
      .map((board) => [board.workspaceId, new Map(board.tasks.map((task) => [task.id, task]))]),
  );
  for (const board of parents) {
    next[board.workspaceId] = {
      ...board,
      tasks: board.tasks.map((task): TodoTask => {
        if (!task.childRefs?.length || task.stage === 'verified' || task.cancelledAt) return task;
        const summary = summarizeParentTask(task, (ref) =>
          index.get(ref.workspaceId)?.get(ref.taskId),
        );
        if (!summary.ready)
          return task.stage === 'executing'
            ? task
            : {
                ...task,
                stage: 'executing',
                executionState: 'running',
                completedAt: undefined,
              };
        const completedAt = summary.rows.reduce(
          (at, row) =>
            row.task?.required === false ? at : Math.max(at, row.task?.verifiedAt ?? 0),
          task.updatedAt,
        );
        return { ...task, stage: 'completed', executionState: 'completed', completedAt };
      }),
    };
  }
  return next;
}
