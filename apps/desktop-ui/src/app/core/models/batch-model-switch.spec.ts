import { describe, expect, it } from 'vitest';

import type { NativeAgentType } from './agent.models';
import {
  batchTargets,
  defaultModelLabel,
  matchesBatchChoice,
  safeByDefault,
  sameBatchTarget,
  type BatchTarget,
} from './batch-model-switch';
import { CLI_NATIVE_PROFILE_ID } from './launch-model-choice';
import {
  AGENT_LABELS,
  ANTIGRAVITY_DEFAULT_MODEL,
  KIMI_DEFAULT_MODEL,
  OPENCODE_DEFAULT_MODEL,
  TERMINAL_STATUS_META,
  type TerminalSession,
  type TerminalStatus,
  type Workspace,
} from './workspace.models';

function session(patch: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id: 'terminal',
    name: 'Review',
    workingDirectory: '/repo',
    shell: 'bash',
    agentType: 'codex',
    status: 'IDLE',
    model: 'model-a',
    branch: 'main',
    ...patch,
  };
}

function workspace(id: string, terminals: TerminalSession[]): Workspace {
  return {
    id,
    name: id.toUpperCase(),
    projectPath: '/repo',
    projectType: 'node',
    activeBranch: 'main',
    favorite: false,
    lastOpenedAt: 0,
    layout: 'single',
    terminals,
  };
}

function target(patch: Partial<TerminalSession> = {}): BatchTarget {
  return { workspaceId: 'a', workspaceName: 'A', terminal: session(patch) };
}

describe('batchTargets', () => {
  it('keeps workspace and terminal order, excluding shells, login and action tabs', () => {
    const first = session();
    const second = session({ id: 'other', agentType: 'kimi', status: 'THINKING' });
    const third = session({ status: 'STOPPED' });
    expect(
      batchTargets([
        workspace('a', [
          first,
          session({ agentType: 'shell' }),
          session({ accountLogin: true }),
          second,
        ]),
        workspace('empty', []),
        workspace('b', [session({ commonActionId: 'build' }), third]),
      ]),
    ).toEqual([
      { workspaceId: 'a', workspaceName: 'A', terminal: first },
      { workspaceId: 'a', workspaceName: 'A', terminal: second },
      { workspaceId: 'b', workspaceName: 'B', terminal: third },
    ]);
  });

  it('preselects only idle and completed sessions', () => {
    const statuses = Object.keys(TERMINAL_STATUS_META) as TerminalStatus[];
    expect(statuses.filter((status) => safeByDefault(session({ status })))).toEqual([
      'IDLE',
      'COMPLETED',
    ]);
  });
});

