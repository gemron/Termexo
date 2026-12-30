import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  APPROVAL_AGENT_ORDER,
  APPROVAL_LEVELS,
  DEFAULT_APPROVAL_LEVEL,
  customAnthropicEndpoint,
  savedTerminalApprovalLevel,
  agentApprovalOption,
  agentApprovalOptions,
  parseApprovalLevel,
  resolveTerminalApprovalLevel,
} from '../models/approval.models';
import { ApprovalSettingsService } from './approval-settings.service';

describe('Approval levels & global settings', () => {
  beforeEach(() => {
    localStorage.removeItem('termexo.defaultApprovalLevel');
  });

  it('defaults to full auto-approval and persists changes locally', async () => {
    const service = TestBed.inject(ApprovalSettingsService);
    expect(DEFAULT_APPROVAL_LEVEL).toBe('full');
    expect(service.defaultLevel()).toBe('full');

    expect(await service.setDefaultLevel('auto')).toBe(true);
    expect(service.defaultLevel()).toBe('auto');
    expect(localStorage.getItem('termexo.defaultApprovalLevel')).toBe('auto');

    expect(await service.setDefaultLevel('manual')).toBe(true);
    expect(service.defaultLevel()).toBe('manual');
    expect(localStorage.getItem('termexo.defaultApprovalLevel')).toBe('manual');
  });

  it('keeps shared defaults separate from Claude-only modes on all endpoints', () => {
    expect(APPROVAL_AGENT_ORDER).toHaveLength(8);
    expect(APPROVAL_LEVELS).toEqual(['full', 'auto', 'manual']);

    for (const agent of APPROVAL_AGENT_ORDER) {
      for (const level of APPROVAL_LEVELS) {
        const opt = agentApprovalOption(agent, level);
        expect(opt.level).toBe(level);
        expect(opt.detailKey).toContain(`approval.agent.${agent}.`);
        expect(opt.flagHint.length).toBeGreaterThan(0);
      }
    }

    expect(agentApprovalOption('claude', 'full').flagHint).toBe('--dangerously-skip-permissions');
    expect(agentApprovalOption('claude', 'auto', false).flagHint).toBe('--permission-mode auto');
    expect(agentApprovalOption('claude', 'auto', true).flagHint).toBe('--permission-mode auto');
    expect(agentApprovalOption('claude', 'native', true).flagHint).toBe('');
    expect(agentApprovalOption('claude', 'acceptEdits', false).flagHint).toBe('--permission-mode acceptEdits');
    expect(agentApprovalOptions('codex').map(o => o.level)).toEqual(APPROVAL_LEVELS);
    expect(parseApprovalLevel('native')).toBeUndefined();
    expect(parseApprovalLevel('acceptEdits')).toBeUndefined();
    expect(agentApprovalOption('claude', 'manual').flagHint).toBe('--permission-mode manual');

    expect(agentApprovalOption('codex', 'full').flagHint).toBe(
      '--dangerously-bypass-approvals-and-sandbox',
    );
    expect(agentApprovalOption('codex', 'auto').flagHint).toBe('--approve-for-me');
    expect(agentApprovalOption('codex', 'manual').flagHint).toBe('--ask-for-approval on-request');

    expect(agentApprovalOption('antigravity', 'auto').flagHint).toBe('--mode accept-edits');
    expect(agentApprovalOption('grok', 'auto').flagHint).toBe('--permission-mode auto');
    expect(agentApprovalOption('kimi', 'auto').flagHint).toBe('--yolo');
    expect(agentApprovalOption('opencode', 'full').flagHint).toBe('--auto');
    expect(agentApprovalOption('amp', 'full').flagHint).toBe('amp.dangerouslyAllowAll: true');
    expect(agentApprovalOption('pi', 'full').flagHint).not.toContain('--approve');
    expect(agentApprovalOption('pi', 'manual').flagHint).not.toContain('--no-approve');
  });

  it('does not infer a permission grant from quoted text, project trust or a global preference', () => {
    expect(savedTerminalApprovalLevel({ agentType: 'pi', command: 'pi --approve' })).toBeUndefined();
    expect(savedTerminalApprovalLevel({ agentType: 'claude', command: "claude -- 'explain --dangerously-skip-permissions'" })).toBeUndefined();
    expect(savedTerminalApprovalLevel({ agentType: 'kimi', command: 'kimi --auto-update' })).toBeUndefined();
    expect(savedTerminalApprovalLevel({ agentType: 'opencode', command: 'opencode -- explain --auto' })).toBeUndefined();
    expect(savedTerminalApprovalLevel({ agentType: 'codex', command: 'codex --config=--dangerously-bypass-approvals-and-sandbox' })).toBeUndefined();
    expect(resolveTerminalApprovalLevel({ agentType: 'antigravity', autoConfirm: false })).toBe('manual');
    expect(customAnthropicEndpoint('https://api.anthropic.com/v1')).toBe(false);
    expect(customAnthropicEndpoint('https://open.bigmodel.cn/api/anthropic')).toBe(true);
  });

  it('prefers saved approvalLevel and infers legacy permissions cleanly', () => {
    expect(
      resolveTerminalApprovalLevel({ agentType: 'claude', approvalLevel: 'manual', autoConfirm: true }),
    ).toBe('manual');
    expect(resolveTerminalApprovalLevel({ agentType: 'claude', autoConfirm: true })).toBe('auto');
    expect(
      resolveTerminalApprovalLevel({ agentType: 'claude', command: 'claude --dangerously-skip-permissions' }),
    ).toBe('full');
    expect(resolveTerminalApprovalLevel({ agentType: 'grok', autoConfirm: true })).toBe('full');
    expect(resolveTerminalApprovalLevel({ agentType: 'codex', autoConfirm: true })).toBe('auto');
    expect(resolveTerminalApprovalLevel({ agentType: 'kimi', command: 'kimi --yolo' })).toBe('auto');
    expect(resolveTerminalApprovalLevel({ agentType: 'pi', command: 'pi --no-approve' })).toBe('manual');
    expect(resolveTerminalApprovalLevel({ agentType: 'amp' })).toBe('manual');
  });
});
