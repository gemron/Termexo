import type { CodexModelCatalog } from '../services/codex-model-catalog.service';
import {
  CLAUDE_EFFORT_LEVELS,
  CODEX_REASONING_EFFORT_LEVELS,
  type ModelProfile,
} from './agent.models';
import type { AgentType, TerminalSession } from './workspace.models';

export interface AgentTuning {
  effort?: string;
  /** Unset inherits the CLI setting. False explicitly requests standard speed. */
  fastMode?: boolean;
}
export interface TuningChange extends AgentTuning {
  terminalId: string;
}
export interface TuningOptions {
  levels: readonly string[];
  fast: boolean;
  defaultEffort?: string;
  defaultFast?: boolean;
}

export const codexLevels: readonly string[] = ['none', ...CODEX_REASONING_EFFORT_LEVELS, 'max', 'ultra', 'persistent'];
function officialEndpoint(url: string | undefined, host: string): boolean {
  if (!url?.trim()) return true;
  try {
    return new URL(url).origin === 'https://' + host;
  } catch {
    return false;
  }
}

const basic = ['low', 'medium', 'high', 'xhigh', 'max'];

export function tuningOptions(
  agent: AgentType,
  model = '',
  catalog?: CodexModelCatalog | null,
  profile?: ModelProfile,
): TuningOptions {
  const id = model
    .toLowerCase()
    .trim()
    .replace(/\[1m\]$/, '');
  switch (agent) {
    case 'codex': {
      const cliModel =
        catalog?.models.find((item) => item.id === (id || catalog.configuredDefault)) ??
        (!id ? catalog?.models.find((item) => item.isDefault) : undefined);
      const supported = cliModel?.supportedReasoningEfforts?.filter((level) =>
        codexLevels.includes(level),
      );
      const tier = catalog?.configuredTier;
      return {
        levels: supported ?? CODEX_REASONING_EFFORT_LEVELS,
        fast:
          officialEndpoint(profile?.codexBaseUrl, 'api.openai.com') &&
          (cliModel?.supportsFast ?? (!id || /^(?:openai\/)?gpt-/.test(id))),
        defaultEffort:
          profile?.codexReasoningEffort ||
          catalog?.configuredEffort ||
          cliModel?.defaultReasoningEffort,
        defaultFast:
          tier === 'priority' || tier === 'fast' ? true : tier === 'default' ? false : undefined,
      };
    }
    case 'claude':
      return {
        levels: CLAUDE_EFFORT_LEVELS,
        fast:
          officialEndpoint(profile?.claudeBaseUrl, 'api.anthropic.com') &&
          (!id || /^(?:claude-)?(?:opus|fable)(?:$|[-.]5(?:[-.]|$))/.test(id)),
        defaultEffort: profile?.claudeEffort,
      };
    case 'antigravity':
      return { levels: ['none', ...basic], fast: false };
    case 'pi':
      return { levels: ['off', 'minimal', ...basic], fast: false };
    case 'grok':
      return { levels: ['none', 'minimal', ...basic], fast: false };
    case 'kimi':
      return { levels: ['on', 'off'], fast: false };
    case 'amp':
      return { levels: id.includes('/') ? ['minimal', ...basic, 'ultra'] : [], fast: true };
    default:
      return { levels: [], fast: false };
  }
}

/** Read old generated commands only when the workspace has no explicit launch setting. */
export function terminalTuning(terminal: TerminalSession): AgentTuning {
  const { agentType: agent } = terminal;
  // Keep quoted strings intact so examples in prompts cannot become launch flags.
  const args: string[] = terminal.command?.match(/'(?:''|[^'])*'|"(?:\\.|[^"\\])*"|\S+/g) ?? [];
  const end = args.findIndex((arg) => arg === '--');
  const flags = end < 0 ? args : args.slice(0, end);
  const option = (key: string) => {
    const index = flags.indexOf(key);
    return index < 0 ? undefined : flags[index + 1]?.replace(/^['"]|['"]$/g, '');
  };
  let effort = terminal.effort;
  let fastMode = terminal.fastMode;
  if (agent === 'codex') {
    for (const [index, arg] of flags.entries()) {
      if (arg !== '-c' && arg !== '--config') continue;
      const config = flags[index + 1]?.replace(/^['"]|['"]$/g, '');
      const match = /^(model_reasoning_effort|service_tier)=['"]*([a-z]+)['"]*$/.exec(config ?? '');
      if (!match) continue;
      const value = match[2];
      if (match[1] === 'model_reasoning_effort' && codexLevels.includes(value)) effort ??= value;
      if (match[1] === 'service_tier') {
        if (value === 'priority' || value === 'fast') fastMode ??= true;
        if (value === 'default') fastMode ??= false;
      }
    }
  } else if (agent === 'kimi') {
    if (flags.includes('--no-thinking')) effort ??= 'off';
    else if (flags.includes('--thinking')) effort ??= 'on';
  } else if (['claude', 'antigravity', 'grok', 'pi', 'amp'].includes(agent)) {
    const level = option(
      agent === 'grok' ? '--reasoning-effort' : agent === 'pi' ? '--thinking' : '--effort',
    );
    if (level && /^[a-z]+$/.test(level)) effort ??= level;
    if (agent === 'amp' && flags.includes('--fast')) fastMode ??= true;
  }
  return { effort, fastMode };
}

/** A model switch must not carry paid speed or unsupported effort into a different provider. */
export function tuningForModel(
  terminal: TerminalSession,
  model: string | undefined,
  profile?: ModelProfile,
  catalog?: CodexModelCatalog,
): AgentTuning {
  const current = terminalTuning(terminal);
  const agent = terminal.agentType;
  const id =
    (agent === 'claude'
      ? profile?.claudeModel
      : agent === 'codex'
        ? profile?.codexModel
        : undefined) || model;
  const options = tuningOptions(agent, id, catalog, profile);
  return {
    effort: current.effort && options.levels.includes(current.effort) ? current.effort : undefined,
    fastMode: options.fast ? current.fastMode : undefined,
  };
}
