import '../i18n/delivery.i18n';
import '../i18n/personal-memory.i18n';
import { PersonalMemoryService } from './personal-memory.service';
import { memoryMethod } from '../models/personal-memory.models';
import { computed, inject, Injectable, signal } from '@angular/core';

import {
  isAccountAgentType,
  needsCredential,
  profileModel,
  resolveAccountProfileId,
  type AgentProtocol,
} from '../models/agent.models';
import { ampStartupError } from '../models/agent-startup';
import { defaultModelLabel } from '../models/batch-model-switch';
import { createId } from '../models/identifiers';
import {
  compatibleTodoSessionId,
  isReusableTodoTerminal,
  todoWorkingDirectory,
  type TodoContinuationRequest,
  type TodoTask,
} from '../models/todo.models';
import {
  AGENT_LABELS,
  ANTIGRAVITY_DEFAULT_MODEL,
  type TerminalSession,
  type TerminalStatus,
  type Workspace,
} from '../models/workspace.models';
import { I18nService } from '../i18n/i18n.service';
import { TerminalInputStatusTracker } from '../../terminal/terminal-input-status';
import {
  AGENT_INTERRUPT_SEQUENCE,
  AMP_INTERRUPT_SEQUENCE,
} from '../../terminal/terminal-key-sequences';
import { AgentStartupService } from './agent-startup.service';
import { AgentService } from './agent.service';
import { AppStateService } from './app-state.service';
import { ApprovalSettingsService } from './approval-settings.service';
import { PromptAssetService } from './prompt-asset.service';
import { hasBackend } from './tauri-runtime';
import { TerminalGatewayService } from './terminal-gateway.service';
import { TodoService } from './todo.service';
import { RemoteConnectionService } from './remote-connection.service';

class DeliveryBusyError extends Error {}

async function promptHash(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle) {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  // On a plain LAN origin SubtleCrypto may be unavailable. The unique operation ID
  // and task lock enforce exclusivity. This checksum is only for diagnostics.
  let value = 2166136261;
  for (const byte of data) value = Math.imul(value ^ byte, 16777619);
  return 'fnv1a:' + (value >>> 0).toString(16);
}

/** How a Claude resume should proceed once a background hold has been resolved. */
export interface TaskRunnerReclaim {
  proceed: boolean;
  forkSession: boolean;
  attachShortId?: string;
}

/**
 * UI and shell callbacks owned by the host window so task orchestration stays testable
 * outside `App` without duplicating terminal paste or dialog state.
 */
export interface TaskRunnerHost {
  loadTodoTranslations(): Promise<void>;
  showToast(message: string, tone?: 'attention'): void;
  openModelCredentialSettings(profileId: string, profileName: string): void;
  reclaimBackgroundSession(sessionId?: string): Promise<TaskRunnerReclaim>;
  mountWorkspace(workspaceId: string): void;
  revealCreatedTerminal(terminalId: string): void;
  shouldRevealLaunchedTerminal(): boolean;
  deliverTerminalPrompt(
    terminalId: string,
    content: string,
    submit: boolean,
    beforeWrite?: () => boolean | void,
  ): Promise<void>;
  writeTerminalSequence(
    terminalId: string,
    writes: readonly string[],
    beforeWrite?: () => boolean | void,
  ): Promise<void>;
  onTerminalStatus(event: { terminalId: string; status: TerminalStatus }): void;
}

/**
 * Coordinates task execution, continuation, interruption, resumption and amendment across
 * the task board, MCP desktop tools and future cross-workspace dispatch.
 */
@Injectable({ providedIn: 'root' })
export class TaskRunnerService {
  private readonly state = inject(AppStateService);
  private readonly memory = inject(PersonalMemoryService);
  private readonly remote = inject(RemoteConnectionService);
  private readonly agents = inject(AgentService);
  private readonly agentStartup = inject(AgentStartupService);
  private readonly approvalSettings = inject(ApprovalSettingsService);
  private readonly todos = inject(TodoService);
  private readonly terminalGateway = inject(TerminalGatewayService);
  private readonly promptAssets = inject(PromptAssetService);
  private readonly i18n = inject(I18nService);

  private readonly busyTaskIdSet = signal<ReadonlySet<string>>(new Set());
  readonly busyTaskIds = this.busyTaskIdSet.asReadonly();
  readonly busyTaskId = computed<string | null>(() => {
    const [first] = this.busyTaskIdSet();
    return first ?? null;
  });
  readonly isBusy = computed(() => this.busyTaskIdSet().size > 0);

