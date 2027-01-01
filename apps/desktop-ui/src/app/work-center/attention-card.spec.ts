import { TestBed } from '@angular/core/testing';
import { expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { AgentService } from '../core/services/agent.service';
import { AttentionCardComponent } from './attention-card';

it('distinguishes launch, switching, agent reports and stale quota without granting approval', () => {
  const fixture = TestBed.createComponent(AttentionCardComponent);
  const agent = TestBed.inject(AgentService);
  const permissions = TestBed.inject(AgentPermissionsService);
  TestBed.inject(I18nService).setPreference('en');
  const session = {
    id: 't',
    agentType: 'claude',
    profileId: 'other',
    model: 'default',
    approvalLevel: 'full',
  } as const;
  fixture.componentRef.setInput('terminal', session);
  fixture.componentRef.setInput('item', {
    agentType: 'claude',
    workspaceId: 'w',
    status: 'UNCONFIRMED',
  });
  vi.spyOn(agent, 'providerQuotas').mockReturnValue([
    {
      profileId: 'other',
      provider: 'test',
      profileName: 'Test plan',
      official: true,
      checkedAt: 20,
      lastSuccessAt: 10,
      entries: [{ label: 'hourly', unit: 'percent', percent: 88 }],
      status: 'stale',
      failure: 'timeout',
    },
  ]);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  expect(root.textContent).toContain('Startup setting only');
  expect(root.textContent).toContain('12%');
  expect(root.textContent).toContain('Stale');
  expect(root.textContent).toContain('Timed out');
  expect(root.textContent).toContain('may have been sent');
  expect(
    Array.from(root.querySelectorAll('button')).map((button) => button.textContent?.trim()),
  ).toEqual(['Go to original terminal', 'Refresh quota', 'Diagnose']);
  permissions.observe([
    {
      eventKey: 'e',
      terminalId: 't',
      agentType: 'claude',
      createdAt: 10,
      eventType: 'tool.started',
      detail: { permission_mode: 'acceptEdits', runtime_revision: 0 },
    },
  ]);
  fixture.detectChanges();
  expect(root.textContent).toContain('Agent reported acceptEdits');
  expect(root.textContent).toContain('Mode differs');
  fixture.componentRef.setInput('now', 1000);
  permissions.observe([
    {
      eventKey: 'plan',
      terminalId: 't',
      agentType: 'claude',
      createdAt: 900,
      eventType: 'tool.started',
      detail: { permission_mode: 'plan', runtime_revision: 0 },
    },
  ]);
  fixture.detectChanges();
  expect(root.textContent).toContain('Agent reported plan · Just now');
  expect(root.textContent).toContain('Mode differs');
  fixture.componentRef.setInput('now', 60_900);
  fixture.detectChanges();
  expect(root.textContent).toContain('1 min ago');
  permissions.beginModeSwitch(session as never);
  fixture.detectChanges();
  expect(root.textContent).toContain('Unconfirmed');
  fixture.componentRef.setInput('terminal', { ...session, agentType: 'opencode' });
  fixture.detectChanges();
  expect(root.textContent).toContain('Startup setting only');
});

it('shows the exhausted window even when the first limit still has capacity', () => {
  const fixture = TestBed.createComponent(AttentionCardComponent);
  TestBed.inject(I18nService).setPreference('en');
  const result = fixture.componentInstance['amount']({
    profileId: 'local',
    provider: 'test',
    profileName: 'Local',
    official: true,
    checkedAt: 10,
    entries: [
      { label: 'hourly', unit: 'percent', percent: 20 },
      { label: 'weekly', unit: 'percent', total: 500, remaining: 0, percent: 100 },
    ],
    status: 'exhausted',
  });
  expect(result).toContain('0%');
  expect(result).not.toContain('80%');
});
