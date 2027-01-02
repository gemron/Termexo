import { computed, inject, Injectable, signal } from '@angular/core';
import { isFinishedCommonAction, uniqueCommonActions } from '../models/common-action';

import {
  AgentEvent,
  agentEventStatus,
  matchesAgentRuntime,
  TOOL_STARTED_EVENT_TYPE,
} from '../models/agent.models';
import { isApprovalFor, resolveTerminalApprovalLevel } from '../models/approval.models';
import { createId } from '../models/identifiers';
import {
  AGENT_LABELS,
  ANTIGRAVITY_DEFAULT_MODEL,
  type ApprovalLevel,
  type ClaudePermissionMode,
  CommonAction,
  AgentType,
  CreateTerminalInput,
  DEFAULT_TERMINAL_GRID_DIMENSION,
  DEFAULT_WORKSPACE_THEME_COLOR,
  KIMI_DEFAULT_MODEL,
  LayoutMode,
  normalizeTerminalGridDimension,
  normalizeWorkspaceThemeColor,
  OPENCODE_DEFAULT_MODEL,
  TerminalSession,
  TerminalStatus,
  Workspace,
} from '../models/workspace.models';
import { UnlistenFn } from './backend-bridge';
import { RemoteConnectionService } from './remote-connection.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { TerminalRestoreService } from './terminal-restore.service';
import { hasBackend, runtimeMode, workbenchWindowId } from './tauri-runtime';
import { WorkspaceRepository } from './workspace.repository';
import {
  WorkspaceOrganizationService,
  type WorkspacePlacement,
  type WorkspaceSortMode,
} from './workspace-organization.service';

// The host resolves its own default, including when this page is a remote browser.
const DEFAULT_SHELL = '';
const SELECTED_TERMINALS_STORAGE_KEY = 'termexo.selectedTerminals.v1';

function rememberApproval(workspace: Workspace, terminal: TerminalSession): Workspace {
  const session = terminal.nativeSessionId?.trim();
  if (!session || terminal.agentType === 'shell' || terminal.accountLogin || terminal.commonActionId ||
      (terminal.agentType === 'claude' && /\sattach\s+/.test(terminal.command ?? ''))) return workspace;
  return {
    ...workspace,
    sessionApprovals: {
      ...workspace.sessionApprovals,
      [terminal.agentType + ':' + session]: resolveTerminalApprovalLevel(terminal),
    },
  };
}

function withUniqueActions(workspace: Workspace): Workspace {
  if (!workspace.commonActions?.length) return workspace;
  const commonActions = uniqueCommonActions(workspace.commonActions, workspace.terminals);
  return commonActions === workspace.commonActions ? workspace : { ...workspace, commonActions };
}

/**
 * How long before this client loaded an adopted terminal's hook events still count.
 *
 * A terminal that kept running across a reload went on reporting while no window was listening,
 * and those events must still reach it. Older ones were already applied by the window that saved
 * the status this client loaded; replaying them would undo whatever the user did since, such as a
 * notice they cleared. The window covers a reload or a remote page opening with room to spare.
 */
const ADOPTED_TERMINAL_EVENT_GRACE_MS = 30_000;

/**
 * What a restart changes about a terminal. `model` and `profileId` always describe the terminal
 * after the restart; the two optional ids keep whatever the terminal already had when a switch
 * does not touch them, so switching a model cannot silently drop the account or the MCP profile.
 */
export interface TerminalRestartChanges {
  tuning?: Pick<TerminalSession, 'effort' | 'fastMode'>;
  model: string;
  profileId?: string;
  mcpProfileId?: string;
  accountProfileId?: string;
  approvalLevel?: ApprovalLevel;
  autoConfirm?: boolean;
  claudePermissionMode?: ClaudePermissionMode;
  /** When set, keeps the native session ID across a same-account model switch. */
  preserveNativeSessionId?: string;
}

/**
 * The sample workspaces the browser preview opens on.
 *
 * Imported on demand so the desktop build, which never seeds them, does not carry three
 * workspaces' worth of fixture data in its first load.
 */
async function loadPreviewWorkspaces(): Promise<Workspace[]> {
  const { createDefaultWorkspaces } = await import('../models/workspace.fixtures');
  return createDefaultWorkspaces();
}

@Injectable({ providedIn: 'root' })
export class AppStateService {
  private readonly repository = inject(WorkspaceRepository);
  private readonly workspaceOrganization = inject(WorkspaceOrganizationService);
  private readonly remoteConnection = inject(RemoteConnectionService);
  private readonly gateway = inject(TerminalGatewayService);
  private readonly restore = inject(TerminalRestoreService);
  /**
   * Terminals that were already running when this client loaded.
   *
   * Populated once by {@link initialize} and read by the startup launch refreshes, which must not
   * regenerate a launch — or ask the user to reclaim a session — for an agent still working.
   */
  private readonly adoptedTerminals = signal<ReadonlySet<string>>(new Set());

  /** Whether the terminal was already running when this client loaded, and so was adopted. */
  isAdoptedTerminal(terminalId: string): boolean {
    return this.adoptedTerminals().has(terminalId);
  }
  private readonly workspaceItems = signal<Workspace[]>([]);
  private readonly activeWorkspaceId = signal<string | null>(null);
  private readonly activeTerminalId = signal<string | null>(null);
  /** Local view state: each client can keep its own selected terminal without rewriting a workspace. */
  private readonly selectedTerminalIds = this.loadSelectedTerminalIds();
  private unwatchWorkspaces?: UnlistenFn;
  /** Events created before this describe a process this client never saw start. */
  private readonly loadedAt = Date.now();
  /**
   * When each terminal's status last changed, so an event describing an earlier moment cannot
   * overwrite it. Local writes are stamped with the clock, hook events with when they fired.
   */
  private readonly statusChanges = new Map<string, {
    at: number;
    occurrence?: { since: number; sequence: number; timedOut: boolean };
  }>();
  private statusSequence = 0;
  /** Grok may deliver the previous turn's ending after the next prompt has already started. */
  private readonly grokPromptIds = new Map<string, string[]>();
  /** The runtime revision each terminal's process exited at; a relaunch moves past it. */
  private readonly exitedRevisions = new Map<string, number>();

