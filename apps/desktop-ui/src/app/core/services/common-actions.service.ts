import { inject, Injectable, signal } from '@angular/core';

import { createId } from '../models/identifiers';
import {
  commonActionSignature as signature,
  commonActionTerminal,
  parseActionSuggestions,
  validateCommonAction,
} from '../models/common-action';
import type { CommonAction, CommonActionCategory, Workspace } from '../models/workspace.models';
import { AppStateService } from './app-state.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { hasBackend } from './tauri-runtime';
import { WorkspaceRepository } from './workspace.repository';

export interface ActionSuggestion extends CommonAction {
  selected: boolean;
}
export interface ActionReview {
  requestId: string;
  waiting: boolean;
  suggestions: ActionSuggestion[];
  terminalId?: string;
  phase?: 'starting' | 'reading';
  error?: string;
  duplicateCount?: number;
}

export interface CommonActionBatchResult {
  added: CommonAction[];
  skippedDuplicates: number;
  totalActions: number;
}

export interface CommonActionUpdatePatch {
  name?: string;
  command?: string;
  workingDirectory?: string;
  description?: string;
  category?: CommonActionCategory;
  environment?: Record<string, string>;
  pinned?: boolean;
}

export interface CommonActionUpdateResult {
  action: CommonAction;
  merged: boolean;
}

const DEFAULT_TERMINAL_COLS = 120;
const DEFAULT_TERMINAL_ROWS = 30;

export { validateCommonAction } from '../models/common-action';

@Injectable({ providedIn: 'root' })
export class CommonActionsService {
  private readonly state = inject(AppStateService);
  private readonly gateway = inject(TerminalGatewayService);
  private readonly repository = inject(WorkspaceRepository);
  readonly reviews = signal<Record<string, ActionReview>>({});
  readonly busy = signal<ReadonlySet<string>>(new Set());

  workspace(id: string): Workspace {
    const workspace = this.state.workspaces().find((item) => item.id === id);
    if (!workspace) throw new Error('项目不存在。');
    return workspace;
  }

  beginRecognition(
    workspaceId: string,
    terminalId?: string,
    phase: 'starting' | 'reading' = 'reading',
  ): string {
    this.workspace(workspaceId);
    if (this.reviews()[workspaceId]?.waiting)
      throw new Error('正在识别，请等待结果或取消本次识别。');
    const requestId = createId();
    this.reviews.update((items) => ({
      ...items,
      [workspaceId]: { requestId, waiting: true, suggestions: [], terminalId, phase },
    }));
    return requestId;
  }

  updateRecognition(
    workspaceId: string,
    requestId: string,
    patch: Pick<Partial<ActionReview>, 'phase' | 'error' | 'waiting'>,
  ): void {
    this.reviews.update((items) => {
      const review = items[workspaceId];
      return review?.requestId === requestId && review.waiting
        ? { ...items, [workspaceId]: { ...review, ...patch } }
        : items;
    });
  }

  discard(workspaceId: string): void {
    this.reviews.update((items) => {
      const next = { ...items };
      delete next[workspaceId];
      return next;
    });
  }

  /** Stages proposals for an active recognition session in the review tab. */
  propose(workspaceId: string, requestId: string, actionsJson: string): ActionReview {
    const workspace = this.workspace(workspaceId);
    const current = this.reviews()[workspaceId];
    if (!current || current.requestId !== requestId || !current.waiting)
      throw new Error('识别请求已取消或过期，请重新开始识别。');
    const candidates = parseActionSuggestions(actionsJson, workspace.projectPath).map((value) => ({
      ...value,
      environment: value.environment ?? {},
      id: createId(),
      selected: true,
    }));
    const signatures = new Set((workspace.commonActions ?? []).map(signature));
    const suggestions = candidates.filter((item) => {
      const key = signature(item);
      if (signatures.has(key)) return false;
      signatures.add(key);
      return true;
    });
    const review = {
      ...current,
      waiting: false,
      suggestions,
      duplicateCount: candidates.length - suggestions.length,
    };
    this.reviews.update((items) => ({ ...items, [workspaceId]: review }));
    return review;
  }

  /**
   * Validates, deduplicates, and immediately persists one or more actions from an agent without
   * requiring an active recognition session. Never starts any command.
   */
  async addActions(
    workspaceId: string,
    actionsJson: string,
    options?: { pinned?: boolean },
  ): Promise<CommonActionBatchResult> {
    return this.exclusive(workspaceId, async () => {
      const workspace = this.workspace(workspaceId);
      const candidates = parseActionSuggestions(actionsJson, workspace.projectPath);
      const actions = [...(workspace.commonActions ?? [])];
      const signatures = new Set(actions.map(signature));
      const added: CommonAction[] = [];
      for (const candidate of candidates) {
        const action: CommonAction = {
          ...candidate,
          id: createId(),
          ...(options?.pinned ? { pinned: true } : {}),
        };
        const key = signature(action);
        if (signatures.has(key)) continue;
        signatures.add(key);
        actions.push(action);
        added.push(action);
      }
      if (added.length > 0) {
        await this.state.saveCommonActions(workspaceId, actions);
        await this.repository.flush();
      }
      return {
        added,
        skippedDuplicates: candidates.length - added.length,
        totalActions: actions.length,
      };
    });
  }

