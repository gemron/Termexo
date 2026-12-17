import { NgTemplateOutlet } from '@angular/common';
import './git-workbench.i18n';
import {
  Component,
  afterNextRender,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  HostListener,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import {
  buildDiffRows,
  type BranchComparison,
  type CommitDetails,
  changeBlockStarts,
  withCollapsedEquals,
  type CollapsedEqualRow,
  type DiffDisplayRow,
  DiffLayout,
  RepositoryChange,
  RepositoryCommit,
  RepositoryDiff,
  RepositoryHistory,
  RepositoryOverview,
  RepositoryTarget,
  repositoryChangeStatus,
  repositoryTargetKey,
} from '../core/models/git.models';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { GitService } from '../core/services/git.service';
import { writeClipboardText } from '../core/services/clipboard-text';
import { IconComponent } from '../shared/icon/icon';
import type { Workspace } from '../core/models/workspace.models';
import { hasBackend } from '../core/services/tauri-runtime';
import type { GitTask } from '../core/models/git-agent';
import { GitAgentComponent } from './git-agent';
import { GitDirectoryComponent } from './git-directory';
import { GitRevisionFilesComponent } from './git-revision-files';

/**
 * How far below the viewport's top edge a jumped-to change is placed, as a share of the height.
 *
 * A change pinned to the very top loses the lines leading into it, which are most of what says
 * whether this is the edit being looked for.
 */
const CHANGE_SCROLL_HEADROOM = 0.3;
const CLIPBOARD_FEEDBACK_MS = 1500;
const DIRECTORY_REFRESH_MS = 6_000;
const COMPACT_GIT_WIDTH = 680;
const GRAPH_LANE_WIDTH = 12;
const GRAPH_CENTER = 16;
const GRAPH_COLORS = ['var(--accent)', '#829fea', '#e28ab4', '#e4b56d', '#6bbad0', '#b19aeb'];

interface CommitGraphEdge {
  path: string;
  color: string;
}

interface CommitGraphRow {
  commit: RepositoryCommit;
  lanes: number;
  nodeX: number;
  color: string;
  edges: CommitGraphEdge[];
}

@Component({
  selector: 'app-git-workbench',
  imports: [GitAgentComponent, GitDirectoryComponent, IconComponent, GitRevisionFilesComponent, NgTemplateOutlet, TranslatePipe],
  templateUrl: './git-workbench.html',
  styleUrl: './git-workbench.scss',
})
export class GitWorkbenchComponent {
  private readonly git = inject(GitService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private clipboardTimer?: ReturnType<typeof setTimeout>;
  private diffRequestRevision = 0;
  private loadedDiffKey = '';
  private loadedDiffVersion?: string;
  protected readonly i18n = inject(I18nService);

  /** Null while the repository is being read, or while the read is reporting why it failed. */
  readonly sessionOverview = input<RepositoryOverview | null>(null, { alias: 'overview' });
  readonly sessionTarget = input<RepositoryTarget | null>(null, { alias: 'target' });
  readonly workspace = input<Workspace | null>(null);
  readonly readOnly = input(false);
  readonly active = input(true);
  readonly sendGitTask = input<(task: GitTask) => Promise<void>>();
  /** Names the terminal whose start the changes are measured against. */
  readonly terminalName = input('');
  readonly sessionError = input('', { alias: 'overviewError' });
  readonly sessionRefreshing = input(false, { alias: 'refreshing' });
  readonly refreshRequested = output<void>();

  protected readonly workspaceId = computed(() => this.workspace()?.id ?? this.sessionTarget()?.workspaceId ?? '');
  protected readonly canChoose = computed(() => !!this.workspaceId() && !this.readOnly() && hasBackend());
  protected readonly directory = computed(() => this.canChoose() ? this.git.directoryFor(this.workspaceId()) : null);
  protected readonly sessionPath = computed(() => {
    const terminal = this.sessionTarget()?.terminalId;
    return this.sessionOverview()?.root ||
      this.workspace()?.terminals.find((item) => item.id === terminal)?.workingDirectory || '';
  });
  protected readonly target = computed<RepositoryTarget | null>(() => {
    const directory = this.directory();
    return directory ? { workspaceId: this.workspaceId(), directory } : this.sessionTarget();
  });
  private readonly sourceKey = computed(() =>
    repositoryTargetKey(this.target()) + ':' + this.git.sessionNavigationRevision(),
  );
  // An independent reader prevents late results from one folder replacing the next folder,
  // and keeps the terminal's current file and status panel intact.
  private readonly reader = computed(() => this.directory() ? this.git.readerFor(this.workspaceId()) : this.git);
  protected readonly overview = computed(() =>
    this.directory() ? this.reader().overview() : this.sessionOverview(),
  );
  protected readonly overviewError = computed(() =>
    this.directory() ? this.reader().error() : this.sessionError(),
  );
  protected readonly refreshing = computed(() =>
    this.directory() ? this.reader().loading() : this.sessionRefreshing(),
  );
  protected readonly selectedPath = computed(() => this.reader().selectedPath());
  protected readonly layout = this.git.diffLayout;
  protected readonly diff = signal<RepositoryDiff | null>(null);
  protected readonly diffLoading = signal(false);
  protected readonly diffError = signal('');
  private readonly manualRefreshing = signal(false);
  /**
   * Spins the refresh button only for a read the user asked for.
   *
   * The workspace polls the repository on its own while this view is open, and tying the spinner
   * to every one of those reads made the button flicker on a three-second cadence.
   */
  protected readonly refreshSpinning = computed(() => this.manualRefreshing() && this.refreshing());
  private readonly rawRows = computed(() => {
    const diff = this.diff();
    return diff && !diff.binary ? buildDiffRows(diff.oldText, diff.newText) : [];
  });

  protected readonly rows = computed(() => {
    const raw = this.rawRows();
    // The model produces one row per line; the view layer renders runs of ≥3 equal rows behind
    // a "show N lines" toggle so a 200-line file with one edit does not render all 200
    // unchanged lines. The toggle lives in `expandedRows` keyed on the placeholder's
    // `firstNewLine`; expanding a placeholder restores the equal rows so line numbers stay
    // correct.
    const expanded = this.expandedRows();
    return withCollapsedEquals(raw, (row) => expanded.has(row.firstNewLine));
  });
  /** Line counts for the open diff; a changed row stands for one line on each side. */
  protected readonly diffStats = computed(() => {
    let added = 0;
    let removed = 0;
    for (const row of this.rows()) {
      if (row.kind === 'added' || row.kind === 'changed') added += 1;
      if (row.kind === 'removed' || row.kind === 'changed') removed += 1;
    }
    return { added, removed };
  });
  /** Narrows the change list by path; the diff of a filtered-out selection stays open. */
  protected readonly fileFilter = linkedSignal({ source: this.sourceKey, computation: () => '' });
  protected readonly statusFilter = linkedSignal({
    source: this.sourceKey,
    computation: (): string => '',
  });
  protected readonly statusCounts = computed(() => {
    const counts = new Map<string, number>();
    for (const change of this.overview()?.changes ?? []) {
      const key = repositoryChangeStatus(change);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const keys = ['M', 'A', 'D', 'R', 'U'].filter((key) => counts.has(key) || this.statusFilter() === key);
    return keys.map((key) => ({ key, count: counts.get(key) ?? 0 }));
  });
  private readonly fileSearch = viewChild<ElementRef<HTMLInputElement>>('fileSearch');
  protected readonly treeView = signal(false);
  private readonly collapsedDirs = linkedSignal({
    source: this.sourceKey,
    computation: (): ReadonlySet<string> => new Set(),
  });
  protected readonly copiedValue = signal('');
  protected readonly copyError = signal('');
  protected readonly sidebarTab = linkedSignal({
    source: this.git.sessionNavigationRevision,
    computation: (): 'changes' | 'history' | 'compare' => 'changes',
  });
  private readonly historyVisible = computed(() => this.sidebarTab() !== 'changes');
  protected readonly compact = signal(false);
  private readonly focusPreference = linkedSignal({
    source: () => [this.compact(), this.git.sessionNavigationRevision()], computation: (): boolean | null => null,
  });
  protected readonly focusDiff = computed(() => this.focusPreference() ?? this.compact());
  protected readonly wrapLines = linkedSignal(() => this.compact());
  private readonly changeList = viewChild<ElementRef<HTMLElement>>('changeList');

  protected readonly filteredChanges = computed(() => {
    const query = this.fileFilter().trim().toLowerCase();
    const changes = this.overview()?.changes ?? [];
    const status = this.statusFilter();
    return changes.filter((change) =>
      (!status || repositoryChangeStatus(change) === status) &&
      (!query || change.path.toLowerCase().includes(query) || change.oldPath?.toLowerCase().includes(query)),
    );
  });

  protected readonly canStepFile = computed(() => {
    const files = this.filteredChanges();
    return files.length > 1 || (files.length === 1 && files[0].path !== this.selectedPath());
  });
  protected readonly filePosition = computed(() => {
    const files = this.filteredChanges();
    const index = files.findIndex((change) => change.path === this.selectedPath());
    return `${index < 0 ? '–' : index + 1}/${files.length}`;
  });

  /** Changes grouped by directory, each group collapsible. Flat when the tree view is off. */
  protected readonly changeGroups = computed(() => {
    const groups = new Map<string, RepositoryChange[]>();
    for (const change of this.filteredChanges()) {
      const slash = change.path.lastIndexOf('/');
      const dir = slash < 0 ? '' : change.path.slice(0, slash);
      const group = groups.get(dir);
      if (group) group.push(change);
      else groups.set(dir, [change]);
    }
    const collapsed = this.collapsedDirs();
    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dir, changes]) => ({ dir, changes, collapsed: collapsed.has(dir) }));
  });

  private readonly historyScope = computed(() => {
    const overview = this.overview();
    const target = this.target();
    return overview?.available && target
      ? `${overview.root}:${repositoryTargetKey(target)}`
      : null;
  });
  private readonly historyHead = computed(() => this.overview()?.head);
  private readonly historyRefresh = signal(0);
  protected readonly historyBranch = linkedSignal({
    source: this.historyScope,
    computation: (): string | null => null,
  });
  private readonly history = signal<{ scope: string; data: RepositoryHistory } | null>(null);
  protected readonly historyLoading = signal(false);
  protected readonly historyError = signal('');
  protected readonly historyPaging = signal(false);
  protected readonly historyPageError = signal('');
  private historyGeneration = 0;
  private readonly currentHistory = computed(() => {
    const history = this.history();
    return history && history.scope === this.historyScope() ? history.data : null;
  });
  protected readonly hasOlderCommits = computed(() => !!this.currentHistory()?.next);
  protected readonly historyBranches = computed(() => this.currentHistory()?.branches ?? []);
  protected readonly historyQuery = linkedSignal({ source: this.historyScope, computation: () => '' });
  protected readonly graphRows = computed(() => buildCommitGraph(this.currentHistory()?.commits ?? []));
  protected readonly visibleCommits = computed(() => {
    const words = this.historyQuery().trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.graphRows();
    return this.graphRows().filter(({ commit }) => {
      const text = [commit.summary, commit.author, commit.oid, ...commit.decorations].join(' ').toLowerCase();
      return words.every((word) => text.includes(word));
    });
  });
  protected readonly graphRowHeight = GRAPH_CENTER * 2;
  protected readonly graphNodeCenter = GRAPH_CENTER;
  protected readonly graphWidth = computed(
    () => Math.max(1, ...this.graphRows().map((row) => row.lanes)) * GRAPH_LANE_WIDTH,
  );

  protected readonly selectedCommit = linkedSignal({
    source: this.historyScope,
    computation: (): RepositoryCommit | null => null,
  });
  protected readonly commitDetails = signal<CommitDetails | null>(null);
  protected readonly commitError = signal('');
  protected readonly comparisonHead = linkedSignal({
    source: this.historyScope,
    computation: () => '',
  });
  private readonly chosenComparisonBase = linkedSignal({
    source: this.historyScope,
    computation: () => '',
  });
  protected readonly comparisonBase = computed(() => (
    this.chosenComparisonBase() ||
    this.historyBranches().find((item) => item.reference === 'refs/heads/' + this.overview()?.branch)?.reference ||
    this.historyBranches()[0]?.reference || ''
  ));
  protected readonly comparison = signal<BranchComparison | null>(null);
  protected readonly comparisonError = signal('');
  protected readonly comparisonReady = computed(() => {
    const base = this.comparisonBase();
    const head = this.comparisonHead();
    return !!base && !!head && head !== base;
  });

  private readonly diffViewport = viewChild<ElementRef<HTMLElement>>('diffViewport');
  protected readonly changeBlocks = computed(() => changeBlockStarts(this.rows()));
  /** Which change was stepped to, or -1 before the first step. */
  private readonly activeChange = signal(-1);
  /** Rows that started as a collapsed placeholder; the user has expanded them. */
  private readonly expandedRows = signal<ReadonlySet<number>>(new Set());
  /** The row the last jump landed on, which the view marks. */
  protected readonly anchoredRow = computed(() => {
    const index = this.activeChange();
    return index < 0 ? -1 : (this.changeBlocks()[index] ?? -1);
  });
  /** The stepper's readout: how many changes there are, and which one is showing. */
  protected readonly changePosition = computed(() => {
    const total = this.changeBlocks().length;
    const index = this.activeChange();
    return index < 0 ? `${total}` : `${index + 1}/${total}`;
  });

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.clipboardTimer));
    effect((onCleanup) => {
      const target = this.target();
      // Workspace tools stay mounted when hidden. Resume on activation with a fresh read.
      if (!target?.directory || !this.active()) return;
      const reader = this.reader();
      if (!reader.selectTarget(target)) void reader.refresh();
      const timer = window.setInterval(() => {
        if (!document.hidden && reader.overview()?.available) void reader.refresh();
      }, DIRECTORY_REFRESH_MS);
      onCleanup(() => window.clearInterval(timer));
    });
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => {
        if (!this.destroyRef.destroyed && entry.contentRect.width > 0) {
          this.compact.set(entry.contentRect.width <= COMPACT_GIT_WIDTH);
        }
      });
      observer.observe(this.host.nativeElement);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });
    effect(() => {
      const overview = this.overview();
      const target = this.target();
      // Without an overview there is no file list to pick from, and whatever diff is on screen
      // belongs to an answer that no longer stands.
      if (!overview?.available || !target) {
        this.resetDiff();
        return;
      }
      const changes = overview.changes;
      const current = this.selectedPath();
      const selected = changes.find((change) => change.path === current) ?? changes[0];
      const path = selected?.path;
      if (!path) {
        this.reader().selectPath('');
        this.resetDiff();
        return;
      }
      if (path !== current) {
        this.reader().selectPath(path);
      }
      const diffKey = this.diffKey(selected, target, overview);
      const sameFile = this.loadedDiffKey === diffKey;
      if (sameFile && this.loadedDiffVersion === selected.worktreeVersion) return;
      const keepVisible = sameFile && untracked(this.diff) !== null;
      this.loadedDiffKey = diffKey;
      this.loadedDiffVersion = selected.worktreeVersion;
      void this.loadDiff(path, target, keepVisible);
    });
    effect((onCleanup) => {
      const scope = this.historyScope();
      const target = untracked(this.target);
      if (!scope || !target || !this.historyVisible()) return;
      const branch = this.historyBranch();
      this.historyHead();
      this.historyRefresh();
      this.historyLoading.set(true);
      this.historyPaging.set(false);
      this.historyError.set('');
      this.historyPageError.set('');
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
        this.historyGeneration++;
      });
      void this.git.loadHistory(target, branch)
        .then((data) => {
          if (!cancelled) this.history.set({ scope, data });
        })
        .catch((error: unknown) => {
          if (!cancelled) this.historyError.set(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          if (!cancelled) this.historyLoading.set(false);
        });
    });
    effect((onCleanup) => {
      const commit = this.selectedCommit();
      const target = untracked(this.target);
      this.historyRefresh();
      this.commitDetails.set(null);
      this.commitError.set('');
      if (!commit || !target) return;
      let cancelled = false;
      onCleanup(() => { cancelled = true; });
      void this.git.loadCommit(target, commit.oid)
        .then((data) => { if (!cancelled) this.commitDetails.set(data); })
        .catch((error: unknown) => { if (!cancelled) this.commitError.set(String(error)); });
    });
    effect((onCleanup) => {
      const target = untracked(this.target);
      const base = this.comparisonBase();
      const head = this.comparisonHead();
      this.historyHead();
      this.historyRefresh();
      this.comparison.set(null);
      this.comparisonError.set('');
      if (!this.historyScope() || !target || this.sidebarTab() !== 'compare' || !this.comparisonReady()) return;
      let cancelled = false;
      onCleanup(() => { cancelled = true; });
      void this.git.compareBranches(target, base, head)
        .then((data) => { if (!cancelled) this.comparison.set(data); })
        .catch((error: unknown) => { if (!cancelled) this.comparisonError.set(String(error)); });
    });
    effect(() => {
      if (!this.refreshing()) {
        this.manualRefreshing.set(false);
      }
    });
    effect(() => {
      // Another file's changes are not this one's, so stepping starts over with the diff.
      this.rows();
      this.activeChange.set(-1);
    });
  }

  /**
   * Moves to the next or previous run of changed lines, wrapping at either end.
   *
   * Wrapping rather than stopping: a diff is usually walked more than once, and a button that
   * goes dead at the last change reads as broken rather than as the end of the file.
   */
  protected stepToChange(step: 1 | -1): void {
    const blocks = this.changeBlocks();
    if (blocks.length === 0) return;
    const current = this.activeChange();
    const next =
      step > 0 ? (current + 1) % blocks.length : current <= 0 ? blocks.length - 1 : current - 1;
    this.activeChange.set(next);
    this.scrollToRow(blocks[next]);
  }

  /** Expand by the original line number, which stays stable as other blocks open. */
  protected toggleCollapse(rowIndex: number): void {
    const row = this.rows()[rowIndex];
    if (row?.kind !== 'collapsed') return;
    const expanded = new Set(this.expandedRows());
    expanded.add(row.firstNewLine);
    this.expandedRows.set(expanded);
    this.activeChange.set(-1);
    queueMicrotask(() => this.scrollToRow(rowIndex));
  }

  /** Alt with an arrow key, which nothing in the diff consumes. */
  @HostListener('keydown', ['$event'])
  protected onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.defaultPrevented || this.sidebarTab() !== 'changes') return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f' && this.fileSearch()) {
      event.preventDefault();
      this.focusPreference.set(false);
      requestAnimationFrame(() => this.fileSearch()?.nativeElement.select());
      return;
    }
    if (event.key === 'Escape' && this.compact() && !this.focusDiff()) {
      this.focusPreference.set(true);
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLSelectElement) return;
    if (event.key === 'ArrowDown') {
      this.stepToChange(1);
    } else if (event.key === 'ArrowUp') {
      this.stepToChange(-1);
    } else {
      return;
    }
    event.preventDefault();
  }

  private scrollToRow(rowIndex: number): void {
    const viewport = this.diffViewport()?.nativeElement;
    const line = viewport?.querySelector<HTMLElement>(`[data-row="${rowIndex}"]`);
    if (!viewport || !line) return;
    viewport.scrollTo({
      top: Math.max(0, line.offsetTop - viewport.clientHeight * CHANGE_SCROLL_HEADROOM),
      behavior: 'smooth',
    });
  }

  protected selectFile(change: RepositoryChange): void {
    this.reader().selectPath(change.path);
    if (this.compact()) this.focusPreference.set(true);
  }

  protected toggleFocusDiff(): void {
    this.focusPreference.set(!this.focusDiff());
  }

  protected stepFile(step: 1 | -1): void {
    const files = this.filteredChanges();
    if (!files.length) return;
    const index = files.findIndex((change) => change.path === this.selectedPath());
    const next = index < 0 ? (step > 0 ? 0 : files.length - 1)
      : (index + step + files.length) % files.length;
    const path = files[next].path;
    const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    this.collapsedDirs.update((items) => new Set([...items].filter((item) => item !== directory)));
    this.sidebarTab.set('changes');
    this.reader().selectPath(path);
    queueMicrotask(() => this.changeList()?.nativeElement
      .querySelector<HTMLElement>('.change-file.active')?.scrollIntoView?.({ block: 'nearest' }));
  }

  protected filterStatus(status: string): void {
    this.statusFilter.set(this.statusFilter() === status ? '' : status);
  }

  protected clearFilters(): void {
    this.fileFilter.set('');
    this.statusFilter.set('');
    this.fileSearch()?.nativeElement.focus();
  }

  protected selectFirstMatch(): void {
    const first = this.filteredChanges()[0];
    if (!first) return;
    this.selectFile(first);
    const dir = first.path.slice(0, Math.max(0, first.path.lastIndexOf('/')));
    if (this.collapsedDirs().has(dir)) this.toggleDir(dir);
    requestAnimationFrame(() => this.diffViewport()?.nativeElement.focus());
  }

  protected onFilterInput(event: Event): void {
    this.fileFilter.set((event.target as HTMLInputElement).value);
  }

  protected toggleDir(dir: string): void {
    const next = new Set(this.collapsedDirs());
    if (!next.delete(dir)) next.add(dir);
    this.collapsedDirs.set(next);
  }

  protected fileName(path: string): string {
    return path.split('/').at(-1) ?? path;
  }

  protected copyOid(oid: string): Promise<void> {
    return this.copyText(oid);
  }

  protected copyPath(): Promise<void> {
    const path = this.selectedPath();
    return path ? this.copyText(path) : Promise.resolve();
  }

  private async copyText(value: string): Promise<void> {
    this.copyError.set('');
    try {
      await writeClipboardText(value);
      if (this.destroyRef.destroyed) return;
      clearTimeout(this.clipboardTimer);
      this.copiedValue.set(value);
      this.clipboardTimer = setTimeout(() => this.copiedValue.set(''), CLIPBOARD_FEEDBACK_MS);
    } catch (error) {
      if (!this.destroyRef.destroyed)
        this.copyError.set(this.i18n.t('git.ui.copyFailed', {
          error: error instanceof Error ? error.message : String(error),
        }));
    }
  }

  protected changeStatus(change: RepositoryChange): string {
    return repositoryChangeStatus(change);
  }

  protected changeLabel(change: RepositoryChange): string {
    return this.i18n.t(`git.status${this.changeStatus(change)}`);
  }

  protected commitTime(commit: RepositoryCommit): string {
    return this.i18n.formatDateTime(commit.committedAt * 1000);
  }

  protected setLayout(layout: DiffLayout): void {
    this.git.setDiffLayout(layout);
  }

  protected selectHistoryBranch(event: Event): void {
    this.historyBranch.set((event.target as HTMLSelectElement).value || null);
    this.selectedCommit.set(null);
  }

  protected async loadOlderCommits(): Promise<void> {
    const history = this.currentHistory();
    const scope = this.historyScope();
    const target = this.target();
    const branch = this.historyBranch();
    if (!history?.next || !scope || !target || this.historyLoading() || this.historyPaging()) return;
    const generation = this.historyGeneration;
    this.historyPaging.set(true);
    this.historyPageError.set('');
    try {
      const data = await this.git.loadHistory(target, branch, history.next);
      if (generation !== this.historyGeneration || scope !== this.historyScope() || branch !== this.historyBranch()) return;
      this.history.set({ scope, data: { ...data, commits: [...history.commits, ...data.commits] } });
    } catch (error) {
      if (generation === this.historyGeneration) this.historyPageError.set(String(error));
    } finally {
      if (generation === this.historyGeneration) this.historyPaging.set(false);
    }
  }

  protected selectComparisonBranch(side: 'base' | 'head', event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    (side === 'base' ? this.chosenComparisonBase : this.comparisonHead).set(value);
  }

  protected swapComparisonBranches(): void {
    const base = this.comparisonBase();
    const head = this.comparisonHead();
    this.chosenComparisonBase.set(head);
    this.comparisonHead.set(base);
  }

  protected branchName(reference: string): string {
    return this.historyBranches().find((branch) => branch.reference === reference)?.name ?? reference;
  }

  protected refresh(): void {
    if (this.historyVisible()) this.historyRefresh.update((version) => version + 1);
    this.manualRefreshing.set(true);
    if (this.directory()) void this.reader().refresh();
    else this.refreshRequested.emit();
    const path = this.selectedPath();
    const target = this.target();
    if (path && target) void this.loadDiff(path, target);
  }

  private resetDiff(): void {
    this.diffRequestRevision++;
    this.loadedDiffKey = '';
    this.diff.set(null);
    this.expandedRows.set(new Set());
    this.diffError.set('');
    this.diffLoading.set(false);
  }

  private diffKey(file: RepositoryChange, target: RepositoryTarget, overview: RepositoryOverview): string {
    return JSON.stringify([
      repositoryTargetKey(target), overview.root, overview.baselineCaptured ? overview.baselineHead : overview.head,
      file.path, file.oldPath,
    ]);
  }

  private async loadDiff(path: string, target: RepositoryTarget, keepVisible = false): Promise<void> {
    const requestRevision = ++this.diffRequestRevision;
    if (!keepVisible) {
      this.expandedRows.set(new Set());
      this.diff.set(null);
      this.diffLoading.set(true);
    }
    this.diffError.set('');
    try {
      const diff = await this.git.loadDiff(target, path);
      if (requestRevision === this.diffRequestRevision && this.selectedPath() === path) {
        const current = this.diff();
        if (keepVisible && current?.oldText === diff.oldText && current.newText === diff.newText &&
            current.binary === diff.binary && current.truncated === diff.truncated) return;
        this.expandedRows.set(new Set());
        this.diff.set(diff);
      }
    } catch (error) {
      if (requestRevision === this.diffRequestRevision && this.selectedPath() === path) {
        this.diff.set(null);
        this.diffError.set(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestRevision === this.diffRequestRevision && this.selectedPath() === path) {
        this.diffLoading.set(false);
      }
    }
  }
}

