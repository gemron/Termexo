import type { AgentEvent, ProviderQuota, QuotaUnit } from './agent.models';
import {
  collectGlobalTerminalNotices,
  globalNoticeKey,
  type GlobalTerminalNoticeStatus,
} from './terminal-notifications';
import type { AgentType, TerminalStatus, Workspace } from './workspace.models';

export interface FloatingWidgetSettings {
  enabled: boolean;
  x?: number | null;
  y?: number | null;
}

export interface TerminalTokenUsage {
  terminalId: string;
  available: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  tokensPerSec: number;
  contextUsedPercent?: number | null;
  updatedAt: number;
}

export interface LiveTokenTelemetry {
  updatedAt: number;
  totalTokens: number;
  totalTokensPerSec: number;
  terminals: TerminalTokenUsage[];
}

export interface FloatingAgentItem {
  terminalId: string;
  workspaceId: string;
  workspaceName: string;
  name: string;
  agentType: AgentType;
  status: TerminalStatus;
  model: string;
  branch: string;
  activityHint?: string;
  totalTokens?: number;
  tokensPerSec?: number;
  contextUsedPercent?: number | null;
}

export interface FloatingQuotaItem {
  id: string;
  profileId: string;
  profileName: string;
  provider: string;
  label: string;
  unit: QuotaUnit;
  currency?: string;
  total?: number;
  used?: number;
  remaining?: number;
  /** Consumed share, 0–100. */
  percent?: number;
  resetsAt?: number;
  official: boolean;
  checkedAt: number;
}

export type HeliFlightMood = 'idle' | 'active' | 'attention' | 'danger';

export type FloatingNoticeKind = 'terminal' | 'toast' | 'update';
export type FloatingNoticeTone = 'attention' | 'danger' | 'success' | 'info';
export type FloatingNoticeAction = 'updates' | 'settings-models' | 'settings';

export interface FloatingNoticeItem {
  id: string;
  kind: FloatingNoticeKind;
  tone: FloatingNoticeTone;
  title: string;
  detail?: string;
  workspaceId?: string;
  workspaceName?: string;
  terminalId?: string;
  terminalName?: string;
  terminalStatus?: GlobalTerminalNoticeStatus;
  action?: FloatingNoticeAction;
  createdAt: number;
}

export interface FloatingWidgetSnapshot {
  updatedAt: number;
  language: string;
  mood: HeliFlightMood;
  activeCount: number;
  waitingCount: number;
  failedCount: number;
  totalAgents: number;
  totalTokens: number;
  tokensPerSec: number;
  tokenTelemetryAvailable: boolean;
  agents: FloatingAgentItem[];
  quotas: FloatingQuotaItem[];
  notices: FloatingNoticeItem[];
}

/**
 * Only genuinely executing AI turns count as active flight workload.
 * `STARTING` (which also applies to unmounted restored workspaces) is deliberately excluded so
 * idle or booting terminals never spin the helicopter rotor or inflate active counts.
 */
const ACTIVE_STATUSES: ReadonlySet<TerminalStatus> = new Set(['RUNNING', 'THINKING']);
const ATTENTION_STATUSES: ReadonlySet<TerminalStatus> = new Set([
  'WAITING_INPUT',
  'WAITING_APPROVAL',
]);
const DANGER_STATUSES: ReadonlySet<TerminalStatus> = new Set(['FAILED', 'RATE_LIMITED']);

const STATUS_PRIORITY: Record<TerminalStatus, number> = {
  THINKING: 0,
  RUNNING: 1,
  WAITING_APPROVAL: 2,
  WAITING_INPUT: 3,
  FAILED: 4,
  RATE_LIMITED: 5,
  COMPLETED: 6,
  STARTING: 7,
  IDLE: 8,
  STOPPED: 9,
  DISCONNECTED: 10,
};

function latestHintForTerminal(events: readonly AgentEvent[], terminalId: string): string | undefined {
  for (const event of events) {
    if (event.terminalId !== terminalId) continue;
    const detail = event.detail ?? {};
    const candidate =
      detail['tool_name'] ??
      detail['message'] ??
      detail['notification_type'] ??
      detail['error_details'] ??
      detail['error'];
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().slice(0, 48);
    }
  }
  return undefined;
}

function noticeToneForTerminalStatus(status: GlobalTerminalNoticeStatus): FloatingNoticeTone {
  switch (status) {
    case 'WAITING_APPROVAL':
    case 'WAITING_INPUT':
      return 'attention';
    case 'FAILED':
    case 'RATE_LIMITED':
      return 'danger';
    case 'COMPLETED':
      return 'success';
  }
}

/**
 * Projects live workspace terminals, hook events, provider quotas, real-time token telemetry,
 * and all terminal/system notifications into a compact serializable snapshot for the 3D HUD.
 */
