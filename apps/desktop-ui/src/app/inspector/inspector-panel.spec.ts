import { ComponentFixture, TestBed } from '@angular/core/testing';

import { I18nService } from '../core/i18n/i18n.service';
import {
  type AgentEvent,
  type ModelProfile,
  type ProviderQuota,
} from '../core/models/agent.models';
import type { RepositoryOverview } from '../core/models/git.models';
import { OPENCODE_DEFAULT_MODEL, type TerminalSession } from '../core/models/workspace.models';
import { InspectorPanelComponent } from './inspector-panel';

const MINUTE_MS = 60_000;

const TERMINAL: TerminalSession = {
  id: 'terminal-1',
  name: 'Codex',
  workingDirectory: 'D:\\devlop\\Termexo',
  shell: 'powershell',
  agentType: 'codex',
  status: 'RUNNING',
  model: 'GLM 5.2',
  branch: 'main',
  profileId: 'glm-profile',
  accountProfileId: 'codex-account',
};

const QUOTAS: ProviderQuota[] = [
  {
    profileId: 'glm-profile',
    profileName: 'GLM 5.2',
    provider: 'GLM',
    official: true,
    entries: [],
    checkedAt: 1_700_000_000_000,
  },
  {
    profileId: 'agent:codex-account',
    profileName: 'Personal Codex',
    provider: 'Codex',
    official: false,
    entries: [],
    checkedAt: 1_700_000_000_000,
  },
  {
    profileId: 'deepseek-profile',
    profileName: 'DeepSeek Chat',
    provider: 'DeepSeek',
    official: true,
    entries: [],
    checkedAt: 1_700_000_000_000,
  },
  {
    profileId: 'openai-profile',
    profileName: 'OpenAI Official',
    provider: 'OpenAI',
    official: false,
    entries: [],
    checkedAt: 1_700_000_000_000,
  },
  {
    profileId: 'agent:other-codex-account',
    profileName: 'Work Codex',
    provider: 'Codex',
    official: false,
    entries: [],
    checkedAt: 1_700_000_000_000,
  },
];

const MODEL_PROFILES: ModelProfile[] = [
  {
    id: 'glm-profile',
    name: 'GLM 5.2',
    provider: 'GLM',
    isDefault: false,
    hasCredential: true,
    claudeEnabled: true,
    claudeModel: 'glm-5.2[1m]',
    claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    codexEnabled: true,
    codexModel: 'glm-5.2',
    codexBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  },
  {
    id: 'openai-profile',
    name: 'OpenAI Official',
    provider: 'OpenAI',
    isDefault: false,
    hasCredential: false,
    claudeEnabled: false,
    claudeModel: '',
    codexEnabled: true,
    codexModel: 'gpt-5.6-sol',
  },
];

const OPENCODE_QUOTAS: ProviderQuota[] = [
  {
    profileId: 'agent:opencode:codex',
    profileName: 'OpenCode · Codex',
    provider: 'OpenCode',
    official: false,
    checkedAt: Date.now(),
    entries: [
      {
        label: '5 小时窗口',
        unit: 'percent',
        percent: 25,
        resetsAt: Date.now() + 60 * MINUTE_MS,
      },
    ],
  },
  {
    profileId: 'agent:opencode:go',
    profileName: 'OpenCode Go',
    provider: 'OpenCode',
    official: false,
    checkedAt: Date.now(),
    entries: [
      {
        label: '每周额度',
        unit: 'percent',
        percent: 60,
        resetsAt: Date.now() + 2 * 24 * 60 * MINUTE_MS,
      },
    ],
  },
];

/** Opens a collapsible inspector section by its data hook, if it is not already open. */
function openSection(root: HTMLElement, key: string): void {
  const toggle = root.querySelector<HTMLButtonElement>(`[data-section="${key}"]`);
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
    toggle.click();
  }
}