function graphColumn(lane: number): number {
  return lane * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2;
}

function graphEdge(fromLane: number, y1: number, toLane: number, y2: number, color: string): CommitGraphEdge {
  const x1 = graphColumn(fromLane);
  const x2 = graphColumn(toLane);
  const mid = (y1 + y2) / 2;
  const path = fromLane === toLane
    ? `M${x1} ${y1} V${y2}`
    : `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
  return { path, color };
}

export function buildCommitGraph(commits: readonly RepositoryCommit[]): CommitGraphRow[] {
  const lanes: { oid: string; color: string }[] = [];
  let colorIndex = 0;
  const nextColor = () => GRAPH_COLORS[colorIndex++ % GRAPH_COLORS.length];

  return commits.map((commit) => {
    let lane = lanes.findIndex((entry) => entry.oid === commit.oid);
    const continuing = lane >= 0;
    if (!continuing) {
      lane = lanes.length;
      lanes.push({ oid: commit.oid, color: nextColor() });
    }
    const before = lanes.slice();
    const color = before[lane].color;
    const [firstParent, ...otherParents] = commit.parentOids;
    lanes.splice(lane, 1);
    if (firstParent && !lanes.some((entry) => entry.oid === firstParent)) {
      lanes.splice(lane, 0, { oid: firstParent, color });
    }
    let insertAt = lane + 1;
    for (const parent of otherParents) {
      if (!lanes.some((entry) => entry.oid === parent)) {
        lanes.splice(insertAt++, 0, { oid: parent, color: nextColor() });
      }
    }

    const edges = before.flatMap((entry, index) => {
      if (index === lane) return [];
      const next = lanes.indexOf(entry);
      return [graphEdge(index, 0, next, GRAPH_CENTER * 2, entry.color)];
    });
    if (continuing) edges.push(graphEdge(lane, 0, lane, GRAPH_CENTER, color));
    for (const parent of commit.parentOids) {
      const next = lanes.findIndex((entry) => entry.oid === parent);
      edges.push(graphEdge(lane, GRAPH_CENTER, next, GRAPH_CENTER * 2, lanes[next].color));
    }
    return { commit, lanes: Math.max(before.length, lanes.length), nodeX: graphColumn(lane), color, edges };
  });
}
