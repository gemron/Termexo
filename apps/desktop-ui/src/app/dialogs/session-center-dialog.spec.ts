import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import {
  type AccountProfile,
  type AgentInstallation,
  type AgentSession,
  type ModelProfile,
} from '../core/models/agent.models';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
import { I18nService } from '../core/i18n/i18n.service';
import { AppStateService } from '../core/services/app-state.service';
import { AgentService } from '../core/services/agent.service';
import { CodexModelCatalogService } from '../core/services/codex-model-catalog.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { type ResumeSessionValue, SessionCenterDialogComponent } from './session-center-dialog';
import { SessionResumeDialogComponent } from './session-resume-dialog';

const CLAUDE_INSTALLATION: AgentInstallation = {
  agentType: 'claude',
  installed: true,
  executablePath: 'claude',
  version: '2.1.220',
  healthy: true,
  diagnostic: 'Claude Code 已连接',
};

const CODEX_INSTALLATION: AgentInstallation = {
  agentType: 'codex',
  installed: true,
  executablePath: 'codex',
  version: '0.145.0',
  healthy: true,
  diagnostic: 'Codex CLI 已连接',
};

const OPENCODE_INSTALLATION: AgentInstallation = {
  agentType: 'opencode',
  installed: true,
  executablePath: 'opencode',
  version: '1.18.21',
  healthy: true,
  diagnostic: 'OpenCode 已连接',
};

const GROK_INSTALLATION: AgentInstallation = {
  agentType: 'grok',
  installed: true,
  executablePath: 'grok',
  version: '0.2.1',
  healthy: true,
  diagnostic: 'Grok Build is available',
};

const SESSIONS: AgentSession[] = [
  {
    id: 'claude:claude-native-session',
    agentType: 'claude',
    nativeSessionId: 'claude-native-session',
    accountProfileId: 'claude-work',
    projectPath: 'D:\\devlop\\Termexo',
    modelName: 'Claude Sonnet',
    title: '完善会话中心',
    branch: 'main',
    status: 'idle',
    messageCount: 18,
    transcriptPath: 'claude.jsonl',
    createdAt: 1_700_000_000_000,
    lastUsedAt: 1_700_000_100_000,
  },
  {
    id: 'codex:codex-native-session',
    agentType: 'codex',
    nativeSessionId: 'codex-native-session',
    projectPath: 'D:\\devlop\\DataView',
    modelName: 'gpt-5.6-codex',
    title: 'Codex adapter',
    branch: 'feature/codex',
    status: 'idle',
    messageCount: 7,
    transcriptPath: 'rollout.jsonl',
    createdAt: 1_700_000_200_000,
    lastUsedAt: 1_700_000_300_000,
  },
  {
    id: 'opencode:opencode-native-session',
    agentType: 'opencode',
    nativeSessionId: 'opencode-native-session',
    projectPath: 'D:\\devlop\\Termexo',
    title: 'OpenCode adapter',
    status: 'idle',
    messageCount: 0,
    transcriptPath: 'opencode://session/opencode-native-session',
    createdAt: 1_700_000_400_000,
    lastUsedAt: 1_700_000_500_000,
  },
];

const DEFAULT_PROFILE: ModelProfile = {
  id: 'claude-default',
  name: 'Claude Sonnet',
  provider: 'Anthropic',
  claudeEnabled: true,
  claudeModel: 'sonnet',
  codexEnabled: false,
  codexModel: '',
  isDefault: true,
  hasCredential: false,
};

const THIRD_PARTY_PROFILE: ModelProfile = {
  id: 'glm-4-6',
  name: 'GLM 5.2',
  provider: 'GLM',
  claudeEnabled: true,
  claudeModel: 'glm-5.2[1m]',
  codexEnabled: true,
  codexModel: 'glm-5.2',
  claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
  codexBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  isDefault: false,
  hasCredential: true,
};

const ACCOUNTS: AccountProfile[] = [
  {
    id: 'claude-default-acct',
    name: 'Claude Default',
    agentType: 'claude',
    isDefault: true,
    isSystem: true,
    authenticated: true,
    diagnostic: '',
  },
  {
    id: 'claude-work',
    name: 'Claude Work',
    agentType: 'claude',
    isDefault: false,
    isSystem: false,
    authenticated: true,
    diagnostic: '',
  },
  {
    id: 'codex-default-acct',
    name: 'ChatGPT Default',
    agentType: 'codex',
    isDefault: true,
    isSystem: true,
    authenticated: true,
    diagnostic: '',
  },
];

