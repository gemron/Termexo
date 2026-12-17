import { computed, Injectable, signal, untracked } from '@angular/core';

import { repositoryTargetKey } from '../models/git.models';
import type {
  BranchComparison,
  CommitDetails,
  DiffLayout,
  HistoryCursor,
  RepositoryChange,
  RevisionRange,
  RepositoryDiff,
  RepositoryHistory,
  RepositoryOverview,
  RepositoryTarget,
} from '../models/git.models';
import { invoke, listen } from './backend-bridge';
import { hasBackend } from './tauri-runtime';

const COMMIT_LIMIT = 50;
/** Raised by the backend once a watched repository has been quiet after a change. */
const REPOSITORY_CHANGED_EVENT = 'repository-changed';

/** Structural equality; an overview is a few dozen small records, so serialising it is cheap. */
function sameOverview(current: RepositoryOverview | null, next: RepositoryOverview): boolean {
  return current !== null && JSON.stringify(current) === JSON.stringify(next);
}
const DIFF_LAYOUT_STORAGE_KEY = 'termexo.git.diffLayout';

function readStoredDiffLayout(): DiffLayout {
  try {
    return window.localStorage.getItem(DIFF_LAYOUT_STORAGE_KEY) === 'split' ? 'split' : 'unified';
  } catch {
    return 'unified';
  }
}

/** Session and directory reads have independent selections and in-flight requests. */
export class RepositoryReader {
  private target: RepositoryTarget | null = null;
  private requestRevision = 0;
  private refreshInFlight = false;
  private refreshQueued = false;
  protected readonly overviewValue = signal<RepositoryOverview | null>(null);
  private readonly loadingValue = signal(false);
  private readonly errorValue = signal('');
  /** Survives the destruction of the view while a different workspace tool is open. */
  private readonly selectedPathValue = signal('');
  readonly overview = this.overviewValue.asReadonly();
  /** True while the backend watches the shown repository, which is when polling can back off. */
  readonly watched = computed(() => this.overviewValue()?.watched === true);
  readonly loading = this.loadingValue.asReadonly();
  readonly error = this.errorValue.asReadonly();
  readonly selectedPath = this.selectedPathValue.asReadonly();
  selectPath(path: string): void {
    this.selectedPathValue.set(path);
  }

  selectTarget(target: RepositoryTarget | null): boolean {
    if (repositoryTargetKey(target) === repositoryTargetKey(this.target)) return false;
    this.target = target;
    this.requestRevision += 1;
    this.overviewValue.set(null);
    this.errorValue.set('');
    // Another terminal is another repository, or at least another baseline: its file list has
    // nothing to do with the one being read.
    this.selectedPathValue.set('');
    void this.refresh();
    return true;
  }

  readOverview(target: RepositoryTarget, selectedPath = ''): Promise<RepositoryOverview> {
    return invoke<RepositoryOverview>('get_repository_overview', {
      request: { target, commitLimit: COMMIT_LIMIT, ...(selectedPath && { selectedPath }) },
    });
  }

  async refresh(): Promise<void> {
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return;
    }
    const target = this.target;
    const revision = ++this.requestRevision;
    if (!target || !hasBackend()) {
      this.overviewValue.set(null);
      this.loadingValue.set(false);
      return;
    }
    this.refreshInFlight = true;
    this.loadingValue.set(true);
    try {
      const overview = await this.readOverview(target, untracked(this.selectedPath));
      if (revision === this.requestRevision) {
        // The poll usually brings back the same picture it did three seconds ago. Publishing an
        // identical object would still run change detection over every reader of the overview.
        if (!sameOverview(this.overviewValue(), overview)) {
          this.overviewValue.set(overview);
        }
        this.errorValue.set('');
      }
    } catch (error) {
      if (revision === this.requestRevision) {
        this.overviewValue.set(null);
        this.errorValue.set(error instanceof Error ? error.message : String(error));
      }
    } finally {
      this.refreshInFlight = false;
      if (revision === this.requestRevision) this.loadingValue.set(false);
      if (this.refreshQueued) {
        this.refreshQueued = false;
        void this.refresh();
      }
    }
  }
}

