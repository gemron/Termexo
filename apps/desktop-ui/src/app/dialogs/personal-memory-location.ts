import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import '../core/i18n/personal-memory.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { MemoryLocation } from '../core/models/personal-memory.models';
import { DirectoryPickerService } from '../core/services/directory-picker.service';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';

@Component({
  selector: 'app-personal-memory-location',
  imports: [FormsModule, TranslatePipe],
  template: `
    <h3>{{ 'memory.directory' | t }}</h3>
    @if (location(); as current) {
      <code>{{ current.directory }}</code>
      @if (current.insideGitRepo) {
        <p class="warning">{{ 'memory.git' | t }}</p>
      }
      @if (editing()) {
        <div class="buttons">
          <input
            type="text"
            class="input input-sm"
            [attr.aria-label]="'memory.directory' | t"
            [disabled]="busy()"
            [ngModel]="target()"
            (ngModelChange)="update($event)"
            (blur)="check()"
          />
          @if (memory.mode === 'desktop') {
            <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="pick()">
              {{ 'common.selectDirectory' | t }}
            </button>
          }
        </div>
        <div class="modes">
          @for (choice of choices; track choice) {
            <label [class.active]="mode() === choice">
              <input
                type="radio"
                name="memory-mode"
                [value]="choice"
                [ngModel]="mode()"
                [disabled]="busy()"
                (ngModelChange)="mode.set(choice)"
              />
              <span
                ><b>{{ 'memory.' + choice | t }}</b
                >{{ 'memory.' + choice + 'Hint' | t }}</span
              >
            </label>
          }
        </div>
        @if (destination()?.insideGitRepo) {
          <p class="warning" role="alert">{{ 'memory.git' | t }}</p>
        }
        <div class="buttons">
          <button
            type="button"
            class="btn btn-sm"
            [disabled]="busy()"
            (click)="editing.set(false); issue.set('')"
          >
            {{ 'common.cancel' | t }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            (click)="apply()"
            [disabled]="
              busy() ||
              remote.disconnected() ||
              !mode() ||
              !target().trim() ||
              current.directory === target().trim()
            "
          >
            {{ (busy() ? 'common.loading' : 'memory.apply') | t }}
          </button>
        </div>
      } @else if (!remote.readOnly() && memory.mode !== 'preview') {
        <div class="buttons">
          <button type="button" class="btn btn-sm" (click)="begin(current.directory)">
            {{ 'memory.change' | t }}
          </button>
          @if (current.directory !== current.defaultDirectory) {
            <button type="button" class="btn btn-sm" (click)="begin(current.defaultDirectory)">
              {{ 'memory.default' | t }}
            </button>
          }
          @if (memory.mode === 'desktop') {
            <button type="button" class="btn btn-sm btn-ghost" (click)="open()">
              {{ 'common.openInExplorer' | t }}
            </button>
          }
        </div>
      }
      @if (memory.mode === 'preview') {
        <p>{{ 'memory.previewOnly' | t }}</p>
      }
      @if (done()) {
        <p role="status" [class.warning]="current.cleanupPending">
          {{ (current.cleanupPending ? 'memory.cleanup' : 'memory.changed') | t }}
        </p>
      }
    }
    @if (issue()) {
      <p role="alert">
        {{ issue() | t }}
        @if (!location()) {
          <button type="button" class="btn btn-sm" (click)="load()">
            {{ 'common.retry' | t }}
          </button>
        }
      </p>
    } @else if (!location()) {
      <p>{{ 'common.loading' | t }}</p>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 10px;
        min-width: 0;
        color: var(--text);
        font-size: var(--ui-text-12);
      }
      h3,
      b {
        display: block;
        margin: 0;
        font-size: var(--ui-text-12);
        font-weight: 600;
        color: var(--text);
      }
      code {
        padding: 10px 12px;
        background: var(--surface-inset);
        border-radius: var(--radius-field);
        overflow-wrap: anywhere;
        user-select: text;
        font-family: var(--mono);
      }
      .modes {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
        gap: 8px;
      }
      label {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        cursor: pointer;
        padding: 10px;
        border: 1px solid var(--border);
        border-radius: 8px;
      }
      label.active {
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 6%, transparent);
      }
      span,
      p {
        color: var(--text-secondary);
        line-height: 1.6;
        margin: 0;
        overflow-wrap: anywhere;
      }
      .buttons {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      input[type='text'] {
        flex: 1;
        min-width: min(100%, 180px);
      }
      input[type='radio'] {
        accent-color: var(--accent);
        margin-top: 3px;
      }
      .warning {
        color: var(--color-warning);
      }
      [role='alert']:not(.warning) {
        color: var(--color-error);
      }
      @media (max-width: 640px) {
        input[type='text'],
        button {
          min-height: 44px;
        }
      }
    `,
  ],
})
export class PersonalMemoryLocationComponent implements OnInit {
  protected readonly memory = inject(PersonalMemoryService);
  protected readonly remote = inject(RemoteConnectionService);
  private readonly directories = inject(DirectoryPickerService);
  protected readonly choices = ['move', 'switch'] as const;
  protected readonly mode = signal<'move' | 'switch' | null>(null);
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly done = signal(false);
  protected readonly target = signal('');
  protected readonly location = signal<MemoryLocation | null>(null);
  protected readonly destination = signal<MemoryLocation | null>(null);
  protected readonly issue = signal('');

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.issue.set('');
    try {
      this.location.set(await this.memory.inspect());
    } catch (error) {
      this.issue.set(String(error));
    }
  }

  protected begin(directory: string): void {
    this.mode.set(null);
    this.editing.set(true);
    this.done.set(false);
    this.update(directory);
    void this.check();
  }

  protected update(directory: string): void {
    this.target.set(directory);
    this.issue.set('');
    this.destination.set(null);
  }

  protected async pick(): Promise<void> {
    try {
      const path = await this.directories.select(this.target());
      if (path) {
        this.update(path);
        await this.check();
      }
    } catch (error) {
      this.issue.set(String(error));
    }
  }

  protected async open(): Promise<void> {
    try {
      await this.memory.open();
    } catch (error) {
      this.issue.set(String(error));
    }
  }

  protected async check(): Promise<MemoryLocation | undefined> {
    const target = this.target().trim();
    if (!target) return;
    try {
      const result = await this.memory.inspect(target);
      if (target !== this.target().trim()) return;
      this.destination.set(result);
      this.issue.set('');
      return result;
    } catch (error) {
      if (target === this.target().trim()) this.issue.set(String(error));
      return;
    }
  }

  protected async apply(): Promise<void> {
    const mode = this.mode();
    const current = this.location();
    if (!current || !mode || this.busy() || this.remote.readOnly() || this.remote.disconnected())
      return;
    this.busy.set(true);
    try {
      const reminded = this.destination()?.insideGitRepo;
      const next = await this.check();
      if (!next || current.directory === next.directory || (next.insideGitRepo && !reminded))
        return;
      this.location.set(await this.memory.change(next.directory, mode, current.directory));
      this.editing.set(false);
      this.done.set(true);
    } catch (error) {
      this.issue.set(String(error));
    } finally {
      this.busy.set(false);
    }
  }
}
