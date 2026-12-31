import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { invoke } from '../core/services/backend-bridge';
import { writeClipboardText } from '../core/services/clipboard-text';
import {
  ProjectPreviewService,
  type ProjectDirectory,
} from '../core/services/project-preview.service';
import { hasBackend } from '../core/services/tauri-runtime';
import { FileActionsComponent, fileMenu, type FileMenu } from '../preview/file-actions';
import type { FileInsertion, ReferenceTarget } from '../preview/file-reference';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';
import { PaneResizerComponent } from '../shared/pane-resizer';
import { fileRow } from './project-file-entry';

type Row = ReturnType<typeof fileRow>;
interface Branch {
  rows?: Row[];
  truncated?: boolean;
  loading?: boolean;
  error?: string;
}

const SEARCH_DELAY_MS = 240;
const SEARCH_MODES = ['fuzzy', 'word', 'regex'] as const;
type SearchMode = (typeof SEARCH_MODES)[number] | 'contains';
const COPIED_MS = 1500;

function entries(directory: ProjectDirectory): Branch {
  return {
    rows: directory.entries.map((entry) => fileRow(entry, directory.path)),
    truncated: directory.truncated,
  };
}

@Component({
  selector: 'app-project-files',
  imports: [
    AnchoredMenuDirective,
    FileActionsComponent,
    IconComponent,
    NgTemplateOutlet,
    PaneResizerComponent,
    TranslatePipe,
  ],
  templateUrl: './project-files.html',
  styleUrl: './project-files.scss',
  host: { '[class.docked]': 'docked()', '[class.right]': 'dockedRight()' },
})
export class ProjectFilesComponent {
  readonly workspaceId = input.required<string>();
  readonly projectPath = input.required<string>();
  readonly target = input<ReferenceTarget | null>(null);
  readonly insertRequested = output<FileInsertion>();
  protected readonly menu = signal<FileMenu | null>(null);
  readonly anchor = input.required<HTMLButtonElement>();
  readonly floating = input(false);
  protected readonly floatingWidth = signal(352);
  protected readonly floatingEdge = computed(() =>
    this.floating() && this.anchor().getBoundingClientRect().left > window.innerWidth / 2 ? 'left' : 'right',
  );
  readonly docked = input(false);
  readonly dockedRight = input(false);
  readonly dockTitle = input('');
  readonly canDockRight = input(false);
  readonly pinRightRequested = output<void>();
  readonly canDock = input(false);
  readonly pinChanged = output<boolean>();
  readonly dismissed = output<void>();
  readonly closed = output<void>();
  private readonly i18n = inject(I18nService);
  private readonly preview = inject(ProjectPreviewService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly tree = viewChild<ElementRef<HTMLElement>>('tree');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  protected readonly visible = computed(() => this.docked() || this.floating());
  protected readonly connected = computed(() => this.visible() && hasBackend());
  protected readonly branches = signal(new Map<string, Branch>());
  protected readonly message = signal('');
  protected readonly selected = computed(() => this.preview.file()?.path);
  protected readonly copied = signal('');
  protected readonly filter = signal('');
  protected readonly query = computed(() => this.filter().trim());
  protected readonly searchModes = SEARCH_MODES;
  protected readonly optionsOpen = signal(false);
  protected readonly mode = signal<SearchMode>('contains');
  protected readonly exclude = signal('');
  protected readonly options = computed(() => {
    const mode = this.mode();
    const exclude = this.exclude().trim();
    return mode === 'contains' && !exclude ? undefined : { mode, exclude };
  });
  protected readonly matches = signal<Branch | null>(null);
  protected readonly refreshing = signal(false);
  protected readonly focused = signal('');
  protected readonly first = computed(
    () => (this.query() ? this.matches() : this.branches().get(''))?.rows?.[0]?.path,
  );
  private copyTimer?: number;
  private epoch = 0;
  private revealId = 0;

  constructor() {
    effect(() => {
      this.workspaceId();
      this.projectPath();
      untracked(() => this.reset());
    });
    effect(() => {
      const workspaceId = this.workspaceId();
      this.projectPath();
      if (!this.visible()) {
        untracked(() => this.filterBy(''));
        return;
      }
      const request = this.preview.revealInTree();
      const connected = this.connected();
      untracked(() => {
        if (request?.workspaceId === workspaceId) {
          this.preview.revealInTree.set(null);
          if (connected) void this.reveal(request.path);
        } else if (connected && !this.branches().has('')) {
          void this.load('');
        }
      });
    });
    effect((onCleanup) => {
      const query = this.query();
      const id = this.workspaceId();
      this.projectPath();
      if (!query || !this.connected()) {
        this.matches.set(null);
        return;
      }
      const options = this.options();
      this.focused.set('');
      this.menu.set(null);
      this.matches.set({ loading: true });
      const timer = window.setTimeout(() => void this.findFiles(id, query, options), SEARCH_DELAY_MS);
      onCleanup(() => window.clearTimeout(timer));
    });
    this.destroyRef.onDestroy(() => {
      ++this.epoch;
      window.clearTimeout(this.copyTimer);
    });
  }

  private reset(): void {
    ++this.epoch;
    this.menu.set(null);
    this.branches.set(new Map());
    this.filter.set('');
    this.mode.set('contains');
    this.exclude.set('');
    this.optionsOpen.set(false);
    this.focused.set('');
    this.matches.set(null);
    this.message.set('');
    this.copied.set('');
    this.refreshing.set(false);
  }

  protected close(): void {
    this.anchor().focus({ preventScroll: true });
    this.closed.emit();
  }

  protected collapseAll(): void {
    ++this.revealId;
    this.focused.set('');
    const root = this.branches().get('');
    this.branches.set(root ? new Map([['', root]]) : new Map());
  }

  protected toggle(path: string): void {
    ++this.revealId;
    this.focused.set(path);
    if (!this.branches().has(path)) {
      void this.load(path);
      return;
    }
    const next = new Map(this.branches());
    next.delete(path);
    for (const key of next.keys()) {
      if (key.startsWith(path + '/') || key.startsWith(path + '\\')) next.delete(key);
    }
    this.branches.set(next);
  }

  protected async load(path: string): Promise<Branch | undefined> {
    const request: Branch = { ...this.branches().get(path), loading: true, error: undefined };
    this.message.set('');
    this.branches.update((branches) => new Map(branches).set(path, request));
    let result: Branch;
    try {
      result = entries(
        await invoke<ProjectDirectory>('list_project_directory', {
          workspaceId: this.workspaceId(),
          path: path || undefined,
        }),
      );
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    if (this.branches().get(path) !== request || this.destroyRef.destroyed) return;
    this.branches.update((branches) => new Map(branches).set(path, result));
    return result;
  }

  /** Refresh only folders that were expanded, keeping the old rows during each read. */
  protected async refresh(): Promise<void> {
    if (this.query()) return this.findFiles(this.workspaceId(), this.query());
    if (this.refreshing()) return;
    const epoch = this.epoch;
    this.refreshing.set(true);
    const pending = [''];
    const old = new Map(this.branches());
    for (const path of pending) {
      if (epoch !== this.epoch) return;
      if (path && !this.branches().has(path)) continue;
      const branch = await this.load(path);
      old.delete(path);
      for (const row of branch?.rows ?? []) {
        if (row.directory && old.has(row.path)) pending.push(row.path);
      }
    }
    if (epoch !== this.epoch) return;
    // Forget deleted folders, but keep anything the user expanded during this refresh.
    const next = new Map(this.branches());
    for (const [path, previous] of old) if (next.get(path) === previous) next.delete(path);
    this.branches.set(next);
    this.refreshing.set(false);
    if (
      ![...next.values()].some((branch) => branch.rows?.some((row) => row.path === this.focused()))
    ) {
      this.focused.set('');
    }
  }

  protected async findFiles(workspaceId: string, query: string, options = this.options()): Promise<void> {
    const request: Branch = { loading: true };
    this.matches.set(request);
    let result: Branch;
    try {
      result = entries(
        await invoke<ProjectDirectory>('search_project_files', {
          workspaceId, query, ...(options ? { options } : {}),
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { error: message === 'invalid search regex' ? this.i18n.t('files.badRegex')
        : message === 'invalid search exclusion' ? this.i18n.t('files.badExclude') : message };
    }
    if (this.matches() === request && !this.destroyRef.destroyed) this.matches.set(result);
  }

  protected filterBy(value: string): void {
    ++this.revealId;
    this.menu.set(null);
    this.focused.set('');
    this.message.set('');
    this.filter.set(value);
  }

  protected clearSearch(): void {
    this.filterBy('');
    this.search()?.nativeElement.focus();
  }

  protected async reveal(path: string): Promise<void> {
    this.filterBy('');
    const epoch = this.epoch;
    const revealId = this.revealId;
    const currentRequest = () => epoch === this.epoch && revealId === this.revealId;
    let folder = '';
    while (currentRequest()) {
      const branch = this.branches().get(folder);
      // When an agent has just created a file, its parent may already be cached.
      const onPath = (row: Row) =>
        row.path === path ||
        (row.directory && (path.startsWith(row.path + '/') || path.startsWith(row.path + '\\')));
      let next = branch?.rows?.find(onPath);
      if (!next) {
        const loaded = await this.load(folder);
        if (!loaded?.rows || !currentRequest()) return;
        next = loaded.rows.find(onPath);
      }
      if (!next) {
        this.message.set(this.i18n.t('files.missing'));
        return;
      }
      if (next.path === path) {
        requestAnimationFrame(() => {
          if (!currentRequest()) return;
          const entry = this.items().find((element) => element.title === path);
          entry?.focus({ preventScroll: true });
          entry?.scrollIntoView?.({ block: 'nearest' });
        });
        return;
      }
      folder = next.path;
    }
  }

  protected async open(path: string, newTab = false): Promise<void> {
    ++this.revealId;
    this.message.set('');
    const id = this.workspaceId();
    const opening = this.preview.openFromTree(id, path, newTab);
    if (this.floating()) this.dismissed.emit();
    await opening.catch((error) => {
      if (this.workspaceId() === id) this.message.set(String(error));
    });
  }

  protected showActions(event: MouseEvent, row: Row): void {
    this.menu.set(fileMenu(event, { path: row.path, directory: row.directory }, this.target()));
  }

  protected async copy(path: string, value = path): Promise<void> {
    const epoch = this.epoch;
    try {
      await writeClipboardText(value);
      if (epoch !== this.epoch) return;
      this.message.set('');
      this.copied.set(path);
      window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => this.copied.set(''), COPIED_MS);
    } catch (error) {
      if (epoch === this.epoch)
        this.message.set(this.i18n.t('terminal.copyFailed', { error: String(error) }));
    }
  }

  private items(): HTMLButtonElement[] {
    return Array.from(
      this.tree()?.nativeElement.querySelectorAll<HTMLButtonElement>('.entry') ?? [],
    );
  }

  protected searchKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'Escape' && this.filter()) this.clearSearch();
    else if (event.key === 'ArrowDown') this.items()[0]?.focus();
    else if (event.key === 'Enter' && this.query()) this.items()[0]?.click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  protected navigate(event: KeyboardEvent, row: Row, parent: string): void {
    if (event.isComposing || event.altKey) return;
    const current = event.currentTarget as HTMLButtonElement;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      this.menu.set({ anchor: current, file: row, target: this.target() });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c')
      void this.copy(row.path);
    else if (event.ctrlKey || event.metaKey) return;
    else if (event.key === '/') this.search()?.nativeElement.focus();
    else if (event.key === 'Escape' && this.filter()) this.clearSearch();
    else if (this.query() && event.key === 'ArrowRight') void this.reveal(row.path);
    else if (this.query() && event.key === 'ArrowLeft') this.search()?.nativeElement.focus();
    else if (event.key === 'ArrowRight' && row.directory && !this.branches().has(row.path))
      this.toggle(row.path);
    else if (event.key === 'ArrowLeft' && row.directory && this.branches().has(row.path))
      this.toggle(row.path);
    else {
      const items = this.items();
      const index = items.indexOf(current);
      if (event.key === 'Home') items[0]?.focus();
      else if (event.key === 'End') items.at(-1)?.focus();
      else if (event.key === 'ArrowDown') items[index + 1]?.focus();
      else if (event.key === 'ArrowUp') items[index - 1]?.focus();
      else if (event.key === 'ArrowLeft') items.find((item) => item.title === parent)?.focus();
      else if (event.key === 'ArrowRight' && items[index + 1]?.dataset['parent'] === row.path)
        items[index + 1]?.focus();
      else return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}
