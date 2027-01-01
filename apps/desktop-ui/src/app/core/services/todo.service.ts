import { computed, Injectable, signal } from '@angular/core';

import type { AgentEvent } from '../models/agent.models';
import { agentEventStatus } from '../models/agent.models';
import { createId } from '../models/identifiers';
import { stripTerminalControl } from '../models/terminal-output';
import {
  canRestartTodoTask,
  defaultTodoProject,
  matchesTodoTerminal,
  terminalStatusToExecutionState,
  TODO_PROJECT_COLORS,
  TodoChildDraft,
  TodoChildRef,
  todoWorkingDirectory,
  TodoContinuationRequest,
  TodoExecutionBinding,
  TodoProject,
  TodoProjectDraft,
  TodoTask,
  TodoTaskDraft,
  TodoWorkspaceSnapshot,
} from '../models/todo.models';
import type { TerminalStatus, Workspace } from '../models/workspace.models';
import { mergeTodoImport, parseTodoImport, serializeTodoExport } from './todo-transfer';
import { normalizedActionDirectory } from '../models/common-action';
import { projectParentReviews, summarizeParentTask } from '../models/task-family';
import { TodoRecovery } from './todo-recovery';
import {
  type BoardWrite,
  type DeliveryRequest,
  type StoredTodoBoard,
  TodoRepository,
} from './todo.repository';

const STORAGE_KEY = 'termexo.todos.v1';
/** A damaged board must never be migrated back as an empty, valid board. */
function readableBoard(snapshot: StoredTodoBoard): snapshot is TodoWorkspaceSnapshot {
  return (
    !!snapshot &&
    typeof snapshot === 'object' &&
    'version' in snapshot &&
    snapshot.version === 1 &&
    Array.isArray(snapshot.projects) &&
    snapshot.projects.every((project) => !!project?.id) &&
    Array.isArray(snapshot.tasks) &&
    snapshot.tasks.every((task) => !!task?.id && typeof task.title === 'string')
  );
}
const OUTPUT_TAIL_LIMIT = 1_200;
/*
 * A task's `lastError` holds a key from `core/i18n/todo.i18n.ts` rather than a sentence, so the
 * board shows it in the language active when it renders. That bundle is loaded lazily by `App`,
 * which is why the keys are spelled out here instead of imported.
 */
const TERMINAL_ENDED_ERROR = 'taskFlow.error.terminalEnded';
/** A failure the agent reported itself, with its terminal still open for another try. */
const AGENT_FAILED_ERROR = 'taskFlow.error.agentFailed';
const TERMINAL_MISSING_ERROR = 'taskFlow.error.terminalMissing';
const PROMPT_INTERRUPTED_ERROR = 'taskFlow.error.promptInterrupted';
/** Terminal states that end a run for good, which a stopped task still has to hear about. */
const TERMINAL_GONE_STATUSES: readonly TerminalStatus[] = ['FAILED', 'STOPPED', 'DISCONNECTED'];

function createTodoId(prefix: string): string {
  return `${prefix}-${createId()}`;
}

/** A project is only usable once it names both a label and a directory to run agents in. */
function normalizeProjectDraft(draft: TodoProjectDraft): TodoProjectDraft | null {
  const name = draft.name.trim();
  const path = draft.path.trim();
  return name && path ? { name, path } : null;
}

@Injectable({ providedIn: 'root' })
export class TodoService {
  constructor(private readonly repository: TodoRepository = new TodoRepository()) {}

  private readonly snapshotItems = signal<Record<string, TodoWorkspaceSnapshot>>({});
  private readonly storageErrorState = signal<string | null>(null);
  private readonly unreadable = signal<ReadonlySet<string>>(new Set());
  readonly unavailableBoards = this.unreadable.asReadonly();
  private readonly queuedSnapshots = new Map<string, string>();
  private readonly pendingWorkspaceIds = new Map<string, number>();
  readonly recovery = new TodoRecovery();
  private readonly revisions = new Map<string, number>();
  // Invalidate writes already queued against a board that lost an optimistic race.
  private readonly generations = new Map<string, number>();
  private readonly localDeliveries = new Set<string>();
  private activeClaims = new Set<string>();
  private unwatch?: () => void;
  private readOnly = false;
  private secondary = false;
  private mutationQueue: Promise<void> = Promise.resolve();

  readonly snapshots = computed(() =>
    projectParentReviews(this.snapshotItems(), this.unreadable()),
  );
  readonly storageError = this.storageErrorState.asReadonly();

