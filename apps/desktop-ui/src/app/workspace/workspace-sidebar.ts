import '../core/i18n/about.i18n';
import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  linkedSignal,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import {
  AGENT_ICONS,
  DEFAULT_WORKSPACE_THEME_COLOR,
  normalizeWorkspaceThemeColor,
  TerminalSession,
  Workspace,
} from '../core/models/workspace.models';
import {
  WorkspaceFolder,
  WorkspaceOrganizationData,
  WorkspaceTreeEntry,
  hasSiblingFolderName,
  workspaceChildren,
  workspaceTagCounts,
  canParentFolder,
  type WorkspacePlacement,
  type WorkspaceRef,
  type WorkspaceSortMode,
} from '../core/services/workspace-organization.service';
import { AppearancePreferencesService } from '../core/services/appearance-preferences.service';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { WorkspaceTagEditorComponent } from './workspace-tag-editor';
import { IconComponent } from '../shared/icon/icon';

type MoveDirection = 'first' | 'up' | 'down' | 'last';
type FolderEditor = {
  mode: 'create' | 'rename';
  parentId: string | null;
  folderId?: string;
  value: string;
};

@Component({
  selector: 'app-workspace-sidebar',
  imports: [
    NgTemplateOutlet,
    WorkspaceTagEditorComponent,
    AnchoredMenuDirective,
    IconComponent,
    TranslatePipe,
  ],
  templateUrl: './workspace-sidebar.html',
  styleUrl: './workspace-sidebar.scss',
})
export class WorkspaceSidebarComponent {
  private readonly appearance = inject(AppearancePreferencesService);
  protected readonly shortcuts = inject(WorkbenchShortcutsService);
  protected readonly agentIcons = AGENT_ICONS;
  protected readonly restore = inject(TerminalRestoreService);
  readonly workspaces = input.required<Workspace[]>();
  readonly organization = input<WorkspaceOrganizationData>({
    version: 1,
    folders: [],
    workspaces: {},
  });
  readonly activeWorkspaceId = input<string | null>(null);
  readonly activeTerminalId = input<string | null>(null);
  /** Empty in browser preview, where the footer is left out entirely. */
  readonly appVersion = input('');
  readonly aboutRequested = output<void>();

  readonly workspaceSelected = output<string>();
  readonly terminalSelected = output<{ workspaceId: string; terminalId: string }>();
  readonly favoriteToggled = output<string>();
  readonly editRequested = output<string>();
  readonly directoryOpenRequested = output<string>();
  readonly canOpenDirectory = input(false);
  readonly mergeRequested = output<string>();
  readonly deleteRequested = output<string>();
  readonly placementRequested = output<WorkspacePlacement>();
  readonly sortRequested = output<WorkspaceSortMode>();
  readonly tagsRequested = output<{ workspaceId: string; tags: string[] }>();
  readonly moveRequested = output<{ workspaceId: string; direction: -1 | 1 }>();
  readonly reorderRequested = output<{
    workspaceId: string;
    targetWorkspaceId: string;
    position: 'before' | 'after';
  }>();
  readonly createRequested = output<void>();
  readonly collapseRequested = output<void>();
  readonly folderCreateRequested = output<{ name: string; parentId: string | null }>();
  readonly folderRenameRequested = output<{ folderId: string; name: string }>();
  readonly folderDeleteRequested = output<string>();
  readonly folderToggleRequested = output<string>();
  readonly workspaceFolderRequested = output<{ workspaceId: string; folderId: string | null }>();
  readonly folderMoveRequested = output<{
    folderId: string;
    targetFolderId: string | null;
    position?: 'before' | 'after';
  }>();

