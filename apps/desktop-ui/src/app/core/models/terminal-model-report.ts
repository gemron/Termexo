import type { Terminal } from '@xterm/xterm';
import { codexLevels, tuningOptions, type AgentTuning } from './agent-tuning';
import type { AntigravityModel } from './agent.models';
import type { AgentType } from './workspace.models';

export interface TerminalModelReport extends AgentTuning {
  model?: string;
}

// The CLI renders a display name ("GPT-6.3 Astra") but launch and catalog APIs use IDs.
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
const codexId =
  /^(?:gpt-\d[\w.-]*|o\d[\w.-]*|codex-[\w.-]+)(?: (?:astra|sol|terra|luna|codex|spark|mini|nano|max|pro))*$/i;
const divider = /^[─━-]{4,}/;
type Row = (index: number) => string;

function codexFooter(line: string): TerminalModelReport | undefined {
  for (const part of line.split(/\s+[·│|]\s+/)) {
    const match = /^(.+?) ([a-z]+)( fast)?$/i.exec(part.trim());
    if (!match || !codexId.test(match[1]) || !codexLevels.includes(match[2].toLowerCase()))
      continue;
    return {
      model: match[1].toLowerCase().replaceAll(' ', '-'),
      effort: match[2].toLowerCase(),
      fastMode: !!match[3],
    };
  }
  return undefined;
}

// A custom status line can omit the model. Only accept confirmations
// immediately above the active composer, stopping at any other output.
function codexConfirmation(row: Row, prompt: number): TerminalModelReport | undefined {
  const result: TerminalModelReport = {};
  for (let i = prompt - 2; i >= Math.max(0, prompt - 6); i--) {
    const notice = row(i);
    if (!notice) continue;
    const changed = /^• Model changed to (\S+)(?: ([a-z]+))?$/i.exec(notice);
    if (changed && modelId.test(changed[1])) {
      if (result.model) break;
      result.model = changed[1];
      const effort = changed[2]?.toLowerCase();
      if (effort && codexLevels.includes(effort)) result.effort = effort;
      continue;
    }
    const tier = /^• Service tier set to (priority|fast|default)$/i.exec(notice);
    if (!tier) break;
    result.fastMode ??= tier[1].toLowerCase() !== 'default';
  }
  return result.model || result.fastMode !== undefined ? result : undefined;
}

function codexReport(row: Row, cursor: number, end: number): TerminalModelReport | undefined {
  // The composer can be near the top of a new terminal. ConPTY can also
  // leave its cursor on the last row while repainting the footer.
  for (const anchor of new Set([cursor, end])) {
    for (let i = Math.min(end - 1, anchor + 1); i >= Math.max(0, anchor - 7); i--) {
      if (!/^›(?:\s|$)/.test(row(i))) continue;
      const framed = divider.test(row(i - 1));
      // Some terminals render the composer on a tinted background without rules.
      // Require an actual footer so typed text and highlighted menu items do not count.
      if (!framed && row(i - 1)) continue;
      for (let bottom = i + 1; bottom <= Math.min(i + 8, end - 1); bottom++) {
        if (framed ? !divider.test(row(bottom)) : !!row(bottom)) continue;
        const footer = row(bottom + 1);
        if (
          !framed &&
          !footer.includes(' · ') &&
          ![1, 2, 3].some((offset) => row(bottom + offset).includes('? for shortcuts'))
        )
          continue;
        return codexFooter(footer) ?? codexFooter(row(bottom + 2)) ?? codexConfirmation(row, i);
      }
    }
  }
  return undefined;
}

function claudeModel(name: string): string | undefined {
  const family =
    /^(?:Claude )?(Opus|Sonnet|Haiku|Fable) (\d+(?:\.\d+)?)(?:\s+\(1M context\))?$/i.exec(name);
  if (family) return 'claude-' + family[1].toLowerCase() + '-' + family[2].replace('.', '-');
  return modelId.test(name) ? name : undefined;
}

