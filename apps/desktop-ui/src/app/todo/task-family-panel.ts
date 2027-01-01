import { Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import '../core/i18n/split.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { TodoChildRef, TodoTask } from '../core/models/todo.models';
import { AGENT_LABELS } from '../core/models/workspace.models';
import { AppStateService } from '../core/services/app-state.service';
import { TodoService } from '../core/services/todo.service';
import { TaskRunnerService } from '../core/services/task-runner.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { CrossWorkspacePeekComponent } from '../work-center/cross-workspace-peek';
import { peekTarget, type PeekTarget } from '../work-center/work-terminal';

@Component({
  selector: 'app-task-family-panel',
  imports: [TranslatePipe, DatePipe, CrossWorkspacePeekComponent],
  template: `
    @let summary = family();
    <h3>
      {{ (summary.ready ? 'split.review' : 'split.results') | t }} ·
      {{ 'split.progress' | t: { passed: summary.requiredApproved, total: summary.requiredTotal } }}
    </h3>
    <p>{{ (parent().cancelledAt ? 'split.cancelled' : 'split.reviewHint') | t }}</p>
    @for (row of summary.rows; track row.ref.taskId) {
      @if (row.task; as task) {
        @let target = targetFor(task);
        <article [class.failed]="row.failed" [class.approved]="row.approved">
          <header>
            <button class="link" type="button" (click)="taskRequested.emit(row.ref)">
              {{ task.title }}
            </button>
            <span>{{ (task.required === false ? 'split.optional' : 'split.required') | t }}</span>
          </header>
          <p>
            {{ workspaceName(task.workspaceId) }} · {{ agents[task.agentType] }} ·
            {{
              (task.cancelledAt
                ? 'split.cancelled'
                : row.unconfirmed
                  ? 'delivery.pending'
                  : row.failed
                    ? 'taskBoard.execution.failed'
                    : task.executionState === 'stopped'
                      ? 'taskBoard.execution.stopped'
                      : 'taskBoard.card.stage.' + task.stage
              ) | t
            }}
          </p>
          @if (task.lastError) {
            <p class="warning">{{ task.lastError | t }}</p>
          }
          @if (task.validations.at(-1); as record) {
            <div class="evidence">
              <span
                >{{
                  (record.outcome === 'passed'
                    ? 'taskBoard.card.stage.verified'
                    : 'taskBoard.card.reject'
                  ) | t
                }}
                · {{ record.createdAt | date: 'MM-dd HH:mm' }}</span
              >
              @if (record.note) {
                <p>{{ record.note }}</p>
              }
            </div>
          }
          <div class="actions">
            @if (target) {
              @if (remote.mode !== 'remote') {
                <button class="btn btn-sm" type="button" (click)="preview.set(target)">
                  {{ 'peek.here' | t }}
                </button>
              }
              <button
                class="btn btn-sm"
                type="button"
                (click)="terminalRequested.emit(target.terminalId)"
              >
                {{ 'attention.open' | t }}
              </button>
            }
            @if (row.failed || (task.stage === 'todo' && !parent().cancelledAt)) {
              <button
                class="btn btn-sm btn-primary"
                type="button"
                [disabled]="busy(task)"
                (click)="run(task)"
              >
                {{ (row.failed ? 'split.retry' : 'taskBoard.card.run') | t }}
              </button>
            } @else if (row.running && task.terminalId) {
              <button
                class="btn btn-sm"
                type="button"
                [disabled]="busy(task)"
                (click)="runner.stopTask(task.id)"
              >
                {{ 'taskBoard.card.stop' | t }}
              </button>
            } @else if (row.unconfirmed || task.stage === 'completed') {
              <button class="btn btn-sm" type="button" (click)="taskRequested.emit(row.ref)">
                {{ (row.unconfirmed ? 'delivery.pending' : 'taskBoard.detail.title') | t }}
              </button>
            }
          </div>
        </article>
      } @else {
        <article class="warning">{{ 'split.missing' | t }} · {{ row.ref.taskId }}</article>
      }
    }
    @if (parent().stage !== 'verified' && !parent().cancelledAt) {
      @if (cancelling()) {
        <p class="warning">{{ 'split.cancelHint' | t }}</p>
      }
      <div class="actions">
        @if (cancelling()) {
          <button class="btn btn-sm" type="button" (click)="cancelling.set(false)">
            {{ 'common.cancel' | t }}
          </button>
        }
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          [disabled]="remote.disconnected()"
          (click)="cancelParent()"
        >
          {{ 'split.cancel' | t }}
        </button>
      </div>
    }
    @if (error()) {
      <p role="alert">{{ error() | t }}</p>
    }
    @if (preview(); as target) {
      <app-cross-workspace-peek
        [target]="target"
        (closed)="preview.set(null)"
        (openTerminal)="terminalRequested.emit($event)"
      />
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 8px;
        min-width: 0;
      }
      h3,
      p {
        margin: 0;
        overflow-wrap: anywhere;
        font-size: var(--ui-text-11);
      }
      p,
      header span,
      .evidence {
        color: var(--text-secondary);
        line-height: 1.55;
      }
      header,
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      header {
        justify-content: space-between;
      }
      article {
        display: grid;
        gap: 6px;
        padding: 10px 12px;
        border: 1px solid var(--border);
        border-radius: 7px;
        background: var(--surface-1);
        font-size: var(--ui-text-11);
        overflow-wrap: anywhere;
      }
      article.approved {
        border-inline-start: 3px solid var(--accent);
      }
      article.failed {
        border-inline-start: 3px solid var(--color-error);
      }
      .link {
        font-weight: 600;
        font-size: var(--ui-text-12);
        padding: 0;
        color: var(--text);
        background: none;
        border: 0;
        text-align: left;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .link:hover {
        color: var(--accent);
        text-decoration: underline;
      }
      .warning {
        color: var(--color-warning);
      }
      .evidence {
        border-top: 1px solid var(--border);
        padding-top: 6px;
        user-select: text;
        white-space: pre-wrap;
      }
      .actions:empty {
        display: none;
      }
      @media (max-width: 640px) {
        button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class TaskFamilyPanelComponent {
  readonly parent = input.required<TodoTask>();
  readonly taskRequested = output<TodoChildRef>();
  readonly terminalRequested = output<string>();
  private readonly state = inject(AppStateService);
  private readonly todos = inject(TodoService);
  protected readonly runner = inject(TaskRunnerService);
  protected readonly remote = inject(RemoteConnectionService);
  protected readonly agents = AGENT_LABELS;
  protected readonly family = computed(() => this.todos.family(this.parent()));
  protected readonly preview = signal<PeekTarget | null>(null);
  protected readonly cancelling = signal(false);
  protected readonly error = signal('');
  protected workspaceName(id: string): string {
    return this.state.workspaces().find((w) => w.id === id)?.name ?? id;
  }
  protected targetFor(task: TodoTask): PeekTarget | undefined {
    const workspace = this.state.workspaces().find((w) => w.id === task.workspaceId);
    const terminal = workspace?.terminals.find((t) => t.id === task.terminalId);
    if (
      !workspace ||
      !terminal ||
      (task.promptRuntimeRevision != null &&
        task.promptRuntimeRevision !== (terminal.runtimeRevision ?? 0))
    )
      return;
    return peekTarget(workspace, terminal);
  }
  protected busy(task: TodoTask): boolean {
    return (
      task.promptDeliveryState === 'sending' ||
      this.remote.disconnected() ||
      this.runner.busyTaskIds().has(task.id)
    );
  }
  protected async run(task: TodoTask): Promise<void> {
    if (this.busy(task) || task.promptDeliveryState === 'unconfirmed') return;
    await this.runner.executeTask(task.id);
  }
  protected async cancelParent(): Promise<void> {
    if (!this.cancelling()) {
      this.cancelling.set(true);
      return;
    }
    try {
      await this.todos.cancelParent(this.parent().id);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.cancelling.set(false);
    }
  }
}
