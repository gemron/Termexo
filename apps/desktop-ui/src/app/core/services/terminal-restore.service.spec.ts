import { TestBed } from '@angular/core/testing';
import type { TerminalSession, Workspace } from '../models/workspace.models';
import { RESTORE_INTERVAL_MS, TerminalRestoreService } from './terminal-restore.service';

function workspace(id: string, count: number): Workspace {
  return {
    id, name: id, projectPath: '/', projectType: '', activeBranch: '', favorite: false,
    lastOpenedAt: 0, layout: 'single',
    terminals: Array.from({ length: count }, (_, index) => ({
      id: id + index, name: String(index), agentType: 'codex', shell: 'pwsh',
      model: '', branch: '', workingDirectory: '/', runtimeRevision: 3, status: 'STARTING',
    })),
  };
}

describe('desktop terminal restoration', () => {
  let restore: TerminalRestoreService;
  const prepare = vi.fn(async (_terminal: TerminalSession) => true);
  const first = workspace('a', 14);
  const second = workspace('b', 3);
  const workspaces = [first, second];
  const admissions = () => prepare.mock.calls.map(([terminal]) => terminal.id);

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    prepare.mockReset();
    restore = TestBed.inject(TerminalRestoreService);
    restore.begin(workspaces.flatMap(w => w.terminals), prepare);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('defaults to on-demand restoration so hidden saved tabs do not start on launch', async () => {
    expect(restore.mode()).toBe('on-demand');
    restore.update(workspaces, first, ['a2', 'a4'], 'a4');
    await vi.advanceTimersByTimeAsync(30_000);
    restore.settled('a2', 3);
    restore.settled('a4', 3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admissions()).toEqual(['a4', 'a2']);
    expect(restore.state(first.terminals[0])).toBe('waiting');
  });

  it('restores the selected tab first, then visible panes and spaces out every background start in batch mode', async () => {
    restore.setMode('batch');
    restore.update(workspaces, first, ['a7', 'a12'], 'a12');
    expect(admissions()).toEqual(['a12']);
    await vi.advanceTimersByTimeAsync(RESTORE_INTERVAL_MS - 1);
    expect(restore.state(first.terminals[12])).toBeUndefined();
    expect(restore.state(first.terminals[0])).toBe('waiting');
    expect(restore.statusMeta(first.terminals[0])).toMatchObject({ tone: 'neutral', labelKey: 'restore.waiting' });
    expect(restore.inactive(first.terminals[0])).toBe(true);
    expect(restore.inactive(first.terminals[12])).toBe(false);
    expect(admissions()).toEqual(['a12']);
    restore.settled('a12', 3);
    await vi.advanceTimersByTimeAsync(1);
    expect(admissions()).toEqual(['a12', 'a7']);
    for (let i = 2; i < 14; ++i) {
      restore.settled(admissions().at(-1)!, 3);
      await vi.advanceTimersByTimeAsync(RESTORE_INTERVAL_MS);
      expect(admissions()).toHaveLength(i + 1);
    }
    expect(new Set(admissions())).toEqual(new Set(first.terminals.map(t => t.id)));
    expect(restore.state(second.terminals[0])).toBe('waiting');
  });

  it('reserves at most two slots through the first PTY replay and promotes a tab selected mid-flight', async () => {
    restore.setMode('batch');
    restore.update(workspaces, first, ['a0'], 'a0');
    restore.update(workspaces, first, ['a5'], 'a5');
    restore.update(workspaces, first, ['a9'], 'a9');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admissions()).toEqual(['a0', 'a5']);
    restore.settled('a5', 2);
    expect(admissions()).toHaveLength(2);
    restore.settled('a5', 3);
    expect(admissions()).toEqual(['a0', 'a5', 'a9']);
    restore.settled('a0', 3);
    await vi.advanceTimersByTimeAsync(RESTORE_INTERVAL_MS);
    expect(admissions().at(-1)).toBe('a1');
  });

  it('switches the priority workspace and never queues new tabs or revives removed or replaced ones', async () => {
    restore.setMode('batch');
    restore.update(workspaces, first, ['a1'], 'a1');
    restore.update(workspaces, second, ['b0'], 'b0');
    const fresh = { ...second.terminals[0], id: 'fresh' };
    const replaced = { ...second.terminals[1], runtimeRevision: 4 };
    const updated = { ...second, terminals: [fresh, replaced, second.terminals[2]] };
    restore.update([first, updated], updated, ['fresh'], 'fresh');
    expect(restore.state(fresh)).toBeUndefined();
    expect(restore.state(replaced)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(RESTORE_INTERVAL_MS);
    expect(admissions()).toEqual(['a1', 'b0', 'b2']);
    restore.settled('a1', 3);
    restore.settled('b2', 3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(admissions()).toHaveLength(3);
  });

  it('does not loop on a failed preparation, unblocks the queue and accepts one retry', async () => {
    restore.setMode('batch');
    prepare.mockRejectedValueOnce(new Error('missing configuration'));
    restore.update(workspaces, first, ['a3'], 'a3');
    await vi.advanceTimersByTimeAsync(RESTORE_INTERVAL_MS);
    expect(admissions()).toEqual(['a3', 'a0']);
    expect(restore.state(first.terminals[3])).toBe('failed');
    expect(restore.inactive(first.terminals[3])).toBe(true);
    expect(restore.statusMeta(first.terminals[3]).tone).toBe('danger');
    restore.retry(first.terminals[3]);
    restore.retry(first.terminals[3]);
    await vi.advanceTimersByTimeAsync(0);
    expect(admissions()).toEqual(['a3', 'a0', 'a3']);
    expect(restore.state(first.terminals[3])).toBeUndefined();
  });

  it('restores only visible panes on demand, persists the choice, and resumes batches without duplicates', async () => {
    restore.setMode('on-demand');
    restore.update(workspaces, first, ['a2', 'a4'], 'a4');
    await vi.advanceTimersByTimeAsync(30_000);
    restore.settled('a2', 3);
    restore.settled('a4', 3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admissions()).toEqual(['a4', 'a2']);
    expect(TestBed.runInInjectionContext(() => new TerminalRestoreService()).mode()).toBe('on-demand');
    restore.setMode('batch');
    expect(TestBed.runInInjectionContext(() => new TerminalRestoreService()).mode()).toBe('batch');
    expect(admissions()).toEqual(['a4', 'a2', 'a0']);
    restore.setMode('on-demand');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admissions()).toHaveLength(3);
  });

  it('cancels the timer on teardown and ignores a late preparation', async () => {
    let finish!: (started: boolean) => void;
    prepare.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    restore.update(workspaces, first, ['a0'], 'a0');
    TestBed.resetTestingModule();
    finish(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(admissions()).toEqual(['a0']);
  });

  it('keeps the current mode and exposes an error if the preference cannot be saved', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    restore.setMode('batch');
    expect(restore.mode()).toBe('on-demand');
    expect(restore.saveFailed()).toBe(true);
  });
});
