import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItem, WorkOverview } from '../core/models/work-center';
import { registerTodoTranslations } from '../core/i18n/todo.i18n';
import { AppStateService } from '../core/services/app-state.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
import { WorkspaceRepository } from '../core/services/workspace.repository';
import { MobileAttentionHomeComponent } from './mobile-attention-home';

describe('phone attention landing page', () => {
  let fixture: ComponentFixture<MobileAttentionHomeComponent>;
  let root: HTMLElement;
  let remote: RemoteConnectionService;
  let workspaceId: string;
  let overview: WorkOverview;
  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!;
  const show = (value: WorkOverview) => {
    fixture.componentRef.setInput('overview', value);
    fixture.detectChanges();
  };
  beforeEach(async () => {
    localStorage.clear();
    registerTodoTranslations();
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } },
      ],
    });
    remote = TestBed.inject(RemoteConnectionService);
    const state = TestBed.inject(AppStateService);
    workspaceId = (await state.createWorkspace('Example', 'D:/example'))!.id;
    state.createTerminal({ id: 'one', name: 'Build', agentType: 'codex' }, workspaceId);
    const item: WorkItem = {
      key: 'approval',
      workspaceId,
      workspaceName: 'Example',
      agentType: 'codex',
      title: 'Build',
      destination: { kind: 'terminal', id: 'one' },
      group: 'attention',
      status: 'WAITING_APPROVAL',
    };
    overview = {
      attention: 2,
      review: 1,
      unavailable: [],
      items: [
        item,
        {
          ...item,
          key: 'uncertain',
          destination: { kind: 'task', id: 'job' },
          title: 'Check send',
          status: 'UNCONFIRMED',
        },
        { ...item, key: 'review', group: 'review', status: 'REVIEW' },
        { ...item, key: 'running', group: 'running', status: 'THINKING' },
        { ...item, key: 'done', group: 'done', status: 'COMPLETED' },
      ],
    };
    fixture = TestBed.createComponent(MobileAttentionHomeComponent);
    root = fixture.nativeElement;
    show(overview);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('filters the overview and loads screens only on explicit demand, with no approval or write actions', async () => {
    remote.readOnly.set(true);
    const gateway = TestBed.inject(TerminalGatewayService);
    const write = vi.spyOn(gateway, 'write');
    const read = vi
      .spyOn(gateway, 'readScreenSnapshot')
      .mockResolvedValue({ sequence: 2, runtimeRevision: 0, data: 'Example screen' });
    const entered = vi.fn();
    fixture.componentInstance.enter.subscribe(entered);
    expect(
      Array.from(root.querySelectorAll<HTMLElement>('[data-key]')).map((el) => el.dataset['key']),
    ).toEqual(['approval', 'uncertain', 'review']);
    button('[data-key=approval]').click();
    fixture.detectChanges();
    expect(root.querySelector('app-attention-card')).toBeTruthy();
    expect(
      root.querySelectorAll('app-attention-card button, [data-testid=mobile-enter], textarea'),
    ).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
    button('[data-testid=mobile-load]').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(read).toHaveBeenCalledWith('one');
    await vi.waitFor(() => expect(root.textContent).toContain('Example screen'));
    fixture.componentInstance['enterTerminal']();
    expect(entered).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    button('.back').click();
    fixture.detectChanges();
    expect(root.querySelector('app-cross-workspace-peek')).toBeNull();
  });

  it('emits a revision-bound target for a writable terminal and rejects stale detail actions', () => {
    const entered = vi.fn();
    fixture.componentInstance.enter.subscribe(entered);
    button('[data-key=approval]').click();
    fixture.detectChanges();
    button('[data-testid=mobile-enter]').click();
    expect(entered).toHaveBeenCalledWith({ workspaceId, id: 'one', runtimeRevision: 0 });
    show({ ...overview, items: overview.items.slice(1) });
    expect(root.querySelector('[data-testid=mobile-enter]')).toBeNull();
    expect(root.querySelector('.empty[role=status]')).toBeTruthy();
    button('.back').click();
    fixture.detectChanges();
    button('[data-key=uncertain]').click();
    fixture.detectChanges();
    expect(root.querySelector('.uncertain')).toBeTruthy();
    expect(root.querySelector('[data-testid=mobile-enter]')).toBeNull();
  });

  it('keeps a local start preference and offers a read-only retry for partial sources', () => {
    remote.readOnly.set(true);
    const retry = vi.fn();
    fixture.componentInstance.retry.subscribe(retry);
    show({ ...overview, items: [], unavailable: ['second'] });
    button('[role=alert] button').click();
    expect(retry).toHaveBeenCalledOnce();
    const field = root.querySelector('select')!;
    expect(field.value).toBe('attention');
    field.value = 'terminal';
    field.dispatchEvent(new Event('change'));
    expect(TestBed.inject(WorkbenchPreferencesService).settings().phoneHome).toBe('terminal');
    expect(JSON.parse(localStorage.getItem('termexo.workbenchPreferences.v1')!).phoneHome).toBe(
      'terminal',
    );
    fixture.componentRef.setInput('loading', true);
    fixture.detectChanges();
    expect(button('[role=alert] button').disabled).toBe(true);
    expect(root.querySelector('[aria-busy=true]')).toBeTruthy();
  });
});
