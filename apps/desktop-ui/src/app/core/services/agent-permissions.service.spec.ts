import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../models/agent.models';
import type { TerminalSession } from '../models/workspace.models';
import { AgentPermissionsService } from './agent-permissions.service';

const session = {
  id: 'test',
  agentType: 'claude',
  autoConfirm: true,
  runtimeRevision: 4,
} as TerminalSession;
const event = (mode: string, revision = 4, at = 1): AgentEvent => ({
  agentType: 'claude',
  terminalId: 'test',
  eventKey: String(at),
  eventType: 'tool.started',
  createdAt: at,
  detail: { permission_mode: mode, runtime_revision: revision },
});

describe('Agent permission reports', () => {
  it('keeps a selection distinct from an actual report and ignores delayed events', () => {
    const service = TestBed.inject(AgentPermissionsService);
    expect(service.status(session)?.badge).toBe('AUTO?');
    service.observe([event('auto', 3), event('other')]);
    expect(service.status(session)?.badge).toBe('AUTO?');
    service.observe([event('default', 4, 4), event('auto', 4, 3), event('plan', 3, 8)]);
    expect(service.status(session)?.badge).toBe('MANUAL');
    expect(service.status(session)?.title).toContain('/permissions');
    expect(service.status({ ...session, runtimeRevision: 5 })?.badge).toBe('AUTO?');
    expect(service.status({ ...session, command: "claude attach 'abc'" })?.badge).toBe('LIVE');
    service.observe([event('bypassPermissions', 4, 9)]);
    expect(service.status(session)?.badge).toBe('BYPASS');
    expect(service.status({ ...session, runtimeRevision: 5, autoConfirm: false })).toBeNull();
  });

  it('recognizes the gateway warning across redraws without changing saved permissions', () => {
    const service = TestBed.inject(AgentPermissionsService);
    service.observe([event('auto')]);
    expect(service.status(session)?.badge).toBe('AUTO');
    const prefix = service.observeOutput(session, '\x1b[33mAuto mode can’t che', 0);
    service.observeOutput(session, 'ck actions\x1b[0m in this session', prefix);
    expect(service.status(session)?.badge).toBe('AUTO!');
    expect(service.status(session)?.title).toContain('/status');
    service.observe([event('auto', 4, 2)]);
    expect(service.status(session)?.badge).toBe('AUTO!');
    service.observe([event('acceptEdits', 4, 3)]);
    expect(service.status(session)?.badge).toBe('EDIT');
    expect(session.autoConfirm).toBe(true);
  });

  it('describes only valid agent flags and never offers a fake Pi or Amp switch', () => {
    const service = TestBed.inject(AgentPermissionsService);
    for (const [agentType, flag] of [
      ['codex', '--approve-for-me'],
      ['antigravity', '--dangerously-skip-permissions'],
      ['grok', '--always-approve'],
      ['opencode', '--auto'],
      ['kimi', '--auto'],
    ] as const) {
      expect(service.status({ ...session, agentType })?.title).toContain(flag);
      expect(service.status({ ...session, agentType })?.badge).toBe(
        ['grok', 'antigravity', 'kimi'].includes(agentType) ? 'ALL' : 'AUTO',
      );
      expect(service.status({ ...session, agentType, autoConfirm: false })).toBeNull();
    }
    for (const agentType of ['amp', 'pi', 'shell'] as const) {
      expect(service.status({ ...session, agentType })).toBeNull();
    }
  });
});