  readonly workspaces = this.workspaceItems.asReadonly();
  readonly organization = this.workspaceOrganization.organization;
  readonly workspaceTags = this.workspaceOrganization.tags;
  readonly activeWorkspace = computed(
    () => this.workspaceItems().find((item) => item.id === this.activeWorkspaceId()) ?? null,
  );
  readonly activeTerminal = computed(() => {
    const workspace = this.activeWorkspace();
    return (
      workspace?.terminals.find((terminal) => terminal.id === this.activeTerminalId()) ??
      workspace?.terminals[0] ??
      null
    );
  });
  readonly runningAgentCount = computed(
    () =>
      this.activeWorkspace()?.terminals.filter(
        (terminal) =>
          terminal.agentType !== 'shell' &&
          !this.restore.inactive(terminal) &&
          !['STOPPED', 'FAILED', 'DISCONNECTED'].includes(terminal.status),
      ).length ?? 0,
  );
  readonly claudeTerminalCount = computed(
    () =>
      this.activeWorkspace()?.terminals.filter((terminal) => terminal.agentType === 'claude')
        .length ?? 0,
  );
  readonly codexTerminalCount = computed(
    () =>
      this.activeWorkspace()?.terminals.filter((terminal) => terminal.agentType === 'codex')
        .length ?? 0,
  );
  readonly openCodeTerminalCount = computed(
    () =>
      this.activeWorkspace()?.terminals.filter((terminal) => terminal.agentType === 'opencode')
        .length ?? 0,
  );

  agentCountFor(agentType: 'claude' | 'codex' | 'opencode'): number {
    return (
      this.activeWorkspace()?.terminals.filter((terminal) => terminal.agentType === agentType)
        .length ?? 0
    );
  }

  /**
   * Loads the stored workspaces, either taking ownership of them or attaching to them.
   *
   * A remote browser shares the desktop app's terminals rather than owning them, so it must not
   * restart what is already running, invent a default workspace or write the whole set back: the
   * desktop window is the one that decides what those rows say.
   */
  async initialize(): Promise<void> {
    const attaching = this.isAttachedRuntime();
    const [storedWorkspaces, live] = await Promise.all([
      this.repository.list(),
      this.gateway.liveTerminals(),
    ]);
    this.adoptedTerminals.set(new Set(live.keys()));
    const initialWorkspaces = attaching && hasBackend()
      ? this.attachToRunningTerminals(storedWorkspaces, live)
      : storedWorkspaces.length > 0
        ? this.restartRestoredTerminals(storedWorkspaces, live)
        : // A real first run opens on the guide instead: the sample workspaces pointed at folders
          // that do not exist on this machine, and their Agent terminals resumed session ids that
          // never did either. The browser preview keeps them — a simulated terminal with nothing
          // to show is not a preview of anything.
          hasBackend()
          ? []
          : await loadPreviewWorkspaces();

    // Reconcile live terminals before picking which duplicate owns the saved action.
    const orderedWorkspaces = this.normalizeWorkspaceOrder(initialWorkspaces.map(withUniqueActions));
    this.workspaceOrganization.initialize(orderedWorkspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(orderedWorkspaces)),
    );
    const firstWorkspace = orderedWorkspaces[0];
    this.activeWorkspaceId.set(firstWorkspace?.id ?? null);
    this.setActiveTerminal(
      firstWorkspace,
      firstWorkspace ? this.rememberedTerminal(firstWorkspace) : null,
    );

    await this.watchExternalChanges();
    if (attaching) {
      // A reconnect can have missed any number of change events, so the whole set is re-read.
      this.remoteConnection.onReconnected(() => void this.reloadFromRepository());
      return;
    }

