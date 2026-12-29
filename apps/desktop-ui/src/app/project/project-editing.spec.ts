import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { isScene } from './work-scene';
import { AppStateService } from '../core/services/app-state.service';
import { ProjectRecordsService, projectScope } from '../core/services/project-records.service';
import { TodoService } from '../core/services/todo.service';
import type { Workspace } from '../core/models/workspace.models';
import { ProjectPanelComponent } from './project-panel';
import { isDecision, type Decision } from './project-memory';
import { isDelivery, newDelivery, type IssueSnapshot } from './delivery';

const workspace = {
  id: 'ux',
  name: 'Checkout',
  projectPath: 'D:/checkout',
  terminals: [],
} as unknown as Workspace;
const scope = projectScope(workspace);
const original: Decision = { id: 'item', text: 'Original', createdAt: 5, updatedAt: 7 };
const changed: Decision = { ...original, text: 'Saved in another window', updatedAt: 8 };
const snapshot: IssueSnapshot = {
  url: 'https://github.com/example/demo/issues/9',
  title: 'Check sample',
  body: 'Review the order count',
  updatedAt: '2026-12-27T05:00:00Z',
  state: 'open',
  comments: [],
};

beforeEach(() => {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      { provide: AppStateService, useValue: { statusOccurrence: vi.fn() } },
      { provide: TodoService, useValue: { projectsFor: () => [], tasksFor: () => [] } },
    ],
  });
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function panel(page: 'notes' | 'scenes' | 'delivery' = 'notes') {
  const storage = TestBed.inject(ProjectRecordsService);
  const fixture = TestBed.createComponent(ProjectPanelComponent);
  const root = fixture.nativeElement as HTMLElement;
  for (const [name, input] of Object.entries({
    workspace,
    request: { page },
    send: vi.fn(),
    restore: vi.fn(),
    layout: {},
  }))
    fixture.componentRef.setInput(name, input);
  const el = (id: string) => root.querySelector<HTMLInputElement>('[data-testid="' + id + '"]')!;
  const draw = async () => {
    fixture.detectChanges();
    // Allow pending storage reads and writes to settle before rendering the next view.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const tap = async (id: string) => {
    expect(el(id), id + ' · ' + root.textContent?.trim().slice(0, 200)).toBeTruthy();
    el(id).click();
    await draw();
  };
  const fill = async (id: string, value: string) => {
    el(id).value = value;
    el(id).dispatchEvent(new Event('input', { bubbles: true }));
    await draw();
  };
  const backdrop = async () => {
    root.querySelector('.backdrop')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await draw();
  };
  await draw();
  return { storage, fixture, root, draw, tap, fill, el, backdrop };
}

