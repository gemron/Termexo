import {
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  OnInit,
} from '@angular/core';
import { MemoryAttachPickerComponent } from '../shared/memory-attach-picker';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { memoryMethod, type MemoryAttachment } from '../core/models/personal-memory.models';
import { FormsModule } from '@angular/forms';
import '../core/i18n/split.i18n';
import '../core/i18n/approval.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { I18nService } from '../core/i18n/i18n.service';
import { isAccountAgentType, resolveAccountProfileId } from '../core/models/agent.models';
import { normalizedActionDirectory } from '../core/models/common-action';
import { createId } from '../core/models/identifiers';
import { resolveTerminalQuotaIds } from '../core/models/terminal-quota';
import type { TodoChildDraft, TodoTask } from '../core/models/todo.models';
import { AgentService } from '../core/services/agent.service';
import { AppStateService } from '../core/services/app-state.service';
import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TaskRunnerService } from '../core/services/task-runner.service';
import { TodoService } from '../core/services/todo.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import { relevantQuotas } from '../work-center/attention-card';
import type { ModelOption } from './todo-board';

interface SplitRow {
  id: string;
  workspaceId: string;
  projectId: string;
  model: string;
  account: string;
  title: string;
  description: string;
  acceptance: string;
  required: boolean;
  attachment?: MemoryAttachment | null;
}

@Component({
  selector: 'app-task-split-dialog',
  imports: [
    MemoryAttachPickerComponent,
    FormsModule,
    TranslatePipe,
    IconComponent,
    ModalFocusDirective,
  ],
  templateUrl: './task-split-dialog.html',
  styleUrl: './task-split-dialog.scss',
})
export class TaskSplitDialogComponent implements OnInit {
  readonly parent = input.required<TodoTask>();
  readonly options = input.required<readonly ModelOption[]>();
  readonly closed = output<void>();
  private readonly memory = inject(PersonalMemoryService);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly state = inject(AppStateService);
  private readonly agents = inject(AgentService);
  private readonly runner = inject(TaskRunnerService);
  private readonly i18n = inject(I18nService);
  protected readonly remote = inject(RemoteConnectionService);
  protected readonly approval = inject(ApprovalSettingsService);
  protected readonly todos = inject(TodoService);
  protected readonly targets = computed(() =>
    this.state
      .workspaces()
      .filter(
        (workspace) =>
          !this.todos.unavailableBoards().has(workspace.id) &&
          this.todos.projectsFor(workspace.id).length,
      ),
  );
  protected readonly rows = signal<SplitRow[]>([]);
  protected readonly reviewing = signal(false);
  protected readonly sending = signal(false);
  protected readonly problem = signal('');
  protected readonly previews = computed(() => {
    const rows = this.rows();
    const drafts = rows.map((row) => this.draft(row));
    return drafts.map((draft, index) => {
      const row = rows[index];
      const workspace = this.targets().find((w) => w.id === row.workspaceId);
      const directory = normalizedActionDirectory(draft.workingDirectory);
      const conflict =
        this.todos.activeTasksInDirectory(draft.workingDirectory).length > 0 ||
        drafts.some(
          (other, i) =>
            i !== index && normalizedActionDirectory(other.workingDirectory) === directory,
        );
      const ids = resolveTerminalQuotaIds(
        { ...draft, model: draft.modelName },
        this.agents.modelProfiles(),
        this.agents.accountProfiles(),
      );
      const quota = relevantQuotas(ids, this.agents.providerQuotas())[0];
      const memory = row.attachment?.projectId === row.projectId ? row.attachment.text : '';
      const method = memoryMethod(draft.agentType, true);
      const prompt = this.runner.initialTodoPrompt(draft);
      return {
        draft,
        conflict,
        quota,
        memory,
        method,
        delivery: memory && method === 'prompt' ? memory + '\n\n' + prompt : prompt,
        workspace,
        option: this.options().find((option) => option.key === row.model),
        account: this.accounts(row).find((acc) => acc.id === draft.accountProfileId)?.name,
        prompt,
      };
    });
  });

  ngOnInit(): void {
    this.add();
    if (!this.parent().childRefs?.length) this.add();
  }

  protected add(focus = false): void {
    const parent = this.parent();
    const model = this.options().find(
      (option) => option.agentType === parent.agentType && option.profileId === parent.profileId,
    );
    this.rows.update((rows) => [
      ...rows,
      {
        id: createId(),
        workspaceId: parent.workspaceId,
        projectId: parent.projectId,
        model: model?.key ?? this.options()[0]?.key ?? '',
        account: model ? (parent.accountProfileId ?? '') : '',
        title: '',
        description: '',
        acceptance: parent.acceptanceCriteria,
        required: true,
      },
    ]);
    if (focus) this.focus('article:last-of-type .row-name');
  }

