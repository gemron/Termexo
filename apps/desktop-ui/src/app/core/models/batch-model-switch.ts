import { type ModelProfile, type NativeAgentType, profileServes } from './agent.models';
import { CLI_NATIVE_PROFILE_ID, explicitCliModel } from './launch-model-choice';
import {
  AGENT_LABELS,
  ANTIGRAVITY_DEFAULT_MODEL,
  KIMI_DEFAULT_MODEL,
  OPENCODE_DEFAULT_MODEL,
  type TerminalSession,
  type Workspace,
} from './workspace.models';

export interface BatchTarget {
  workspaceId: string;
  workspaceName: string;
  terminal: TerminalSession;
}

export interface BatchChoice {
  agent: NativeAgentType;
  model?: string;
  profileId?: string;
}

export interface BatchRequest extends BatchChoice {
  targets: BatchTarget[];
}

export function canSwitchAgentModel(terminal: TerminalSession): boolean {
  return terminal.agentType !== 'shell' && !terminal.accountLogin && !terminal.commonActionId;
}

export function batchTargets(workspaces: readonly Workspace[]): BatchTarget[] {
  return workspaces.flatMap((workspace) =>
    workspace.terminals.filter(canSwitchAgentModel).map((terminal) => ({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      terminal,
    })),
  );
}

export function safeByDefault(terminal: TerminalSession): boolean {
  return terminal.status === 'IDLE' || terminal.status === 'COMPLETED';
}

export function defaultModelLabel(agent: NativeAgentType, t: (key: string) => string): string {
  switch (agent) {
    case 'claude':
      return t('terminal.defaultClaudeModel');
    case 'codex':
      return t('terminal.defaultCodexModel');
    case 'opencode':
      return OPENCODE_DEFAULT_MODEL;
    case 'antigravity':
      return ANTIGRAVITY_DEFAULT_MODEL;
    case 'kimi':
      return KIMI_DEFAULT_MODEL;
    case 'amp':
    case 'pi':
    case 'grok':
      return AGENT_LABELS[agent];
  }
}

/** Mirror select_profile for restored terminals that predate the explicit native marker. */
export function runningProfile(terminal: TerminalSession, profiles: readonly ModelProfile[]) {
  const { agentType, profileId } = terminal;
  if ((agentType !== 'claude' && agentType !== 'codex') || profileId === CLI_NATIVE_PROFILE_ID) {
    return undefined;
  }
  if (profileId) return profiles.find((p) => p.id === profileId);
  const fallback = profiles.find((p) => p.isDefault);
  return fallback && profileServes(fallback, agentType)
    ? fallback
    : profiles.find((p) => profileServes(p, agentType));
}

export function customBatchModel(value: string): string | undefined {
  const model = explicitCliModel(value.trim());
  return model && /^[a-zA-Z0-9]/.test(model) ? model : undefined;
}

export function matchesBatchChoice(
  terminal: TerminalSession,
  choice: BatchChoice,
  profiles: readonly ModelProfile[] = [],
): boolean {
  const { agent } = choice;
  if (terminal.agentType !== agent || !canSwitchAgentModel(terminal)) return false;
  if (
    (agent === 'claude' || agent === 'codex') &&
    (terminal.profileId || runningProfile(terminal, profiles)?.id || CLI_NATIVE_PROFILE_ID) !==
      (choice.profileId || CLI_NATIVE_PROFILE_ID)
  ) {
    return false;
  }

  const running = terminal.model?.trim() || '';
  const requested = choice.model?.trim();
  if (requested) return running === requested;

  // Restored terminals can carry labels from either locale or an older launch path.
  return (
    !running ||
    running === AGENT_LABELS[agent] ||
    /(?:^|\s)(?:默认模型|default model)$/i.test(running) ||
    (agent === 'claude' && running === 'Claude Sonnet') ||
    (agent === 'codex' && running === 'GPT Codex') ||
    (agent === 'pi' && running === 'Local')
  );
}

function sameEnvironment(a: Record<string, string> = {}, b: Record<string, string> = {}): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Revalidate the confirmed session after asynchronous work. Renames and tab order are harmless. */
export function sameBatchTarget(previous: BatchTarget, current: BatchTarget): boolean {
  const a = previous.terminal;
  const b = current.terminal;
  return (
    previous.workspaceId === current.workspaceId &&
    canSwitchAgentModel(a) &&
    canSwitchAgentModel(b) &&
    a.id === b.id &&
    a.agentType === b.agentType &&
    (a.runtimeRevision ?? 0) === (b.runtimeRevision ?? 0) &&
    a.accountProfileId === b.accountProfileId &&
    a.profileId === b.profileId &&
    a.mcpProfileId === b.mcpProfileId &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.fastMode === b.fastMode &&
    a.workingDirectory === b.workingDirectory &&
    a.nativeSessionId === b.nativeSessionId &&
    a.branch === b.branch &&
    a.shell === b.shell &&
    a.command === b.command &&
    a.approvalLevel === b.approvalLevel &&
    (a.autoConfirm ?? false) === (b.autoConfirm ?? false) &&
    a.claudePermissionMode === b.claudePermissionMode &&
    sameEnvironment(a.environment, b.environment) &&
    (a.status === b.status || safeByDefault(b))
  );
}
