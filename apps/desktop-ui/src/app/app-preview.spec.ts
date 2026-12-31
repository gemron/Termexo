import type { WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { AppStateService } from './core/services/app-state.service';
import { ProjectPreviewService } from './core/services/project-preview.service';
import { WorkbenchShortcutsService } from './core/services/workbench-shortcuts.service';
import { WorkspaceRepository } from './core/services/workspace.repository';
import type { DockTab, TabAction, TabDrop, WorkbenchDock } from './workbench/workbench-dock';

interface PreviewFlow {
  remoteMode: boolean;
  dock: WorkbenchDock;
  dockTabs(): DockTab[];
  handleDockAction(event: TabAction): void;
  moveDockTab(event: TabDrop): void;
  requestCloseView(id: string): void;
  openWorkspaceDelete(id: string): void;
  confirmWorkspaceDelete(): Promise<void>;
  openWorkspaceMerge(id: string): void;
  confirmWorkspaceMerge(target: string): Promise<void>;
  pendingTerminalClose(): string | null;
  cancelCloseTerminal(): void;
  reopenTerminals(): void;
  workspaceView: WritableSignal<'terminal' | 'tasks' | 'git' | 'preview' | 'common-actions' | 'sessions'>;
  terminalFocusMode(): boolean;
  visibleTerminalIds(): string[];
  toggleTerminalFocus(id: string): void;
  toggleTerminalLayoutFill(id: string): void;
  workspaceTools(): readonly { tool: string }[];
  toggleWorkspaceTool(tool: 'common-actions' | 'tasks' | 'git' | 'sessions'): void;
  selectWorkspaceTool(tool: 'common-actions' | 'tasks' | 'git' | 'sessions'): void;
  closeWorkspaceTool(tool: 'common-actions' | 'tasks' | 'git' | 'sessions'): void;
  selectTerminal(id: string): void;
  openProjectPreview(): Promise<void>;
  workspaceMainWidth: WritableSignal<number>;
  preferredFilesWidth: WritableSignal<number>;
  filesWidth(): number;
  rightDockWidth(): number;
  saveFilesWidth(reset?: boolean): void;
  workspaceWithInspectorWidth: WritableSignal<number>;
  inspectorOpen: WritableSignal<boolean>;
  inspectorVisible(): boolean;
  rightDockAvailable(): boolean;
  filesDockedRight(): boolean;
  projectFilesVisible(): boolean;
  rightTab(): 'files' | 'status';
  selectRightTab(tab: 'files' | 'status'): void;
  navigateRightTabs(event: KeyboardEvent): void;
  toggleInspector(): void;
  workspaceSidebarOpen: WritableSignal<boolean>;
  filesFloating: WritableSignal<boolean>;
  filesDocked(): boolean;
  pinProjectFiles(pinned: boolean, right?: boolean): void;
  toggleProjectFiles(): void;
  revealProjectFile(tab: ReturnType<ProjectPreviewService['createTab']>): void;
  handleWindowKeydown(event: KeyboardEvent): void;
}

describe('content preview tab', () => {
  const workspaceToolsStorageKey = 'termexo.workspaceToolTabs.v1';
  let flow: PreviewFlow;
  let state: AppStateService;
  let preview: ProjectPreviewService;
  beforeEach(async () => {
    localStorage.removeItem('termexo.projectFilesPinnedRight');
    localStorage.removeItem('termexo.rightDockTab');
    localStorage.removeItem('termexo.projectFilesPinned');
    localStorage.removeItem(workspaceToolsStorageKey);
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize')
      .mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [{ provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } }],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    flow = TestBed.createComponent(App).componentInstance as unknown as PreviewFlow;
    state = TestBed.inject(AppStateService);
    preview = TestBed.inject(ProjectPreviewService);
    await state.createWorkspace('Project', 'D:/project');
    TestBed.tick();
  });
  afterEach(() => {
    localStorage.removeItem('termexo.projectFilesWidth');
    localStorage.removeItem('termexo.workbenchShortcuts.v1');
    localStorage.removeItem('termexo.projectFilesPinnedRight');
    localStorage.removeItem('termexo.rightDockTab');
    localStorage.removeItem('termexo.projectFilesPinned');
    localStorage.removeItem(workspaceToolsStorageKey);
    vi.restoreAllMocks();
  });

  it('keeps a dirty preview intact when closing its dock tab or removing its workspace', async () => {
    const workspace = state.activeWorkspace()!;
    const tab = preview.createTab(workspace.id);
    tab.file.set({ path: 'D:/project/file.md', content: 'original', kind: 'markdown', mime: 'text/markdown' });
    tab.editor.draft.set('draft');
    TestBed.tick();
    const key = flow.dockTabs().find(item => item.kind === 'preview')!.key;
    flow.handleDockAction({ key, action: 'close' });
    expect(tab.editor.pending()).toBeTruthy();
    await tab.editor.resolve('cancel');
    expect(preview.activeTab()).toBe(tab);

    const remove = vi.spyOn(state, 'deleteWorkspace');
    flow.openWorkspaceDelete(workspace.id);
    await flow.confirmWorkspaceDelete();
    expect(remove).not.toHaveBeenCalled();
    await state.createWorkspace('Other', 'D:/other');
    TestBed.tick();
    const merge = vi.spyOn(state, 'mergeWorkspaces');
    flow.openWorkspaceMerge(workspace.id);
    await flow.confirmWorkspaceMerge(state.activeWorkspace()!.id);
    expect(merge).not.toHaveBeenCalled();
    expect(preview.unsaved()).toEqual([tab]);
    expect(tab.editor.draft()).toBe('draft');
  });

  it('keeps the chosen tree width when space gets tight and restores the responsive default', () => {
    flow.workspaceMainWidth.set(1000);
    expect(flow.filesWidth()).toBe(260);
    flow.preferredFilesWidth.set(400);
    flow.saveFilesWidth();
    expect(localStorage.getItem('termexo.projectFilesWidth')).toBe('400');
    flow.workspaceMainWidth.set(580);
    expect(flow.filesWidth()).toBe(240);
    expect(flow.rightDockWidth()).toBe(260);
    flow.workspaceMainWidth.set(1000);
    expect(flow.filesWidth()).toBe(400);
    flow.saveFilesWidth(true);
    expect(flow.filesWidth()).toBe(260);
  });

  it('floats by default, remembers docking, and only docks when the workbench has room', () => {
    flow.workspaceMainWidth.set(900);
    expect(flow.filesDocked()).toBe(false);
    expect(flow.filesFloating()).toBe(false);
    flow.toggleProjectFiles();
    expect(flow.filesFloating()).toBe(true);
    flow.pinProjectFiles(true);
    expect(flow.filesDocked()).toBe(true);
    expect(flow.filesFloating()).toBe(false);
    expect(localStorage.getItem('termexo.projectFilesPinned')).toBe('true');
    flow.workspaceMainWidth.set(460);
    expect(flow.filesDocked()).toBe(false);
    flow.toggleProjectFiles();
    expect(flow.filesFloating()).toBe(true);
    flow.filesFloating.set(false);
    flow.workspaceMainWidth.set(900);
    expect(flow.filesDocked()).toBe(true);
    flow.toggleProjectFiles();
    expect(flow.filesDocked()).toBe(false);
    flow.toggleProjectFiles();
    expect(flow.filesDocked()).toBe(true);
    flow.pinProjectFiles(false);
    expect(flow.filesFloating()).toBe(true);
    expect(flow.filesDocked()).toBe(false);
    expect(localStorage.getItem('termexo.projectFilesPinned')).toBe('false');
  });

  it('shares the right column with work status and restores the saved inspector setting', () => {
    flow.workspaceMainWidth.set(450);
    flow.workspaceWithInspectorWidth.set(730);
    flow.inspectorOpen.set(true);
    flow.toggleProjectFiles();
    flow.pinProjectFiles(true, true);
    expect(flow.filesDockedRight()).toBe(true);
    expect(localStorage.getItem('termexo.projectFilesPinnedRight')).toBe('true');
    expect(flow.inspectorVisible()).toBe(false);
    expect(flow.projectFilesVisible()).toBe(true);
    flow.toggleInspector();
    expect(flow.filesDockedRight()).toBe(true);
    expect(flow.rightTab()).toBe('status');
    expect(flow.projectFilesVisible()).toBe(false);
    expect(flow.inspectorVisible()).toBe(false);
    expect(localStorage.getItem('termexo.rightDockTab')).toBe('status');
    flow.selectRightTab('files');
    expect(flow.projectFilesVisible()).toBe(true);
    flow.toggleProjectFiles();
    expect(flow.filesDockedRight()).toBe(false);
    flow.toggleProjectFiles();
    expect(flow.rightTab()).toBe('files');
    expect(flow.projectFilesVisible()).toBe(true);
    expect(flow.filesDockedRight()).toBe(true);
    flow.workspaceView.set('preview');
    expect(flow.filesDockedRight()).toBe(true);
    flow.workspaceWithInspectorWidth.set(480);
    expect(flow.filesDocked()).toBe(false);
    flow.workspaceWithInspectorWidth.set(730);
    expect(flow.filesDockedRight()).toBe(true);
    flow.pinProjectFiles(false);
    expect(flow.inspectorOpen()).toBe(true);
    expect(flow.filesFloating()).toBe(true);
  });

  it('keeps one right sidebar control and the selected tab when collapsing from either panel', () => {
    flow.workspaceMainWidth.set(900);
    flow.workspaceWithInspectorWidth.set(900);
    flow.inspectorOpen.set(true);
    flow.pinProjectFiles(true, true);
    for (const tab of ['status', 'files'] as const) {
      flow.selectRightTab(tab);
      flow.toggleProjectFiles();
      expect(flow.filesDockedRight()).toBe(false);
      expect(flow.rightDockAvailable()).toBe(true);
      expect(flow.inspectorVisible()).toBe(false);
      expect(flow.filesFloating()).toBe(false);
      expect(localStorage.getItem('termexo.rightDockTab')).toBe(tab);
      flow.toggleProjectFiles();
      expect(flow.filesDockedRight()).toBe(true);
      expect(flow.rightTab()).toBe(tab);
      expect(flow.projectFilesVisible()).toBe(tab === 'files');
    }
    flow.pinProjectFiles(true, false);
    expect(flow.rightDockAvailable()).toBe(false);
    expect(flow.filesDocked()).toBe(true);
    expect(flow.inspectorVisible()).toBe(true);
    flow.pinProjectFiles(false);
    expect(flow.rightDockAvailable()).toBe(false);
    expect(flow.filesFloating()).toBe(true);
  });

  it('collapses and restores the shared dock without opening the standalone inspector', () => {
    flow.inspectorOpen.set(false);
    flow.workspaceWithInspectorWidth.set(900);
    flow.pinProjectFiles(true, true);
    flow.selectRightTab('status');
    flow.toggleInspector();
    expect(flow.filesDockedRight()).toBe(false);
    expect(flow.inspectorVisible()).toBe(false);
    flow.toggleInspector();
    expect(flow.filesDockedRight()).toBe(true);
    expect(flow.rightTab()).toBe('status');
    flow.workspaceWithInspectorWidth.set(420);
    expect(flow.filesDockedRight()).toBe(false);
    expect(flow.rightDockAvailable()).toBe(false);
    expect(flow.inspectorVisible()).toBe(false);
    flow.workspaceWithInspectorWidth.set(900);
    expect(flow.rightTab()).toBe('status');
    expect(flow.rightDockAvailable()).toBe(true);
    flow.pinProjectFiles(false);
    expect(flow.inspectorOpen()).toBe(false);
    expect(flow.filesFloating()).toBe(true);
  });

  it('wraps arrow navigation, supports Home and End, and leaves modified keys alone', () => {
    flow.workspaceWithInspectorWidth.set(900);
    flow.pinProjectFiles(true, true);
    const tabs = document.createElement('div');
    tabs.innerHTML = '<button id="right-tab-files"></button><button id="right-tab-status"></button>';
    document.body.append(tabs);
    tabs.addEventListener('keydown', e => flow.navigateRightTabs(e));
    try {
      for (const [key, expected] of [['ArrowLeft', 'status'], ['ArrowRight', 'files'], ['End', 'status'], ['Home', 'files']]) {
        const event = new KeyboardEvent('keydown', { key, cancelable: true });
        tabs.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(flow.rightTab()).toBe(expected);
        expect(document.activeElement?.id).toBe(`right-tab-${expected}`);
      }
      tabs.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true }));
      expect(flow.rightTab()).toBe('files');
    } finally {
      tabs.remove();
    }
  });

  it('switches the pinned dock to Files when revealing a preview from Work status', () => {
    const tab = preview.createTab(state.activeWorkspace()!.id);
    const path = 'D:/project/src/main.ts';
    tab.file.set({ path, kind: 'text', content: '', mime: 'text/plain' });
    flow.workspaceWithInspectorWidth.set(900);
    flow.pinProjectFiles(true, true);
    flow.selectRightTab('status');
    flow.revealProjectFile(tab);
    expect(flow.rightTab()).toBe('files');
    expect(flow.filesDockedRight()).toBe(true);
    expect(flow.filesFloating()).toBe(false);
    expect(preview.revealInTree()).toEqual({ workspaceId: tab.workspaceId(), path });
  });

  it('reveals a file in the popover without reopening the workspace sidebar', () => {
    const tab = preview.createTab(state.activeWorkspace()!.id);
    const path = 'D:/project/src/main.ts';
    tab.file.set({ path, kind: 'text', content: '', mime: 'text/plain' });
    flow.workspaceSidebarOpen.set(false);
    flow.revealProjectFile(tab);
    expect(flow.workspaceSidebarOpen()).toBe(false);
    expect(flow.filesFloating()).toBe(true);
    expect(preview.revealInTree()).toEqual({ workspaceId: tab.workspaceId(), path });
  });

  it('activates explicit opens, keeps multiple tabs, and closes each independently', async () => {
    const workspace = state.activeWorkspace()!;
    const terminal = state.createTerminal({ agentType: 'shell' }, workspace.id)!;
    const first = preview.openUrl('https://example.com', workspace.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('preview');
    flow.selectTerminal(terminal.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    expect(preview.open()).toBe(true);
    await flow.openProjectPreview();
    TestBed.tick();
    expect(flow.workspaceView()).toBe('preview');
    expect(preview.tabs()).toHaveLength(2);
    expect(first.url()).toBe('https://example.com/');
    expect(preview.activeTab()?.id).not.toBe(first.id);
    flow.selectTerminal(terminal.id);
    const next = preview.openUrl('https://example.com/next', workspace.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('preview');
    preview.close(next.id);
    TestBed.tick();
    expect(preview.open()).toBe(true);
    expect(flow.workspaceView()).toBe('preview');
    for (const tab of preview.tabs()) preview.close(tab.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    expect(state.activeWorkspace()!.terminals).toHaveLength(1);
  });

  it('keeps terminal focus when a background preview read completes', async () => {
    const workspace = state.activeWorkspace()!;
    const terminal = state.createTerminal({ agentType: 'shell' }, workspace.id)!;
    const tab = preview.createTab(workspace.id);
    TestBed.tick();
    flow.selectTerminal(terminal.id);
    TestBed.tick();
    tab.file.set({ path: 'D:/project/main.ts', content: 'loaded', kind: 'text', mime: 'text/plain' });
    tab.loading.set(false);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    expect(preview.activeTab()?.id).toBe(tab.id);
  });

  it('keeps keyboard toggles synced with the shared dock, and guards repeats and active drafts', () => {
    const prefs = TestBed.inject(WorkbenchShortcutsService);
    const key = (key: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true, cancelable: true, ...options });
      flow.handleWindowKeydown(event);
      return event.defaultPrevented;
    };
    flow.workspaceMainWidth.set(760);
    flow.workspaceWithInspectorWidth.set(1030);
    flow.pinProjectFiles(true, true);
    flow.selectRightTab('status');
    const before = flow.workspaceSidebarOpen();
    expect(key('B')).toBe(true);
    expect(flow.workspaceSidebarOpen()).toBe(!before);
    key('B', { repeat: true });
    expect(flow.workspaceSidebarOpen()).toBe(!before);
    key('B');
    expect(key('E')).toBe(true);
    expect(flow.filesDockedRight()).toBe(false);
    expect(prefs.assign('toggleRight', 'Ctrl+Shift+R')).toBeNull();
    expect(key('E')).toBe(false);
    expect(key('R', { isComposing: true })).toBe(false);
    expect(key('R')).toBe(true);
    expect(flow.filesDockedRight()).toBe(true);
    expect(flow.rightTab()).toBe('status');
    const tab = preview.createTab(state.activeWorkspace()!.id);
    tab.file.set({ path: 'a.md', kind: 'markdown', mime: 'text/markdown', content: 'disk' });
    tab.editor.draft.set('unsaved draft');
    TestBed.tick();
    expect(key('X')).toBe(true);
    expect(tab.editor.pending()).not.toBeNull();
    expect(tab.editor.draft()).toBe('unsaved draft');
    expect(tab.open()).toBe(true);
  });

  it('includes the preview in Ctrl+Tab switching', () => {
    const workspace = state.activeWorkspace()!;
    state.createTerminal({ agentType: 'shell' }, workspace.id);
    const first = preview.openUrl('https://example.com', workspace.id);
    const second = preview.openUrl('https://example.org', workspace.id);
    TestBed.tick();
    flow.handleWindowKeydown(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    flow.handleWindowKeydown(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    TestBed.tick();
    expect(flow.workspaceView()).toBe('preview');
    expect(preview.activeTab()?.id).toBe(first.id);
    flow.handleWindowKeydown(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    TestBed.tick();
    expect(preview.activeTab()?.id).toBe(second.id);
  });

  it('keeps previews in their own workspaces without selecting them when switching terminals', async () => {
    const firstWorkspace = state.activeWorkspace()!;
    const firstTerminal = state.createTerminal({ agentType: 'shell' }, firstWorkspace.id)!;
    const first = preview.openUrl('https://example.com', firstWorkspace.id);
    TestBed.tick();
    flow.selectTerminal(firstTerminal.id);
    await state.createWorkspace('Second', 'D:/second');
    const secondTerminal = state.createTerminal({ agentType: 'shell' })!;
    const second = preview.openUrl('https://example.org');
    TestBed.tick();
    flow.selectTerminal(secondTerminal.id);
    state.selectWorkspace(firstWorkspace.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    expect(preview.workspaceTabs().map((tab) => tab.id)).toEqual([first.id]);
    expect(preview.tabs()).toHaveLength(2);
    expect(second.url()).toBe('https://example.org/');
    expect(preview.liveTabs().map((tab) => tab.id)).toEqual([first.id, second.id]);
  });

  it('keeps the user in terminals or tasks when terminal status and workspace data change', () => {
    const workspace = state.activeWorkspace()!;
    const terminal = state.createTerminal({ agentType: 'shell' }, workspace.id)!;
    const background = state.createTerminal({ agentType: 'codex' }, workspace.id)!;
    preview.openUrl('https://example.com', workspace.id);
    TestBed.tick();
    flow.selectTerminal(terminal.id);
    TestBed.tick();

    state.updateTerminalStatus(background.id, 'RUNNING');
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    state.renameTerminal(background.id, 'Background Agent');
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');
    state.createTerminal({ agentType: 'shell' }, workspace.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('terminal');

    flow.toggleWorkspaceTool('tasks');
    state.updateTerminalStatus(background.id, 'COMPLETED');
    TestBed.tick();
    expect(flow.workspaceView()).toBe('tasks');
    expect(preview.open()).toBe(true);
  });

  it('reuses an open tool tab, includes it in shortcuts, and keeps tools scoped to their workspace', async () => {
    const workspace = state.activeWorkspace()!;
    state.createTerminal({ agentType: 'shell' }, workspace.id);
    flow.toggleWorkspaceTool('tasks');
    flow.toggleWorkspaceTool('sessions');
    flow.selectWorkspaceTool('tasks');
    expect(flow.workspaceTools().map((tab) => tab.tool)).toEqual(['tasks', 'sessions']);
    expect(flow.workspaceView()).toBe('tasks');

    flow.handleWindowKeydown(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    expect(flow.workspaceView()).toBe('sessions');
    flow.closeWorkspaceTool('sessions');
    expect(flow.workspaceView()).toBe('tasks');

    await state.createWorkspace('Other', 'D:/other');
    expect(flow.workspaceTools()).toHaveLength(0);
    expect(flow.workspaceView()).toBe('terminal');
    state.selectWorkspace(workspace.id);
    expect(flow.workspaceTools().map((tab) => tab.tool)).toEqual(['tasks']);
  });

  it('restores each workspace’s tool switches after a new app instance is created', async () => {
    const firstWorkspace = state.activeWorkspace()!;
    for (const tool of ['common-actions', 'tasks', 'git', 'sessions'] as const) {
      flow.toggleWorkspaceTool(tool);
    }
    flow.toggleWorkspaceTool('sessions');
    expect(flow.workspaceView()).toBe('git');
    flow.closeWorkspaceTool('git');
    expect(flow.workspaceView()).toBe('tasks');

    await state.createWorkspace('Other', 'D:/other');
    const secondWorkspace = state.activeWorkspace()!;
    flow.toggleWorkspaceTool('sessions');

    const reloaded = TestBed.createComponent(App).componentInstance as unknown as PreviewFlow;
    expect(reloaded.workspaceTools().map((tab) => tab.tool)).toEqual(['sessions']);

    state.selectWorkspace(firstWorkspace.id);
    expect(reloaded.workspaceTools().map((tab) => tab.tool)).toEqual(['common-actions', 'tasks']);
    expect(reloaded.workspaceView()).toBe('terminal');

    state.selectWorkspace(secondWorkspace.id);
    expect(reloaded.workspaceTools().map((tab) => tab.tool)).toEqual(['sessions']);
  });

  it('temporarily makes room for three panes without losing an explicit inspector preference', () => {
    flow.inspectorOpen.set(true);
    flow.workspaceWithInspectorWidth.set(925);
    for (let i = 0; i < 3; i++) state.createTerminal({agentType:'shell'});
    flow.dock.arrange('columns');
    expect(flow.inspectorOpen()).toBe(true);
    expect(flow.inspectorVisible()).toBe(false);
    flow.toggleInspector();
    expect(flow.inspectorVisible()).toBe(true);
    flow.toggleInspector();
    expect(flow.inspectorVisible()).toBe(false);
    flow.dock.arrange('single');
    expect(flow.inspectorVisible()).toBe(true);
    flow.inspectorOpen.set(false);
    flow.dock.arrange('columns');
    flow.workspaceWithInspectorWidth.set(1420);
    expect(flow.inspectorVisible()).toBe(false);
  });

  it('keeps remote terminals hidden across tool and preview closes until restored explicitly', () => {
    flow.remoteMode = true;
    const terminal = state.createTerminal({ agentType: 'shell' })!;
    flow.selectTerminal(terminal.id);
    const key = flow.dock.layout().focus;
    flow.requestCloseView(terminal.id);
    TestBed.tick();
    expect(flow.pendingTerminalClose()).toBeNull();
    expect(flow.dock.layout().hidden).toEqual([key]);
    expect(state.activeWorkspace()!.terminals).toHaveLength(1);
    flow.toggleWorkspaceTool('tasks');
    flow.closeWorkspaceTool('tasks');
    expect(flow.dock.keys()).toEqual([]);
    flow.toggleWorkspaceTool('git');
    const file = preview.openUrl('https://example.org');
    TestBed.tick();
    preview.close(file.id);
    TestBed.tick();
    expect(flow.workspaceView()).toBe('git');
    expect(flow.dock.layout().hidden).toEqual([key]);
    flow.reopenTerminals();
    expect(flow.visibleTerminalIds()).toEqual([terminal.id]);
    expect(flow.dock.layout().focus).toBe(key);
    flow.handleDockAction({ key, action: 'terminate' });
    expect(flow.pendingTerminalClose()).toBe(terminal.id);
    flow.cancelCloseTerminal();
    expect(flow.pendingTerminalClose()).toBeNull();
    expect(state.activeTerminal()?.id).toBe(terminal.id);
  });

  it('keeps the desktop close flow and mixes all workspace tools and previews in a split', () => {
    const terminal = state.createTerminal({ agentType: 'shell' })!;
    flow.selectTerminal(terminal.id);
    const key = flow.dock.layout().focus;
    state.updateTerminalStatus(terminal.id, 'RUNNING');
    flow.requestCloseView(terminal.id);
    expect(flow.pendingTerminalClose()).toBe(terminal.id);
    expect(flow.dock.layout().hidden).toEqual([]);
    flow.cancelCloseTerminal();
    preview.openUrl('https://example.org');
    TestBed.tick();
    const file = flow.dock.layout().focus;
    for (const tool of ['common-actions', 'tasks', 'git', 'sessions'] as const) {
      flow.toggleWorkspaceTool(tool);
      const selected = flow.dock.layout().focus;
      flow.moveDockTab({ from: selected, to: key, side: 'right' });
      expect(flow.dock.insets().has(selected)).toBe(true);
    }
    flow.moveDockTab({ from: file, to: key, side: 'bottom' });
    expect(flow.dockTabs()).toHaveLength(6);
    expect(flow.dock.insets().size).toBe(6);
    expect(flow.dock.insets().has(file)).toBe(true);
    expect(flow.visibleTerminalIds()).toEqual([terminal.id]);
    expect(state.activeWorkspace()!.terminals).toHaveLength(1);
    flow.handleDockAction({key,action:'merge'});
    expect(flow.dock.insets().size).toBe(1);
    expect(flow.dockTabs()).toHaveLength(6);
    expect(flow.dock.layout().focus).toBe(key);
  });

  it('focuses the selected pane and restores the previous split or layout fill', () => {
    const workspace = state.activeWorkspace()!;
    const first = state.createTerminal({ agentType: 'shell' }, workspace.id)!;
    const second = state.createTerminal({ agentType: 'shell' }, workspace.id)!;
    state.setLayout('columns');
    flow.selectTerminal(second.id);
    expect(flow.visibleTerminalIds()).toHaveLength(2);

    flow.toggleTerminalFocus(first.id);
    expect(flow.terminalFocusMode()).toBe(true);
    expect(flow.visibleTerminalIds()).toEqual([first.id]);
    flow.selectTerminal(second.id);
    expect(flow.terminalFocusMode()).toBe(true);
    expect(flow.visibleTerminalIds()).toEqual([second.id]);
    flow.toggleTerminalFocus(second.id);
    expect(flow.terminalFocusMode()).toBe(false);
    expect(flow.visibleTerminalIds()).toHaveLength(2);

    flow.toggleTerminalLayoutFill(first.id);
    expect(flow.terminalFocusMode()).toBe(false);
    expect(flow.visibleTerminalIds()).toEqual([first.id]);
    flow.toggleTerminalFocus(first.id);
    flow.handleWindowKeydown(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true }));
    expect(flow.terminalFocusMode()).toBe(false);
    expect(flow.visibleTerminalIds()).toEqual([first.id]);
    flow.toggleTerminalLayoutFill(first.id);
    expect(flow.visibleTerminalIds()).toHaveLength(2);

    flow.toggleTerminalFocus(second.id);
    flow.toggleWorkspaceTool('tasks');
    expect(flow.terminalFocusMode()).toBe(false);
    flow.selectTerminal(second.id);
    expect(flow.terminalFocusMode()).toBe(false);
    flow.toggleTerminalFocus(second.id);
    state.removeTerminal(first.id);
    state.removeTerminal(second.id);
    expect(flow.terminalFocusMode()).toBe(false);
  });
});