describe('project memory selection and preview', () => {
  it('lets the browser edit the evidence query and searches only on a non-composing Enter', async () => {
    const { fixture, tap, el, fill } = await panel();
    await tap('project-sources');
    const input = el('source-query');
    input.focus();
    const search = vi.spyOn(fixture.componentInstance as unknown as { search(): Promise<void> }, 'search');
    const press = (key: string, options: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    for (const key of ['a', ' ', 'Backspace', 'ArrowLeft', 'Delete']) expect(press(key), key).toBe(true);
    expect(press('v', { ctrlKey: true })).toBe(true);
    expect(press('Enter', { isComposing: true })).toBe(true);
    expect(search).not.toHaveBeenCalled();
    await fill('source-query', '会话 abc');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('会话 abc');
    press('Enter');
    expect(search).toHaveBeenCalledOnce();
  });

  async function withNotes(texts: string[]) {
    await TestBed.inject(ProjectRecordsService).save(
      scope,
      'memory',
      0,
      texts.map((text, i) => ({ ...original, id: 'item-' + i, text })),
    );
    return panel();
  }

  it('dismisses the guide first and keeps its shortcuts keyboard accessible', async () => {
    const { tap, el, draw, fixture } = await panel();
    const close = vi.fn();
    fixture.componentInstance.dismissed.subscribe(close);
    await tap('project-guide-toggle');
    expect(el('project-guide')).toBeTruthy();
    el('guide-scenes').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await draw();
    expect(el('project-guide')).toBeNull();
    expect(document.activeElement).toBe(el('project-guide-toggle'));
    expect(close).not.toHaveBeenCalled();
    await tap('project-guide-toggle');
    await tap('guide-scenes');
    expect(el('scene-new')).toBeTruthy();
    expect(document.activeElement).toBe(el('project-scenes'));
    await tap('project-guide-toggle');
    await tap('guide-sources');
    expect(document.activeElement).toBe(el('source-query'));
  });

  it('guides a first decision without putting sample text into the editor or sending anything', async () => {
    const { el, tap, fill, storage, fixture, backdrop } = await panel();
    const send = vi.fn();
    fixture.componentRef.setInput('send', send);
    expect(el('memory-start')).toBeTruthy();
    expect(el('memory-review')).toBeNull();
    await tap('memory-new');
    await tap('memory-example-1');
    expect(el('decision-text').value).toBe('');
    expect(el('decision-save').disabled).toBe(true);
    await fill('decision-text', 'Check the Windows installer');
    await tap('memory-example-2');
    expect(el('decision-text').value).toBe('Check the Windows installer');
    await tap('decision-save');
    expect((await storage.read(scope, 'memory', isDecision)).items[0].text).toBe('Check the Windows installer');
    expect(el('memory-choice-0').checked).toBe(false);
    await tap('memory-use');
    expect(el('memory-prompt').textContent).toContain('1. Check the Windows installer');
    expect(el('memory-send').disabled).toBe(true);
    await backdrop();
    expect(el('memory-choice-0').checked).toBe(true);
    expect(document.activeElement).toBe(el('memory-review'));
    expect(send).not.toHaveBeenCalled();
  });

  it('retries copy without a recipient and never copies evidence or an unselected note', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    const { fixture, tap, el, root, fill, draw } = await withNotes(['Keep private']);
    const send = vi.fn();
    fixture.componentRef.setInput('send', send);
    fixture.componentRef.setInput('sessions', [{
      id: 'local', agentType: 'codex', title: 'Source', summary: 'Private evidence',
      projectPath: workspace.projectPath, lastUsedAt: 5,
    }]);
    await draw();
    await tap('project-sources');
    await tap('evidence-add');
    await fill('decision-text', 'Confirmed decision');
    await tap('decision-save');
    await tap('project-sources');
    await tap('evidence-view');
    expect(document.activeElement).toBe(el('memory-detail'));
    await tap('memory-use');
    const expected = el('memory-prompt').textContent;
    expect(expected).toContain('Confirmed decision');
    expect(expected).not.toContain('Private evidence');
    expect(expected).not.toContain('Keep private');
    vi.stubGlobal('navigator', { language: navigator.language, userAgent: navigator.userAgent, clipboard: { writeText } });
    await tap('memory-copy');
    expect(root.querySelector('.copy-preview [role=alert]')).toBeTruthy();
    expect(el('memory-prompt').textContent).toBe(expected);
    await tap('memory-copy');
    expect(root.querySelector('.copy-preview [role=status]')).toBeTruthy();
    expect(writeText.mock.calls).toEqual([[expected], [expected]]);
    expect(send).not.toHaveBeenCalled();
    expect(el('memory-send').disabled).toBe(true);
  });

  it('finds evidence from the welcome screen and retries failed searches in place', async () => {
    const { fixture, tap, el, fill, draw, storage } = await panel();
    await tap('memory-find');
    expect(document.activeElement).toBe(el('source-query'));
    expect(el('source-manual')).toBeTruthy();
    const search = vi.spyOn(storage, 'search')
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({ scanned: 1, hits: [], partial: false, unavailable: 0 });
    fixture.componentRef.setInput('sessions', [{
      id: 's', agentType: 'codex', title: 'Orders', projectPath: workspace.projectPath, lastUsedAt: 5,
    }]);
    await draw();
    await fill('source-query', 'absent');
    await tap('search-body');
    expect(el('source-retry')).toBeTruthy();
    await tap('source-retry');
    expect(search).toHaveBeenCalledTimes(2);
    expect(el('source-retry')).toBeNull();
    expect(el('source-query').value).toBe('absent');
    await tap('source-reset');
    expect(el('evidence-add')).toBeTruthy();
    expect(document.activeElement).toBe(el('source-query'));
  });

  it('starts each new decision at the top without losing the reading position on the same decision', async () => {
    const { root, draw, fill, tap } = await withNotes(['Orders', 'Payments']);
    const detail = () => root.querySelector<HTMLElement>('.detail')!;
    const pick = root.querySelectorAll<HTMLButtonElement>('.pick');
    expect(detail().tabIndex).toBe(0);
    detail().scrollTop = 320;
    await tap('memory-choice-0');
    expect(detail().scrollTop).toBe(320);
    pick[1].click();
    await draw();
    expect(detail().textContent).toContain('Payments');
    expect(detail().scrollTop).toBe(0);
    detail().scrollTop = 120;
    await fill('memory-filter', 'Orders');
    expect(detail().textContent).toContain('Orders');
    expect(detail().scrollTop).toBe(0);
    await fill('memory-filter', 'No match');
    expect(detail()).toBeNull();
  });

  it('defaults to cancel and restores the correct delete button for a decision or a saved scene', async () => {
    const storage = TestBed.inject(ProjectRecordsService);
    await storage.save(
      scope,
      'scenes',
      0,
      ['First', 'Second'].map((id) => ({
        id,
        name: id,
        branch: 'main',
        note: '',
        at: 8,
        zoom: false,
        tabs: [],
        layout: { order: [], pins: [], hidden: [] },
      })),
    );
    const { tap, el, backdrop } = await withNotes(['Orders']);
    await tap('decision-delete');
    expect(document.activeElement).toBe(el('project-delete-cancel'));
    await backdrop();
    expect(document.activeElement).toBe(el('decision-delete'));
    expect(el('project-delete-confirm')).toBeNull();
    await tap('project-scenes');
    await tap('scene-delete-1');
    expect(document.activeElement).toBe(el('project-delete-cancel'));
    await tap('project-delete-cancel');
    expect(document.activeElement).toBe(el('scene-delete-1'));
    expect((await storage.read(scope, 'scenes', isScene)).items).toHaveLength(2);
    expect((await storage.read(scope, 'memory', isDecision)).items).toHaveLength(1);
  });

  it('shows decisions outside search, preserves selection order and requires a fresh recipient', async () => {
    const { el, tap, fill, root, backdrop, fixture } = await withNotes([
      'Bank',
      'Orders',
      'Local only',
    ]);
    const send = vi.fn();
    fixture.componentRef.setInput('send', send);
    await tap('memory-choice-2');
    await fill('memory-filter', 'Orders');
    expect(el('memory-hidden').textContent).toContain('1');
    await tap('memory-choice-0');
    expect(el('memory-selected').textContent).toContain('2');
    await tap('memory-selected');
    expect(el('memory-hidden')).toBeNull();
    expect(el('memory-selected').getAttribute('aria-pressed')).toBe('true');
    expect(Array.from(root.querySelectorAll('.pick strong'), (n) => n.textContent)).toEqual([
      'Local only',
      'Orders',
    ]);
    await tap('memory-review');
    expect(el('memory-prompt').textContent).toContain('1. Local only\n2. Orders');
    expect(el('memory-prompt').textContent).not.toContain('Bank');
    expect(el('memory-target').value).toBe('');
    expect(el('memory-send').disabled).toBe(true);
    await backdrop();
    expect(el('memory-selected').getAttribute('aria-pressed')).toBe('true');
    await tap('memory-selected');
    expect(el('memory-filter').value).toBe('Orders');
    expect(el('memory-hidden').textContent).toContain('1');
    await tap('memory-clear');
    expect(el('memory-selected')).toBeNull();
    expect(el('memory-choice-0').checked).toBe(false);
    expect(el('memory-review').disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('restores the original filter when the last choice leaves the list and recovers from no matches', async () => {
    const { el, tap, fill } = await withNotes(['One', 'Two', 'Three']);
    await tap('memory-choice-1');
    await tap('memory-choice-2');
    await fill('memory-filter', 'missing');
    expect(el('memory-hidden').textContent).toContain('2');
    await tap('memory-selected');
    await tap('memory-choice-0');
    expect(el('memory-choice-0').getAttribute('aria-label')).toBe('Three');
    expect(el('memory-choice-0').checked).toBe(true);
    await tap('memory-choice-0');
    expect(el('memory-selected')).toBeNull();
    expect(el('memory-filter').value).toBe('missing');
    await tap('memory-reset-filter');
    expect(el('memory-choice-0').checked).toBe(false);
    await tap('memory-choice-0');
    await tap('memory-selected');
    await fill('memory-filter', 'Two');
    expect(el('memory-selected').getAttribute('aria-pressed')).toBe('false');
    expect(el('memory-hidden').textContent).toContain('1');
    await tap('project-sources');
    await tap('project-notes');
    expect(el('memory-selected')).toBeNull();
    expect(el('memory-review').disabled).toBe(true);
  });

  it('explains an oversized selection before preview and recovers without a reload or truncation', async () => {
    const { el, tap } = await withNotes(
      Array.from({ length: 5 }, (_, i) => String(i) + 'x'.repeat(1199)),
    );
    for (let i = 0; i < 5; i++) await tap('memory-choice-' + i);
    expect(el('memory-limit').textContent).toContain('6000');
    expect(el('project-reload')).toBeNull();
    expect(el('memory-review').disabled).toBe(true);
    await tap('memory-choice-3');
    expect(el('memory-limit')).toBeNull();
    expect(el('memory-review').disabled).toBe(false);
    await tap('memory-review');
    expect(el('memory-prompt').textContent).toContain('4. 4' + 'x'.repeat(1199));
    expect(el('memory-send').disabled).toBe(true);
  });
});

describe('desktop delivery receipts', () => {
  async function hostPanel() {
    const head = 'e'.repeat(40);
    const revision = { head, dirty: false };
    const item = {
      ...newDelivery(snapshot, true),
      confirmedAt: 10,
      scope: 'Orders',
      criteria: 'Compare payments',
      code: head,
      change: 'Updated',
      steps: 'Check',
      review: 'Saved review',
      runs: ['first', 'second'].map((id) => ({
        id,
        era: 1,
        included: true,
        kind: 'host',
        name: 'Job ' + id,
        at: 8,
        version: head,
        system: 'Test',
        exitCode: 0,
        state: 'passed',
        summary: 'Passed',
      })),
    };
    const receipt = vi.fn(async (id: string) => ({
      job: {
        id,
        workspaceId: workspace.id,
        status: 'passed',
        exitCode: 0,
        before: revision,
        after: revision,
      },
      current: revision,
      unchanged: true,
      log: 'test log for ' + id,
    }));
    const save = vi.fn(async (_args: unknown) => 2);
    const invoke = vi.fn(async (command: string, args) => {
      if (command === 'read_project_document')
        return args.kind === 'delivery'
          ? { revision: 1, body: { version: 1, items: [item] } }
          : { revision: 0, body: null };
      if (command === 'save_project_document') return save(args);
      if (command === 'project_verification' && args.operation === 'verification_plan')
        return {
          actionId: 'sample',
          actionName: 'Sample',
          command: 'echo demo',
          directory: workspace.projectPath,
          system: 'Test',
          shell: 'cmd',
          version: revision,
          environmentNames: [],
          stamp: 'abc',
        };
      if (command === 'project_verification' && args.operation === 'verification_read')
        return receipt(args.arguments.id);
      throw new Error(command);
    });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    const p = await panel('delivery');
    await p.tap('delivery-verify');
    return { ...p, receipt, save, invoke };
  }

  it('explains missing host actions and requires a valid time on the command preview', async () => {
    const { fixture, el, tap, fill, draw, invoke, root } = await hostPanel();
    expect(el('delivery-action')).toBeNull();
    expect(el('delivery-setup')).toBeTruthy();
    expect(el('delivery-manual').disabled).toBe(false);
    fixture.componentRef.setInput('workspace', {
      ...workspace,
      commonActions: [{ id: 'sample', name: 'Sample' }],
    });
    await draw();
    expect(el('delivery-setup')).toBeNull();
    expect(el('delivery-prepare').disabled).toBe(true);
    const action = el('delivery-action');
    action.value = 'sample';
    action.dispatchEvent(new Event('change', { bubbles: true }));
    await draw();
    await tap('delivery-prepare');
    expect(document.activeElement).toBe(el('delivery-plan'));
    expect(el('delivery-plan').textContent).toContain('echo demo');
    for (const value of ['', '1.5', '121', '0']) {
      await fill('delivery-minutes', value);
      expect(el('delivery-minutes').getAttribute('aria-invalid')).toBe('true');
      expect(root.querySelector('#delivery-invalid-time')).toBeTruthy();
      expect(el('delivery-start').disabled).toBe(true);
    }
    await fill('delivery-minutes', '120');
    expect(root.querySelector('#delivery-invalid-time')).toBeNull();
    expect(el('delivery-start').disabled).toBe(false);
    await tap('delivery-edit-plan');
    expect(document.activeElement).toBe(el('delivery-prepare'));
    expect(el('delivery-action').value).toBe('sample');
    expect(invoke.mock.calls.filter(([name]) => name === 'project_verification')).toHaveLength(1);
  });

  it('keeps logs with their own job, restores focus and clears old output on failure', async () => {
    const { el, tap, receipt, save, root, draw, invoke } = await hostPanel();
    await tap('delivery-receipt-1');
    expect(invoke.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      'project_verification',
      {
        operation: 'verification_read',
        arguments: { workspaceId: workspace.id, id: 'second', includeLog: true },
      },
    ]);
    expect(el('delivery-log').textContent).toBe('test log for second');
    expect(el('delivery-log').closest('article')).toBe(el('delivery-receipt-1').closest('article'));
    expect(document.activeElement).toBe(el('delivery-log'));
    await tap('delivery-receipt-0');
    expect(root.querySelectorAll('[data-testid="delivery-log"]')).toHaveLength(1);
    expect(el('delivery-log').textContent).toBe('test log for first');
    expect(el('delivery-log').closest('article')).toBe(el('delivery-receipt-0').closest('article'));
    (el('delivery-receipt-0').nextElementSibling as HTMLButtonElement).click();
    await draw();
    expect(el('delivery-log')).toBeNull();
    expect(document.activeElement).toBe(el('delivery-receipt-0'));
    await tap('delivery-receipt-0');
    receipt.mockRejectedValueOnce(new Error('Offline'));
    await tap('delivery-receipt-1');
    expect(el('delivery-log')).toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects stale host evidence at sign-off without committing the unfinished draft', async () => {
    const { el, tap, fill, receipt, save, root } = await hostPanel();
    await fill('delivery-review', 'Check again');
    const first = await receipt('first');
    receipt.mockResolvedValueOnce({ ...first, unchanged: false });
    expect(el('delivery-sign').disabled).toBe(false);
    await tap('delivery-sign');
    expect(save.mock.calls[0][0]).toMatchObject({
      body: {
        items: [
          {
            review: 'Saved review',
            reviewedAt: null,
            runs: [
              { id: 'first', state: 'stale' },
              { id: 'second', state: 'passed' },
            ],
          },
        ],
      },
    });
    expect(el('delivery-review').value).toBe('Check again');
    expect(el('delivery-save')).toBeTruthy();
    expect(el('delivery-sign').disabled).toBe(true);
    expect(root.querySelector('[role="alert"]')).toBeTruthy();
  });

  it('updates a changed job without silently saving review text, checkboxes or the raw log', async () => {
    const { el, tap, fill, receipt, save, draw } = await hostPanel();
    await fill('delivery-review', 'Unfinished review');
    const checkbox = el('delivery-receipt-0').closest('article')!.querySelector('input')!;
    checkbox.click();
    await draw();
    const fresh = await receipt('first');
    receipt.mockResolvedValueOnce({
      ...fresh,
      job: { ...fresh.job, status: 'failed', exitCode: 7 },
    });
    await tap('delivery-receipt-0');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({
      expected: 1,
      body: {
        items: [
          {
            review: 'Saved review',
            runs: [
              { id: 'first', state: 'failed', exitCode: 7, included: true },
              { id: 'second', state: 'passed' },
            ],
            reviewedAt: null,
          },
        ],
      },
    });
    expect(el('delivery-save')).toBeTruthy();
    expect(el('delivery-review').value).toBe('Unfinished review');
    expect(checkbox.checked).toBe(false);
    await tap('delivery-save');
    expect(save.mock.calls[1][0]).toMatchObject({
      expected: 2,
      body: {
        items: [
          {
            review: 'Unfinished review',
            runs: [{ id: 'first', state: 'failed', included: false }, { id: 'second' }],
          },
        ],
      },
    });
    expect(JSON.stringify(save.mock.calls)).not.toContain('test log for');
  });
});

describe('project editor draft protection', () => {
  async function editWhileOtherWindowSaves(items: Decision[]) {
    const storage = TestBed.inject(ProjectRecordsService);
    await storage.save(scope, 'memory', 0, [original]);
    const form = await panel();
    await form.tap('decision-edit');
    await form.fill('decision-text', 'My draft');
    await storage.save(scope, 'memory', 1, items);
    await form.tap('decision-save');
    expect(form.el('decision-text').value).toBe('My draft');
    await form.tap('project-reload');
    return form;
  }

  it('compares a conflicting decision before any overwrite and checks again on the next save', async () => {
    const { storage, el, tap } = await editWhileOtherWindowSaves([changed]);
    expect(el('project-conflict').textContent).toContain(changed.text);
    expect(el('decision-save').disabled).toBe(true);
    expect(el('decision-text').value).toBe('My draft');
    await tap('decision-save');
    expect((await storage.read(scope, 'memory', isDecision)).items).toEqual([changed]);
    await tap('project-use-draft');
    expect(el('decision-save').disabled).toBe(false);
    await storage.save(scope, 'memory', 2, [{ ...changed, text: 'Third edit' }]);
    await tap('decision-save');
    await tap('project-reload');
    expect(el('project-conflict').textContent).toContain('Third edit');
    await tap('project-use-latest');
    expect(el('decision-text').value).toBe('Third edit');
    expect((await storage.read(scope, 'memory', isDecision)).revision).toBe(3);
  });

  it('keeps unrelated edits when rebasing a draft and never resurrects a removed id', async () => {
    const { storage, el, tap } = await editWhileOtherWindowSaves([
      { ...changed, id: 'other' },
      original,
    ]);
    expect(el('project-conflict')).toBeNull();
    await tap('decision-save');
    const saved = await storage.read(scope, 'memory', isDecision);
    expect(saved.items.map((i) => i.text)).toEqual(['My draft', changed.text]);
    await tap('decision-edit');
    await storage.save(scope, 'memory', saved.revision, []);
    await tap('decision-save');
    await tap('project-reload');
    expect(el('decision-save').disabled).toBe(true);
    await tap('project-use-draft');
    await tap('decision-save');
    const fresh = await storage.read(scope, 'memory', isDecision);
    expect(fresh.items).toHaveLength(1);
    expect(fresh.items[0].id).not.toBe(original.id);
  });

  it('enables message search only for sessions in this project, including after refresh', async () => {
    const { el, fixture, draw, tap, fill, storage } = await panel();
    const read = vi.spyOn(storage, 'search').mockResolvedValue({
      scanned: 1,
      hits: [],
      partial: false,
      unavailable: 0,
    });
    await tap('project-sources');
    await fill('source-query', 'orders');
    const session = { id: 'local', agentType: 'codex', title: 'Orders', lastUsedAt: 5 };
    fixture.componentRef.setInput('sessions', [{ ...session, projectPath: 'D:/different' }]);
    await draw();
    expect(el('search-body').disabled).toBe(true);
    expect(el('source-no-sessions')).toBeTruthy();
    el('source-query').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await draw();
    expect(read).not.toHaveBeenCalled();
    fixture.componentRef.setInput('sessions', [{ ...session, projectPath: workspace.projectPath }]);
    await draw();
    expect(el('source-no-sessions')).toBeNull();
    expect(el('source-query').value).toBe('orders');
    expect(el('search-body').disabled).toBe(false);
    await tap('search-body');
    expect(read).toHaveBeenCalledWith(scope, ['local'], 'orders');
  });

  it('shows localized tool names for saved scenes and preserves their original IDs', async () => {
    const storage = TestBed.inject(ProjectRecordsService);
    const labels = [
      'commonActions.title',
      'workspace.viewTasks',
      'git.button',
      'terminal.sessionCenter',
    ];
    const tools = ['common-actions', 'tasks', 'git', 'sessions'];
    const tabs = tools.map((tool) => ({ kind: 'tool', tool, key: 'workspace-tool-tab-' + tool }));
    await storage.save(scope, 'scenes', 0, [
      {
        id: 'saved',
        name: 'Earlier scene',
        note: '',
        at: 123,
        branch: 'main',
        zoom: false,
        layout: { order: tabs.map((t) => t.key), pins: [], hidden: [] },
        tabs,
      },
    ]);
    const { root } = await panel('scenes');
    const i18n = TestBed.inject(I18nService);
    const line = root.querySelector('.evidence small:last-of-type')?.textContent;
    expect(line?.replace(/\s+/g, ' ').trim()).toBe(labels.map((key) => i18n.t(key)).join(' · '));
    const saved = await storage.read(scope, 'scenes', isScene);
    expect(saved.revision).toBe(1);
    expect(saved.items[0].tabs).toEqual(tabs);
  });

  it('keeps a decision and scene on accidental dismissal until explicitly discarded', async () => {
    const { el, tap, fill, backdrop } = await panel();
    await tap('memory-new');
    expect(document.activeElement).toBe(el('decision-text'));
    await fill('decision-text', 'Unsaved');
    await backdrop();
    await tap('project-keep');
    expect(el('decision-text').value).toBe('Unsaved');
    await backdrop();
    await tap('project-discard');
    await tap('project-scenes');
    await tap('scene-new');
    expect(document.activeElement).toBe(el('scene-title'));
    await fill('scene-title', 'Restore me');
    await backdrop();
    expect(el('scene-title').value).toBe('Restore me');
    await tap('project-discard');
    expect(el('scene-title')).toBeNull();
  });

  it('jumps to pending comments, then to missing fields, without deciding or signing for the user', async () => {
    const { tap, fill, el, root, draw, storage } = await panel('delivery');
    await fill(
      'delivery-json',
      JSON.stringify({
        ...snapshot,
        comments: ['7', '17', '21'].map((id) => ({
          id,
          body: 'follow-up ' + id,
          updatedAt: snapshot.updatedAt,
        })),
      }),
    );
    await tap('delivery-import');
    const decisions = root.querySelectorAll<HTMLSelectElement>('select.decision');
    const set = async (i: number, value: string) => {
      decisions[i].value = value;
      decisions[i].dispatchEvent(new Event('change', { bubbles: true }));
      await draw();
    };
    await set(0, 'include');
    await set(2, 'context');
    expect(el('delivery-locate').textContent).toContain('1');
    await tap('delivery-locate');
    expect(document.activeElement).toBe(decisions[1]);
    expect(decisions[1].value).toBe('pending');
    expect(el('delivery-confirm').disabled).toBe(true);
    await set(1, 'context');
    const jumpTo = async (id: string) => {
      await tap('delivery-locate');
      expect(document.activeElement).toBe(el(id));
    };
    await jumpTo('scope-text');
    await fill('scope-text', 'Fix the report');
    await jumpTo('scope-criteria');
    await fill('scope-criteria', 'Totals match');
    expect(el('delivery-locate')).toBeNull();
    const main = root.querySelector('app-project-delivery main')!;
    main.scrollTop = 411;
    await tap('delivery-confirm');
    expect(main.scrollTop).toBe(0);
    expect(document.activeElement).toBe(el('delivery-fix'));
    await tap('delivery-verify');
    await jumpTo('delivery-result');
    await fill('delivery-result', 'Fixed');
    await jumpTo('delivery-steps');
    await fill('delivery-steps', 'Compare totals');
    await tap('delivery-draft');
    await jumpTo('delivery-code');
    await fill('delivery-code', 'a'.repeat(40));
    await jumpTo('delivery-manual');
    expect(el('manual-name')).toBeNull();
    await tap('delivery-manual');
    await fill('manual-name', 'npm test');
    await fill('manual-env', 'Windows');
    await fill('manual-exit', '0');
    await fill('manual-summary', 'Passed');
    await tap('add-evidence');
    await jumpTo('delivery-review');
    await fill('delivery-review', 'Reviewed');
    await tap('delivery-draft');
    await jumpTo('delivery-sign');
    expect((await storage.read(scope, 'delivery', isDelivery)).items[0].reviewedAt).toBeNull();
    await tap('delivery-sign');
    expect(document.activeElement).toBe(el('delivery-draft'));
    expect(el('delivery-export').disabled).toBe(true);
    await jumpTo('delivery-version');
    await fill('delivery-version', '1.2.3-beta.1');
    expect(el('delivery-locate')).toBeNull();
    expect(el('delivery-export').disabled).toBe(false);
  });

  it('never relabels a cancelled manual check with a different commit', async () => {
    const storage = TestBed.inject(ProjectRecordsService);
    const first = 'a'.repeat(40),
      second = 'b'.repeat(40);
    await storage.save(scope, 'delivery', 0, [
      {
        ...newDelivery(snapshot, true),
        scope: 'order',
        criteria: 'count',
        confirmedAt: 10,
        code: first,
        change: 'updated',
        steps: 'check',
      },
    ]);
    const { tap, fill, el } = await panel('delivery');
    await tap('delivery-verify');
    await tap('delivery-manual');
    expect(el('delivery-code').disabled).toBe(true);
    expect(el('delivery-remove').disabled).toBe(true);
    await tap('delivery-remove');
    await tap('add-evidence');
    expect(document.activeElement).toBe(el('manual-name'));
    await fill('manual-name', 'npm test');
    await fill('manual-env', 'windows');
    await fill('manual-exit', 'bad');
    await tap('add-evidence');
    expect(document.activeElement).toBe(el('manual-exit'));
    await fill('manual-exit', '0');
    await fill('manual-summary', 'Verified A');
    await tap('cancel-manual');
    await tap('keep-manual');
    expect(document.activeElement).toBe(el('manual-summary'));
    expect(el('manual-summary').value).toBe('Verified A');
    await tap('cancel-manual');
    await tap('discard-manual');
    await fill('delivery-code', second);
    expect(el('delivery-save')).toBeTruthy();
    expect(el('delivery-remove').disabled).toBe(true);
    await tap('delivery-manual');
    expect(el('delivery-save')).toBeNull();
    for (const key of ['name', 'env', 'exit', 'summary'])
      expect(el('manual-' + key).value).toBe('');
    await tap('add-evidence');
    expect((await storage.read(scope, 'delivery', isDelivery)).items[0].runs).toHaveLength(0);
    await fill('manual-name', 'node --test');
    await fill('manual-env', 'windows');
    await fill('manual-exit', '0');
    await fill('manual-summary', 'Verified B');
    await tap('add-evidence');
    const saved = await storage.read(scope, 'delivery', isDelivery);
    expect(el('delivery-remove').disabled).toBe(false);
    expect(saved.items[0].runs).toMatchObject([{ version: second, summary: 'Verified B' }]);
    await fill('delivery-review', 'Checked B');
    await fill('delivery-code', second.toUpperCase());
    expect(el('delivery-mismatch')).toBeNull();
    expect(el('delivery-sign').disabled).toBe(false);
    await fill('delivery-code', first);
    expect(el('delivery-mismatch')).toBeTruthy();
    expect(el('delivery-sign').disabled).toBe(true);
  });

  it('retries a malformed import in place and links a comment without selecting its scope', async () => {
    const { tap, fill, el, root, storage } = await panel('delivery');
    await fill('delivery-json', '{ "url": 42 }');
    await tap('delivery-import');
    await tap('delivery-new');
    await tap('project-notes');
    expect(el('delivery-json').value).toBe('{ "url": 42 }');
    expect(el('delivery-discard')).toBeTruthy();
    expect(document.activeElement).toBe(el('delivery-keep'));
    await tap('delivery-keep');
    expect(document.activeElement).toBe(el('delivery-json'));
    expect(el('delivery-json').value).toBe('{ "url": 42 }');
    await tap('project-notes');
    await tap('delivery-discard');
    expect(el('delivery-json').value).toBe('');
    await fill(
      'delivery-json',
      JSON.stringify({
        ...snapshot,
        url: snapshot.url + '#issuecomment-17',
        comments: [{ id: '17', body: 'Also on mobile', updatedAt: snapshot.updatedAt }],
      }),
    );
    await tap('delivery-import');
    expect(root.querySelector('[data-linked-comment="17"]')).toBeTruthy();
    const record = (await storage.read(scope, 'delivery', isDelivery)).items[0];
    expect(record.source.url).toBe(snapshot.url);
    expect(record.choices['17']).toBe('pending');
  });
});
