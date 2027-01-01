import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerTodoTranslations } from '../core/i18n/todo.i18n';
import { AppStateService } from '../core/services/app-state.service';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { TaskRunnerService } from '../core/services/task-runner.service';
import { TodoService } from '../core/services/todo.service';
import { TaskSplitDialogComponent } from './task-split-dialog';
import { TaskFamilyPanelComponent } from './task-family-panel';

describe('TaskSplitDialogComponent', () => {
  beforeEach(() => {
    window.localStorage.clear();
    registerTodoTranslations();
    TestBed.configureTestingModule({});
  });

  async function setup() {
    const state = TestBed.inject(AppStateService);
    const todos = TestBed.inject(TodoService);
    const runner = TestBed.inject(TaskRunnerService);
    const origin = (await state.createWorkspace('Origin', 'D:/origin'))!;
    const target = (await state.createWorkspace('Target', 'D:/target'))!;
    const board = todos.ensureWorkspace(origin);
    todos.ensureWorkspace(target);
    const parent = todos.createTask(origin.id, {
      projectId: board.projects[0].id,
      title: 'Release',
      description: 'Prepare',
      acceptanceCriteria: 'Tests green',
      priority: 'high',
      workingDirectory: origin.projectPath,
      agentType: 'opencode',
      profileId: '',
      modelName: 'default',
    })!;
    const fixture = TestBed.createComponent(TaskSplitDialogComponent);
    fixture.componentRef.setInput('parent', parent);
    fixture.componentRef.setInput('options', [
      { key: 'oc', agentType: 'opencode', profileId: '', modelName: 'default', label: 'OpenCode' },
    ]);
    fixture.detectChanges();
    const dialog = fixture.componentInstance;
    const [first, second] = dialog['rows']();
    return { dialog, fixture, todos, runner, parent, first, second, origin, target };
  }

  it('focuses the first missing requirement and returns to the title after preview', async () => {
    const { dialog, fixture, first, second } = await setup();
    dialog['change'](first, { description: 'Test desktop' });
    expect(dialog['review']()).toBe(false);
    fixture.detectChanges();
    const root = fixture.nativeElement;
    const required = root.querySelectorAll('textarea')[2];
    expect(required.getAttribute('aria-invalid')).toBe('true');
    await vi.waitFor(() => expect(document.activeElement).toBe(required));
    dialog['change'](second, { description: 'Test mobile' });
    expect(dialog['review']()).toBe(true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector('.review-note')));
    dialog['edit']();
    fixture.detectChanges();
    await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector('.row-name')));
  });

  it('warns for shared folders and makes no changes when preview is cancelled', async () => {
    const { dialog, fixture, todos, runner, parent, first, second } = await setup();
    const run = vi.spyOn(runner, 'executeTask');
    expect(dialog['review']()).toBe(false);
    dialog['change'](first, { description: 'First audit' });
    dialog['change'](second, { description: 'Other audit' });
    expect(dialog['review']()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('article .warn')).toHaveLength(2);
    const prompts = fixture.nativeElement.querySelectorAll('pre');
    expect(prompts[0].textContent).toContain('First audit');
    expect(prompts[1].textContent).toContain('Tests green');
    dialog['close']();
    expect(todos.task(parent.id)?.childRefs).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps the remaining rows manual on disconnect and forgets unused memory', async () => {
    const { dialog, todos, runner, parent, first, second } = await setup();
    const memory = TestBed.inject(PersonalMemoryService);
    const remote = TestBed.inject(RemoteConnectionService);
    for (const row of [first, second]) {
      dialog['change'](row, {
        description: 'Check ' + row.id,
        attachment: { projectId: row.projectId, text: 'Private only for ' + row.id },
      });
    }
    expect(dialog['review']()).toBe(true);
    const run = vi.spyOn(runner, 'executeTask').mockImplementation(async () => {
      remote.connectionEpoch.update((value) => value + 1);
    });
    await dialog['send']();
    const children = todos.family(todos.task(parent.id)!).rows.map((row) => row.task!);
    expect(run).toHaveBeenCalledOnce();
    expect(children.map((child) => child.stage)).toEqual(['todo', 'todo']);
    for (const child of children)
      expect(memory.selection(child.id, child.projectId)).toBeUndefined();
  });

  it('persists every linked task before dispatch, then retries the failed task alone', async () => {
    const { dialog, todos, runner, parent, first, second, target } = await setup();
    dialog['change'](first, { description: 'UI' });
    dialog['change'](second, { workspaceId: target.id, description: 'Server', required: false });
    expect(dialog['review']()).toBe(true);
    expect(dialog['previews']().some((row) => row.conflict)).toBe(false);
    const prompts = dialog['previews']().map((row) => row.prompt);
    const count: number[] = [];
    const run = vi.spyOn(runner, 'executeTask').mockImplementation(async (id) => {
      const current = todos.task(id)!;
      count.push(todos.family(todos.task(parent.id)!).rows.filter((r) => r.task).length);
      if (current.workspaceId === target.id) throw new Error('not installed');
      todos.beginExecution(id, { terminalId: 'abc' });
    });
    await Promise.all([dialog['send'](), dialog['send']()]);
    expect(count).toEqual([2, 2]);
    const family = todos.family(todos.task(parent.id)!);
    const [ok, failed] = family.rows;
    expect(ok.running).toBe(true);
    expect(failed.failed).toBe(true);
    expect(failed.task?.workingDirectory).toBe(target.projectPath);
    expect(family.optionalWarnings).toBe(1);
    expect(run.mock.calls).toEqual([
      [ok.task!.id, prompts[0]],
      [failed.task!.id, prompts[1]],
    ]);
    run.mockReset().mockResolvedValue(undefined);
    const panel = TestBed.createComponent(TaskFamilyPanelComponent);
    panel.componentRef.setInput('parent', todos.task(parent.id));
    panel.detectChanges();
    panel.nativeElement.querySelector('article.failed .btn-primary').click();
    expect(run.mock.calls).toEqual([[failed.task!.id]]);
    expect(todos.task(ok.task!.id)?.attempts).toBe(1);
  });
});
