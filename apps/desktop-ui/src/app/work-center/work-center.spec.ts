import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { WORK_CENTER_TRANSLATIONS } from '../core/i18n/work-center.i18n';
import type { WorkItem, WorkOverview } from '../core/models/work-center';
import { WorkCenterComponent } from './work-center';

const prompt: WorkItem = {
  key: 'event-a',
  workspaceId: 'one',
  workspaceName: 'Project One',
  agentType: 'codex',
  title: 'Fix navigation',
  status: 'WAITING_INPUT',
  group: 'attention',
  destination: { kind: 'terminal', id: 'terminal-a' },
};
const review: WorkItem = {
  ...prompt,
  key: 'event-b',
  workspaceId: 'two',
  workspaceName: 'Project Two',
  agentType: 'claude',
  title: 'Check preview',
  status: 'REVIEW',
  group: 'review',
  destination: { kind: 'task', id: 'task-b' },
};
const active: WorkItem = {
  ...prompt,
  key: 'event-c',
  status: 'RUNNING',
  title: 'Long job',
  group: 'running',
  destination: { kind: 'terminal', id: 'terminal-c' },
};

function overview(...items: WorkItem[]): WorkOverview {
  return {
    items,
    attention: items.filter((i) => i.group === 'attention').length,
    review: items.filter((i) => i.group === 'review').length,
    unavailable: [],
  };
}

