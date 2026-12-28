import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HandoffDialogComponent } from './handoff-dialog';
import { I18nService } from '../core/i18n/i18n.service';
import type { HandoffPackage, HandoffRecord } from '../core/models/handoff';
import type { TerminalSession } from '../core/models/workspace.models';
import type { HandoffSendRequest } from './handoff-dialog';

const PACKAGE: HandoffPackage = {
  format: 'termexo-handoff',
  version: 1,
  id: 'handoff-1',
  title: 'Review',
  createdAt: 1,
  workspaceId: 'workspace-1',
  workspaceName: 'Project',
  projectPath: 'D:/project',
  scope: 'workspace',
  task: 'Finish review',
  summary: 'Review in progress',
  nextAction: 'Run tests',
  completed: [],
  pending: [],
  decisions: [],
  changedFiles: [],
  gitBranch: '',
  gitStatus: '',
  gitDiff: '',
  recentCommits: [],
  validation: [],
  risks: [],
  recentPrompts: [],
  terminalOutput: '',
  sources: [],
  tokenBudget: 8000,
  estimatedTokens: 100,
  redactions: 0,
  truncated: false,
};
const RECORD: HandoffRecord = {
  id: 'handoff-2',
  workspaceId: 'workspace-1',
  title: 'Other handoff',
  packageJson: JSON.stringify({ ...PACKAGE, id: 'handoff-2' }),
  createdAt: 1,
  updatedAt: 1,
};

