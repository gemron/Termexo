import { describe, expect, it } from 'vitest';

import type { AccountProfile, AgentEvent, ModelProfile, ProviderQuota } from './agent.models';
import {
  activeFloatingAgents,
  activeFloatingQuotaGroups,
  buildFloatingWidgetSnapshot,
  groupFloatingQuotas,
  MAX_TOKEN_HISTORY_POINTS,
  primaryQuotaForAgent,
  updateTokenHistoryMap,
  type LiveTokenTelemetry,
} from './floating-widget.models';
import { CLI_NATIVE_PROFILE_ID } from './launch-model-choice';
import type { Workspace } from './workspace.models';

function workspace(terminals: Workspace['terminals']): Workspace {
  return {
    id: 'ws-1',
    name: 'Termexo',
    projectPath: '/tmp/termexo',
    projectType: 'rust',
    activeBranch: 'main',
    favorite: false,
    lastOpenedAt: 1,
    layout: 'grid',
    terminals,
  };
}

describe('buildFloatingWidgetSnapshot', () => {
  it('excludes shell/STARTING terminals from activeCount, aggregates live tokens, and prioritizes running agents', () => {
    const ws = workspace([
      {
        id: 't-shell',
        name: 'PowerShell',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'shell',
        status: 'RUNNING',
        model: '',
        branch: 'main',
      },
      {
        id: 't-booting',
        name: 'Unmounted Pi',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'pi',
        status: 'STARTING',
        model: '',
        branch: 'main',
      },
      {
        id: 't-run',
        name: 'Claude Core',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'RUNNING',
        model: 'sonnet',
        branch: 'main',
      },
      {
        id: 't-wait',
        name: 'Codex Review',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'codex',
        status: 'WAITING_APPROVAL',
        model: 'gpt-5',
        branch: 'main',
      },
    ]);
    const events: AgentEvent[] = [
      {
        eventKey: 'e1',
        terminalId: 't-run',
        agentType: 'claude',
        eventType: 'tool.started',
        createdAt: 100,
        detail: { tool_name: 'cargo check' },
      },
    ];
    const quotas: ProviderQuota[] = [
      {
        profileId: 'p1',
        profileName: 'Claude Pro',
        provider: 'anthropic',
        official: true,
        checkedAt: 200,
        entries: [
          { label: '5 小时窗口', unit: 'percent', percent: 42 },
          { label: '每周额度', unit: 'percent', percent: 78 },
        ],
      },
    ];
    const telemetry: LiveTokenTelemetry = {
      updatedAt: 300,
      totalTokens: 15_400,
      totalTokensPerSec: 84.5,
      terminals: [
        {
          terminalId: 't-run',
          available: true,
          inputTokens: 12_000,
          outputTokens: 3_400,
          cachedTokens: 4_000,
          totalTokens: 15_400,
          tokensPerSec: 84.5,
          updatedAt: 300,
        },
      ],
    };

    const snap = buildFloatingWidgetSnapshot([ws], events, quotas, 'zh-CN', telemetry);

    expect(snap.totalAgents).toBe(3);
    expect(snap.activeCount).toBe(1);
    expect(snap.waitingCount).toBe(1);
    expect(snap.failedCount).toBe(0);
    expect(snap.mood).toBe('attention');
    expect(snap.totalTokens).toBe(15_400);
    expect(snap.tokensPerSec).toBe(84.5);
    expect(snap.tokenTelemetryAvailable).toBe(true);
    expect(snap.agents.map((a) => a.terminalId)).toEqual(['t-run', 't-wait', 't-booting']);
    expect(snap.agents[0].activityHint).toBe('cargo check');
    expect(snap.agents[0].totalTokens).toBe(15_400);
    expect(snap.quotas.map((q) => q.percent)).toEqual([78, 42]);
    expect(snap.notices).toHaveLength(1);
    expect(snap.notices[0]).toMatchObject({
      kind: 'terminal',
      tone: 'attention',
      terminalId: 't-wait',
      workspaceId: 'ws-1',
      terminalStatus: 'WAITING_APPROVAL',
    });
  });

  it('returns idle mood and 0 activeCount when agents are only STARTING or IDLE', () => {
    const ws = workspace([
      {
        id: 't1',
        name: 'Claude Idle',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'IDLE',
        model: 'sonnet',
        branch: 'main',
      },
      {
        id: 't2',
        name: 'Codex Booting',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'codex',
        status: 'STARTING',
        model: 'gpt-5',
        branch: 'main',
      },
    ]);
    const snap = buildFloatingWidgetSnapshot([ws], [], [], 'en');
    expect(snap.mood).toBe('idle');
    expect(snap.activeCount).toBe(0);
    expect(snap.tokensPerSec).toBe(0);
  });

  it('links active agents to their corresponding provider quotas and preserves more than 8 quota windows', () => {
    const modelProfiles: ModelProfile[] = [
      {
        id: 'deepseek-profile',
        name: 'DeepSeek API',
        provider: 'DeepSeek',
        isDefault: false,
        hasCredential: true,
        claudeEnabled: true,
        claudeModel: 'deepseek-v4',
        claudeBaseUrl: 'https://api.deepseek.com/anthropic',
        codexEnabled: false,
        codexModel: '',
      },
    ];
    const accountProfiles: AccountProfile[] = [
      {
        id: 'claude-system',
        name: 'Claude Pro',
        agentType: 'claude',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: '',
      },
      {
        id: 'codex-system',
        name: 'ChatGPT Plus',
        agentType: 'codex',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: '',
      },
    ];
    const ws = workspace([
      {
        id: 't-claude-active',
        name: 'Claude Core',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'RUNNING',
        model: 'claude-sonnet-4',
        branch: 'main',
        profileId: CLI_NATIVE_PROFILE_ID,
        accountProfileId: 'claude-system',
      },
      {
        id: 't-antigravity-active',
        name: 'Antigravity UI',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'antigravity',
        status: 'THINKING',
        model: 'gemini-3-pro',
        branch: 'main',
      },
      {
        id: 't-deepseek-idle',
        name: 'DeepSeek Idle',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'IDLE',
        model: 'deepseek-v4',
        branch: 'main',
        profileId: 'deepseek-profile',
        accountProfileId: 'claude-system',
      },
      {
        id: 't-codex-wait',
        name: 'Codex Approval',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'codex',
        status: 'WAITING_APPROVAL',
        model: 'gpt-5-codex',
        branch: 'main',
        profileId: CLI_NATIVE_PROFILE_ID,
      },
    ]);

    const quotas: ProviderQuota[] = [
      {
        profileId: 'agent:claude-system',
        profileName: 'Claude Pro',
        provider: 'Claude Code',
        official: true,
        checkedAt: 500,
        entries: [
          { label: '5 小时窗口', unit: 'percent', percent: 35 },
          { label: '每周额度', unit: 'percent', percent: 72 },
        ],
      },
      {
        profileId: 'agent:antigravity',
        profileName: 'Antigravity',
        provider: 'Antigravity',
        official: true,
        checkedAt: 500,
        entries: [
          { label: 'Gemini Models · 5h', unit: 'percent', percent: 15 },
          { label: 'Gemini Models · Weekly', unit: 'percent', percent: 25 },
          { label: 'Claude and GPT · 5h', unit: 'percent', percent: 10 },
          { label: 'Claude and GPT · Weekly', unit: 'percent', percent: 20 },
        ],
      },
      {
        profileId: 'deepseek-profile',
        profileName: 'DeepSeek API',
        provider: 'DeepSeek',
        official: true,
        checkedAt: 500,
        entries: [
          { label: '可用余额', unit: 'currency', currency: 'USD', used: 12, remaining: 28, percent: 30 },
        ],
      },
      {
        profileId: 'agent:codex-system',
        profileName: 'ChatGPT Plus',
        provider: 'Codex',
        official: true,
        checkedAt: 500,
        entries: [],
        diagnostic: '余量接口返回 429',
      },
      {
        profileId: 'unused-provider',
        profileName: 'Unused Provider',
        provider: 'GLM',
        official: true,
        checkedAt: 500,
        entries: [
          { label: 'w1', unit: 'percent', percent: 95 },
          { label: 'w2', unit: 'percent', percent: 94 },
          { label: 'w3', unit: 'percent', percent: 93 },
          { label: 'w4', unit: 'percent', percent: 92 },
        ],
      },
      {
        profileId: 'unreferenced-diag',
        profileName: 'Custom Endpoint',
        provider: 'Custom',
        official: false,
        checkedAt: 500,
        entries: [],
        diagnostic: '该供应商未提供余量查询接口',
      },
    ];

    const snap = buildFloatingWidgetSnapshot(
      [ws],
      [],
      quotas,
      'zh-CN',
      null,
      [],
      modelProfiles,
      accountProfiles,
    );

    // All 11 quota windows survive instead of truncating at 8.
    expect(snap.quotas).toHaveLength(11);
    // Only the referenced unavailable provider carries a diagnostic; unrelated profiles are omitted.
    expect(snap.quotaDiagnostics?.map((d) => d.profileId)).toEqual(['agent:codex-system']);

    const live = activeFloatingAgents(snap);
    expect(live.map((a) => a.terminalId)).toEqual([
      't-antigravity-active',
      't-claude-active',
      't-codex-wait',
    ]);

    const allGroups = groupFloatingQuotas(snap);
    expect(allGroups.map((g) => g.profileId)).toEqual([
      'agent:antigravity',
      'agent:claude-system',
      'agent:codex-system',
      'unused-provider',
      'deepseek-profile',
    ]);

    const activeView = activeFloatingQuotaGroups(snap, allGroups);
    expect(activeView.matchedToActive).toBe(true);
    expect(activeView.groups.map((g) => g.profileId)).toEqual([
      'agent:antigravity',
      'agent:claude-system',
      'agent:codex-system',
    ]);

    const groupsById = new Map(allGroups.map((g) => [g.profileId, g]));
    const claudeAgent = snap.agents.find((a) => a.terminalId === 't-claude-active')!;
    expect(primaryQuotaForAgent(claudeAgent, groupsById)?.label).toBe('每周额度');
  });

  it('falls back to configured provider quotas in active view when all agents are idle', () => {
    const ws = workspace([
      {
        id: 't-idle',
        name: 'Claude Idle',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'IDLE',
        model: 'claude-sonnet-4',
        branch: 'main',
        profileId: CLI_NATIVE_PROFILE_ID,
        accountProfileId: 'claude-system',
      },
    ]);
    const quotas: ProviderQuota[] = [
      {
        profileId: 'agent:claude-system',
        profileName: 'Claude Pro',
        provider: 'Claude Code',
        official: true,
        checkedAt: 500,
        entries: [{ label: '5 小时窗口', unit: 'percent', percent: 40 }],
      },
      {
        profileId: 'other-provider',
        profileName: 'DeepSeek API',
        provider: 'DeepSeek',
        official: true,
        checkedAt: 500,
        entries: [{ label: '可用余额', unit: 'currency', currency: 'USD', remaining: 18 }],
      },
    ];

    const snap = buildFloatingWidgetSnapshot([ws], [], quotas, 'zh-CN');
    const activeView = activeFloatingQuotaGroups(snap);
    expect(activeView.matchedToActive).toBe(false);
    expect(activeView.groups.map((g) => g.profileId)).toEqual(['agent:claude-system']);
  });

  it('tracks bounded per-terminal burn-rate history, prunes closed terminals, and avoids idle churn', () => {
    const sample = (terminals: LiveTokenTelemetry['terminals']): LiveTokenTelemetry => ({
      updatedAt: 1000,
      totalTokens: 0,
      totalTokensPerSec: 0,
      terminals,
    });
    const entry = (terminalId: string, tokensPerSec: number, available = true) => ({
      terminalId,
      available,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 1000,
      tokensPerSec,
      updatedAt: 1000,
    });

    // Idle terminal starts at [0, 0] and stays [0, 0] across repeated zero ticks.
    let history = updateTokenHistoryMap(new Map(), sample([entry('t-idle', 0), entry('t-live', 42.3)]));
    expect(history.get('t-idle')).toEqual([0, 0]);
    expect(history.get('t-live')).toEqual([0, 42.3]);

    history = updateTokenHistoryMap(history, sample([entry('t-idle', 0), entry('t-live', 88.6)]));
    expect(history.get('t-idle')).toEqual([0, 0]);
    expect(history.get('t-live')).toEqual([0, 42.3, 88.6]);

    // Caps length to MAX_TOKEN_HISTORY_POINTS and prunes closed terminals.
    for (let i = 0; i < MAX_TOKEN_HISTORY_POINTS + 5; i += 1) {
      history = updateTokenHistoryMap(history, sample([entry('t-live', i + 1)]), new Set(['t-live']));
    }
    expect(history.has('t-idle')).toBe(false);
    expect(history.get('t-live')).toHaveLength(MAX_TOKEN_HISTORY_POINTS);
    expect(history.get('t-live')!.at(-1)).toBe(MAX_TOKEN_HISTORY_POINTS + 5);
  });

  it('preserves stale readings and unknown failures separately in floating quota groups', () => {
    const ws = workspace([
      {
        id: 't-claude',
        name: 'Claude',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'RUNNING',
        model: 'claude-sonnet-4',
        branch: 'main',
        profileId: CLI_NATIVE_PROFILE_ID,
        accountProfileId: 'claude-sys',
      },
      {
        id: 't-glm',
        name: 'GLM',
        workingDirectory: '/tmp',
        shell: 'pwsh',
        agentType: 'claude',
        status: 'RUNNING',
        model: 'glm-5',
        branch: 'main',
        profileId: 'glm-1',
      },
    ]);
    const quotas: ProviderQuota[] = [
      {
        profileId: 'agent:claude-sys',
        profileName: 'Claude Pro',
        provider: 'Claude Code',
        official: false,
        checkedAt: 2_000,
        lastSuccessAt: 1_000,
        status: 'stale',
        failure: 'rate_limited',
        diagnostic: '429 Too Many Requests',
        entries: [{ label: '5 小时窗口', unit: 'percent', percent: 88 }],
      },
      {
        profileId: 'glm-1',
        profileName: 'GLM',
        provider: 'GLM',
        official: false,
        checkedAt: 2_000,
        status: 'unknown',
        failure: 'timeout',
        diagnostic: 'request timed out',
        entries: [],
      },
    ];

    const snap = buildFloatingWidgetSnapshot([ws], [], quotas, 'zh-CN');
    const groups = groupFloatingQuotas(snap);
    const claude = groups.find((g) => g.profileId === 'agent:claude-sys')!;
    const glm = groups.find((g) => g.profileId === 'glm-1')!;

    expect(claude.status).toBe('stale');
    expect(claude.failure).toBe('rate_limited');
    expect(claude.lastSuccessAt).toBe(1_000);
    expect(claude.entries).toHaveLength(1);
    expect(claude.entries[0].percent).toBe(88);

    expect(glm.status).toBe('unknown');
    expect(glm.failure).toBe('timeout');
    expect(glm.entries).toEqual([]);
    expect(glm.diagnostic).toBe('request timed out');
  });
});
