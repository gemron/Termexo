import type {
  AccountProfile,
  AgentEvent,
  ModelProfile,
  ProviderQuota,
  QuotaFailure,
  QuotaStatus,
  QuotaUnit,
} from './agent.models';
import { quotaReading } from './quota-status';
import {
  collectGlobalTerminalNotices,
  globalNoticeKey,
  type GlobalTerminalNotice,
  type GlobalTerminalNoticeStatus,
} from './terminal-notifications';
import { resolveTerminalQuotaIds } from './terminal-quota';
import type { AgentType, TerminalStatus, Workspace } from './workspace.models';

export type FloatingDockEdge = 'left' | 'right';
export type FloatingDisplayMode = 'compact' | 'expanded' | 'docked';

export interface FloatingWidgetModePayload {
  mode: FloatingDisplayMode;
  dockEdge?: FloatingDockEdge | null;
}

export interface FloatingWidgetSettings {
  enabled: boolean;
  x?: number | null;
  y?: number | null;
  dockEdge?: FloatingDockEdge | null;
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
  /** Rolling per-sample burn-rate history (`tokens/sec`, oldest → newest) for the mini sparkline. */
  tokenHistory?: number[];
  /** `ProviderQuota.profileId` values this terminal consumes. */
  quotaProfileIds?: string[];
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
  status?: QuotaStatus;
  failure?: QuotaFailure;
  lastSuccessAt?: number;
  diagnostic?: string;
}

/** Diagnostic for an active agent's provider whose quota could not be read. */
export interface FloatingQuotaDiagnostic {
  profileId: string;
  profileName: string;
  provider: string;
  diagnostic: string;
  status?: QuotaStatus;
  failure?: QuotaFailure;
}

/** Provider-level quota card grouping all allowance windows for one profile/account. */
export interface FloatingQuotaGroup {
  profileId: string;
  profileName: string;
  provider: string;
  official: boolean;
  checkedAt: number;
  entries: FloatingQuotaItem[];
  diagnostic?: string;
  status?: QuotaStatus;
  failure?: QuotaFailure;
  lastSuccessAt?: number;
  /** Highest consumed percent among entries in this group, if available. */
  peakPercent?: number;
  /** Live agents currently consuming this provider profile. */
  activeAgents: FloatingAgentItem[];
  /** All agents (active or inactive) linked to this provider profile. */
  linkedAgents: FloatingAgentItem[];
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
  quotaDiagnostics?: FloatingQuotaDiagnostic[];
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

/** Statuses that belong in the expanded HUD's live "Active" focus view and drone satellites. */
export const LIVE_AGENT_STATUSES: ReadonlySet<TerminalStatus> = new Set([
  'RUNNING',
  'THINKING',
  'WAITING_APPROVAL',
  'WAITING_INPUT',
  'FAILED',
  'RATE_LIMITED',
]);

export function isLiveAgentStatus(status: TerminalStatus): boolean {
  return LIVE_AGENT_STATUSES.has(status);
}

const MAX_FLOATING_AGENTS = 40;
const MAX_FLOATING_QUOTA_ITEMS = 64;
const MAX_FLOATING_NOTICES = 16;
const MAX_ACTIVITY_HINT_LENGTH = 48;
export const MAX_TOKEN_HISTORY_POINTS = 20;

const IDLE_HISTORY_BASELINE: readonly number[] = [0, 0];

function roundBurnRate(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 10) / 10;
}

/**
 * Appends a fresh telemetry tick into each terminal's bounded burn-rate ring buffer.
 *
 * Prunes closed terminals so memory stays bounded, and collapses stationary all-zero histories
 * to `[0, 0]` so idle terminals render a quiet baseline without churning snapshot IPC updates.
 */