  private host: TaskRunnerHost = {
    loadTodoTranslations: async () => undefined,
    showToast: () => undefined,
    openModelCredentialSettings: () => undefined,
    reclaimBackgroundSession: async () => ({ proceed: true, forkSession: false }),
    mountWorkspace: () => undefined,
    revealCreatedTerminal: () => undefined,
    shouldRevealLaunchedTerminal: () => false,
    deliverTerminalPrompt: (terminalId, content) => this.writeToTerminal(terminalId, content),
    writeTerminalSequence: async (terminalId, writes) => {
      for (const data of writes) {
        await this.writeToTerminal(terminalId, data);
      }
    },
    onTerminalStatus: ({ terminalId, status }) => {
      this.state.updateTerminalStatus(terminalId, status);
      this.todos.handleTerminalStatus(terminalId, status);
    },
  };

  configure(host: TaskRunnerHost): void {
    this.host = host;
  }

  private canSend(epoch: number): boolean {
    return (
      !this.remote.disconnected?.() &&
      !this.remote.readOnly?.() &&
      epoch === this.remote.connectionEpoch?.()
    );
  }

  private offline(epoch = this.remote.connectionEpoch?.()): boolean {
    if (!this.canSend(epoch)) {
      this.host.showToast(this.i18n.t('workbench.offline'), 'attention');
      return true;
    }
    return false;
  }

  // Check before mutating the task. Beginning a new attempt clears the prior runtime revision.
  private originalTerminalChanged(taskId: string): boolean {
    const task = this.todos.task(taskId);
    if (!task?.terminalId) return false;
    const located = this.findTerminal(task.terminalId);
    if (!located) return false;
    if (
      located.workspace.id !== task.workspaceId ||
      (task.promptRuntimeRevision != null &&
        (located.terminal.runtimeRevision ?? 0) !== task.promptRuntimeRevision) ||
      this.terminalGateway.inputBlocked?.(task.terminalId)
    ) {
      this.host.showToast(this.i18n.t('taskFlow.error.taskReassigned'), 'attention');
      return true;
    }
    return false;
  }

  private blocked(taskId: string): boolean {
    const task = this.todos.task(taskId);
    return (
      !!task?.cancelledAt ||
      this.busyTaskIds().has(taskId) ||
      task?.promptDeliveryState === 'sending' ||
      task?.promptDeliveryState === 'unconfirmed' ||
      !!task?.childRefs?.length
    );
  }

  previewPrompt(task: TodoTask): string {
    return task.pendingPrompt ?? this.initialTodoPrompt(task);
  }