describe('handoff editing', () => {
  let fixture: ComponentFixture<HandoffDialogComponent>;
  let root: HTMLElement;
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [HandoffDialogComponent] }).compileComponents();
    TestBed.inject(I18nService).setPreference('en');
    fixture = TestBed.createComponent(HandoffDialogComponent);
    fixture.componentRef.setInput('records', [RECORD]);
    fixture.componentRef.setInput('terminals', []);
    fixture.componentRef.setInput('preview', PACKAGE);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
  });
  async function edit(value: string) {
    const input = root.querySelector('textarea')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  }
  function click(selector: string) {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    fixture.detectChanges();
  }

  it('shows elapsed time outside the live label while a handoff package is being prepared', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const startedAt = Date.now() - 59_000;
      fixture.componentRef.setInput('busy', true);
      fixture.componentRef.setInput('progress', { stage: 'generate', startedAt });
      fixture.detectChanges();
      const progress = root.querySelector('app-handoff-progress')!;
      expect(progress.querySelector('[role=status]')?.textContent).toBe('Building handoff package');
      expect(progress.querySelector('.elapsed')?.textContent).toBe('0:59');
      fixture.componentRef.setInput('progress', { stage: 'launch', target: 'Antigravity', startedAt });
      vi.advanceTimersByTime(6_000);
      fixture.detectChanges();
      expect(progress.querySelector('[role=status]')?.textContent).toBe('Starting Antigravity');
      expect(progress.querySelector('.elapsed')?.textContent).toBe('1:05');
      fixture.componentRef.setInput('progress', null);
      fixture.componentRef.setInput('busy', false);
      fixture.detectChanges();
      expect(root.querySelector('app-handoff-progress')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an over-budget draft editable without exporting or sending the old preview', async () => {
    const original = {
      ...PACKAGE,
      projectPath: '',
      tokenBudget: 512,
      estimatedTokens: 512,
      summary: '',
      truncated: true,
    };
    original.projectPath = 'p'.repeat(512 * 4 - Array.from(JSON.stringify(original)).length);
    fixture.componentRef.setInput('preview', original);
    fixture.componentRef.setInput('availableAgents', ['codex']);
    fixture.detectChanges();
    await fixture.whenStable();
    const draft = 'Review '.repeat(6);
    await edit(draft);
    expect(root.querySelector('.handoff-error')?.textContent).toContain('over budget');
    expect(root.querySelector('textarea')!.value).toBe(draft);
    const actions = root.querySelectorAll<HTMLButtonElement>('.preview-actions button, .send-bar button');
    expect(actions.length).toBe(4);
    expect(Array.from(actions).every((button) => button.disabled)).toBe(true);
    await edit('Review');
    expect(root.querySelector('.handoff-error')).toBeNull();
    expect(Array.from(actions).every((button) => !button.disabled)).toBe(true);
    const saved = vi.fn();
    fixture.componentInstance.saved.subscribe(saved);
    click('.save-changes');
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ task: 'Review' }));
  });

  it('protects edits on close and only discards after confirmation', async () => {
    const cancelled = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    await edit('Updated goal');
    click('header button');
    expect(cancelled).not.toHaveBeenCalled();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('unsaved');
    click('.handoff-unsaved button');
    expect(root.querySelector('textarea')!.value).toBe('Updated goal');
    click('header button');
    click('.handoff-unsaved button:last-child');
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('guards history switching and import, and does not switch when editing continues', async () => {
    const selected = vi.fn();
    const imported = vi.fn();
    fixture.componentInstance.recordSelected.subscribe(selected);
    fixture.componentInstance.imported.subscribe(imported);
    await edit('Updated goal');
    click('.record-main');
    expect(selected).not.toHaveBeenCalled();
    click('.handoff-unsaved button');
    click('.history-card .section-title button');
    expect(imported).not.toHaveBeenCalled();
    click('.handoff-unsaved button');
    click('.record-main');
    click('.handoff-unsaved button:last-child');
    expect(selected).toHaveBeenCalledWith(RECORD);
    expect(imported).not.toHaveBeenCalled();
  });

  it('emits sanitized edits and remains dirty until a successful preview update', async () => {
    let saved: HandoffPackage | undefined;
    fixture.componentInstance.saved.subscribe((value) => (saved = value));
    await edit('Fix api_key=abcdefghijklmnop');
    click('.save-changes');
    expect(saved?.task).not.toContain('abcdefghijklmnop');
    expect(saved?.redactions).toBeGreaterThan(0);
    expect(PACKAGE.task).toBe('Finish review');
    expect(root.querySelector<HTMLButtonElement>('.save-changes')!.disabled).toBe(false);
    fixture.componentRef.setInput('preview', saved);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector<HTMLButtonElement>('.save-changes')!.disabled).toBe(true);
    expect(root.querySelector('textarea')!.value).toBe(saved!.task);
  });

  it('blocks blank saves and locks inputs and dismissal while saving', async () => {
    await edit('   ');
    expect(root.querySelector<HTMLButtonElement>('.save-changes')!.disabled).toBe(true);
    await edit('Updated goal');
    click('header button');
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('textarea')!.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('.record-main')!.disabled).toBe(true);
    expect(
      root.querySelector<HTMLButtonElement>('.handoff-unsaved button:last-child')!.disabled,
    ).toBe(true);
    const cancelled = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    root.querySelector('.backdrop')!.dispatchEvent(new MouseEvent('mousedown'));
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('groups new CLI sessions and existing terminals and emits the matching send mode', async () => {
    const existingTerminal: TerminalSession & { agentType: 'claude' } = {
      id: 'term-1',
      name: 'Claude 1',
      workingDirectory: 'D:/project',
      shell: 'bash',
      agentType: 'claude',
      status: 'IDLE',
      model: 'claude-sonnet',
      branch: 'main',
    };
    fixture.componentRef.setInput('terminals', [existingTerminal]);
    fixture.componentRef.setInput('activeTerminalId', 'term-1');
    fixture.componentRef.setInput('availableAgents', ['codex', 'claude']);
    fixture.detectChanges();
    await fixture.whenStable();

    const groups = Array.from(root.querySelectorAll('.send-bar optgroup')).map((el) =>
      el.getAttribute('label'),
    );
    expect(groups).toEqual(['New CLI session', 'Existing terminal']);
    expect(root.querySelector('.send-bar option')?.textContent?.trim()).toBe('New Codex CLI session');

    const sent: HandoffSendRequest[] = [];
    fixture.componentInstance.sent.subscribe((event) => sent.push(event));

    // Default should pick a new CLI different from the active terminal's agent ('codex').
    click('.send-bar button.btn-primary');
    expect(sent[0]).toEqual({
      mode: 'new-agent',
      agentType: 'codex',
      handoff: expect.objectContaining({ id: 'handoff-1' }),
    });

    const select = root.querySelector<HTMLSelectElement>('.send-bar select')!;
    select.value = 'terminal:term-1';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    click('.send-bar button.btn-primary');
    expect(sent[1]).toEqual({
      mode: 'terminal',
      terminalId: 'term-1',
      handoff: expect.objectContaining({ id: 'handoff-1' }),
    });
  });
});
