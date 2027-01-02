import { describe, expect, it } from 'vitest';
import { terminalTuning, tuningForModel, tuningOptions } from './agent-tuning';
import type { TerminalSession } from './workspace.models';
import type { ModelProfile } from './agent.models';

const catalog = {
  source: 'codex-app-server',
  configuredDefault: 'gpt-test',
  configuredEffort: 'medium',
  configuredTier: 'priority',
  models: [
    {
      id: 'gpt-test',
      isDefault: true,
      displayName: 'GPT Test',
      supportedReasoningEfforts: ['low', 'medium', 'max', 'unsupported'],
      supportsFast: true,
    },
    {
      id: 'gpt-basic',
      isDefault: false,
      displayName: 'Basic',
      supportedReasoningEfforts: [],
      supportsFast: false,
    },
  ],
};

describe('model tuning', () => {
  it('uses the selected model capabilities, including explicit absence of support', () => {
    expect(tuningOptions('codex', '', catalog)).toMatchObject({
      levels: ['low', 'medium', 'max'],
      fast: true,
      defaultFast: true,
      defaultEffort: 'medium',
    });
    expect(tuningOptions('codex', 'gpt-basic', catalog)).toMatchObject({ levels: [], fast: false });
    const session = { agentType: 'codex', effort: 'max', fastMode: true } as TerminalSession;
    expect(tuningForModel(session, 'gpt-basic', undefined, catalog)).toEqual({
      effort: undefined,
      fastMode: undefined,
    });
    expect(tuningForModel(session, 'gpt-test', undefined, catalog)).toEqual({
      effort: 'max',
      fastMode: true,
    });
  });
  it('restricts Fast to compatible models and endpoints', () => {
    expect(tuningOptions('claude', 'claude-opus-5-5[1m]').fast).toBe(true);
    expect(tuningOptions('claude', 'sonnet').fast).toBe(false);
    const profile = (codexBaseUrl: string) => ({ codexBaseUrl }) as ModelProfile;
    expect(tuningOptions('codex', '', catalog, profile('https://api.openai.com/v1')).fast).toBe(
      true,
    );
    expect(
      tuningOptions('codex', '', catalog, profile('https://api.openai.com.example.org')).fast,
    ).toBe(false);
    expect(tuningOptions('amp', 'smart').levels).toEqual([]);
    expect(tuningOptions('amp', 'provider/model').levels).toContain('medium');
    expect(tuningOptions('kimi')).toEqual({ levels: ['on', 'off'], fast: false });
    expect(tuningOptions('pi').levels).toContain('off');
    expect(tuningOptions('grok').levels).toContain('none');
    expect(tuningOptions('antigravity').fast).toBe(false);
    expect(tuningOptions('shell')).toEqual({ levels: [], fast: false });
    expect(tuningOptions('opencode')).toEqual({ levels: [], fast: false });
  });
  it('reads generated legacy options, ignoring examples and respecting explicit standard speed', () => {
    const command = `codex -c 'model_reasoning_effort="xhigh"' -c 'service_tier="priority"'`;
    const session = { agentType: 'codex', command } as TerminalSession;
    expect(terminalTuning(session)).toEqual({ effort: 'xhigh', fastMode: true });
    expect(terminalTuning({ ...session, fastMode: false }).fastMode).toBe(false);
    expect(terminalTuning({ ...session, command: 'codex -- ' + command }).fastMode).toBeUndefined();
    expect(
      terminalTuning({
        ...session,
        agentType: 'amp',
        command: "amp 'example --fast --effort high'",
      }),
    ).toEqual({ effort: undefined, fastMode: undefined });
    expect(
      terminalTuning({ ...session, agentType: 'kimi', command: 'kimi --no-thinking' }).effort,
    ).toBe('off');
    expect(
      terminalTuning({ ...session, agentType: 'pi', command: "pi --thinking 'max'" }).effort,
    ).toBe('max');
  });
});
