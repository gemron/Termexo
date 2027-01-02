import { computed, Injectable, signal } from '@angular/core';

import { WORKSPACE_ICON_OPTIONS, Workspace } from '../models/workspace.models';

const STORAGE_KEY = 'termexo.workspace-organization.v1';

export interface WorkspaceFolder {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  collapsed: boolean;
}

export interface WorkspaceOrganizationEntry {
  folderId: string | null;
  tags: string[];
  icon: string | null;
  sortOrder: number;
}

export type WorkspaceSortMode = 'manual' | 'folders-first' | 'name';
export type WorkspaceRef = { kind: 'workspace' | 'folder'; id: string };
export interface WorkspacePlacement {
  moved: WorkspaceRef;
  target: WorkspaceRef;
  position: 'before' | 'after';
}

export interface WorkspaceOrganizationData {
  sortMode?: WorkspaceSortMode;
  version: 1;
  folders: WorkspaceFolder[];
  workspaces: Record<string, WorkspaceOrganizationEntry>;
}

export interface WorkspaceTreeEntry {
  kind: 'folder' | 'workspace';
  id: string;
  level: number;
  count?: number;
  folder?: WorkspaceFolder;
  workspace?: Workspace;
}

interface SiblingItem {
  kind: 'folder' | 'workspace';
  id: string;
  sortOrder: number;
}

function emptyOrganization(): WorkspaceOrganizationData {
  return { version: 1, folders: [], workspaces: {} };
}