describe('matchesBatchChoice', () => {
  const labels: Record<NativeAgentType, string> = {
    claude: 'Claude default model',
    codex: 'Codex default model',
    opencode: OPENCODE_DEFAULT_MODEL,
    pi: AGENT_LABELS.pi,
    grok: AGENT_LABELS.grok,
    antigravity: ANTIGRAVITY_DEFAULT_MODEL,
    kimi: KIMI_DEFAULT_MODEL,
    amp: 'Amp CLI',
  };
  const translations: Record<string, string> = {
    'terminal.defaultClaudeModel': labels.claude,
    'terminal.defaultCodexModel': labels.codex,
  };
  const t = (key: string) => translations[key] ?? key;

  for (const agent of Object.keys(labels) as NativeAgentType[]) {
    it('recognizes the launch label and distinguishes explicit models for ' + agent, () => {
      const model = defaultModelLabel(agent, t);
      expect(model).toBe(labels[agent]);
      expect(matchesBatchChoice(session({ agentType: agent, model }), { agent })).toBe(true);
      expect(matchesBatchChoice(session({ agentType: agent }), { agent })).toBe(false);
    });
  }

  it('recognizes older and translated labels on unprofiled CLI sessions', () => {
    const legacy: [NativeAgentType, string][] = [
      ['claude', 'Claude Sonnet'],
      ['claude', 'Claude 默认模型'],
      ['codex', 'GPT Codex'],
      ['codex', 'Codex 默认模型'],
      ['codex', ''],
      ['pi', 'Local'],
    ];
    for (const [agent, model] of legacy) {
      expect(
        matchesBatchChoice(session({ agentType: agent, model }), {
          agent,
          profileId: CLI_NATIVE_PROFILE_ID,
        }),
      ).toBe(true);
    }
  });

  it('compares both the model and provider even if a saved profile was edited', () => {
    for (const agent of ['claude', 'codex'] as const) {
      const choice = { agent, model: 'model-a', profileId: 'provider' };
      const terminal = session({ agentType: agent, profileId: 'provider' });
      expect(matchesBatchChoice(terminal, choice)).toBe(true);
      expect(matchesBatchChoice(terminal, { ...choice, model: 'model-b' })).toBe(false);
      expect(matchesBatchChoice(terminal, { ...choice, profileId: 'another' })).toBe(false);
      expect(matchesBatchChoice(terminal, { ...choice, profileId: CLI_NATIVE_PROFILE_ID })).toBe(
        false,
      );
      expect(matchesBatchChoice(session({ agentType: agent }), choice)).toBe(false);
    }
  });

  it('ignores stale provider IDs for other agents and compares full model IDs', () => {
    const model = 'provider/review:latest';
    const terminal = session({ agentType: 'opencode', profileId: 'old', model });
    expect(matchesBatchChoice(terminal, { agent: 'opencode', model })).toBe(true);
    expect(matchesBatchChoice(terminal, { agent: 'opencode', model: 'review:latest' })).toBe(false);
    expect(matchesBatchChoice(terminal, { agent: 'pi', model })).toBe(false);
  });
});

describe('sameBatchTarget', () => {
  it('rejects changed ownership, launch context or session identity', () => {
    const previous = target();
    expect(sameBatchTarget(previous, { ...previous, workspaceId: 'b' })).toBe(false);
    const changes: Partial<TerminalSession>[] = [
      { id: 'other' },
      { agentType: 'claude' },
      { runtimeRevision: 1 },
      { accountProfileId: 'another-account' },
      { profileId: 'provider' },
      { mcpProfileId: 'other-tools' },
      { model: 'model-b' },
      { workingDirectory: '/elsewhere' },
      { nativeSessionId: 'other-session' },
      { branch: 'dev' },
      { shell: 'zsh' },
      { command: 'custom' },
      { environment: { MODE: 'changed' } },
      { autoConfirm: true },
      { accountLogin: true },
      { commonActionId: 'build' },
    ];
    for (const change of changes) {
      expect(sameBatchTarget(previous, target(change)), JSON.stringify(change)).toBe(false);
    }
  });

  it('allows presentation changes and equivalent launch settings', () => {
    expect(
      sameBatchTarget(
        target({ environment: { A: '1', B: '2' } }),
        target({
          name: 'Renamed',
          tabPinned: true,
          runtimeRevision: 0,
          autoConfirm: false,
          environment: { B: '2', A: '1' },
        }),
      ),
    ).toBe(true);
  });

  it('allows a confirmed status to remain unchanged or become safe, never newly busy', () => {
    const idle = target();
    const done = target({ status: 'COMPLETED' });
    const busy = target({ status: 'THINKING' });
    expect(sameBatchTarget(idle, done)).toBe(true);
    expect(sameBatchTarget(done, idle)).toBe(true);
    expect(sameBatchTarget(busy, busy)).toBe(true);
    expect(sameBatchTarget(busy, idle)).toBe(true);
    expect(sameBatchTarget(idle, busy)).toBe(false);
    expect(sameBatchTarget(busy, target({ status: 'WAITING_APPROVAL' }))).toBe(false);
  });
});