    await this.repository.saveAll(orderedWorkspaces);
  }

  /** Re-reads every workspace from the store, discarding whatever this client held. */
  async reloadFromRepository(): Promise<void> {
    const storedWorkspaces = await this.repository.list();
    const restored = this.isAttachedRuntime()
      ? this.attachToRunningTerminals(storedWorkspaces, await this.gateway.liveTerminals())
      : storedWorkspaces;
    const workspaces = this.normalizeWorkspaceOrder(restored.map(withUniqueActions));
    this.workspaceOrganization.ensureWorkspaces(workspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(workspaces)),
    );
    const activeWorkspace =
      workspaces.find((workspace) => workspace.id === this.activeWorkspaceId()) ??
      workspaces[0] ??
      null;
    this.activeWorkspaceId.set(activeWorkspace?.id ?? null);
    if (!activeWorkspace?.terminals.some((terminal) => terminal.id === this.activeTerminalId())) {
      this.setActiveTerminal(
        activeWorkspace,
        activeWorkspace ? this.rememberedTerminal(activeWorkspace) : null,
      );
    }
  }

  /**
   * Applies a workspace another client saved.
   *
   * Deliberately never written back: the change already reached the store, and echoing it would
   * overwrite whatever its author saved in the meantime.
   */
  applyExternalWorkspace(incomingWorkspace: Workspace): void {
    const workspace = withUniqueActions(incomingWorkspace);
    const workspaces = this.workspaceItems();
    const existing = workspaces.find((item) => item.id === workspace.id);
    // A workspace edit can arrive from an older launch, including a legacy snapshot with
    // no revision. Rolling back the desktop revision also removes the tab from the restore
    // queue, mounting its panel with a previous process's command and exit status.
    const attached = this.isAttachedRuntime();
    const localTerminals = new Map(existing?.terminals.map(t => [t.id, t]));
    const reconciledWorkspace = {
      ...workspace,
      terminals: workspace.terminals.map((incoming) => {
        const local = localTerminals.get(incoming.id);
        if (local?.runtimeRevision == null || local.runtimeRevision <= (incoming.runtimeRevision ?? -1)) {
          return incoming;
        }
        // Viewers still follow the host's statuses without resetting their PTY subscription.
        if (attached) return { ...incoming, runtimeRevision: local.runtimeRevision };
        // Tab edits are independent of the process the desktop is starting or running.
        return { ...local, name: incoming.name, tabPinned: incoming.tabPinned };
      }),
    };
    this.recordExternalStatusChanges(existing, reconciledWorkspace);
    const merged = existing
      ? workspaces.map((item) => (item.id === reconciledWorkspace.id ? reconciledWorkspace : item))
      : [...workspaces, reconciledWorkspace];
    const orderedWorkspaces = this.normalizeWorkspaceOrder(
      // A workspace saved without a sort order is appended: the sort is stable, so it keeps the
      // position it was merged into rather than jumping to the front.
      [...merged].sort(
        (left, right) =>
          (left.sortOrder ?? Number.MAX_SAFE_INTEGER) -
          (right.sortOrder ?? Number.MAX_SAFE_INTEGER),
      ),
    );
    this.workspaceOrganization.ensureWorkspaces(orderedWorkspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(orderedWorkspaces)),
    );

    if (!this.activeWorkspaceId()) {
      const firstWorkspace = orderedWorkspaces[0];
      this.activeWorkspaceId.set(firstWorkspace?.id ?? null);
      this.setActiveTerminal(
        firstWorkspace,
        firstWorkspace ? this.rememberedTerminal(firstWorkspace) : null,
      );
      return;
    }
    const activeWorkspace = this.activeWorkspace();
    if (
      activeWorkspace?.id === workspace.id &&
      !workspace.terminals.some((terminal) => terminal.id === this.activeTerminalId())
    ) {
      // The other client closed the terminal this one was looking at.
      this.setActiveTerminal(workspace, this.rememberedTerminal(workspace));
    }
  }

  /** Drops a workspace another client deleted, without writing anything back. */
  removeExternalWorkspace(workspaceId: string): void {
    const workspaces = this.workspaceItems();
    const removedIndex = workspaces.findIndex((workspace) => workspace.id === workspaceId);
    if (removedIndex < 0) {
      return;
    }

    const remainingWorkspaces = this.normalizeWorkspaceOrder(
      workspaces.filter((workspace) => workspace.id !== workspaceId),
    );
    this.workspaceOrganization.ensureWorkspaces(remainingWorkspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(remainingWorkspaces)),
    );
    this.forgetWorkspaceTerminal(workspaceId);
    if (this.activeWorkspaceId() !== workspaceId) {
      return;
    }

    const nextWorkspace =
      remainingWorkspaces[Math.min(removedIndex, remainingWorkspaces.length - 1)];
    this.activeWorkspaceId.set(nextWorkspace?.id ?? null);
    this.setActiveTerminal(
      nextWorkspace,
      nextWorkspace ? this.rememberedTerminal(nextWorkspace) : null,
    );
  }

  selectWorkspace(workspaceId: string): void {
    const workspace = this.workspaceItems().find((item) => item.id === workspaceId);
    if (!workspace) {
      return;
    }

    if (this.isAttachedRuntime()) {
      // Persisting `lastOpenedAt` would write the whole row back, clobbering terminal state the
      // desktop window has changed but not yet flushed. Switching views is a local act anyway.
      this.activeWorkspaceId.set(workspaceId);
      this.setActiveTerminal(workspace, this.rememberedTerminal(workspace));
      return;
    }

    const updatedWorkspace = { ...workspace, lastOpenedAt: Date.now() };
    this.replaceWorkspace(updatedWorkspace);
    this.activeWorkspaceId.set(workspaceId);
    this.setActiveTerminal(updatedWorkspace, this.rememberedTerminal(updatedWorkspace));
    void this.repository.save(updatedWorkspace);
  }

  selectTerminal(terminalId: string): void {
    const workspace = this.activeWorkspace();
    if (workspace?.terminals.some((terminal) => terminal.id === terminalId)) {
      this.setActiveTerminal(workspace, terminalId);
    }
  }

  async createWorkspace(name: string, projectPath: string): Promise<Workspace | null> {
    const normalizedName = name.trim();
    const normalizedPath = projectPath.trim();
    if (!normalizedName || !normalizedPath) {
      return null;
    }

    const workspace: Workspace = {
      id: createId(),
      name: normalizedName,
      themeColor: DEFAULT_WORKSPACE_THEME_COLOR,
      sortOrder: this.workspaceItems().length,
      projectPath: normalizedPath,
      projectType: 'Local project',
      activeBranch: 'main',
      favorite: false,
      lastOpenedAt: Date.now(),
      layout: 'single',
      gridColumns: DEFAULT_TERMINAL_GRID_DIMENSION,
      gridRows: DEFAULT_TERMINAL_GRID_DIMENSION,
      terminals: [],
    };

    // A workspace must exist in storage before a terminal can be launched into it.
    // Keep the current selection intact when the write fails so creation can be retried.
    await this.repository.save(workspace);
    this.workspaceItems.update((items) => [...items, workspace]);
    this.workspaceOrganization.ensureWorkspaces(this.workspaceItems());
    this.applyWorkspaceOrganizationOrder();
    this.activeWorkspaceId.set(workspace.id);
    this.setActiveTerminal(workspace, null);
    return workspace;
  }

  async deleteWorkspace(workspaceId: string): Promise<Workspace | null> {
    const workspaces = this.workspaceItems();
    const removedIndex = workspaces.findIndex((workspace) => workspace.id === workspaceId);
    if (removedIndex < 0) {
      return null;
    }

    const removedWorkspace = workspaces[removedIndex];
    const remainingWorkspaces = this.normalizeWorkspaceOrder(
      workspaces.filter((workspace) => workspace.id !== workspaceId),
    );
    await this.repository.delete(workspaceId);
    await this.repository.saveAll(remainingWorkspaces);
    this.workspaceOrganization.ensureWorkspaces(remainingWorkspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(remainingWorkspaces)),
    );
    this.forgetWorkspaceTerminal(workspaceId);

    if (this.activeWorkspaceId() === workspaceId) {
      const nextWorkspace =
        remainingWorkspaces[Math.min(removedIndex, remainingWorkspaces.length - 1)];
      this.activeWorkspaceId.set(nextWorkspace?.id ?? null);
      this.setActiveTerminal(
        nextWorkspace,
        nextWorkspace ? this.rememberedTerminal(nextWorkspace) : null,
      );
    }

    return removedWorkspace;
  }

  async mergeWorkspaces(
    sourceWorkspaceId: string,
    targetWorkspaceId: string,
  ): Promise<Workspace | null> {
    if (sourceWorkspaceId === targetWorkspaceId) {
      return null;
    }

    const workspaces = this.workspaceItems();
    const sourceWorkspace = workspaces.find((workspace) => workspace.id === sourceWorkspaceId);
    const targetWorkspace = workspaces.find((workspace) => workspace.id === targetWorkspaceId);
    if (!sourceWorkspace || !targetWorkspace) {
      return null;
    }

    const targetTerminalIds = new Set(targetWorkspace.terminals.map((terminal) => terminal.id));
    const movedTerminals = sourceWorkspace.terminals.filter(
      (terminal) => !targetTerminalIds.has(terminal.id),
    );
    const mergedWorkspace: Workspace = {
      ...targetWorkspace,
      lastOpenedAt: Date.now(),
      sessionApprovals: { ...sourceWorkspace.sessionApprovals, ...targetWorkspace.sessionApprovals },
      terminals: [...targetWorkspace.terminals, ...movedTerminals],
    };
    const mergedWorkspaces = this.normalizeWorkspaceOrder(
      workspaces
        .filter((workspace) => workspace.id !== sourceWorkspaceId)
        .map((workspace) => (workspace.id === targetWorkspaceId ? mergedWorkspace : workspace)),
    );
    const normalizedMergedWorkspace = mergedWorkspaces.find(
      (workspace) => workspace.id === targetWorkspaceId,
    )!;

    await this.repository.saveAll(mergedWorkspaces);
    try {
      await this.repository.delete(sourceWorkspaceId);
    } catch (error) {
      await this.repository.saveAll(workspaces).catch(() => undefined);
      throw error;
    }

    const previouslyActiveWorkspaceId = this.activeWorkspaceId();
    const previouslyActiveTerminalId = this.activeTerminalId();
    this.workspaceOrganization.ensureWorkspaces(mergedWorkspaces);
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(this.workspaceOrganization.orderWorkspaces(mergedWorkspaces)),
    );
    this.forgetWorkspaceTerminal(sourceWorkspaceId);
    this.activeWorkspaceId.set(targetWorkspaceId);
    const preservesActiveTerminal =
      (previouslyActiveWorkspaceId === sourceWorkspaceId ||
        previouslyActiveWorkspaceId === targetWorkspaceId) &&
      normalizedMergedWorkspace.terminals.some(
        (terminal) => terminal.id === previouslyActiveTerminalId,
      );
    this.setActiveTerminal(
      normalizedMergedWorkspace,
      preservesActiveTerminal
        ? previouslyActiveTerminalId
        : this.rememberedTerminal(normalizedMergedWorkspace),
    );

    return normalizedMergedWorkspace;
  }

  toggleFavorite(workspaceId: string): void {
    const workspace = this.workspaceItems().find((item) => item.id === workspaceId);
    if (!workspace) {
      return;
    }

    const updatedWorkspace = { ...workspace, favorite: !workspace.favorite };
    this.replaceWorkspace(updatedWorkspace);
    void this.repository.save(updatedWorkspace);
  }

  moveWorkspace(workspaceId: string, direction: -1 | 1): boolean {
    const moved = this.workspaceOrganization.moveWorkspace(
      workspaceId,
      direction,
      this.workspaceItems(),
    );
    if (moved) this.applyWorkspaceOrganizationOrder();
    return moved;
  }

  reorderWorkspace(
    workspaceId: string,
    targetWorkspaceId: string,
    position: 'before' | 'after',
  ): boolean {
    const moved = this.workspaceOrganization.reorderWorkspace(
      workspaceId,
      targetWorkspaceId,
      position,
      this.workspaceItems(),
    );
    if (moved) this.applyWorkspaceOrganizationOrder();
    return moved;
  }

  setWorkspaceSort(mode: WorkspaceSortMode): void {
    this.workspaceOrganization.setSortMode(mode);
    this.applyWorkspaceOrganizationOrder();
  }

  reorderWorkspaceEntry(placement: WorkspacePlacement): void {
    if (this.workspaceOrganization.reorderEntry(placement)) this.applyWorkspaceOrganizationOrder();
  }

  updateWorkspaceTags(workspaceId: string, tags: string[]): void {
    if (this.workspaceItems().some((workspace) => workspace.id === workspaceId)) {
      this.workspaceOrganization.updateWorkspace(workspaceId, { tags });
    }
  }

  moveWorkspaceToFolder(workspaceId: string, folderId: string | null): boolean {
    const moved = this.workspaceOrganization.moveWorkspaceToFolder(workspaceId, folderId);
    if (moved) this.applyWorkspaceOrganizationOrder();
    return moved;
  }

  createWorkspaceFolder(name: string, parentId: string | null = null): boolean {
    return this.workspaceOrganization.createFolder(name, parentId) !== null;
  }

  renameWorkspaceFolder(folderId: string, name: string): boolean {
    const renamed = this.workspaceOrganization.renameFolder(folderId, name);
    if (renamed && this.organization().sortMode === 'name') this.applyWorkspaceOrganizationOrder();
    return renamed;
  }

  deleteWorkspaceFolder(folderId: string): boolean {
    const deleted = this.workspaceOrganization.deleteFolder(folderId);
    if (deleted) this.applyWorkspaceOrganizationOrder();
    return deleted;
  }

  toggleWorkspaceFolder(folderId: string): void {
    this.workspaceOrganization.toggleFolder(folderId);
  }

  moveWorkspaceFolder(
    folderId: string,
    targetFolderId: string | null,
    position?: 'before' | 'after',
  ): boolean {
    const moved = this.workspaceOrganization.moveFolder(folderId, targetFolderId, position);
    if (moved) this.applyWorkspaceOrganizationOrder();
    return moved;
  }

  updateWorkspaceAppearance(
    workspaceId: string,
    name: string,
    themeColor: string,
    tags: string[] = [],
    icon: string | null = null,
  ): boolean {
    const workspace = this.workspaceItems().find((item) => item.id === workspaceId);
    const normalizedName = name.trim();
    if (!workspace || !normalizedName) {
      return false;
    }

    const updatedWorkspace = {
      ...workspace,
      name: normalizedName,
      themeColor: normalizeWorkspaceThemeColor(themeColor),
    };
    this.replaceWorkspace(updatedWorkspace);
    void this.repository.save(updatedWorkspace);
    this.workspaceOrganization.updateWorkspace(workspaceId, { tags, icon });
    if (this.organization().sortMode === 'name') this.applyWorkspaceOrganizationOrder();
    return true;
  }

  async saveCommonActions(workspaceId: string, commonActions: CommonAction[]): Promise<void> {
    const workspace = this.workspaceItems().find((item) => item.id === workspaceId);
    if (!workspace) throw new Error('项目不存在。');
    const updated = withUniqueActions({ ...workspace, commonActions });
    // Apply before awaiting: concurrent terminal status saves must include the confirmed actions.
    this.replaceWorkspace(updated);
    try {
      await this.repository.save(updated);
    } catch (error) {
      const latest = this.workspaceItems().find((item) => item.id === workspaceId);
      if (latest && latest.commonActions === updated.commonActions)
        this.replaceWorkspace({ ...latest, commonActions: workspace.commonActions });
      throw error;
    }
  }

  createTerminal(input: CreateTerminalInput, workspaceId?: string): TerminalSession | null {
    const workspace = workspaceId
      ? (this.workspaceItems().find((item) => item.id === workspaceId) ?? null)
      : this.activeWorkspace();
    if (!workspace) {
      return null;
    }

    const terminal = this.buildTerminal(workspace, input);
    if (workbenchWindowId()) this.gateway.allowNewPaneTerminal(terminal.id);
    const updatedWorkspace = {
      ...workspace,
      terminals: [...workspace.terminals, terminal],
    };
    this.replaceWorkspace(updatedWorkspace);
    if (this.activeWorkspace()?.id === workspace.id) {
      this.setActiveTerminal(updatedWorkspace, terminal.id);
    }
    void this.repository.save(updatedWorkspace);
    return terminal;
  }

  closeTerminal(terminalId: string): void {
    this.removeTerminal(terminalId);
  }

  /** Closes a terminal by ID, including a background workspace reached through MCP. */
  removeTerminal(terminalId: string): void {
    const workspace = this.workspaceItems().find((item) =>
      item.terminals.some((terminal) => terminal.id === terminalId),
    );
    if (!workspace) {
      return;
    }

    const closedIndex = workspace.terminals.findIndex((terminal) => terminal.id === terminalId);
    const updatedTerminals = workspace.terminals.filter((terminal) => terminal.id !== terminalId);
    const updatedWorkspace = {
      ...rememberApproval(workspace, workspace.terminals[closedIndex]),
      terminals: updatedTerminals,
    };
    this.replaceWorkspace(updatedWorkspace);

    if (this.activeWorkspaceId() === workspace.id && this.activeTerminalId() === terminalId) {
      // Falls through to the neighbour — the tab that slid into the closed one's place, or the
      // one before it at the end of the strip — rather than jumping back to the first tab.
      const neighbour = updatedTerminals[Math.min(closedIndex, updatedTerminals.length - 1)];
      this.setActiveTerminal(updatedWorkspace, neighbour?.id ?? null);
    }
    void this.repository.save(updatedWorkspace);
  }

  /** Lifts a terminal out of the tab order and drops it back in at `targetIndex`. */
  reorderTerminal(terminalId: string, targetIndex: number): boolean {
    const workspace = this.activeWorkspace();
    if (!workspace) {
      return false;
    }
    const terminals = [...workspace.terminals];
    const currentIndex = terminals.findIndex((terminal) => terminal.id === terminalId);
    if (
      currentIndex < 0 ||
      targetIndex < 0 ||
      targetIndex >= terminals.length ||
      targetIndex === currentIndex
    ) {
      return false;
    }

    terminals.splice(targetIndex, 0, ...terminals.splice(currentIndex, 1));
    const updatedWorkspace = { ...workspace, terminals };
    this.replaceWorkspace(updatedWorkspace);
    void this.repository.save(updatedWorkspace);
    return true;
  }

  moveTerminal(terminalId: string, direction: -1 | 1): boolean {
    const currentIndex = (this.activeWorkspace()?.terminals ?? []).findIndex(
      (terminal) => terminal.id === terminalId,
    );
    return currentIndex >= 0 && this.reorderTerminal(terminalId, currentIndex + direction);
  }

  setLayout(layout: LayoutMode): void {
    this.updateActiveWorkspace((workspace) => ({ ...workspace, layout }));
  }

  setGridDimensions(columns: number, rows: number): void {
    this.updateActiveWorkspace((workspace) => ({
      ...workspace,
      layout: 'grid',
      gridColumns: normalizeTerminalGridDimension(columns),
      gridRows: normalizeTerminalGridDimension(rows),
    }));
  }

  /** The backend's attachment result is authoritative; stale saved rows cannot select a PTY. */
  adoptTerminalRuntime(terminalId: string, runtimeRevision: number): void {
    if (!Number.isSafeInteger(runtimeRevision) || runtimeRevision < 0) return;
    const current = this.findTerminal(terminalId);
    if (!current || (current.runtimeRevision ?? 0) === runtimeRevision) return;
    this.workspaceItems.update((workspaces) =>
      workspaces.map((workspace) => ({
        ...workspace,
        terminals: workspace.terminals.map((terminal) =>
          terminal.id === terminalId && (terminal.runtimeRevision ?? 0) !== runtimeRevision
            ? { ...terminal, runtimeRevision }
            : terminal,
        ),
      })),
    );
  }

  updateTerminalStatus(terminalId: string, status: TerminalStatus): void {
    const current = this.findTerminal(terminalId);
    // Killing a common operation can produce a late successful or unsuccessful PTY exit.
    // Preserve the user's explicit stop after that runtime has already been marked exited.
    if (
      current?.commonActionId &&
      current.status === 'STOPPED' &&
      this.isExitedLaunch(current) &&
      (status === 'FAILED' || status === 'COMPLETED')
    )
      return;
    this.recordStatusChange(terminalId, Date.now(), current?.status !== status);
    this.updateTerminal(terminalId, (terminal) => ({ ...terminal, status }));
  }

  /**
   * Records that a terminal's process ended, with the status its exit reported.
   *
   * Hooks keep arriving after the PTY has closed — Antigravity reports idle twice more, Claude's
   * Stop can land late — and none of them may bring a terminal that is gone back to life. They are
   * ignored until the terminal is relaunched, which moves it to a new runtime revision.
   */
  markTerminalExited(terminalId: string, status: 'STOPPED' | 'FAILED' | 'COMPLETED'): void {
    const terminal = this.findTerminal(terminalId);
    if (!terminal) {
      return;
    }
    this.exitedRevisions.set(terminalId, terminal.runtimeRevision ?? 0);
    this.updateTerminalStatus(terminalId, status);
  }

  /** Whether the terminal's current launch has exited and has not been relaunched since. */
  hasTerminalExited(terminalId: string): boolean {
    const terminal = this.findTerminal(terminalId);
    return terminal !== undefined && this.isExitedLaunch(terminal);
  }

  /** Renames a terminal, ignoring a blank name so a tab can never lose its label. */
  renameTerminal(terminalId: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    this.updateTerminal(terminalId, (terminal) => ({ ...terminal, name: trimmed }));
  }

  toggleTerminalTabPin(terminalId: string): void {
    this.updateTerminal(terminalId, (terminal) => ({ ...terminal, tabPinned: !terminal.tabPinned }));
  }

  updateRestoredTerminalLaunch(
    terminalId: string,
    command: string,
    metadata: Partial<
      Pick<
        TerminalSession,
        'model' | 'profileId' | 'mcpProfileId' | 'accountProfileId' | 'nativeSessionId'
      >
    > = {},
    expectedRevision?: number,
  ): boolean {
    const workspace = this.workspaceItems().find((item) =>
      item.terminals.some((terminal) => terminal.id === terminalId),
    );
    if (!workspace) {
      return false;
    }
    const current = workspace.terminals.find(t => t.id === terminalId)!;
    if (expectedRevision !== undefined &&
        (current.runtimeRevision !== expectedRevision || this.isExitedLaunch(current))) {
      return false;
    }

    const updatedWorkspace = {
      ...workspace,
      terminals: workspace.terminals.map((terminal) =>
        terminal.id === terminalId
          ? { ...terminal, ...metadata, command, status: 'STARTING' as const }
          : terminal,
      ),
    };
    this.recordStatusChange(terminalId, Date.now());
    this.replaceWorkspace(updatedWorkspace);
    // The panel reports its first status just after the command is prepared. Persist both
    // changes together in the usual case, with a bounded fallback for a slow/failed launch.
    if (expectedRevision !== undefined) this.repository.stageRestore(updatedWorkspace);
    else void this.repository.save(updatedWorkspace);
    return true;
  }

  /**
   * Profiles the given native session last ran with, across every workspace.
   *
   * Native transcripts carry no Termexo profile, so resuming a session would
   * otherwise fall back to the default (native) model. Terminals persist the
   * profiles they launched with, which makes them the record of that choice.
   */
  findSessionLaunchProfiles(
    nativeSessionId: string,
    agentType?: AgentType,
  ): Partial<Pick<
    TerminalSession,
    | 'profileId'
    | 'mcpProfileId'
    | 'accountProfileId'
    | 'model'
    | 'approvalLevel'
    | 'autoConfirm'
    | 'claudePermissionMode'
  >> | null {
    const workspaces = this.workspaceItems().slice()
      .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
    const matches = workspaces.flatMap((workspace) => workspace.terminals)
      .filter((item) => item.nativeSessionId === nativeSessionId && (!agentType || item.agentType === agentType));
    const terminal =
      matches.find((item) => item.profileId || item.accountProfileId || item.model) ?? matches[0];
    if (!terminal) {
      if (!agentType) return null;
      const key = agentType + ':' + nativeSessionId.trim();
      const approvalLevel = workspaces.map(item => item.sessionApprovals?.[key]).find(level => isApprovalFor(agentType, level));
      return approvalLevel ? { approvalLevel } : null;
    }
    return {
      profileId: terminal.profileId,
      mcpProfileId: terminal.mcpProfileId,
      accountProfileId: terminal.accountProfileId,
      model: terminal.model,
      approvalLevel: resolveTerminalApprovalLevel(terminal),
      autoConfirm: terminal.autoConfirm,
      ...(terminal.claudePermissionMode && { claudePermissionMode: terminal.claudePermissionMode }),
    };
  }

  /**
   * Whether a hook event no longer describes its terminal and must be ignored by everything that
   * follows terminal state, not just this service.
   *
   * That is the case once the terminal's process has exited, when its status has changed since
   * the event fired, and for a tool starting while an approval is pending: the gated tool's own
   * start fires before its permission request, so a later one belongs to another tool — typically
   * a parallel subagent — and would hide a dialog that is still waiting for the user.
   */
  isSupersededAgentEvent(event: AgentEvent): boolean {
    if (event.createdAt < this.lastStatusChangeAt(event.terminalId)) {
      return true;
    }
    const terminal = this.findTerminal(event.terminalId);
    const promptId = event.detail?.['prompt_id'];
    const grokPrompts = this.grokPromptIds.get(event.terminalId);
    if (
      event.agentType === 'grok' &&
      typeof promptId === 'string' &&
      !(event.eventType === 'agent.thinking' && event.detail?.['source'] === 'UserPromptSubmit') &&
      grokPrompts?.includes(promptId) &&
      grokPrompts.at(-1) !== promptId
    ) {
      return true;
    }
    return (
      terminal !== undefined &&
      (!matchesAgentRuntime(event, terminal.runtimeRevision) ||
        this.isExitedLaunch(terminal) ||
        // A delayed startup hook is not evidence that a submitted turn, approval or error ended.
        (event.agentType === 'codex' &&
          event.eventType === 'session.ready' &&
          !['STARTING', 'IDLE'].includes(terminal.status)) ||
        (event.eventType === 'agent.idle' &&
          ['COMPLETED', 'FAILED', 'STOPPED', 'DISCONNECTED'].includes(terminal.status)) ||
        (terminal.status === 'WAITING_APPROVAL' && event.eventType === TOOL_STARTED_EVENT_TYPE))
    );
  }

  applyAgentEvent(event: AgentEvent): void {
    const status = agentEventStatus(event);
    const workspace = this.workspaceItems().find((item) =>
      item.terminals.some((terminal) => terminal.id === event.terminalId),
    );
    const terminal = workspace?.terminals.find((item) => item.id === event.terminalId);
    if (
      !workspace ||
      !terminal ||
      terminal.agentType !== event.agentType ||
      !status ||
      this.isSupersededAgentEvent(event)
    ) {
      return;
    }

    if (
      event.agentType === 'grok' &&
      event.eventType === 'agent.thinking' &&
      event.detail?.['source'] === 'UserPromptSubmit' &&
      typeof event.detail?.['prompt_id'] === 'string'
    ) {
      const prompts = this.grokPromptIds.get(event.terminalId) ?? [];
      if (!prompts.includes(event.detail['prompt_id'])) prompts.push(event.detail['prompt_id']);
      this.grokPromptIds.set(event.terminalId, prompts);
    }

    const nativeSessionId = event.nativeSessionId ?? terminal.nativeSessionId;
    // Legacy status consumers treat a provider timeout as a wait. Keep the
    // explicit reason separate from actual questions for the work center.
    const timedOut = event.eventType === 'agent.timeout';
    const changed = status !== terminal.status || nativeSessionId !== terminal.nativeSessionId ||
      timedOut !== !!this.statusOccurrence(terminal.id)?.timedOut;
    this.recordStatusChange(terminal.id, event.createdAt, changed, timedOut);
    if (!changed) {
      return;
    }
    const updatedWorkspace = {
      ...(nativeSessionId !== terminal.nativeSessionId ? rememberApproval(workspace, terminal) : workspace),
      terminals: workspace.terminals.map((item) =>
        item.id === event.terminalId ? { ...item, status, nativeSessionId } : item,
      ),
    };
    this.replaceWorkspace(updatedWorkspace);
    // Every client receives the same events, so only the one that owns the workspaces records
    // them. A remote client saving too sent each change back to the desktop as a workspace edit,
    // which replaced newer state there and raised the same notice a second time.
    if (!this.isAttachedRuntime()) {
      void this.repository.save(updatedWorkspace);
    }
  }

  restartTerminalWithProfile(
    terminalId: string,
    command: string,
    changes: TerminalRestartChanges,
    workspaceId?: string,
  ): boolean {
    // A batch captures each terminal's owner before preparing its launch asynchronously.
    // Never fall back to the selected workspace if that owner no longer exists.
    const workspace =
      workspaceId === undefined
        ? this.activeWorkspace()
        : this.workspaceItems().find((item) => item.id === workspaceId);
    const terminal = workspace?.terminals.find((item) => item.id === terminalId);
    if (!workspace || !terminal || terminal.agentType === 'shell') {
      return false;
    }

    const terminals = workspace.terminals.map((terminal) =>
      terminal.id !== terminalId
        ? terminal
        : {
            ...terminal,
            command,
            ...changes.tuning,
            model: changes.model,
            profileId: changes.profileId,
            mcpProfileId:
              terminal.agentType === 'claude'
                ? (changes.mcpProfileId ?? terminal.mcpProfileId)
                : undefined,
            accountProfileId: changes.accountProfileId ?? terminal.accountProfileId,
            approvalLevel: changes.approvalLevel ?? terminal.approvalLevel,
            autoConfirm:
              changes.approvalLevel !== undefined ? undefined : (changes.autoConfirm ?? terminal.autoConfirm),
            claudePermissionMode:
              changes.approvalLevel !== undefined
                ? undefined
                : (changes.claudePermissionMode ?? terminal.claudePermissionMode),
            nativeSessionId: changes.preserveNativeSessionId,
            status: 'STARTING' as const,
            runtimeRevision: (terminal.runtimeRevision ?? 0) + 1,
          },
    );
    this.recordStatusChange(terminalId, Date.now());
    const updated = {
      ...(changes.preserveNativeSessionId !== terminal.nativeSessionId
        ? rememberApproval(workspace, terminal) : workspace),
      terminals,
    };
    this.replaceWorkspace(updated);
    void this.repository.save(updated);
    return true;
  }

  updateQueuedTuning(workspaceId: string, terminalId: string, command: string, tuning: NonNullable<TerminalRestartChanges['tuning']>): boolean {
    const workspace = this.workspaceItems().find(item => item.id === workspaceId);
    if (!workspace?.terminals.some(t => t.id === terminalId)) return false;
    const terminals = workspace.terminals.map(t => t.id === terminalId ? { ...t, ...tuning, command } : t);
    const updated = { ...workspace, terminals };
    this.replaceWorkspace(updated);
    void this.repository.save(updated);
    return true;
  }

  /** Saves an updated approval level on an inactive/queued terminal without starting its PTY. */
  updateTerminalApprovalLevel(
    terminalId: string,
    approvalLevel: ApprovalLevel,
    command?: string,
    workspaceId?: string,
  ): boolean {
    const workspace =
      workspaceId === undefined
        ? this.activeWorkspace()
        : this.workspaceItems().find((item) => item.id === workspaceId);
    const terminal = workspace?.terminals.find((item) => item.id === terminalId);
    if (!workspace || !terminal || terminal.agentType === 'shell') {
      return false;
    }
    const terminals = workspace.terminals.map((item) =>
      item.id !== terminalId
        ? item
        : {
            ...item,
            approvalLevel,
            autoConfirm: undefined,
            claudePermissionMode: undefined,
            ...(command !== undefined && { command }),
          },
    );
    this.replaceWorkspace({ ...workspace, terminals });
    void this.repository.save({ ...workspace, terminals });
    return true;
  }

  private findTerminal(terminalId: string): TerminalSession | undefined {
    return this.workspaceItems()
      .flatMap((workspace) => workspace.terminals)
      .find((terminal) => terminal.id === terminalId);
  }

  private isExitedLaunch(terminal: TerminalSession): boolean {
    return this.exitedRevisions.get(terminal.id) === (terminal.runtimeRevision ?? 0);
  }

  /**
   * When the terminal's status last changed, or — before this client has seen it change — the
   * moment from which its events describe the process it is showing. For a terminal restarted on
   * load that is the load itself; one adopted while still running keeps a short grace period.
   */
  private lastStatusChangeAt(terminalId: string): number {
    return (
      this.statusChanges.get(terminalId)?.at ??
      (this.isAdoptedTerminal(terminalId)
        ? this.loadedAt - ADOPTED_TERMINAL_EVENT_GRACE_MS
        : this.loadedAt)
    );
  }

  /** Read alongside workspaces(). Repeated hooks advance the stale-event
   * watermark, but do not restart a wait or make a read prompt new again. */
  statusOccurrence(terminalId: string) {
    return this.statusChanges.get(terminalId)?.occurrence;
  }

  private recordStatusChange(terminalId: string, changedAt: number, changed = true, timedOut = false): void {
    const previous = this.statusChanges.get(terminalId);
    const at = Math.max(changedAt, previous?.at ?? changedAt);
    const occurrence = changed
      ? { since: changedAt, sequence: ++this.statusSequence, timedOut }
      : previous?.occurrence;
    this.statusChanges.set(terminalId, { at, occurrence });
  }

  /**
   * Stamps the statuses another client changed with the moment they arrived.
   *
   * Those changes are the other client's local writes — a submitted prompt, a cleared notice — and
   * an event that fired before them must not undo them here either.
   */
  private recordExternalStatusChanges(current: Workspace | undefined, incoming: Workspace): void {
    const receivedAt = Date.now();
    for (const terminal of incoming.terminals) {
      const known = current?.terminals.find((item) => item.id === terminal.id);
      if (known && (known.status !== terminal.status || known.nativeSessionId !== terminal.nativeSessionId ||
          (known.runtimeRevision ?? 0) !== (terminal.runtimeRevision ?? 0))) {
        this.recordStatusChange(terminal.id, receivedAt);
      }
    }
  }

  private updateTerminal(
    terminalId: string,
    update: (terminal: TerminalSession) => TerminalSession,
  ): void {
    const workspace = this.workspaceItems().find((item) =>
      item.terminals.some((terminal) => terminal.id === terminalId),
    );
    if (!workspace) {
      return;
    }
    const updatedWorkspace = {
      ...workspace,
      terminals: workspace.terminals.map((terminal) =>
        terminal.id === terminalId ? update(terminal) : terminal,
      ),
    };
    this.replaceWorkspace(updatedWorkspace);
    void this.repository.save(updatedWorkspace);
  }

  private updateActiveWorkspace(update: (workspace: Workspace) => Workspace): void {
    const workspace = this.activeWorkspace();
    if (!workspace) {
      return;
    }

    const updatedWorkspace = update(workspace);
    this.replaceWorkspace(updatedWorkspace);
    void this.repository.save(updatedWorkspace);
  }

  /** True where this client shares another Termexo's workspaces instead of owning them. */
  private isAttachedRuntime(): boolean {
    return runtimeMode() === 'remote' || !!workbenchWindowId();
  }

  private async watchExternalChanges(): Promise<void> {
    this.unwatchWorkspaces?.();
    this.unwatchWorkspaces = await this.repository.watchChanges({
      changed: (workspace) => this.applyExternalWorkspace(workspace),
      deleted: (workspaceId) => this.removeExternalWorkspace(workspaceId),
    });
  }

  private replaceWorkspace(workspace: Workspace): void {
    this.workspaceItems.update((items) =>
      items.map((item) => (item.id === workspace.id ? workspace : item)),
    );
  }

  private rememberedTerminal(workspace: Workspace): string | null {
    const selectedId = this.selectedTerminalIds.get(workspace.id);
    return (
      workspace.terminals.find((terminal) => terminal.id === selectedId)?.id ??
      workspace.terminals[0]?.id ??
      null
    );
  }

  private setActiveTerminal(
    workspace: Workspace | null | undefined,
    terminalId: string | null,
  ): void {
    this.activeTerminalId.set(terminalId);
    if (!workspace || workbenchWindowId()) return;
    if (terminalId) {
      this.selectedTerminalIds.set(workspace.id, terminalId);
    } else {
      this.selectedTerminalIds.delete(workspace.id);
    }
    this.saveSelectedTerminalIds();
  }

  private forgetWorkspaceTerminal(workspaceId: string): void {
    if (this.selectedTerminalIds.delete(workspaceId)) this.saveSelectedTerminalIds();
  }

  private loadSelectedTerminalIds(): Map<string, string> {
    try {
      const stored: unknown = JSON.parse(
        window.localStorage.getItem(SELECTED_TERMINALS_STORAGE_KEY) ?? '{}',
      );
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return new Map();
      return new Map(
        Object.entries(stored).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      );
    } catch {
      return new Map();
    }
  }

  private saveSelectedTerminalIds(): void {
    try {
      window.localStorage.setItem(
        SELECTED_TERMINALS_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(this.selectedTerminalIds)),
      );
    } catch {
      // The current window still remembers the selection when storage is unavailable.
    }
  }

  private buildTerminal(workspace: Workspace, input: CreateTerminalInput): TerminalSession {
    const agentType: AgentType = input.agentType;
    const agentLabel = AGENT_LABELS[agentType];

    return {
      id: input.id ?? createId(),
      commonActionId: input.commonActionId,
      name: input.name?.trim() || `${agentLabel} ${workspace.terminals.length + 1}`,
      workingDirectory: input.workingDirectory ?? workspace.projectPath,
      environment: input.environment ? { ...input.environment } : undefined,
      shell: DEFAULT_SHELL,
      agentType,
      status: 'STARTING',
      model:
        input.model ??
        (agentType === 'claude'
          ? 'Claude Sonnet'
          : agentType === 'codex'
            ? 'GPT Codex'
            : agentType === 'opencode'
              ? OPENCODE_DEFAULT_MODEL
              : agentType === 'grok'
                ? 'Grok Build'
                : agentType === 'antigravity'
                  ? ANTIGRAVITY_DEFAULT_MODEL
                  : agentType === 'kimi'
                    ? KIMI_DEFAULT_MODEL
                    : agentType === 'amp'
                      ? AGENT_LABELS.amp
                      : 'Local'),
      branch: workspace.activeBranch,
      command: input.command ?? this.defaultCommand(agentType),
      accountLogin: input.accountLogin,
      nativeSessionId: input.nativeSessionId,
      profileId: input.profileId,
      mcpProfileId: input.mcpProfileId,
      accountProfileId: input.accountProfileId,
      ...(input.effort !== undefined && { effort: input.effort }),
      ...(input.fastMode !== undefined && { fastMode: input.fastMode }),
      ...(input.context1m !== undefined && { context1m: input.context1m }),
      ...(input.mcpProfileIds?.length && { mcpProfileIds: [...input.mcpProfileIds] }),
      ...(agentType !== 'shell' && input.approvalLevel && { approvalLevel: input.approvalLevel }),
      autoConfirm: input.approvalLevel ? undefined : input.autoConfirm,
      ...(agentType === 'claude' && !input.approvalLevel && input.claudePermissionMode && { claudePermissionMode: input.claudePermissionMode }),
      runtimeRevision: 0,
    };
  }

  private defaultCommand(agentType: AgentType): string {
    return agentType === 'shell' ? '' : agentType;
  }

  private normalizeWorkspaceOrder(workspaces: Workspace[]): Workspace[] {
    return workspaces.map((workspace, sortOrder) => ({
      ...workspace,
      sortOrder,
    }));
  }

  private applyWorkspaceOrganizationOrder(): void {
    this.workspaceItems.set(
      this.normalizeWorkspaceOrder(
        this.workspaceOrganization.orderWorkspaces(this.workspaceItems()),
      ),
    );
  }

  /**
   * Restarts the terminals this client is taking ownership of, and adopts the ones already running.
   *
   * Loading is not the same as starting. The backend outlives a reloaded window, so a reload — or
   * a right-click on a menu that still offered Reload — used to arrive here and bump every
   * revision, which `create_terminal` reads as a relaunch and answers by killing the process that
   * was running. A user with a dozen agents mid-task lost all of them to one click. A terminal the
   * backend is still running is therefore left at the launch it is running, so mounting it
   * re-attaches instead.
   */
  private restartRestoredTerminals(
    workspaces: Workspace[],
    live: ReadonlyMap<string, number>,
  ): Workspace[] {
    return workspaces.map((workspace) => ({
      ...workspace,
      terminals: workspace.terminals
        .filter((terminal) => (terminal.agentType as string) !== 'gemini')
        .map((terminal) => {
          const runningRevision = live.get(terminal.id);
          return runningRevision === undefined
            ? terminal.commonActionId
              ? { ...terminal, status: isFinishedCommonAction(terminal) ? terminal.status : 'STOPPED' as const }
              : {
                  ...terminal,
                  status: 'STARTING' as const,
                  command: terminal.command ?? this.restoredCommand(terminal),
                  runtimeRevision: (terminal.runtimeRevision ?? 0) + 1,
                }
            : {
                ...terminal,
                runtimeRevision: runningRevision,
                status: terminal.commonActionId ? ('RUNNING' as const) : terminal.status,
              };
        }),
    }));
  }

  /** A remote view joins the PTY's actual revision, even if the stored row is out of date. */
  private attachToRunningTerminals(
    workspaces: Workspace[],
    live: ReadonlyMap<string, number>,
  ): Workspace[] {
    return workspaces.map((workspace) => ({
      ...workspace,
      terminals: workspace.terminals.map((terminal) => {
        const runningRevision = live.get(terminal.id);
        return runningRevision === undefined
          ? terminal.commonActionId
            ? { ...terminal, status: isFinishedCommonAction(terminal) ? terminal.status : 'STOPPED' as const }
            : terminal
          : {
              ...terminal,
              runtimeRevision: runningRevision,
              status: terminal.commonActionId ? ('RUNNING' as const) : terminal.status,
            };
      }),
    }));
  }

  private restoredCommand(terminal: TerminalSession): string {
    if (terminal.agentType === 'claude' && terminal.nativeSessionId) {
      const sessionId = terminal.nativeSessionId.replaceAll("'", "''");
      return `claude --resume '${sessionId}'`;
    }
    return this.defaultCommand(terminal.agentType);
  }
}
