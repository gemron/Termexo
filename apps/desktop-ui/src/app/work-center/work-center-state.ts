import { computed, linkedSignal } from '@angular/core';
import type { TodoWorkspaceSnapshot } from '../core/models/todo.models';
import type { Workspace } from '../core/models/workspace.models';
import {
  collectWork,
  orderedWork,
  isUnreadWorkItem,
  type StatusOccurrence,
  type WorkItem,
  type WorkOverview,
} from '../core/models/work-center';
import type { AppStateService } from '../core/services/app-state.service';
import type { TerminalRestoreService } from '../core/services/terminal-restore.service';
import type { TodoService } from '../core/services/todo.service';

type Boards = Readonly<Record<string, TodoWorkspaceSnapshot>>;
interface WorkspaceSlice {
  workspace: Workspace;
  board?: TodoWorkspaceSnapshot;
  unavailable: boolean;
  occurrences: (StatusOccurrence | undefined)[];
  restores: ReturnType<TerminalRestoreService['state']>[];
  items: WorkItem[];
}

/** Output tails change on every PTY write. Ignore edits to fields that are
 * never shown here, so a streaming task cannot rebuild or reorder the list. */
function sameWork(boards: Boards, next: Boards): boolean {
  if (boards === next) return true;
  const ids = Object.keys(boards);
  if (ids.length !== Object.keys(next).length) return false;
  return ids.every((id) => {
    const before = boards[id];
    const after = next[id];
    if (before === after) return true;
    if (
      !after ||
      before.workspaceId !== after.workspaceId ||
      before.tasks.length !== after.tasks.length
    )
      return false;
    return before.tasks.every((a, i) => {
      const b = after.tasks[i];
      return (
        a === b ||
        (a.id === b.id &&
          a.title === b.title &&
          a.stage === b.stage &&
          a.agentType === b.agentType &&
          a.terminalId === b.terminalId &&
          a.nativeSessionId === b.nativeSessionId &&
          a.executionState === b.executionState &&
          a.promptDeliveryState === b.promptDeliveryState &&
          a.promptOperationId === b.promptOperationId &&
          a.childRefs === b.childRefs &&
          a.validations === b.validations &&
          a.attempts === b.attempts &&
          a.runCount === b.runCount &&
          a.startedAt === b.startedAt &&
          a.completedAt === b.completedAt)
      );
    });
  });
}

/** Window-local only. Opening a prompt must not acknowledge or approve it in the PTY. */
export class WorkCenterState {
  constructor(
    private readonly state: AppStateService,
    private readonly todos: TodoService,
    private readonly restore: TerminalRestoreService,
  ) {}

  private readonly boards = computed(() => this.todos.snapshots(), { equal: sameWork });
  private slices = new Map<string, WorkspaceSlice>();
  readonly overview = computed(() => {
    const boards = this.boards();
    const unavailable = this.todos.unavailableBoards();
    const next = new Map<string, WorkspaceSlice>();
    const items: WorkItem[] = [];
    const missing: string[] = [];
    for (const workspace of this.state.workspaces()) {
      const { id, terminals } = workspace;
      const board = boards[id];
      const blocked = unavailable.has(id) || (!!board && board.workspaceId !== id);
      if (blocked) missing.push(workspace.name);
      // Read every restore signal even on a cache hit. A restored process can
      // become actionable before its workspace snapshot changes.
      const restores = terminals.map((t) => this.restore.state(t));
      const occurrences = terminals.map((t) => this.state.statusOccurrence(t.id));
      let slice = this.slices.get(id);
      if (
        !slice ||
        slice.workspace !== workspace ||
        slice.board !== board ||
        slice.unavailable !== blocked ||
        restores.some((value, i) => value !== slice!.restores[i]) ||
        occurrences.some((value, i) => value !== slice!.occurrences[i])
      ) {
        const overview = collectWork(
          [workspace],
          boards,
          (key) => this.state.statusOccurrence(key),
          unavailable,
          (terminal) => {
            const state = this.restore.state(terminal);
            if (state === 'waiting' || state === 'preparing') return 'WAITING_RESTORE';
            if (state === 'failed') return 'RESTORE_FAILED';
            return undefined;
          },
        );
        slice = {
          workspace,
          board,
          unavailable: blocked,
          restores,
          occurrences,
          items: overview.items,
        };
      }
      next.set(id, slice);
      for (const item of slice.items) items.push(item);
    }
    this.slices = next;
    return orderedWork(items, missing);
  });
  readonly count = computed(() => this.overview().attention + this.overview().review);
  readonly viewed = linkedSignal<WorkOverview, ReadonlySet<string>>({
    source: this.overview,
    computation: ({ items }, previous) =>
      new Set(items.filter((item) => previous?.value.has(item.key)).map((item) => item.key)),
  });

  readonly unread = computed(() => {
    const viewed = this.viewed();
    return this.overview().items.filter((item) => isUnreadWorkItem(item, viewed));
  });
  readonly unreadCount = computed(() => this.unread().length);
  readonly unreadTerminalIds = computed(
    () =>
      new Set(
        this.unread()
          .filter((row) => row.destination.kind === 'terminal')
          .map((row) => row.destination.id),
      ),
  );

  /** Only mark occurrences from the rendered list. A newer prompt in the same terminal stays unread. */
  markRead(keys: readonly string[]): number {
    if (!keys.length) return 0;
    const requested = new Set(keys);
    const current = this.unread().filter((item) => requested.has(item.key));
    if (current.length) {
      const next = new Set(this.viewed());
      for (const item of current) next.add(item.key);
      this.viewed.set(next);
    }
    return current.length;
  }

  /** An event may have arrived after the DOM was painted, including another
   * wait in the same process. Use the live destination, never the old row. */
  resolve(item: WorkItem): WorkItem | undefined {
    const current = this.overview().items.find((row) => row.key === item.key);
    if (current) this.viewed.update((keys) => new Set(keys).add(current.key));
    return current;
  }
}
