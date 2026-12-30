import type { AgentType, TerminalSession } from './workspace.models';
import type { ModelProfile } from './agent.models';
import { CLI_NATIVE_PROFILE_ID } from './launch-model-choice';

/**
 * Three-tier approval level shared across all agents.
 *
 * The three levels map to per-agent launch flags or session settings.
 * Agents can enforce additional rules or change their mode while running.
 */
export type SharedApprovalLevel = 'manual' | 'auto' | 'full';
// Claude-only session choices never become defaults for other agents.
export type ApprovalLevel = SharedApprovalLevel | 'native' | 'acceptEdits';

export type NativePermissionMode =
  | 'default' | 'auto' | 'acceptEdits' | 'dontAsk' | 'plan' | 'bypassPermissions'
  | 'ask' | 'always-approve';

/** Plan and deny-without-asking have no equivalent in the launch picker. */
export function claudeApprovalLevel(mode: NativePermissionMode): ApprovalLevel | undefined {
  switch (mode) {
    case 'default': return 'manual';
    case 'auto': return 'auto';
    case 'acceptEdits': return 'acceptEdits';
    case 'bypassPermissions': return 'full';
    default: return undefined;
  }
}

export const DEFAULT_APPROVAL_LEVEL: SharedApprovalLevel = 'full';

export const APPROVAL_LEVELS: readonly SharedApprovalLevel[] = ['full', 'auto', 'manual'];
const CLAUDE_LEVELS: readonly ApprovalLevel[] = ['native', 'auto', 'acceptEdits', 'manual', 'full'];

export const APPROVAL_AGENT_ORDER: readonly Exclude<AgentType, 'shell'>[] = [
  'claude',
  'codex',
  'antigravity',
  'grok',
  'kimi',
  'opencode',
  'amp',
  'pi',
];

export function isApprovalLevel(value: unknown): value is SharedApprovalLevel {
  return value === 'manual' || value === 'auto' || value === 'full';
}

export function isApprovalFor(agent: AgentType, value: unknown): value is ApprovalLevel {
  return isApprovalLevel(value) || (agent === 'claude' && (value === 'native' || value === 'acceptEdits'));
}

export function parseApprovalLevel(value: unknown): SharedApprovalLevel | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return isApprovalLevel(normalized) ? normalized : undefined;
}

export interface AgentApprovalOption {
  readonly level: ApprovalLevel;
  readonly labelKey: string;
  readonly shortLabelKey: string;
  readonly detailKey: string;
  readonly flagHint: string;
}

export function agentApprovalOptions(
  agent: AgentType,
  customClaudeEndpoint = false,
): readonly AgentApprovalOption[] {
  return (agent === 'claude' ? CLAUDE_LEVELS : APPROVAL_LEVELS).map((level) => agentApprovalOption(agent, level, customClaudeEndpoint));
}

export function agentApprovalOption(
  agent: AgentType,
  level: ApprovalLevel,
  customClaudeEndpoint = false,
): AgentApprovalOption {
  const labelKey = `approval.level.${level}`;
  const shortLabelKey = `approval.short.${level}`;
  switch (agent) {
    case 'claude':
      if (level === 'native' || level === 'acceptEdits') {
        return {
          level, labelKey, shortLabelKey,
          detailKey: 'approval.agent.claude.' + level,
          flagHint: level === 'native' ? '' : '--permission-mode acceptEdits',
        };
      }
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.claude.full',
          flagHint: '--dangerously-skip-permissions',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: customClaudeEndpoint
            ? 'approval.agent.claude.autoCustom'
            : 'approval.agent.claude.auto',
          flagHint: '--permission-mode auto',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.claude.manual',
        flagHint: '--permission-mode manual',
      };
    case 'codex':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.codex.full',
          flagHint: '--dangerously-bypass-approvals-and-sandbox',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.codex.auto',
          flagHint: '--approve-for-me',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.codex.manual',
        flagHint: '--ask-for-approval on-request',
      };
    case 'antigravity':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.antigravity.full',
          flagHint: '--dangerously-skip-permissions',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.antigravity.auto',
          flagHint: '--mode accept-edits',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.antigravity.manual',
        flagHint: 'CLI default',
      };
    case 'grok':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.grok.full',
          flagHint: '--always-approve',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.grok.auto',
          flagHint: '--permission-mode auto',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.grok.manual',
        flagHint: '--permission-mode default',
      };
    case 'kimi':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.kimi.full',
          flagHint: '--auto',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.kimi.auto',
          flagHint: '--yolo',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.kimi.manual',
        flagHint: 'CLI default',
      };
    case 'opencode':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.opencode.full',
          flagHint: '--auto',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.opencode.auto',
          flagHint: 'edit: allow · shell: ask',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.opencode.manual',
        flagHint: 'edit: ask · shell: ask',
      };
    case 'amp':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.amp.full',
          flagHint: 'amp.dangerouslyAllowAll: true',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.amp.auto',
          flagHint: 'amp.dangerouslyAllowAll: false',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.amp.manual',
        flagHint: 'Bash: ask',
      };
    case 'pi':
      if (level === 'full') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.pi.full',
          flagHint: 'Termexo · Pi extension',
        };
      }
      if (level === 'auto') {
        return {
          level,
          labelKey,
          shortLabelKey,
          detailKey: 'approval.agent.pi.auto',
          flagHint: 'edit/write: allow · bash: ask',
        };
      }
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: 'approval.agent.pi.manual',
        flagHint: 'edit/write/bash: ask',
      };
    default:
      return {
        level,
        labelKey,
        shortLabelKey,
        detailKey: `approval.summary.${level}`,
        flagHint: '',
      };
  }
}

