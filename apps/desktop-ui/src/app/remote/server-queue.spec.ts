import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppStateService } from '../core/services/app-state.service';
import type { invoke } from '../core/services/backend-bridge';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import {
  groupJobs,
  SERVER_JOB_TRANSPORT,
  ServerQueueComponent,
  type ServerJob,
} from './server-queue';

const task = (id: string, status: ServerJob['status'], acknowledged = false): ServerJob => ({
  id,
  status,
  acknowledged,
  checkpoint: 'executing',
  workspaceId: 'p',
  workspaceName: 'Project',
  actionId: 'test',
  actionName: 'Run tests',
  submittedAt: 101,
  startedAt: 102,
  finishedAt: ['queued', 'running', 'stopping'].includes(status) ? null : 103,
  exitCode: null,
  reason: null,
  before: { head: null, dirty: null },
  after: null,
  timeoutSeconds: 60,
});
const plan = {
  workspaceId: 'p',
  actionId: 'test',
  workspaceName: 'Project',
  actionName: 'Run tests',
  command: 'npm test',
  stamp: 'reviewed',
  version: { head: null, dirty: null },
  environmentNames: [],
  directory: 'D:/a',
  shell: 'cmd',
};
function render(viewer = false) {
  const connection = { readOnly: signal(viewer), state: signal('ready') };
  const ws = { id: 'p', name: 'Project', commonActions: [{ id: 'test', name: 'Run tests' }] };
  const state = { workspaces: signal([ws]), activeWorkspace: signal(ws) };
  const call = vi.fn<typeof invoke>();
  call.mockImplementation(async (command, args) => {
    if (command === 'list_server_jobs') return { jobs: [task('1', 'failed')], paused: false };
    if (args?.['op'] === 'prepare') return plan;
    return null;
  });
  TestBed.configureTestingModule({
    providers: [
      { provide: SERVER_JOB_TRANSPORT, useValue: call },
      { provide: AppStateService, useValue: state },
      { provide: RemoteConnectionService, useValue: connection },
    ],
  });
  const fixture = TestBed.createComponent(ServerQueueComponent);
  fixture.detectChanges();
  const page = fixture.componentInstance;
  const dialog = (fixture.nativeElement as HTMLElement).querySelector('dialog')!;
  dialog.showModal = vi.fn();
  dialog.close = vi.fn();
  return { page, dialog, fixture, connection, call, state };
}
describe('standalone server queue', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.resetAllMocks();
  });
  it('keeps failures separate from acknowledged history and orders pending items oldest first', () => {
    const groups = groupJobs([
      task('a', 'failed'),
      task('b', 'queued'),
      task('c', 'timeout', true),
      task('d', 'running'),
      task('e', 'changed'),
      task('f', 'interrupted'),
    ]);
    expect(groups.attention.map((j) => j.id)).toEqual(['a', 'e', 'f']);
    expect(groups.active.map((j) => j.id)).toEqual(['d', 'b']);
    expect(groups.history.map((j) => j.id)).toEqual(['c']);
  });
  it('requires preview, validates time and never sends commands or environment in the enqueue request', async () => {
    const { page, call, state } = render();
    page['create']();
    page['actionId'].set('test');
    for (const bad of [0, 1.5, 121, null]) {
      page['minutes'].set(bad);
      await page['preview']();
    }
    await page['submit']();
    expect(call.mock.calls.every((c) => c[0] === 'list_server_jobs')).toBe(true);
    page['minutes'].set(4);
    await page['preview']();
    expect(page['page']()).toBe('plan');
    expect(page['readablePath']('\\\\?\\D:\\sample')).toBe('D:\\sample');
    state.workspaces.set([]);
    await page['submit']();
    const entries = call.mock.calls.filter((c) => c[1]?.['op'] === 'enqueue');
    expect(entries).toHaveLength(1);
    expect(entries[0][1]).toEqual({
      op: 'enqueue',
      id: expect.any(String),
      workspaceId: 'p',
      actionId: 'test',
      stamp: 'reviewed',
      timeoutSeconds: 240,
    });
    expect(page['page']()).toBe('list');
  });
  it('distinguishes a new host, an unavailable workspace and an empty action list', async () => {
    const { page, fixture, state, dialog, call } = render();
    state.workspaces.set([]);
    page['open']();
    await page['refresh']();
    fixture.detectChanges();
    expect(dialog.querySelector('[data-testid=queue-setup]')).toBeTruthy();
    expect(dialog.querySelector<HTMLButtonElement>('[data-testid=queue-create]')?.disabled).toBe(
      true,
    );
    expect(page['setupHint']()).toBe('queue.noWorkspace');
    const other = { ...state.activeWorkspace(), id: 'other', commonActions: [] };
    state.workspaces.set([other]);
    page['create'](task('gone', 'failed'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page['setupHint']()).toBe('queue.chooseWorkspace');
    const workspace = dialog.querySelector<HTMLSelectElement>('[data-testid=queue-workspace]')!;
    expect(workspace.value).toBe('');
    expect(document.activeElement).toBe(workspace);
    workspace.value = 'other';
    workspace.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(page['error']()).toBe('');
    expect(page['setupHint']()).toBe('queue.none');
    state.workspaces.set([{ ...other, commonActions: [{ id: 'new', name: 'Another action' }] }]);
    page['actionId'].set('old');
    fixture.detectChanges();
    expect(page['setupHint']()).toBe('queue.changedPlan');
    await page['preview']();
    expect(call.mock.calls.every((c) => c[0] === 'list_server_jobs')).toBe(true);
  });
  it('explains fractional or missing budgets and recovers in place', async () => {
    const { page, fixture, dialog } = render();
    page['open']();
    await page['refresh']();
    page['create']();
    page['actionId'].set('test');
    for (const n of [null, 0, 1.5, 121, 120, 1]) {
      page['minutes'].set(n);
      fixture.detectChanges();
      await fixture.whenStable();
      const invalid = n !== 120 && n !== 1;
      expect(
        dialog.querySelector('[data-testid=queue-minutes]')?.getAttribute('aria-invalid'),
      ).toBe(String(invalid));
      expect(!!dialog.querySelector('#queue-invalid-time')).toBe(invalid);
      expect(dialog.querySelector<HTMLButtonElement>('[data-testid=queue-preview]')?.disabled).toBe(
        invalid,
      );
    }
  });
  it('confirms acknowledgment without repeating a check', async () => {
    const { page, fixture, dialog, call } = render();
    page['open']();
    await page['refresh']();
    fixture.detectChanges();
    const failed = task('1', 'failed');
    call.mockImplementation(async (command) =>
      command === 'list_server_jobs'
        ? { paused: false, jobs: [{ ...failed, acknowledged: true }] }
        : null,
    );
    await page['review'](failed);
    await page['refresh']();
    fixture.detectChanges();
    expect(dialog.querySelector('[role=status]')?.textContent).toContain(failed.actionName);
    expect(page['groups']().attention).toHaveLength(0);
    expect(page['groups']().history).toHaveLength(1);
    expect(
      call.mock.calls.filter((c) => c[0] === 'control_server_job').map((c) => c[1]?.['op']),
    ).toEqual(['acknowledge']);
  });
  it('preserves the chosen action and budget while editing, drops the old plan and rechecks the host', async () => {
    const { page, call, state } = render();
    page['create']();
    page['minutes'].set(2);
    page['actionId'].set('test');
    await page['preview']();
    page['editPlan']();
    expect(page['page']()).toBe('action');
    expect(page['actionId']()).toBe('test');
    expect(page['minutes']()).toBe(2);
    expect(page['plan']()).toBeNull();
    await page['submit']();
    expect(call.mock.calls.some((c) => c[1]?.['op'] === 'enqueue')).toBe(false);
    await page['preview']();
    expect(call.mock.calls.filter((c) => c[1]?.['op'] === 'prepare')).toHaveLength(2);
    state.workspaces.set([]);
    page['editPlan']();
    expect(page['actionId']()).toBe('');
    expect(page['error']()).toBeTruthy();
  });

  it('shows the actual outcome of the submitted job instead of a stale queued message', async () => {
    const { page, fixture, call, dialog } = render();
    page['open']();
    await page['refresh']();
    page['create'](task('previous', 'failed'));
    await page['preview']();
    let submitted = '';
    call.mockImplementation(async (command, args) => {
      if (args?.['op'] === 'enqueue') submitted = String(args['id']);
      if (command === 'list_server_jobs')
        return { paused: false, jobs: [{ ...task(submitted, 'failed'), exitCode: 7 }] };
      return null;
    });
    await page['submit']();
    await page['refresh']();
    fixture.detectChanges();
    expect(page['message']()).toBe('');
    expect(page['submitted']()?.status).toBe('failed');
    expect(
      dialog.querySelector('[data-testid="queue-result"][role="alert"]')?.textContent,
    ).toContain('7');
  });

  it('returns from a log to the prior scroll offset and action', async () => {
    const { page, dialog, fixture } = render();
    page['open']();
    await page['refresh']();
    fixture.detectChanges();
    const main = dialog.querySelector('main')!;
    main.scrollTop = 612;
    await page['output'](task('1', 'failed'));
    fixture.detectChanges();
    expect(main.scrollTop).toBe(0);
    page['escape']();
    fixture.detectChanges();
    expect(main.scrollTop).toBe(612);
    expect(document.activeElement).toBe(dialog.querySelector('[data-op="log"]'));
  });

  it('retains the confirmed request id across an ambiguous timeout', async () => {
    const { page, call } = render();
    page['create'](task('retry', 'failed'));
    await page['preview']();
    call.mockRejectedValueOnce(new Error('timed out'));
    await page['submit']();
    expect(page['page']()).toBe('plan');
    page['editPlan']();
    expect(page['page']()).toBe('plan');
    await page['submit']();
    const ids = call.mock.calls.filter((c) => c[1]?.['op'] === 'enqueue').map((c) => c[1]?.['id']);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });
  it('does not show controls or retrieve logs for a viewer, even after a stale click', async () => {
    const { page, dialog, call, fixture } = render(true);
    page['open']();
    await page['refresh']();
    fixture.detectChanges();
    expect(dialog.querySelectorAll('article')).toHaveLength(1);
    expect(dialog.querySelectorAll('main button')).toHaveLength(0);
    const job = task('1', 'failed');
    page['create'](job);
    await page['output'](job);
    await page['review'](job);
    await page['cancel']();
    expect(call.mock.calls.every((c) => c[0] === 'list_server_jobs')).toBe(true);
  });
  it('confirms cancellation separately and clears the open modal on sign out', async () => {
    const { page, call, connection, fixture, dialog } = render();
    page['open']();
    page['confirmCancel'](task('running-1', 'running'));
    expect(call.mock.calls.some((c) => c[1]?.['op'] === 'cancel')).toBe(false);
    await page['cancel']();
    expect(call.mock.calls.find((c) => c[1]?.['op'] === 'cancel')?.[1]).toEqual({
      op: 'cancel',
      id: 'running-1',
    });
    connection.state.set('unauthorized');
    fixture.detectChanges();
    expect(page['show']()).toBe(false);
    expect(page['snapshot']()).toBe(null);
    expect(dialog.close).toHaveBeenCalled();
  });
  it('discards a late snapshot and clears stale errors on a successful retry', async () => {
    const { page, call } = render();
    let release!: (r: unknown) => void;
    call.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const delayed = page['refresh']();
    call.mockRejectedValueOnce(new Error('connection lost'));
    await page['refresh']();
    expect(page['loadFailed']()).toBe(true);
    await page['refresh']();
    expect(page['loadFailed']()).toBe(false);
    release({ jobs: [], paused: true });
    await delayed;
    expect(page['groups']().attention).toHaveLength(1);
    expect(page['snapshot']()?.paused).toBe(false);
  });
  it('offers a direct shortcut to Common Actions when the workspace has no saved actions', () => {
    const { page, dialog, fixture, state } = render();
    const requested = vi.fn();
    fixture.componentInstance.manageActionsRequested.subscribe(requested);
    const emptyWs = { ...state.workspaces()[0], id: 'empty-ws', name: 'Empty', commonActions: [] };
    state.workspaces.set([emptyWs]);
    state.activeWorkspace.set(emptyWs);
    page['open']();
    page['create']();
    fixture.detectChanges();
    const button = dialog.querySelector<HTMLButtonElement>('[data-testid="queue-open-actions"]');
    expect(button).not.toBeNull();
    button!.click();
    fixture.detectChanges();
    expect(requested).toHaveBeenCalledWith('empty-ws');
    expect(page['show']()).toBe(false);
  });
});
