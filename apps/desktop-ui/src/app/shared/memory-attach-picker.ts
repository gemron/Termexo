import {
  Component,
  computed,
  effect,
  HostListener,
  inject,
  input,
  model,
  signal,
  untracked,
} from '@angular/core';
import '../core/i18n/personal-memory.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  composeMemoryPreface,
  memoryMethod,
  type MemoryAttachment,
} from '../core/models/personal-memory.models';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TodoService } from '../core/services/todo.service';
import { MemoryEditorDialogComponent } from './memory-editor-dialog';

@Component({
  selector: 'app-memory-attach-picker',
  imports: [TranslatePipe, MemoryEditorDialogComponent],
  template: `
    <div class="line">
      @if (failure()) {
        <span role="status">{{ 'memory.readFailed' | t }}</span>
        <button type="button" class="link" [disabled]="disabled()" (click)="refresh()">
          {{ 'common.retry' | t }}
        </button>
      } @else if (summary(); as data) {
        @if (data.text) {
          <label
            ><input
              type="checkbox"
              data-testid="attach-memory"
              [checked]="!!current()"
              [disabled]="
                disabled() ||
                remote.disconnected() ||
                remote.readOnly() ||
                method() === 'unavailable'
              "
              (change)="choose($event)"
            />
            {{ 'memory.attach' | t }}
          </label>
          <span>{{ 'memory.chars' | t: { count: data.length } }}</span>
        } @else {
          <span>{{ 'memory.empty' | t }}</span>
        }
        @if (!remote.readOnly()) {
          <button
            class="link"
            [disabled]="disabled() || remote.disconnected()"
            type="button"
            (click)="editing.set(true)"
          >
            {{ (data.text ? 'memory.write' : 'memory.fill') | t }}
          </button>
        }
      } @else {
        <span>{{ 'common.loading' | t }}</span>
      }
    </div>
    @if (changed()) {
      <p role="status" class="warn">{{ 'memory.refresh' | t }}</p>
    }
    @if (method() === 'unavailable' && summary()?.text) {
      <p>{{ 'memory.unavailable' | t }}</p>
    }
    @if (current() && summary(); as data) {
      <div class="preview">
        <p>
          <strong
            >{{ data.personal ? 'ME.md' : '' }}{{ data.personal && data.currentProject ? ' + ' : ''
            }}{{ data.currentProject ? ('memory.project' | t) : '' }}</strong
          >
          · {{ 'memory.' + method() | t }}
        </p>
        @if (data.overLimit) {
          <p class="warn">{{ 'memory.long' | t }}</p>
        }
        @if (data.sensitive) {
          <p class="warn" role="alert">{{ 'memory.sensitive' | t }}</p>
        }
        @if (data.overdue) {
          <p class="warn">{{ 'memory.due' | t }}</p>
        }
        <pre tabindex="0">{{ data.text }}</pre>
      </div>
    }
    @defer (when editing()) {
      @if (editing()) {
        <app-memory-editor-dialog
          [projects]="projects()"
          (closed)="editing.set(false); refresh()"
        />
      }
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        color: var(--text-secondary);
        font-size: var(--ui-text-11);
        line-height: 1.55;
        overflow-wrap: anywhere;
      }
      .line,
      label {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px 9px;
      }
      .line {
        min-height: 28px;
      }
      label {
        cursor: pointer;
        color: var(--text);
        font-size: var(--ui-text-12);
      }
      input {
        margin: 0;
        accent-color: var(--accent);
        width: 14px;
        height: 14px;
      }
      .link {
        border: none;
        background: transparent;
        color: var(--accent);
        cursor: pointer;
        padding: 4px 0;
        font-size: inherit;
      }
      .link:hover {
        text-decoration: underline;
      }
      .link:disabled {
        opacity: 0.55;
        cursor: default;
      }
      p {
        margin: 2px 0;
      }
      .warn {
        color: var(--color-warning);
      }
      .preview {
        margin-top: 5px;
      }
      pre {
        margin: 5px 0 0;
        padding: 10px 12px;
        max-height: min(150px, 22dvh);
        overflow: auto;
        border: 1px solid var(--border);
        border-radius: 7px;
        background: var(--surface-inset);
        color: var(--text);
        font: var(--ui-text-12)/1.6 var(--mono);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        user-select: text;
      }
      @media (max-width: 640px) {
        label,
        .link {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class MemoryAttachPickerComponent {
  readonly projectId = input<string>();
  readonly workspaceId = input<string>();
  readonly agent = input<string | null>();
  readonly hasTask = input(false);
  readonly reuse = input(false);
  readonly disabled = input(false);
  readonly attachment = model<MemoryAttachment | null>(null);
  private readonly memory = inject(PersonalMemoryService);
  private readonly todos = inject(TodoService);
  protected readonly remote = inject(RemoteConnectionService);
  protected readonly method = computed(() =>
    memoryMethod(this.agent() ?? undefined, this.hasTask(), this.reuse()),
  );
  protected readonly projects = computed(() =>
    this.todos.projectsFor(this.workspaceId() ?? '').filter((p) => p.id === this.projectId()),
  );
  protected readonly editing = signal(false);
  protected readonly changed = signal(false);
  protected readonly failure = signal(false);
  protected readonly summary = signal<ReturnType<typeof composeMemoryPreface> | null>(null);
  private readonly scope = computed(() => JSON.stringify([this.workspaceId(), this.projectId()]));
  private readonly loaded = signal('');
  private sequence = 0;
  readonly current = computed(() => {
    const choice = this.attachment();
    return this.loaded() === this.scope() &&
      choice?.projectId === this.projectId() &&
      choice?.text &&
      choice.text === this.summary()?.text &&
      this.method() !== 'unavailable'
      ? choice
      : null;
  });

  constructor() {
    effect(() => {
      const scope = this.scope();
      const unsupported = this.method() === 'unavailable';
      this.memory.changed();
      this.remote.disconnected();
      untracked(() => {
        if (scope !== this.loaded()) {
          this.summary.set(null);
          this.editing.set(false);
          this.changed.set(false);
        }
        const choice = this.attachment();
        if (
          choice &&
          (unsupported ||
            choice.projectId !== this.projectId() ||
            (!!this.loaded() && this.loaded() !== scope))
        )
          this.attachment.set(null);
        void this.refresh();
      });
    });
  }

  @HostListener('window:focus')
  protected async refresh(): Promise<void> {
    const scope = this.scope();
    const ticket = ++this.sequence;
    if (this.remote.disconnected()) {
      if (this.attachment()) this.attachment.set(null);
      this.failure.set(true);
      return;
    }
    this.failure.set(false);
    try {
      const data = await this.memory.read(this.projectId());
      if (scope !== this.scope() || ticket !== this.sequence) return;
      const summary = composeMemoryPreface(data.me, this.projectId() ? data.project : null);
      this.loaded.set(scope);
      this.summary.set(summary);
      if (this.attachment() && !this.current()) {
        this.attachment.set(null);
        this.changed.set(true);
      }
    } catch {
      if (scope !== this.scope() || ticket !== this.sequence) return;
      this.failure.set(true);
      this.summary.set(null);
      if (this.attachment()) this.attachment.set(null);
    }
  }

  protected choose(event: Event): void {
    if (this.disabled() || this.method() === 'unavailable' || this.loaded() !== this.scope())
      return;
    const text = this.summary()?.text;
    this.attachment.set(
      (event.target as HTMLInputElement).checked && text
        ? { projectId: this.projectId(), text }
        : null,
    );
    this.changed.set(false);
  }
}