describe('InspectorPanelComponent provider allowances', () => {
  let fixture: ComponentFixture<InspectorPanelComponent>;
  let root: HTMLElement;

  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [InspectorPanelComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(InspectorPanelComponent);
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('activeTerminal', TERMINAL);
    fixture.componentRef.setInput('quotas', QUOTAS);
    fixture.componentRef.setInput('modelProfiles', MODEL_PROFILES);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'quota');
    fixture.detectChanges();
  });

  it('uses the model profile allowance for a third-party model', () => {
    const rows = root.querySelectorAll<HTMLElement>('.quota-row');

    expect(rows).toHaveLength(1);
    expect(root.textContent).toContain('GLM 5.2');
    expect(root.textContent).not.toContain('Personal Codex');
    expect(root.textContent).not.toContain('DeepSeek Chat');
  });

  it('shows unavailable Git changes as unknown instead of zero', () => {
    const changes = root.querySelectorAll<HTMLButtonElement>('.overview-stats .stat')[1];
    expect(changes.disabled).toBe(true);
    expect(changes.querySelector('b')?.textContent?.trim()).toBe('—');
  });

  it('omits the redundant workspace terminals section while still counting running Agents in overview', () => {
    fixture.componentRef.setInput('workspace', {
      id: 'workspace-1',
      name: 'Project',
      projectPath: 'D:/project',
      terminals: [
        TERMINAL,
        { ...TERMINAL, id: 'shell-1', name: 'Shell', agentType: 'shell', status: 'RUNNING' },
      ],
    });
    fixture.detectChanges();
    expect(root.querySelector('[data-section="agents"]')).toBeNull();
    const runningStat = root.querySelectorAll<HTMLElement>('.overview-stats .stat')[2];
    expect(runningStat.querySelector('b')?.textContent?.trim()).toBe('1');
  });

  it('uses only the selected login account allowance for an official model', async () => {
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      model: 'OpenAI Official',
      profileId: 'openai-profile',
    });
    fixture.detectChanges();
    await fixture.whenStable();

    const rows = root.querySelectorAll<HTMLElement>('.quota-row');
    const quotaText = [...rows].map((row) => row.textContent).join(' ');
    expect(rows).toHaveLength(1);
    expect(quotaText).toContain('Personal Codex');
    expect(quotaText).not.toContain('OpenAI Official');
    expect(quotaText).not.toContain('Work Codex');
  });

  it('toggles between all providers and the active terminal providers', () => {
    const toggle = root.querySelector<HTMLButtonElement>('.quota-scope-toggle');
    expect(toggle).toBeTruthy();

    toggle!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('.quota-row')).toHaveLength(5);
    expect(root.textContent).toContain('DeepSeek Chat');
    expect(toggle!.getAttribute('aria-pressed')).toBe('true');

    toggle!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('.quota-row')).toHaveLength(1);
    expect(root.textContent).not.toContain('DeepSeek Chat');
  });

  it('shows only the matching subscription for an explicit OpenCode provider', async () => {
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      agentType: 'opencode',
      model: 'openai/gpt-5.2-codex',
      profileId: undefined,
      accountProfileId: undefined,
    });
    fixture.componentRef.setInput('quotas', OPENCODE_QUOTAS);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelectorAll('.quota-row')).toHaveLength(1);
    expect(root.textContent).toContain('OpenCode · Codex');
    expect(root.textContent).not.toContain('OpenCode Go');
  });

  it('associates an explicit OpenCode Go model with only the Go subscription', async () => {
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      agentType: 'opencode',
      model: 'opencode-go/glm-5.2',
      profileId: undefined,
      accountProfileId: undefined,
    });
    fixture.componentRef.setInput('quotas', OPENCODE_QUOTAS);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelectorAll('.quota-row')).toHaveLength(1);
    expect(root.textContent).toContain('OpenCode Go');
    expect(root.textContent).not.toContain('OpenCode · Codex');
  });

  it('shows both OpenCode subscriptions for its default model and headlines the lowest remainder', async () => {
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      agentType: 'opencode',
      model: OPENCODE_DEFAULT_MODEL,
      profileId: undefined,
      accountProfileId: undefined,
    });
    fixture.componentRef.setInput('quotas', OPENCODE_QUOTAS);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelectorAll('.quota-row')).toHaveLength(2);
    expect(root.textContent).toContain('OpenCode · Codex');
    expect(root.textContent).toContain('OpenCode Go');
    expect(root.querySelector('.overview-stats .stat b')?.textContent?.trim()).toBe('40%');
  });

  it('shows Grok Build shared allowance for a Grok terminal', async () => {
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      agentType: 'grok',
      model: 'Grok Build',
      profileId: undefined,
      accountProfileId: undefined,
    });
    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'agent:grok',
        profileName: 'Grok Build',
        provider: 'Grok Build',
        official: false,
        checkedAt: Date.now(),
        entries: [{ label: '每周共享额度', unit: 'percent', percent: 35 }],
      },
      ...OPENCODE_QUOTAS,
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelectorAll('.quota-row')).toHaveLength(1);
    expect(root.textContent).toContain('Grok Build');
    expect(root.querySelector('.overview-stats .stat b')?.textContent?.trim()).toBe('65%');
  });

  it('shows the Claude status line notes in the interface language', async () => {
    const quota = {
      profileId: 'agent:claude-system',
      profileName: 'Claude',
      provider: 'Claude Code',
      official: true,
      checkedAt: Date.now(),
      entries: [],
      diagnostic:
        'No allowance reported yet. It appears after Claude Code answers in a Termexo terminal (Pro and Max plans).',
    };
    fixture.componentRef.setInput('activeTerminal', {
      ...TERMINAL,
      agentType: 'claude',
      profileId: undefined,
      accountProfileId: 'claude-system',
    });
    fixture.componentRef.setInput('quotas', [quota]);
    TestBed.inject(I18nService).setPreference('zh-CN');
    fixture.detectChanges();
    await fixture.whenStable();
    root.querySelector<HTMLButtonElement>('.quota-scope-toggle')!.click();
    fixture.detectChanges();

    expect(root.querySelector('.quota-unavailable')?.textContent).toContain('尚未收到额度信息');

    TestBed.inject(I18nService).setPreference('en');
    fixture.detectChanges();
    expect(root.querySelector('.quota-unavailable')?.textContent).toContain(
      'No allowance reported yet',
    );
  });

  it('shows live session code changes and opens the full Git view', () => {
    const repository: RepositoryOverview = {
      available: true,
      diagnostic: '',
      root: 'D:\\devlop\\Termexo',
      branch: 'feature/git-view',
      detached: false,
      baselineCaptured: true,
      historyRewritten: false,
      changes: [
        {
          path: 'src/app.ts',
          indexStatus: '',
          worktreeStatus: 'M',
          untracked: false,
          committed: false,
          preExisting: false,
        },
      ],
      commits: [],
      watched: false,
    };
    let requested = false;
    fixture.componentInstance.gitRequested.subscribe(() => (requested = true));
    fixture.componentRef.setInput('repository', repository);
    fixture.detectChanges();

    expect(root.querySelectorAll('.git-session-files > button')).toHaveLength(1);
    expect(root.querySelector('.git-session-files')?.textContent).toContain('src/app.ts');
    root.querySelector<HTMLButtonElement>('.git-session-summary')?.click();
    expect(requested).toBe(true);
  });

  it('names OpenCode in its thinking event', async () => {
    const terminal: TerminalSession = {
      ...TERMINAL,
      id: 'terminal-opencode',
      name: 'OpenCode',
      agentType: 'opencode',
    };
    const event: AgentEvent = {
      eventKey: 'event-opencode-thinking',
      agentType: 'opencode',
      terminalId: terminal.id,
      eventType: 'agent.thinking',
      detail: {},
      createdAt: Date.now(),
    };
    TestBed.inject(I18nService).setPreference('zh-CN');
    fixture.componentRef.setInput('activeTerminal', terminal);
    fixture.componentRef.setInput('events', [event]);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'activity');
    fixture.detectChanges();

    expect(root.querySelector('.event-row strong')?.textContent?.trim()).toBe('OpenCode 正在思考');
  });

  it('places the collapse button before the title and the floating HUD toggle after it', () => {
    const i18n = TestBed.inject(I18nService);
    i18n.setPreference('zh-CN');
    fixture.detectChanges();

    const header = root.querySelector<HTMLElement>('.inspector-heading')!;
    const children = Array.from(header.children);
    const titleIdx = children.findIndex((el) => el.tagName === 'STRONG');
    const toggleIdx = children.findIndex((el) => el.tagName === 'APP-FLOATING-WIDGET-TOGGLE');
    const collapseIdx = children.findIndex((el) => el.classList.contains('rail-collapse'));

    expect(collapseIdx).toBeGreaterThanOrEqual(0);
    expect(titleIdx).toBe(collapseIdx + 1);
    expect(toggleIdx).toBe(titleIdx + 1);
    expect(header.querySelector('.terminal-count')).toBeNull();

    const toggleBtn = header.querySelector<HTMLButtonElement>(
      '[data-testid="inspector-floating-widget-toggle"]',
    )!;
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn.getAttribute('role')).toBe('switch');
    expect(toggleBtn.getAttribute('data-tauri-drag-region')).toBe('false');
    expect(toggleBtn.getAttribute('aria-label')).toBe('桌面悬浮窗');
    expect(toggleBtn.textContent?.trim()).toBe('悬浮窗');

    i18n.setPreference('en');
    fixture.detectChanges();
    expect(toggleBtn.getAttribute('aria-label')).toBe('Floating HUD');
    expect(toggleBtn.textContent?.trim()).toBe('HUD');
  });
});

