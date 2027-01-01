import type { AgentType } from './workspace.models';

export interface AgentCapabilities {
  reportsPermissionMode: 'native' | 'screen' | 'none';
  reportsApprovalWait: boolean;
  /** Default source. A concrete terminal's profile/account is resolved by resolveTerminalQuotaIds. */
  quotaSource: 'account' | 'profile' | 'cli' | 'none';
}

export const AGENT_CAPABILITIES: Record<AgentType, AgentCapabilities> = {
  claude: { reportsPermissionMode: 'native', reportsApprovalWait: true, quotaSource: 'account' },
  codex: { reportsPermissionMode: 'native', reportsApprovalWait: true, quotaSource: 'account' },
  opencode: { reportsPermissionMode: 'none', reportsApprovalWait: true, quotaSource: 'cli' },
  grok: { reportsPermissionMode: 'native', reportsApprovalWait: true, quotaSource: 'cli' },
  antigravity: { reportsPermissionMode: 'none', reportsApprovalWait: true, quotaSource: 'cli' },
  pi: { reportsPermissionMode: 'none', reportsApprovalWait: false, quotaSource: 'profile' },
  kimi: { reportsPermissionMode: 'none', reportsApprovalWait: true, quotaSource: 'profile' },
  amp: { reportsPermissionMode: 'none', reportsApprovalWait: false, quotaSource: 'profile' },
  shell: { reportsPermissionMode: 'none', reportsApprovalWait: false, quotaSource: 'none' },
};