export function customAnthropicEndpoint(url?: string | null): boolean {
  if (!url?.trim()) return false;
  try {
    return new URL(url).hostname !== 'api.anthropic.com';
  } catch {
    return true;
  }
}

/** Mirror select_profile in the host, including old sessions with a missing or disabled profile. */
export function claudeApprovalProfile(profiles: readonly ModelProfile[], id?: string) {
  if (id === CLI_NATIVE_PROFILE_ID) return undefined;
  return profiles.find(profile => profile.id === id && profile.claudeEnabled !== false)
    ?? profiles.find(profile => profile.isDefault && profile.claudeEnabled)
    ?? profiles.find(profile => profile.claudeEnabled);
}

/** Old workspace snapshots only stored per-launch overrides in the generated command. */
export function launchOverrides(terminal: TerminalSession) {
  const command = terminal.command ?? '';
  const effort = terminal.effort ?? (terminal.agentType === 'codex'
    ? /\bmodel_reasoning_effort=['"]*([a-z]+)\b/i.exec(command)?.[1]
    : /(?:^|\s)--effort\s+['"]?([a-z]+)\b/i.exec(command)?.[1]);
  const context1m = terminal.context1m ??
    (terminal.agentType === 'claude' && /--model\s+['"]?[\w.:/-]+\[1m\]/i.test(command) ? true : undefined);
  return {
    ...(effort !== undefined && (terminal.agentType === 'codex' ? { reasoningEffort: effort } : { effort })),
    ...(context1m !== undefined && { context1m }),
    ...(terminal.mcpProfileIds?.length && { mcpProfileIds: terminal.mcpProfileIds }),
  };
}

type ApprovalSource = Pick<TerminalSession,
  'agentType' | 'approvalLevel' | 'autoConfirm' | 'claudePermissionMode' | 'command'>;

/** An old CLI with no explicit choice has its own defaults, independent of new sessions. */
export function resolveTerminalApprovalLevel(terminal: ApprovalSource): ApprovalLevel {
  return savedTerminalApprovalLevel(terminal) ?? 'manual';
}

function launchOptions(command?: string | null): (flag: string) => boolean {
  // Only match whole options from the generated command. Quoted values and text
  // following the end-of-options marker may contain examples of permission flags.
  const options = (command ?? '')
    .replace(/'(?:''|[^'])*'|"(?:\\.|[^"\\])*"/g, '<value>')
    .trim()
    .replace(/\s+/g, ' ')
    .split(/(?:^| )--(?: |$)/, 1)[0];
  return (flag: string) => (' ' + options + ' ').includes(' ' + flag + ' ');
}

/** Use the command for legacy sessions and for the endpoint/CLI-specific Auto fallback. */
export function requestedClaudeMode(terminal: ApprovalSource): NativePermissionMode | undefined {
  if (terminal.approvalLevel === 'native') return undefined;
  if (terminal.approvalLevel === 'acceptEdits') return 'acceptEdits';
  if (terminal.approvalLevel === 'full') return 'bypassPermissions';
  if (terminal.approvalLevel === 'manual') return 'default';
  const hasFlag = launchOptions(terminal.command);
  if (terminal.approvalLevel === 'auto') {
    return hasFlag('--permission-mode acceptEdits') ? 'acceptEdits' : 'auto';
  }
  if (hasFlag('--dangerously-skip-permissions') || hasFlag('--permission-mode bypassPermissions')) {
    return 'bypassPermissions';
  }
  if (hasFlag('--permission-mode acceptEdits')) return 'acceptEdits';
  if (hasFlag('--permission-mode auto')) return 'auto';
  if (hasFlag('--permission-mode manual') || hasFlag('--permission-mode default')) return 'default';
  if (hasFlag('--permission-mode plan')) return 'plan';
  if (hasFlag('--permission-mode dontAsk')) return 'dontAsk';
  return terminal.autoConfirm ? 'auto' : terminal.claudePermissionMode;
}

export function savedTerminalApprovalLevel(terminal: ApprovalSource): ApprovalLevel | undefined {
  if (isApprovalFor(terminal.agentType, terminal.approvalLevel)) return terminal.approvalLevel;
  if (terminal.agentType === 'claude') {
    const mode = requestedClaudeMode(terminal);
    return mode && claudeApprovalLevel(mode);
  }
  const hasFlag = launchOptions(terminal.command);
  switch (terminal.agentType) {
    case 'codex':
      if (hasFlag('--dangerously-bypass-approvals-and-sandbox')) return 'full';
      if (terminal.autoConfirm || hasFlag('--approve-for-me')) return 'auto';
      if (hasFlag('--ask-for-approval on-request')) return 'manual';
      return undefined;
    case 'antigravity':
      if (terminal.autoConfirm || hasFlag('--dangerously-skip-permissions')) return 'full';
      if (hasFlag('--mode accept-edits') || hasFlag('--mode auto')) return 'auto';
      return undefined;
    case 'grok':
      if (terminal.autoConfirm || hasFlag('--always-approve')) return 'full';
      if (
        hasFlag('--permission-mode auto') ||
        hasFlag('--permission-mode acceptEdits')
      ) {
        return 'auto';
      }
      if (hasFlag('--permission-mode default')) return 'manual';
      return undefined;
    case 'kimi':
      if (terminal.autoConfirm || hasFlag('--auto')) return 'full';
      if (hasFlag('--yolo')) return 'auto';
      return undefined;
    case 'opencode':
      if (terminal.autoConfirm || hasFlag('--auto')) return 'full';
      return undefined;
    case 'pi':
    case 'amp':
      return undefined;
    default:
      return undefined;
  }
}