  /**
   * Updates an existing saved action in place, preserving its id and terminal binding.
   * Resolves relative working directories against the workspace root and never starts or stops
   * any terminal process.
   */
  async updateAction(
    workspaceId: string,
    actionId: string,
    patch: CommonActionUpdatePatch,
  ): Promise<CommonActionUpdateResult> {
    return this.exclusive(workspaceId, async () => {
      const workspace = this.workspace(workspaceId);
      const actions = [...(workspace.commonActions ?? [])];
      const index = actions.findIndex((item) => item.id === actionId);
      if (index < 0) throw new Error('常用操作不存在。');
      const existing = actions[index];
      const category = patch.category ?? existing.category;
      const environment = patch.environment !== undefined ? patch.environment : existing.environment;
      const [validated] = parseActionSuggestions(
        JSON.stringify([
          {
            name: patch.name ?? existing.name,
            command: patch.command ?? existing.command,
            workingDirectory: patch.workingDirectory ?? existing.workingDirectory,
            description: patch.description ?? existing.description,
            ...(category !== undefined ? { category } : {}),
            ...(environment !== undefined ? { environment } : {}),
          },
        ]),
        workspace.projectPath,
      );
      const pinned = patch.pinned !== undefined ? patch.pinned : !!existing.pinned;
      const updated: CommonAction = {
        ...validated,
        id: existing.id,
        ...(existing.terminalId !== undefined ? { terminalId: existing.terminalId } : {}),
        ...(pinned ? { pinned: true } : {}),
      };
      const key = signature(updated);
      const duplicate = actions.find((item) => item.id !== actionId && signature(item) === key);
      actions[index] = updated;
      await this.state.saveCommonActions(workspaceId, actions);
      await this.repository.flush();
      const saved =
        this.workspace(workspaceId).commonActions?.find((item) => item.id === actionId) ??
        this.workspace(workspaceId).commonActions?.find((item) => signature(item) === key) ??
        updated;
      return {
        action: saved,
        merged: !!duplicate,
      };
    });
  }

  editSuggestion(workspaceId: string, id: string, patch: Partial<ActionSuggestion>): void {
    this.reviews.update((items) => {
      const review = items[workspaceId];
      if (!review) return items;
      return {
        ...items,
        [workspaceId]: {
          ...review,
          suggestions: review.suggestions.map((item) =>
            item.id === id ? { ...item, ...patch, id } : item,
          ),
        },
      };
    });
  }

  async confirm(workspaceId: string): Promise<number> {
    return this.exclusive(workspaceId, async () => {
      const review = this.reviews()[workspaceId];
      if (!review || review.waiting) throw new Error('请先等待识别完成。');
      const selected = review.suggestions.filter((item) => item.selected);
      if (!selected.length) throw new Error('请选择要添加的操作。');
      const actions = [...(this.workspace(workspaceId).commonActions ?? [])];
      const initialCount = actions.length;
      const signatures = new Set(actions.map(signature));
      for (const item of selected) {
        const action = { ...validateCommonAction(item), id: item.id };
        const key = signature(action);
        if (signatures.has(key)) continue;
        signatures.add(key);
        actions.push(action);
      }
      if (actions.length > initialCount) await this.state.saveCommonActions(workspaceId, actions);
      this.discard(workspaceId);
      return actions.length - initialCount;
    });
  }

  /** Returns the retained name when this draft merged with another entry. */
  async save(workspaceId: string, draft: CommonAction): Promise<string | undefined> {
    return this.exclusive(workspaceId, async () => {
      const actions = [...(this.workspace(workspaceId).commonActions ?? [])];
      const index = actions.findIndex((item) => item.id === draft.id);
      const action = {
        ...validateCommonAction(draft),
        id: draft.id,
        terminalId: actions[index]?.terminalId,
        ...(actions[index]?.pinned ? { pinned: true } : {}),
      };
      const key = signature(action);
      const duplicate = actions.find((item) => item.id !== draft.id && signature(item) === key);
      if (duplicate && index < 0) return duplicate.name;
      if (index < 0) actions.push(action);
      else actions[index] = action;
      await this.state.saveCommonActions(workspaceId, actions);
      return duplicate
        ? this.workspace(workspaceId).commonActions?.find((item) => signature(item) === key)?.name
        : undefined;
    });
  }

