import { Component, computed, DestroyRef, effect, ElementRef, HostListener, inject, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { I18nService } from '../core/i18n/i18n.service';
import { normalizedActionDirectory } from '../core/models/common-action';
import { DirectoryPickerService } from '../core/services/directory-picker.service';
import { GitService } from '../core/services/git.service';
import { IconComponent } from '../shared/icon/icon';

const RECENT_LIMIT = 10;
const storageKey = (workspace: string) => 'termexo.git.recent.v1.' + workspace;

function readRecent(workspace: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(workspace)) ?? '[]');
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()).slice(0, RECENT_LIMIT)
      : [];
  } catch {
    return [];
  }
}

@Component({
  selector: 'app-git-directory',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './git-directory.html',
  styleUrl: './git-directory.scss',
})
export class GitDirectoryComponent {
  readonly workspaceId = input.required<string>();
  readonly projectPath = input('');
  readonly sessionPath = input('');
  readonly root = input('');
  readonly directory = input<string | null>(null);
  readonly enabled = input(false);

  private readonly git = inject(GitService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly picker = inject(DirectoryPickerService);
  private readonly i18n = inject(I18nService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly firstEntry = viewChild<ElementRef<HTMLButtonElement>>('firstEntry');
  protected readonly expanded = signal(false);
  protected readonly choosing = signal(false);
  protected readonly error = signal('');
  protected readonly recent = linkedSignal(() => readRecent(this.workspaceId()));
  protected readonly path = computed(() => this.root() || this.directory() || this.sessionPath() || this.projectPath());

  constructor() {
    effect(() => {
      this.workspaceId();
      this.expanded.set(false);
      this.error.set('');
    });
    effect(() => {
      const root = this.root();
      if (!this.enabled() || !root || !this.directory()) return;
      // Only record a successfully resolved repository, once per visit. Removing its record
      // while it is open must not re-add it on the next identical background refresh.
      const key = normalizedActionDirectory(root);
      this.workspaceId();
      const recent = untracked(this.recent);
      this.saveRecent([root, ...recent.filter((path) => normalizedActionDirectory(path) !== key)].slice(0, RECENT_LIMIT));
    });
  }

  protected shortName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  }

  protected showLocations(event: Event): void {
    event.preventDefault();
    this.expanded.set(true);
    requestAnimationFrame(() => this.firstEntry()?.nativeElement.focus());
  }

  async choose(): Promise<void> {
    if (!this.enabled() || this.choosing()) return;
    const workspace = this.workspaceId();
    this.choosing.set(true);
    this.error.set('');
    this.expanded.set(false);
    try {
      const path = await this.picker.select(this.path(), this.i18n.t('git.ui.chooseDirectory'));
      if (path && workspace === this.workspaceId() && !this.destroyRef.destroyed) this.open(path);
    } catch (error) {
      if (workspace === this.workspaceId()) {
        this.error.set(error instanceof Error ? error.message : String(error));
        this.expanded.set(true);
      }
    } finally {
      this.choosing.set(false);
    }
  }

  open(path: string | null): void {
    if (!this.enabled()) return;
    this.error.set('');
    this.git.selectDirectory(this.workspaceId(), path);
    this.close();
  }

  protected forget(path: string): void {
    this.saveRecent(this.recent().filter((entry) => entry !== path));
  }

  private saveRecent(entries: string[]): void {
    this.recent.set(entries);
    try {
      localStorage.setItem(storageKey(this.workspaceId()), JSON.stringify(entries));
    } catch {
      // The picker remains usable when storage is unavailable.
    }
  }

  protected close(): void {
    this.expanded.set(false);
    this.trigger()?.nativeElement.focus();
  }

  @HostListener('document:pointerdown', ['$event'])
  @HostListener('document:focusin', ['$event'])
  protected outside(event: Event): void {
    if (this.expanded() && !this.host.nativeElement.contains(event.target as Node)) this.expanded.set(false);
  }
}
