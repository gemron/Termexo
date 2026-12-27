import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  ElementRef,
  Injector,
  computed,
  inject,
  input,
  signal,
  type OnInit,
  type OnDestroy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { createId } from '../core/models/identifiers';
import type { TodoTask } from '../core/models/todo.models';
import { AGENT_LABELS, type Workspace } from '../core/models/workspace.models';
import { invoke } from '../core/services/backend-bridge';
import {
  ProjectRecordsService,
  projectScope,
  type ProjectRecords,
} from '../core/services/project-records.service';
import { runtimeMode } from '../core/services/tauri-runtime';
import { TodoService } from '../core/services/todo.service';
import { IconComponent } from '../shared/icon/icon';
import {
  activeRuns,
  canConfirm,
  canReview,
  headOk,
  invalidateScope,
  isDelivery,
  issueComment,
  issueUrl,
  materials,
  mergeIssue,
  newDelivery,
  snapshotForImport,
  readyForDraft,
  reviewRequirement,
  scopeRequirement,
  sameCommit,
  validTag,
  type Delivery,
  type EvidenceRun,
  type ScopeChoice,
} from './delivery';
import { DELIVERY_TRANSLATIONS } from './delivery.i18n';
import { saveLocalDocument } from './local-document';
import { linkedTaskReady } from './task-acceptance';
import { cleanExcerpt } from './project-memory';

registerTranslations(DELIVERY_TRANSLATIONS);
type Tab = 'scope' | 'fix' | 'verify' | 'draft';
interface Guidance {
  tab: Tab;
  selector: string;
  label: string;
  count?: number;
}
interface Revision {
  head: string | null;
  dirty: boolean | null;
}
interface Plan {
  actionId: string;
  actionName: string;
  command: string;
  directory: string;
  system: string;
  shell: string;
  version: Revision;
  environmentNames: string[];
  stamp: string;
}
interface Receipt {
  job: {
    workspaceId: string;
    id: string;
    status: string;
    exitCode: number | null;
    before: Revision;
    after?: Revision;
    finishedAt?: number;
  };
  unchanged?: boolean;
  current?: Revision;
  log?: string;
}
const emptyManual = () => ({ name: '', system: '', exit: '', summary: '' });

