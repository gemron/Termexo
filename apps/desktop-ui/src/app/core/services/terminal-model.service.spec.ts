import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../models/agent.models';
import { readTerminalModel } from '../models/terminal-model-report';
import type { TerminalSession } from '../models/workspace.models';
import { TerminalModelService } from './terminal-model.service';

const rule = '─'.repeat(60);
const codex: TerminalSession = {
  id: 'first',
  name: 'Agent',
  agentType: 'codex',
  model: 'gpt-6.3-astra',
  effort: 'high',
  status: 'IDLE',
  shell: 'pwsh',
  workingDirectory: '/work',
  branch: 'main',
  nativeSessionId: 'session',
  runtimeRevision: 2,
};
function hook(detail: AgentEvent['detail'], createdAt = 10): AgentEvent {
  return {
    terminalId: codex.id,
    agentType: 'codex',
    nativeSessionId: 'session',
    eventKey: 'event',
    eventType: 'agent.thinking',
    detail,
    createdAt,
  };
}

// Use xterm's actual grid, including cursor movement, scrollback and escape handling.
async function screen(agent: TerminalSession['agentType'], lines: string[]) {
  const term = new Terminal({ cols: 100, rows: lines.length, allowProposedApi: true });
  try {
    await new Promise<void>((done) => term.write(lines.join('\r\n'), done));
    return readTerminalModel(agent, term);
  } finally {
    term.dispose();
  }
}

