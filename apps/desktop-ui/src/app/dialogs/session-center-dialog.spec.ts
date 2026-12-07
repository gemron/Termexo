import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import {
  type AccountProfile,
  type AgentInstallation,
  type AgentSession,
  type ModelProfile,
} from '../core/models/agent.models';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
import { type ResumeSessionValue, SessionCenterDialogComponent } from './session-center-dialog';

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
    fixture.componentRef.setInput('sessions', SESSIONS);
    fixture.componentRef.setInput('profiles', [DEFAULT_PROFILE, THIRD_PARTY_PROFILE]);
    fixture.componentRef.setInput('accountProfiles', ACCOUNTS);
    fixture.componentRef.setInput('projectPath', 'D:\\devlop\\Termexo');
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('shows Agent health, counts, and filters the session list by Agent', () => {
    expect(root.querySelectorAll('.agent-health')).toHaveLength(7);
    expect(root.querySelectorAll('.session-row')).toHaveLength(3);

    clickButton('Codex');

    const rows = root.querySelectorAll<HTMLElement>('.session-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Codex adapter');
    expect(rows[0].textContent).not.toContain('完善会话中心');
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

  it('prompts with previous agent, model profile, and account preselected by default', async () => {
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
        autoConfirm: undefined,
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

  it('carries Codex model and automatic confirmation from the prompt dialog', async () => {
    const resumed: ResumeSessionValue[] = [];
    component.resumed.subscribe((value) => resumed.push(value));

    await openResumeModalFor('Codex adapter');
    root.querySelector<HTMLInputElement>('[data-testid="resume-auto-confirm"]')!.click();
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
      autoConfirm: true,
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
      autoConfirm: undefined,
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