@Component({
  selector: 'app-project-delivery',
  imports: [FormsModule, TranslatePipe, DatePipe, IconComponent],
  templateUrl: './project-delivery.html',
  styleUrl: './project-delivery.scss',
})
export class ProjectDeliveryComponent implements OnInit, OnDestroy {
  readonly workspace = input.required<Workspace>();
  private readonly hostElement = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly storage = inject(ProjectRecordsService);
  private readonly todos = inject(TodoService);
  private readonly i18n = inject(I18nService);
  private disposed = false;
  private readonly scope = computed(() => projectScope(this.workspace()));
  protected readonly native = runtimeMode() === 'desktop';
  protected readonly records = signal<ProjectRecords<Delivery> | null>(null);
  protected readonly record = signal<Delivery | null>(null);
  protected readonly pages = ['scope', 'fix', 'verify', 'draft'] as const;
  protected readonly page = signal<Tab>('scope');
  protected readonly url = signal('');
  protected readonly offline = signal(false);
  protected readonly pasted = signal('');
  protected readonly dirty = signal(false);
  protected readonly removing = signal(false);
  protected readonly stopping = signal('');
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly discard = signal(false);
  protected readonly conflict = signal(false);
  protected readonly adding = signal(false);
  protected readonly project = signal('');
  protected readonly agent = signal<TodoTask['agentType']>('codex');
  protected readonly labels = AGENT_LABELS;
  protected readonly agents = (Object.keys(AGENT_LABELS) as (keyof typeof AGENT_LABELS)[]).filter(
    (t) => t !== 'shell',
  );
  protected readonly selectedAction = signal('');
  protected readonly actions = computed(() => this.workspace().commonActions ?? []);
  protected readonly actionAvailable = computed(() =>
    this.actions().some((a) => a.id === this.selectedAction()),
  );
  protected readonly plan = signal<Plan | null>(null);
  protected readonly minutes = signal<number | null>(15);
  protected readonly validMinutes = computed(() => {
    const v = this.minutes();
    return v !== null && Number.isInteger(v) && v >= 1 && v <= 120;
  });
  protected readonly manual = signal<Pick<Delivery, 'id' | 'era' | 'code'> | null>(null);
  protected readonly cancelEntry = signal(false);
  private lastManualField = 'name';
  protected readonly commentId = signal('');
  protected readonly hasInput = computed(
    () => this.adding() && !!(this.url().trim() || this.pasted().trim()),
  );
  protected readonly pendingChanges = computed(
    () => this.dirty() || !!this.manual() || !!this.plan() || this.hasInput(),
  );
  protected readonly entry = signal(emptyManual());
  protected readonly log = signal<{ id: string; text: string } | null>(null);
  protected readonly confirm = canConfirm;
  protected readonly validHead = headOk;
  protected readonly sameCommit = sameCommit;
  protected readonly taskReady = (d: Delivery) =>
    linkedTaskReady({ ...d, reviewedAt: null }, this.task());
  protected readonly canReview = (d: Delivery) => canReview(d) && this.taskReady(d);
  protected readonly validTag = validTag;
  protected readonly ready = (d: Delivery) => readyForDraft(d) && linkedTaskReady(d, this.task());
  protected readonly projects = computed(() => this.todos.projectsFor(this.workspace().id));
  protected readonly tasks = computed(() => this.todos.tasksFor(this.workspace().id));
  protected readonly task = computed(() =>
    this.tasks().find((t) => t.id === this.record()?.taskId),
  );
  protected readonly guidance = computed<Guidance | null>(() => {
    const d = this.record();
    const page = this.page();
    if (!d || this.plan() || this.manual()) return null;
    if (page === 'scope') {
      const gap = scopeRequirement(d);
      if (!gap) return null;
      if (gap.kind === 'comments')
        return {
          tab: page,
          selector: 'article.pending select',
          label: 'pendingCount',
          count: gap.count,
        };
      return gap.kind === 'scope'
        ? { tab: page, selector: '[data-testid="scope-text"]', label: 'needScope' }
        : { tab: page, selector: '[data-testid="scope-criteria"]', label: 'needCriteria' };
    }
    if (!d.confirmedAt) return null; // The footer already offers a return to Scope.
    const gap = reviewRequirement(d);
    if (gap?.kind === 'scope')
      return { tab: 'scope', selector: '[data-testid="delivery-scope"]', label: 'needScope' };
    if (gap?.kind === 'result' || gap?.kind === 'steps')
      return {
        tab: 'fix',
        selector: '[data-testid="delivery-' + gap.kind + '"]',
        label: gap.kind === 'result' ? 'needResult' : 'needSteps',
      };
    if (page === 'fix') return null;
    if (!this.taskReady(d))
      return { tab: 'fix', selector: '[data-testid="delivery-task"]', label: 'checkTask' };
    if (gap?.kind === 'code')
      return { tab: 'verify', selector: '[data-testid="delivery-code"]', label: 'needCode' };
    if (gap?.kind === 'evidence') {
      const existing = d.runs.some((r) => r.era === d.era);
      return existing
        ? { tab: 'verify', selector: '[data-current-run] input[type=checkbox]', label: 'selectRun' }
        : {
            tab: 'verify',
            selector: '.task-line select, [data-testid="delivery-manual"]',
            label: 'needRun',
          };
    }
    if (gap?.run) {
      const index = d.runs.indexOf(gap.run);
      return {
        tab: 'verify',
        selector: '[data-run-index="' + index + '"] input[type=checkbox]',
        label:
          gap.kind === 'commit'
            ? 'checkCommit'
            : gap.kind === 'incomplete'
              ? 'incompleteRun'
              : 'checkRun',
      };
    }
    if (gap?.kind === 'review')
      return { tab: 'verify', selector: '[data-testid="delivery-review"]', label: 'needReview' };
    if (page === 'draft') {
      if (!d.reviewedAt || !linkedTaskReady(d, this.task()))
        return { tab: 'verify', selector: '[data-testid="delivery-sign"]', label: 'needSign' };
      if (!validTag(d))
        return { tab: 'draft', selector: '[data-testid="delivery-version"]', label: 'needVersion' };
    }
    return null;
  });
  protected readonly output = signal<'report' | 'release' | 'reply'>('report');
  protected readonly types = ['report', 'release', 'reply'] as const;
  protected readonly docs = computed(() => {
    const d = this.record();
    return d && this.ready(d) ? materials(d, this.i18n.locale() === 'zh-CN') : null;
  });
  protected readonly translated = (key: string) => this.i18n.t('delivery.' + key);

