import { writeClipboardText } from '../core/services/clipboard-text';
import { AppStateService } from '../core/services/app-state.service';
import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  ElementRef,
  Injector,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  type OnInit,
  type OnDestroy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { WORKSPACE_TOOL_TABS } from '../workbench/workspace-tools';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { AgentSession } from '../core/models/agent.models';
import type { HandoffRecord } from '../core/models/handoff';
import { createId } from '../core/models/identifiers';
import { AGENT_LABELS, type Workspace } from '../core/models/workspace.models';
import {
  ProjectRecordsService,
  projectError,
  projectScope,
  type ProjectRecords,
} from '../core/services/project-records.service';
import type { ProjectPreviewSession } from '../core/services/project-preview.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import type { DockLayout } from '../workbench/dock-layout';
import {
  agentCaption,
  cleanExcerpt,
  composeDecisions,
  handoffEvidence,
  isDecision,
  matchesTerms,
  projectPathKey,
  recipients,
  searchEvidence,
  sessionEvidence,
  sourceKey,
  terminalIdentity,
  type Decision,
  type Evidence,
  type MemoryTransfer,
  type ProjectOpen,
  type ProjectPage,
} from './project-memory';
import { captureScene, isScene, type WorkScene } from './work-scene';
import { ProjectWorkflowComponent } from './project-workflow';
import { ProjectDeliveryComponent } from './project-delivery';
import { PersonalMemoryEditorComponent } from './personal-memory-editor';
import { TodoService } from '../core/services/todo.service';
import { PROJECT_TRANSLATIONS } from './project.i18n';

registerTranslations(PROJECT_TRANSLATIONS);