function folderIdFor(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizeEntry(value: unknown, fallbackOrder: number): WorkspaceOrganizationEntry {
  const raw =
    value && typeof value === 'object' ? (value as Partial<WorkspaceOrganizationEntry>) : {};
  const tags = Array.isArray(raw.tags)
    ? [
        ...new Set(
          raw.tags
            .filter((tag): tag is string => typeof tag === 'string')
            .map((tag) => tag.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  return {
    folderId: folderIdFor(raw.folderId),
    tags,
    icon:
      typeof raw.icon === 'string' &&
      (WORKSPACE_ICON_OPTIONS as readonly string[]).includes(raw.icon)
        ? raw.icon
        : null,
    sortOrder: Number.isFinite(raw.sortOrder) ? Number(raw.sortOrder) : fallbackOrder,
  };
}

function normalizeOrganization(value: unknown): WorkspaceOrganizationData {
  if (!value || typeof value !== 'object') return emptyOrganization();
  const raw = value as Partial<WorkspaceOrganizationData>;
  const folders = Array.isArray(raw.folders)
    ? raw.folders
        .filter(
          (folder): folder is WorkspaceFolder =>
            !!folder &&
            typeof folder.id === 'string' &&
            typeof folder.name === 'string' &&
            folder.name.trim().length > 0,
        )
        .map((folder, index) => ({
          id: folder.id,
          name: folder.name.trim(),
          parentId: folderIdFor(folder.parentId),
          sortOrder: Number.isFinite(folder.sortOrder) ? Number(folder.sortOrder) : index,
          collapsed: folder.collapsed === true,
        }))
    : [];
  const folderIds = new Set(folders.map((folder) => folder.id));
  for (const folder of folders) {
    if (!folder.parentId || !folderIds.has(folder.parentId) || folder.parentId === folder.id) {
      folder.parentId = null;
      continue;
    }
    const visited = new Set([folder.id]);
    let parentId: string | null = folder.parentId;
    while (parentId) {
      if (visited.has(parentId)) {
        folder.parentId = null;
        break;
      }
      visited.add(parentId);
      parentId = folders.find((candidate) => candidate.id === parentId)?.parentId ?? null;
    }
  }
  const workspaces: Record<string, WorkspaceOrganizationEntry> = {};
  if (raw.workspaces && typeof raw.workspaces === 'object') {
    for (const [id, entry] of Object.entries(raw.workspaces)) {
      workspaces[id] = normalizeEntry(entry, 0);
      if (workspaces[id].folderId && !folderIds.has(workspaces[id].folderId!)) {
        workspaces[id].folderId = null;
      }
    }
  }
  const sortMode =
    raw.sortMode === 'name' || raw.sortMode === 'folders-first' ? raw.sortMode : 'manual';
  return { version: 1, folders, workspaces, sortMode };
}

function createFolderId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `folder-${Date.now().toString(36)}-${random}`;
}

export function hasSiblingFolderName(
  folders: readonly WorkspaceFolder[],
  name: string,
  parentId: string | null,
  exceptId?: string,
): boolean {
  const normalized = name.trim().toLowerCase();
  return folders.some(
    (folder) =>
      folder.id !== exceptId &&
      folder.parentId === parentId &&
      folder.name.trim().toLowerCase() === normalized,
  );
}

export function workspaceTagCounts(data: WorkspaceOrganizationData) {
  const counts = new Map<string, number>();
  for (const entry of Object.values(data.workspaces)) {
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => byName.compare(a.name, b.name));
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Keep the stored manual order separate from the order currently shown in each folder. */
export function workspaceChildren(data: WorkspaceOrganizationData, workspaces: Workspace[]) {
  type Child = { sortOrder: number; id: string } & (
    { kind: 'folder'; folder: WorkspaceFolder } | { kind: 'workspace'; workspace: Workspace }
  );
  const groups = new Map<string | null, Child[]>();
  const add = (parentId: string | null, child: Child) => {
    const group = groups.get(parentId);
    if (group) group.push(child);
    else groups.set(parentId, [child]);
  };
  for (const folder of data.folders) {
    add(folder.parentId, { kind: 'folder', id: folder.id, sortOrder: folder.sortOrder, folder });
  }
  for (const workspace of workspaces) {
    const meta = data.workspaces[workspace.id];
    add(meta?.folderId ?? null, {
      kind: 'workspace',
      id: workspace.id,
      sortOrder: meta?.sortOrder ?? workspace.sortOrder ?? 0,
      workspace,
    });
  }
  const name = (item: Child) => (item.kind === 'folder' ? item.folder.name : item.workspace.name);
  for (const group of groups.values()) {
    group.sort((a, b) => {
      if (data.sortMode === 'folders-first' && a.kind !== b.kind)
        return a.kind === 'folder' ? -1 : 1;
      if (data.sortMode === 'name')
        return byName.compare(name(a), name(b)) || a.sortOrder - b.sortOrder;
      return a.sortOrder - b.sortOrder;
    });
  }
  return groups;
}

export function canParentFolder(
  folders: WorkspaceFolder[],
  folder: WorkspaceFolder,
  parentId: string | null,
): boolean {
  if (hasSiblingFolderName(folders, folder.name, parentId, folder.id)) return false;
  const seen = new Set([folder.id]);
  let ancestor = parentId;
  while (ancestor) {
    if (seen.has(ancestor)) return false;
    seen.add(ancestor);
    const parent = folders.find((item) => item.id === ancestor);
    if (!parent) return false;
    ancestor = parent.parentId;
  }
  return true;
}

@Injectable({ providedIn: 'root' })
export class WorkspaceOrganizationService {
  private readonly organizationState = signal<WorkspaceOrganizationData>(emptyOrganization());
  readonly organization = this.organizationState.asReadonly();
  readonly folders = computed(() => this.organizationState().folders);
  readonly tags = computed(() =>
    workspaceTagCounts(this.organizationState()).map((tag) => tag.name),
  );

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if (event.key === STORAGE_KEY && event.newValue) {
          try {
            this.organizationState.set(normalizeOrganization(JSON.parse(event.newValue)));
          } catch {
            // An invalid update from another preview tab must not discard this tab's in-memory data.
          }
        }
      });
    }
  }

  initialize(workspaces: Workspace[]): void {
    let stored: WorkspaceOrganizationData;
    try {
      const value = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
      stored = value ? normalizeOrganization(JSON.parse(value)) : emptyOrganization();
    } catch {
      stored = emptyOrganization();
    }

    const knownIds = new Set(workspaces.map((workspace) => workspace.id));
    const entries: Record<string, WorkspaceOrganizationEntry> = {};
    for (const [id, entry] of Object.entries(stored.workspaces)) {
      if (knownIds.has(id)) entries[id] = entry;
    }
    workspaces.forEach((workspace, index) => {
      entries[workspace.id] ??= normalizeEntry(undefined, workspace.sortOrder ?? index);
    });

    const next = { ...stored, workspaces: entries };
    this.organizationState.set(next);
    this.persist(next);
  }

  entryFor(workspaceId: string): WorkspaceOrganizationEntry {
    return (
      this.organizationState().workspaces[workspaceId] ??
      normalizeEntry(undefined, Number.MAX_SAFE_INTEGER)
    );
  }

  setSortMode(sortMode: WorkspaceSortMode): void {
    const current = this.organizationState();
    if (current.sortMode !== sortMode) this.commit({ ...current, sortMode });
  }

  orderWorkspaces(workspaces: Workspace[]): Workspace[] {
    const groups = workspaceChildren(this.organizationState(), workspaces);
    const ordered: Workspace[] = [];
    const visit = (parentId: string | null): void => {
      for (const item of groups.get(parentId) ?? []) {
        if (item.kind === 'folder') visit(item.id);
        else ordered.push(item.workspace);
      }
    };
    visit(null);
    return ordered;
  }

  folderPath(folderId: string | null): string[] {
    const folders = this.organizationState().folders;
    const path: string[] = [];
    let current = folderId ? folders.find((folder) => folder.id === folderId) : undefined;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      path.unshift(current.name);
      current = current.parentId
        ? folders.find((folder) => folder.id === current!.parentId)
        : undefined;
    }
    return path;
  }

  ensureWorkspaces(workspaces: Workspace[]): void {
    const current = this.organizationState();
    let changed = false;
    const entries = { ...current.workspaces };
    let nextOrder = (this.siblingItems(current, null).at(-1)?.sortOrder ?? -1) + 1;
    workspaces.forEach((workspace) => {
      if (!(workspace.id in entries)) {
        entries[workspace.id] = normalizeEntry(undefined, nextOrder++);
        changed = true;
      }
    });
    for (const id of Object.keys(entries)) {
      if (!workspaces.some((workspace) => workspace.id === id)) {
        delete entries[id];
        changed = true;
      }
    }
    if (changed) this.commit({ ...current, workspaces: entries });
  }

  updateWorkspace(workspaceId: string, patch: { tags?: string[]; icon?: string | null }): void {
    const current = this.organizationState();
    const entry = this.entryFor(workspaceId);
    const nextEntry = normalizeEntry({ ...entry, ...patch }, entry.sortOrder);
    this.commit({
      ...current,
      workspaces: { ...current.workspaces, [workspaceId]: nextEntry },
    });
  }

  createFolder(name: string, parentId: string | null = null): WorkspaceFolder | null {
    const normalizedName = name.trim();
    const current = this.organizationState();
    if (
      !normalizedName ||
      hasSiblingFolderName(current.folders, normalizedName, parentId) ||
      (parentId && !current.folders.some((folder) => folder.id === parentId))
    ) {
      return null;
    }
    const siblings = this.siblingItems(current, parentId);
    const folder: WorkspaceFolder = {
      id: createFolderId(),
      name: normalizedName,
      parentId,
      sortOrder: (siblings.at(-1)?.sortOrder ?? -1) + 1,
      collapsed: false,
    };
    this.commit(
      this.expandAncestors({ ...current, folders: [...current.folders, folder] }, parentId),
    );
    return folder;
  }

  renameFolder(folderId: string, name: string): boolean {
    const normalizedName = name.trim();
    if (!normalizedName) return false;
    const current = this.organizationState();
    const folder = current.folders.find((folder) => folder.id === folderId);
    if (!folder || hasSiblingFolderName(current.folders, normalizedName, folder.parentId, folderId))
      return false;
    this.commit({
      ...current,
      folders: current.folders.map((folder) =>
        folder.id === folderId ? { ...folder, name: normalizedName } : folder,
      ),
    });
    return true;
  }

  toggleFolder(folderId: string): void {
    const current = this.organizationState();
    this.commit({
      ...current,
      folders: current.folders.map((folder) =>
        folder.id === folderId ? { ...folder, collapsed: !folder.collapsed } : folder,
      ),
    });
  }

  deleteFolder(folderId: string): boolean {
    const current = this.organizationState();
    const removed = current.folders.find((folder) => folder.id === folderId);
    if (!removed) return false;
    const folders = current.folders
      .filter((folder) => folder.id !== folderId)
      .map((folder) =>
        folder.parentId === folderId ? { ...folder, parentId: removed.parentId } : folder,
      );
    const workspaces = { ...current.workspaces };
    for (const [id, entry] of Object.entries(workspaces)) {
      if (entry.folderId === folderId) {
        workspaces[id] = { ...entry, folderId: removed.parentId };
      }
    }
    const reparented = { ...current, folders, workspaces };
    const previousContents = this.siblingItems(current, folderId);
    const parentContents = this.siblingItems(current, removed.parentId).flatMap((item) =>
      item.kind === 'folder' && item.id === folderId ? previousContents : [item],
    );
    const next = this.applySiblingOrder(reparented, removed.parentId, parentContents);
    this.commit(next);
    return true;
  }

  moveWorkspaceToFolder(workspaceId: string, folderId: string | null): boolean {
    return this.place({ kind: 'workspace', id: workspaceId }, folderId);
  }

  reorderWorkspace(
    workspaceId: string,
    targetWorkspaceId: string,
    position: 'before' | 'after',
    allWorkspaces: Workspace[],
  ): boolean {
    if (!allWorkspaces.some((w) => w.id === targetWorkspaceId)) return false;
    return this.reorderEntry({
      moved: { kind: 'workspace', id: workspaceId },
      target: { kind: 'workspace', id: targetWorkspaceId },
      position,
    });
  }

  moveWorkspace(workspaceId: string, direction: -1 | 1, allWorkspaces: Workspace[]): boolean {
    const current = this.organizationState();
    const entry = current.workspaces[workspaceId];
    if (!entry) return false;
    const siblings = (workspaceChildren(current, allWorkspaces).get(entry.folderId) ?? []).filter(
      (item) => current.sortMode !== 'folders-first' || item.kind === 'workspace',
    );
    const index = siblings.findIndex(
      (item) => item.kind === 'workspace' && item.id === workspaceId,
    );
    const target = siblings[index + direction];
    if (index < 0 || !target) return false;
    return this.reorderEntry({
      moved: { kind: 'workspace', id: workspaceId },
      target,
      position: direction < 0 ? 'before' : 'after',
    });
  }

  moveFolder(
    folderId: string,
    targetFolderId: string | null,
    position?: 'before' | 'after',
  ): boolean {
    const moved = { kind: 'folder' as const, id: folderId };
    return targetFolderId && position
      ? this.reorderEntry({ moved, target: { kind: 'folder', id: targetFolderId }, position })
      : this.place(moved, targetFolderId);
  }

  reorderEntry(placement: WorkspacePlacement): boolean {
    const { moved, target } = placement;
    const data = this.organizationState();
    if (
      data.sortMode === 'name' ||
      (data.sortMode === 'folders-first' && moved.kind !== target.kind)
    )
      return false;
    const parentId = this.parentOf(data, target);
    return parentId !== undefined && this.place(moved, parentId, placement);
  }

  private parentOf(data: WorkspaceOrganizationData, item: WorkspaceRef): string | null | undefined {
    return item.kind === 'folder'
      ? data.folders.find((folder) => folder.id === item.id)?.parentId
      : data.workspaces[item.id]?.folderId;
  }

  /** Resolve a drop against the original siblings before changing either parent's order. */
  private place(
    moved: WorkspaceRef,
    parentId: string | null,
    placement?: WorkspacePlacement,
  ): boolean {
    const current = this.organizationState();
    const from = this.parentOf(current, moved);
    if (from === undefined || (!placement && from === parentId)) return false;
    if (parentId && !current.folders.some((f) => f.id === parentId)) return false;
    if (moved.kind === 'folder') {
      const folder = current.folders.find((f) => f.id === moved.id)!;
      if (!canParentFolder(current.folders, folder, parentId)) return false;
    }
    const siblings = this.siblingItems(current, parentId);
    const oldIndex = siblings.findIndex((item) => item.kind === moved.kind && item.id === moved.id);
    if (oldIndex >= 0) siblings.splice(oldIndex, 1);
    let index = siblings.length;
    if (placement) {
      const { target, position } = placement;
      const anchor = siblings.findIndex(
        (item) => item.kind === target.kind && item.id === target.id,
      );
      if (anchor < 0) return false;
      index = anchor + (position === 'after' ? 1 : 0);
    }
    if (oldIndex === index) return false;
    siblings.splice(index, 0, { kind: moved.kind, id: moved.id, sortOrder: index });
    let next = current;
    if (from !== parentId) {
      const { folders, workspaces } = current;
      next =
        moved.kind === 'folder'
          ? {
              ...current,
              folders: folders.map((f) => (f.id === moved.id ? { ...f, parentId } : f)),
            }
          : {
              ...current,
              workspaces: {
                ...workspaces,
                [moved.id]: { ...workspaces[moved.id], folderId: parentId },
              },
            };
      next = this.renumberParent(next, from);
    }
    this.commit(this.expandAncestors(this.applySiblingOrder(next, parentId, siblings), parentId));
    return true;
  }

  private expandAncestors(
    data: WorkspaceOrganizationData,
    folderId: string | null,
  ): WorkspaceOrganizationData {
    const ancestors = new Set<string>();
    let current = folderId;
    while (current && !ancestors.has(current)) {
      ancestors.add(current);
      current = data.folders.find((folder) => folder.id === current)?.parentId ?? null;
    }
    return {
      ...data,
      folders: data.folders.map((folder) =>
        ancestors.has(folder.id) ? { ...folder, collapsed: false } : folder,
      ),
    };
  }

  moveFolderToRoot(folderId: string): boolean {
    return this.moveFolder(folderId, null);
  }

  private renumberParent(
    data: WorkspaceOrganizationData,
    parentId: string | null,
  ): WorkspaceOrganizationData {
    return this.applySiblingOrder(data, parentId, this.siblingItems(data, parentId));
  }

  private applySiblingOrder(
    data: WorkspaceOrganizationData,
    parentId: string | null,
    siblings: SiblingItem[],
  ): WorkspaceOrganizationData {
    const order = new Map(siblings.map((item, index) => [`${item.kind}:${item.id}`, index]));
    return {
      ...data,
      folders: data.folders.map((folder) =>
        folder.parentId === parentId
          ? { ...folder, sortOrder: order.get(`folder:${folder.id}`) ?? folder.sortOrder }
          : folder,
      ),
      workspaces: Object.fromEntries(
        Object.entries(data.workspaces).map(([id, entry]) => [
          id,
          entry.folderId === parentId
            ? { ...entry, sortOrder: order.get(`workspace:${id}`) ?? entry.sortOrder }
            : entry,
        ]),
      ),
    };
  }

  private siblingItems(data: WorkspaceOrganizationData, parentId: string | null): SiblingItem[] {
    return [
      ...data.folders
        .filter((folder) => folder.parentId === parentId)
        .map((folder) => ({ kind: 'folder' as const, id: folder.id, sortOrder: folder.sortOrder })),
      ...Object.entries(data.workspaces)
        .filter(([, entry]) => entry.folderId === parentId)
        .map(([id, entry]) => ({ kind: 'workspace' as const, id, sortOrder: entry.sortOrder })),
    ].sort((left, right) => left.sortOrder - right.sortOrder);
  }

  private commit(next: WorkspaceOrganizationData): void {
    const normalized = normalizeOrganization(next);
    this.organizationState.set(normalized);
    this.persist(normalized);
  }

  private persist(data: WorkspaceOrganizationData): void {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      }
    } catch {
      // The current session keeps working when browser storage is unavailable.
    }
  }
}
