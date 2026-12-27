import type { TodoTask } from '../core/models/todo.models';

type Reviewable = Pick<TodoTask, 'stage' | 'verifiedAt' | 'validations'>;

// A recurring task can start again with the old validation trail still attached.
export function approvedTask(task: Reviewable | undefined): boolean {
  if (task?.stage !== 'verified' || !task.verifiedAt) return false;
  const last = task.validations.at(-1);
  return last?.outcome === 'passed' && last.createdAt === task.verifiedAt;
}

export function linkedTaskReady(
  record: { taskId: string; reviewedAt: number | null },
  task: (Reviewable & { id: string }) | undefined,
): boolean {
  return (
    !record.taskId ||
    (!!task &&
      task.id === record.taskId &&
      approvedTask(task) &&
      (record.reviewedAt == null || task.verifiedAt! <= record.reviewedAt))
  );
}