  async restoreForReview(taskId: string): Promise<string | undefined> {
    const task = this.todos.task(taskId);
    if (
      !task ||
      task.promptDeliveryState !== 'unconfirmed' ||
      this.remote.readOnly?.() ||
      this.remote.disconnected?.() ||
      this.busyTaskIds().has(taskId)
    )
      return;
    const sessionId = compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events());
    if (!sessionId) {
      this.host.showToast(this.i18n.t('taskFlow.error.originalTerminalClosed'), 'attention');
      return;
    }
    await this.launchTodoTerminal(task, '', sessionId, true, true);
    return this.todos.task(taskId)?.reviewTerminalId;
  }

  async resend(taskId: string, operationId: string | undefined, preview: string): Promise<void> {
    const task = this.todos.task(taskId);
    if (
      !task ||
      this.remote.readOnly?.() ||
      this.remote.disconnected?.() ||
      this.busyTaskIds().has(taskId) ||
      task.promptDeliveryState !== 'unconfirmed' ||
      this.previewPrompt(task) !== preview
    )
      return;
    const epoch = this.remote.connectionEpoch?.();
    this.acquireBusy(taskId);
    try {
      if (!(await this.todos.confirmNotSent(taskId, operationId))) {
        this.host.showToast(this.i18n.t('taskFlow.error.deliveryBusy'), 'attention');
        await this.todos.refreshBoards();
        return;
      }
    } finally {
      this.releaseBusy(taskId);
    }
    if (epoch === this.remote.connectionEpoch?.()) await this.executeTask(taskId, preview);
  }

  async executeTask(taskId: string, promptOverride?: string): Promise<void> {
    if (this.offline()) return;
    const epoch = this.remote.connectionEpoch?.();
    await this.host.loadTodoTranslations();
    if (this.offline(epoch)) return;
    const task = this.todos.task(taskId);
    if (
      !task ||
      this.blocked(taskId) ||
      (task.stage !== 'todo' && task.executionState !== 'failed')
    )
      return;
    const prompt = promptOverride ?? this.initialTodoPrompt(task);
    const memory = this.memory.consume(task.id, task.projectId)?.text;
    const reusableTerminalId =
      task.preferredTerminalId ?? (task.executionState === 'failed' ? task.terminalId : undefined);
    if (reusableTerminalId) {
      const located = this.findTerminal(reusableTerminalId);
      const replaced =
        located &&
        task.terminalId === reusableTerminalId &&
        task.promptRuntimeRevision != null &&
        (located.terminal.runtimeRevision ?? 0) !== task.promptRuntimeRevision;
      if (!located || replaced) {
        if (task.attempts === 0) {
          const message = this.i18n.t('taskFlow.error.selectedTerminalClosed');
          this.todos.setExecutionError(task.id, message);
          this.host.showToast(message, 'attention');
          return;
        }
      } else if (isReusableTodoTerminal(located.terminal)) {
        await this.runTodoInExistingTerminal(task, prompt, located, task.attempts > 0, memory);
        return;
      } else if (task.attempts === 0) {
        await this.runTodoInExistingTerminal(task, prompt, located, false, memory);
        return;
      }
    }
    const sessionId = compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events());
    await this.launchTodoTerminal(
      task,
      prompt,
      task.attempts > 0 ? sessionId : undefined,
      task.attempts > 0,
      false,
      memory,
    );
  }

  async continueTask(request: TodoContinuationRequest): Promise<void> {
    if (this.offline()) return;
    const epoch = this.remote.connectionEpoch?.();
    await this.host.loadTodoTranslations();
    if (
      this.offline(epoch) ||
      this.blocked(request.taskId) ||
      this.originalTerminalChanged(request.taskId)
    )
      return;
    const rejected = this.todos.rejectValidation(request);
    if (!rejected) return;

    const prompt = this.continuationTodoPrompt(rejected, request.feedback);
    const located = rejected.terminalId ? this.findTerminal(rejected.terminalId) : null;
    const canReuseTerminal =
      located &&
      located.terminal.agentType === rejected.agentType &&
      !['STOPPED', 'FAILED', 'DISCONNECTED'].includes(located.terminal.status);
    if (located && canReuseTerminal) {
      this.acquireBusy(rejected.id);
      try {
        this.todos.beginExecution(
          rejected.id,
          {
            terminalId: located.terminal.id,
            nativeSessionId: rejected.nativeSessionId ?? located.terminal.nativeSessionId,
            accountProfileId: located.terminal.accountProfileId,
          },
          true,
        );
        await this.submitTodoPrompt(rejected.id, located.terminal.id, prompt);
        this.state.updateTerminalStatus(located.terminal.id, 'THINKING');
        this.todos.handleTerminalStatus(located.terminal.id, 'THINKING');
        this.host.showToast(
          this.i18n.t('taskFlow.toast.feedbackSent', { name: located.terminal.name }),
        );
      } catch (error) {
        const message = this.errorMessage(error);
        if (!(error instanceof DeliveryBusyError))
          this.todos.setExecutionError(rejected.id, message, located.terminal.id);
        this.host.showToast(message, 'attention');
      } finally {
        this.releaseBusy(rejected.id);
      }
      return;
    }

    const sessionId = compatibleTodoSessionId(
      rejected,
      this.agents.sessions(),
      this.agents.events(),
    );
    await this.launchTodoTerminal(rejected, prompt, sessionId, true);
  }

  /**
   * Stops a running task and interrupts the agent that was working on it.
   *
   * The board state is updated first and synchronously, so a caller that deletes the task right
   * afterwards — "Stop and delete" from the card — still hands this the terminal it has to
   * interrupt.
   */
  stopTask(taskId: string): void {
    void this.interruptTask(taskId).catch((error: unknown) =>
      this.host.showToast(this.errorMessage(error), 'attention'),
    );
  }

  async interruptTask(taskId: string): Promise<void> {
    if (this.offline() || this.originalTerminalChanged(taskId)) return;
    const task = this.todos.task(taskId);
    const terminalId = task?.terminalId;
    if (!this.todos.stopExecution(taskId) || !task) return;
    if (terminalId) {
      this.agentStartup.cancel(terminalId);
      const interrupt =
        task.agentType === 'amp' ? AMP_INTERRUPT_SEQUENCE : AGENT_INTERRUPT_SEQUENCE;
      await this.writeToTerminal(terminalId, interrupt);
      this.recordInterruptStatus(terminalId, interrupt);
    }
    this.host.showToast(this.i18n.t('taskFlow.toast.stopped', { title: task.title }));
  }

  /**
   * Picks a stopped run back up in the terminal that still holds its session.
   *
   * The agent is told to carry on rather than restart, because the work it already did is still in
   * front of it — that is the whole point of stopping without discarding the run.
   */
  async resumeTask(taskId: string): Promise<void> {
    if (this.offline()) return;
    const epoch = this.remote.connectionEpoch?.();
    await this.host.loadTodoTranslations();
    if (this.offline(epoch)) return;
    const task = this.todos.task(taskId);
    if (!task || this.blocked(taskId) || this.originalTerminalChanged(taskId)) return;
    const located = task.terminalId ? this.findTerminal(task.terminalId) : null;
    if (!located) {
      const message = this.i18n.t('taskFlow.error.originalTerminalClosed');
      this.todos.setExecutionError(task.id, message);
      this.host.showToast(message, 'attention');
      return;
    }
    await this.runTodoInExistingTerminal(task, this.resumeTodoPrompt(task), located, true);
  }

  returnToBacklog(taskId: string): void {
    const task = this.todos.task(taskId);
    if (!task || !this.todos.returnToBacklog(taskId)) return;
    this.host.showToast(this.i18n.t('taskFlow.toast.returnedToBacklog', { title: task.title }));
  }

  /**
   * Hands new instructions to the agent already working on the task.
   *
   * Editing a running task only ever changed the board; the agent kept working from what it was
   * told at the start. This sends the change through the same terminal, so both sides agree.
   */
  async amendTask(request: TodoContinuationRequest): Promise<void> {
    if (this.offline()) return;
    const epoch = this.remote.connectionEpoch?.();
    await this.host.loadTodoTranslations();
    if (
      this.offline(epoch) ||
      this.blocked(request.taskId) ||
      this.originalTerminalChanged(request.taskId)
    )
      return;
    const amended = this.todos.amendExecution(request);
    if (!amended) return;
    const located = amended.terminalId ? this.findTerminal(amended.terminalId) : null;
    if (!located) {
      const message = this.i18n.t('taskFlow.error.amendmentUndelivered');
      this.todos.setExecutionError(amended.id, message);
      this.host.showToast(message, 'attention');
      return;
    }
    this.acquireBusy(amended.id);
    try {
      await this.submitTodoPrompt(
        amended.id,
        located.terminal.id,
        this.amendmentTodoPrompt(amended, request.feedback),
      );
      this.state.updateTerminalStatus(located.terminal.id, 'THINKING');
      this.todos.handleTerminalStatus(located.terminal.id, 'THINKING');
      this.host.showToast(
        this.i18n.t('taskFlow.toast.amendmentSent', { name: located.terminal.name }),
      );
    } catch (error) {
      const message = this.errorMessage(error);
      if (!(error instanceof DeliveryBusyError))
        this.todos.setExecutionError(amended.id, message, located.terminal.id);
      this.host.showToast(message, 'attention');
    } finally {
      this.releaseBusy(amended.id);
    }
  }

  async assertAgentAvailable(agentType: TodoTask['agentType']): Promise<void> {
    if (!hasBackend()) return;
    if (agentType === 'claude') {
      if (!this.agents.installation()) await this.agents.detectClaude();
      const installation = this.agents.installation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.claudeNotDetected'));
      }
      return;
    }
    if (agentType === 'opencode') {
      if (!this.agents.openCodeInstallation()) await this.agents.detectOpenCode();
      const installation = this.agents.openCodeInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.openCodeNotDetected'));
      }
      return;
    }
    if (agentType === 'pi') {
      if (!this.agents.piInstallation()) await this.agents.detectPi();
      const installation = this.agents.piInstallation();
      if (!installation?.healthy)
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.piNotDetected'));
      return;
    }
    if (agentType === 'grok') {
      if (!this.agents.grokInstallation()) await this.agents.detectGrok();
      const installation = this.agents.grokInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.grokNotDetected'));
      }
      return;
    }
    if (agentType === 'antigravity') {
      if (!this.agents.antigravityInstallation()) await this.agents.detectAntigravity();
      const installation = this.agents.antigravityInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.antigravityNotDetected'));
      }
      return;
    }
    if (agentType === 'amp') {
      if (!this.agents.ampInstallation()) await this.agents.detectAmp();
      const installation = this.agents.ampInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.ampNotDetected'));
      }
      return;
    }
    if (agentType === 'kimi') {
      if (!this.agents.kimiInstallation()) await this.agents.detectKimi();
      const installation = this.agents.kimiInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.kimiNotDetected'));
      }
      return;
    }
    if (!this.agents.codexInstallation()) await this.agents.detectCodex();
    const installation = this.agents.codexInstallation();
    if (!installation?.healthy) {
      throw new Error(installation?.diagnostic ?? this.i18n.t('common.codexNotDetected'));
    }
  }

  private acquireBusy(taskId: string): void {
    this.busyTaskIdSet.update((ids) => {
      const next = new Set(ids);
      next.add(taskId);
      return next;
    });
  }

  private releaseBusy(taskId: string): void {
    this.busyTaskIdSet.update((ids) => {
      if (!ids.has(taskId)) return ids;
      const next = new Set(ids);
      next.delete(taskId);
      return next;
    });
  }

  private async launchTodoTerminal(
    task: TodoTask,
    prompt: string,
    sessionId?: string,
    continuation = false,
    reviewOnly = false,
    memory?: string,
  ): Promise<void> {
    const epoch = this.remote.connectionEpoch?.();
    const workspace = this.state.workspaces().find((item) => item.id === task.workspaceId);
    const project = this.todos.project(task.projectId);
    const workingDirectory = todoWorkingDirectory(task, project);
    const isOpenCode = task.agentType === 'opencode';
    const isGrok = task.agentType === 'grok';
    const isPi = task.agentType === 'pi';
    const isAntigravity = task.agentType === 'antigravity';
    const isKimi = task.agentType === 'kimi';
    const usesOwnModel = task.agentType !== 'claude' && task.agentType !== 'codex';
    const profile = this.agents.modelProfiles().find((item) => item.id === task.profileId);
    if (!workspace || workspace.id !== task.workspaceId || !workingDirectory) {
      const message = this.i18n.t('taskFlow.error.workingDirectoryMissing');
      this.todos.setExecutionError(task.id, message);
      this.host.showToast(message, 'attention');
      return;
    }
    if (!usesOwnModel && !profile) {
      const message = this.i18n.t('taskFlow.error.modelProfileMissing');
      this.todos.setExecutionError(task.id, message);
      this.host.showToast(message, 'attention');
      return;
    }
    if (profile && !usesOwnModel && needsCredential(profile, task.agentType as AgentProtocol)) {
      this.host.openModelCredentialSettings(profile.id, profile.name);
      this.todos.setExecutionError(
        task.id,
        this.i18n.t('taskFlow.error.credentialMissing', { name: profile.name }),
      );
      return;
    }

    const accountProfileId = isAccountAgentType(task.agentType)
      ? resolveAccountProfileId(
          this.agents.accountProfiles(),
          task.agentType,
          task.accountProfileId,
        )
      : undefined;

    this.acquireBusy(task.id);
    const terminalId = createId();
    const nativeSessionId = isGrok ? (sessionId ?? createId()) : sessionId;
    try {
      await this.assertAgentAvailable(task.agentType);
      this.checkConnection(epoch);
      const reclaim: TaskRunnerReclaim =
        task.agentType === 'claude'
          ? await this.host.reclaimBackgroundSession(sessionId)
          : { proceed: true, forkSession: false };
      if (!reclaim.proceed) {
        return;
      }
      this.checkConnection(epoch);
      const approvalLevel = reclaim.attachShortId
        ? undefined
        : (sessionId &&
            this.state.findSessionLaunchProfiles(sessionId, task.agentType)?.approvalLevel) ||
          this.approvalSettings.defaultLevel();
      const instructions =
        memory && memoryMethod(task.agentType, true, !!sessionId) === 'instructions'
          ? { personalMemory: memory }
          : {};
      const launch = isOpenCode
        ? await this.agents.prepareOpenCodeLaunch({
            terminalId,
            workspaceId: workspace.id,
            sessionId,
            model: task.modelName || undefined,
            accountProfileId,
            mcpProfileIds: task.mcpProfileIds,
            approvalLevel,
          })
        : isPi
          ? await this.agents.preparePiLaunch({
              ...instructions,
              terminalId,
              workspaceId: workspace.id,
              sessionId,
              model: task.modelName || undefined,
              accountProfileId,
              approvalLevel,
            })
          : isGrok
            ? await this.agents.prepareGrokLaunch({
                ...instructions,
                terminalId,
                workspaceId: workspace.id,
                sessionId,
                newSessionId: sessionId ? undefined : nativeSessionId,
                model: task.modelName || undefined,
                accountProfileId,
                approvalLevel,
              })
            : isAntigravity
              ? await this.agents.prepareAntigravityLaunch({
                  terminalId,
                  workspaceId: workspace.id,
                  workingDirectory,
                  sessionId,
                  model:
                    task.modelName === ANTIGRAVITY_DEFAULT_MODEL
                      ? undefined
                      : task.modelName || undefined,
                  approvalLevel,
                })
              : task.agentType === 'amp'
                ? await this.agents.prepareAmpLaunch({
                    terminalId,
                    workspaceId: workspace.id,
                    sessionId,
                    model:
                      task.modelName === AGENT_LABELS.amp ? undefined : task.modelName || undefined,
                    approvalLevel,
                  })
                : isKimi
                  ? await this.agents.prepareKimiLaunch({
                      terminalId,
                      workspaceId: workspace.id,
                      sessionId,
                      model: task.modelName || undefined,
                      accountProfileId,
                      approvalLevel,
                    })
                  : task.agentType === 'codex'
                    ? await this.agents.prepareCodexLaunch({
                        ...instructions,
                        terminalId,
                        workspaceId: workspace.id,
                        sessionId,
                        model: task.modelName || profileModel(profile!, 'codex'),
                        profileId: profile!.id,
                        accountProfileId,
                        mcpProfileIds: task.mcpProfileIds,
                        approvalLevel,
                      })
                    : await this.agents.prepareLaunch({
                        ...instructions,
                        terminalId,
                        workspaceId: workspace.id,
                        sessionId,
                        model: task.modelName || undefined,
                        profileId: profile!.id,
                        accountProfileId,
                        mcpProfileIds: task.mcpProfileIds,
                        approvalLevel,
                        forkSession: reclaim.forkSession,
                        attachShortId: reclaim.attachShortId,
                      });
      this.checkConnection(epoch);
      const current = this.todos.task(task.id);
      if (
        !current ||
        current.attempts !== task.attempts ||
        current.promptDeliveryState !== task.promptDeliveryState ||
        current.updatedAt !== task.updatedAt ||
        this.remote.disconnected?.()
      ) {
        this.host.showToast(this.i18n.t('taskFlow.error.deliveryBusy'), 'attention');
        return;
      }
      if (!reviewOnly) {
        const started = this.todos.beginExecution(
          task.id,
          { terminalId, nativeSessionId, accountProfileId },
          continuation,
        );
        if (!started) throw new Error(this.i18n.t('taskFlow.error.taskMissing'));
        await this.todos.flush();
        this.checkConnection(epoch);
        if (this.todos.task(task.id)?.terminalId !== terminalId) {
          this.host.showToast(this.i18n.t('taskFlow.error.deliveryBusy'), 'attention');
          return;
        }
      }
      const terminal = this.state.createTerminal(
        {
          id: terminalId,
          agentType: task.agentType,
          name: this.i18n.t('taskFlow.terminalName', { title: task.title }),
          command: launch.command,
          model: usesOwnModel
            ? task.modelName || defaultModelLabel(task.agentType, (key) => this.i18n.t(key))
            : task.modelName || profileModel(profile!, task.agentType as AgentProtocol),
          nativeSessionId,
          workingDirectory,
          profileId: profile?.id,
          accountProfileId,
          mcpProfileIds: task.mcpProfileIds,
          approvalLevel,
        },
        workspace.id,
      );
      if (!terminal) {
        throw new Error(this.i18n.t('taskFlow.error.workspaceClosed'));
      }
      if (reviewOnly) this.todos.bindReviewTerminal(task.id, terminalId);
      else
        this.armTodoPrompt(
          terminalId,
          task.id,
          prompt,
          instructions.personalMemory ? undefined : memory,
        );
      this.host.mountWorkspace(workspace.id);
      if (
        this.host.shouldRevealLaunchedTerminal() &&
        this.state.activeWorkspace()?.id === workspace.id
      ) {
        this.host.revealCreatedTerminal(terminalId);
      }
      this.host.showToast(
        sessionId
          ? this.i18n.t('taskFlow.toast.terminalCreatedResuming', { title: task.title })
          : this.i18n.t('taskFlow.toast.terminalCreated', { name: terminal.name }),
      );
    } catch (error) {
      this.agentStartup.cancel(terminalId);
      const message = this.errorMessage(error);
      this.todos.setExecutionError(task.id, message);
      this.host.showToast(message, 'attention');
    } finally {
      this.releaseBusy(task.id);
    }
  }

  private async runTodoInExistingTerminal(
    task: TodoTask,
    prompt: string,
    located: { workspace: Workspace; terminal: TerminalSession },
    continuation = false,
    memory?: string,
  ): Promise<void> {
    const terminal = located.terminal;
    const terminalIsOccupied = this.todos
      .tasksFor(located.workspace.id)
      .some(
        (candidate) =>
          candidate.id !== task.id &&
          candidate.stage === 'executing' &&
          candidate.terminalId === terminal.id,
      );
    let unavailableReasonKey = '';
    if (located.workspace.id !== task.workspaceId) {
      unavailableReasonKey = 'taskFlow.error.terminalOutsideWorkspace';
    } else if (!isReusableTodoTerminal(terminal)) {
      unavailableReasonKey = 'taskFlow.error.terminalUnavailable';
    } else if (this.agentStartup.awaitingTerminalIds().includes(terminal.id)) {
      unavailableReasonKey = 'taskFlow.error.terminalStarting';
    } else if (terminal.agentType !== task.agentType) {
      unavailableReasonKey = 'taskFlow.error.agentTypeMismatch';
    } else if (terminalIsOccupied) {
      unavailableReasonKey = 'taskFlow.error.terminalBusy';
    }
    if (unavailableReasonKey) {
      const message = this.i18n.t(unavailableReasonKey);
      this.todos.setExecutionError(task.id, message);
      this.host.showToast(message, 'attention');
      return;
    }

    this.acquireBusy(task.id);
    try {
      this.todos.beginExecution(
        task.id,
        {
          terminalId: terminal.id,
          nativeSessionId: terminal.nativeSessionId,
          accountProfileId: terminal.accountProfileId,
        },
        continuation,
      );
      await this.submitTodoPrompt(task.id, terminal.id, prompt, memory);
      this.state.updateTerminalStatus(terminal.id, 'THINKING');
      this.todos.handleTerminalStatus(terminal.id, 'THINKING');
      this.host.showToast(this.i18n.t('taskFlow.toast.taskSent', { name: terminal.name }));
    } catch (error) {
      const message = this.errorMessage(error);
      if (!(error instanceof DeliveryBusyError))
        this.todos.setExecutionError(task.id, message, terminal.id);
      this.host.showToast(message, 'attention');
    } finally {
      this.releaseBusy(task.id);
    }
  }

  private armTodoPrompt(terminalId: string, taskId: string, prompt: string, memory?: string): void {
    const agent = this.findTerminal(terminalId)?.terminal.agentType;
    const epoch = this.remote.connectionEpoch?.();
    let superseded = false;
    this.agentStartup.arm(terminalId, {
      startupError: agent === 'amp' ? (frame) => this.ampStartupMessage(frame) : undefined,
      confirm: (writes) =>
        this.host.writeTerminalSequence(terminalId, writes, () => this.checkConnection(epoch)),
      submit: async () => {
        this.checkConnection(epoch);
        try {
          await this.submitTodoPrompt(taskId, terminalId, prompt, memory);
        } catch (error) {
          superseded = error instanceof DeliveryBusyError;
          throw error;
        }
      },
      onFailed: (message) => {
        if (!superseded) this.todos.setExecutionError(taskId, message, terminalId);
        this.host.showToast(
          this.i18n.t('taskFlow.toast.sendFailed', { error: message }),
          'attention',
        );
      },
    });
    // An already-started process may have emitted RUNNING or Codex's IDLE before this was armed.
    if (['RUNNING', 'IDLE'].includes(this.findTerminal(terminalId)?.terminal.status ?? '')) {
      this.agentStartup.markRuntimeStarted(terminalId);
    }
  }

  private checkConnection(epoch: number): void {
    if (!this.canSend(epoch)) {
      throw Object.assign(new Error(this.i18n.t('workbench.offline')), { notSent: true });
    }
  }

  private async submitTodoPrompt(
    taskId: string,
    terminalId: string,
    prompt: string,
    memory?: string,
  ): Promise<void> {
    const deliveredText = memory ? memory + '\n\n' + prompt : prompt;
    const located = this.findTerminal(terminalId);
    if (!located) throw new Error(this.i18n.t('taskFlow.error.terminalClosedBeforeSend'));
    const epoch = this.remote.connectionEpoch?.();
    const revision = located.terminal.runtimeRevision ?? 0;
    const id = createId();
    const workspaceId = located.workspace.id;
    const contentHash = await promptHash(deliveredText);
    const busy = () => new DeliveryBusyError(this.i18n.t('taskFlow.error.deliveryBusy'));
    const checkConnection = () => {
      this.checkConnection(epoch);
      const current = this.findTerminal(terminalId);
      if (
        !current ||
        current.workspace.id !== workspaceId ||
        (current.terminal.runtimeRevision ?? 0) !== revision
      ) {
        throw new Error(this.i18n.t('taskFlow.error.taskReassigned'));
      }
    };
    checkConnection();
    const pending = this.todos.task(taskId);
    if (!pending || pending.terminalId !== terminalId || pending.promptDeliveryState !== 'pending')
      throw busy();
    const result = await this.todos.claimDelivery({
      operationId: id,
      taskId,
      workspaceId,
      terminalId,
      runtimeRevision: revision,
      contentHash,
    });
    if (result.kind !== 'claimed') {
      await this.todos.refreshBoards();
      throw busy();
    }
    let attempted = false;
    let wrote = false;
    try {
      const current = this.todos.task(taskId);
      if (
        current?.promptDeliveryState !== 'pending' ||
        current.terminalId !== terminalId ||
        !this.todos.markPromptSending(taskId, terminalId, {
          id,
          createdAt: result.createdAt,
          runtimeRevision: revision,
          prompt,
        })
      )
        throw busy();
      // The crash-recovery boundary must be durable before the first paste.
      await this.todos.flush();
      const guard = () => {
        checkConnection();
        const task = this.todos.task(taskId);
        if (task?.promptOperationId !== id || task.promptDeliveryState !== 'sending') throw busy();
      };
      guard();
      if (!memory) this.rememberPromptDraft(located.workspace, located.terminal, prompt);
      attempted = true;
      await this.host.deliverTerminalPrompt(terminalId, deliveredText, true, guard);
      wrote = true;
      if (!memory) this.promptAssets.captureInput(located.workspace, located.terminal, '\r');
      if (
        this.todos.task(taskId)?.promptOperationId !== id ||
        !this.todos.markPromptDelivered(taskId, terminalId)
      ) {
        throw new Error(this.i18n.t('taskFlow.error.deliveryUnknown'));
      }
      await this.todos.flush();
      if (this.todos.task(taskId)?.promptOperationId !== id) throw busy();
      if (!(await this.todos.settleDelivery(id, 'delivered'))) throw busy();
    } catch (error) {
      const failure = error as { completedWrites?: number; notSent?: boolean; message?: string };
      const uncertain =
        wrote ||
        (failure?.completedWrites ?? 0) > 0 ||
        (attempted &&
          !failure?.notSent &&
          /timeout|timed out|超时|连接已断开|disconnected/i.test(String(error)));
      if (uncertain && this.todos.task(taskId)?.promptOperationId === id) {
        this.todos.markPromptUnconfirmed(taskId, terminalId);
      }
      await this.todos.settleDelivery(id, uncertain ? 'unconfirmed' : 'failed').catch(() => false);
      if (uncertain) throw new Error(this.i18n.t('taskFlow.error.deliveryUnknown'));
      throw error;
    }
  }

  private recordInterruptStatus(terminalId: string, interrupt: string): void {
    const terminal = this.findTerminal(terminalId)?.terminal;
    if (!terminal) return;
    const status = new TerminalInputStatusTracker().statusAfterInput(interrupt, {
      agentType: terminal.agentType,
      status: terminal.status,
      // Esc is never read as an answer to a dialog, so the screen does not need reading.
      readApprovalOptions: () => [],
    });
    if (status) {
      this.host.onTerminalStatus({ terminalId, status });
    }
  }

  private rememberPromptDraft(
    workspace: Workspace,
    terminal: TerminalSession,
    content: string,
  ): void {
    void this.promptAssets.setDraft(workspace, terminal, content).catch(() => undefined);
  }

  private ampStartupMessage(frame: string): string | undefined {
    const key = ampStartupError(frame);
    return key && this.i18n.t(key);
  }

  private async writeToTerminal(terminalId: string, data: string): Promise<void> {
    const located = this.findTerminal(terminalId);
    if (!located) {
      throw new Error(this.i18n.t('taskFlow.error.terminalClosedBeforeSend'));
    }
    await this.terminalGateway.write(located.terminal, data);
  }

  private findTerminal(
    terminalId: string,
  ): { workspace: Workspace; terminal: TerminalSession } | null {
    for (const workspace of this.state.workspaces()) {
      const terminal = workspace.terminals.find((item) => item.id === terminalId);
      if (terminal) {
        return { workspace, terminal };
      }
    }
    return null;
  }

  private errorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.startsWith('memory.') ? this.i18n.t(message) : message;
  }

  initialTodoPrompt(
    task: Pick<
      TodoTask,
      'projectId' | 'title' | 'workingDirectory' | 'description' | 'acceptanceCriteria'
    >,
  ): string {
    const project = this.todos.project(task.projectId);
    return [
      this.i18n.t('taskFlow.prompt.initialIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.project', {
        name: project?.name ?? this.i18n.t('taskFlow.prompt.currentProject'),
      }),
      this.i18n.t('taskFlow.prompt.workingDirectory', {
        path: todoWorkingDirectory(task, project),
      }),
      task.description
        ? this.i18n.t('taskFlow.prompt.description', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.acceptanceCriteria', { criteria: task.acceptanceCriteria })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.initialClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  private resumeTodoPrompt(task: TodoTask): string {
    return [
      this.i18n.t('taskFlow.prompt.resumeIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      task.description
        ? this.i18n.t('taskFlow.prompt.description', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.acceptanceCriteria', { criteria: task.acceptanceCriteria })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.resumeClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  private amendmentTodoPrompt(task: TodoTask, instruction: string): string {
    return [
      this.i18n.t('taskFlow.prompt.amendmentIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.instruction', { instruction: instruction.trim() }),
      task.description
        ? this.i18n.t('taskFlow.prompt.updatedDescription', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.updatedAcceptanceCriteria', {
            criteria: task.acceptanceCriteria,
          })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.amendmentClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  private continuationTodoPrompt(task: TodoTask, feedback: string): string {
    return [
      this.i18n.t('taskFlow.prompt.rejectionIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.feedback', { feedback: feedback.trim() }),
      task.description
        ? this.i18n.t('taskFlow.prompt.updatedDescription', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.updatedAcceptanceCriteria', {
            criteria: task.acceptanceCriteria,
          })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.rejectionClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }
}