  async initialize(
    workspaces: readonly Workspace[],
    options: { secondary?: boolean; readOnly?: boolean } = {},
  ): Promise<void> {
    this.readOnly = options.readOnly === true;
    this.secondary = this.readOnly || options.secondary === true;
    this.unwatch?.();
    this.unwatch = undefined;
    const backend = this.repository.enabled();
    if (backend) void this.recovery.load();
    const stored = backend && this.secondary ? {} : this.readStoredSnapshots();
    const workspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    const databaseSnapshots = backend ? await this.repository.list() : [];
    const next: Record<string, TodoWorkspaceSnapshot> = {};
    const unavailable = new Set<string>();
    for (const snapshot of databaseSnapshots) {
      if (!snapshot?.workspaceId) continue;
      if (!readableBoard(snapshot)) {
        unavailable.add(snapshot.workspaceId);
      } else {
        const { revision, ...board } = snapshot;
        this.revisions.set(snapshot.workspaceId, revision ?? 0);
        next[snapshot.workspaceId] = board;
        this.queuedSnapshots.set(snapshot.workspaceId, JSON.stringify(board));
      }
    }
    // Import each legacy workspace only when the database does not already own it.
    for (const [id, snapshot] of Object.entries(stored ?? {})) {
      if (workspaceIds.has(id) && !next[id] && !unavailable.has(id)) {
        if (snapshot?.workspaceId === id && readableBoard(snapshot)) next[id] = snapshot;
        else unavailable.add(id);
      }
    }
    for (const workspace of workspaces) {
      if (stored === null && !next[workspace.id]) unavailable.add(workspace.id);
      if (unavailable.has(workspace.id)) continue;
      next[workspace.id] = this.normalizeSnapshot(workspace, next[workspace.id]);
    }
    this.unreadable.set(unavailable);
    this.snapshotItems.set(next);
    if (this.secondary) {
      // A second view must not migrate or rewrite the host's data just by opening.
      // Remember normalized defaults too, so the first edit saves only its workspace.
      for (const [id, snapshot] of Object.entries(next)) {
        this.queuedSnapshots.set(id, JSON.stringify(snapshot));
      }
    } else {
      await this.persist();
    }
    if (backend) {
      // The legacy key is removed only after all migrated snapshots reached SQLite.
      if (stored && !this.secondary && !this.storageErrorState() && !unavailable.size) {
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          // SQLite already has the data; the stale browser copy is ignored on later starts.
        }
      }
      this.unwatch = await this.repository.watch(
        ({ workspaceId, snapshot, revision }) => {
          if (this.pendingWorkspaceIds.has(workspaceId)) {
            void this.mutationQueue
              .then(() => this.refreshBoards(workspaceId))
              .catch(() => undefined);
            return;
          }
          if (revision != null && revision <= (this.revisions.get(workspaceId) ?? 0)) return;
          this.revisions.set(workspaceId, revision ?? 0);
          if (snapshot && (snapshot.workspaceId !== workspaceId || !readableBoard(snapshot))) {
            this.unreadable.update((ids) => new Set(ids).add(workspaceId));
            return;
          }
          this.markReadable(workspaceId);
          if (snapshot) {
            this.queuedSnapshots.set(workspaceId, JSON.stringify(snapshot));
            this.snapshotItems.update((items) => ({ ...items, [workspaceId]: snapshot }));
          } else {
            this.queuedSnapshots.delete(workspaceId);
            this.snapshotItems.update((items) => {
              const next = { ...items };
              delete next[workspaceId];
              return next;
            });
          }
        },
        () => {
          void this.refreshBoards().catch(() => undefined);
        },
      );
      await this.recoverDeliveries(this.secondary);
    }
  }

  private acceptBoard(
    workspaceId: string,
    snapshot: TodoWorkspaceSnapshot | null,
    revision: number,
  ): void {
    this.revisions.set(workspaceId, revision);
    const next = { ...this.snapshotItems() };
    if (snapshot && readableBoard(snapshot) && snapshot.workspaceId === workspaceId) {
      next[workspaceId] = snapshot;
      this.queuedSnapshots.set(workspaceId, JSON.stringify(snapshot));
      this.markReadable(workspaceId);
    } else {
      this.queuedSnapshots.delete(workspaceId);
      delete next[workspaceId];
      this.unreadable.update((ids) => new Set(ids).add(workspaceId));
    }
    this.snapshotItems.set(next);
  }

  private conflict(
    write: Extract<BoardWrite, { kind: 'conflict' }>,
    local: TodoWorkspaceSnapshot,
  ): void {
    const { workspaceId, snapshot, revision } = write;
    this.generations.set(workspaceId, (this.generations.get(workspaceId) ?? 0) + 1);
    this.recovery.keep(local);
    this.acceptBoard(workspaceId, snapshot, revision);
  }

  private async saveBoard(board: TodoWorkspaceSnapshot, importing = false): Promise<boolean> {
    const id = board.workspaceId;
    const result = await this.repository.save(board, this.revisions.get(id) ?? 0);
    if (result?.kind === 'conflict') {
      this.conflict(result, importing ? board : (this.snapshot(id) ?? board));
      return false;
    }
    if (result?.kind === 'saved') this.revisions.set(id, result.revisions[0]);
    return true;
  }

  async refreshBoards(only?: string): Promise<void> {
    if (!this.repository.enabled()) return;
    await this.mutationQueue;
    const boards = await this.repository.list();
    for (const item of boards) {
      if (!readableBoard(item) || (only && item.workspaceId !== only)) continue;
      const { revision, ...board } = item;
      const id = board.workspaceId;
      if (
        this.pendingWorkspaceIds.has(id) ||
        (revision != null && revision < (this.revisions.get(id) ?? 0))
      )
        continue;
      if (this.storageErrorState() && !this.queuedSnapshots.has(id) && this.snapshot(id)) continue;
      this.acceptBoard(id, board, revision ?? 0);
    }
    if (!only) await this.recoverDeliveries(true);
  }

  private async recoverDeliveries(secondary: boolean): Promise<void> {
    const open = await this.repository.openDeliveries();
    this.activeClaims = new Set(
      open.filter((entry) => entry.state === 'claimed').map((entry) => entry.operationId),
    );
    for (const entry of open) {
      if (this.localDeliveries.has(entry.operationId)) continue;
      const located = this.findTask(entry.taskId);
      if (!located || located.task.workspaceId !== entry.workspaceId) continue;
      const task = located.task;
      if (
        task.promptOperationId === entry.operationId &&
        task.promptDeliveryState === 'delivered'
      ) {
        if (!this.readOnly && entry.state === 'unconfirmed')
          await this.repository.settle(entry.operationId, 'delivered');
        continue;
      }
      // The host reaps abandoned claims before accepting connections. A
      // still-claimed operation belongs to a live sender, possibly another window.
      const active = entry.state === 'claimed';
      const state = active ? 'sending' : 'unconfirmed';
      if (task.promptDeliveryState === state && task.promptOperationId === entry.operationId)
        continue;
      const next: TodoTask = {
        ...task,
        stage: 'executing',
        terminalId: entry.terminalId,
        promptDeliveryState: state,
        promptOperationId: entry.operationId,
        promptClaimedAt: entry.createdAt,
        promptRuntimeRevision: entry.runtimeRevision,
        lastError: active ? undefined : 'taskFlow.error.deliveryUnknown',
      };
      this.replaceTask(located.snapshot, next, false);
      // Joining a running host must not write back another window's in-flight state.
      if (secondary || entry.state === 'claimed') {
        this.queuedSnapshots.set(
          entry.workspaceId,
          JSON.stringify(this.snapshot(entry.workspaceId)),
        );
      } else {
        await this.persist();
      }
    }
  }

  async claimDelivery(delivery: DeliveryRequest) {
    await this.flush();
    const task = this.task(delivery.taskId);
    if (
      task?.workspaceId !== delivery.workspaceId ||
      task.terminalId !== delivery.terminalId ||
      task.promptDeliveryState !== 'pending'
    )
      return { kind: 'conflict' } as const;
    this.localDeliveries.add(delivery.operationId);
    try {
      const result = await this.repository.claim({
        ...delivery,
        expectedRevision: this.revisions.get(delivery.workspaceId) ?? 0,
      });
      if (result.kind !== 'claimed') this.localDeliveries.delete(delivery.operationId);
      return result;
    } catch (error) {
      this.localDeliveries.delete(delivery.operationId);
      throw error;
    }
  }

  async settleDelivery(
    id: string,
    state: 'delivered' | 'failed' | 'unconfirmed',
  ): Promise<boolean> {
    this.localDeliveries.delete(id);
    return this.repository.settle(id, state);
  }

  private markReadable(id: string): void {
    if (!this.unreadable().has(id)) return;
    const next = new Set(this.unreadable());
    next.delete(id);
    this.unreadable.set(next);
  }

  /** Never reinitialize all boards or replace a live edit during a retry. */
  async retryWorkCenterSources(currentWorkspaces: () => readonly Workspace[]): Promise<void> {
    if (this.storageErrorState()) await this.persist();
    const missing = this.unreadable();
    if (!missing.size) return;
    const backend = this.repository.enabled();
    const snapshots = backend ? await this.repository.list() : [];
    const stored = this.secondary ? {} : this.readStoredSnapshots();
    // Read live terminals after the asynchronous load. Some may have finished
    // or switched sessions while their board was unavailable.
    const now = Date.now();
    const ready = { ...this.snapshotItems() };
    const remaining = new Set(this.unreadable());
    for (const workspace of currentWorkspaces()) {
      const id = workspace.id;
      if (!missing.has(id) || !this.unreadable().has(id) || this.pendingWorkspaceIds.has(id))
        continue;
      const saved = snapshots.find((entry) => entry?.workspaceId === id);
      const snapshot = saved ?? stored?.[id];
      if (!snapshot || snapshot.workspaceId !== id || !readableBoard(snapshot)) continue;
      const normalized = this.normalizeSnapshot(workspace, snapshot);
      if (saved && readableBoard(saved)) {
        const { revision, ...board } = saved;
        this.revisions.set(id, revision ?? 0);
        this.queuedSnapshots.set(id, JSON.stringify(board));
      }
      // An unrelated board may still be delivering its prompt. Reconcile only
      // the boards we just loaded, before making them visible or saving them.
      ready[id] = this.secondary ? normalized : this.reconcileBoard(workspace, normalized, now);
      if (this.secondary) this.queuedSnapshots.set(id, JSON.stringify(ready[id]));
      remaining.delete(id);
    }
    if (remaining.size === this.unreadable().size) return;
    this.snapshotItems.set(ready);
    this.unreadable.set(remaining);
    if (backend) await this.recoverDeliveries(this.secondary);
    if (!this.secondary) await this.persist();
  }

  exportWorkspace(workspaceId: string): string {
    const snapshot = this.snapshot(workspaceId);
    if (!snapshot) throw new Error('No task board for this workspace');
    return serializeTodoExport(snapshot);
  }

  async importWorkspace(workspace: Workspace, contents: string): Promise<number> {
    const imported = parseTodoImport(contents);
    this.ensureWorkspace(workspace);
    await this.mutationQueue;
    const merged = mergeTodoImport(this.snapshot(workspace.id)!, imported);
    if (this.repository.enabled() && !(await this.saveBoard(merged, true))) {
      throw new Error('taskFlow.error.conflict');
    }
    this.queuedSnapshots.set(workspace.id, JSON.stringify(merged));
    this.snapshotItems.update((items) => ({ ...items, [workspace.id]: merged }));
    if (!this.repository.enabled()) this.persist();
    this.storageErrorState.set(null);
    return imported.tasks.length;
  }

  async flush(): Promise<void> {
    await this.mutationQueue;
    const error = this.storageErrorState();
    if (error) throw new Error(error);
  }

  /** Reconnects persisted executing tasks to the terminals in their own workspace. */
  reconcileTerminals(workspaces: readonly Workspace[]): void {
    const snapshots = { ...this.snapshotItems() };
    const now = Date.now();
    let changed = false;
    for (const workspace of workspaces) {
      const snapshot = snapshots[workspace.id];
      if (!snapshot || this.unreadable().has(workspace.id)) continue;
      const current = this.reconcileBoard(workspace, snapshot, now);
      if (current === snapshot) continue;
      snapshots[workspace.id] = current;
      changed = true;
    }
    if (!changed) return;
    this.snapshotItems.set(snapshots);
    if (this.secondary) {
      for (const [id, board] of Object.entries(snapshots))
        this.queuedSnapshots.set(id, JSON.stringify(board));
    } else this.persist();
  }

  private reconcileBoard(
    workspace: Workspace,
    snapshot: TodoWorkspaceSnapshot,
    now: number,
  ): TodoWorkspaceSnapshot {
    if (!snapshot.tasks.some((task) => task.stage === 'executing')) return snapshot;
    const terminals = new Map(workspace.terminals.map((t) => [t.id, t]));
    const tasks = snapshot.tasks.map((task) => {
      if (
        task.childRefs?.length ||
        task.cancelledAt ||
        task.stage !== 'executing' ||
        task.promptDeliveryState === 'unconfirmed'
      )
        return task;
      if (task.promptDeliveryState === 'sending') {
        if (
          task.promptOperationId &&
          (this.activeClaims.has(task.promptOperationId) ||
            this.localDeliveries.has(task.promptOperationId))
        )
          return task;
        return this.taskWithInterruptedPrompt(task, now);
      }
      const terminal = task.terminalId ? terminals.get(task.terminalId) : undefined;
      if (!terminal || !matchesTodoTerminal(task, terminal)) {
        // Detach a reused ID, otherwise later events from the new process
        // could still mark this run completed. Keep its original session.
        return this.taskWithTerminalStatus(
          terminal ? { ...task, terminalId: undefined } : task,
          'DISCONNECTED',
          now,
          TERMINAL_MISSING_ERROR,
        );
      }
      if (!TERMINAL_GONE_STATUSES.includes(terminal.status)) {
        if (task.executionState === 'stopped' || task.promptDeliveryState === 'failed') return task;
        // A previously completed turn is not evidence for an undelivered prompt.
        const interrupted = this.taskWithInterruptedPrompt(task, now);
        if (interrupted !== task) return { ...interrupted, lastTerminalStatus: terminal.status };
      }
      return this.taskWithTerminalStatus(task, terminal.status, now);
    });
    return tasks.every((task, index) => task === snapshot.tasks[index])
      ? snapshot
      : { ...snapshot, tasks };
  }

  ensureWorkspace(workspace: Workspace): TodoWorkspaceSnapshot {
    if (this.unreadable().has(workspace.id)) throw new Error('Task board is unavailable');
    const existing = this.snapshotItems()[workspace.id];
    if (existing) {
      return existing;
    }
    const snapshot = this.normalizeSnapshot(workspace, undefined);
    this.snapshotItems.update((items) => ({ ...items, [workspace.id]: snapshot }));
    this.persist();
    return snapshot;
  }

  snapshot(workspaceId: string): TodoWorkspaceSnapshot | null {
    return this.snapshotItems()[workspaceId] ?? null;
  }

  projectsFor(workspaceId: string): TodoProject[] {
    return this.snapshot(workspaceId)?.projects ?? [];
  }

  tasksFor(workspaceId: string): TodoTask[] {
    return this.snapshots()[workspaceId]?.tasks ?? [];
  }

  task(taskId: string): TodoTask | null {
    for (const board of Object.values(this.snapshots())) {
      const task = board.tasks.find((item) => item.id === taskId);
      if (task) return task;
    }
    return null;
  }

  project(projectId: string): TodoProject | null {
    return this.findProject(projectId)?.project ?? null;
  }

  createProject(workspaceId: string, draft: TodoProjectDraft): TodoProject | null {
    const snapshot = this.snapshot(workspaceId);
    const normalized = normalizeProjectDraft(draft);
    if (!snapshot || !normalized) {
      return null;
    }
    const project: TodoProject = {
      id: createTodoId('project'),
      workspaceId,
      ...normalized,
      color: TODO_PROJECT_COLORS[snapshot.projects.length % TODO_PROJECT_COLORS.length],
      createdAt: Date.now(),
    };
    this.replaceSnapshot({ ...snapshot, projects: [...snapshot.projects, project] });
    return project;
  }

  updateProject(projectId: string, draft: TodoProjectDraft): TodoProject | null {
    const located = this.findProject(projectId);
    const normalized = normalizeProjectDraft(draft);
    if (!located || !normalized) {
      return null;
    }
    const project: TodoProject = { ...located.project, ...normalized };
    this.replaceSnapshot({
      ...located.snapshot,
      projects: located.snapshot.projects.map((item) => (item.id === projectId ? project : item)),
    });
    return project;
  }

  /**
   * Removes an empty project.
   *
   * Deleting a project that still holds tasks would take real work with it, and a board with no
   * project left cannot describe where a task runs, so both cases are refused rather than
   * resolved silently. {@link canDeleteProject} lets the UI explain that before it is attempted.
   */
  deleteProject(projectId: string): boolean {
    const located = this.findProject(projectId);
    if (!located || !this.canDeleteProject(projectId)) return false;
    this.replaceSnapshot({
      ...located.snapshot,
      projects: located.snapshot.projects.filter((item) => item.id !== projectId),
    });
    return true;
  }

  canDeleteProject(projectId: string): boolean {
    const located = this.findProject(projectId);
    if (!located) return false;
    return (
      located.snapshot.projects.length > 1 &&
      !located.snapshot.tasks.some((task) => task.projectId === projectId)
    );
  }

  createTask(workspaceId: string, draft: TodoTaskDraft): TodoTask | null {
    const snapshot = this.snapshot(workspaceId);
    if (!snapshot) return null;
    const task = this.buildTask(snapshot, draft);
    if (!task) return null;
    this.replaceSnapshot({ ...snapshot, tasks: [...snapshot.tasks, task] });
    return task;
  }

  private buildTask(snapshot: TodoWorkspaceSnapshot, draft: TodoTaskDraft): TodoTask | null {
    const workspaceId = snapshot.workspaceId;
    const title = draft.title.trim();
    if (!snapshot || !title || !snapshot.projects.some((item) => item.id === draft.projectId)) {
      return null;
    }
    const now = Date.now();
    const task: TodoTask = {
      id: createTodoId('task'),
      workspaceId,
      projectId: draft.projectId,
      title,
      description: draft.description.trim(),
      acceptanceCriteria: draft.acceptanceCriteria.trim(),
      priority: draft.priority,
      stage: 'todo',
      sortOrder: snapshot.tasks.filter((item) => item.stage === 'todo').length,
      workingDirectory: draft.workingDirectory.trim() || undefined,
      agentType: draft.agentType,
      profileId: draft.profileId,
      modelName: draft.modelName,
      accountProfileId: draft.accountProfileId?.trim() || undefined,
      mcpProfileIds: draft.mcpProfileIds?.length ? [...draft.mcpProfileIds] : undefined,
      preferredTerminalId: draft.preferredTerminalId?.trim() || undefined,
      executionState: 'idle',
      promptDeliveryState: 'idle',
      attempts: 0,
      recurring: Boolean(draft.recurring),
      runCount: 0,
      validations: [],
      createdAt: now,
      updatedAt: now,
    };
    return task;
  }

  findTaskAcrossWorkspaces(ref: TodoChildRef): TodoTask | undefined {
    if (this.unreadable().has(ref.workspaceId)) return;
    return this.snapshots()[ref.workspaceId]?.tasks.find((task) => task.id === ref.taskId);
  }

  family(task: TodoTask) {
    return summarizeParentTask(task, (ref) => this.findTaskAcrossWorkspaces(ref));
  }

  activeTasksInDirectory(directory: string): TodoTask[] {
    if (!directory.trim()) return [];
    const path = normalizedActionDirectory(directory);
    return Object.values(this.snapshotItems()).flatMap((board) =>
      board.tasks.filter(
        (task) =>
          task.stage === 'executing' &&
          !task.childRefs?.length &&
          !['stopped', 'failed'].includes(task.executionState) &&
          normalizedActionDirectory(
            todoWorkingDirectory(task, board.projects.find((p) => p.id === task.projectId) ?? null),
          ) === path,
      ),
    );
  }

  /** Publish the complete edit to local observers together. Never dispatch before this transaction commits. */
  private async saveAtomic(
    boards: Map<string, TodoWorkspaceSnapshot>,
    confirmedOperationId?: string,
  ): Promise<void> {
    if (this.readOnly) throw new Error('taskFlow.error.conflict');
    const previous = this.snapshotItems();
    const ids = [...boards.keys()];
    this.snapshotItems.set({ ...previous, ...Object.fromEntries(boards) });
    if (!this.repository.enabled()) {
      try {
        const stored = this.unreadable().size ? this.readStoredSnapshots() : {};
        if (stored === null) throw new Error('taskFlow.error.conflict');
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ ...stored, ...this.snapshotItems() }),
        );
      } catch (error) {
        this.snapshotItems.set(previous);
        throw error;
      }
      return;
    }
    for (const [id, board] of boards) {
      this.pendingWorkspaceIds.set(id, (this.pendingWorkspaceIds.get(id) ?? 0) + 1);
      this.queuedSnapshots.set(id, JSON.stringify(board));
    }
    const result = this.mutationQueue.then(async () => {
      let lost: string | undefined;
      try {
        const writes = [...boards.values()].map((snapshot) => ({
          snapshot,
          expectedRevision: this.revisions.get(snapshot.workspaceId) ?? 0,
        }));
        const outcome = await this.repository.saveBatch(writes, confirmedOperationId);
        if (outcome.kind === 'conflict') {
          lost = outcome.workspaceId;
          this.conflict(outcome, this.snapshot(outcome.workspaceId)!);
          throw new Error('taskFlow.error.conflict');
        }
        ids.forEach((id, i) => this.revisions.set(id, outcome.revisions[i]));
      } catch (error) {
        for (const [id, optimisticallySaved] of boards) {
          if (id === lost) continue;
          const current = this.snapshot(id);
          if (current && current !== optimisticallySaved && current !== previous[id])
            this.recovery.keep(current);
          this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
          this.acceptBoard(id, previous[id], this.revisions.get(id) ?? 0);
        }
        throw error;
      } finally {
        ids.forEach((id) => this.finishPending(id));
      }
    });
    this.mutationQueue = result.catch(() => undefined);
    try {
      await result;
    } catch (error) {
      await this.refreshBoards().catch(() => undefined);
      throw error;
    }
  }

  async createChildTasks(parentId: string, drafts: readonly TodoChildDraft[]): Promise<TodoTask[]> {
    await this.flush();
    const located = this.findTask(parentId);
    const parent = located?.task;
    if (
      !parent ||
      parent.parentRef ||
      parent.cancelledAt ||
      parent.stage === 'verified' ||
      (!parent.childRefs?.length && parent.stage !== 'todo') ||
      !drafts.length ||
      this.unreadable().has(parent.workspaceId)
    )
      throw new Error('split.invalidParent');
    const boards = new Map<string, TodoWorkspaceSnapshot>();
    const children: TodoTask[] = [];
    for (const draft of drafts) {
      const board = boards.get(draft.workspaceId) ?? this.snapshot(draft.workspaceId);
      if (!board || this.unreadable().has(draft.workspaceId)) throw new Error('split.missing');
      const base = this.buildTask(board, draft);
      if (!base) throw new Error('split.invalid');
      const child: TodoTask = {
        ...base,
        recurring: false,
        required: draft.required !== false,
        parentRef: { workspaceId: parent.workspaceId, taskId: parentId },
      };
      children.push(child);
      boards.set(board.workspaceId, { ...board, tasks: [...board.tasks, child] });
    }
    const childRefs = [
      ...(parent.childRefs ?? []),
      ...children.map((child) => ({ workspaceId: child.workspaceId, taskId: child.id })),
    ];
    const source = boards.get(parent.workspaceId) ?? located!.snapshot;
    boards.delete(parent.workspaceId);
    boards.set(parent.workspaceId, {
      ...source,
      tasks: source.tasks.map((task) =>
        task.id !== parentId
          ? task
          : {
              ...parent,
              childRefs,
              stage: 'executing',
              executionState: 'running',
              recurring: false,
              completedAt: undefined,
              updatedAt: Date.now(),
            },
      ),
    });
    await this.saveAtomic(boards);
    return children;
  }

  async cancelParent(id: string): Promise<void> {
    await this.flush();
    const parent = this.task(id);
    if (!parent?.childRefs?.length || parent.stage === 'verified' || parent.cancelledAt) return;
    const boards = new Map<string, TodoWorkspaceSnapshot>();
    const cancelledAt = Date.now();
    for (const { task } of this.family(parent).rows) {
      if (task?.stage !== 'todo' || task.attempts) continue;
      const board = boards.get(task.workspaceId) ?? this.snapshot(task.workspaceId)!;
      boards.set(task.workspaceId, {
        ...board,
        tasks: board.tasks.map((t) =>
          t.id === task.id
            ? {
                ...t,
                cancelledAt,
                stage: 'executing',
                executionState: 'stopped',
                updatedAt: cancelledAt,
              }
            : t,
        ),
      });
    }
    const source = boards.get(parent.workspaceId) ?? this.snapshot(parent.workspaceId)!;
    boards.set(parent.workspaceId, {
      ...source,
      tasks: source.tasks.map((t) =>
        t.id === id
          ? {
              ...t,
              cancelledAt,
              stage: 'executing',
              executionState: 'stopped',
              updatedAt: cancelledAt,
            }
          : t,
      ),
    });
    await this.saveAtomic(boards);
  }

  updateTask(taskId: string, draft: TodoTaskDraft): TodoTask | null {
    const located = this.findTask(taskId);
    const title = draft.title.trim();
    if (
      !located ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed' ||
      !title ||
      !located.snapshot.projects.some((item) => item.id === draft.projectId)
    ) {
      return null;
    }
    const agentChanged = draft.agentType !== located.task.agentType;
    const updated: TodoTask = {
      ...located.task,
      ...draft,
      title,
      description: draft.description.trim(),
      acceptanceCriteria: draft.acceptanceCriteria.trim(),
      workingDirectory: draft.workingDirectory.trim() || undefined,
      preferredTerminalId: draft.preferredTerminalId?.trim() || undefined,
      recurring: Boolean(draft.recurring),
      terminalId: agentChanged ? undefined : located.task.terminalId,
      nativeSessionId: agentChanged ? undefined : located.task.nativeSessionId,
      nativeSessionAgentType: agentChanged ? undefined : located.task.nativeSessionAgentType,
      accountProfileId:
        draft.accountProfileId !== undefined
          ? draft.accountProfileId.trim() || undefined
          : agentChanged
            ? undefined
            : located.task.accountProfileId,
      mcpProfileIds:
        draft.mcpProfileIds !== undefined
          ? draft.mcpProfileIds.length
            ? [...draft.mcpProfileIds]
            : undefined
          : located.task.mcpProfileIds,
      lastTerminalStatus: agentChanged ? undefined : located.task.lastTerminalStatus,
      lastError: agentChanged ? undefined : located.task.lastError,
      promptDeliveryState: agentChanged ? 'idle' : located.task.promptDeliveryState,
      promptDeliveredAt: agentChanged ? undefined : located.task.promptDeliveredAt,
      updatedAt: Date.now(),
    };
    this.replaceTask(located.snapshot, updated);
    return updated;
  }

  deleteTask(taskId: string): boolean {
    const located = this.findTask(taskId);
    if (!located || located.task.promptDeliveryState === 'sending') return false;
    this.replaceSnapshot({
      ...located.snapshot,
      tasks: located.snapshot.tasks.filter((item) => item.id !== taskId),
    });
    return true;
  }

  /**
   * Returns a running task to To do so it can be started again later.
   *
   * The terminal binding is dropped because a stopped task must stop reacting to that terminal:
   * while it is still bound, further status events and output would keep rewriting the run it no
   * longer has. The native session is kept, so the next attempt resumes the same transcript.
   * Interrupting the agent itself belongs to whoever owns the terminal, not to the board.
   */
  /**
   * Halts a run without throwing away what it was bound to.
   *
   * The terminal, its session and the captured output all stay, so the user can pick the same run
   * up again or hand it back to To do afterwards. Stopping used to be the same act as discarding the
   * attempt, which left no way to interrupt an agent and then think about it.
   */
  stopExecution(taskId: string): TodoTask | null {
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed' ||
      located.task.stage !== 'executing'
    )
      return null;
    const task: TodoTask = {
      ...located.task,
      executionState: 'stopped',
      promptDeliveryState: 'idle',
      lastError: undefined,
      updatedAt: Date.now(),
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  /**
   * Drops the current run and puts the task back in To do.
   *
   * Everything describing the attempt goes with it — terminal, output, timings — because the next
   * run starts the task from the beginning rather than continuing this one.
   */
  returnToBacklog(taskId: string): TodoTask | null {
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed' ||
      located.task.stage !== 'executing'
    )
      return null;
    const task: TodoTask = {
      ...located.task,
      stage: 'todo',
      executionState: 'idle',
      promptDeliveryState: 'idle',
      promptDeliveredAt: undefined,
      terminalId: undefined,
      lastTerminalStatus: undefined,
      outputTail: undefined,
      lastError: undefined,
      startedAt: undefined,
      completedAt: undefined,
      updatedAt: Date.now(),
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  /**
   * Records instructions added to a run that is already under way.
   *
   * Editing a task mid-run only ever changed the board: the agent had been told the old wording and
   * never heard the new one. This keeps the task and the agent saying the same thing, and unlike a
   * retry it is not a new attempt — the same run simply learns more.
   */
  amendExecution(request: TodoContinuationRequest): TodoTask | null {
    const located = this.findTask(request.taskId);
    const feedback = request.feedback.trim();
    if (
      !located ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed' ||
      located.task.stage !== 'executing' ||
      !feedback
    )
      return null;
    const task: TodoTask = {
      ...located.task,
      description: request.description.trim(),
      acceptanceCriteria: request.acceptanceCriteria.trim(),
      promptDeliveryState: 'pending',
      reviewTerminalId: undefined,
      promptOperationId: undefined,
      promptClaimedAt: undefined,
      promptRuntimeRevision: undefined,
      pendingPrompt: undefined,
      promptDeliveredAt: undefined,
      lastError: undefined,
      updatedAt: Date.now(),
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  /**
   * Hands a finished routine task back to To do so it can be run again.
   *
   * The previous run is archived into {@link TodoTask.runCount} and everything that described it —
   * terminal binding, output, session — is dropped: a repeatable chore (build / package / release)
   * has to start from a clean run, otherwise the next build would resume the transcript of the last
   * one and report its result. The validation history stays, because it is the record of past runs.
   */
  restartTask(taskId: string): TodoTask | null {
    const located = this.findTask(taskId);
    if (!located || !canRestartTodoTask(located.task)) return null;
    const now = Date.now();
    const task: TodoTask = {
      ...located.task,
      stage: 'todo',
      executionState: 'idle',
      promptDeliveryState: 'idle',
      promptDeliveredAt: undefined,
      terminalId: undefined,
      nativeSessionId: undefined,
      nativeSessionAgentType: undefined,
      lastTerminalStatus: undefined,
      outputTail: undefined,
      lastError: undefined,
      attempts: 0,
      runCount: located.task.runCount + 1,
      lastRunAt: located.task.verifiedAt ?? located.task.completedAt ?? now,
      startedAt: undefined,
      completedAt: undefined,
      verifiedAt: undefined,
      updatedAt: now,
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  beginExecution(
    taskId: string,
    binding: TodoExecutionBinding,
    continuation = false,
  ): TodoTask | null {
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.childRefs?.length ||
      located.task.cancelledAt ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed'
    )
      return null;
    const now = Date.now();
    const task: TodoTask = {
      ...located.task,
      ...binding,
      nativeSessionAgentType: binding.nativeSessionId ? located.task.agentType : undefined,
      stage: 'executing',
      executionState: 'starting',
      promptDeliveryState: 'pending',
      reviewTerminalId: undefined,
      promptOperationId: undefined,
      promptClaimedAt: undefined,
      promptRuntimeRevision: undefined,
      pendingPrompt: undefined,
      promptDeliveredAt: undefined,
      lastTerminalStatus: 'STARTING',
      lastError: undefined,
      outputTail: continuation ? located.task.outputTail : undefined,
      attempts: located.task.attempts + 1,
      startedAt: continuation ? (located.task.startedAt ?? now) : now,
      completedAt: undefined,
      verifiedAt: undefined,
      updatedAt: now,
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  markPromptSending(
    taskId: string,
    terminalId: string,
    operation?: { id: string; createdAt: number; runtimeRevision: number; prompt: string },
  ): TodoTask | null {
    const located = this.findTask(taskId);
    if (!located || located.task.terminalId !== terminalId) return null;
    const task: TodoTask = {
      ...located.task,
      promptDeliveryState: 'sending',
      promptOperationId: operation?.id,
      promptClaimedAt: operation?.createdAt,
      promptRuntimeRevision: operation?.runtimeRevision,
      pendingPrompt: operation?.prompt,
      lastError: undefined,
      updatedAt: Date.now(),
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  markPromptDelivered(taskId: string, terminalId: string): TodoTask | null {
    const located = this.findTask(taskId);
    if (!located || located.task.terminalId !== terminalId) return null;
    const now = Date.now();
    const task: TodoTask = {
      ...located.task,
      promptDeliveryState: 'delivered',
      pendingPrompt: undefined,
      promptDeliveredAt: now,
      lastError: undefined,
      updatedAt: now,
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  bindReviewTerminal(taskId: string, reviewTerminalId: string): void {
    const located = this.findTask(taskId);
    if (located?.task.promptDeliveryState === 'unconfirmed') {
      this.replaceTask(located.snapshot, { ...located.task, reviewTerminalId });
    }
  }

  markPromptUnconfirmed(
    taskId: string,
    terminalId: string,
    reason = 'taskFlow.error.deliveryUnknown',
  ): void {
    const located = this.findTask(taskId);
    if (!located || located.task.terminalId !== terminalId) return;
    this.replaceTask(located.snapshot, {
      ...located.task,
      promptDeliveryState: 'unconfirmed',
      lastError: reason,
      updatedAt: Date.now(),
    });
  }

  /** Releases only the exact operation the user reviewed. No write to the PTY is made here. */
  async confirmNotSent(taskId: string, operationId?: string): Promise<boolean> {
    if (this.readOnly) return false;
    await this.flush();
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.promptOperationId !== operationId ||
      located.task.promptDeliveryState !== 'unconfirmed'
    )
      return false;
    const reviewed: TodoTask = {
      ...located.task,
      promptDeliveryState: 'failed',
      executionState: 'failed',
      lastError: PROMPT_INTERRUPTED_ERROR,
      preferredTerminalId: located.task.reviewTerminalId ?? located.task.preferredTerminalId,
    };
    if (operationId && this.repository.hasDeliveryRegistry()) {
      const board = {
        ...located.snapshot,
        tasks: located.snapshot.tasks.map((t) => (t.id === taskId ? reviewed : t)),
      };
      try {
        await this.saveAtomic(new Map([[board.workspaceId, board]]), operationId);
      } catch (error) {
        if (error instanceof Error && error.message === 'taskFlow.error.conflict') return false;
        throw error;
      }
    } else {
      this.replaceTask(located.snapshot, reviewed);
      await this.flush();
    }
    const current = this.task(taskId);
    return current?.promptDeliveryState === 'failed' && current.promptOperationId === operationId;
  }

  setExecutionError(taskId: string, message: string, terminalId?: string): void {
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.promptDeliveryState === 'unconfirmed' ||
      (terminalId && located.task.terminalId !== terminalId)
    )
      return;
    this.replaceTask(located.snapshot, {
      ...located.task,
      stage: 'executing',
      executionState: 'failed',
      promptDeliveryState:
        located.task.promptDeliveryState === 'delivered' ? 'delivered' : 'failed',
      lastError: message,
      updatedAt: Date.now(),
    });
  }

  handleTerminalStatus(
    terminalId: string,
    status: TerminalStatus,
    failureMessage?: string,
    evidence?: { createdAt: number; runtimeRevision: number; taskComplete?: boolean },
  ): void {
    const located = this.findTaskByTerminal(terminalId);
    if (!located || located.task.stage === 'completed' || located.task.stage === 'verified') return;
    const task = located.task;
    if (task.promptDeliveryState === 'unconfirmed') {
      // Never infer delivery from a restored frame, an idle event, or a prior turn's activity.
      if (
        !evidence ||
        task.promptClaimedAt == null ||
        evidence.createdAt <= task.promptClaimedAt ||
        evidence.runtimeRevision !== task.promptRuntimeRevision ||
        !(
          ((status === 'THINKING' || status === 'RUNNING') && task.lastTerminalStatus !== status) ||
          (status === 'COMPLETED' && evidence.taskComplete)
        )
      )
        return;
      this.replaceTask(
        located.snapshot,
        this.taskWithTerminalStatus(
          {
            ...task,
            promptDeliveryState: 'delivered',
            pendingPrompt: undefined,
            lastError: undefined,
            promptDeliveredAt: evidence.createdAt,
          },
          status,
          evidence.createdAt,
        ),
      );
      if (task.promptOperationId && !this.readOnly) {
        void this.flush()
          .then(() => this.settleDelivery(task.promptOperationId!, 'delivered'))
          .catch(() => undefined);
      }
      return;
    }
    if (task.promptDeliveryState === 'sending' && task.promptOperationId) {
      return;
    }
    // A run the user stopped keeps that state. An interrupted agent usually prints a little more
    // before it settles, and letting that traffic report "running" again would erase the stop the
    // user just asked for. A terminal that actually went away still counts, because it decides
    // whether the run can be resumed at all.
    if (located.task.executionState === 'stopped' && !TERMINAL_GONE_STATUSES.includes(status)) {
      return;
    }
    this.replaceTask(
      located.snapshot,
      this.taskWithTerminalStatus(located.task, status, Date.now(), failureMessage),
    );
  }

  applyAgentEvent(event: AgentEvent): void {
    const located = this.findTaskByTerminal(event.terminalId);
    if (!located || event.agentType !== located.task.agentType) return;
    const revision = event.detail?.['runtime_revision'];
    if (
      located.task.promptDeliveryState === 'unconfirmed' &&
      (typeof revision !== 'number' ||
        revision !== located.task.promptRuntimeRevision ||
        event.createdAt <= (located.task.promptClaimedAt ?? Infinity) ||
        (located.task.nativeSessionId &&
          event.nativeSessionId &&
          located.task.nativeSessionId !== event.nativeSessionId))
    )
      return;
    const status = agentEventStatus(event);
    const nativeSessionId = event.nativeSessionId ?? located.task.nativeSessionId;
    if (
      nativeSessionId !== located.task.nativeSessionId ||
      (nativeSessionId && located.task.nativeSessionAgentType !== event.agentType)
    ) {
      this.replaceTask(located.snapshot, {
        ...located.task,
        nativeSessionId,
        nativeSessionAgentType: event.agentType,
        updatedAt: Date.now(),
      });
    }
    if (status && !this.firedBeforePromptDelivery(located.task, event, status)) {
      // A reported failure leaves the terminal running, unlike an exit that ends it.
      this.handleTerminalStatus(
        event.terminalId,
        status,
        status === 'FAILED' ? AGENT_FAILED_ERROR : undefined,
        typeof revision === 'number'
          ? {
              createdAt: event.createdAt,
              runtimeRevision: revision,
              taskComplete: event.eventType === 'task.completed',
            }
          : undefined,
      );
    }
  }

  captureTerminalOutput(terminalId: string, data: string): void {
    const located = this.findTaskByTerminal(terminalId);
    if (!located) return;
    const previous = located.task.outputTail ?? '';
    const outputTail = stripTerminalControl(`${previous}${data}`).slice(-OUTPUT_TAIL_LIMIT);
    if (outputTail === previous) return;
    this.replaceTask(
      located.snapshot,
      { ...located.task, outputTail, updatedAt: Date.now() },
      false,
    );
  }

  markCompleted(taskId: string): TodoTask | null {
    const located = this.findTask(taskId);
    if (
      !located ||
      located.task.childRefs?.length ||
      located.task.cancelledAt ||
      located.task.promptDeliveryState === 'sending' ||
      located.task.promptDeliveryState === 'unconfirmed'
    )
      return null;
    const now = Date.now();
    const task: TodoTask = {
      ...located.task,
      stage: 'completed',
      executionState: 'completed',
      lastTerminalStatus: 'COMPLETED',
      completedAt: now,
      updatedAt: now,
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  verifyTask(taskId: string, note = ''): TodoTask | null {
    const located = this.findTask(taskId);
    const current = this.task(taskId);
    if (
      !located ||
      !current ||
      current.stage !== 'completed' ||
      (current.childRefs?.length && !this.family(current).ready)
    )
      return null;
    const now = Date.now();
    const task: TodoTask = {
      ...current,
      stage: 'verified',
      verifiedAt: now,
      updatedAt: now,
      validations: [
        ...located.task.validations,
        { id: createTodoId('validation'), outcome: 'passed', note: note.trim(), createdAt: now },
      ],
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  rejectValidation(request: TodoContinuationRequest): TodoTask | null {
    const located = this.findTask(request.taskId);
    const feedback = request.feedback.trim();
    if (
      !located ||
      located.task.childRefs?.length ||
      located.task.stage !== 'completed' ||
      !feedback
    )
      return null;
    const now = Date.now();
    const task: TodoTask = {
      ...located.task,
      description: request.description.trim(),
      acceptanceCriteria: request.acceptanceCriteria.trim(),
      stage: 'executing',
      executionState: 'starting',
      promptDeliveryState: 'pending',
      reviewTerminalId: undefined,
      promptOperationId: undefined,
      promptClaimedAt: undefined,
      promptRuntimeRevision: undefined,
      pendingPrompt: undefined,
      promptDeliveredAt: undefined,
      lastError: undefined,
      completedAt: undefined,
      verifiedAt: undefined,
      updatedAt: now,
      validations: [
        ...located.task.validations,
        { id: createTodoId('validation'), outcome: 'failed', note: feedback, createdAt: now },
      ],
    };
    this.replaceTask(located.snapshot, task);
    return task;
  }

  deleteWorkspace(workspaceId: string): void {
    this.markReadable(workspaceId);
    if (!this.snapshotItems()[workspaceId]) return;
    this.snapshotItems.update((items) => {
      const next = { ...items };
      delete next[workspaceId];
      return next;
    });
    this.persist();
  }

  mergeWorkspaces(sourceWorkspaceId: string, targetWorkspace: Workspace): void {
    const source = this.snapshot(sourceWorkspaceId);
    const target = this.ensureWorkspace(targetWorkspace);
    if (!source || sourceWorkspaceId === targetWorkspace.id) return;
    const projectIds = new Set(target.projects.map((item) => item.id));
    const taskIds = new Set(target.tasks.map((item) => item.id));
    const projects = [
      ...target.projects,
      ...source.projects
        .filter((item) => !projectIds.has(item.id))
        .map((item) => ({ ...item, workspaceId: targetWorkspace.id })),
    ];
    const tasks = [
      ...target.tasks,
      ...source.tasks
        .filter((item) => !taskIds.has(item.id))
        .map((item) => ({ ...item, workspaceId: targetWorkspace.id })),
    ];
    this.snapshotItems.update((items) => {
      const next = {
        ...items,
        [targetWorkspace.id]: { ...target, projects, tasks },
      };
      delete next[sourceWorkspaceId];
      const remap = (ref: TodoChildRef): TodoChildRef =>
        ref.workspaceId === sourceWorkspaceId ? { ...ref, workspaceId: targetWorkspace.id } : ref;
      for (const board of Object.values(next)) {
        if (
          !board.tasks.some(
            (task) =>
              task.parentRef?.workspaceId === sourceWorkspaceId ||
              task.childRefs?.some((ref) => ref.workspaceId === sourceWorkspaceId),
          )
        )
          continue;
        next[board.workspaceId] = {
          ...board,
          tasks: board.tasks.map((task) => ({
            ...task,
            parentRef: task.parentRef && remap(task.parentRef),
            childRefs: task.childRefs?.map(remap),
          })),
        };
      }
      return next;
    });
    this.persist();
  }

  private findProject(
    projectId: string,
  ): { snapshot: TodoWorkspaceSnapshot; project: TodoProject } | null {
    for (const snapshot of Object.values(this.snapshotItems())) {
      const project = snapshot.projects.find((candidate) => candidate.id === projectId);
      if (project) return { snapshot, project };
    }
    return null;
  }

  private findTask(taskId: string): { snapshot: TodoWorkspaceSnapshot; task: TodoTask } | null {
    for (const snapshot of Object.values(this.snapshotItems())) {
      const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
      if (task) return { snapshot, task };
    }
    return null;
  }

  private findTaskByTerminal(
    terminalId: string,
  ): { snapshot: TodoWorkspaceSnapshot; task: TodoTask } | null {
    const matches: Array<{ snapshot: TodoWorkspaceSnapshot; task: TodoTask }> = [];
    for (const snapshot of Object.values(this.snapshotItems())) {
      for (const task of snapshot.tasks) {
        if (task.terminalId === terminalId) matches.push({ snapshot, task });
      }
    }
    return (
      matches.sort((left, right) => {
        const stageDifference =
          Number(right.task.stage === 'executing') - Number(left.task.stage === 'executing');
        return stageDifference || right.task.updatedAt - left.task.updatedAt;
      })[0] ?? null
    );
  }

  private taskWithTerminalStatus(
    task: TodoTask,
    status: TerminalStatus,
    now: number,
    failureMessage?: string,
  ): TodoTask {
    const completed = status === 'COMPLETED';
    const failed = TERMINAL_GONE_STATUSES.includes(status);
    return {
      ...task,
      stage: completed ? 'completed' : task.stage,
      executionState: terminalStatusToExecutionState(status, task.promptDeliveryState),
      promptDeliveryState: completed
        ? 'delivered'
        : failed && task.promptDeliveryState !== 'delivered'
          ? 'failed'
          : task.promptDeliveryState,
      promptDeliveredAt: completed && !task.promptDeliveredAt ? now : task.promptDeliveredAt,
      lastTerminalStatus: status,
      lastError: failed ? (failureMessage ?? TERMINAL_ENDED_ERROR) : undefined,
      completedAt: completed ? now : task.completedAt,
      updatedAt: now,
    };
  }

  /**
   * Whether a hook reported the agent getting ready before this run's prompt reached it.
   *
   * Hooks are read on a poll, so the CLI's own start-up — at its prompt, idle — can arrive after
   * the task was already handed over and would pass for an interrupted run. An ending status still
   * counts whenever it fired, because the run cannot go on either way.
   */
  private firedBeforePromptDelivery(
    task: TodoTask,
    event: AgentEvent,
    status: TerminalStatus,
  ): boolean {
    return (
      task.promptDeliveredAt !== undefined &&
      event.createdAt < task.promptDeliveredAt &&
      !TERMINAL_GONE_STATUSES.includes(status)
    );
  }

  /**
   * Fails a task whose prompt never reached its terminal.
   *
   * Delivery is driven by an in-memory arming that does not survive a restart, so a task left
   * waiting on one would otherwise sit in "waiting to send" forever, with no retry offered.
   */
  private taskWithInterruptedPrompt(task: TodoTask, now: number): TodoTask {
    if (task.promptDeliveryState === 'sending') {
      return {
        ...task,
        promptDeliveryState: 'unconfirmed',
        lastError: 'taskFlow.error.deliveryUnknown',
        updatedAt: now,
      };
    }
    if (task.promptDeliveryState !== 'pending') {
      return task;
    }
    return {
      ...task,
      executionState: 'failed',
      promptDeliveryState: 'failed',
      lastError: PROMPT_INTERRUPTED_ERROR,
      updatedAt: now,
    };
  }

  private replaceTask(snapshot: TodoWorkspaceSnapshot, task: TodoTask, persist = true): void {
    this.replaceSnapshot(
      {
        ...snapshot,
        tasks: snapshot.tasks.map((item) => (item.id === task.id ? task : item)),
      },
      persist,
    );
  }

  private replaceSnapshot(snapshot: TodoWorkspaceSnapshot, persist = true): void {
    this.snapshotItems.update((items) => ({ ...items, [snapshot.workspaceId]: snapshot }));
    if (persist) this.persist();
  }

  private normalizeSnapshot(
    workspace: Workspace,
    snapshot: TodoWorkspaceSnapshot | undefined,
  ): TodoWorkspaceSnapshot {
    if (!snapshot || !Array.isArray(snapshot.projects) || !Array.isArray(snapshot.tasks)) {
      return {
        version: 1,
        workspaceId: workspace.id,
        projects: [defaultTodoProject(workspace)],
        tasks: [],
      };
    }
    const projects =
      snapshot.projects.length > 0 ? snapshot.projects : [defaultTodoProject(workspace)];
    const projectIds = new Set(projects.map((item) => item.id));
    const fallbackProjectId = projects[0].id;
    return {
      version: 1,
      workspaceId: workspace.id,
      projects: projects.map((item) => ({ ...item, workspaceId: workspace.id })),
      tasks: snapshot.tasks.map((task) => ({
        ...task,
        workspaceId: workspace.id,
        projectId: projectIds.has(task.projectId) ? task.projectId : fallbackProjectId,
        executionState: task.executionState ?? 'idle',
        promptDeliveryState:
          task.promptDeliveryState ??
          (task.attempts > 0
            ? task.executionState === 'failed'
              ? 'failed'
              : 'delivered'
            : 'idle'),
        attempts: task.attempts ?? 0,
        recurring: task.recurring ?? false,
        runCount: task.runCount ?? 0,
        validations: task.validations ?? [],
      })),
    };
  }

  /** An unreadable legacy document is not an empty board. Keep the original
   * bytes available for recovery even if SQLite already has some projects. */
  private readStoredSnapshots(): Record<string, TodoWorkspaceSnapshot> | null {
    let value: string | null;
    try {
      value = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return {}; // Restricted browser previews may have no storage at all.
    }
    if (!value) return {};
    try {
      const parsed = JSON.parse(value) as Record<string, TodoWorkspaceSnapshot>;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private persist(): Promise<void> {
    if (this.readOnly) return Promise.resolve();
    if (this.repository.enabled()) {
      const snapshots = this.snapshotItems();
      const operations: Array<{
        id: string;
        snapshot: TodoWorkspaceSnapshot | null;
        serialized?: string;
        generation: number;
      }> = [];
      for (const [id, snapshot] of Object.entries(snapshots)) {
        if (this.unreadable().has(id)) continue;
        const serialized = JSON.stringify(snapshot);
        if (this.queuedSnapshots.get(id) !== serialized) {
          this.queuedSnapshots.set(id, serialized);
          operations.push({ id, snapshot, serialized, generation: this.generations.get(id) ?? 0 });
        }
      }
      for (const id of this.queuedSnapshots.keys()) {
        if (!(id in snapshots) && !this.unreadable().has(id)) {
          this.queuedSnapshots.delete(id);
          operations.push({ id, snapshot: null, generation: this.generations.get(id) ?? 0 });
        }
      }
      if (!operations.length) return this.mutationQueue;
      for (const operation of operations) {
        this.pendingWorkspaceIds.set(
          operation.id,
          (this.pendingWorkspaceIds.get(operation.id) ?? 0) + 1,
        );
      }
      this.mutationQueue = this.mutationQueue.then(async () => {
        let completed = 0;
        try {
          for (const operation of operations) {
            if ((this.generations.get(operation.id) ?? 0) !== operation.generation) {
              // The conflict handler preserved the most recent draft, including this queued change.
              completed++;
              this.finishPending(operation.id);
              continue;
            }
            if (operation.snapshot) {
              await this.saveBoard(operation.snapshot);
            } else {
              await this.repository.delete(operation.id);
              this.revisions.delete(operation.id);
            }
            completed++;
            this.finishPending(operation.id);
          }
          this.storageErrorState.set(null);
        } catch (error) {
          for (const operation of operations.slice(completed)) {
            if (this.queuedSnapshots.get(operation.id) === operation.serialized) {
              this.queuedSnapshots.delete(operation.id);
            }
            this.finishPending(operation.id);
          }
          this.storageErrorState.set(String(error));
        }
      });
      return this.mutationQueue;
    }
    try {
      const stored = this.unreadable().size ? this.readStoredSnapshots() : {};
      if (stored === null) return Promise.resolve();
      const next = { ...this.snapshotItems() };
      for (const id of this.unreadable()) if (Object.hasOwn(stored, id)) next[id] = stored[id];
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // The in-memory board remains usable in restricted previews.
    }
    return Promise.resolve();
  }

  private finishPending(workspaceId: string): void {
    const count = (this.pendingWorkspaceIds.get(workspaceId) ?? 1) - 1;
    if (count === 0) this.pendingWorkspaceIds.delete(workspaceId);
    else this.pendingWorkspaceIds.set(workspaceId, count);
  }
}
