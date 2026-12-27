import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  Injector,
  computed,
  effect,
  ElementRef,
  inject,
  InjectionToken,
  output,
  signal,
  untracked,
  viewChild,
  type OnDestroy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { createId } from '../core/models/identifiers';
import { AppStateService } from '../core/services/app-state.service';
import { invoke } from '../core/services/backend-bridge';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { IconComponent } from '../shared/icon/icon';
import { SERVER_QUEUE_TRANSLATIONS } from './server-queue.i18n';

registerTranslations(SERVER_QUEUE_TRANSLATIONS);
export const SERVER_JOB_TRANSPORT = new InjectionToken<typeof invoke>('server job transport', {
  factory: () => invoke,
});

export interface Checkout {
  head: string | null;
  dirty: boolean | null;
}
interface JobSource {
  workspaceId: string;
  workspaceName: string;
  actionId: string;
  actionName: string;
}
export interface ServerJob extends JobSource {
  id: string;
  status:
    | 'running'
    | 'queued'
    | 'stopping'
    | 'cancelled'
    | 'interrupted'
    | 'timeout'
    | 'failed'
    | 'passed'
    | 'changed';
  checkpoint: 'waiting' | 'preflight' | 'executing' | 'finished';
  submittedAt: number;
  startedAt: number | null;
  processId?: number | null;
  finishedAt: number | null;
  timeoutSeconds: number;
  exitCode: number | null;
  before: Checkout;
  after: Checkout | null;
  acknowledged: boolean;
  reason: string | null;
}
interface Plan extends JobSource {
  command: string;
  directory: string;
  shell: string;
  environmentNames: string[];
  stamp: string;
  version: Checkout;
}
export function groupJobs(jobs: ServerJob[]) {
  const attention: ServerJob[] = [],
    active: ServerJob[] = [],
    history: ServerJob[] = [];
  for (const job of jobs) {
    if (job.finishedAt === null) active.push(job);
    else if (
      !job.acknowledged &&
      ['changed', 'failed', 'timeout', 'interrupted'].includes(job.status)
    )
      attention.push(job);
    else history.push(job);
  }
  // The host sends newest first. The queue runs in insertion order even for equal timestamps.
  return { attention, active: active.reverse(), history };
}
export function describeCheckout(v: Checkout) {
  return v.head?.slice(0, 12) ?? '';
}

