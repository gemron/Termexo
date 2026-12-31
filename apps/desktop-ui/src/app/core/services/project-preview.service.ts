import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';

import { createId } from '../models/identifiers';
import { isDevelopmentAddress, previewWebAddress } from '../models/preview-address';
import { relativeFilePath } from '../../preview/preview-navigation';
import { AppStateService } from './app-state.service';
import { invoke } from './backend-bridge';
import { hasBackend, isTauriRuntime, runtimeMode, workbenchWindowId } from './tauri-runtime';
import { PreviewEditor } from './preview-editor';
import { WorkbenchPreferencesService } from './workbench-preferences.service';

export interface ProjectEntry {
  name: string;
  path: string;
  directory: boolean;
}
export interface ProjectDirectory {
  path: string;
  outsideProject?: boolean;
  entries: ProjectEntry[];
  truncated: boolean;
}
export interface ProjectPreview {
  path: string;
  outsideProject?: boolean;
  kind: 'text' | 'markdown' | 'image' | 'pdf' | 'unsupported';
  mime: string;
  content: string;
  revision?: string;
  stamp?: string;
  message?: string;
}
export interface PreviewLocation {
  line: number;
  column: number;
}

interface PreviewPathContinuation {
  path: string;
  line?: number;
  column?: number;
}

type PreviewAccess = 'project' | 'user';

// Keep the capability on each individual request. MCP can reuse a tab the user opened.
function localRequest(access: PreviewAccess, root: string, path?: string): boolean {
  if (access !== 'user' || runtimeMode() !== 'desktop' || !path) return false;
  if (/^~[\\/]/.test(path)) return true;
  if (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path)) return false;
  // Keep normal project links on the original API, including its guard against escaping symlinks.
  return relativeFilePath(path, root) === path || /[\\/]\.\.(?:[\\/]|$)/.test(path);
}

async function readDirectory(
  workspaceId: string,
  root: string,
  path: string | undefined,
  access: PreviewAccess,
): Promise<ProjectDirectory> {
  if (!hasBackend()) throw new Error('项目文件读取需要连接桌面应用；浏览器预览可查看网页。');
  const command = localRequest(access, root, path)
    ? 'list_local_preview_directory'
    : 'list_project_directory';
  return invoke<ProjectDirectory>(command, { workspaceId, path });
}

function resolvePreviewPath(path: string, workingDirectory?: string): string {
  return workingDirectory && !/^(?:[a-z]:[\\/]|~[\\/]|\\\\|\/)/i.test(path)
    ? `${workingDirectory.replace(/[\\/]$/, '')}/${path}`
    : path;
}