export function updateTokenHistoryMap(
  previous: ReadonlyMap<string, readonly number[]>,
  telemetry: LiveTokenTelemetry | null | undefined,
  openTerminalIds?: ReadonlySet<string>,
): Map<string, number[]> {
  const next = new Map<string, number[]>();
  const keepIds =
    openTerminalIds ?? new Set((telemetry?.terminals ?? []).map((item) => item.terminalId));

  for (const [terminalId, samples] of previous.entries()) {
    if (keepIds.has(terminalId) && samples.length > 0) {
      next.set(terminalId, [...samples]);
    }
  }

  if (!telemetry) {
    return next;
  }

  for (const item of telemetry.terminals) {
    if (!item.available) continue;
    const sample = roundBurnRate(item.tokensPerSec);
    const existing = next.get(item.terminalId);

    if (!existing || existing.length === 0) {
      next.set(item.terminalId, sample > 0 ? [0, sample] : [...IDLE_HISTORY_BASELINE]);
      continue;
    }

    const wasAllZero = existing.every((point) => point === 0);
    if (wasAllZero && sample === 0) {
      next.set(item.terminalId, [...IDLE_HISTORY_BASELINE]);
      continue;
    }

    const updated = [...existing, sample].slice(-MAX_TOKEN_HISTORY_POINTS);
    const isNowAllZero = updated.every((point) => point === 0);
    next.set(item.terminalId, isNowAllZero ? [...IDLE_HISTORY_BASELINE] : updated);
  }

  return next;
}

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
      return candidate.trim().slice(0, MAX_ACTIVITY_HINT_LENGTH);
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
  modelProfiles: readonly ModelProfile[] = [],
  accountProfiles: readonly AccountProfile[] = [],
  tokenHistory?: ReadonlyMap<string, readonly number[]>,
  terminalAlerts: readonly GlobalTerminalNotice[] = collectGlobalTerminalNotices(workspaces),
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
  const referencedProfileIds = new Set<string>();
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

      const quotaProfileIds = resolveTerminalQuotaIds(terminal, modelProfiles, accountProfiles);
      for (const profileId of quotaProfileIds) {
        referencedProfileIds.add(profileId);
      }

      const recordedHistory = tokenHistory?.get(terminal.id);
      const historySamples =
        recordedHistory && recordedHistory.length >= 2
          ? [...recordedHistory]
          : usage
            ? [0, roundBurnRate(usage.tokensPerSec)]
            : undefined;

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
        tokenHistory: historySamples,
        quotaProfileIds: quotaProfileIds.length > 0 ? quotaProfileIds : undefined,
      });
    }
  }

  agents.sort((left, right) => {
    const rank = STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status];
    return rank !== 0 ? rank : left.name.localeCompare(right.name);
  });

  const quotaItems: FloatingQuotaItem[] = [];
  const quotaDiagnostics: FloatingQuotaDiagnostic[] = [];
  for (const quota of quotas) {
    const reading = quotaReading(quota);
    if (reading.state === 'unknown' || quota.entries.length === 0) {
      if ((quota.diagnostic || reading.failure) && referencedProfileIds.has(quota.profileId)) {
        quotaDiagnostics.push({
          profileId: quota.profileId,
          profileName: quota.profileName,
          provider: quota.provider,
          diagnostic: quota.diagnostic ?? '',
          status: reading.state,
          failure: reading.failure,
        });
      }
      continue;
    }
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
        status: reading.state,
        failure: reading.failure,
        lastSuccessAt: reading.lastSuccessAt,
        diagnostic: quota.diagnostic,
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

  const terminalNotices: FloatingNoticeItem[] = terminalAlerts.map(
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
    if (notices.length >= MAX_FLOATING_NOTICES) break;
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
    agents: agents.slice(0, MAX_FLOATING_AGENTS),
    quotas: quotaItems.slice(0, MAX_FLOATING_QUOTA_ITEMS),
    quotaDiagnostics: quotaDiagnostics.length > 0 ? quotaDiagnostics : undefined,
    notices,
  };
}

/** Returns only live (executing, waiting, failed, or rate-limited) agents from a snapshot. */
export function activeFloatingAgents(snapshot: FloatingWidgetSnapshot): FloatingAgentItem[] {
  return snapshot.agents.filter((agent) => isLiveAgentStatus(agent.status));
}

/**
 * Groups flattened quota entries by `profileId` and binds each provider card to the agents
 * consuming it, sorting actively consumed providers first.
 */