export function buildFloatingWidgetSnapshot(
  workspaces: readonly Workspace[],
  events: readonly AgentEvent[],
  quotas: readonly ProviderQuota[],
  language: string,
  tokenTelemetry?: LiveTokenTelemetry | null,
  extraNotices: readonly FloatingNoticeItem[] = [],
): FloatingWidgetSnapshot {
  const tokenMap = new Map<string, TerminalTokenUsage>();
  if (tokenTelemetry) {
    for (const item of tokenTelemetry.terminals) {
      if (item.available) {
        tokenMap.set(item.terminalId, item);
      }
    }
  }

  const agents: FloatingAgentItem[] = [];
  let activeCount = 0;
  let waitingCount = 0;
  let failedCount = 0;
  let totalTokens = 0;
  let tokensPerSec = 0;
  let tokenTelemetryAvailable = false;

  for (const workspace of workspaces) {
    for (const terminal of workspace.terminals) {
      if (terminal.agentType === 'shell' || terminal.commonActionId) continue;
      if (ACTIVE_STATUSES.has(terminal.status)) activeCount += 1;
      if (ATTENTION_STATUSES.has(terminal.status)) waitingCount += 1;
      if (DANGER_STATUSES.has(terminal.status)) failedCount += 1;

      const usage = tokenMap.get(terminal.id);
      if (usage) {
        tokenTelemetryAvailable = true;
        totalTokens += usage.totalTokens;
        tokensPerSec += usage.tokensPerSec;
      }

      agents.push({
        terminalId: terminal.id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        name: terminal.name,
        agentType: terminal.agentType,
        status: terminal.status,
        model: terminal.model,
        branch: terminal.branch,
        activityHint: latestHintForTerminal(events, terminal.id),
        totalTokens: usage?.totalTokens,
        tokensPerSec: usage?.tokensPerSec,
        contextUsedPercent: usage?.contextUsedPercent,
      });
    }
  }

  agents.sort((left, right) => {
    const rank = STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status];
    return rank !== 0 ? rank : left.name.localeCompare(right.name);
  });

  const quotaItems: FloatingQuotaItem[] = [];
  for (const quota of quotas) {
    for (const entry of quota.entries) {
      quotaItems.push({
        id: `${quota.profileId}:${entry.label}`,
        profileId: quota.profileId,
        profileName: quota.profileName,
        provider: quota.provider,
        label: entry.label,
        unit: entry.unit,
        currency: entry.currency,
        total: entry.total,
        used: entry.used,
        remaining: entry.remaining,
        percent: entry.percent,
        resetsAt: entry.resetsAt,
        official: quota.official,
        checkedAt: quota.checkedAt,
      });
    }
  }

  quotaItems.sort((left, right) => (right.percent ?? -1) - (left.percent ?? -1));

  const mood: HeliFlightMood =
    failedCount > 0
      ? 'danger'
      : waitingCount > 0
        ? 'attention'
        : activeCount > 0 || tokensPerSec >= 1
          ? 'active'
          : 'idle';

  const terminalNotices: FloatingNoticeItem[] = collectGlobalTerminalNotices(workspaces).map(
    (notice) => ({
      id: `terminal:${globalNoticeKey(notice)}`,
      kind: 'terminal',
      tone: noticeToneForTerminalStatus(notice.status),
      title: notice.terminalName,
      detail: latestHintForTerminal(events, notice.terminalId) ?? notice.workspaceName,
      workspaceId: notice.workspaceId,
      workspaceName: notice.workspaceName,
      terminalId: notice.terminalId,
      terminalName: notice.terminalName,
      terminalStatus: notice.status,
      createdAt: Date.now(),
    }),
  );

  // Deduplicate by id, keeping actionable terminal notices first followed by newest system toasts.
  const seenNoticeIds = new Set<string>();
  const notices: FloatingNoticeItem[] = [];
  for (const item of [...terminalNotices, ...extraNotices]) {
    if (seenNoticeIds.has(item.id)) continue;
    seenNoticeIds.add(item.id);
    notices.push(item);
    if (notices.length >= 16) break;
  }

  return {
    updatedAt: Date.now(),
    language,
    mood,
    activeCount,
    waitingCount,
    failedCount,
    totalAgents: agents.length,
    totalTokens,
    tokensPerSec: Math.round(tokensPerSec * 10) / 10,
    tokenTelemetryAvailable,
    agents: agents.slice(0, 12),
    quotas: quotaItems.slice(0, 8),
    notices,
  };
}