  protected readonly openActions = signal<string | null>(null);
  protected readonly openFolderActions = signal<string | null>(null);
  protected readonly agentTitle = signal<{
    id: string;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  protected readonly draggedEntry = signal<WorkspaceRef | null>(null);
  protected readonly dropTarget = signal<{
    kind: 'folder' | 'workspace';
    id: string;
    position: 'before' | 'after' | 'inside';
  } | null>(null);
  protected readonly folderEditor = signal<FolderEditor | null>(null);
  protected readonly folderPendingDeletion = signal<string | null>(null);
  private readonly folderNameInput = viewChild<ElementRef<HTMLInputElement>>('folderNameInput');
  protected readonly search = signal('');
  protected readonly sortMenuOpen = signal(false);
  protected readonly tagEditorOpen = signal(false);
  protected readonly tagsExpanded = signal(false);
  protected readonly tagLimit = signal(2);
  protected readonly sortModes = ['manual', 'folders-first', 'name'] as const;
  protected readonly moves = [
    { dir: 'first', icon: 'move-first' },
    { dir: 'up', icon: 'arrow-up' },
    { dir: 'down', icon: 'arrow-down' },
    { dir: 'last', icon: 'move-last' },
  ] as const;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly tagEditor = viewChild(WorkspaceTagEditorComponent);
  protected readonly sortMode = computed(() => this.organization().sortMode ?? 'manual');
  protected readonly children = computed(() =>
    workspaceChildren(this.organization(), this.workspaces()),
  );
  protected readonly dropIndent = computed(() => {
    const target = this.dropTarget();
    return target
      ? (this.treeEntries().find((row) => row.id === target.id && row.kind === target.kind)
          ?.level ?? 0)
      : 0;
  });
  protected readonly tagFilters = computed(() => workspaceTagCounts(this.organization()));
  protected readonly availableTags = computed(() => this.tagFilters().map((tag) => tag.name));
  protected readonly selectedTags = linkedSignal<string[], string[]>({
    source: this.availableTags,
    computation: (available, previous) =>
      (previous?.value ?? []).filter((tag) => available.includes(tag)),
  });
  protected readonly tagsOpen = computed(
    () => this.tagsExpanded() && this.tagFilters().length > this.tagLimit(),
  );
  protected readonly summarizeTags = computed(
    () => !this.tagsOpen() && this.selectedTags().length > this.tagLimit(),
  );
  protected readonly visibleTags = computed(() => {
    const tags = this.tagFilters();
    if (this.tagsOpen() || tags.length <= this.tagLimit()) return tags;
    const selected = this.selectedTags();
    const chosen = tags.filter((tag) => selected.includes(tag.name));
    const available = tags.filter((tag) => !selected.includes(tag.name));
    return [...chosen, ...available].slice(0, this.tagLimit());
  });
  protected readonly canDropOnRoot = computed(() => {
    const item = this.draggedEntry();
    if (!item || !this.parentId(item)) return false;
    if (item.kind === 'workspace') return true;
    const folder = this.organization().folders.find((f) => f.id === item.id);
    return !!folder && this.canMoveFolderTo(folder, null);
  });
  protected readonly filtering = computed(
    () => !!this.search().trim() || !!this.selectedTags().length,
  );
  protected readonly manualPlacement = computed(
    () => !this.filtering() && this.sortMode() !== 'name',
  );
  private readonly searchCollapsed = linkedSignal({
    source: () => [this.search(), this.selectedTags()],
    computation: () => new Set<string>(),
  });

  constructor() {
    effect(() => this.tagEditor()?.focus());
    effect((cleanup) => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => {
        const width = entry.contentRect.width;
        // Reserve the expand, clear and sort controls even before a tag is selected.
        // Keeping the same number of slots prevents the buttons jumping under the pointer.
        this.tagLimit.set(Math.max(1, Math.min(5, Math.floor((width - 96) / 80))));
      });
      observer.observe(this.host.nativeElement);
      cleanup(() => observer.disconnect());
    });
    effect(() => {
      const input = this.folderNameInput()?.nativeElement;
      input?.focus();
      input?.select();
    });
  }

  protected showAgentTitle(event: FocusEvent | PointerEvent, terminal: TerminalSession): void {
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    if (
      event.type === 'focus'
        ? !target.matches(':focus-visible')
        : (event as PointerEvent).pointerType !== 'mouse'
    ) {
      return;
    }
    const bounds = target.getBoundingClientRect();
    this.agentTitle.set({
      id: terminal.id,
      label: terminal.name,
      x: Math.max(8, Math.min(bounds.left - 4, window.innerWidth - 248)),
      y: bounds.top - 6,
    });
  }

  @HostListener('window:resize')
  protected hideAgentTitle(): void {
    this.agentTitle.set(null);
  }

  protected readonly folderOptions = computed(() => {
    const options: { id: string; label: string }[] = [];
    const walk = (parentId: string | null, path: string[]): void => {
      for (const item of this.children().get(parentId) ?? []) {
        if (item.kind !== 'folder') continue;
        const names = [...path, item.folder.name];
        options.push({ id: item.id, label: names.join(' / ') });
        walk(item.id, names);
      }
    };
    walk(null, []);
    return options;
  });

  protected readonly folderNameError = computed(() => {
    const editor = this.folderEditor();
    return editor?.value.trim() &&
      hasSiblingFolderName(
        this.organization().folders,
        editor.value,
        editor.parentId,
        editor.folderId,
      )
      ? 'workspace.folderNameExists'
      : null;
  });

  protected canMoveFolderTo(folder: WorkspaceFolder, parentId: string | null): boolean {
    return canParentFolder(this.organization().folders, folder, parentId);
  }

  protected moveFolderFromMenu(folderId: string, event: Event): void {
    this.folderMoveRequested.emit({
      folderId,
      targetFolderId: (event.target as HTMLSelectElement).value || null,
    });
    this.openFolderActions.set(null);
  }

  protected moveWorkspaceFromMenu(workspaceId: string, event: Event): void {
    this.workspaceFolderRequested.emit({
      workspaceId,
      folderId: (event.target as HTMLSelectElement).value || null,
    });
    this.openActions.set(null);
  }

  protected selectWorkspaceFromCard(event: MouseEvent, workspaceId: string): void {
    if (event.target instanceof Element && event.target.closest('button')) {
      return;
    }
    this.openActions.set(null);
    this.workspaceSelected.emit(workspaceId);
  }

  protected toggleFolderActions(folderId: string): void {
    this.openActions.set(null);
    this.folderPendingDeletion.set(null);
    this.openFolderActions.update((id) => (id === folderId ? null : folderId));
  }

  protected toggleWorkspaceActions(workspaceId: string): void {
    this.tagEditorOpen.set(false);
    this.openFolderActions.set(null);
    this.folderPendingDeletion.set(null);
    this.openActions.update((id) => (id === workspaceId ? null : workspaceId));
  }

  @HostListener('document:pointerdown', ['$event'])
  protected closeMenusOnOutsidePointer(event: PointerEvent): void {
    if (
      event.target instanceof Element &&
      !event.target.closest('.workspace-actions, .workspace-more, .sort-toggle')
    ) {
      this.closeMenus();
    }
  }

  @HostListener('document:keydown.escape')
  protected closeMenus(): void {
    this.sortMenuOpen.set(false);
    this.tagEditorOpen.set(false);
    this.openActions.set(null);
    this.openFolderActions.set(null);
    this.folderPendingDeletion.set(null);
  }

  protected showSortMenu(): void {
    const open = !this.sortMenuOpen();
    this.closeMenus();
    this.sortMenuOpen.set(open);
  }

  protected selectSort(mode: WorkspaceSortMode, button: HTMLButtonElement): void {
    this.closeMenus();
    this.sortRequested.emit(mode);
    button.focus();
  }

  protected clearFilters(): void {
    this.search.set('');
    this.selectedTags.set([]);
    this.tagsExpanded.set(false);
  }

  protected saveTags(workspaceId: string): void {
    const editor = this.tagEditor();
    if (!editor) return;
    this.tagsRequested.emit({ workspaceId, tags: editor.value() });
    this.closeMenus();
  }

  protected toggleFolder(folderId: string): void {
    if (!this.filtering()) {
      this.folderToggleRequested.emit(folderId);
      return;
    }
    // Search expansion is temporary. Do not change the user's saved collapse state.
    this.searchCollapsed.update((set) => {
      const next = new Set(set);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  protected isCollapsed(folder: WorkspaceFolder): boolean {
    return this.filtering() ? this.searchCollapsed().has(folder.id) : folder.collapsed;
  }

  protected readonly treeEntries = computed(() => {
    const query = this.search().trim().toLocaleLowerCase();
    const tags = this.selectedTags();
    const children = this.children();
    const walk = (
      parent: string | null,
      level: number,
      path: string,
    ): { rows: WorkspaceTreeEntry[]; count: number } => {
      const rows: WorkspaceTreeEntry[] = [];
      let count = 0;
      for (const child of children.get(parent) ?? []) {
        if (child.kind === 'workspace') {
          const workspace = child.workspace;
          const labels = this.workspaceTags(workspace);
          if (!tags.every((tag) => labels.includes(tag))) continue;
          if (
            query &&
            ![workspace.name, workspace.projectPath, ...labels, path]
              .join(' ')
              .toLocaleLowerCase()
              .includes(query)
          )
            continue;
          rows.push({ kind: 'workspace', id: child.id, level, workspace });
          count++;
          continue;
        }
        const folder = child.folder;
        const fullPath = (path + ' ' + folder.name).trim();
        const nested = walk(child.id, level + 1, fullPath);
        if (tags.length && !nested.count) continue;
        if (query && !nested.rows.length && !fullPath.toLocaleLowerCase().includes(query)) continue;
        rows.push({ kind: 'folder', id: child.id, level, folder, count: nested.count });
        count += nested.count;
        if (!this.isCollapsed(folder)) rows.push(...nested.rows);
      }
      return { rows, count };
    };
    return walk(null, 0, '').rows;
  });

  protected readonly dropAfterRow = computed(() => {
    const target = this.dropTarget();
    if (!target || target.position !== 'after') return null;
    const rows = this.treeEntries();
    let i = rows.findIndex((row) => row.id === target.id && row.kind === target.kind);
    if (i < 0) return null;
    const level = rows[i].level;
    while (i + 1 < rows.length && rows[i + 1].level > level) i++;
    return rows[i];
  });

  protected editTags(workspaceId: string): void {
    this.closeMenus();
    this.openActions.set(workspaceId);
    this.tagEditorOpen.set(true);
  }

  protected workspaceColor(workspace: Workspace): string {
    const color = normalizeWorkspaceThemeColor(workspace.themeColor);
    return color === DEFAULT_WORKSPACE_THEME_COLOR ? this.appearance.presetAccent() : color;
  }

  protected workspaceIcon(workspace: Workspace): string {
    return this.organization().workspaces[workspace.id]?.icon ?? 'folder';
  }

  protected workspaceTags(workspace: Workspace): string[] {
    return this.organization().workspaces[workspace.id]?.tags ?? [];
  }

  protected previewTags(tags: string[], limit: number): string[] {
    const selected = this.selectedTags();
    if (!selected.length || tags.length <= limit) return tags;
    return [
      ...tags.filter((tag) => selected.includes(tag)),
      ...tags.filter((tag) => !selected.includes(tag)),
    ];
  }

  protected agentTerminals(workspace: Workspace): TerminalSession[] {
    return workspace.terminals.filter((terminal) => terminal.agentType !== 'shell');
  }

  protected toggleTag(tag: string): void {
    const selected = this.selectedTags();
    this.selectedTags.set(
      selected.includes(tag) ? selected.filter((item) => item !== tag) : [...selected, tag],
    );
  }

  protected startEntryDrag(event: DragEvent, kind: 'folder' | 'workspace', id: string): void {
    this.closeMenus();
    this.draggedEntry.set({ kind, id });
    this.dropTarget.set(null);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', `${kind}:${id}`);
    }
  }

  protected dragOverEntry(event: DragEvent, kind: 'folder' | 'workspace', id: string): void {
    const dragged = this.draggedEntry();
    if (!dragged || (dragged.kind === kind && dragged.id === id)) {
      this.dropTarget.set(null);
      return;
    }
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = (event.clientY - bounds.top) / (bounds.height || 1);
    const allowEdge =
      this.manualPlacement() && (this.sortMode() !== 'folders-first' || kind === dragged.kind);
    const inside = kind === 'folder' && (!allowEdge || (ratio >= 0.28 && ratio <= 0.72));
    const parent = inside ? id : this.parentId({ kind, id });
    const source = this.organization().folders.find((folder) => folder.id === dragged.id);
    if (
      (!inside && !allowEdge) ||
      (dragged.kind === 'folder' && (!source || !this.canMoveFolderTo(source, parent)))
    ) {
      this.dropTarget.set(null);
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropTarget.set({
      kind,
      id,
      position: inside ? 'inside' : ratio < 0.5 ? 'before' : 'after',
    });
  }

  protected leaveEntry(event: DragEvent): void {
    const row = event.currentTarget as HTMLElement;
    if (row.dataset['key'] !== this.dropTarget()?.id) return;
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    this.dropTarget.set(null);
  }

  protected dropOnWorkspace(event: DragEvent, targetWorkspaceId: string): void {
    const dragged = this.draggedEntry();
    const target = this.dropTarget();
    this.endDrag();
    if (
      !dragged ||
      !target ||
      target.kind !== 'workspace' ||
      target.position === 'inside' ||
      target.id !== targetWorkspaceId
    ) {
      return;
    }
    event.preventDefault();
    if (dragged.kind === 'folder') {
      this.placementRequested.emit({
        moved: dragged,
        target: { kind: 'workspace', id: targetWorkspaceId },
        position: target.position,
      });
      return;
    }
    this.reorderRequested.emit({
      workspaceId: dragged.id,
      targetWorkspaceId,
      position: target.position,
    });
  }

  protected dropOnFolder(event: DragEvent, folderId: string): void {
    const dragged = this.draggedEntry();
    const target = this.dropTarget();
    this.endDrag();
    if (!dragged || !target || target.kind !== 'folder' || target.id !== folderId) return;
    event.preventDefault();
    if (dragged.kind === 'workspace') {
      if (target.position === 'inside')
        this.workspaceFolderRequested.emit({ workspaceId: dragged.id, folderId });
      else
        this.placementRequested.emit({
          moved: dragged,
          target: { kind: 'folder', id: folderId },
          position: target.position,
        });

      return;
    }
    this.folderMoveRequested.emit({
      folderId: dragged.id,
      targetFolderId: folderId,
      position: target.position === 'inside' ? undefined : target.position,
    });
  }

  protected dropOnRoot(event: DragEvent): void {
    if (!this.canDropOnRoot()) return;
    event.preventDefault();
    const dragged = this.draggedEntry();
    this.endDrag();
    if (!dragged) return;
    if (dragged.kind === 'workspace') {
      this.workspaceFolderRequested.emit({ workspaceId: dragged.id, folderId: null });
    } else {
      this.folderMoveRequested.emit({ folderId: dragged.id, targetFolderId: null });
    }
  }

  protected endDrag(): void {
    this.draggedEntry.set(null);
    this.dropTarget.set(null);
  }

  protected beginFolderCreate(parentId: string | null = null): void {
    this.closeMenus();
    this.folderEditor.set({ mode: 'create', parentId, value: '' });
  }

  protected beginFolderRename(folder: WorkspaceFolder): void {
    this.closeMenus();
    this.folderEditor.set({
      mode: 'rename',
      parentId: folder.parentId,
      folderId: folder.id,
      value: folder.name,
    });
  }

  protected updateFolderEditor(event: Event): void {
    const editor = this.folderEditor();
    if (editor)
      this.folderEditor.set({ ...editor, value: (event.target as HTMLInputElement).value });
  }

  protected updateFolderParent(event: Event): void {
    const editor = this.folderEditor();
    if (editor)
      this.folderEditor.set({
        ...editor,
        parentId: (event.target as HTMLSelectElement).value || null,
      });
  }

  protected submitFolderEditor(): void {
    const editor = this.folderEditor();
    const name = editor?.value.trim();
    if (!editor || !name || this.folderNameError()) return;
    if (editor.mode === 'create') {
      this.folderCreateRequested.emit({ name, parentId: editor.parentId });
    } else if (editor.folderId) {
      this.folderRenameRequested.emit({ folderId: editor.folderId, name });
    }
    this.folderEditor.set(null);
    this.clearFilters();
    requestAnimationFrame(() => {
      const saved = this.organization().folders.find(
        (folder) => folder.parentId === editor.parentId && folder.name === name,
      );
      if (!saved) return;
      const button = Array.from(
        this.host.nativeElement.querySelectorAll<HTMLButtonElement>('.folder-item'),
      ).find((item) => item.dataset['id'] === saved.id);
      button?.focus({ preventScroll: true });
      button?.closest('.folder-entry')?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  protected cancelFolderEditor(): void {
    this.folderEditor.set(null);
  }

  private parentId(item: WorkspaceRef): string | null {
    const data = this.organization();
    return item.kind === 'workspace'
      ? (data.workspaces[item.id]?.folderId ?? null)
      : (data.folders.find((f) => f.id === item.id)?.parentId ?? null);
  }

  protected placement(item: WorkspaceRef, direction: MoveDirection): WorkspacePlacement | null {
    if (!this.manualPlacement()) return null;
    const siblings = (this.children().get(this.parentId(item)) ?? []).filter(
      (peer) => this.sortMode() !== 'folders-first' || peer.kind === item.kind,
    );
    const index = siblings.findIndex((peer) => peer.kind === item.kind && peer.id === item.id);
    const destination =
      direction === 'first'
        ? 0
        : direction === 'last'
          ? siblings.length - 1
          : index + (direction === 'up' ? -1 : 1);
    const target = siblings[destination];
    if (index < 0 || !target || destination === index) return null;
    return {
      moved: { kind: item.kind, id: item.id },
      target: { kind: target.kind, id: target.id },
      position: destination < index ? 'before' : 'after',
    };
  }

  protected shiftItem(item: WorkspaceRef, direction: MoveDirection, button: HTMLElement): void {
    const placement = this.placement(item, direction);
    if (!placement) return;
    this.closeMenus();
    if (item.kind === 'workspace' && (direction === 'up' || direction === 'down')) {
      this.moveRequested.emit({ workspaceId: item.id, direction: direction === 'up' ? -1 : 1 });
    } else this.placementRequested.emit(placement);
    requestAnimationFrame(() => {
      if (!button.isConnected) return;
      button.focus({ preventScroll: true });
      button.scrollIntoView?.({ block: 'nearest' });
    });
  }

  protected moveWithKeyboard(event: KeyboardEvent, item: WorkspaceRef): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const keys: Record<string, MoveDirection> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      Home: 'first',
      End: 'last',
    };
    const direction = keys[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    this.shiftItem(item, direction, event.currentTarget as HTMLElement);
  }

  protected requestActiveWorkspaceMerge(): void {
    const workspaceId = this.activeWorkspaceId();
    if (workspaceId && this.workspaces().length > 1) {
      this.mergeRequested.emit(workspaceId);
    }
  }
}
