import type { AgentType } from './workspace.models';

export type CheckKind = 'cli' | 'account' | 'network' | 'remote';
export interface DiagnosticContext {
  source: 'work-center' | 'quota' | 'remote' | 'task';
  returnTo?: { kind: 'task' | 'terminal'; workspaceId: string; id: string };
  agentType?: AgentType;
  quotaProfileId?: string;
  accountProfileId?: string;
  networkProfileId?: string;
  focusChecks: readonly CheckKind[];
}