  ngOnInit() {
    void this.load();
  }
  ngOnDestroy() {
    this.disposed = true;
  }
  private focusNext(selector: string, center = false) {
    afterNextRender(
      () => {
        if (this.disposed) return;
        const target = this.hostElement.nativeElement.querySelector<HTMLElement>(selector);
        target?.focus();
        if (target && center) {
          const article = target.closest('article');
          const viewport = target.closest('main');
          const anchor =
            article && viewport && article.offsetHeight <= viewport.clientHeight ? article : target;
          anchor.scrollIntoView?.({ block: 'center' });
        }
      },
      { injector: this.injector },
    );
  }
  allowLeave() {
    if (this.busy()) return false;
    if (this.pendingChanges()) {
      this.cancelEntry.set(false);
      this.discard.set(true);
      this.focusNext('[data-testid="delivery-keep"]');
      return false;
    }
    return true;
  }
  protected keepEditing() {
    this.discard.set(false);
    this.cancelEntry.set(false);
    if (this.manual()) this.focusNext(`[data-testid="manual-${this.lastManualField}"]`);
    else if (this.plan()) this.focusNext('main input[type=number]');
    else
      this.focusNext(
        'main textarea:enabled, main input:enabled:not([type=checkbox]), main select:enabled',
      );
  }
  protected reset() {
    if (this.conflict() && !this.adding()) return void this.load(true);
    const selected = this.record()?.id ?? this.records()?.items[0]?.id;
    this.choose(this.records()?.items.find((d) => d.id === selected) ?? null);
  }
  private choose(d: Delivery | null) {
    this.record.set(d);
    this.dirty.set(false);
    this.showTab('scope', false);
    this.discard.set(false);
    this.conflict.set(false);
    this.removing.set(false);
    this.stopping.set('');
    this.adding.set(!d);
    this.output.set('report');
    this.clearEntry();
    this.commentId.set('');
    this.plan.set(null);
    this.selectedAction.set('');
    this.log.set(null);
    this.url.set(d?.source.url ?? '');
    this.pasted.set('');
    this.offline.set(!this.native);
    this.error.set('');
    this.notice.set('');
  }
  protected cancelImport() {
    if (this.allowLeave()) this.choose(this.records()?.items[0] ?? null);
  }
  protected select(id: string) {
    if (id ? id === this.record()?.id : this.adding()) return;
    if (!this.allowLeave()) return;
    this.choose(this.records()?.items.find((d) => d.id === id) ?? null);
    if (!id) this.focusNext('.add textarea, .add input[type=url]');
  }
  protected switchTab(tab: Tab) {
    if (this.busy() || this.manual() || this.plan()) return;
    this.notice.set('');
    this.error.set('');
    this.log.set(null);
    this.stopping.set('');
    this.showTab(tab);
  }
  private showTab(tab: Tab, focus = true) {
    this.page.set(tab);
    // All four steps share one scrolling element, even when changing issues.
    const main = this.hostElement.nativeElement.querySelector('main');
    if (main) main.scrollTop = 0;
    if (focus) this.focusNext('[data-testid="delivery-' + tab + '"]');
  }
  protected locateRequirement() {
    const item = this.guidance();
    if (!item || this.busy() || this.manual() || this.plan()) return;
    if (item.tab !== this.page()) this.switchTab(item.tab);
    this.focusNext(item.selector, true);
  }
  private async run(action: () => Promise<void>, fallback = 'project.storageFailed') {
    if (this.busy() || this.disposed) return;
    this.error.set('');
    this.notice.set('');
    this.busy.set(true);
    try {
      await action();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message === 'project.documentChanged') this.conflict.set(true);
      this.error.set(
        this.i18n.t(/^(project|delivery)\.[a-zA-Z]+$/.test(message) ? message : fallback),
      );
    } finally {
      this.busy.set(false);
    }
  }
  protected load(discard = false) {
    if (!discard && !this.adding() && !this.allowLeave()) return;
    return this.run(async () => {
      const stored = await this.storage.read(this.scope(), 'delivery', isDelivery);
      this.records.set(stored);
      this.conflict.set(false);
      if (this.adding() && this.hasInput()) {
        this.discard.set(false);
        return;
      }
      this.choose(stored.items.find((d) => d.id === this.record()?.id) ?? stored.items[0] ?? null);
    });
  }
  private async store(next: Delivery | null) {
    const table = this.records();
    if (!table || this.disposed) throw new Error('project.scopeChanged');
    const existing = table.items.filter((d) => d.id !== (next?.id ?? this.record()?.id));
    if (next) {
      next = { ...next, updatedAt: Date.now() };
      if (!isDelivery(next)) throw new Error('delivery.invalid');
      existing.unshift(next);
    }
    const saved = await this.storage.save(this.scope(), 'delivery', table.revision, existing);
    this.records.set(saved);
    this.record.set(next);
    this.dirty.set(false);
    this.discard.set(false);
    if (!next) this.choose(saved.items[0] ?? null);
  }
  protected remove() {
    if (!this.record() || !this.removing() || this.pendingChanges()) return;
    return this.run(() => this.store(null));
  }
  protected save() {
    if (this.manual() || this.plan() || !this.dirty()) return;
    return this.run(async () => {
      await this.store(this.current());
      this.notice.set(this.translated('saved'));
    });
  }
  private current() {
    const d = this.record();
    if (!d) throw new Error('project.scopeChanged');
    return d;
  }
  protected importIssue(refresh = false) {
    if (this.dirty() || !this.records()) return;
    return this.run(async () => {
      const offline = !refresh && this.offline();
      const input = refresh ? this.current().source.url : this.url();
      const url = issueUrl(input);
      if (!offline && !url) throw new Error('delivery.badUrl');
      const raw = offline ? JSON.parse(this.pasted()) : await invoke('read_public_issue', { url });
      const snapshot = await snapshotForImport(raw);
      const comment = issueComment(offline ? raw.url : input);
      if (!offline && snapshot.url.toLowerCase() !== url.toLowerCase())
        throw new Error('delivery.badUrl');
      const old = this.records()!.items.find((d) => d.id === snapshot.url.toLowerCase());
      const merge = old ? mergeIssue(old, snapshot, offline) : null;
      const next = merge?.record ?? newDelivery(snapshot, offline);
      await this.store(next);
      this.choose(next);
      const message = merge?.changed
        ? merge.issueChanged
          ? this.translated('issueChanged')
          : this.i18n.t('delivery.changed', { new: merge.addedOrEdited, removed: merge.removed })
        : this.translated(merge ? 'same' : 'imported');
      const found = comment && snapshot.comments.some((c) => c.id === comment);
      this.notice.set(
        comment && !found ? message + ' ' + this.translated('commentMissing') : message,
      );
      if (found) {
        this.commentId.set(comment);
        this.focusNext('[data-linked-comment] select');
      }
    }, 'delivery.invalid');
  }
  protected change<
    K extends
      | 'scope'
      | 'criteria'
      | 'change'
      | 'review'
      | 'limits'
      | 'code'
      | 'steps'
      | 'version'
      | 'channel'
      | 'released'
      | 'taskId',
  >(key: K, value: Delivery[K]) {
    const d = this.current();
    if (this.busy() || d[key] === value || (key === 'code' && (this.manual() || this.plan())))
      return;
    let next = { ...d, [key]: value };
    if (key === 'scope' || key === 'criteria') next = invalidateScope(next);
    else if (key === 'channel' || key === 'version') next.released = false;
    else if (key !== 'released' && !(key === 'code' && sameCommit(d.code, next.code)))
      next.reviewedAt = null;
    this.edit(next);
  }
  private edit(d: Delivery) {
    this.dirty.set(true);
    this.removing.set(false);
    this.record.set(d);
    this.notice.set('');
    this.error.set('');
  }
  protected decide(id: string, choice: ScopeChoice) {
    const d = this.current();
    this.edit(invalidateScope({ ...d, choices: { ...d.choices, [id]: choice } }));
  }
  protected confirmScope() {
    const d = this.current();
    if (!canConfirm(d)) return;
    return this.run(async () => {
      await this.store({ ...d, confirmedAt: Date.now() });
      this.showTab('fix');
    });
  }
  protected createTask() {
    const d = this.current();
    if (!d.confirmedAt || this.task()) return;
    return this.run(async () => {
      const projectId = this.project() || this.projects()[0]?.id;
      if (!projectId || this.todos.unavailableBoards().has(this.workspace().id))
        throw new Error('delivery.noBoard');
      const task = this.todos.createTask(this.workspace().id, {
        title: cleanExcerpt(d.scope).split('\n')[0].slice(0, 150),
        projectId,
        priority: 'medium',
        agentType: this.agent(),
        profileId: '',
        modelName: '',
        workingDirectory: '',
        description: cleanExcerpt(d.scope) + '\n\n' + d.source.url,
        acceptanceCriteria: cleanExcerpt(d.criteria),
      });
      if (!task) throw new Error('delivery.noBoard');
      this.edit({ ...d, taskId: task.id, reviewedAt: null });
      await this.todos.flush();
      await this.store(this.current());
      this.notice.set(this.translated('taskAdded'));
    }, 'delivery.noBoard');
  }
  private clearEntry() {
    this.manual.set(null);
    this.cancelEntry.set(false);
    this.lastManualField = 'name';
    this.entry.set(emptyManual());
  }
  protected openManual() {
    const { id, era, code, confirmedAt } = this.current();
    if (this.busy() || this.manual() || this.plan() || !confirmedAt || !headOk(code)) return;
    this.clearEntry();
    this.removing.set(false);
    this.manual.set({ id, era, code });
    this.error.set('');
    this.notice.set('');
    this.focusNext('[data-testid="manual-name"]');
  }
  protected closeManual(discard = false) {
    if (this.busy()) return;
    if (!discard && Object.values(this.entry()).some((s) => s.trim())) {
      this.discard.set(false);
      this.cancelEntry.set(true);
      this.focusNext('[data-testid="keep-manual"]');
      return;
    }
    this.clearEntry();
    this.discard.set(false);
    this.error.set('');
    this.focusNext('[data-testid="delivery-manual"]');
  }
  protected manualField(k: keyof ReturnType<typeof emptyManual>, v: string) {
    this.cancelEntry.set(false);
    this.discard.set(false);
    if (this.error() === this.translated('missingRun')) this.error.set('');
    this.lastManualField = k === 'system' ? 'env' : k;
    this.entry.update((e) => ({ ...e, [k]: v }));
  }
  protected addManual() {
    const entry = this.entry(),
      owner = this.manual(),
      d = this.current();
    if (!owner || this.cancelEntry() || this.busy()) return;
    if (owner.id !== d.id || owner.era !== d.era || owner.code !== d.code) {
      this.error.set(this.translated('stale'));
      return;
    }
    const invalidField = !entry.name.trim()
      ? 'name'
      : !entry.system.trim()
        ? 'env'
        : !/^-?\d{1,10}$/.test(entry.exit.trim())
          ? 'exit'
          : !entry.summary.trim()
            ? 'summary'
            : null;
    if (!d.confirmedAt || !headOk(d.code) || invalidField) {
      this.error.set(this.translated('missingRun'));
      if (invalidField) this.focusNext(`[data-testid="manual-${invalidField}"]`);
      return;
    }
    const exitCode = Number(entry.exit);
    const row: EvidenceRun = {
      kind: 'manual',
      era: d.era,
      included: true,
      id: createId(),
      name: cleanExcerpt(entry.name),
      system: cleanExcerpt(entry.system),
      version: owner.code,
      exitCode,
      state: exitCode === 0 ? 'passed' : 'failed',
      summary: cleanExcerpt(entry.summary),
      at: Date.now(),
    };
    return this.run(async () => {
      await this.store({ ...d, runs: [row, ...d.runs], reviewedAt: null });
      this.clearEntry();
      this.focusNext('[data-testid="delivery-manual"]');
    });
  }
  protected toggle(run: EvidenceRun) {
    const d = this.current();
    this.edit({
      ...d,
      runs: d.runs.map((r) => (r.id === run.id ? { ...r, included: !r.included } : r)),
      reviewedAt: null,
    });
  }

  private async host<T>(operation: string, args: Record<string, unknown>) {
    if (!this.native || this.disposed) throw new Error('delivery.hostFailed');
    return invoke<T>('project_verification', {
      operation: 'verification_' + operation,
      arguments: { workspaceId: this.workspace().id, ...args },
    });
  }
  protected readHead() {
    if (!this.native || this.busy() || this.plan() || this.manual()) return;
    return this.run(async () => {
      const info = await this.host<{ version?: Revision }>('catalog', {});
      const head = info.version?.head?.trim() ?? '';
      if (!headOk(head)) {
        this.error.set(this.translated('noHead'));
        return;
      }
      this.change('code', head);
      this.notice.set(this.translated(info.version?.dirty ? 'headDirty' : 'headLoaded'));
    }, 'delivery.hostFailed');
  }
  protected prepare() {
    if (!this.actionAvailable() || !this.current().confirmedAt) return;
    return this.run(async () => {
      const plan = await this.host<Plan>('plan', { actionId: this.selectedAction() });
      this.removing.set(false);
      this.plan.set(plan);
      this.log.set(null);
      this.focusNext('[data-testid="delivery-plan"]', true);
    }, 'delivery.hostFailed');
  }
  protected closePlan() {
    this.plan.set(null);
    this.focusNext(
      this.actionAvailable() ? '[data-testid="delivery-prepare"]' : '[data-testid="delivery-code"]',
    );
  }
  protected enqueue() {
    const d = this.current(),
      p = this.plan();
    if (!p || !this.validMinutes() || !d.confirmedAt) return;
    return this.run(async () => {
      const id = createId();
      const row: EvidenceRun = {
        id,
        kind: 'host',
        era: d.era,
        included: true,
        name: cleanExcerpt(p.actionName + ' · ' + p.command).slice(0, 1000),
        system: p.system,
        version: p.version.head ?? '',
        exitCode: null,
        state: 'unknown',
        summary: '',
        at: Date.now(),
      };
      // Reserve the receipt in the local project before a command can possibly start.
      const saved = {
        ...d,
        code: d.code || p.version.head || '',
        runs: [row, ...d.runs],
        reviewedAt: null,
      };
      await this.store(saved);
      this.plan.set(null);
      await this.host('start', {
        id,
        actionId: p.actionId,
        stamp: p.stamp,
        timeoutSeconds: this.minutes()! * 60,
      });
      await this.refreshReceipt(row);
    }, 'delivery.uncertain');
  }
  private async result(row: EvidenceRun, withLog = false): Promise<EvidenceRun> {
    const receipt = await this.host<Receipt>('read', { id: row.id, includeLog: withLog });
    const j = receipt.job;
    if (j.id !== row.id || j.workspaceId !== this.workspace().id)
      throw new Error('delivery.hostFailed');
    const same =
      headOk(row.version) &&
      [j.before, j.after, receipt.current].every(
        (v) => v?.dirty === false && sameCommit(v.head, row.version),
      ) &&
      receipt.unchanged === true;
    const state: EvidenceRun['state'] =
      j.status === 'passed' && j.exitCode === 0
        ? same
          ? 'passed'
          : 'stale'
        : j.status === 'queued'
          ? 'queued'
          : j.status === 'running' || j.status === 'stopping'
            ? 'running'
            : j.status === 'cancelled' || j.status === 'interrupted' || j.status === 'timeout'
              ? 'interrupted'
              : j.status === 'changed'
                ? 'stale'
                : 'failed';
    if (withLog) this.log.set({ id: row.id, text: receipt.log || this.translated('noLog') });
    return {
      ...row,
      state,
      exitCode: j.exitCode,
      summary: `${j.status} · ${this.translated('receipt')} ${j.id}`,
    };
  }
  private async storeReceipts(fresh: ReadonlyMap<string, EvidenceRun>) {
    const draft = this.current();
    const pending = this.dirty();
    const saved = this.records()?.items.find((item) => item.id === draft.id);
    if (!saved) throw new Error('project.scopeChanged');
    // Reading a receipt may invalidate an earlier review. Only persist host facts.
    // The inclusion flags, review text and other pending edits belong to the draft.
    const patch = (record: Delivery): Delivery => ({
      ...record,
      reviewedAt: null,
      runs: record.runs.map((row) => {
        const result = fresh.get(row.id);
        if (!result) return row;
        const { state, exitCode, summary } = result;
        return { ...row, state, exitCode, summary };
      }),
    });
    await this.store(patch(saved));
    if (pending) this.edit(patch(draft));
  }
  private async refreshReceipt(row: EvidenceRun, withLog = false) {
    const fresh = await this.result(row, withLog);
    if (fresh.state !== row.state || row.exitCode !== fresh.exitCode)
      await this.storeReceipts(new Map([[row.id, fresh]]));
  }
  protected manage(row: EvidenceRun, operation: 'read' | 'cancel' | 'acknowledge') {
    if (operation === 'cancel' && this.stopping() !== row.id) return;
    this.stopping.set('');
    this.log.set(null);
    return this.run(async () => {
      if (operation !== 'read') await this.host('manage', { id: row.id, operation });
      await this.refreshReceipt(row, operation === 'read');
      if (operation === 'read') this.focusNext('[data-testid="delivery-log"]');
      if (operation === 'acknowledge') this.notice.set(this.translated('ack'));
    }, 'delivery.hostFailed');
  }
  private async revalidate() {
    const d = this.current();
    const fresh = new Map<string, EvidenceRun>();
    for (const run of activeRuns(d).filter((r) => r.kind === 'host'))
      fresh.set(run.id, await this.result(run));
    if ([...fresh.values()].some((r) => r.state !== 'passed' || !sameCommit(r.version, d.code))) {
      await this.storeReceipts(fresh);
      throw new Error('delivery.stale');
    }
  }
  protected sign() {
    if (!this.canReview(this.current())) return;
    return this.run(async () => {
      await this.revalidate();
      if (!this.canReview(this.current())) throw new Error('delivery.verifyTask');
      await this.store({ ...this.current(), reviewedAt: Date.now() });
      this.showTab('draft');
    }, 'delivery.hostFailed');
  }
  protected export() {
    const d = this.current();
    if (!this.ready(d)) return;
    return this.run(async () => {
      await this.revalidate();
      await this.store(this.current());
      if (!this.ready(this.current())) throw new Error('delivery.verifyTask');
      const contents = this.docs()![this.output()];
      const filename = `issue-${d.source.url.split('/').pop()}-${validTag(d)}-${this.output()}.md`;
      if (await saveLocalDocument(filename, contents, 'md'))
        this.notice.set(this.translated('exported'));
    }, 'delivery.exportFailed');
  }
}