@Component({
  selector: 'app-project-panel',
  imports: [
    ProjectDeliveryComponent,
    PersonalMemoryEditorComponent,
    ProjectWorkflowComponent,
    DatePipe,
    FormsModule,
    TranslatePipe,
    IconComponent,
    ModalFocusDirective,
  ],
  templateUrl: './project-panel.html',
  styleUrl: './project-panel.scss',
})
export class ProjectPanelComponent implements OnInit, OnDestroy {
  readonly workspace = input.required<Workspace>();
  readonly request = input.required<ProjectOpen>();
  readonly sessions = input<AgentSession[]>([]);
  readonly handoffs = input<HandoffRecord[]>([]);
  readonly layout = input.required<DockLayout>();
  readonly previews = input<ProjectPreviewSession[]>([]);
  readonly zoom = input(false);
  readonly scanBusy = input(false);
  readonly scanError = input<string | null>(null);
  readonly send = input.required<(transfer: MemoryTransfer) => Promise<void>>();
  readonly restore = input.required<(scene: WorkScene) => Promise<void>>();
  readonly dismissed = output<void>();
  readonly rescan = output<void>();
  readonly taskRequested = output<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly state = inject(AppStateService);
  private readonly storage = inject(ProjectRecordsService);
  private readonly i18n = inject(I18nService);
  private generation = 0;
  private disposed = false;
  protected readonly labels = AGENT_LABELS;
  protected readonly toolTabs = WORKSPACE_TOOL_TABS;
  protected readonly caption = agentCaption;
  protected readonly key = sourceKey;
  private readonly workflows = viewChild(ProjectWorkflowComponent);
  private readonly memoryEditor = viewChild(PersonalMemoryEditorComponent);
  private readonly todoBoards = inject(TodoService);
  protected readonly memoryProjects = computed(() => this.todoBoards.projectsFor(this.workspace().id));
  protected readonly lesson = signal<ProjectOpen['lesson']>(undefined);
  private readonly delivery = viewChild(ProjectDeliveryComponent);
  protected readonly pages = ['notes', 'personal', 'sources', 'scenes', 'delivery', 'workflows'] as const;
  protected readonly page = signal<ProjectPage>('notes');
  protected readonly guide = signal(false);
  protected readonly guideHints: Record<ProjectPage, string> = {
    notes: 'project.guideNotes',
    personal: 'project.guidePersonal',
    sources: 'project.guideSources',
    scenes: 'project.guideScenes',
    delivery: 'project.guideDelivery',
    workflows: 'project.guideWorkflows',
  };
  protected readonly scope = computed(() => projectScope(this.workspace()));
  protected readonly busy = signal(false);
  protected readonly issue = signal('');
  protected readonly message = signal('');
  protected readonly decisions = signal<ProjectRecords<Decision> | null>(null);
  protected readonly scenes = signal<ProjectRecords<WorkScene> | null>(null);
  protected readonly notes = computed(() => this.decisions()?.items ?? []);
  protected readonly bySource = computed(() => {
    const result = new Map<string, Decision>();
    for (const note of this.notes()) {
      if (!note.source) continue;
      const key = sourceKey(note.source);
      if (!result.has(key)) result.set(key, note);
    }
    return result;
  });
  protected readonly starters = [
    { label: 'project.rule', example: 'project.example', icon: 'shield' },
    { label: 'project.rationale', example: 'project.exampleWhy', icon: 'message' },
    { label: 'project.checklist', example: 'project.exampleCheck', icon: 'check' },
  ] as const;
  protected readonly starter = signal(0);
  protected readonly copyState = signal<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  protected readonly filter = signal('');
  protected readonly selected = signal<string[]>([]);
  protected readonly selectedOnly = signal(false);
  protected readonly visible = computed(() => {
    const notes = this.notes();
    if (this.selectedOnly()) {
      const byId = new Map(notes.map((n) => [n.id, n]));
      return this.selected()
        .map((id) => byId.get(id))
        .filter((n): n is Decision => !!n);
    }
    return notes.filter((n) =>
      matchesTerms(this.filter(), n.text, n.source?.title, n.source?.agent),
    );
  });
  protected readonly hiddenCount = computed(() => {
    if (this.selectedOnly() || !this.filter().trim()) return 0;
    const visible = new Set(this.visible().map((n) => n.id));
    return this.selected().filter((id) => !visible.has(id)).length;
  });
  protected readonly promptLimit = 6000;
  protected readonly selectionPrompt = computed(() =>
    composeDecisions(this.notes(), this.selected(), this.i18n.t('project.intro')),
  );
  protected readonly canPreview = computed(() => {
    const prompt = this.selectionPrompt();
    return !!prompt && prompt.length <= this.promptLimit;
  });
  protected readonly active = signal('');
  protected readonly current = computed(
    () => this.visible().find((n) => n.id === this.active()) ?? this.visible()[0],
  );
  protected readonly form = signal<{ base?: Decision; source?: Evidence } | null>(null);
  protected readonly discarding = signal(false);
  // Track the item being edited, not just the document revision. Reload can update
  // unrelated rows, but must never silently authorize replacing a newer decision.
  protected readonly conflict = computed(() => {
    const base = this.form()?.base;
    if (!base || !this.decisions()) return null;
    const latest = this.notes().find((n) => n.id === base.id);
    if (
      latest &&
      latest.updatedAt === base.updatedAt &&
      latest.createdAt === base.createdAt &&
      latest.text === base.text &&
      JSON.stringify(latest.source) === JSON.stringify(base.source)
    )
      return null;
    return { latest };
  });
  protected readonly text = signal('');
  protected readonly clean = computed(() => cleanExcerpt(this.text()));
  protected readonly changed = computed(() => this.text().trim() !== this.clean());
  protected readonly duplicate = computed(
    () =>
      !!this.clean() &&
      this.notes().some((n) => n.id !== this.form()?.base?.id && n.text === this.clean()),
  );
  protected readonly removal = signal('');
  protected readonly recipients = computed(() => recipients(this.workspace()));
  protected readonly target = signal('');
  protected readonly preview = signal<MemoryTransfer | null>(null);
  protected readonly targetInfo = computed(() =>
    this.recipients().find((t) => this.identity(t) === this.target()),
  );
  protected readonly sceneForm = signal(false);
  protected readonly name = signal('');
  protected readonly note = signal('');
  protected readonly edited = computed(() => {
    const form = this.form();
    if (form) return this.text() !== (form.base?.text ?? form.source?.excerpt ?? '');
    return this.sceneForm() && !!(this.name().trim() || this.note().trim());
  });
  protected readonly query = signal('');
  protected readonly sessionId = signal('');
  protected readonly handoffId = signal('');
  protected readonly searching = signal(false);
  protected readonly progress = signal(0);
  protected readonly limited = signal(false);
  protected readonly missing = signal(0);
  protected readonly sourceResult = signal<Evidence[]>([]);
  protected readonly lastQuery = signal<string | null>(null);
  protected readonly checkedSource = signal<Evidence | null>(null);
  protected readonly localSessions = computed(() =>
    this.sessions().filter(
      (s) =>
        !!s.projectPath &&
        projectPathKey(s.projectPath) === projectPathKey(this.workspace().projectPath),
    ),
  );
  protected readonly candidates = computed(() =>
    this.localSessions().filter((s) => !this.sessionId() || s.id === this.sessionId()),
  );
  protected readonly canSearchMessages = computed(
    () =>
      !this.searching() &&
      !this.handoffId() &&
      this.candidates().length > 0 &&
      !!(this.query().trim() || this.sessionId()),
  );
  protected readonly packages = computed(() =>
    this.page() === 'sources' && !this.sessionId()
      ? handoffEvidence(this.handoffs(), this.scope(), this.handoffId())
      : { items: [], unavailable: 0 },
  );
  protected readonly sources = computed(() => {
    const meta = this.handoffId()
      ? []
      : this.candidates().map((s) => sessionEvidence(s, s.summary || s.title, 'summary'));
    const local = [...this.packages().items, ...meta].filter((e) =>
      matchesTerms(this.query(), e.title, e.excerpt, e.agent),
    );
    const hits = this.lastQuery() === this.query().trim() ? this.sourceResult() : [];
    const seen = new Set<string>();
    return [...hits, ...local].filter((e) => {
      const k = sourceKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });
  protected readonly showCount = signal(35);
  protected readonly more = (n: number) => n + 35;

  ngOnInit() {
    const request = this.request();
    this.page.set(request.page);
    this.lesson.set(request.lesson);
    this.sessionId.set(request.sessionId ?? '');
    this.handoffId.set(request.handoffId ?? '');
    this.query.set((request.query ?? '').slice(0, 200));
    void this.reload();
    if (this.page() === 'sources' && (this.sessionId() || this.query())) void this.search();
  }
  ngOnDestroy() {
    this.disposed = true;
    this.generation++;
  }
  protected async reload() {
    if (this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    this.message.set('');
    this.copyState.set('idle');
    this.clearSelection();
    this.preview.set(null);
    this.removal.set('');
    const scope = this.scope();
    const [notes, scenes] = await Promise.allSettled([
      this.storage.read(scope, 'memory', isDecision),
      this.storage.read(scope, 'scenes', isScene),
    ]);
    this.decisions.set(notes.status === 'fulfilled' ? notes.value : null);
    this.scenes.set(scenes.status === 'fulfilled' ? scenes.value : null);
    const error =
      notes.status === 'rejected'
        ? notes.reason
        : scenes.status === 'rejected'
          ? scenes.reason
          : null;
    if (error) this.issue.set(projectError(error));
    this.busy.set(false);
    if (this.conflict()) this.focusNext('project-conflict');
  }
  protected focusNext(id: string) {
    afterNextRender(
      () => {
        if (this.disposed) return;
        this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus();
      },
      { injector: this.injector },
    );
  }
  protected keepDraft() {
    this.discarding.set(false);
    this.focusNext(this.form() ? 'decision-text' : 'scene-title');
  }
  protected resetAction() {
    this.guide.set(false);
    this.discarding.set(false);
    this.form.set(null);
    this.preview.set(null);
    this.removal.set('');
    this.sceneForm.set(false);
    this.message.set('');
    this.text.set('');
    this.copyState.set('idle');
    this.name.set('');
    this.note.set('');
    this.target.set('');
  }
  protected cancelEdit(discard = false) {
    if (this.busy()) return;
    if (this.edited() && !discard) {
      if (this.discarding()) this.keepDraft();
      else {
        this.discarding.set(true);
        this.focusNext('project-keep');
      }
      return;
    }
    const origin = this.form()?.base
      ? 'decision-edit'
      : this.sceneForm()
        ? 'scene-new'
        : this.page() === 'sources'
          ? 'source-query'
          : 'memory-new';
    this.resetAction();
    this.focusNext(origin);
  }
  protected dismiss() {
    if (this.guide()) {
      this.guide.set(false);
      this.focusNext('project-guide-toggle');
      return;
    }
    this.close();
  }

  protected followGuide(page: ProjectPage) {
    this.switchTo(page);
    this.focusNext(this.page() === 'sources' ? 'source-query' : 'project-' + this.page());
  }

  protected close() {
    if (
      this.memoryEditor()?.allowLeave() === false ||
      this.delivery()?.allowLeave() === false ||
      this.workflows()?.allowLeave() === false ||
      this.busy()
    )
      return;
    if (this.form() || this.sceneForm()) {
      this.cancelEdit();
      return;
    }
    if (this.removal()) {
      this.cancelRemoval();
      return;
    }
    if (this.preview()) {
      this.resetAction();
      this.focusNext('memory-review');
      return;
    }
    this.dismissed.emit();
  }
  protected switchTo(page: ProjectPage) {
    this.guide.set(false);
    if (
      page === this.page() ||
      this.memoryEditor()?.allowLeave() === false ||
      this.delivery()?.allowLeave() === false ||
      this.workflows()?.allowLeave() === false ||
      this.busy()
    )
      return;
    this.resetAction();
    this.clearScope();
    this.lesson.set(undefined);
    this.page.set(page);
    this.clearSelection();
  }
  protected edit(source?: Evidence, old?: Decision) {
    this.resetAction();
    this.starter.set(0);
    this.form.set({ base: old, source: old?.source ?? source });
    this.text.set(old?.text ?? source?.excerpt ?? '');
    this.focusNext('decision-text');
  }
  protected findEvidence() {
    this.switchTo('sources');
    this.focusNext('source-query');
  }

  protected viewDecision(note: Decision) {
    this.switchTo('notes');
    this.filterNotes('');
    this.active.set(note.id);
    this.focusNext('memory-detail');
  }

  protected editScene() {
    this.resetAction();
    this.sceneForm.set(true);
    this.focusNext('scene-title');
  }
  protected reconcile(useDraft: boolean) {
    const conflict = this.conflict();
    if (!conflict || this.busy()) return;
    const latest = conflict.latest;
    if (!useDraft) {
      if (latest) this.edit(undefined, latest);
      else this.cancelEdit(true);
      return;
    }
    // Explicitly rebasing the editor still requires a separate save with the fresh revision.
    this.form.set({ base: latest, source: latest?.source });
    this.keepDraft();
  }
  protected async persist<T>(
    kind: 'memory' | 'scenes',
    data: ProjectRecords<T>,
    items: T[],
    success: (saved: ProjectRecords<T>) => void,
  ) {
    if (this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    try {
      const saved = await this.storage.save(this.scope(), kind, data.revision, items);
      if (this.disposed) return;
      success(saved);
      this.resetAction();
      this.clearSelection();
      this.message.set(items.length < data.items.length ? 'project.removed' : 'project.saved');
      this.focusNext(kind === 'scenes' ? 'scene-new' : 'memory-new');
    } catch (e) {
      this.issue.set(projectError(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected async saveDecision() {
    const form = this.form(),
      current = this.decisions(),
      text = this.clean();
    if (
      !current ||
      !form ||
      !text ||
      this.duplicate() ||
      text.length > 1200 ||
      this.conflict() ||
      this.discarding()
    )
      return;
    const now = Date.now(),
      old = form.base;
    const item: Decision = {
      id: old?.id ?? createId(),
      text,
      source: form.source,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    await this.persist(
      'memory',
      current,
      [item, ...current.items.filter((n) => n.id !== item.id)],
      (saved) => {
        this.decisions.set(saved);
        this.page.set('notes');
        this.active.set(item.id);
        this.filter.set('');
        this.clearScope();
      },
    );
  }
  protected requestRemoval(id: string) {
    if (this.busy()) return;
    this.removal.set(id);
    this.focusNext('project-delete-cancel');
  }

  protected cancelRemoval() {
    if (this.busy() || !this.removal()) return;
    const index = this.scenes()?.items.findIndex((item) => item.id === this.removal()) ?? -1;
    this.removal.set('');
    this.focusNext(
      this.page() === 'notes'
        ? 'decision-delete'
        : index < 0
          ? 'scene-new'
          : 'scene-delete-' + index,
    );
  }

  protected remove(id: string) {
    if (id !== this.removal()) return;
    const scenes = this.scenes(),
      notes = this.decisions();
    if (this.page() === 'scenes' && scenes)
      void this.persist(
        'scenes',
        scenes,
        scenes.items.filter((s) => s.id !== id),
        (v) => this.scenes.set(v),
      );
    if (this.page() === 'notes' && notes)
      void this.persist(
        'memory',
        notes,
        notes.items.filter((s) => s.id !== id),
        (v) => this.decisions.set(v),
      );
  }
  protected filterNotes(value: string) {
    this.selectedOnly.set(false);
    this.filter.set(value);
    this.removal.set('');
  }
  protected toggleSelectedView() {
    if (!this.selected().length) return;
    this.selectedOnly.update((value) => !value);
    this.removal.set('');
  }
  protected clearSelection(restoreFocus = false) {
    this.selected.set([]);
    this.selectedOnly.set(false);
    if (restoreFocus) {
      this.removal.set('');
      this.focusNext('memory-filter');
    }
  }
  protected toggle(id: string) {
    const index = this.selectedOnly() ? this.selected().indexOf(id) : -1;
    this.selected.update((list) =>
      list.includes(id) ? list.filter((i) => i !== id) : [...list, id],
    );
    if (index >= 0) {
      // The unchecked row has just left the filtered list. Keep keyboard focus in place.
      const next = Math.min(index, this.selected().length - 1);
      if (next < 0) this.clearSelection(true);
      else {
        this.active.set(this.selected()[next]);
        this.focusNext('memory-choice-' + next);
      }
    } else this.active.set(id);
    this.message.set('');
    this.removal.set('');
  }
  protected reviewOne(id: string) {
    if (this.busy() || this.selected().length || this.current()?.id !== id) return;
    this.toggle(id);
    this.review();
  }

  protected review() {
    const data = this.decisions(),
      ids = this.selected(),
      prompt = this.selectionPrompt();
    if (!data || this.busy() || !this.canPreview()) return;
    this.target.set('');
    this.removal.set('');
    this.copyState.set('idle');
    this.guide.set(false);
    this.focusNext('memory-preview');
    this.preview.set({
      scope: this.scope(),
      revision: data.revision,
      ids: [...ids],
      target: '',
      identity: '',
      prompt,
    });
  }
  protected async copyPreview() {
    const preview = this.preview();
    if (!preview || this.busy() || this.copyState() === 'copying') return;
    this.copyState.set('copying');
    try {
      // Copy exactly what was reviewed. No source text, terminal access or automatic submission.
      await writeClipboardText(preview.prompt);
      if (this.preview() === preview) this.copyState.set('copied');
    } catch {
      if (this.preview() === preview) this.copyState.set('failed');
    }
  }

  protected async confirm() {
    const transfer = this.preview(),
      target = this.targetInfo();
    if (!target || !transfer || this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    try {
      await this.send()({ ...transfer, target: target.id, identity: this.target() });
    } catch (e) {
      this.issue.set(projectError(e));
    } finally {
      this.clearSelection();
      this.resetAction();
      this.busy.set(false);
    }
  }
  protected saveScene() {
    const data = this.scenes();
    if (!data || !this.name().trim() || this.discarding()) return;
    try {
      const scene = captureScene(
        this.workspace(),
        this.layout(),
        this.previews(),
        this.zoom(),
        this.name(),
        this.note(),
      );
      void this.persist('scenes', data, [scene, ...data.items], (v) => this.scenes.set(v));
    } catch (e) {
      this.issue.set(projectError(e));
    }
  }
  protected async openScene(scene: WorkScene) {
    if (this.busy()) return;
    this.busy.set(true);
    this.issue.set('');
    try {
      const current = await this.storage.read(this.scope(), 'scenes', isScene);
      if (this.disposed) return;
      if (current.revision !== this.scenes()?.revision) throw new Error('project.documentChanged');
      await this.restore()(scene);
    } catch (e) {
      this.issue.set(projectError(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected clearScope() {
    this.query.set('');
    this.sessionId.set('');
    this.handoffId.set('');
    this.checkedSource.set(null);
    this.invalidate();
  }
  protected invalidate() {
    this.generation++;
    if (this.issue() === 'project.invalidSearch') this.issue.set('');
    this.searching.set(false);
    this.lastQuery.set(null);
    this.progress.set(0);
    this.limited.set(false);
    this.missing.set(0);
    this.sourceResult.set([]);
    this.showCount.set(35);
  }
  protected locate(source: Evidence) {
    this.switchTo('sources');
    this.checkedSource.set(source);
    if (source.kind === 'handoff') {
      this.handoffId.set(source.id);
      return;
    }
    this.sessionId.set(source.id);
    if (source.role !== 'summary') {
      this.query.set(source.excerpt.replace(/^…/, '').slice(0, 60));
      void this.search();
    }
  }
  protected async search() {
    if (!this.canSearchMessages()) return;
    this.invalidate();
    const sessions = this.candidates(),
      query = this.query().trim(),
      generation = this.generation;
    this.searching.set(true);
    this.lastQuery.set(query);
    try {
      await searchEvidence(
        sessions,
        query,
        (ids, q) => this.storage.search(this.scope(), ids, q),
        () => generation === this.generation,
        (hits, checked, partial, missing) => {
          this.sourceResult.set(hits);
          this.progress.set(checked);
          this.limited.set(partial);
          this.missing.set(missing);
        },
      );
    } catch {
      if (this.generation === generation) this.issue.set('project.invalidSearch');
    } finally {
      if (this.generation === generation) this.searching.set(false);
    }
  }
  protected readonly identity = (t: Workspace['terminals'][number]) =>
    terminalIdentity(t, this.state.statusOccurrence(t.id)?.sequence);
  protected readonly originalPresent = computed(() => {
    const source = this.checkedSource();
    if (!source) return true;
    return this.sources().some(
      (s) =>
        s.kind === source.kind &&
        s.id === source.id &&
        s.role === source.role &&
        s.excerpt.includes(source.excerpt.replace(/^…|…$/g, '').slice(0, 180)),
    );
  });
}
