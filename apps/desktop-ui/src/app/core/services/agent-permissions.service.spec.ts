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
  it('invalidates the old mode immediately and keeps the footer separate from trusted reports', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const tab = { ...session, approvalLevel: 'full' as const };
    service.observe([event('bypassPermissions', 4, 3)]);
    expect(service.alreadyApplied(tab, 'full')).toBe(true);
    service.beginModeSwitch(tab);
    expect(service.approvalState(tab)).toMatchObject({ source: 'pending', saved: 'full', level: undefined });
    const key = service.pendingModeSwitch(tab)!;
    service.observeModeFooter(tab, key, 'bypassPermissions');
    expect(service.approvalState(tab).source).toBe('pending');
    service.observeModeFooter(tab, key, 'auto');
    expect(service.approvalState(tab)).toMatchObject({ source: 'screen', mode: 'auto', level: 'auto', saved: 'full' });
    expect(service.claudeDetails(tab)?.mode).toBeUndefined();
    expect(service.alreadyApplied(tab, 'full')).toBe(false);
    service.observe([event('bypassPermissions', 4, 3), event('default', 3, 8)]);
    expect(service.approvalState(tab).source).toBe('screen');
    service.observe([event('plan', 4, 4)]);
    service.observeModeFooter(tab, key, 'bypassPermissions');
    expect(service.approvalState(tab)).toMatchObject({ source: 'reported', mode: 'plan', level: undefined });
    expect(tab.approvalLevel).toBe('full');
  });

  it('discards late screen callbacks across repeated shortcuts, tabs and restarts', () => {
    const service = TestBed.inject(AgentPermissionsService);
    service.beginModeSwitch(session);
    const first = service.pendingModeSwitch(session)!;
    service.beginModeSwitch(session);
    const second = service.pendingModeSwitch(session)!;
    service.observeModeFooter(session, first, 'bypassPermissions');
    service.observeModeFooter({ ...session, id: 'other' }, second, 'bypassPermissions');
    expect(service.approvalState(session).source).toBe('pending');
    service.observe([event('dontAsk', 5, 5)]);
    service.observeModeFooter(session, second, 'bypassPermissions');
    service.beginModeSwitch(session);
    expect(service.approvalState({ ...session, runtimeRevision: 5 })).toMatchObject({
      mode: 'dontAsk', level: undefined, source: 'reported',
    });
    expect(service.approvalState({ ...session, runtimeRevision: 6 }).source).toBe('launch');
  });

  it('uses the exact smart mode and ignores permission options inside a quoted prompt', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const glm = { ...session, approvalLevel: 'auto' as const, command: 'claude --permission-mode acceptEdits' };
    service.observe([event('auto')]);
    expect(service.alreadyApplied(glm, 'auto')).toBe(false);
    const standard = { ...glm, command: "claude --permission-mode auto -- 'ask --permission-mode acceptEdits here'" };
    expect(service.alreadyApplied(standard, 'auto')).toBe(true);
    service.observe([event('acceptEdits', 4, 2)]);
    // A beta.6 launch may have silently substituted acceptEdits. Let the user reapply Auto.
    expect(service.alreadyApplied(glm, 'auto')).toBe(false);
    expect(service.alreadyApplied({ ...glm, approvalLevel: 'acceptEdits' }, 'acceptEdits')).toBe(true);
    expect(service.alreadyApplied({ ...glm, status: 'FAILED' }, 'auto')).toBe(false);
    expect(service.alreadyApplied(standard, 'auto')).toBe(false);
  });

  it('does not equate a Codex mode with a reviewer, sandbox, or another agent at the same revision', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const codex = { ...session, agentType: 'codex' as const, approvalLevel: 'full' as const };
    service.observe([{ ...event('default'), agentType: 'codex' }]);
    expect(service.approvalState(codex)).toMatchObject({
      saved: 'full', level: undefined, mode: 'default', source: 'reported',
    });
    expect(service.status(codex)?.badge).toBe('DEFAULT');
    expect(service.approvalState(session).source).toBe('launch');
    expect(service.alreadyApplied(codex, 'full')).toBe(false);
    service.observe([{ ...event('bypassPermissions', 4, 2), agentType: 'codex',
      detail: { ...event('bypassPermissions').detail, agent_id: 'child' } }]);
    expect(service.approvalState(codex).mode).toBe('default');
    expect(service.approvalState({ ...codex, runtimeRevision: 5 }).source).toBe('launch');
  });

  it('accepts the effective GLM permission mode but still reports genuine mode changes', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const glm = { ...session, autoConfirm: undefined, approvalLevel: 'auto' as const,
      command: 'claude --permission-mode acceptEdits' };
    service.observe([event('acceptEdits')]);
    expect(service.claudeDetails(glm)).toMatchObject({ requested: 'acceptEdits', mode: 'acceptEdits' });
    expect(service.status(glm)?.title).not.toContain('/permissions');
    service.observe([event('bypassPermissions', 4, 2)]);
    expect(service.status(glm)?.title).toContain('/permissions');
  });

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

  it('recognizes the configured Auto mode even when Termexo passed no permission option', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const local = { ...session, autoConfirm: undefined };
    service.observeOutput(local, "Auto mode can't check actions in this session", 0);
    expect(service.status(local)?.badge).toBe('AUTO!');
    expect(service.claudeDetails(local)).toMatchObject({ unavailable: true, requested: undefined });
    service.observeOutput(local, 'Auto mode server: Enabled', 0);
    expect(service.status(local)?.badge).toBe('AUTO!');
    service.observe([event('acceptEdits')]);
    expect(service.status(local)?.badge).toBe('EDIT');
    expect(service.claudeDetails(local)?.server).toBeUndefined();
    service.observeOutput(local, "Auto mode can't check actions in this session", 0);
    expect(service.status(local)?.badge).toBe('EDIT');
  });

  it('separates /status server information from the permission reported by the hook', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const local = { ...session, autoConfirm: false };
    const row = 'Auto mode server:           Disabled (no result came back)';
    for (let i = 0; i <= row.length; i++) {
      const tab = { ...local, id: String(i) };
      const prefix = service.observeOutput(tab, row.slice(0, i), 0);
      service.observeOutput(tab, row.slice(i), prefix);
      expect(service.claudeDetails(tab)?.server).toBe('noResult');
      expect(service.status(tab)).toBeNull();
    }
    expect(service.claudeDetails(local)?.server).toBeUndefined();
    service.observeOutput(local, '\x1b[2KAuto mode server:\x1b[9CEnabled\x1b[0m', 0);
    expect(service.claudeDetails(local)?.server).toBe('enabled');
    expect(service.status(local)).toBeNull();
    service.observe([event('auto')]);
    expect(service.claudeDetails(local)).toMatchObject({ mode: 'auto', server: 'enabled' });
    service.observeOutput(local, row + '\nAuto mode server: Disabled', 0);
    expect(service.claudeDetails(local)?.server).toBe('disabled');
    expect(service.status(local)?.badge).toBe('AUTO');
    service.observe([event('acceptEdits', 4, 2)]);
    expect(service.claudeDetails(local)?.server).toBeUndefined();
    expect(service.claudeDetails(local)?.mode).toBe('acceptEdits');
  });

  it('handles a colored /status row split inside CSI sequences and does not retain other text', () => {
    const service = TestBed.inject(AgentPermissionsService);
    const row = 'Auto \x1b[2mmode\x1b[0m server:\x1b[12C\x1b[38;2;188;144;90mDisabled\x1b[0m (no result came back)';
    for (let i = 1; i < row.length; i++) {
      const tab = { ...session, id: String(i) };
      const prefix = service.observeOutput(tab, 'sensitive-content ' + row.slice(0, i), 0);
      expect(JSON.stringify(prefix)).not.toContain('sensitive-content');
      service.observeOutput(tab, row.slice(i), prefix);
      expect(service.claudeDetails(tab)?.server, 'split at ' + i).toBe('noResult');
    }
  });

  it('isolates revisions and ignores incidental text, logins, attached sessions and other agents', () => {
    const service = TestBed.inject(AgentPermissionsService);
    service.observeOutput(session, 'Server: Enabled. Auto mode enabled. No result came back.', 0);
    expect(service.claudeDetails(session)?.server).toBeUndefined();
    service.observe([event('auto', 5, 8)]);
    service.observeOutput(session, "Auto mode can't check actions in this session", 0);
    const current = { ...session, runtimeRevision: 5 };
    expect(service.status(current)?.badge).toBe('AUTO');
    service.observeOutput(current, 'Auto mode server: Disabled (no result came back)', 0);
    expect(service.claudeDetails(current)?.server).toBe('noResult');
    expect(service.claudeDetails({ ...session, runtimeRevision: 6 })?.server).toBeUndefined();
    expect(service.claudeDetails({ ...session, accountLogin: true })).toBeNull();
    expect(service.claudeDetails({ ...session, command: 'claude attach abc' })).toBeNull();
    expect(service.claudeDetails({ ...session, agentType: 'codex' })).toBeNull();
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
        agentType === 'codex' ? 'AUTO?' : 'ALL?',
      );
      expect(service.status({ ...session, agentType, autoConfirm: false })).toBeNull();
    }
    for (const agentType of ['amp', 'pi', 'shell'] as const) {
      expect(service.status({ ...session, agentType })).toBeNull();
    }
  });

  it('labels saved settings consistently for agents without a runtime report', () => {
    const service = TestBed.inject(AgentPermissionsService);
    for (const agentType of ['codex', 'antigravity', 'grok', 'kimi', 'opencode', 'amp', 'pi'] as const) {
      for (const [approvalLevel, badge] of [['manual', 'MANUAL?'], ['auto', 'AUTO?'], ['full', 'ALL?']] as const) {
        const tab = { ...session, agentType, approvalLevel };
        expect(service.approvalState(tab)).toMatchObject({ source: 'launch', saved: approvalLevel, level: approvalLevel });
        expect(service.status(tab)?.badge).toBe(badge);
      }
    }
  });
});
