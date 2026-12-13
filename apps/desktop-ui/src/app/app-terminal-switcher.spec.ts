import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app';
import { AppStateService } from './core/services/app-state.service';
import { TerminalGatewayService } from './core/services/terminal-gateway.service';
import { WorkspaceRepository } from './core/services/workspace.repository';

describe('terminal switcher across workspaces', () => {
  let app: App;
  let state: AppStateService;
  let here: string;
  let there: string;

  beforeEach(async () => {
    vi.spyOn(
      App.prototype as unknown as { initialize(): Promise<void> },
      'initialize',
    ).mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance;
    state = TestBed.inject(AppStateService);
    there = (await state.createWorkspace('Mobile', '/app/mobile'))!.id;
    here = (await state.createWorkspace('Console', '/app/console'))!.id;
    state.createTerminal({ id: 'a', name: 'Auth', agentType: 'codex', model: 'gpt-5' });
    state.createTerminal({ id: 'b', name: 'Publish', agentType: 'claude' });
    state.createTerminal({ id: 'c', name: 'Auth', agentType: 'codex', model: 'gpt-5.4' }, there);
    state.createTerminal({ id: 'd', name: 'Build', agentType: 'codex' }, there);
    state.selectTerminal('a');
    for (const id of ['a', 'b', 'c', 'd']) state.updateTerminalStatus(id, 'IDLE');
    app['tabMenuOpen'].set(true);
    app['recentsFocusIndex']();
  });

  afterEach(() => vi.restoreAllMocks());

  const ids = () => app['tabPickerItems']().map((item) => item.id);
  const key = (key: string) => app['handleTabSearchKey'](new KeyboardEvent('keydown', { key }));
  const scope = (digit: number) =>
    app['handleWindowKeydown'](
      new KeyboardEvent('keydown', { altKey: true, code: 'Digit' + digit, key: String(digit) }),
    );

  it('folds excess pins without losing them and restores the same strip when width returns', () => {
    state.setLayout('single');
    state.createTerminal({ id: 'e', name: 'Monitor', agentType: 'codex' });
    state.selectTerminal('a');
    state.toggleTerminalTabPin('b');
    state.toggleTerminalTabPin('e');
    const shown = () => app['terminalStripItems']().filter(({ terminal }) =>
      app['tabVisibility']().visible.has(app['workbenchTabId']('terminal', terminal.id)),
    ).map(({ terminal }) => terminal.id);

    app['terminalStripWidth'].set(1040);
    expect(shown()).toEqual(['b', 'e', 'a']);
    app['terminalStripWidth'].set(510);
    expect(shown()).toEqual(['b', 'a']);
    app['terminalStripWidth'].set(270);
    expect(shown()).toEqual(['a']);
    expect(ids()).toEqual(['a', 'b', 'e']);
    app['terminalStripWidth'].set(1040);
    expect(shown()).toEqual(['b', 'e', 'a']);
    state.setLayout('columns');
    expect(shown()).toEqual(['b', 'e']);
  });

  it('finds same-named terminals by workspace, Agent, model and branch without activating them', () => {
    const start = vi.spyOn(TestBed.inject(TerminalGatewayService), 'start');
    expect(ids()).toEqual(['a', 'b']);
    app['searchRecents']('MoBiLe  CODEX main 5.4 auth');
    expect(ids()).toEqual(['c']);
    expect(app['recentsPreviewId']()).toBe('c');
    expect(app['recentsPreviewWorkspace']()).toBe(there);
    expect(state.activeWorkspace()?.id).toBe(here);
    expect(state.activeTerminal()?.id).toBe('a');
    expect(start).not.toHaveBeenCalled();
    key('Escape');
    expect(app['tabMenuOpen']()).toBe(false);
    expect(state.activeTerminal()?.id).toBe('a');
    expect(app['recentsPreviewId']()).toBeNull();
  });

  it('honors explicit search scope, keeps the query, then commits the selected terminal on Enter', () => {
    scope(1);
    app['searchRecents']('auth');
    expect(ids()).toEqual(['a']);
    scope(2);
    expect(ids()).toEqual(['a', 'c']);
    key('ArrowDown');
    expect(state.activeWorkspace()?.id).toBe(here);
    key('Enter');
    expect(state.activeWorkspace()?.id).toBe(there);
    expect(state.activeTerminal()?.id).toBe('c');
    expect(app['tabMenuOpen']()).toBe(false);
  });

  it('puts pending prompts first, skips the active one and follows the highlighted id on changes', () => {
    state.updateTerminalStatus('a', 'WAITING_APPROVAL');
    state.updateTerminalStatus('b', 'FAILED');
    state.updateTerminalStatus('c', 'WAITING_INPUT');
    state.updateTerminalStatus('d', 'COMPLETED');
    scope(3);
    expect(ids()).toEqual(['a', 'c', 'b']);
    expect(app['recentsPreviewTab']()?.id).toBe('c');
    state.updateTerminalStatus('a', 'COMPLETED');
    expect(app['recentsPreviewTab']()?.id).toBe('c');
    state.updateTerminalStatus('b', 'RATE_LIMITED');
    state.updateTerminalStatus('c', 'IDLE');
    expect(ids()).toEqual(['b']);
    state.updateTerminalStatus('b', 'IDLE');
    expect(ids()).toEqual([]);
    key('Enter');
    expect(app['tabMenuOpen']()).toBe(true);
    expect(state.activeWorkspace()?.id).toBe(here);
  });

  it('does not navigate to a stale target or reuse a previous screen in split view', () => {
    app['tabSwitcherStyle'].set('split');
    app['searchRecents']('mobile');
    const stale = app['recentsPreviewTab']()!;
    expect(stale.id).toBe('c');
    state.closeTerminal('c');
    expect(app['recentsPreviewId']()).toBe('d');
    expect(app['terminalScreenSnapshot']('c')).toBeNull();
    app['selectOverflowTab'](stale);
    expect(app['tabMenuOpen']()).toBe(true);
    expect(state.activeWorkspace()?.id).toBe(here);
  });

  it('offers other workspaces immediately when only one local terminal is available', () => {
    state.closeTerminal('b');
    expect(app['tabScope']()).toBe('all');
    expect(ids()).toEqual(['a', 'c', 'd']);
    app['searchRecents']('mobile');
    scope(1);
    expect(ids()).toEqual([]);
    app['closeTabRecents'](false);
    expect(app['tabQuery']()).toBe('');
    app['tabMenuOpen'].set(true);
    expect(app['tabScope']()).toBe('all');
  });
});
