import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ModelProfile, type NativeAgentType } from '../core/models/agent.models';
import { type BatchRequest, type BatchTarget } from '../core/models/batch-model-switch';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
import { type TerminalSession } from '../core/models/workspace.models';
import { AgentService } from '../core/services/agent.service';
import {
  CodexModelCatalogService,
  type CodexModelCatalog,
} from '../core/services/codex-model-catalog.service';
import { ModelCatalogService } from '../core/services/model-catalog.service';
import { BatchModelDialogComponent } from './batch-model-dialog';

const CLAUDE_PROFILE: ModelProfile = {
  id: 'claude-team',
  name: 'Team Claude',
  provider: 'Anthropic',
  isDefault: false,
  hasCredential: true,
  claudeEnabled: true,
  claudeModel: 'team-sonnet',
  claudeBaseUrl: 'https://inference.example/v1',
  codexEnabled: false,
  codexModel: '',
};

function target(
  agent: NativeAgentType,
  id: string,
  changes: Partial<TerminalSession> = {},
): BatchTarget {
  return {
    workspaceId: 'work',
    workspaceName: 'Work',
    terminal: {
      id,
      name: id,
      workingDirectory: '/project',
      shell: 'bash',
      agentType: agent,
      branch: 'main',
      model: 'old-model',
      status: 'IDLE',
      runtimeRevision: 1,
      ...changes,
    },
  };
}

function catalog(...ids: string[]): CodexModelCatalog {
  return {
    source: 'cli',
    configuredDefault: null,
    models: ids.map((id) => ({
      id,
      displayName: id,
      isDefault: false,
      supportedReasoningEfforts: [],
    })),
  };
}