export function groupFloatingQuotas(snapshot: FloatingWidgetSnapshot): FloatingQuotaGroup[] {
  const activeByProfile = new Map<string, FloatingAgentItem[]>();
  const linkedByProfile = new Map<string, FloatingAgentItem[]>();
  const activePriorityByProfile = new Map<string, number>();

  snapshot.agents.forEach((agent, index) => {
    const profileIds = agent.quotaProfileIds;
    if (!profileIds?.length) return;
    const live = isLiveAgentStatus(agent.status);
    for (const profileId of profileIds) {
      const linked = linkedByProfile.get(profileId) ?? [];
      linked.push(agent);
      linkedByProfile.set(profileId, linked);
      if (live) {
        const active = activeByProfile.get(profileId) ?? [];
        active.push(agent);
        activeByProfile.set(profileId, active);
        if (!activePriorityByProfile.has(profileId)) {
          activePriorityByProfile.set(profileId, index);
        }
      }
    }
  });

  const groupMap = new Map<string, FloatingQuotaGroup>();
  for (const item of snapshot.quotas) {
    let group = groupMap.get(item.profileId);
    if (!group) {
      group = {
        profileId: item.profileId,
        profileName: item.profileName,
        provider: item.provider,
        official: item.official,
        checkedAt: item.checkedAt,
        entries: [],
        diagnostic: item.diagnostic,
        status: item.status ?? 'fresh',
        failure: item.failure,
        lastSuccessAt: item.lastSuccessAt,
        peakPercent: undefined,
        activeAgents: activeByProfile.get(item.profileId) ?? [],
        linkedAgents: linkedByProfile.get(item.profileId) ?? [],
      };
      groupMap.set(item.profileId, group);
    }
    group.entries.push(item);
    if (
      item.percent !== undefined &&
      (group.peakPercent === undefined || item.percent > group.peakPercent)
    ) {
      group.peakPercent = item.percent;
    }
  }

  for (const diag of snapshot.quotaDiagnostics ?? []) {
    if (groupMap.has(diag.profileId)) continue;
    const activeAgents = activeByProfile.get(diag.profileId) ?? [];
    if (activeAgents.length === 0) continue;
    groupMap.set(diag.profileId, {
      profileId: diag.profileId,
      profileName: diag.profileName,
      provider: diag.provider,
      official: false,
      checkedAt: snapshot.updatedAt,
      entries: [],
      diagnostic: diag.diagnostic,
      status: diag.status ?? 'unknown',
      failure: diag.failure,
      activeAgents,
      linkedAgents: linkedByProfile.get(diag.profileId) ?? [],
    });
  }

  return [...groupMap.values()].sort((left, right) => {
    const leftActive = left.activeAgents.length > 0;
    const rightActive = right.activeAgents.length > 0;
    if (leftActive !== rightActive) {
      return leftActive ? -1 : 1;
    }
    if (leftActive && rightActive) {
      const leftOrder = activePriorityByProfile.get(left.profileId) ?? Number.MAX_SAFE_INTEGER;
      const rightOrder = activePriorityByProfile.get(right.profileId) ?? Number.MAX_SAFE_INTEGER;
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
    }
    const percentDiff = (right.peakPercent ?? -1) - (left.peakPercent ?? -1);
    return percentDiff !== 0 ? percentDiff : left.profileName.localeCompare(right.profileName);
  });
}

/**
 * Selects the provider quota groups to display in the expanded HUD's default "Active" tab.
 *
 * When live agents exist, only providers consumed by those active agents are returned so active
 * work and its matching remaining allowances stay paired together. When idle, falls back to
 * providers referenced by open agents (or all reported providers) so the HUD stays informative.
 */
export function activeFloatingQuotaGroups(
  snapshot: FloatingWidgetSnapshot,
  allGroups: readonly FloatingQuotaGroup[] = groupFloatingQuotas(snapshot),
): { groups: FloatingQuotaGroup[]; matchedToActive: boolean } {
  const hasActiveAgents = activeFloatingAgents(snapshot).length > 0;
  if (hasActiveAgents) {
    return {
      groups: allGroups.filter((group) => group.activeAgents.length > 0),
      matchedToActive: true,
    };
  }
  const withReadings = allGroups.filter((group) => group.entries.length > 0);
  const linked = withReadings.filter((group) => group.linkedAgents.length > 0);
  return {
    groups: linked.length > 0 ? linked : withReadings,
    matchedToActive: false,
  };
}

/**
 * Picks the single most urgent quota entry (tightest remaining share, or first scalar balance)
 * for an agent's inline remaining pill.
 */