  async setPinned(workspaceId: string, id: string, pinned: boolean): Promise<void> {
    await this.exclusive(workspaceId, async () => {
      const action = this.action(workspaceId, id);
      if (!!action.pinned === pinned) return;
      await this.state.saveCommonActions(
        workspaceId,
        (this.workspace(workspaceId).commonActions ?? []).map(item =>
          item.id === id ? { ...item, pinned } : item),
      );
    });
  }

  /** Move between visible slots only. A search or status filter must not move hidden actions. */
  async reorder(workspaceId: string, visibleIds: readonly string[], id: string, targetId: string): Promise<void> {
    if (id === targetId) return;
    await this.exclusive(workspaceId, async () => {
      const actions = this.workspace(workspaceId).commonActions ?? [];
      const visible = new Set(visibleIds);
      const rows = actions.filter((item) => visible.has(item.id));
      const from = visibleIds.indexOf(id);
      const to = visibleIds.indexOf(targetId);
      if (from < 0 || to < 0 || rows.length !== visibleIds.length ||
          rows.some((item, index) => item.id !== visibleIds[index])) {
        throw new Error('操作列表已变化，请重新排序。');
      }
      const [moved] = rows.splice(from, 1);
      rows.splice(to, 0, moved);
      let index = 0;
      await this.state.saveCommonActions(
        workspaceId,
        actions.map((item) => visible.has(item.id) ? rows[index++] : item),
      );
    });
  }

  async remove(workspaceId: string, id: string): Promise<void> {
    await this.exclusive(workspaceId, () =>
      this.state.saveCommonActions(
        workspaceId,
        (this.workspace(workspaceId).commonActions ?? []).filter((item) => item.id !== id),
      ),
    );
  }

  async run(workspaceId: string, id: string, restart = false): Promise<string> {
    return this.exclusive(workspaceId, async () => {
      if (!hasBackend()) throw new Error('请在桌面应用中运行常用操作。');
      const workspace = this.workspace(workspaceId);
      const action = this.action(workspaceId, id);
      const validated = validateCommonAction(action);
      const previous = commonActionTerminal(action, workspace.terminals);
      if (previous) {
        if (!restart && (await this.gateway.liveTerminals()).has(previous.id)) return previous.id;
        // Close is idempotent and authoritative; a liveness snapshot can already be stale.
        await this.gateway.close(previous.id);
        this.state.removeTerminal(previous.id);
      }
      const terminal = this.state.createTerminal(
        {
          agentType: 'shell',
          commonActionId: id,
          name: action.name,
          command: validated.command,
          workingDirectory: validated.workingDirectory,
          environment: validated.environment,
        },
        workspaceId,
      );
      if (!terminal) throw new Error('无法创建操作终端。');
      try {
        await this.gateway.start(
          terminal,
          DEFAULT_TERMINAL_COLS,
          DEFAULT_TERMINAL_ROWS,
          workspaceId,
        );
        // A background operation may have no mounted console to report startup. Keep a fast exit's newer result.
        const started = this.workspace(workspaceId).terminals.find(
          (item) => item.id === terminal.id,
        );
        if (started?.status === 'STARTING' && !this.state.hasTerminalExited(terminal.id))
          this.state.updateTerminalStatus(terminal.id, 'RUNNING');
        await this.state.saveCommonActions(
          workspaceId,
          (this.workspace(workspaceId).commonActions ?? []).map((item) =>
            item.id === id ? { ...item, terminalId: terminal.id } : item,
          ),
        );
        await this.repository.flush();
        return terminal.id;
      } catch (error) {
        try {
          await this.gateway.close(terminal.id);
        } catch (cleanupError) {
          this.state.markTerminalExited(terminal.id, 'FAILED');
          throw new Error(
            `操作启动未完成，且无法确认终端已停止。请在终端列表检查：${String(cleanupError)}`,
          );
        }
        this.state.removeTerminal(terminal.id);
        await this.repository.flush();
        throw error;
      }
    });
  }

  async stop(workspaceId: string, id: string): Promise<void> {
    await this.exclusive(workspaceId, async () => {
      const action = this.action(workspaceId, id);
      const terminal = commonActionTerminal(action, this.workspace(workspaceId).terminals);
      if (!terminal) throw new Error('操作尚未启动。');
      await this.gateway.close(terminal.id);
      this.state.markTerminalExited(terminal.id, 'STOPPED');
      await this.repository.flush();
    });
  }

  private action(workspaceId: string, id: string): CommonAction {
    const action = this.workspace(workspaceId).commonActions?.find((item) => item.id === id);
    if (!action) throw new Error('常用操作不存在。');
    return action;
  }

  private async exclusive<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
    if (this.busy().has(workspaceId)) throw new Error('此项目的操作正在处理中。');
    this.busy.update((items) => new Set([...items, workspaceId]));
    try {
      return await operation();
    } finally {
      this.busy.update((items) => new Set([...items].filter((id) => id !== workspaceId)));
    }
  }
}