  private focus(selector: string): void {
    requestAnimationFrame(() => {
      const field = this.scroller()?.nativeElement.querySelector<HTMLElement>(selector);
      if (field?.isConnected) {
        field.focus({ preventScroll: true });
        field.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  protected edit(): void {
    this.reviewing.set(false);
    this.focus('.row-name');
  }

  protected change(row: SplitRow, patch: Partial<SplitRow>): void {
    if (patch.workspaceId || patch.projectId || patch.model) patch.attachment = null;
    if (patch.workspaceId) patch.projectId = this.todos.projectsFor(patch.workspaceId)[0]?.id ?? '';
    if (patch.model) patch.account = '';
    this.rows.update((rows) =>
      rows.map((candidate) => (candidate.id === row.id ? { ...candidate, ...patch } : candidate)),
    );
    this.problem.set('');
  }

  protected remove(row: SplitRow): void {
    if (this.rows().length <= 1) return;
    const index = this.rows().findIndex((item) => item.id === row.id);
    this.rows.update((rows) => rows.filter((candidate) => candidate.id !== row.id));
    this.problem.set('');
    this.focus('article:nth-of-type(' + Math.min(index + 1, this.rows().length) + ') .row-name');
  }

  protected accounts(row: SplitRow) {
    const agentType = this.options().find((option) => option.key === row.model)?.agentType;
    return this.agents.accountProfiles().filter((account) => account.agentType === agentType);
  }

  private draft(row: SplitRow): TodoChildDraft {
    const option = this.options().find((candidate) => candidate.key === row.model);
    const agentType = option?.agentType ?? this.parent().agentType;
    const project = this.todos.projectsFor(row.workspaceId).find((p) => p.id === row.projectId);
    return {
      workspaceId: row.workspaceId,
      projectId: row.projectId,
      workingDirectory: project?.path ?? '',
      title: row.title.trim() || row.description.trim().split('\n')[0].slice(0, 72),
      description: row.description.trim(),
      acceptanceCriteria: row.acceptance.trim(),
      priority: this.parent().priority,
      agentType,
      profileId: option?.profileId ?? '',
      modelName: option?.modelName ?? '',
      accountProfileId: isAccountAgentType(agentType)
        ? resolveAccountProfileId(this.agents.accountProfiles(), agentType, row.account)
        : undefined,
      required: row.required,
    };
  }

  protected review(): boolean {
    if (
      this.previews().some(
        ({ draft, workspace, option }) =>
          !workspace ||
          !option ||
          !draft.workingDirectory ||
          !draft.description ||
          !draft.acceptanceCriteria,
      )
    ) {
      this.reviewing.set(false);
      this.problem.set(this.i18n.t('split.invalid'));
      this.focus('[aria-invalid="true"]');
      return false;
    }
    this.problem.set('');
    if (!this.reviewing()) {
      this.reviewing.set(true);
      this.focus('.review-note');
    }
    return true;
  }

  protected async send(): Promise<void> {
    if (this.sending() || !this.reviewing() || this.remote.disconnected() || !this.review()) return;
    const previews = this.previews();
    const epoch = this.remote.connectionEpoch();
    this.sending.set(true);
    try {
      const children = await this.todos.createChildTasks(
        this.parent().id,
        previews.map((p) => p.draft),
      );
      // Once IDs exist, the parent detail owns progress. A failed row has its own retry only.
      const rows = this.rows();
      this.closed.emit();
      for (const [index, child] of children.entries()) {
        if (epoch !== this.remote.connectionEpoch() || this.remote.disconnected()) break;
        const current = this.todos.task(child.id);
        // A later row can be edited, started or cancelled while an earlier CLI is preparing.
        if (
          !current ||
          current.cancelledAt ||
          current.stage !== 'todo' ||
          current.updatedAt !== child.updatedAt ||
          current.attempts !== child.attempts
        )
          continue;
        const attachment = rows[index].attachment;
        if (attachment) this.memory.select(child.id, attachment);
        try {
          await this.runner.executeTask(child.id, previews[index].prompt);
        } catch (error) {
          this.todos.setExecutionError(child.id, String(error));
        } finally {
          // A lost connection can abort before the runner consumes this one-time selection.
          if (attachment && this.memory.selection(child.id, child.projectId) === attachment)
            this.memory.select(child.id, null);
        }
      }
    } catch (error) {
      this.problem.set(this.i18n.t(error instanceof Error ? error.message : String(error)));
    } finally {
      this.sending.set(false);
    }
  }

  protected close(): void {
    if (!this.sending()) this.closed.emit();
  }
}