describe('Agent model and effort readouts', () => {
  it('reads both Codex composer variants and recent tier changes', async () => {
    const status = 'GPT-6.2 Sol low · /work · Ready';
    expect(await screen('codex', [rule, '› Ask Codex', rule, status, '? for shortcuts'])).toEqual({
      model: 'gpt-6.2-sol',
      effort: 'low',
      fastMode: false,
    });
    expect(
      await screen('codex', [
        '',
        '› Ask Codex',
        '',
        'GPT-6.3 Astra persistent fast · /work',
        'Thinking',
        '← for agents | ? for shortcuts',
      ]),
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'persistent', fastMode: true });
    expect(
      await screen('codex', [
        '• Model changed to gpt-6.2-sol ultra',
        '',
        '• Service tier set to priority',
        '',
        rule,
        '› ',
        rule,
        'Ready · /work',
      ]),
    ).toEqual({ model: 'gpt-6.2-sol', effort: 'ultra', fastMode: true });
    expect(
      await screen('codex', [
        '• Service tier set to priority',
        '',
        '• Service tier set to default',
        '',
        rule,
        '› ',
        rule,
        '/work',
      ]),
    ).toEqual({ fastMode: false });
  });

  it('reads a wrapped status line and ignores the scrollback above the composer', async () => {
    const lines = [
      '• Model changed to gpt-5.4 high',
      'earlier response',
      rule,
      '› Ask Codex',
      rule,
      'project · main',
      'GPT-6.2 Sol medium · Ready',
      '? for shortcuts',
    ];
    expect(await screen('codex', lines)).toEqual({
      model: 'gpt-6.2-sol',
      effort: 'medium',
      fastMode: false,
    });
  });

  it('ignores model menus, example output, typed text and untrusted IDs', async () => {
    for (const lines of [
      ['Select Reasoning Level for GPT-6.2 Sol', '› 2. Medium', '', 'enter select · esc back'],
      [
        '• Model changed to gpt-5.4 high',
        'GPT-5.4 high · /work',
        'unrelated output',
        rule,
        '› ',
        rule,
        'Ready',
      ],
      [rule, '› GPT-5.4 high · /work', rule, 'Ready'],
      ['• Model changed to --config low', '', rule, '› ', rule, 'Ready'],
      ['• Model changed to a;echo low', '', rule, '› ', rule, 'Ready'],
    ])
      expect(await screen('codex', lines)).toBeUndefined();
    expect(await screen('shell', [rule, '› ', rule, 'GPT-6.2 Sol low · /work'])).toBeUndefined();
  });

  it('uses Claude Code’s banner, effort badge and confirmed slash commands after scrolling', async () => {
    expect(
      await screen('claude', [
        '▐▛███▛█  Claude Code v2.1.358',
        '▝▜██████▀  Opus 5.6 with high effort · API Usage Billing',
        '',
        rule,
        '❯ ',
        rule,
        '⏵⏵ auto mode on',
      ]),
    ).toEqual({ model: 'claude-opus-5-6', effort: 'high' });
    expect(
      await screen('claude', [
        '❯ /model sonnet',
        '  ⎿  Set model to Sonnet 5.6 and saved as your default for new sessions',
        '❯ /effort medium',
        '  ⎿  Set effort level to medium (saved as your default for new sessions)',
        '',
        rule,
        '❯ ',
        rule,
        '⏵⏵ auto mode on',
      ]),
    ).toEqual({ model: 'claude-sonnet-5-6', effort: 'medium' });
    expect(await screen('claude', ['● high · /effort', rule, '❯ /effort max', rule])).toEqual({
      effort: 'high',
    });
    expect(
      await screen('claude', ['Select model', '❯ Sonnet 5.6', 'Enter to confirm']),
    ).toBeUndefined();
  });

  it('recognizes Pi and Antigravity status rows only in their own terminals', async () => {
    expect(
      await screen('pi', [rule, '/work', '0.0%/272k (auto)      gpt-6.3-astra • high']),
    ).toEqual({
      model: 'gpt-6.3-astra',
      effort: 'high',
    });
    expect(
      await screen('pi', [rule, '/work', '0.0%/272k (auto)      gpt-6.3-astra • thinking off']),
    ).toEqual({
      model: 'gpt-6.3-astra',
      effort: 'off',
    });
    expect(await screen('antigravity', ['Gemini Neon (XHigh) · idle'])).toEqual({
      model: 'Gemini Neon',
      effort: 'xhigh',
    });
    expect(await screen('antigravity', ['Running · working'])).toBeUndefined();
  });

  it('keeps reports local to one process and merges only scoped, current, main-agent events', () => {
    const reports = new TerminalModelService();
    const update = { model: 'gpt-6.2-sol', reasoning_effort: 'ultra' };
    for (const event of [
      hook({ ...update, runtime_revision: 1 }),
      hook({ ...update, agent_id: 'child' }),
      hook({ ...update, hook_event_name: 'SubagentStop' }),
      hook({ ...update, type: 'agent-turn-complete' }),
      hook({ ...update, subagent_type: 'research' }),
      { ...hook(update), nativeSessionId: undefined },
      { ...hook(update), nativeSessionId: 'different' },
      { ...hook(update), terminalId: 'second' },
      { ...hook(update), agentType: 'claude' as const },
    ])
      reports.observeHook(codex, event);
    expect(reports.view(codex)).toBe(codex);
    reports.observeHook(codex, hook(update));
    reports.observeHook(codex, hook({ effort: 'low' }, 11));
    reports.observeHook(codex, hook({ effort: 'low' }, 14));
    reports.observeHook(codex, hook({ model: 'delayed', effort: 'medium' }, 13));
    expect(reports.view(codex)).toMatchObject({ model: 'gpt-6.2-sol', effort: 'low' });
    expect(codex).toMatchObject({ model: 'gpt-6.3-astra', effort: 'high' });
    for (const change of [
      { id: 'second' },
      { nativeSessionId: 'new' },
      { runtimeRevision: 3 },
      { commonActionId: 'cmd' },
    ]) {
      const other = { ...codex, ...change };
      expect(reports.view(other)).toBe(other);
    }
    const next = { ...codex, runtimeRevision: 3 };
    reports.observeHook(next, hook({ effort: 'medium', runtime_revision: 3 }, 17));
    reports.observeHook(codex, hook(update, 18));
    expect(reports.view(next)).toMatchObject({ model: codex.model, effort: 'medium' });
  });
});