function claudeReport(row: Row, end: number): TerminalModelReport | undefined {
  const result: TerminalModelReport = {};
  for (let i = end; i >= Math.max(0, end - 6); i--) {
    if (!/^❯(?:\s|$)/.test(row(i)) || !divider.test(row(i - 1))) continue;
    const effort = /(?:^|\s)(low|medium|high|xhigh|max)\s+·\s+\/effort$/i.exec(row(i - 2));
    if (effort) result.effort = effort[1].toLowerCase();
    // After the welcome banner scrolls out of view the CLI acknowledges
    // /model below the command. A highlighted menu item isn't a selection.
    for (let j = i - 2; j >= Math.max(1, i - 14); j--) {
      const command = /^❯\s+\/(model|effort)(?:\s|$)/.exec(row(j - 1));
      if (!command) continue;
      if (command[1] === 'model') {
        const changed = /^⎿\s+Set model to (.+?)(?: and saved\b.*| with (\w+) effort.*)?$/.exec(
          row(j),
        );
        if (!changed) continue;
        const model = claudeModel(changed[1]);
        if (model) result.model ??= model;
        if (changed[2] && tuningOptions('claude').levels.includes(changed[2]))
          result.effort ??= changed[2];
      } else {
        const level = /^⎿\s+Set effort level to (low|medium|high|xhigh|max)\b/.exec(row(j));
        if (level) result.effort ??= level[1];
      }
      if (result.model && result.effort) break;
    }
    break;
  }
  for (let i = 0; i <= 2; i++) {
    if (!/Claude Code v\d+\.\d+/.test(row(i))) continue;
    const banner =
      /(?:^|\s)((?:Claude )?(?:Opus|Sonnet|Haiku|Fable) \d+(?:\.\d+)?)(?: \(1M context\))?(?: with (low|medium|high|xhigh|max) effort)?\s+·/i.exec(
        row(i + 1),
      );
    if (banner) {
      result.model ??= claudeModel(banner[1]);
      if (banner[2]) result.effort ??= banner[2].toLowerCase();
    }
    break;
  }
  return result.model || result.effort ? result : undefined;
}

function antigravityReport(name: string): TerminalModelReport | undefined {
  const match =
    /^([\p{L}\p{N}][\p{L}\p{N} ._:/+-]{0,119}?)\s+\((none|low|medium|high|xhigh|max)\)$/iu.exec(
      name,
    );
  if (match) return { model: match[1], effort: match[2].toLowerCase() };
  if (modelId.test(name) || /^(?:Claude|Gemini|GPT) [\w .+-]{1,100}$/i.test(name))
    return { model: name };
  return undefined;
}

// agy shows display names in its status line, while --model only accepts a slug.
// Some versions have one slug per effort, others have one per model.
export function antigravityModelSlug(
  models: readonly AntigravityModel[],
  name: string,
  effort?: string,
): string | undefined {
  const current = name.toLowerCase();
  const choices = models
    .map(({ slug, displayName }) => ({ slug, ...antigravityReport(displayName) }))
    .filter((choice) => choice.model?.toLowerCase() === current);
  return (
    choices.find((choice) => choice.effort === effort) ?? choices.find((choice) => !choice.effort)
  )?.slug;
}

/** Read the current screen only, independent of the user's scroll position. */
export function readTerminalModel(
  agent: AgentType,
  terminal: Pick<Terminal, 'rows' | 'buffer'>,
): TerminalModelReport | undefined {
  const buffer = terminal.buffer.active;
  const end = terminal.rows - 1;
  const lines: string[] = [];
  const row: Row = (index) =>
    index < 0 || index > end
      ? ''
      : (lines[index] ??=
          buffer
            .getLine(buffer.baseY + index)
            ?.translateToString(true)
            .trim() ?? '');
  switch (agent) {
    case 'codex':
      return codexReport(row, buffer.cursorY, end);
    case 'claude':
      return claudeReport(row, end);
    case 'pi': {
      const footer =
        /^\d+(?:\.\d+)?%\/\S+.*\s{2,}(\S+)\s+•\s+(?:thinking )?(off|minimal|low|medium|high|xhigh|max)$/.exec(
          row(end),
        );
      if (footer && modelId.test(footer[1]) && divider.test(row(end - 2))) {
        return { model: footer[1], effort: footer[2] };
      }
      return undefined;
    }
    case 'antigravity':
      for (let i = end; i >= Math.max(0, end - 4); i--) {
        const status =
          /^(.+?) · (?:idle|thinking|planning|working|tool_use|streaming|generating|executing|waiting_for_user|waiting_input)$/i.exec(
            row(i),
          );
        if (
          status &&
          (status[1].endsWith(')') || /^(?:gemini|claude|gpt|antigravity)[- ]/i.test(status[1]))
        ) {
          return antigravityReport(status[1]);
        }
      }
      return undefined;
    default:
      return undefined;
  }
}

export function reportedSettings(
  agent: AgentType,
  detail: Record<string, unknown>,
): TerminalModelReport | undefined {
  // Remote peers can still send unfiltered or pre-upgrade events.
  if (
    detail['agent_id'] != null ||
    detail['agentId'] != null ||
    detail['subagent_id'] ||
    detail['subagent_type'] ||
    detail['subagentType'] ||
    detail['hook_event_name'] === 'SubagentStart' ||
    detail['hook_event_name'] === 'SubagentStop' ||
    detail['type'] === 'agent-turn-complete'
  )
    return;
  const model = detail['model'];
  const effort = detail['reasoning_effort'] ?? detail['model_reasoning_effort'] ?? detail['effort'];
  const report: TerminalModelReport = {};
  if (typeof model === 'string') {
    if (agent === 'antigravity') Object.assign(report, antigravityReport(model));
    else if (modelId.test(model)) report.model = model;
  }
  const levels = agent === 'codex' ? codexLevels : tuningOptions(agent, report.model).levels;
  if (typeof effort === 'string' && levels.includes(effort)) report.effort = effort;
  return report.model || report.effort ? report : undefined;
}