export function previewUrl(value: string): string {
  const url = new URL(previewWebAddress(value) ?? value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('网页预览仅支持不含登录凭据的 http / https 地址。');
  return url.href;
}

export function codePosition(text: string, offset: number): PreviewLocation {
  const before = text.slice(0, Math.min(text.length, Math.max(0, offset)));
  const lastBreak = before.lastIndexOf('\n');
  return {
    line: before.split('\n').length,
    column: Array.from(before.slice(lastBreak + 1)).length + 1,
  };
}

export function codeReference(path: string, text: string, start: number, end: number): string {
  const first = codePosition(text, start);
  const last = codePosition(text, end);
  const location = `${path}:${first.line}:${first.column}`;
  return start === end ? location : `${location}-${last.line}:${last.column}`;
}

export class ProjectPreviewSession {
  readonly open = signal(true);
  readonly workspaceId = signal('');
  readonly directory = signal<ProjectDirectory | null>(null);
  readonly file = signal<ProjectPreview | null>(null);
  readonly refreshError = signal('');
  readonly editor = new PreviewEditor(this.file, this.workspaceId);
  readonly url = signal('');
  readonly error = signal('');
  readonly failedPath = signal('');
  readonly loading = signal(false);
  readonly listing = signal(false);
  readonly location = signal<PreviewLocation>({ line: 1, column: 1 });
  private generation = 0;
  private refreshing?: number;
  private directoryGeneration = 0;

  readonly title = computed(() => {
    const path =
      this.file()?.path ||
      (this.directory()?.outsideProject && !this.url() ? this.directory()?.path : '');
    if (path) {
      const name = path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || this.label;
      return this.editor.dirty() ? '● ' + name : name;
    }
    if (this.url()) return new URL(this.url()).host;
    return this.label;
  });

  constructor(
    private readonly state: AppStateService,
    readonly id: string,
    workspaceId: string,
    readonly label: string,
    private readonly onClose: () => void,
  ) {
    this.workspaceId.set(workspaceId);
  }

  root(workspaceId = this.workspaceId()): string {
    const workspace = this.state.workspaces().find((item) => item.id === workspaceId);
    if (!workspace) throw new Error('项目不存在。');
    return workspace.projectPath;
  }

  close(): void {
    this.onClose();
  }

  dispose(): void {
    this.editor.setAutoSave(0);
    this.open.set(false);
    this.loading.set(false);
    this.listing.set(false);
    ++this.generation;
    ++this.directoryGeneration;
  }

  async browse(
    workspaceId: string,
    path?: string,
    access: PreviewAccess = 'project',
  ): Promise<void> {
    const root = this.root(workspaceId);
    if (workspaceId !== this.workspaceId()) this.editor.reset();
    ++this.generation;
    this.loading.set(false);
    this.failedPath.set('');
    if (this.workspaceId() !== workspaceId) {
      this.file.set(null);
      this.url.set('');
      this.directory.set(null);
      ++this.generation;
    }
    this.workspaceId.set(workspaceId);
    const generation = ++this.directoryGeneration;
    this.listing.set(true);
    this.error.set('');
    try {
      const directory = await readDirectory(workspaceId, root, path, access);
      if (generation === this.directoryGeneration) this.directory.set(directory);
    } catch (error) {
      if (generation === this.directoryGeneration)
        this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      if (generation === this.directoryGeneration) this.listing.set(false);
    }
  }

  async openFile(
    workspaceId: string,
    path: string,
    workingDirectory?: string,
    line = 1,
    column = 1,
    continuation?: PreviewPathContinuation,
    access: PreviewAccess = 'project',
  ): Promise<void> {
    const root = this.root(workspaceId);
    this.editor.reset();
    const generation = ++this.generation;
    // A delayed listing must not repopulate the sidebar after switching to another file.
    ++this.directoryGeneration;
    this.listing.set(false);
    if (this.workspaceId() !== workspaceId) {
      this.directory.set(null);
    }
    this.workspaceId.set(workspaceId);
    this.loading.set(true);
    this.refreshError.set('');
    this.error.set('');
    this.url.set('');
    this.file.set(null);
    const resolved = resolvePreviewPath(path, workingDirectory);
    const local = localRequest(access, root, resolved);
    this.failedPath.set(resolved);
    this.location.set({ line: Math.max(1, line), column: Math.max(1, column) });
    try {
      if (!hasBackend()) throw new Error('项目文件读取需要连接桌面应用。');
      const file = await invoke<
        Omit<ProjectPreview, 'kind'> & { kind: ProjectPreview['kind'] | 'directory'; usedContinuation?: boolean }
      >(local ? 'read_local_preview' : 'read_project_preview', {
        workspaceId,
        path: resolved,
        ...(continuation && { continuedPath: resolvePreviewPath(continuation.path, workingDirectory) }),
      });
      if (generation !== this.generation) return;
      if (file.usedContinuation && continuation) {
        this.location.set({ line: continuation.line ?? 1, column: continuation.column ?? 1 });
      }
      if (file.kind === 'directory') {
        await this.browse(workspaceId, file.path, access);
        return;
      }
      if (!!this.directory()?.outsideProject !== !!file.outsideProject) {
        this.directory.set(null);
      }
      this.file.set(file as ProjectPreview);
      this.editor.begin();
      this.failedPath.set('');
    } catch (error) {
      if (generation === this.generation) {
        this.error.set(error instanceof Error ? error.message : String(error));
        throw error;
      }
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  /** Refresh in place. A failed or superseded read must never clear a tab or its draft. */
  async refreshFile(stillVisible: () => boolean = () => true): Promise<void> {
    const file = this.file();
    const generation = this.generation;
    if (!file || file.kind === 'unsupported' || !hasBackend() || this.refreshing === generation) return;
    const current = () => this.open() && generation === this.generation && this.file() === file &&
      !this.loading() && !this.listing() && !this.editor.dirty() && !this.editor.saving() &&
      !this.editor.pending() && stillVisible();
    if (!current()) return;
    const workspaceId = this.workspaceId();
    // Only an existing, explicitly opened outside-project file can use the local command.
    const local = !!file.outsideProject && runtimeMode() === 'desktop';
    this.refreshing = generation;
    try {
      const next = await invoke<ProjectPreview | null>(
        local ? 'read_local_preview' : 'read_project_preview',
        { workspaceId, path: file.path, ...(file.stamp && { knownStamp: file.stamp }) },
      );
      if (!current()) return;
      if (next && (next.path !== file.path || next.kind !== file.kind ||
          !!next.outsideProject !== !!file.outsideProject)) {
        throw new Error(file.path);
      }
      this.refreshError.set('');
      if (next && (next.stamp !== file.stamp || next.revision !== file.revision ||
          next.content !== file.content || next.mime !== file.mime)) {
        const editing = this.editor.editing();
        this.editor.reset();
        this.file.set(next);
        if (editing) this.editor.begin();
      }
    } catch (error) {
      if (current()) this.refreshError.set(error instanceof Error ? error.message : String(error));
    } finally {
      if (this.refreshing === generation) this.refreshing = undefined;
    }
  }

  openUrl(value: string, workspaceId = this.state.activeWorkspace()?.id ?? ''): void {
    const url = previewUrl(value);
    this.root(workspaceId);
    this.editor.reset();
    ++this.generation;
    ++this.directoryGeneration;
    this.listing.set(false);
    if (this.workspaceId() !== workspaceId) {
      this.directory.set(null);
      ++this.directoryGeneration;
    }
    this.workspaceId.set(workspaceId);
    this.loading.set(false);
    this.url.set(url);
    this.refreshError.set('');
    this.file.set(null);
    this.failedPath.set('');
    this.error.set('');
  }

  async external(): Promise<void> {
    if (this.url()) {
      if (runtimeMode() !== 'desktop' && isDevelopmentAddress(this.url())) {
        throw new Error('开发机本地地址仅支持在 Termexo 中只读预览。');
      }
      if (runtimeMode() === 'desktop') await invoke('open_terminal_url', { url: this.url() });
      else window.open(this.url(), '_blank', 'noopener,noreferrer');
    } else {
      if (runtimeMode() !== 'desktop') throw new Error('请在桌面应用中使用外部应用打开文件。');
      await invoke('open_terminal_path', {
        path: this.file()?.path || this.failedPath(),
        workingDirectory: this.root(),
      });
    }
  }
}

/** Each tab owns its reads and view state. Only explicit opens/selections request focus. */
@Injectable({ providedIn: 'root' })
export class ProjectPreviewService {
  private readonly state = inject(AppStateService);
  readonly tabs = signal<ProjectPreviewSession[]>([]);
  readonly activeTabId = signal<string | null>(null);
  readonly activation = signal(0);
  readonly revealInTree = signal<{ workspaceId: string; path: string } | null>(null);
  private nextNumber = 1;
  readonly liveTabs = computed(() => {
    const workspaceIds = new Set(this.state.workspaces().map((workspace) => workspace.id));
    return this.tabs().filter((tab) => workspaceIds.has(tab.workspaceId()));
  });
  readonly workspaceTabs = computed(() => {
    const workspaceId = this.state.activeWorkspace()?.id;
    return this.liveTabs().filter((tab) => tab.workspaceId() === workspaceId);
  });
  readonly activeTab = computed(
    () =>
      this.workspaceTabs().find((tab) => tab.id === this.activeTabId()) ??
      this.workspaceTabs().at(-1) ??
      null,
  );
  readonly open = computed(() => this.workspaceTabs().length > 0);
  readonly unsaved = computed(() =>
    this.liveTabs().filter(tab => tab.editor.dirty() || tab.editor.saving()),
  );
  readonly saving = computed(() => this.unsaved().some(tab => tab.editor.saving()));
  readonly workspaceId = computed(() => this.activeTab()?.workspaceId() ?? '');
  readonly file = computed(() => this.activeTab()?.file() ?? null);
  readonly directory = computed(() => this.activeTab()?.directory() ?? null);
  readonly url = computed(() => this.activeTab()?.url() ?? '');
  readonly error = computed(() => this.activeTab()?.error() ?? '');
  readonly failedPath = computed(() => this.activeTab()?.failedPath() ?? '');
  readonly loading = computed(() => this.activeTab()?.loading() ?? false);
  readonly listing = computed(() => this.activeTab()?.listing() ?? false);
  readonly location = computed(() => this.activeTab()?.location() ?? { line: 1, column: 1 });

  constructor() {
    const preferences = inject(WorkbenchPreferencesService);
    inject(DestroyRef).onDestroy(() => this.tabs().forEach(tab => tab.editor.setAutoSave(0)));
    effect(() => {
      const seconds = preferences.settings().autoSaveSeconds;
      const tabs = this.liveTabs();
      untracked(() => tabs.forEach(tab => tab.editor.setAutoSave(seconds)));
    });
    if (isTauriRuntime() && !workbenchWindowId()) {
      // The native close button and tray can bypass the frontend entirely. Share
      // only transitions in the aggregate flag, never file names or draft text.
      let dirty = false;
      effect(() => {
        const next = this.unsaved().length > 0;
        if (next === dirty) return;
        dirty = next;
        void invoke('set_preview_dirty', { dirty }).catch(() => undefined);
      });
    }
    effect(() => {
      const workspaceIds = new Set(this.state.workspaces().map((workspace) => workspace.id));
      const removed = this.tabs().filter((tab) => !workspaceIds.has(tab.workspaceId()));
      untracked(() => removed.forEach((tab) => this.remove(tab)));
    });
  }

  root(workspaceId = this.workspaceId()): string {
    const workspace = this.state.workspaces().find((item) => item.id === workspaceId);
    if (!workspace) throw new Error('项目不存在。');
    return workspace.projectPath;
  }

  /** Prepare a restored file without activating a pane while disk reads are in flight. */
  prepareTab(workspaceId: string): ProjectPreviewSession {
    this.root(workspaceId);
    const id = createId();
    return new ProjectPreviewSession(
      this.state,
      id,
      workspaceId,
      `内容预览 ${this.nextNumber++}`,
      () => this.close(id),
    );
  }

  createTab(workspaceId: string): ProjectPreviewSession {
    const tab = this.prepareTab(workspaceId);
    this.tabs.update((tabs) => [...tabs, tab]);
    this.activate(tab.id);
    return tab;
  }

  activate(tabId = this.activeTab()?.id): void {
    if (!tabId || !this.tabs().some((tab) => tab.id === tabId)) return;
    this.activeTabId.set(tabId);
    this.activation.update((value) => value + 1);
  }

  close(tabId = this.activeTab()?.id): void {
    const tab = this.tabs().find((item) => item.id === tabId);
    if (!tab) return;
    if (tab.editor.dirty()) this.activate(tab.id);
    tab.editor.leave(() => this.remove(tab));
  }

  private remove(tab: ProjectPreviewSession): void {
    const tabs = this.tabs();
    tab.dispose();
    const remaining = tabs.filter((item) => item.id !== tab.id);
    this.tabs.set(remaining);
    if (this.activeTabId() === tab.id) {
      const previousSiblings = tabs.filter((item) => item.workspaceId() === tab.workspaceId());
      const index = previousSiblings.indexOf(tab);
      const siblings = remaining.filter((item) => item.workspaceId() === tab.workspaceId());
      this.activeTabId.set(siblings[Math.min(index, siblings.length - 1)]?.id ?? null);
    }
  }

  private target(workspaceId: string, tabId?: string): ProjectPreviewSession {
    if (!tabId) return this.createTab(workspaceId);
    const tab = this.tabs().find((item) => item.id === tabId && item.workspaceId() === workspaceId);
    if (!tab) throw new Error('预览标签不存在，或不属于指定项目。');
    this.activate(tab.id);
    return tab;
  }

  async browse(
    workspaceId: string,
    path?: string,
    access: PreviewAccess = 'project',
  ): Promise<ProjectPreviewSession> {
    const tab = this.createTab(workspaceId);
    await tab.browse(workspaceId, path, access);
    return tab;
  }

  /** A breadcrumb menu must not navigate the active tab or change its loading/error state. */
  async listPathOptions(workspaceId: string, path: string): Promise<ProjectDirectory> {
    return readDirectory(workspaceId, this.root(workspaceId), path, 'user');
  }

  /** Explicit file opens in the desktop UI. Tree and MCP requests always use the project API. */
  async openUserPath(
    workspaceId: string,
    path: string,
    options: {
      tab?: ProjectPreviewSession;
      workingDirectory?: string;
      line?: number;
      column?: number;
      continuation?: PreviewPathContinuation;
    } = {},
  ): Promise<ProjectPreviewSession> {
    const tab = options.tab ?? this.createTab(workspaceId);
    await tab.openFile(
      workspaceId,
      path,
      options.workingDirectory,
      options.line,
      options.column,
      options.continuation,
      'user',
    );
    return tab;
  }

  /** A tree click never replaces an independently opened preview or a tab navigated elsewhere. */
  async openFromTree(workspaceId: string, path: string, newTab = false): Promise<void> {
    return this.openFromDirectory(workspaceId, path, newTab, 'project');
  }

  async openFromDirectory(workspaceId: string, path: string, newTab = false, access: PreviewAccess = 'user'): Promise<void> {
    const tabs = this.liveTabs().filter(tab => tab.workspaceId() === workspaceId);
    const active = this.activeTab();
    const showing = active?.workspaceId() === workspaceId && active.file()?.path === path
      ? active
      : tabs.find(tab => tab.file()?.path === path || (tab.loading() && tab.failedPath() === path));
    if (!newTab && showing) {
      this.activate(showing.id);
      return;
    }
    const tab = this.createTab(workspaceId);
    // The preview panel owns file errors, retry and external-open actions.
    await tab.openFile(workspaceId, path, undefined, 1, 1, undefined, access).catch(error => {
      if (!tab.error()) throw error;
    });
  }

  async openFile(
    workspaceId: string,
    path: string,
    workingDirectory?: string,
    line = 1,
    column = 1,
    tabId?: string,
    continuation?: PreviewPathContinuation,
  ): Promise<ProjectPreviewSession> {
    const tab = this.target(workspaceId, tabId);
    await tab.openFile(workspaceId, path, workingDirectory, line, column, continuation);
    return tab;
  }

  openUrl(
    value: string,
    workspaceId = this.state.activeWorkspace()?.id ?? '',
    tabId?: string,
  ): ProjectPreviewSession {
    const url = previewUrl(value);
    const tab = this.target(workspaceId, tabId);
    tab.openUrl(url, workspaceId);
    return tab;
  }

  async external(): Promise<void> {
    await this.activeTab()?.external();
  }
}