@Component({
  selector: 'app-server-queue',
  imports: [DatePipe, FormsModule, TranslatePipe, IconComponent],
  templateUrl: './server-queue.html',
  styleUrl: './server-queue.scss',
})
export class ServerQueueComponent implements OnDestroy {
  readonly manageActionsRequested = output<string>();
  private readonly request = inject(SERVER_JOB_TRANSPORT);
  private readonly injector = inject(Injector);
  private originRow?: { id?: string; top: number; op: string };
  protected readonly state = inject(AppStateService);
  protected readonly connection = inject(RemoteConnectionService);
  private readonly i18n = inject(I18nService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly show = signal(false);
  protected readonly ready = computed(() => this.connection.state() === 'ready');
  protected readonly canControl = computed(() => this.ready() && !this.connection.readOnly());
  protected readonly origin = globalThis.location.host;
  protected readonly snapshot = signal<{ paused: boolean; jobs: ServerJob[] } | null>(null);
  protected readonly groups = computed(() => groupJobs(this.snapshot()?.jobs ?? []));
  protected readonly sections = ['attention', 'active', 'history'] as const;
  protected readonly describe = describeCheckout;
  protected readablePath(path: string) {
    return path.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
  }
  protected readonly selectedAction = computed(() =>
    this.actions().some((a) => a.id === this.actionId()),
  );
  protected readonly page = signal<'list' | 'action' | 'plan' | 'log' | 'cancel'>('list');
  protected readonly plan = signal<Plan | null>(null);
  protected readonly selected = signal<ServerJob | null>(null);
  protected readonly log = signal('');
  protected readonly busy = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly loadFailed = signal(false);
  protected readonly message = signal('');
  private readonly submittedId = signal('');
  protected readonly submitted = computed(() => {
    const id = this.submittedId();
    return id ? this.snapshot()?.jobs.find((job) => job.id === id) : undefined;
  });
  protected readonly attempted = signal(false);
  protected readonly workspaceId = signal('');
  protected readonly actionId = signal('');
  protected readonly workspace = computed(() =>
    this.state.workspaces().find((w) => w.id === this.workspaceId()),
  );
  protected readonly actions = computed(() => this.workspace()?.commonActions ?? []);
  protected readonly setupHint = computed(() => {
    if (!this.state.workspaces().length) return 'queue.noWorkspace';
    if (!this.workspace()) return 'queue.chooseWorkspace';
    if (!this.actions().length) return 'queue.none';
    return this.actionId() && !this.selectedAction() ? 'queue.changedPlan' : '';
  });
  protected readonly minutes = signal<number | null>(15);
  protected readonly valid = computed(() => {
    const value = this.minutes();
    return value !== null && Number.isInteger(value) && value > 0 && value <= 120;
  });
  private requestId = '';
  private poll?: ReturnType<typeof setTimeout>;
  private read?: AbortController;
  private action?: AbortController;

  constructor() {
    effect(() => {
      const state = this.connection.state();
      const ready = this.ready(),
        readOnly = this.connection.readOnly();
      untracked(() => {
        this.read?.abort();
        clearTimeout(this.poll);
        if (!ready) {
          this.loading.set(false);
          this.message.set('');
        }
        if (state === 'unauthorized' || state === 'idle') {
          this.action?.abort();
          this.back();
          this.snapshot.set(null);
          if (this.show()) {
            this.dialog().nativeElement.close();
            this.show.set(false);
          }
        } else if (readOnly) {
          this.action?.abort();
          this.back();
        }
        if (ready) void this.refresh();
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.poll);
    this.read?.abort();
    this.action?.abort();
    if (this.show()) this.dialog().nativeElement.close();
  }
  protected open() {
    this.back();
    this.show.set(true);
    this.dialog().nativeElement.showModal();
    void this.refresh();
  }
  protected close() {
    if (this.busy()) return;
    this.dialog().nativeElement.close();
    this.show.set(false);
    this.back();
  }
  protected escape() {
    if (this.busy()) return;
    if (this.page() === 'list') this.close();
    else if (this.page() === 'plan' && !this.attempted()) this.editPlan();
    else this.back();
  }
  private enter(page: 'action' | 'plan' | 'log' | 'cancel', job?: ServerJob) {
    const modal = this.dialog().nativeElement;
    if (this.page() === 'list') {
      this.originRow = {
        id: job?.id,
        top: modal.querySelector('main')?.scrollTop ?? 0,
        op: page,
      };
    }
    this.submittedId.set('');
    this.page.set(page);
    afterNextRender(
      () => {
        if (!this.show() || this.page() !== page) return;
        const main = modal.querySelector('main');
        if (!main) return;
        main.scrollTop = 0;
        if (page !== 'action') {
          main.focus({ preventScroll: true });
          return;
        }
        // Let ngModel finish enabling the selected workspace and action before focusing.
        queueMicrotask(() => {
          if (!this.show() || this.page() !== page) return;
          const id = this.actions().length ? 'queue-action' : 'queue-workspace';
          const field = main.querySelector<HTMLElement>('[data-testid="' + id + '"]:enabled');
          (field ?? main).focus({ preventScroll: true });
          field?.scrollIntoView?.({ block: 'nearest' });
        });
      },
      { injector: this.injector },
    );
  }
  protected back() {
    const origin = this.originRow;
    this.originRow = undefined;
    this.submittedId.set('');
    this.attempted.set(false);
    this.page.set('list');
    this.selected.set(null);
    this.plan.set(null);
    this.log.set('');
    this.error.set('');
    this.message.set('');
    if (origin)
      afterNextRender(
        () => {
          if (!this.show() || this.page() !== 'list' || !this.canControl()) return;
          const main = this.dialog().nativeElement.querySelector('main');
          if (!main) return;
          main.scrollTop = origin.top;
          const row = Array.from(main.querySelectorAll<HTMLElement>('[data-job]')).find(
            (el) => el.dataset['job'] === origin.id,
          );
          const button =
            row?.querySelector<HTMLElement>(`[data-op="${origin.op}"]:enabled`) ??
            (!origin.id
              ? main.querySelector<HTMLElement>('[data-testid="queue-create"]:enabled')
              : null);
          (button ?? main).focus({ preventScroll: true });
          if (button) {
            const box = button.getBoundingClientRect(),
              bounds = main.getBoundingClientRect();
            if (box.top < bounds.top || box.bottom > bounds.bottom)
              button.scrollIntoView?.({ block: 'nearest' });
          }
        },
        { injector: this.injector },
      );
  }
  protected async refresh() {
    if (!this.ready()) return;
    clearTimeout(this.poll);
    this.read?.abort();
    const op = (this.read = new AbortController());
    this.loading.set(true);
    try {
      const data = await this.request<{ paused: boolean; jobs: ServerJob[] }>(
        'list_server_jobs',
        {},
        op.signal,
      );
      if (!op.signal.aborted) {
        this.snapshot.set(data);
        if (this.submittedId()) this.message.set('');
        this.loadFailed.set(false);
      }
    } catch {
      if (!op.signal.aborted) this.loadFailed.set(true);
    } finally {
      if (!op.signal.aborted) {
        this.loading.set(false);
        this.poll = setTimeout(() => void this.refresh(), this.show() ? 3500 : 15000);
      }
    }
  }
  protected create(job?: ServerJob) {
    if (!this.canControl()) return;
    this.back();
    this.workspaceId.set(
      job?.workspaceId ?? this.state.activeWorkspace()?.id ?? this.state.workspaces()[0]?.id ?? '',
    );
    this.actionId.set(job?.actionId ?? '');
    this.minutes.set(job ? Math.max(1, Math.ceil(job.timeoutSeconds / 60)) : 15);
    this.enter('action', job);
    if (job && !this.actions().some((a) => a.id === job.actionId)) {
      this.actionId.set('');
      this.error.set(this.i18n.t(this.setupHint() || 'queue.changedPlan'));
    }
  }
  protected confirmCancel(job: ServerJob) {
    if (!this.canControl()) return;
    this.back();
    this.selected.set(job);
    this.enter('cancel', job);
  }
  private async act<T>(args: Record<string, unknown>, done: (result: T) => void) {
    if (!this.canControl() || this.busy()) return;
    const op = (this.action = new AbortController());
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      const value = await this.request<T>('control_server_job', args, op.signal);
      if (!op.signal.aborted && this.canControl()) {
        done(value);
        void this.refresh();
      }
    } catch (e) {
      if (!op.signal.aborted) {
        this.error.set(e instanceof Error ? e.message : String(e));
        if (args['op'] === 'enqueue') this.message.set(this.i18n.t('queue.duplicate'));
      }
    } finally {
      this.busy.set(false);
    }
  }
  protected editPlan() {
    if (!this.canControl() || this.page() !== 'plan' || this.busy() || this.attempted()) return;
    this.plan.set(null);
    this.requestId = '';
    this.error.set('');
    if (!this.selectedAction()) {
      this.actionId.set('');
      this.error.set(this.i18n.t(this.setupHint() || 'queue.changedPlan'));
    }
    this.enter('action');
  }
  protected openCommonActions(workspaceId: string) {
    if (!this.canControl() || this.busy()) return;
    this.close();
    this.manageActionsRequested.emit(workspaceId);
  }
  protected preview() {
    if (this.page() !== 'action' || !this.valid() || !this.selectedAction()) return;
    return this.act<Plan>(
      { op: 'prepare', workspaceId: this.workspaceId(), actionId: this.actionId() },
      (value) => {
        this.requestId = createId();
        this.plan.set(value);
        this.enter('plan');
      },
    );
  }
  protected submit() {
    const p = this.plan();
    if (
      !p ||
      !this.valid() ||
      this.page() !== 'plan' ||
      this.snapshot()?.paused ||
      !this.canControl() ||
      this.busy()
    )
      return;
    this.attempted.set(true);
    return this.act(
      {
        op: 'enqueue',
        id: this.requestId,
        workspaceId: p.workspaceId,
        actionId: p.actionId,
        stamp: p.stamp,
        timeoutSeconds: this.minutes()! * 60,
      },
      () => {
        this.originRow = undefined;
        this.back();
        this.submittedId.set(this.requestId);
        this.message.set(this.i18n.t('queue.queuedOk'));
        afterNextRender(
          () => {
            if (this.page() !== 'list' || !this.show()) return;
            const main = this.dialog().nativeElement.querySelector('main');
            if (main) {
              main.scrollTop = 0;
              main.focus({ preventScroll: true });
            }
          },
          { injector: this.injector },
        );
      },
    );
  }
  protected review(job: ServerJob) {
    return this.act({ op: 'acknowledge', id: job.id }, () => {
      this.back();
      this.message.set(this.i18n.t('queue.reviewed', { name: job.actionName }));
      const main = this.dialog().nativeElement.querySelector('main');
      if (main) {
        main.scrollTop = 0;
        main.focus({ preventScroll: true });
      }
    });
  }
  protected output(job: ServerJob) {
    return this.act<string>({ op: 'log', id: job.id }, (result) => {
      this.log.set(result);
      this.selected.set(job);
      this.enter('log', job);
    });
  }
  protected cancel() {
    const job = this.selected();
    if (!job || this.page() !== 'cancel') return;
    return this.act({ op: 'cancel', id: job.id }, () => this.back());
  }
}