export function primaryQuotaForAgent(
  agent: FloatingAgentItem,
  groupsByProfileId: ReadonlyMap<string, FloatingQuotaGroup>,
): FloatingQuotaItem | null {
  const profileIds = agent.quotaProfileIds;
  if (!profileIds?.length) return null;

  let best: FloatingQuotaItem | null = null;
  for (const profileId of profileIds) {
    const group = groupsByProfileId.get(profileId);
    if (!group) continue;
    for (const entry of group.entries) {
      if (!best) {
        best = entry;
        continue;
      }
      const entryPercent = entry.percent ?? -1;
      const bestPercent = best.percent ?? -1;
      if (entryPercent > bestPercent) {
        best = entry;
      }
    }
  }
  return best;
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
          tokenHistory: [0, 0],
          quotaProfileIds: ['agent:claude-system'],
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
          tokenHistory: [48, 62, 34, 14, 4, 0, 0, 0],
          quotaProfileIds: ['agent:antigravity'],
        },
      ],
      quotas: [
        {
          id: 'agent:claude-system:5h',
          profileId: 'agent:claude-system',
          profileName: 'Claude Pro',
          provider: 'Claude Code',
          label: '5 小时窗口',
          unit: 'percent',
          percent: 38,
          resetsAt: now + 3 * 3600_000 + 18 * 60_000,
          official: true,
          checkedAt: now,
        },
        {
          id: 'agent:antigravity:gemini-5h',
          profileId: 'agent:antigravity',
          profileName: 'Antigravity',
          provider: 'Antigravity',
          label: 'Gemini Models · Five Hour Limit Remaining',
          unit: 'percent',
          percent: 18,
          resetsAt: now + 4 * 3600_000 + 5 * 60_000,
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
    totalAgents: 6,
    totalTokens: 248_600,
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
        tokenHistory: [12, 28, 64, 88, 52, 34, 76, 118, 102, 68, 45, 84, 110, 96, 72, 94.2],
        quotaProfileIds: ['agent:claude-system'],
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
        tokenHistory: [8, 18, 26, 44, 38, 56, 62, 48, 70, 84, 78, 60, 68, 82, 76, 74.2],
        quotaProfileIds: ['agent:antigravity'],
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
        tokenHistory: [42, 68, 95, 82, 54, 36, 18, 8, 2, 0, 0, 0],
        quotaProfileIds: ['agent:codex-system'],
      },
      {
        terminalId: 'preview-4',
        workspaceId: 'ws-docs',
        workspaceName: 'Website',
        name: 'OpenCode Audit',
        agentType: 'opencode',
        status: 'COMPLETED',
        model: 'opencode-go/glm-5.2',
        branch: 'main',
        totalTokens: 19_500,
        tokensPerSec: 0,
        tokenHistory: [30, 58, 44, 16, 4, 0, 0, 0],
        quotaProfileIds: ['agent:opencode:go'],
      },
      {
        terminalId: 'preview-5',
        workspaceId: 'ws-docs',
        workspaceName: 'Website',
        name: 'DeepSeek Docs',
        agentType: 'claude',
        status: 'IDLE',
        model: 'deepseek-v4',
        branch: 'docs',
        totalTokens: 34_000,
        tokensPerSec: 0,
        tokenHistory: [0, 0],
        quotaProfileIds: ['deepseek-profile'],
      },
      {
        terminalId: 'preview-6',
        workspaceId: 'ws-relay',
        workspaceName: 'Relay',
        name: 'Pi Sandbox',
        agentType: 'pi',
        status: 'STARTING',
        model: 'pi-default',
        branch: 'main',
      },
    ],
    quotas: [
      {
        id: 'agent:claude-system:weekly',
        profileId: 'agent:claude-system',
        profileName: 'Claude Pro',
        provider: 'Claude Code',
        label: '每周额度',
        unit: 'percent',
        percent: 72,
        resetsAt: now + 3 * 86_400_000 + 4 * 3600_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'agent:codex-system:weekly',
        profileId: 'agent:codex-system',
        profileName: 'ChatGPT Plus',
        provider: 'Codex',
        label: '每周额度',
        unit: 'percent',
        percent: 64,
        resetsAt: now + 2 * 86_400_000 + 5 * 3600_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'agent:antigravity:gemini-weekly',
        profileId: 'agent:antigravity',
        profileName: 'Antigravity',
        provider: 'Antigravity',
        label: 'Gemini Models · Weekly Limit Remaining',
        unit: 'percent',
        percent: 45,
        resetsAt: now + 4 * 86_400_000 + 2 * 3600_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'agent:opencode:go:weekly',
        profileId: 'agent:opencode:go',
        profileName: 'OpenCode Go',
        provider: 'OpenCode',
        label: '每周额度',
        unit: 'percent',
        percent: 40,
        resetsAt: now + 5 * 86_400_000,
        official: false,
        checkedAt: now,
      },
      {
        id: 'agent:claude-system:5h',
        profileId: 'agent:claude-system',
        profileName: 'Claude Pro',
        provider: 'Claude Code',
        label: '5 小时窗口',
        unit: 'percent',
        percent: 38,
        resetsAt: now + 3 * 3600_000 + 18 * 60_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'deepseek-profile:balance',
        profileId: 'deepseek-profile',
        profileName: 'DeepSeek API',
        provider: 'DeepSeek',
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
      {
        id: 'agent:codex-system:5h',
        profileId: 'agent:codex-system',
        profileName: 'ChatGPT Plus',
        provider: 'Codex',
        label: '5 小时窗口',
        unit: 'percent',
        percent: 22,
        resetsAt: now + 2 * 3600_000 + 42 * 60_000,
        official: true,
        checkedAt: now,
      },
      {
        id: 'agent:antigravity:gemini-5h',
        profileId: 'agent:antigravity',
        profileName: 'Antigravity',
        provider: 'Antigravity',
        label: 'Gemini Models · Five Hour Limit Remaining',
        unit: 'percent',
        percent: 18,
        resetsAt: now + 4 * 3600_000 + 5 * 60_000,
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