describe('work center flyout', () => {
  let fixture: ComponentFixture<WorkCenterComponent>;
  let anchor: HTMLButtonElement;
  let root: HTMLElement;
  let i18n: I18nService;

  function update(name: string, value: unknown): void {
    fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }
  function select(name: string, value: string): HTMLSelectElement {
    const filter = root.querySelector<HTMLSelectElement>(
      '[data-testid="work-filter-' + name + '"]',
    )!;
    filter.value = value;
    filter.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    return filter;
  }
  function rows(): HTMLButtonElement[] {
    return Array.from(root.querySelectorAll<HTMLButtonElement>('.work-item'));
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WorkCenterComponent] }).compileComponents();
    i18n = TestBed.inject(I18nService);
    i18n.setPreference('en');
    anchor = document.body.appendChild(document.createElement('button'));
    openCenter();
  });

  function openCenter(): void {
    fixture = TestBed.createComponent(WorkCenterComponent);
    fixture.componentRef.setInput('anchor', anchor);
    fixture.componentRef.setInput('viewed', new Set());
    fixture.componentRef.setInput('overview', overview(prompt, review, active));
    fixture.detectChanges();
    root =
      fixture.nativeElement.querySelector('.work-center') ?? document.querySelector('.work-center');
  }

  function groupButton(group: string): HTMLButtonElement {
    return root.querySelector<HTMLButtonElement>('[data-group="' + group + '"] .group-label')!;
  }

  afterEach(() => {
    anchor.remove();
    fixture.destroy();
    localStorage.clear();
  });

  it('labels the current project independently of terminal filters and keeps a live return target', () => {
    expect(root.querySelector('[data-testid=project-open]')).toBeNull();
    update('currentProject', { id: 'one', name: 'Project One' });
    select('workspace', 'two');
    const open = root.querySelector<HTMLButtonElement>('[data-testid=project-open]')!;
    expect(open.textContent).toContain('Project One');
    expect(open.title).toContain('Project One');
    const requested = vi.fn();
    fixture.componentInstance.projectRequested.subscribe(requested);
    open.click();
    expect(requested).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(anchor);
  });

  it('renders workspace tool switches inside work center and emits toggled tool ids', () => {
    update('currentProject', { id: 'one', name: 'Project One' });
    update('workspaceTools', [
      {
        id: 'common-actions',
        label: 'Common Actions',
        icon: 'command',
        open: true,
        active: false,
        testId: 'common-actions-open',
      },
      {
        id: 'git',
        label: 'Git',
        icon: 'git-branch',
        open: false,
        active: false,
        badge: '56',
        testId: 'git-view-toggle',
      },
    ]);

    const actions = root.querySelector<HTMLButtonElement>('[data-testid="common-actions-open"]')!;
    const git = root.querySelector<HTMLButtonElement>('[data-testid="git-view-toggle"]')!;
    expect(actions.getAttribute('aria-checked')).toBe('true');
    expect(git.getAttribute('aria-checked')).toBe('false');
    expect(git.textContent).toContain('56');

    const toggled: string[] = [];
    fixture.componentInstance.workspaceToolToggled.subscribe((tool) => toggled.push(tool));
    git.click();
    expect(toggled).toEqual(['git']);
    expect(document.activeElement).toBe(anchor);
  });

  it('only offers the alternate project when selected, still present and locally available', () => {
    const requested = vi.fn();
    fixture.componentInstance.switchRequested.subscribe(requested);
    select('workspace', 'two');
    const button = () => root.querySelector<HTMLButtonElement>('[data-testid=project-switch]');
    expect(button()).toBeNull();
    update('currentProject', { id: 'one', name: 'Project One' });
    expect(button()?.textContent).toContain('Project Two');
    expect(requested).not.toHaveBeenCalled();
    button()!.click();
    expect(requested).toHaveBeenCalledWith({ id: 'two', name: 'Project Two' });
    update('overview', overview(prompt));
    expect(button()).toBeNull();
    select('workspace', 'one');
    expect(button()).toBeNull();
  });

  it('shows projects, pending work and read state, leaving background activity collapsed', () => {
    expect(rows()).toHaveLength(2);
    expect(rows()[0].innerHTML).toContain(prompt.workspaceName);
    expect(rows()[1].textContent).toContain(review.title);
    update('viewed', new Set([prompt.key]));
    expect(rows()[0].classList.contains('viewed')).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-group="running"] button')!.click();
    fixture.detectChanges();
    expect(rows()).toHaveLength(3);
    expect(rows()[2].textContent).toContain(active.title);
  });

  it('keeps the unread total visible on a collapsed completed group, separate from the group size', () => {
    const done: WorkItem = { ...prompt, key: 'done', status: 'COMPLETED', group: 'done' };
    const seen = { ...done, key: 'seen', title: 'Another completion' };
    const idle: WorkItem = { ...active, key: 'idle', status: 'IDLE', group: 'other' };
    update('overview', overview(active, done, seen, idle));
    update('viewed', new Set([seen.key]));
    const group = groupButton('done');
    group.click();
    fixture.detectChanges();
    expect(rows()).toHaveLength(0);
    expect(group.querySelector('b')?.textContent).toBe('2');
    expect(group.querySelector('.group-unread')?.textContent).toBe('1 unread');
    for (const name of ['running', 'other']) expect(groupButton(name).querySelector('.group-unread')).toBeNull();
    group.click();
    fixture.detectChanges();
    expect(rows()[0].querySelector('.item-unread')?.textContent).toBe('Unread');
    expect(rows()[1].querySelector('.item-unread')).toBeNull();
    update('viewed', new Set([done.key, seen.key]));
    expect(group.querySelector('.group-unread')).toBeNull();
    expect(group.querySelector('b')?.textContent).toBe('2');
    expect(root.querySelector('.work-item.unread')).toBeNull();
  });

  it('marks unread occurrences in collapsed groups without opening items or dismissing the panel', () => {
    const done: WorkItem = { ...active, key: 'done', status: 'COMPLETED', group: 'done' };
    update('overview', overview(prompt, review, active, done));
    update('viewed', new Set([review.key]));
    groupButton('done').click();
    fixture.detectChanges();
    const opened = vi.fn();
    const dismissed = vi.fn();
    const marked = vi.fn();
    fixture.componentInstance.selected.subscribe(opened);
    fixture.componentInstance.dismissed.subscribe(dismissed);
    fixture.componentInstance.markRead.subscribe(marked);
    const button = root.querySelector<HTMLButtonElement>('[data-testid=work-mark-read]')!;
    expect(button.title).toBe('Mark all as read · 2 unread');
    button.click();
    expect(marked).toHaveBeenCalledExactlyOnceWith([prompt.key, done.key]);
    update('viewed', new Set([review.key, prompt.key, done.key]));
    expect(button.disabled).toBe(true);
    update('markedCount', 2);
    expect(button.textContent).toContain('Marked as read · 2');
    expect(document.activeElement).toBe(root);
    expect(groupButton('done').getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('.group-unread, .item-unread')).toBeNull();
    expect(root.querySelector('[data-testid=work-view-todo] b')?.textContent).toBe('2');
    expect(opened).not.toHaveBeenCalled();
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('limits bulk reading to the rendered workspace, agent, status and search filters', () => {
    const done: WorkItem = { ...prompt, key: 'done', status: 'COMPLETED', group: 'done' };
    const other = { ...prompt, key: 'another', title: 'Other prompt' };
    update('overview', overview(prompt, review, active, done, other));
    const marked = vi.fn();
    fixture.componentInstance.markRead.subscribe(marked);
    const button = root.querySelector<HTMLButtonElement>('[data-testid=work-mark-read]')!;
    select('status', 'active');
    expect(button.disabled).toBe(true);
    select('status', 'todo');
    select('workspace', 'one');
    select('agent', 'claude');
    expect(button.disabled).toBe(true);
    select('agent', 'codex');
    expect(button.title).toBe('Mark results as read · 2 unread');
    root.querySelector<HTMLButtonElement>('[data-testid=work-search-toggle]')!.click();
    fixture.detectChanges();
    const input = root.querySelector<HTMLInputElement>('[data-testid=work-search]')!;
    input.value = 'navigation';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button.title).toBe('Mark results as read · 1 unread');
    button.click();
    expect(marked).toHaveBeenCalledExactlyOnceWith([prompt.key]);
    select('status', 'COMPLETED');
    button.click();
    expect(marked).toHaveBeenLastCalledWith([done.key]);
  });

  it('filters unread occurrences across projects without expanding the saved default view', () => {
    const done: WorkItem = { ...active, key: 'done', status: 'COMPLETED', group: 'done' };
    update('overview', overview(prompt, review, active, done));
    groupButton('done').click();
    fixture.detectChanges();
    const unread = root.querySelector<HTMLButtonElement>('[data-testid=work-view-unread]')!;
    const total = () => unread.querySelector('b')?.textContent;
    expect(total()).toBe('3');
    unread.click();
    fixture.detectChanges();
    expect(rows().map((row) => row.dataset['status'])).toEqual(['WAITING_INPUT', 'REVIEW', 'COMPLETED']);
    select('workspace', 'one');
    expect(total()).toBe('2');
    select('agent', 'claude');
    expect(total()).toBe('0');
    expect(root.querySelector('.empty')?.textContent).toContain(i18n.t('workCenter.noResults'));
    select('agent', '');
    select('workspace', '');
    update('viewed', new Set([prompt.key, review.key, done.key]));
    expect(unread.getAttribute('aria-pressed')).toBe('true');
    expect(total()).toBe('0');
    expect(root.querySelector('.empty')?.textContent).toContain(i18n.t('workCenter.emptyUnread'));
    select('workspace', 'one');
    expect(root.querySelector('.empty')?.textContent).toContain(i18n.t('workCenter.emptyUnread'));
    select('workspace', '');
    expect(root.querySelector('[data-testid=work-view-todo] b')?.textContent).toBe('2');
    update('overview', overview(prompt, review, active, { ...done, key: 'next' }));
    expect(total()).toBe('1');
    expect(rows()).toHaveLength(1);
    select('status', '');
    expect(groupButton('done').getAttribute('aria-expanded')).toBe('false');
  });

  it('uses matching rows for unread counts during a search and leaves read items accessible in All', () => {
    root.querySelector<HTMLButtonElement>('[data-testid=work-search-toggle]')!.click();
    fixture.detectChanges();
    const input = root.querySelector<HTMLInputElement>('[data-testid=work-search]')!;
    input.value = 'preview';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    const badge = () => root.querySelector('[data-testid=work-view-unread] b')?.textContent;
    expect(badge()).toBe('1');
    expect(groupButton('review').textContent).toContain('1 unread');
    update('viewed', new Set([review.key]));
    expect(badge()).toBe('0');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Viewed');
  });

  it('restores the last expanded and collapsed groups after reopening, even across missing rows', () => {
    const done: WorkItem = { ...prompt, key: 'done', status: 'COMPLETED', group: 'done' };
    update('overview', overview(active, done));
    groupButton('running').click();
    groupButton('done').click();
    fixture.detectChanges();
    fixture.destroy();
    openCenter();
    expect(groupButton('running').getAttribute('aria-expanded')).toBe('true');
    update('overview', overview(active, done));
    expect(groupButton('done').getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain(active.title);
  });

  it('keeps search and filter toggles temporary, including when the flyout closes while filtered', () => {
    groupButton('running').click();
    fixture.detectChanges();
    select('agent', 'codex');
    groupButton('running').click();
    fixture.detectChanges();
    expect(groupButton('running').getAttribute('aria-expanded')).toBe('false');
    select('agent', '');
    expect(groupButton('running').getAttribute('aria-expanded')).toBe('true');
    root.querySelector<HTMLButtonElement>('[data-testid=work-search-toggle]')!.click();
    fixture.detectChanges();
    const input = root.querySelector<HTMLInputElement>('[data-testid=work-search]')!;
    input.value = active.title;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    groupButton('running').click();
    fixture.detectChanges();
    fixture.destroy();
    openCenter();
    expect(groupButton('running').getAttribute('aria-expanded')).toBe('true');
  });

  it('distinguishes all groups open from missing or invalid preferences', () => {
    const other: WorkItem = { ...active, key: 'other', status: 'IDLE', group: 'other' };
    update('overview', overview(active, other));
    groupButton('running').click();
    groupButton('other').click();
    fixture.detectChanges();
    fixture.destroy();
    openCenter();
    update('overview', overview(active, other));
    expect(rows()).toHaveLength(2);
    for (const value of ['invalid', '["unknown"]']) {
      fixture.destroy();
      localStorage.setItem('termexo.workCenter.collapsedGroups', value);
      openCenter();
      expect(groupButton('running').getAttribute('aria-expanded')).toBe('false');
    }
  });

  it('scopes quick counts to the current search and never treats a viewed item as resolved', () => {
    const quick = (name: string) =>
      root.querySelector<HTMLButtonElement>('[data-testid=work-view-' + name + ']')!;
    const click = (name: string) => {
      quick(name).click();
      fixture.detectChanges();
    };
    const choose = vi.fn();
    fixture.componentInstance.selected.subscribe(choose);
    update('viewed', new Set([prompt.key]));
    groupButton('review').click();
    fixture.detectChanges();
    expect(quick('todo').textContent).toContain('2');
    click('todo');
    expect(rows().map((row) => row.dataset['status'])).toEqual(['WAITING_INPUT', 'REVIEW']);
    expect(rows()[0].textContent).toContain(i18n.t('workCenter.question'));
    expect(rows()[1].textContent).toContain(i18n.t('workCenter.verify'));
    select('workspace', 'one');
    expect(quick('all').textContent).toContain('2');
    expect(quick('todo').textContent).toContain('1');
    click('active');
    expect(rows().map((row) => row.dataset['status'])).toEqual(['RUNNING']);
    const status = select('status', 'WAITING_INPUT');
    expect(quick('active').getAttribute('aria-pressed')).toBe('false');
    expect(rows()[0].dataset['status']).toBe('WAITING_INPUT');
    click('todo');
    update('overview', overview(active));
    expect(rows()).toHaveLength(0);
    expect(status.value).toBe('todo');
    root.querySelector<HTMLButtonElement>('.empty button')!.click();
    fixture.detectChanges();
    update('overview', overview(prompt, review, active));
    expect(groupButton('review').getAttribute('aria-expanded')).toBe('false');
    expect(groupButton('running').getAttribute('aria-expanded')).toBe('false');
    expect(choose).not.toHaveBeenCalled();
  });

  it('filters queued and failed restores separately from real starts', () => {
    const waiting: WorkItem = { ...prompt, group: 'other', status: 'WAITING_RESTORE' };
    const failed: WorkItem = { ...prompt, key: 'failure', status: 'RESTORE_FAILED' };
    update('overview', overview(waiting, failed, { ...active, status: 'STARTING' }));
    expect(root.querySelector('[data-testid=work-view-active]')?.textContent).toContain('1');
    select('status', 'STARTING');
    expect(rows().map((row) => row.dataset['status'])).toEqual(['STARTING']);
    select('status', 'WAITING_RESTORE');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Waiting to restore');
    expect(rows()[0].querySelector('.detail small')).toBeNull();
    select('status', 'RESTORE_FAILED');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Restore failed');
    expect(rows()[0].textContent).toContain('Open to retry');
  });

  it('opens help on demand and dismisses it before closing the center', () => {
    const guide = root.querySelector<HTMLButtonElement>('[data-testid=work-guide-toggle]')!;
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);
    guide.click();
    fixture.detectChanges();
    expect(guide.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('aside')?.textContent).toContain(i18n.t('workCenter.openHint'));
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    guide.dispatchEvent(event);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(root.querySelector('aside')).toBeNull();
    expect(dismissed).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);
  });

  it('intersects filters and keeps the selected status visible after the last match goes away', () => {
    select('workspace', 'one');
    select('agent', 'codex');
    const status = select('status', 'WAITING_INPUT');
    expect(rows()).toHaveLength(1);
    update('overview', overview(active, review));
    expect(rows()).toHaveLength(0);
    expect(status.value).toBe('WAITING_INPUT');
    expect(root.querySelector('.empty')?.textContent).toContain(i18n.t('workCenter.noResults'));
    root.querySelector<HTMLButtonElement>('.empty button')!.click();
    fixture.detectChanges();
    expect(status.value).toBe('');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain(review.title);
  });

  it('does not switch projects if a workspace disappears while filtered', () => {
    const selected = select('workspace', 'two');
    update('overview', overview(active, prompt));
    expect(selected.value).toBe('two');
    expect(rows()).toHaveLength(0);
    update('overview', overview(review));
    expect(rows()).toHaveLength(1);
  });

  it('opens filtered running work and leaves arrow keys inside native selects alone', () => {
    const status = select('status', 'RUNNING');
    expect(rows().map((row) => row.dataset['status'])).toEqual(['RUNNING']);
    const key = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    status.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
  });

  it('windows long groups without dropping offscreen results from keyboard navigation, search or counts', () => {
    const entries = Array.from({length:1000},(_,i)=>({
      ...review, key:'item-'+i,title:'Task '+i,destination:{kind:'task' as const,id:String(i)},
    }));
    update('overview',overview(...entries));
    expect(rows().length).toBeLessThan(50);
    expect(groupButton('review').querySelector('b')?.textContent).toBe('1000');
    expect(fixture.componentInstance['matchingUnreadKeys']()).toHaveLength(1000);
    rows()[0].focus();
    for (const [key,index] of [['End',999],['ArrowUp',998],['Home',0],['ArrowUp',999]] as const) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      fixture.detectChanges();
      expect(document.activeElement?.closest('.work-row')?.getAttribute('data-index')).toBe(String(index));
      expect(rows().length).toBeLessThan(50);
    }
    fixture.componentInstance['search']('Task 518');
    fixture.detectChanges();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Task 518');
    expect(fixture.componentInstance['matchingUnreadKeys']()).toEqual(['item-518']);
  });

  it('reaches a collapsed group by keyboard when no task rows are visible', () => {
    update(
      'overview',
      overview(active, { ...prompt, key: 'idle', group: 'other', status: 'IDLE' }),
    );
    const groups = root.querySelectorAll<HTMLButtonElement>('.group-label');
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
    root.querySelector<HTMLButtonElement>('button.close')!.focus();
    expect(rows()).toHaveLength(0);
    expect(press('ArrowDown')).toBe(false);
    expect(document.activeElement).toBe(groups[0]);
    press('End');
    expect(document.activeElement).toBe(groups[1]);
    groups[1].click();
    fixture.detectChanges();
    press('ArrowDown');
    expect(document.activeElement).toBe(rows()[0]);
    expect(rows()[0].dataset['status']).toBe('IDLE');
  });

  it('searches only names across folded groups and respects filters, native editing and IME', () => {
    update('overview', overview(prompt, review, { ...active, terminalName: 'Payments UTC' }));
    const choose = vi.fn();
    fixture.componentInstance.selected.subscribe(choose);
    const press = (target: Element, key: string, isComposing = false) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }),
      );
    expect(press(root, '/', true)).toBe(true);
    expect(press(root, '/')).toBe(false);
    fixture.detectChanges();
    const input = root.querySelector<HTMLInputElement>('[data-testid=work-search]')!;
    const type = (query: string) => {
      input.value = query;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    };
    expect(document.activeElement).toBe(input);
    type(' pAyments   ONE Codex ');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Long job');
    expect(root.querySelector('.search-field small')?.textContent).toContain('1 / 3');
    expect(press(input, 'Home')).toBe(true);
    expect(press(input, 'End')).toBe(true);
    expect(press(input, 'ArrowDown', true)).toBe(true);
    expect(press(input, 'ArrowDown')).toBe(false);
    expect(document.activeElement).toBe(rows()[0]);
    select('workspace', 'two');
    expect(rows()).toHaveLength(0);
    type('preview');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Check preview');
    expect(press(input, 'Escape')).toBe(false);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid=work-search]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[data-testid=work-search-toggle]'));
    expect(rows()).toHaveLength(1);
    expect(choose).not.toHaveBeenCalled();
  });

  it('navigates visible rows, emits only on activation and restores focus on close', () => {
    const choose = vi.fn();
    const dismiss = vi.fn();
    fixture.componentInstance.selected.subscribe(choose);
    fixture.componentInstance.dismissed.subscribe(dismiss);
    const press = (target: Element, key: string) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press(root, 'ArrowDown');
    expect(document.activeElement).toBe(rows()[0]);
    press(rows()[0], 'ArrowUp');
    expect(document.activeElement).toBe(rows()[1]);
    expect(choose).not.toHaveBeenCalled();
    rows()[1].click();
    expect(choose).toHaveBeenCalledExactlyOnceWith(review);
    root.querySelector<HTMLButtonElement>('button.close')!.click();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(anchor);
  });

  it('keeps navigation in the dialog without selecting another action if a focused row disappears', () => {
    const selected = vi.fn();
    fixture.componentInstance.selected.subscribe(selected);
    rows()[0].focus();
    update('overview', overview(review, active));
    TestBed.tick();
    expect(document.activeElement).toBe(root);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(selected).not.toHaveBeenCalled();
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(rows()[0]);
  });

  it('distinguishes empty, loading and unavailable while keeping readable projects usable', () => {
    update('overview', overview());
    expect(root.querySelector('.empty')?.textContent).toContain(i18n.t('workCenter.empty'));
    update('loading', true);
    expect(root.querySelector('[role=status]')?.textContent).toContain(
      i18n.t('workCenter.loading'),
    );
    update('overview', { ...overview(prompt), unavailable: ['Project Two'] });
    update('loading', false);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Project Two');
    expect(rows()).toHaveLength(1);
    const retry = vi.fn();
    fixture.componentInstance.retry.subscribe(retry);
    root.querySelector<HTMLButtonElement>('.problem button')!.click();
    expect(retry).toHaveBeenCalledOnce();
    update('overview', overview(prompt));
    expect(root.querySelector('[role=alert]')).toBeNull();
  });

  it('supplies every language with matching keys and renders localized durations', () => {
    const expected = Object.keys(WORK_CENTER_TRANSLATIONS.en!).sort();
    update('overview', overview({ ...prompt, since: Date.now() - 181000 }));
    for (const language of i18n.languages) {
      const strings = WORK_CENTER_TRANSLATIONS[language.code];
      expect(Object.keys(strings ?? {}).sort()).toEqual(expected);
      i18n.setPreference(language.code);
      fixture.detectChanges();
      expect(root.querySelector('.detail small')?.textContent).toContain('3');
      expect(root.textContent).not.toContain('workCenter.');
    }
  });
});
