import { describe, expect, it } from 'vitest';

import type { AgentEvent, ProviderQuota } from './agent.models';
import {
  buildFloatingWidgetSnapshot,
  type LiveTokenTelemetry,
} from './floating-widget.models';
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
});
