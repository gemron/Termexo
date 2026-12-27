import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeWorkflow, type LocalSource } from './workflow-package';
import { orderExample } from './order-example';
import { WorkflowShelfComponent } from './workflow-shelf';

async function setup() {
  const fixture = TestBed.createComponent(WorkflowShelfComponent);
  const ref = fixture.componentRef;
  const draft = vi.fn().mockResolvedValue(undefined),
    save = vi.fn().mockResolvedValue(true);
  const source: LocalSource = {
    id: 'verified',
    workflow: 'direct',
    label: 'private name',
    criteria: ['1. Correct result.\n2. No changes.'],
  };
  for (const [k, v] of Object.entries({
    draft,
    save,
    targets: [{ id: 'w', label: 'Project A' }],
    agents: [
      { id: 'codex', label: 'Codex CLI' },
      { id: 'claude', label: 'Claude Code' },
    ],
    sources: [source],
  }))
    ref.setInput(k, v);
  const root: HTMLElement = fixture.nativeElement;
  const el = (test: string) =>
    root.querySelector<HTMLInputElement>('[data-testid="' + test + '"]')!;
  const draw = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const tap = async (test: string) => {
    el(test).click();
    await draw();
  };
  const fill = async (test: string, value: string) => {
    const field = el(test);
    field.value = value;
    field.dispatchEvent(
      new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    );
    await draw();
  };
  await draw();
  return { root, fixture, ref, draft, save, el, draw, tap, fill };
}
afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});
describe('workflow import and export safeguards', () => {
  it('needs an explicit review and a fresh agent choice, then only creates a draft', async () => {
    const { el, tap, fill, draft, save } = await setup();
    await tap('wf-example');
    expect(el('wf-commit').disabled).toBe(true);
    await fill('wf-agent', 'codex');
    await tap('wf-ack');
    expect(el('wf-commit').disabled).toBe(false);
    await fill('wf-agent', 'claude');
    expect(el('wf-ack').checked).toBe(false);
    await tap('wf-commit');
    expect(draft).not.toHaveBeenCalled();
    await tap('wf-ack');
    await tap('wf-commit');
    expect(draft).toHaveBeenCalledTimes(1);
    expect(draft).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'claude',
        target: 'w',
        task: expect.objectContaining({ workflow: 'multi_node' }),
      }),
    );
    expect(el('wf-json').value).toBe('');
    expect(save).not.toHaveBeenCalled();
  });
  it('points to invalid JSON without echoing input and restores the caret after editing a preview', async () => {
    const { ref, draw, el, tap, root, fill, draft } = await setup();
    ref.setInput('zh', false);
    await draw();
    const valid = serializeWorkflow(orderExample(false));
    const broken = valid + '\n!userTextOnly';
    await fill('wf-json', broken);
    await tap('wf-preview-action');
    expect(document.activeElement).toBe(el('wf-json'));
    expect(el('wf-json').getAttribute('aria-invalid')).toBe('true');
    expect(el('wf-json').value).toBe(broken);
    const message = root.querySelector('[role=alert]')?.textContent;
    expect(message).not.toContain('userTextOnly');
    if (message?.includes('column'))
      expect(el('wf-json').selectionStart).toBe(broken.indexOf('!userTextOnly'));
    await fill('wf-json', valid);
    expect(el('wf-json').hasAttribute('aria-invalid')).toBe(false);
    el('wf-json').setSelectionRange(46, 50);
    await tap('wf-preview-action');
    await fill('wf-agent', 'codex');
    await tap('wf-ack');
    await tap('wf-back');
    expect(document.activeElement).toBe(el('wf-json'));
    expect(el('wf-json').value).toBe(valid);
    expect([el('wf-json').selectionStart, el('wf-json').selectionEnd]).toEqual([46, 50]);
    await tap('wf-preview-action');
    expect(el('wf-ack').checked).toBe(false);
    expect(el('wf-commit').disabled).toBe(true);
    expect(draft).not.toHaveBeenCalled();
  });

  it('finds a bad imported entry even after embedded commas, quotes and newlines', async () => {
    const { el, tap, fill, root } = await setup();
    const text = JSON.stringify(
      { ...orderExample(true), steps: ['Compare "A,B" and C', 'contact: private@example.org'] },
      null,
      2,
    );
    await fill('wf-json', text);
    await tap('wf-preview-action');
    const alert = root.querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('步骤第 2 项');
    expect(alert.textContent).not.toContain('private@example.org');
    expect(el('wf-json').selectionStart).toBe(text.indexOf('"contact:'));
  });
  it('names the rejected field and item and maps it back past blank lines on export', async () => {
    const { el, tap, fill, root, save } = await setup();
    await tap('wf-out');
    await fill('wf-source', 'verified');
    await tap('wf-preview-action');
    expect(document.activeElement).toBe(el('wf-title'));
    expect(root.querySelector('[role=alert]')?.textContent).toContain('公开标题');
    await fill('wf-title', 'Cross-check');
    await fill('wf-goal', 'Compare monthly reports');
    await tap('wf-extract');
    const invalid = 'npm test\n  \n\nnode check.mjs --password=notForErrors';
    await fill('wf-commands', invalid);
    await tap('wf-preview-action');
    const alert = root.querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('参考命令第 2 项');
    expect(alert.textContent).not.toContain('notForErrors');
    expect(document.activeElement).toBe(el('wf-commands'));
    expect(el('wf-commands').selectionStart).toBe(invalid.indexOf('node'));
    expect(el('wf-commands').getAttribute('aria-describedby')).toBe(alert.id);
    await fill('wf-commands', 'npm test\nnode check.mjs');
    expect(root.querySelector('[role=alert]')).toBeNull();
    await tap('wf-preview-action');
    await tap('wf-back');
    expect(document.activeElement).toBe(el('wf-commands'));
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps typed import text through cancellation and only switches mode after explicit discard', async () => {
    const { el, tap, fill } = await setup();
    await fill('wf-json', '{"title":"User draft"}');
    await tap('wf-out');
    await tap('wf-keep');
    expect(document.activeElement).toBe(el('wf-json'));
    expect(el('wf-json').value).toBe('{"title":"User draft"}');
    await tap('wf-out');
    await tap('wf-discard');
    expect(document.activeElement).toBe(el('wf-source'));
    expect(el('wf-source')).toBeTruthy();
    await tap('wf-in');
    expect(el('wf-json').value).toBe('');
  });
  it('keeps focus in the empty export view after discarding an import', async () => {
    const { ref, fill, tap, el, root } = await setup();
    ref.setInput('sources', []);
    await fill('wf-json', '{"title":"Draft"}');
    await tap('wf-out');
    await tap('wf-discard');
    expect(el('wf-source')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('section'));
  });
  it('allows recovering input after a failed file selection and never creates anything implicitly', async () => {
    const { el, tap, fill, fixture, draw, draft } = await setup();
    await fill('wf-json', '{"title":"Unfinished"}');
    await fixture.componentInstance.openFile({
      target: { files: [{ size: 20, text: async () => 'broken' }] },
    } as unknown as Event);
    await draw();
    expect(el('wf-json').value).toBe('');
    await tap('wf-recover');
    expect(el('wf-json').value).toBe('{"title":"Unfinished"}');
    expect(document.activeElement).toBe(el('wf-json'));
    expect(draft).not.toHaveBeenCalled();
  });
  it('jumps to the next field without checking consent, then links only the created task', async () => {
    const { el, tap, fill, draft, fixture } = await setup();
    const show = vi.fn();
    fixture.componentInstance.taskRequested.subscribe(show);
    draft.mockResolvedValue('new-task');
    await tap('wf-example');
    await tap('wf-next-field');
    expect(document.activeElement).toBe(el('wf-agent'));
    await fill('wf-agent', 'codex');
    await tap('wf-next-field');
    expect(document.activeElement).toBe(el('wf-ack'));
    expect(el('wf-ack').checked).toBe(false);
    await tap('wf-ack');
    await tap('wf-commit');
    expect(show).not.toHaveBeenCalled();
    await tap('wf-open-task');
    expect(show).toHaveBeenCalledWith('new-task');
    await fill('wf-json', '{}');
    expect(el('wf-open-task')).toBeNull();
  });
  it('revokes confirmation if the selected workspace changes or saving fails', async () => {
    const { el, draw, ref, tap, fill, draft } = await setup();
    await tap('wf-example');
    await fill('wf-agent', 'codex');
    await tap('wf-ack');
    ref.setInput('targets', [{ id: 'w', label: 'Project B' }]);
    await draw();
    expect(el('wf-commit').disabled).toBe(true);
    draft.mockRejectedValue(new Error('not available'));
    await tap('wf-ack');
    await tap('wf-commit');
    expect(el('wf-commit').disabled).toBe(true);
    expect(draft).toHaveBeenCalledTimes(1);
  });
  it('does not send invalid JSON to the draft callback, or leak previous content on file errors', async () => {
    const { el, tap, fill, fixture, draw, draft, root } = await setup();
    await fill('wf-json', '{"password":"secret"}');
    await tap('wf-preview-action');
    expect(el('wf-commit')).toBeNull();
    await fixture.componentInstance.openFile({
      target: { files: [{ size: 25000 }] },
    } as unknown as Event);
    await draw();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('24 KiB');
    expect(el('wf-json').value).toBe('');
    expect(draft).not.toHaveBeenCalled();
  });
  it('exports the edited text only, drops numbering, and invalidates a withdrawn approval', async () => {
    const { el, tap, fill, save, ref, draw } = await setup();
    await tap('wf-out');
    await fill('wf-source', 'verified');
    expect(el('wf-title').value).toBe('');
    expect(el('wf-acceptance').value).toBe('');
    await fill('wf-strategy', 'multi_node');
    expect(el('wf-steps').value).toContain('各台机器');
    await fill('wf-title', 'Public example');
    await fill('wf-goal', 'Check the report');
    await tap('wf-extract');
    expect(el('wf-acceptance').value).toBe('Correct result.\nNo changes.');
    await tap('wf-preview-action');
    expect(save).not.toHaveBeenCalled();
    await tap('wf-ack');
    expect(el('wf-commit').disabled).toBe(false);
    ref.setInput('sources', []);
    await draw();
    expect(el('wf-commit').disabled).toBe(true);
    await tap('wf-commit');
    expect(save).not.toHaveBeenCalled();
  });
  it('checks for private data even in the editable export and saves only reviewed fields', async () => {
    const { el, tap, fill, save, root } = await setup();
    await tap('wf-out');
    await fill('wf-source', 'verified');
    await fill('wf-title', 'Public');
    await fill('wf-goal', 'Review orders');
    await tap('wf-extract');
    await fill('wf-commands', 'node check.mjs --password=hidden');
    await tap('wf-preview-action');
    expect(root.querySelector('[role=alert]')).toBeTruthy();
    await fill('wf-commands', 'node check.mjs paid');
    await tap('wf-preview-action');
    await tap('wf-ack');
    await tap('wf-commit');
    expect(save).toHaveBeenCalledTimes(1);
    const json = save.mock.calls[0][0];
    expect(json).not.toMatch(/private name|password|hidden|verified/);
    expect(JSON.parse(json)).toMatchObject({
      network: 'none',
      access: 'read-only',
      commands: ['node check.mjs paid'],
    });
    expect(el('wf-output').value).toBe(json);
  });
});