/** Realistic sample telemetry used ONLY when previewing `?window=floating-widget` in a browser without Tauri. */
export function createPreviewFloatingSnapshot(
  language: string,
  idle = false,
): FloatingWidgetSnapshot {
  const now = Date.now();
  if (idle) {
    return {
      updatedAt: now,
      language,
      mood: 'idle',
      activeCount: 0,
      waitingCount: 0,
      failedCount: 0,
      totalAgents: 2,
      totalTokens: 142_800,
      tokensPerSec: 0,
      tokenTelemetryAvailable: true,
      agents: [
        {
          terminalId: 'preview-idle-1',
          workspaceId: 'ws-termexo',
          workspaceName: 'Termexo',
          name: 'Claude Core',
          agentType: 'claude',
          status: 'IDLE',
          model: 'claude-sonnet-4',
          branch: 'main',
          totalTokens: 96_400,
          tokensPerSec: 0,
        },
        {
          terminalId: 'preview-idle-2',
          workspaceId: 'ws-termexo',
          workspaceName: 'Termexo',
          name: 'Antigravity UI',
          agentType: 'antigravity',
          status: 'COMPLETED',
          model: 'gemini-3-pro',
          branch: 'main',
          totalTokens: 46_400,
          tokensPerSec: 0,
        },
      ],
      quotas: [
        {
          id: 'claude:5h',
          profileId: 'claude',
          profileName: 'Claude Pro',
          provider: 'anthropic',
          label: '5 小时窗口',
          unit: 'percent',
          percent: 38,
          resetsAt: now + 3 * 3600_000 + 18 * 60_000,
          official: true,
          checkedAt: now,
        },
      ],
      notices: [
        {
          id: 'terminal:preview-idle-2:COMPLETED',
          kind: 'terminal',
          tone: 'success',
          title: 'Antigravity UI',
          detail: 'Termexo',
          workspaceId: 'ws-termexo',
          workspaceName: 'Termexo',
          terminalId: 'preview-idle-2',
          terminalName: 'Antigravity UI',
          terminalStatus: 'COMPLETED',
          createdAt: now - 30_000,
        },
      ],
    };
  }
  return {
    updatedAt: now,
    language,
    mood: 'attention',
    activeCount: 2,
    waitingCount: 1,
    failedCount: 0,
    totalAgents: 4,
    totalTokens: 214_600,
    tokensPerSec: 168.4,
    tokenTelemetryAvailable: true,
    agents: [
      {
        terminalId: 'preview-1',
        workspaceId: 'ws-termexo',
        workspaceName: 'Termexo',
        name: 'Claude Core',
        agentType: 'claude',
        status: 'RUNNING',
        model: 'claude-sonnet-4',
        branch: 'main',
        activityHint: 'Edit src/token_usage.rs',
        totalTokens: 98_420,
        tokensPerSec: 94.2,
      },
      {
        terminalId: 'preview-2',
        workspaceId: 'ws-termexo',
        workspaceName: 'Termexo',
        name: 'Antigravity UI',
        agentType: 'antigravity',
        status: 'THINKING',
        model: 'gemini-3-pro',
        branch: 'main',
        activityHint: '3D spring rotor physics',
        totalTokens: 64_180,
        tokensPerSec: 74.2,
        contextUsedPercent: 27.9,
      },
      {
        terminalId: 'preview-3',
        workspaceId: 'ws-relay',
        workspaceName: 'Relay',
        name: 'Codex Tests',
        agentType: 'codex',
        status: 'WAITING_APPROVAL',
        model: 'gpt-5-codex',
        branch: 'feat/hud',
        activityHint: 'Run cargo test',
        totalTokens: 32_500,
        tokensPerSec: 0,
      },
      {
        terminalId: 'preview-4',
        workspaceId: 'ws-docs',
        workspaceName: 'Website',
        name: 'OpenCode Audit',
        agentType: 'opencode',
        status: 'COMPLETED',
        model: 'deepseek-r1',
        branch: 'main',
        totalTokens: 19_500,
        tokensPerSec: 0,
      },
    ],
    quotas: [
      {
        id: 'claude:5h',
        profileId: 'claude',
        profileName: 'Claude Pro',
        provider: 'anthropic',
        label: '5 小时窗口',
        unit: 'percent',
        percent: 38,
        resetsAt: now + 3 * 3600_000 + 18 * 60_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'codex:weekly',
        profileId: 'codex',
        profileName: 'ChatGPT Plus',
        provider: 'openai',
        label: '每周额度',
        unit: 'percent',
        percent: 64,
        resetsAt: now + 2 * 86_400_000 + 5 * 3600_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'deepseek:balance',
        profileId: 'deepseek',
        profileName: 'DeepSeek API',
        provider: 'deepseek',
        label: '可用余额',
        unit: 'currency',
        currency: 'USD',
        used: 12.4,
        remaining: 27.6,
        total: 40,
        percent: 31,
        official: true,
        checkedAt: now,
      },
    ],
    notices: [
      {
        id: 'terminal:preview-3:WAITING_APPROVAL',
        kind: 'terminal',
        tone: 'attention',
        title: 'Codex Tests',
        detail: 'Run cargo test',
        workspaceId: 'ws-relay',
        workspaceName: 'Relay',
        terminalId: 'preview-3',
        terminalName: 'Codex Tests',
        terminalStatus: 'WAITING_APPROVAL',
        createdAt: now - 8_000,
      },
      {
        id: 'terminal:preview-4:COMPLETED',
        kind: 'terminal',
        tone: 'success',
        title: 'OpenCode Audit',
        detail: 'Website',
        workspaceId: 'ws-docs',
        workspaceName: 'Website',
        terminalId: 'preview-4',
        terminalName: 'OpenCode Audit',
        terminalStatus: 'COMPLETED',
        createdAt: now - 45_000,
      },
      {
        id: 'toast:quota-demo',
        kind: 'toast',
        tone: 'attention',
        title: 'ChatGPT Plus · 每周额度已消耗 64%',
        action: 'settings-models',
        createdAt: now - 90_000,
      },
    ],
  };
}