describe('BatchModelDialogComponent', () => {
  let fixture: ComponentFixture<BatchModelDialogComponent>;
  let root: HTMLElement;
  let requests: BatchRequest[];
  const loadCodex = vi.fn<CodexModelCatalogService['load']>();
  const loadAgy = vi.fn<AgentService['listAntigravityModels']>();

  beforeEach(async () => {
    loadCodex.mockReset().mockResolvedValue(catalog());
    loadAgy.mockReset().mockResolvedValue([]);
    await TestBed.configureTestingModule({
      imports: [BatchModelDialogComponent],
      providers: [
        {
          provide: ModelCatalogService,
          useValue: { choices: () => [{ id: 'sonnet', name: 'Sonnet' }] },
        },
        { provide: CodexModelCatalogService, useValue: { load: loadCodex } },
        { provide: AgentService, useValue: { listAntigravityModels: loadAgy } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BatchModelDialogComponent);
    root = fixture.nativeElement;
    requests = [];
    fixture.componentInstance.confirmed.subscribe((request) => requests.push(request));
  });

  async function open(
    agent: NativeAgentType,
    targets: BatchTarget[],
    profiles: ModelProfile[] = [],
  ) {
    fixture.componentRef.setInput('initialAgent', agent);
    fixture.componentRef.setInput('targets', targets);
    fixture.componentRef.setInput('profiles', profiles);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const control = <T extends HTMLElement>(name: string): T =>
    root.querySelector<T>(`[data-testid="batch-${name}"]`)!;
  const row = (id: string) =>
    root.querySelector<HTMLInputElement>(`input[data-terminal-id="${id}"]`)!;
  const confirm = () => control<HTMLButtonElement>('confirm');
  const modelIds = () =>
    Array.from(control<HTMLSelectElement>('model').options, (option) => option.value);

  async function waitForModel(value: string) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(modelIds()).toContain(value);
    });
  }

  function choose(name: 'agent' | 'model' | 'workspace', value: string) {
    const select = control<HTMLSelectElement>(name);
    expect(Array.from(select.options, (option) => option.value)).toContain(value);
    select.value = value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  it('only shows the filter for multiple workspaces and puts the active workspace first', async () => {
    const local = target('claude', 'local');
    const other = {
      ...target('claude', 'other'),
      workspaceId: 'elsewhere',
      workspaceName: 'Other',
    };
    fixture.componentRef.setInput('activeWorkspaceId', local.workspaceId);
    await open('claude', [other, local]);
    const scope = control<HTMLSelectElement>('workspace');
    expect(scope.value).toBe('');
    expect(Array.from(scope.options, (option) => option.value)).toEqual(['', 'work', 'elsewhere']);
    expect(root.querySelector('input[data-terminal-id]')).toBe(row('local'));
    const shortcut = control<HTMLButtonElement>('current-workspace');
    shortcut.focus();
    shortcut.click();
    fixture.detectChanges();
    expect(row('other')).toBeNull();
    expect(document.activeElement).toBe(shortcut);
    choose('model', 'official:sonnet');
    confirm().click();
    expect(requests[0].targets).toEqual([local]);
    shortcut.click();
    fixture.detectChanges();
    expect(row('other')).not.toBeNull();
    fixture.componentRef.setInput('targets', [local]);
    fixture.detectChanges();
    expect(control('workspace')).toBeNull();
  });

  it('confines select-all to the current scope and requires fresh consent before including busy terminals again', async () => {
    const local = target('claude', 'local');
    const other = {
      ...target('claude', 'other', { status: 'THINKING' }),
      workspaceId: 'other',
      workspaceName: 'Other',
    };
    const same = {
      ...other,
      terminal: {
        ...other.terminal,
        id: 'same',
        model: 'sonnet',
        profileId: CLI_NATIVE_PROFILE_ID,
      },
    };
    const differentAgent = target('pi', 'local-pi');
    const hiddenBusy = target('claude', 'local-busy', { status: 'RUNNING' });
    await open('claude', [local, hiddenBusy, other, same, differentAgent]);
    choose('model', 'official:sonnet');
    row('local-busy').click();
    fixture.detectChanges();
    choose('workspace', 'other');
    expect(
      Array.from(control<HTMLSelectElement>('agent').options, (option) => option.value),
    ).toEqual(['claude']);
    expect(confirm().disabled).toBe(true);
    control<HTMLButtonElement>('select-all').click();
    fixture.detectChanges();
    expect(row('same').checked).toBe(false);
    confirm().click();
    expect(requests[0].targets).toEqual([other]);
    choose('workspace', '');
    expect(row('local-busy').checked).toBe(false);
    expect(row('other').checked).toBe(true);
    confirm().click();
    expect(requests[1].targets).toEqual([local, other]);
  });

  it('revalidates a scoped Codex model before other workspaces can join the batch', async () => {
    const local = target('codex', 'personal', { accountProfileId: 'personal' });
    const team = {
      ...target('codex', 'team', { accountProfileId: 'team' }),
      workspaceId: 'other',
      workspaceName: 'Team',
    };
    loadCodex.mockImplementation(async (account) => catalog('shared', account));
    await open('codex', [local, team]);
    await waitForModel('official:shared');
    choose('workspace', 'work');
    await waitForModel('official:personal');
    choose('model', 'official:personal');
    confirm().click();
    expect(requests[0].targets).toEqual([local]);
    choose('workspace', '');
    expect(confirm().disabled).toBe(true);
    await waitForModel('official:shared');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(modelIds()).not.toContain('official:personal');
      expect(control<HTMLSelectElement>('model').value).toBe('');
    });
    choose('model', 'official:shared');
    confirm().click();
    expect(requests[1].targets).toEqual([local, team]);
  });

  it('keeps retries and empty workspace scopes isolated after live targets disappear', async () => {
    const local = target('claude', 'local');
    const other = { ...target('claude', 'other'), workspaceId: 'other', workspaceName: 'Other' };
    await open('claude', [local, other]);
    choose('model', 'official:sonnet');
    fixture.componentRef.setInput(
      'failures',
      new Map([
        ['local', 'Local failure'],
        ['other', 'Other failure'],
      ]),
    );
    fixture.detectChanges();
    const retryLabel = confirm().textContent.trim();
    choose('workspace', 'other');
    expect(confirm().textContent.trim()).toBe(retryLabel);
    expect(root.textContent).not.toContain('Local failure');
    confirm().click();
    expect(requests[0].targets).toEqual([other]);
    fixture.componentRef.setInput('targets', [local]);
    fixture.detectChanges();
    expect(control<HTMLSelectElement>('workspace').value).toBe('other');
    expect(row('local')).toBeNull();
    expect(confirm().disabled).toBe(true);
  });

  function typeModel(value: string) {
    const input = control<HTMLInputElement>('custom');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('requires explicit consent to interrupt a busy terminal and omits terminals already on the model', async () => {
    const idle = target('claude', 'idle');
    const busy = target('claude', 'thinking', { status: 'THINKING' });
    const same = target('claude', 'same', { profileId: CLI_NATIVE_PROFILE_ID, model: 'sonnet' });
    await open('claude', [idle, busy, same]);
    expect(confirm().disabled).toBe(true);
    choose('model', 'official:sonnet');
    expect(row('idle').checked).toBe(true);
    expect(row('thinking').checked).toBe(false);
    expect(row('same').checked).toBe(false);
    expect(row('same').disabled).toBe(true);

    confirm().click();
    expect(requests[0].targets).toEqual([idle]);
    row('thinking').click();
    fixture.detectChanges();
    confirm().click();
    expect(requests[1]).toEqual({
      agent: 'claude',
      profileId: CLI_NATIVE_PROFILE_ID,
      model: 'sonnet',
      targets: [idle, busy],
    });
  });

  it('withdraws prior consent when a selected terminal starts a task during the dialog', async () => {
    const idle = target('claude', 'changing');
    await open('claude', [idle]);
    choose('model', 'official:sonnet');
    expect(row('changing').checked).toBe(true);

    const running = target('claude', 'changing', { status: 'RUNNING' });
    fixture.componentRef.setInput('targets', [running]);
    fixture.detectChanges();
    expect(row('changing').checked).toBe(false);
    expect(confirm().disabled).toBe(true);
    confirm().click();
    expect(requests).toHaveLength(0);
    row('changing').click();
    fixture.detectChanges();
    confirm().click();
    expect(requests[0].targets).toEqual([running]);
  });

  it('selects and clears the full group without selecting matches or terminals owned by another agent', async () => {
    const idle = target('claude', 'idle');
    const waiting = target('claude', 'waiting', { status: 'WAITING_APPROVAL' });
    const same = target('claude', 'same', { model: 'sonnet', profileId: CLI_NATIVE_PROFILE_ID });
    await open('claude', [idle, waiting, same, target('pi', 'other')]);
    choose('model', 'official:sonnet');
    control<HTMLButtonElement>('select-all').click();
    fixture.detectChanges();
    confirm().click();
    expect(requests[0].targets).toEqual([idle, waiting]);
    expect(row('other')).toBeNull();
    control<HTMLButtonElement>('select-all').click();
    fixture.detectChanges();
    expect(confirm().disabled).toBe(true);
  });

  it('preserves manual exclusions when another terminal changes status in the background', async () => {
    const excluded = target('claude', 'exclude');
    const background = target('claude', 'background');
    await open('claude', [excluded, background]);
    choose('model', 'official:sonnet');
    row('exclude').click();
    fixture.detectChanges();
    expect(row('exclude').checked).toBe(false);

    fixture.componentRef.setInput('targets', [
      excluded,
      target('claude', 'background', { status: 'THINKING' }),
    ]);
    fixture.detectChanges();
    expect(row('exclude').checked).toBe(false);
    expect(row('background').checked).toBe(false);
    expect(confirm().disabled).toBe(true);
  });

  it('intersects Codex catalogs by selected account and directory, deduplicating identical pairs', async () => {
    const first = target('codex', 'one', { accountProfileId: 'personal' });
    const duplicate = target('codex', 'two', { accountProfileId: 'personal' });
    const work = target('codex', 'three', { accountProfileId: 'work', workingDirectory: '/team' });
    loadCodex.mockImplementation(async (account, directory) =>
      catalog(
        'gpt-shared',
        account === 'work' && directory === '/team' ? 'gpt-work' : 'gpt-personal',
      ),
    );
    await open('codex', [first, duplicate, work, target('grok', 'foreign')]);
    await waitForModel('official:gpt-shared');
    expect(loadCodex.mock.calls).toEqual([
      ['personal', '/project'],
      ['work', '/team'],
    ]);
    expect(modelIds()).not.toContain('official:gpt-work');
    expect(modelIds()).not.toContain('official:gpt-personal');
    choose('model', 'official:gpt-shared');
    confirm().click();
    expect(requests[0]).toEqual({
      agent: 'codex',
      profileId: CLI_NATIVE_PROFILE_ID,
      model: 'gpt-shared',
      targets: [first, duplicate, work],
    });
    row('three').click();
    fixture.detectChanges();
    await waitForModel('official:gpt-personal');
    expect(modelIds()).not.toContain('official:gpt-work');
    expect(control<HTMLSelectElement>('model').value).toBe('official:gpt-shared');
    choose('model', 'official:gpt-personal');
    row('three').click();
    fixture.detectChanges();
    await waitForModel('official:gpt-shared');
    expect(control<HTMLSelectElement>('model').value).toBe('');
    expect(confirm().disabled).toBe(true);
    expect(loadCodex).toHaveBeenCalledTimes(2);
  });

  it('drops the previous choice on agent change and accepts a valid custom model only for the new group', async () => {
    const pi = target('pi', 'pi');
    await open('claude', [target('claude', 'claude'), pi], [CLAUDE_PROFILE]);
    choose('model', CLAUDE_PROFILE.id);
    expect(confirm().disabled).toBe(false);
    choose('agent', 'pi');
    expect(confirm().disabled).toBe(true);
    expect(modelIds()).not.toContain(CLAUDE_PROFILE.id);
    expect(row('claude')).toBeNull();
    choose('model', 'custom');
    typeModel('a model with spaces');
    expect(confirm().disabled).toBe(true);
    typeModel('--help');
    expect(confirm().disabled).toBe(true);
    typeModel('  provider/model-v2  ');
    confirm().click();
    expect(requests).toEqual([{ agent: 'pi', model: 'provider/model-v2', targets: [pi] }]);
  });

  it('ignores a late Codex result after switching to Antigravity and submits its CLI model slug', async () => {
    let finishCodex!: (value: CodexModelCatalog) => void;
    loadCodex.mockReturnValue(
      new Promise((resolve) => {
        finishCodex = resolve;
      }),
    );
    loadAgy.mockResolvedValue([{ slug: 'gemini-fast', displayName: 'Gemini Fast' }]);
    const agy = target('antigravity', 'agy');
    await open('claude', [target('claude', 'first'), target('codex', 'codex'), agy]);

    choose('agent', 'codex');
    expect(loadCodex).toHaveBeenCalledTimes(1);
    choose('agent', 'antigravity');
    finishCodex(catalog('gpt-stale'));
    await waitForModel('official:gemini-fast');
    expect(modelIds()).not.toContain('official:gpt-stale');
    expect(modelIds()).not.toContain('custom');
    choose('model', 'official:gemini-fast');
    confirm().click();
    expect(requests).toEqual([{ agent: 'antigravity', model: 'gemini-fast', targets: [agy] }]);
  });

  it('still offers the CLI default when one included account cannot load its Codex catalog', async () => {
    loadCodex
      .mockResolvedValueOnce(catalog('gpt-personal'))
      .mockRejectedValueOnce(new Error('offline'));
    const personal = target('codex', 'personal', { accountProfileId: 'a' });
    const work = target('codex', 'team', { accountProfileId: 'b' });
    await open('codex', [personal, work]);
    expect(modelIds()).not.toContain('official:gpt-personal');
    expect(modelIds()).not.toContain('custom');
    choose('model', 'official:');
    confirm().click();
    expect(requests).toEqual([
      {
        agent: 'codex',
        profileId: CLI_NATIVE_PROFILE_ID,
        targets: [personal, work],
      },
    ]);
  });

  it('requires credentials for endpoints and submits the model tied to the selected profile', async () => {
    const terminal = target('claude', 'claude');
    const missing = { ...CLAUDE_PROFILE, id: 'no-key', hasCredential: false };
    const foreign = {
      ...CLAUDE_PROFILE,
      id: 'codex-only',
      claudeEnabled: false,
      codexEnabled: true,
    };
    await open('claude', [terminal], [CLAUDE_PROFILE, missing, foreign]);
    expect(modelIds()).not.toContain(foreign.id);
    choose('model', missing.id);
    expect(confirm().disabled).toBe(true);
    choose('model', CLAUDE_PROFILE.id);
    confirm().click();
    expect(requests).toEqual([
      {
        agent: 'claude',
        profileId: CLAUDE_PROFILE.id,
        model: CLAUDE_PROFILE.claudeModel,
        targets: [terminal],
      },
    ]);
  });

  it('distinguishes a legacy terminal using the default provider from the native model', async () => {
    const legacy = target('claude', 'legacy', { model: 'sonnet' });
    const configured = { ...CLAUDE_PROFILE, isDefault: true, claudeModel: 'sonnet' };
    await open('claude', [legacy], [configured]);
    choose('model', configured.id);
    expect(row('legacy').disabled).toBe(true);
    choose('model', 'official:sonnet');
    expect(row('legacy').checked).toBe(true);
    expect(confirm().disabled).toBe(false);
  });

  it('prevents writes in read-only mode and repeated submission while the batch is starting', async () => {
    await open('claude', [target('claude', 'one')]);
    choose('model', 'official:sonnet');
    fixture.componentRef.setInput('readOnly', true);
    fixture.detectChanges();
    expect(confirm().disabled).toBe(true);
    confirm().click();
    fixture.componentRef.setInput('readOnly', false);
    fixture.componentRef.setInput('progress', { done: 0, total: 1 });
    fixture.detectChanges();
    expect(confirm().disabled).toBe(true);
    confirm().click();
    expect(requests).toHaveLength(0);
  });
});