describe('SessionCenterDialogComponent', () => {
  let fixture: ComponentFixture<SessionCenterDialogComponent>;
  let component: SessionCenterDialogComponent;
  let root: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SessionCenterDialogComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(SessionCenterDialogComponent);
    vi.spyOn(TestBed.inject(CodexModelCatalogService), 'load').mockResolvedValue({
      source: 'fixture',
      configuredDefault: null,
      models: [],
    });
    vi.spyOn(TestBed.inject(AgentService), 'listAntigravityModels').mockResolvedValue([]);
    component = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('installation', CLAUDE_INSTALLATION);
    fixture.componentRef.setInput('codexInstallation', CODEX_INSTALLATION);
    fixture.componentRef.setInput('openCodeInstallation', OPENCODE_INSTALLATION);
    fixture.componentRef.setInput('grokInstallation', GROK_INSTALLATION);
    fixture.componentRef.setInput('piInstallation', { ...GROK_INSTALLATION, agentType: 'pi' });
    fixture.componentRef.setInput('antigravityInstallation', {
      ...GROK_INSTALLATION,
      agentType: 'antigravity',
    });
    fixture.componentRef.setInput('kimiInstallation', {
      ...GROK_INSTALLATION,
      agentType: 'kimi',
    });
    fixture.componentRef.setInput('ampInstallation', {
      ...GROK_INSTALLATION,
      agentType: 'amp',
      executablePath: 'amp',
      diagnostic: 'Amp CLI is available',
    });
    fixture.componentRef.setInput('sessions', SESSIONS);
    fixture.componentRef.setInput('profiles', [DEFAULT_PROFILE, THIRD_PARTY_PROFILE]);
    fixture.componentRef.setInput('accountProfiles', ACCOUNTS);
    fixture.componentRef.setInput('projectPath', 'D:\\devlop\\Termexo');
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => vi.restoreAllMocks());

  it('distinguishes duplicate titles by account and searches the displayed name', async () => {
    const other = {
      ...SESSIONS[0],
      id: 'other',
      accountProfileId: 'claude-default-acct',
    };
    fixture.componentRef.setInput('sessions', [other, SESSIONS[0]]);
    fixture.detectChanges();
    expect(Array.from(root.querySelectorAll('.session-account'), (item) => item.textContent?.trim()))
      .toEqual(['Claude Default', 'Claude Work']);
    vi.useFakeTimers();
    try {
      const input = root.querySelector<HTMLInputElement>('.dialog-search input')!;
      input.value = 'cLaUDE wOrK';
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await vi.runAllTimersAsync();
      fixture.detectChanges();
      expect(root.querySelectorAll('.session-row')).toHaveLength(1);
      expect(root.querySelector('.session-account')?.textContent).toContain('Claude Work');
    } finally {
      vi.useRealTimers();
    }
    await openResumeModalFor(SESSIONS[0].title);
    expect(root.querySelector('.source-account')?.textContent).toContain('Claude Work');
    expect(root.querySelector('.source-project')?.getAttribute('title')).toBe(SESSIONS[0].projectPath);
  });

  it('keeps the same dialog and edited settings after a failed attempt, then closes on success', async () => {
    const handler = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const legacy = vi.fn();
    component.resumed.subscribe(legacy);
    fixture.componentRef.setInput('resumeHandler', handler);
    await openResumeModalFor(SESSIONS[0].title);
    const dialog = root.querySelector('app-session-resume-dialog');
    const account = root.querySelector<HTMLSelectElement>('[data-testid="resume-account-select"]')!;
    const profile = root.querySelector<HTMLSelectElement>('[data-testid="resume-model-select"]')!;
    account.value = 'claude-default-acct';
    account.dispatchEvent(new Event('change'));
    profile.value = THIRD_PARTY_PROFILE.id;
    profile.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const mode = root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    mode.value = 'auto';
    mode.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await confirmResumeModal();
    fixture.detectChanges();
    expect(root.querySelector('app-session-resume-dialog')).toBe(dialog);
    expect(root.querySelector('.resume-retry')?.textContent)
      .toContain(TestBed.inject(I18nService).t('sessionResume.retryHint'));
    expect(root.querySelector('.resume-dialog > .resume-body .agent-grid')).toBeTruthy();
    expect(root.querySelector('.resume-dialog > footer .resume-retry')).toBeTruthy();
    expect(root.querySelector('.resume-dialog > footer [data-testid="resume-confirm-button"]'))
      .toBeTruthy();
    expect(root.querySelector('.source-account')?.textContent).toContain('Claude Work');
    expect(account.value).toBe('claude-default-acct');
    expect(profile.value).toBe(THIRD_PARTY_PROFILE.id);
    await confirmResumeModal();
    fixture.detectChanges();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls[1]).toEqual(handler.mock.calls[0]);
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({
      accountProfileId: 'claude-default-acct',
      profileId: THIRD_PARTY_PROFILE.id,
      approvalLevel: 'auto',
    }));
    expect(legacy).not.toHaveBeenCalled();
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
  });

  it('locks submission immediately, then allows cancellation after a rejected launch', async () => {
    let reject!: (error: Error) => void;
    const handler = vi.fn(() => new Promise<boolean>((_, fail) => (reject = fail)));
    fixture.componentRef.setInput('resumeHandler', handler);
    fixture.componentRef.setInput('handoffProgress', { stage: 'context', startedAt: Date.now() });
    await openResumeModalFor(SESSIONS[0].title);
    expect(root.querySelector('app-handoff-progress')).toBeNull();
    const submit = root.querySelector<HTMLButtonElement>('[data-testid="resume-confirm-button"]')!;
    const cancel = root.querySelector<HTMLButtonElement>('.resume-dialog footer .secondary')!;
    submit.click();
    submit.click();
    fixture.detectChanges();
    expect(handler).toHaveBeenCalledOnce();
    expect(submit.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(root.querySelector('app-handoff-progress [role=status]')?.textContent)
      .toBe(TestBed.inject(I18nService).t('handoffProgress.context'));
    reject(new Error('Model <offline>\n   Try again.'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(submit.disabled).toBe(false);
    expect(cancel.disabled).toBe(false);
    expect(root.querySelector('app-handoff-progress')).toBeNull();
    expect(root.querySelector('.resume-retry')?.textContent).toContain('Model <offline> Try again.');
    expect(root.querySelector('.resume-retry offline')).toBeNull();
    expect(submit.getAttribute('aria-describedby')).toBe('resume-error');
    cancel.click();
    fixture.detectChanges();
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
    await openResumeModalFor(SESSIONS[1].title);
    expect(root.querySelector('.resume-retry')).toBeNull();
  });

  it('keeps long errors short and replaces them with a generic message for untyped failures', async () => {
    const handler = vi.fn()
      .mockRejectedValueOnce(new Error('🙂'.repeat(250)))
      .mockRejectedValueOnce({ detail: 'private RPC payload' });
    fixture.componentRef.setInput('resumeHandler', handler);
    await openResumeModalFor(SESSIONS[0].title);
    await confirmResumeModal();
    fixture.detectChanges();
    expect(root.querySelector('.resume-retry span')?.textContent).toBe('🙂'.repeat(159) + '…');
    await confirmResumeModal();
    fixture.detectChanges();
    expect(root.querySelector('.resume-retry span')?.textContent)
      .toBe(TestBed.inject(I18nService).t('sessionResume.retryHint'));
    expect(root.querySelector('.resume-dialog')?.textContent).not.toContain('private RPC payload');
  });

  it('blocks read-only launches even if the role changes while the dialog is open', async () => {
    const handler = vi.fn().mockResolvedValue(true);
    fixture.componentRef.setInput('resumeHandler', handler);
    await openResumeModalFor(SESSIONS[0].title);
    TestBed.inject(RemoteConnectionService).readOnly.set(true);
    fixture.detectChanges();
    const submit = root.querySelector<HTMLButtonElement>('[data-testid="resume-confirm-button"]')!;
    expect(submit.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('.resume-button')!.disabled).toBe(true);
    submit.click();
    expect(handler).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('.resume-dialog footer .secondary')!.click();
    fixture.detectChanges();
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
  });

  it('keeps the selected target and model when the model catalog cannot load', async () => {
    vi.mocked(TestBed.inject(CodexModelCatalogService).load).mockRejectedValueOnce(new Error('offline'));
    const handler = vi.fn().mockResolvedValue(false);
    fixture.componentRef.setInput('resumeHandler', handler);
    await openResumeModalFor(SESSIONS[1].title);
    await confirmResumeModal();
    fixture.detectChanges();
    expect(root.querySelector('.agent-chip[data-agent="codex"]')?.getAttribute('aria-checked')).toBe('true');
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({
      targetAgentType: 'codex',
      model: SESSIONS[1].modelName,
    }));
  });

  it('stops showing catalog progress when switching away from a slow target', async () => {
    const catalog = vi.mocked(TestBed.inject(CodexModelCatalogService).load);
    let finish!: () => void;
    catalog.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ source: 'fixture', configuredDefault: null, models: [] });
    }));
    await openResumeModalFor(SESSIONS[0].title);
    root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="codex"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.resume-dialog .field-hint')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="opencode"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.resume-dialog .field-hint')).toBeNull();
    finish();
    await fixture.whenStable();
    expect(root.querySelector('.agent-chip[data-agent="opencode"]')?.getAttribute('aria-checked'))
      .toBe('true');
  });

  it('identifies the source terminal and account independently of the target Agent', async () => {
    const handoff = TestBed.createComponent(SessionResumeDialogComponent);
    handoff.componentRef.setInput('session', {
      terminalId: 'work',
      agentType: 'claude',
      title: 'Review',
      projectPath: '/repo/feature',
    });
    handoff.componentRef.setInput('accountProfiles', ACCOUNTS);
    handoff.componentRef.setInput('previousProfiles', { accountProfileId: 'claude-work' });
    handoff.componentRef.setInput('installations', {
      claude: CLAUDE_INSTALLATION,
      codex: CODEX_INSTALLATION,
    });
    handoff.detectChanges();
    await handoff.whenStable();
    const modal = handoff.nativeElement as HTMLElement;
    expect(modal.querySelector('.source-account')?.textContent).toContain('Claude Work');
    expect(modal.querySelector('.source-project')?.textContent).toContain('/repo/feature');
    expect(modal.querySelector<HTMLSelectElement>('[data-testid="resume-account-select"]')?.value)
      .toBe('codex-default-acct');
  });

  it('shows Agent health, counts, and filters the session list by Agent', () => {
    expect(root.querySelectorAll('.agent-health')).toHaveLength(8);
    expect(root.querySelectorAll('.session-row')).toHaveLength(3);

    clickButton('Codex');

    const rows = root.querySelectorAll<HTMLElement>('.session-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Codex adapter');
    expect(rows[0].textContent).not.toContain('完善会话中心');
  });

  it('filters indexed Amp threads and keeps native thread settings on resume', async () => {
    const amp = {
      ...SESSIONS[0], agentType: 'amp', id: 'amp:T-abc', nativeSessionId: 'T-abc',
      accountProfileId: undefined, title: 'Review from Amp', modelName: 'vendor/model',
      transcriptPath: 'amp://threads/T-abc',
    };
    fixture.componentRef.setInput('sessions', [amp, SESSIONS[1]]);
    fixture.detectChanges();
    clickButton('Amp');
    const rows = root.querySelectorAll<HTMLElement>('.session-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Review from Amp');
    rows[0].querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('app-session-resume-dialog')).toBeTruthy();
    expect(root.querySelector('[data-testid="resume-model-input"]')).toBeNull();
    expect(root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')?.value).toBe('full');
  });

  it('resumes the main Codex session from a nested subagent row', async () => {
    const main = { ...SESSIONS[1], accountProfileId: 'codex-work' };
    const parent = {
      ...main, id: 'parent', nativeSessionId: 'parent', title: 'Codex parent worker',
      codexSubagent: { parentSessionId: main.nativeSessionId },
    };
    const child = {
      ...main, id: 'child', nativeSessionId: 'child', title: 'Codex child worker',
      codexSubagent: { parentSessionId: parent.nativeSessionId },
    };
    fixture.componentRef.setInput('sessions', [child, parent, main]);
    fixture.detectChanges();

    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));
    expect(root.querySelectorAll('.session-subagent')).toHaveLength(2);
    await openResumeModalFor(child.title);
    expect(root.querySelector('app-session-resume-dialog')?.textContent).toContain(main.title);
    await confirmResumeModal();
    expect(resumed[0]?.session).toEqual(main);
  });

  it('keeps a Codex subagent visible when the main session is missing from its account', () => {
    const child = {
      ...SESSIONS[1], id: 'child', nativeSessionId: 'child', accountProfileId: 'other-codex',
      codexSubagent: { parentSessionId: SESSIONS[1].nativeSessionId },
    };
    fixture.componentRef.setInput('sessions', [child, SESSIONS[1]]);
    fixture.detectChanges();

    expect(root.querySelectorAll('.session-row')).toHaveLength(2);
    const button = root.querySelector<HTMLButtonElement>('.session-row .resume-button');
    expect(button?.disabled).toBe(true);
    button?.click();
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
  });

  it('keeps the previous profile and account without upgrading a legacy session to full', async () => {
    fixture.componentRef.setInput('sessionLaunchProfiles', (nativeSessionId: string) =>
      nativeSessionId === 'claude-native-session'
        ? { profileId: 'glm-4-6', accountProfileId: 'claude-work' }
        : null,
    );
    fixture.detectChanges();

    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('完善会话中心');
    expect(root.querySelector('.strategy-banner')?.getAttribute('data-mode')).toBe('native');
    expect(root.querySelector<HTMLSelectElement>('[data-testid="resume-model-select"]')?.value).toBe(
      'glm-4-6',
    );
    expect(
      root.querySelector<HTMLSelectElement>('[data-testid="resume-account-select"]')?.value,
    ).toBe('claude-work');

    await confirmResumeModal();

    expect(resumed).toEqual([
      {
        session: SESSIONS[0],
        targetAgentType: 'claude',
        profileId: 'glm-4-6',
        mcpProfileId: undefined,
        accountProfileId: 'claude-work',
        model: undefined,
        approvalLevel: 'manual',
      },
    ]);
  });

  it('supports switching account inside the resume prompt and flags cross-account handoff', async () => {
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('完善会话中心');
    const accountSelect = root.querySelector<HTMLSelectElement>(
      '[data-testid="resume-account-select"]',
    )!;
    accountSelect.value = 'claude-default-acct';
    accountSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelector('.strategy-banner')?.getAttribute('data-mode')).toBe('cross_account');

    await confirmResumeModal();

    expect(resumed[0]).toEqual(
      expect.objectContaining({
        session: SESSIONS[0],
        targetAgentType: 'claude',
        accountProfileId: 'claude-default-acct',
      }),
    );
  });

  it('restores the approval level even after closing the last matching tab', async () => {
    const state = TestBed.inject(AppStateService);
    await state.createWorkspace('Fixture', SESSIONS[0].projectPath!);
    const nativeSessionId = SESSIONS[0].nativeSessionId;
    const terminal = state.createTerminal({
      agentType: 'claude', nativeSessionId, approvalLevel: 'manual',
    })!;
    fixture.componentRef.setInput('sessionLaunchProfiles', (id: string) => state.findSessionLaunchProfiles(id, 'claude'));
    state.removeTerminal(terminal.id);
    expect(state.findSessionLaunchProfiles(nativeSessionId, 'codex')).toBeNull();
    await openResumeModalFor(SESSIONS[0].title);
    expect(root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!.value).toBe('manual');
  });

  it.each(['manual', 'auto', 'full'] as const)('restores saved approval level %s and adapts descriptions across agents', async level => {
    fixture.componentRef.setInput('sessionLaunchProfiles', () => ({ approvalLevel: level }));
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe(value => resumed.push(value));
    await openResumeModalFor('完善会话中心');
    const select = () => root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    expect(select().value).toBe(level);
    root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="grok"]')!.click();
    fixture.detectChanges();
    expect(select().value).toBe(level);
    root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="claude"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(select().value).toBe(level);
    root.querySelector<HTMLButtonElement>('[data-testid="resume-confirm-button"]')!.click();
    await fixture.whenStable();
    expect(resumed[0]?.approvalLevel).toBe(level);
  });

  it('offers the 3-level approval picker across all agents including Pi and Antigravity', async () => {
    await openResumeModalFor('完善会话中心');
    const select = () => root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    expect(select().value).toBe('full');
    for (const agent of ['pi', 'antigravity', 'claude']) {
      root.querySelector<HTMLButtonElement>(`.agent-chip[data-agent="${agent}"]`)!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(select().value).toBe('full');
    }
  });

  it('supports cross-agent resume and resets model/account to the target agent defaults', async () => {
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('完善会话中心');
    const codexChip = root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="codex"]')!;
    codexChip.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelector('.strategy-banner')?.getAttribute('data-mode')).toBe('cross_agent');
    expect(
      root.querySelector<HTMLSelectElement>('[data-testid="resume-account-select"]')?.value,
    ).toBe('codex-default-acct');

    await confirmResumeModal();

    expect(resumed[0]).toEqual(
      expect.objectContaining({
        session: SESSIONS[0],
        targetAgentType: 'codex',
        profileId: CLI_NATIVE_PROFILE_ID,
        accountProfileId: 'codex-default-acct',
      }),
    );
  });

  it('keeps Codex selected on the first click when reopening a previously launched Antigravity session', async () => {
    const session: AgentSession = {
      ...SESSIONS[0],
      id: 'antigravity:agy-session',
      nativeSessionId: 'agy-session',
      agentType: 'antigravity',
      modelName: 'gemini-3.1-pro',
      accountProfileId: undefined,
      title: 'Antigravity session',
    };
    fixture.componentRef.setInput('sessions', [session]);
    fixture.componentRef.setInput('sessionLaunchProfiles', () => ({ model: session.modelName }));
    fixture.detectChanges();

    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor(session.title);
    expect(root.querySelector('.strategy-banner')?.getAttribute('data-mode')).toBe('native');

    const codexChip = root.querySelector<HTMLButtonElement>('.agent-chip[data-agent="codex"]')!;
    expect(codexChip.disabled).toBe(false);
    codexChip.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(codexChip.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('.strategy-banner')?.getAttribute('data-mode')).toBe('cross_agent');

    fixture.componentRef.setInput('antigravityInstallation', {
      ...GROK_INSTALLATION,
      agentType: 'antigravity',
      version: 'refreshed',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(codexChip.getAttribute('aria-checked')).toBe('true');

    await confirmResumeModal();
    expect(resumed).toEqual([
      expect.objectContaining({
        session,
        targetAgentType: 'codex',
        profileId: CLI_NATIVE_PROFILE_ID,
        accountProfileId: 'codex-default-acct',
      }),
    ]);
  });

  it('carries Codex model and approval level from the prompt dialog', async () => {
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('Codex adapter');
    const select = root.querySelector<HTMLSelectElement>('[data-testid="approval-level-select"]')!;
    select.value = 'auto';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    await confirmResumeModal();

    expect(resumed[0]).toEqual({
      session: SESSIONS[1],
      targetAgentType: 'codex',
      profileId: CLI_NATIVE_PROFILE_ID,
      mcpProfileId: undefined,
      accountProfileId: 'codex-default-acct',
      model: 'gpt-5.6-codex',
      approvalLevel: 'auto',
    });
  });

  it('lets OpenCode sessions customize their model in the resume prompt', async () => {
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('OpenCode adapter');
    const modelInput = root.querySelector<HTMLInputElement>('[data-testid="resume-model-input"]')!;
    modelInput.value = 'anthropic/claude-sonnet-4-5';
    modelInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();

    await confirmResumeModal();

    expect(resumed[0]).toEqual({
      session: SESSIONS[2],
      targetAgentType: 'opencode',
      accountProfileId: undefined,
      model: 'anthropic/claude-sonnet-4-5',
      approvalLevel: 'full',
    });
  });

  it('searches native session ids and emits the selected scan scope', async () => {
    vi.useFakeTimers();
    try {
      const input = root.querySelector<HTMLInputElement>('.dialog-search input');
      expect(input).toBeTruthy();
      input!.value = 'codex-native';
      input!.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await vi.runAllTimersAsync();
      fixture.detectChanges();

      expect(root.querySelectorAll('.session-row')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
    expect(root.querySelector('.session-row')?.textContent).toContain('Codex adapter');

    const scans: Array<string | undefined> = [];
    component.refreshed.subscribe((projectPath) => scans.push(projectPath));
    const scope = root.querySelector<HTMLInputElement>('.scope-control input');
    expect(scope).toBeTruthy();
    scope!.click();
    fixture.detectChanges();

    expect(scans).toEqual([undefined]);
  });

  function searchInput(): HTMLInputElement {
    return root.querySelector<HTMLInputElement>('.dialog-search input')!;
  }

  function searchKey(key: string, extra: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    searchInput().dispatchEvent(event);
    fixture.detectChanges();
    return event;
  }

  async function searchFor(value: string): Promise<void> {
    vi.useFakeTimers();
    try {
      const input = searchInput();
      input.focus();
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(160);
      fixture.detectChanges();
    } finally {
      vi.useRealTimers();
    }
  }

  it('keeps the compact Agent picker and wide filter tabs in sync after resizing', async () => {
    const picker = root.querySelector<HTMLSelectElement>('.compact-agent-filter')!;
    const filters = [...root.querySelectorAll<HTMLButtonElement>('.session-agent-filter button')];
    expect(picker.options.length).toBe(filters.length);
    picker.value = 'codex';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const selected = filters.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    expect(selected).toBe(picker.selectedIndex);
    expect(root.querySelector('.session-row strong')?.textContent).toContain(SESSIONS[1].title);
    filters[0].click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(picker.value).toBe('all');
    expect(root.querySelectorAll('.session-row')).toHaveLength(3);
  });

  it('matches every keyword across fields and updates the filter and result counts', async () => {
    await searchFor('  main    SONNET  DEVLOP/termexo   work 完善 Claude  ');
    expect(root.querySelectorAll('.session-row')).toHaveLength(1);
    expect(root.querySelector('.session-row strong')?.textContent).toContain(SESSIONS[0].title);
    expect(root.querySelector('.session-result-count')?.textContent).toContain('1 / 3');
    expect(root.querySelector('.session-agent-filter .active span')?.textContent?.trim()).toBe('1');
    await searchFor('feature\\codex   dataview gpt-5.6');
    expect(root.querySelector('.session-row strong')?.textContent).toContain(SESSIONS[1].title);
  });

  it('moves the search cursor, reveals the selected row, and opens settings without launching', async () => {
    const handler = vi.fn();
    fixture.componentRef.setInput('resumeHandler', handler);
    component.focusSearch();
    expect(document.activeElement).toBe(searchInput());
    const rows = root.querySelectorAll<HTMLElement>('.session-row');
    const scroll = vi.fn();
    rows[1].scrollIntoView = scroll;
    searchKey('ArrowDown');
    searchKey('ArrowDown');
    await Promise.resolve();
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    expect(rows[1].classList.contains('keyboard-current')).toBe(true);
    expect(searchInput().getAttribute('aria-activedescendant')).toBe(rows[1].id);
    searchKey('ArrowUp');
    searchKey('Enter');
    expect(root.querySelector('.source-card strong')?.textContent).toContain(SESSIONS[0].title);
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores IME, repeated, stale, and busy submissions; Escape clears the query only', async () => {
    clickButton('Codex');
    await searchFor('codex');
    expect(searchKey('Enter', { isComposing: true }).defaultPrevented).toBe(false);
    searchKey('Enter', { repeat: true });
    searchKey('Escape', { isComposing: true });
    expect(searchInput().value).toBe('codex');
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    searchKey('Enter');
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    searchInput().value = 'no matched session';
    searchInput().dispatchEvent(new Event('input'));
    searchKey('Enter');
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
    expect(searchKey('Escape').defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(searchInput().value).toBe('');
    expect(root.querySelectorAll('.session-row')).toHaveLength(1);
    expect(root.querySelector('.session-row strong')?.textContent).toContain(SESSIONS[1].title);
    expect(searchKey('Escape').defaultPrevented).toBe(false);
  });

  it('follows a Codex parent only within the source account during keyboard navigation', async () => {
    const main = { ...SESSIONS[1], accountProfileId: 'account-a' };
    const child = {
      ...main, id: 'child', nativeSessionId: 'worker', title: 'Nested worker',
      accountProfileId: 'account-b',
      codexSubagent: { parentSessionId: main.nativeSessionId },
    };
    fixture.componentRef.setInput('sessions', [child, main]);
    fixture.detectChanges();
    await searchFor('nested');
    searchKey('Enter');
    expect(root.querySelector('app-session-resume-dialog')).toBeNull();
    fixture.componentRef.setInput('sessions', [child, { ...main, accountProfileId: 'account-b' }]);
    fixture.detectChanges();
    searchKey('Enter');
    expect(root.querySelector('.source-card strong')?.textContent).toContain(main.title);
  });

  it('navigates past the 80-row boundary and resets pagination after filtering', async () => {
    const sessions = Array.from({ length: 82 }, (_, index) => ({
      ...SESSIONS[0], id: 'row-' + index, nativeSessionId: 'history-' + index, title: 'Item ' + index,
    }));
    fixture.componentRef.setInput('sessions', sessions);
    fixture.detectChanges();
    component.focusSearch();
    expect(root.querySelectorAll('.session-row')).toHaveLength(80);
    for (let i = 0; i <= 80; i++) {
      searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
    fixture.detectChanges();
    expect(root.querySelectorAll('.session-row')).toHaveLength(82);
    expect(root.querySelector('.keyboard-current strong')?.textContent).toContain('Item 80');
    await searchFor('history-52');
    expect(root.querySelectorAll('.session-row')).toHaveLength(1);
    searchKey('Escape');
    expect(root.querySelectorAll('.session-row')).toHaveLength(80);
  });

  it('keeps filters on a broader scan and clears both the query and Agent on request', async () => {
    const refreshed = vi.fn();
    component.refreshed.subscribe(refreshed);
    clickButton('Codex');
    await searchFor('no match at all');
    root.querySelector<HTMLButtonElement>('.all-projects')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(refreshed).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(searchInput().value).toBe('no match at all');
    expect(root.querySelector('.all-projects')).toBeNull();
    root.querySelector<HTMLButtonElement>('.clear-filters')!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('.session-row')).toHaveLength(SESSIONS.length);
    expect(root.querySelector<HTMLInputElement>('.scope-control input')?.checked).toBe(false);
    expect(document.activeElement).toBe(searchInput());
  });

  it('offers the prompt library only within a workspace and preserves search on a failed rescan', async () => {
    const requested = vi.fn();
    const refreshed = vi.fn();
    component.promptLibraryRequested.subscribe(requested);
    component.refreshed.subscribe(refreshed);
    root.querySelector<HTMLButtonElement>('.session-prompts')!.click();
    expect(requested).toHaveBeenCalledOnce();
    await searchFor('missing');
    fixture.componentRef.setInput('error', 'Scan interrupted');
    fixture.detectChanges();
    expect(root.querySelector('.dialog-empty')).toBeNull();
    root.querySelector<HTMLButtonElement>('.session-error button')!.click();
    expect(refreshed).toHaveBeenCalledExactlyOnceWith('D:\\devlop\\Termexo');
    expect(searchInput().value).toBe('missing');
    fixture.componentRef.setInput('projectPath', '');
    fixture.detectChanges();
    expect(root.querySelector('.session-prompts')).toBeNull();
  });

  it('leaves Escape to the workbench when the session tab is focused', () => {
    const reachedWorkbench = vi.fn();
    root.addEventListener('keydown', reachedWorkbench);
    root.querySelector('.dialog-search input')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(reachedWorkbench).toHaveBeenCalledOnce();
  });

  function clickButton(label: string): void {
    const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim().startsWith(label),
    );
    expect(button).toBeTruthy();
    button!.click();
    fixture.detectChanges();
  }

  async function openResumeModalFor(title: string): Promise<void> {
    const row = Array.from(root.querySelectorAll<HTMLElement>('.session-row')).find((candidate) =>
      candidate.textContent?.includes(title),
    );
    expect(row).toBeTruthy();
    row!.querySelector<HTMLButtonElement>('.resume-button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('app-session-resume-dialog')).toBeTruthy();
  }

  async function confirmResumeModal(): Promise<void> {
    const btn = root.querySelector<HTMLButtonElement>('[data-testid="resume-confirm-button"]')!;
    expect(btn).toBeTruthy();
    btn.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }
});
