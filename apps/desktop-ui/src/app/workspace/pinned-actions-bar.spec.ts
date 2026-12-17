import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../core/i18n/i18n.service';
import '../core/i18n/workspace-tools.i18n';
import type { TerminalSession, Workspace } from '../core/models/workspace.models';
import { CommonActionsService } from '../core/services/common-actions.service';
import { PinnedActionsBarComponent } from './pinned-actions-bar';

const dev = { id: 'dev', name: '前端', workingDirectory: '/project', command: 'npm start', description: '', pinned: true };
const project: Workspace = {
  id: 'w', name: 'Project', projectPath: '/project', projectType: '', activeBranch: 'main',
  lastOpenedAt: 0, favorite: false, layout: 'single', terminals: [],
  commonActions: [
    dev,
    { ...dev, id: 'hidden', name: '检查', command: 'npm run check', pinned: false },
    { ...dev, id: 'test', name: '测试', command: 'npm test', terminalId: 't' },
  ],
};
const running = { id: 't', commonActionId: 'test', status: 'RUNNING' } as TerminalSession;

describe('pinned workspace actions', () => {
  const actions = { busy: signal(new Set<string>()), run: vi.fn(), stop: vi.fn(), setPinned: vi.fn() };
  beforeEach(() => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.clearAllMocks();
    actions.busy.set(new Set());
    TestBed.configureTestingModule({ providers: [{ provide: CommonActionsService, useValue: actions }] });
    TestBed.inject(I18nService).setPreference('zh-CN');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function create(terminal = running) {
    const fixture = TestBed.createComponent(PinnedActionsBarComponent);
    const root: HTMLElement = fixture.nativeElement;
    const setWorkspace = (id: string) => {
      fixture.componentRef.setInput('workspace', { ...project, id, terminals: [terminal] });
      fixture.detectChanges();
    };
    setWorkspace('w');
    const buttons = (selector: string) => Array.from(root.querySelectorAll<HTMLButtonElement>(selector));
    const click = (selector: string, i = 0) => {
      buttons(selector)[i].click();
      fixture.detectChanges();
    };
    return { fixture, root, buttons, click, setWorkspace };
  }

  it('uses saved order and opens a running console without starting another process', () => {
    const { fixture, buttons, click } = create();
    const opened = vi.fn();
    const manage = vi.fn();
    fixture.componentInstance.terminalRequested.subscribe(opened);
    fixture.componentInstance.manageRequested.subscribe(manage);
    expect(buttons('.primary').map(button => button.textContent?.trim())).toEqual(['前端', '测试']);
    click('.manage');
    expect(manage).toHaveBeenCalledTimes(1);
    click('.primary');
    expect(actions.run).toHaveBeenCalledWith('w', 'dev', false);
    click('.primary', 1);
    expect(opened).toHaveBeenCalledWith('t');
    expect(actions.run).toHaveBeenCalledTimes(1);
  });

  it('restarts and stops only the selected item, and unpins without stopping it', () => {
    const { buttons, click } = create();
    click('.more', 1);
    expect(buttons('.action-menu button')).toHaveLength(4);
    click('.action-menu button', 1);
    expect(actions.run).toHaveBeenCalledWith('w', 'test', true);
    click('.more', 1);
    click('.action-menu .stop');
    expect(actions.stop).toHaveBeenCalledWith('w', 'test');
    click('.more', 1);
    click('.action-menu button:last-child');
    expect(actions.setPinned).toHaveBeenCalledWith('w', 'test', false);
    expect(actions.stop).toHaveBeenCalledTimes(1);
    expect(buttons('.action-menu button')).toHaveLength(0);
  });

  it('supports keyboard navigation and clears the menu across workspaces with colliding action IDs', () => {
    const { buttons, click, setWorkspace } = create();
    click('.more', 1);
    const items = buttons('.action-menu button');
    const key = (el: HTMLElement, key: string) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    key(items[0], 'ArrowUp');
    expect(document.activeElement).toBe(items.at(-1));
    key(items.at(-1)!, 'Escape');
    expect(document.activeElement).toBe(buttons('.more')[1]);
    click('.more', 1);
    setWorkspace('next');
    setWorkspace('w');
    expect(buttons('.action-menu button')).toHaveLength(0);
  });

  it('disables mutations while saving and reports a failure without retrying implicitly', async () => {
    actions.busy.set(new Set(['w']));
    const { fixture, buttons, click } = create({ ...running, status: 'FAILED' });
    expect(buttons('.primary').every(button => button.disabled)).toBe(true);
    const failed = vi.fn();
    const recovered = vi.fn();
    fixture.componentInstance.failed.subscribe(failed);
    fixture.componentInstance.recovered.subscribe(recovered);
    actions.busy.set(new Set());
    fixture.detectChanges();
    actions.run.mockRejectedValueOnce(new Error('launch failed'));
    click('.primary', 1);
    await fixture.whenStable();
    expect(failed).toHaveBeenCalledWith('launch failed');
    expect(actions.run).toHaveBeenCalledTimes(1);
    click('.primary');
    await fixture.whenStable();
    expect(recovered).not.toHaveBeenCalled();
    click('.primary', 1);
    await fixture.whenStable();
    expect(recovered).toHaveBeenCalledExactlyOnceWith('launch failed');
  });
});
