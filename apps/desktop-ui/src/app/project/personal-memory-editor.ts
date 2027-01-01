import {
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import '../core/i18n/personal-memory.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  composeMemoryPreface,
  lessonFor,
  localDay,
  type MemoryDocument,
  type MemoryReading,
  type MemorySave,
} from '../core/models/personal-memory.models';
import type { TodoProject, TodoTask } from '../core/models/todo.models';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { renderMarkdown } from '../preview/markdown-preview';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-personal-memory-editor',
  imports: [FormsModule, TranslatePipe, IconComponent],
  templateUrl: './personal-memory-editor.html',
  styleUrl: './personal-memory-editor.scss',
})
export class PersonalMemoryEditorComponent implements OnInit, OnDestroy {
  readonly projects = input<readonly TodoProject[]>([]);
  readonly initialProject = input<string>();
  readonly lesson = input<TodoTask>();
  private readonly i18n = inject(I18nService);
  protected readonly memory = inject(PersonalMemoryService);
  protected readonly remote = inject(RemoteConnectionService);
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');
  private readonly comparison = viewChild<ElementRef<HTMLElement>>('comparison');
  private readonly rendered = viewChild<ElementRef<HTMLElement>>('rendered');
  protected readonly reading = signal<MemoryReading | null>(null);
  protected readonly projectId = signal<string | undefined>(undefined);
  protected readonly projectView = signal(false);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly preview = signal(false);
  protected readonly saved = signal(false);
  protected readonly issue = signal('');
  protected readonly text = signal('');
  protected readonly markdown = computed(() => renderMarkdown(this.text()));
  protected readonly conflict = signal<Extract<MemorySave, { kind: 'conflict' }> | null>(null);
  protected readonly doc = computed(() =>
    this.projectView() ? this.reading()?.project : this.reading()?.me,
  );
  protected readonly dirty = computed(() => !!this.doc() && this.text() !== this.doc()?.content);
  protected readonly due = computed(() => (this.doc()?.reviewOn ?? '9999-12-31') <= localDay());
  protected readonly summary = computed(() =>
    composeMemoryPreface({ ...this.doc()!, content: this.text() }),
  );
  protected readonly template = computed(
    () =>
      '# ' +
      this.i18n.t('memory.title') +
      '\n\n' +
      ['conclusion', 'exception', 'check']
        .map((key) => '- ' + this.i18n.t('memory.' + key) + ' ')
        .join('\n'),
  );
  protected readonly editable = computed(() => !this.remote.readOnly() && !this.saving());
  private currentRead = 0;
  private lessonPending = false;

  ngOnInit(): void {
    const id = this.lesson()?.projectId ?? this.initialProject();
    this.projectId.set(id ?? this.projects()[0]?.id);
    this.projectView.set(!!id);
    this.lessonPending = !!this.lesson();
    void this.refresh();
  }

  ngOnDestroy(): void {
    this.currentRead++;
  }

  allowLeave(): boolean {
    return !this.saving() && (!this.dirty() || window.confirm(this.i18n.t('memory.discard')));
  }

  protected select(projectView: boolean, projectId = this.projectId()): void {
    if (
      (projectView === this.projectView() && projectId === this.projectId()) ||
      !this.allowLeave()
    )
      return;
    this.projectId.set(projectId);
    this.projectView.set(projectView);
    this.reading.set(null);
    this.conflict.set(null);
    this.lessonPending = false;
    this.preview.set(false);
    this.saved.set(false);
    this.text.set('');
    void this.refresh();
  }

  @HostListener('window:focus')
  protected async refresh(): Promise<void> {
    if (this.saving() || this.remote.disconnected()) return;
    const ticket = ++this.currentRead;
    this.loading.set(true);
    this.issue.set('');
    try {
      const reading = await this.memory.read(
        this.projectView() ? this.projectId() : undefined,
        true,
      );
      if (ticket !== this.currentRead) return;
      const doc = this.projectView() ? reading.project : reading.me;
      if (!doc) throw new Error('memory.readFailed');
      if (this.dirty()) {
        if (this.reading()?.directory !== reading.directory) this.issue.set('memory.rootChanged');
        else if (this.doc()?.sha256 !== doc.sha256) this.compare(doc);
        else this.conflict.set(null);
        return;
      }
      if (this.doc()?.sha256 !== doc.sha256) this.saved.set(false);
      this.reading.set(reading);
      this.conflict.set(null);
      this.text.set(doc.content);
      const task = this.lesson();
      if (this.lessonPending && task && this.editable() && task.projectId === this.projectId()) {
        this.lessonPending = false;
        const lesson = lessonFor(task, (key) => this.i18n.t(key), doc.content);
        if (lesson) this.insert(lesson.text, lesson.caret);
      }
    } catch (error) {
      if (ticket === this.currentRead)
        this.issue.set(String(error instanceof Error ? error.message : error));
    } finally {
      if (ticket === this.currentRead) this.loading.set(false);
    }
  }

  private compare(doc: MemoryDocument): void {
    if (this.conflict()?.diskHash === doc.sha256) return;
    this.conflict.set({
      kind: 'conflict',
      diskContent: doc.content,
      diskHash: doc.sha256,
      diskMtimeMs: doc.mtimeMs,
    });
    this.focusAfterChange();
  }

  private focusAfterChange(): void {
    requestAnimationFrame(() => {
      const target = this.comparison() ?? this.field() ?? this.rendered();
      if (target?.nativeElement.isConnected) target.nativeElement.focus();
    });
  }

  protected continueEditing(): void {
    // Retain the old base hash. A later Save must still compare against disk.
    this.conflict.set(null);
    this.preview.set(false);
    this.focusAfterChange();
  }

  protected insert(value = this.template(), caret = 2): void {
    this.text.set(value);
    this.preview.set(false);
    this.saved.set(false);
    requestAnimationFrame(() => {
      const field = this.field()?.nativeElement;
      if (!field?.isConnected) return;
      field.focus();
      field.setSelectionRange(caret, caret);
      field.scrollTop = caret === 2 ? 0 : field.scrollHeight;
    });
  }

  protected async reloadDisk(): Promise<void> {
    const original = this.doc();
    if (!original || !this.conflict()) return;
    const mine = this.text();
    this.text.set(original.content);
    await this.refresh();
    if (this.issue()) this.text.set(mine);
    this.focusAfterChange();
  }

  protected async save(overwrite = false): Promise<void> {
    const doc = this.doc();
    const reading = this.reading();
    const conflict = this.conflict();
    if (
      !doc ||
      !reading ||
      !!conflict !== overwrite ||
      !this.dirty() ||
      this.loading() ||
      !this.editable() ||
      this.remote.disconnected()
    )
      return;
    this.saving.set(true);
    this.issue.set('');
    try {
      const outcome = await this.memory.save(
        this.projectView() ? this.projectId() : undefined,
        this.text(),
        conflict ? conflict.diskHash : doc.sha256,
        reading.directory,
      );
      if (outcome.kind === 'conflict') {
        this.conflict.set(outcome);
        this.focusAfterChange();
        return;
      }
      this.conflict.set(null);
      this.reading.set({ ...reading, [this.projectView() ? 'project' : 'me']: outcome.document });
      this.text.set(outcome.document.content);
      this.saved.set(true);
      if (overwrite) this.focusAfterChange();
    } catch (error) {
      this.issue.set(String(error instanceof Error ? error.message : error));
    } finally {
      this.saving.set(false);
    }
  }

  protected async open(): Promise<void> {
    try {
      await this.memory.open();
    } catch (error) {
      this.issue.set(String(error));
    }
  }
}