describe('InspectorPanelComponent allowance reset countdown', () => {
  let fixture: ComponentFixture<InspectorPanelComponent>;
  let root: HTMLElement;

  /** Renders the active terminal's allowance with a single window that resets after `minutes`. */
  async function renderReset(minutes: number): Promise<void> {
    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'glm-profile',
        profileName: 'GLM 5.2',
        provider: 'GLM',
        official: true,
        checkedAt: Date.now(),
        entries: [
          {
            label: '5-hour window',
            unit: 'percent',
            percent: 40,
            resetsAt: Date.now() + minutes * MINUTE_MS,
          },
        ],
      },
    ] satisfies ProviderQuota[]);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'quota');
    fixture.detectChanges();
  }

  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [InspectorPanelComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(InspectorPanelComponent);
    root = fixture.nativeElement as HTMLElement;
    TestBed.inject(I18nService).setPreference('en');
    fixture.componentRef.setInput('activeTerminal', TERMINAL);
    fixture.componentRef.setInput('modelProfiles', MODEL_PROFILES);
  });

  it('counts down to the minute below one hour', async () => {
    await renderReset(45);

    expect(root.querySelector('.quota-reset')?.textContent?.trim()).toBe('Resets in 45m');
  });

  it('keeps the minutes alongside the hours', async () => {
    await renderReset(3 * 60 + 25);

    expect(root.querySelector('.quota-reset')?.textContent?.trim()).toBe('Resets in 3h 25m');
  });

  it('keeps the minutes alongside days and hours', async () => {
    await renderReset(2 * 24 * 60 + 3 * 60 + 7);

    expect(root.querySelector('.quota-reset')?.textContent?.trim()).toBe('Resets in 2d 3h 7m');
  });

  it('reports a window whose reset moment has passed', async () => {
    await renderReset(-5);

    expect(root.querySelector('.quota-reset')?.textContent?.trim()).toBe('Reset due');
  });

  it('names the exact reset moment in the tooltip', async () => {
    await renderReset(90);

    const tooltip = root.querySelector('.quota-reset')?.getAttribute('title') ?? '';
    expect(tooltip).toMatch(/^Resets at \d{2}\/\d{2}\D+\d{2}:\d{2}$/);
  });

  it('renders stale quota dimmed with failure reason and never raises a threshold alert', async () => {
    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'glm-profile',
        profileName: 'GLM 5.2',
        provider: 'GLM',
        official: true,
        checkedAt: 1_700_000_060_000,
        lastSuccessAt: 1_700_000_000_000,
        status: 'stale',
        failure: 'timeout',
        diagnostic: 'request timed out',
        entries: [{ label: '5-hour window', unit: 'percent', percent: 95 }],
      },
    ] satisfies ProviderQuota[]);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'quota');
    fixture.detectChanges();

    const row = root.querySelector('.quota-row')!;
    expect(row.getAttribute('data-quota-state')).toBe('stale');
    expect(row.classList.contains('stale')).toBe(true);
    expect(row.querySelector('.quota-state-badge')?.textContent?.trim()).toBe('Stale');
    expect(row.querySelector('.quota-entry')?.classList.contains('alerting')).toBe(false);
    expect(row.querySelector('.quota-entry-amount b')?.textContent?.trim()).toBe('5%');
    expect(row.querySelector('.quota-stale-notice')?.textContent).toContain('Timed out');
    expect(root.querySelector('.stat-kpi.stale')?.textContent).toContain('Stale');
    expect(root.querySelector('.section-count.stale')?.textContent).toContain('Stale');
    expect(root.querySelector('.section-count.stale')?.getAttribute('title')).toContain('Timed out');
    expect(root.querySelector('.stat-kpi.alerting')).toBeNull();
  });

  it('renders unknown quota without percentages or empty progress bars', async () => {
    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'glm-profile',
        profileName: 'GLM 5.2',
        provider: 'GLM',
        official: true,
        checkedAt: 1_700_000_000_000,
        status: 'unknown',
        failure: 'unauthenticated',
        diagnostic: 'Missing API key',
        entries: [],
      },
    ] satisfies ProviderQuota[]);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'quota');
    fixture.detectChanges();

    const row = root.querySelector('.quota-row')!;
    expect(row.getAttribute('data-quota-state')).toBe('unknown');
    expect(row.querySelector('.quota-state-badge')?.textContent?.trim()).toBe('Unknown');
    expect(row.querySelector('.quota-meter')).toBeNull();
    expect(row.querySelector('.quota-entry')).toBeNull();
    expect(row.querySelector('.quota-unavailable')?.textContent).toContain('Missing API key');
    expect(root.querySelector('.stat-kpi b')?.textContent?.trim()).toBe('Unknown');
  });

  it('triggers alerting on fresh high-usage readings and highlights exhausted state', async () => {
    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'glm-profile',
        profileName: 'GLM 5.2',
        provider: 'GLM',
        official: true,
        checkedAt: 1_700_000_000_000,
        status: 'fresh',
        entries: [{ label: '5-hour window', unit: 'percent', percent: 92 }],
      },
    ] satisfies ProviderQuota[]);
    fixture.detectChanges();
    await fixture.whenStable();
    openSection(root, 'quota');
    fixture.detectChanges();

    expect(root.querySelector('.quota-entry')?.classList.contains('alerting')).toBe(true);
    expect(root.querySelector('.quota-state-badge')).toBeNull();

    fixture.componentRef.setInput('quotas', [
      {
        profileId: 'glm-profile',
        profileName: 'GLM 5.2',
        provider: 'GLM',
        official: true,
        checkedAt: 1_700_000_060_000,
        status: 'exhausted',
        entries: [{ label: '5-hour window', unit: 'tokens', total: 100, remaining: 0, percent: 100 }],
      },
    ] satisfies ProviderQuota[]);
    fixture.detectChanges();
    await fixture.whenStable();

    const exhaustedRow = root.querySelector('.quota-row')!;
    expect(exhaustedRow.classList.contains('exhausted')).toBe(true);
    expect(exhaustedRow.querySelector('.quota-state-badge')?.textContent?.trim()).toBe('Exhausted');
  });
});