@Injectable({ providedIn: 'root' })
export class GitService extends RepositoryReader {
  /** Only the Git tab follows this override. The inspector stays on the current terminal. */
  private readonly folders = signal(new Map<string, { directory: string; reader: RepositoryReader }>());
  private readonly sessionNavigation = signal(0);
  readonly sessionNavigationRevision = this.sessionNavigation.asReadonly();

  /** Inspector links must reveal the selected file even with a history or comparison tab open. */
  showSessionChanges(workspaceId: string, path?: string): void {
    this.selectDirectory(workspaceId, null);
    if (path) this.selectPath(path);
    this.sessionNavigation.update((revision) => revision + 1);
  }

  directoryFor(workspaceId: string): string | null {
    return this.folders().get(workspaceId)?.directory ?? null;
  }

  /** The tab, its menu badge and its status bar all refer to the same repository. */
  readerFor(workspaceId: string): RepositoryReader {
    return this.folders().get(workspaceId)?.reader ?? this;
  }

  selectDirectory(workspaceId: string, directory: string | null): void {
    if (!workspaceId || this.directoryFor(workspaceId) === directory) return;
    const next = new Map(this.folders());
    if (directory) next.set(workspaceId, { directory, reader: new RepositoryReader() });
    else next.delete(workspaceId);
    this.folders.set(next);
  }

  private readonly diffLayoutValue = signal<DiffLayout>(readStoredDiffLayout());

  readonly diffLayout = this.diffLayoutValue.asReadonly();

  constructor() {
    super();
    if (hasBackend()) {
      void this.followRepositoryChanges();
    }
  }

  /**
   * Refreshes when the backend reports a change to the repository on screen.
   *
   * The event names the root it saw change; anything else belongs to a repository another
   * terminal is showing, or one nobody is, and is not worth a read.
   */
  private async followRepositoryChanges(): Promise<void> {
    await listen<{ root: string }>(REPOSITORY_CHANGED_EVENT, (event) => {
      if (this.overviewValue()?.root === event.payload.root) {
        void this.refresh();
      }
    });
  }

  setDiffLayout(layout: DiffLayout): void {
    this.diffLayoutValue.set(layout);
    try {
      window.localStorage.setItem(DIFF_LAYOUT_STORAGE_KEY, layout);
    } catch {
      // Restricted storage costs the preference nothing beyond surviving a restart.
    }
  }

  async loadHistory(
    target: RepositoryTarget,
    branch: string | null,
    cursor?: HistoryCursor,
  ): Promise<RepositoryHistory> {
    if (!hasBackend()) throw new Error('Git 提交图需要连接桌面应用。');
    return invoke<RepositoryHistory>('get_repository_history', {
      request: { target, branch, ...(cursor && { cursor }), commitLimit: COMMIT_LIMIT },
    });
  }

  async loadCommit(target: RepositoryTarget, oid: string): Promise<CommitDetails> {
    return invoke<CommitDetails>('get_repository_commit', { request: { target, oid } });
  }

  async compareBranches(target: RepositoryTarget, base: string, head: string): Promise<BranchComparison> {
    return invoke<BranchComparison>('compare_repository_branches', { request: { target, base, head } });
  }

  async loadRevisionDiff(target: RepositoryTarget, range: RevisionRange, file: RepositoryChange): Promise<RepositoryDiff> {
    return invoke<RepositoryDiff>('get_repository_revision_diff', {
      request: { target, range, path: file.path, oldPath: file.oldPath },
    });
  }

  async loadDiff(target: RepositoryTarget, path: string): Promise<RepositoryDiff> {
    if (!hasBackend()) throw new Error('Git Diff 仅在桌面应用中可用。');
    return invoke<RepositoryDiff>('get_repository_diff', {
      request: { target, path },
    });
  }
}
