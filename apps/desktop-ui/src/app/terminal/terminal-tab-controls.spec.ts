import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '../core/models/workspace.models';
import { APPROVAL_AGENT_ORDER } from '../core/models/approval.models';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { I18nService } from '../core/i18n/i18n.service';
import { TerminalModelService } from '../core/services/terminal-model.service';
import { AgentStartupService } from '../core/services/agent-startup.service';
import { TerminalTabControlsComponent } from './terminal-tab-controls';

function mount(overrides: Partial<TerminalSession> = {}) {
  const fixture = TestBed.createComponent(TerminalTabControlsComponent);
  const session: TerminalSession = {
    id: 'a', name: 'Review', agentType: 'codex', model: 'Model A', status: 'IDLE',
    workingDirectory: '/project', shell: 'sh', branch: 'main', ...overrides,
  };
  const update = (changes: Partial<TerminalSession>) => {
    fixture.componentRef.setInput('terminal', { ...session, ...changes });
    fixture.detectChanges();
  };
  update({});
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, root, controls: fixture.componentInstance, update };
}

describe('Terminal session toolbar', () => {
  it('reflects the running model and effort without submitting changes or leaking to other tabs', async () => {
    const { fixture, controls, root, update } = mount({ model: 'gpt-6.3-astra', effort: 'high' });
    const changes = vi.fn();
    controls.tuningChanged.subscribe(changes);
    const reports = TestBed.inject(TerminalModelService);
    const report = (effort: string) => {
      reports.observeHook(controls.terminal(), {
        eventKey: 'live', eventType: 'agent.thinking', createdAt: Date.now(),
        agentType: 'codex', terminalId: 'a',
        detail: { runtime_revision: 0, model: 'gpt-6.2-sol', reasoning_effort: effort },
      });
      fixture.detectChanges();
    };
    const model = () => root.querySelector('.terminal-model')?.textContent;
    const effort = () => root.querySelector('.effort-value')?.textContent;
    const select = () => root.querySelector<HTMLSelectElement>('.effort-field select');
    report('low');
    expect(model()).toContain('gpt-6.2-sol');
    expect(effort()).toContain('low');
    root.querySelector<HTMLButtonElement>('.tuning-trigger')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(select()?.value).toBe('low');
    report('medium');
    expect(effort()).toContain('medium');
    await fixture.whenStable();
    expect(select()?.value).toBe('medium');
    select()!.value = 'high';
    select()!.dispatchEvent(new Event('change'));
    update({ status: 'COMPLETED' });
    await fixture.whenStable();
    expect(select()?.value).toBe('high');
    expect(changes).not.toHaveBeenCalled();
    update({ id: 'another' });
    expect(model()).toContain('gpt-6.3-astra');
    expect(effort()).toContain('high');
    expect(select()).toBeNull();
    update({});
    expect(effort()).toContain('medium');
    update({ runtimeRevision: 1 });
    expect(model()).toContain('gpt-6.3-astra');
    expect(effort()).toContain('high');
  });

  it('edits tuning explicitly, locks busy sessions and hides unsupported controls', async () => {
    const { fixture, root, controls, update } = mount({ model: 'gpt-6.3-astra', effort: 'high', fastMode: true });
    const changes = vi.fn();
    controls.tuningChanged.subscribe(changes);
    const button = (s: string) => root.querySelector<HTMLButtonElement>(s)!;
    expect(button('.tuning-trigger').textContent).toContain('Fast');
    button('.tuning-trigger').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(button('[data-testid="apply-tuning"]').disabled).toBe(true);
    button('[data-speed="standard"]').click();
    const select = root.querySelector<HTMLSelectElement>('.effort-field select')!;
    select.value = 'xhigh';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    button('[data-testid="apply-tuning"]').click();
    fixture.detectChanges();
    expect(changes).toHaveBeenCalledWith({ terminalId: 'a', effort: 'xhigh', fastMode: false });
    update({ agentType: 'kimi', status: 'RUNNING', effort: 'on' });
    button('.tuning-trigger').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector<HTMLSelectElement>('.effort-field select')?.disabled).toBe(true);
    expect(root.querySelector('.fast-field')).toBeNull();
    expect(root.querySelector('[data-testid="apply-tuning"]')).toBeNull();
    update({ id: 's', agentType: 'shell' });
    expect(root.querySelector('.tuning-trigger')).toBeNull();
    expect(root.querySelector('.tuning-popover')).toBeNull();
  });

  it('replaces the idle status only on the receiving tab and restores it when delivery ends', () => {
    const { fixture, root, update } = mount();
    const startup = TestBed.inject(AgentStartupService);
    const status = () => root.querySelector('.status-slot .terminal-status');
    const progress = () => root.querySelector('.status-slot app-handoff-progress');
    startup.arm('b', {
      handoff: { target: 'Codex CLI', startedAt: Date.now(), embedded: false },
      submit: vi.fn(), confirm: vi.fn(), onFailed: vi.fn(),
    });
    fixture.detectChanges();
    expect(progress()).toBeNull();
    expect(status()).not.toBeNull();
    update({ id: 'b' });
    expect(progress()?.textContent).toContain('Codex CLI');
    expect(status()).toBeNull();
    update({ id: 'b', status: 'WAITING_APPROVAL' });
    expect(progress()).toBeNull();
    expect(status()?.getAttribute('data-tone')).toBe('attention');
    update({ id: 'a' });
    expect(progress()).toBeNull();
    update({ id: 'b' });
    expect(progress()).not.toBeNull();
    startup.cancel('b');
    fixture.detectChanges();
    expect(progress()).toBeNull();
    expect(status()).not.toBeNull();
  });

  it('routes shortcuts to the displayed terminal after a tab change', () => {
    const { controls, root, update } = mount();
    const select = vi.fn(), model = vi.fn(), focus = vi.fn(), handoff = vi.fn();
    controls.selected.subscribe(select);
    controls.modelRequested.subscribe(model);
    controls.focusRequested.subscribe(focus);
    controls.handoffRequested.subscribe(handoff);
    update({ id: 'b', name: 'Fix', model: 'Model B', status: 'WAITING_INPUT', autoConfirm: true });
    expect(root.querySelector('.session-name')?.textContent).toContain('Fix');
    expect(root.querySelector('.terminal-model')?.textContent).toContain('Model B');
    expect(root.querySelector('[role=status]')?.getAttribute('data-tone')).toBe('attention');
    expect(root.querySelector('[data-testid="terminal-approval-switch"]')?.getAttribute('data-level')).toBe('auto');
    for (const button of ['session-name', 'terminal-model', 'quick-focus-btn', 'handoff-action']) {
      root.querySelector<HTMLButtonElement>('.' + button)!.click();
    }
    for (const callback of [select, model, focus, handoff]) expect(callback).toHaveBeenCalledWith('b');
  });

  it('uses the pane tab as the visible title and keeps menu IDs scoped to the terminal', () => {
    const { fixture, root } = mount({ id: 'second', name: 'Review' });
    fixture.componentRef.setInput('inPane', true);
    fixture.detectChanges();
    expect(root.querySelector('.session-name')).toBeNull();
    expect(root.querySelector('.session-bar')?.getAttribute('aria-label')).toContain('Review');
    const button = root.querySelector<HTMLButtonElement>('.more-actions')!;
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-controls')).toBe('terminal-session-actions-second');
    expect(root.querySelector('#terminal-session-actions-second .menu-summary')?.textContent).toContain('Review');
  });

  it('hides the duplicate title on stacked phone layouts while keeping status and actions', () => {
    const { fixture, root } = mount({ id: 'phone-1', name: 'Codex CLI 17' });
    fixture.componentRef.setInput('hideName', true);
    fixture.detectChanges();
    expect(root.querySelector('.session-name')).toBeNull();
    expect(root.querySelector('.terminal-status')).not.toBeNull();
    expect(root.querySelector('.quick-focus-btn')).not.toBeNull();
    expect(root.querySelector('.more-actions')).not.toBeNull();
  });

  it('shows last observed Auto information in the session menu, without account paths or raw PTY text', () => {
    const { fixture, root, controls, update } = mount({ agentType: 'claude', accountProfileId: 'other', profileId: 'custom' });
    fixture.componentRef.setInput('accountProfiles', [
      { agentType: 'claude', id: 'other', name: 'Personal', configDir: 'private-directory' },
    ]);
    fixture.componentRef.setInput('modelProfiles', [
      { id: 'custom', claudeBaseUrl: 'https://example.test/private-url' },
    ]);
    root.querySelector<HTMLButtonElement>('.more-actions')!.click();
    fixture.detectChanges();
    const menu = () => root.querySelector('[data-testid="claude-permission-details"]');
    expect(menu()?.textContent).toContain('/status');
    expect(menu()?.textContent).not.toContain('private-directory');
    expect(menu()?.textContent).not.toContain('private-url');
    expect(menu()?.textContent).toMatch(/Custom endpoint|自定义接口/);
    const permissions = TestBed.inject(AgentPermissionsService);
    permissions.observeOutput(controls.terminal(), 'Auto mode server: Disabled (no result came back) sensitive-content', 0);
    fixture.detectChanges();
    expect(menu()?.querySelector('dd.attention')).toBeTruthy();
    expect(menu()?.textContent).not.toContain('sensitive-content');
    expect(root.querySelector('.auto-confirm')).toBeNull();
    update({ id: 'different', agentType: 'codex' });
    expect(menu()).toBeNull();
    update({ agentType: 'claude', command: 'claude attach abc' });
    expect(menu()).toBeNull();
    expect(root.querySelector('.auto-confirm')?.textContent).toBe('LIVE');
  });

  it('keeps read-only model labels and omits irrelevant controls for a shell', () => {
    const { root, update } = mount({ agentType: 'antigravity' });
    expect(root.querySelector('.model-readout')?.textContent).toContain('Model A');
    expect(root.querySelector('button.terminal-model')).toBeNull();
    update({ agentType: 'shell', model: '' });
    expect(root.querySelector('.model-slot, .approval-slot, .handoff-action, .account-action')).toBeNull();
    expect(root.querySelector('.more-actions')).toBeTruthy();
  });

  it('does not report the global full default for a legacy CLI', () => {
    const { fixture, root, controls } = mount({ agentType: 'antigravity', command: 'agy' });
    const changed = vi.fn();
    controls.approvalChanged.subscribe(changed);
    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="terminal-approval-switch"]')!;
    expect(trigger.getAttribute('data-level')).toBeNull();
    trigger.click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="approval-option-full"]')!.click();
    expect(changed).toHaveBeenCalledWith({ terminalId: 'a', level: 'full' });
  });

  it('lets the user switch approval from the terminal toolbar and open global settings', () => {
    const { fixture, root, controls, update } = mount({
      id: 'c1',
      agentType: 'claude',
      profileId: 'glm',
      approvalLevel: 'auto',
    });
    fixture.componentRef.setInput('modelProfiles', [
      { id: 'glm', claudeBaseUrl: 'https://open.bigmodel.cn/api/anthropic' },
    ]);
    fixture.detectChanges();
    const changed = vi.fn();
    const openGlobal = vi.fn();
    controls.approvalChanged.subscribe(changed);
    controls.approvalSettingsRequested.subscribe(openGlobal);

    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="terminal-approval-switch"]')!;
    expect(trigger.getAttribute('data-level')).toBe('auto');
    trigger.click();
    fixture.detectChanges();

    const menu = root.querySelector('[data-testid="terminal-approval-menu"]')!;
    expect(menu.textContent).toContain('--dangerously-skip-permissions');
    expect(menu.querySelector('[data-level="auto"] code')?.textContent).toBe('--permission-mode auto');
    expect(menu.querySelector('[data-level="native"] code')).toBeNull();
    expect(menu.textContent).toContain('--permission-mode acceptEdits');
    expect(menu.textContent).toContain('--permission-mode manual');

    menu.querySelector<HTMLButtonElement>('[data-testid="approval-option-full"]')!.click();
    fixture.detectChanges();
    expect(changed).toHaveBeenCalledWith({ terminalId: 'c1', level: 'full' });
    expect(root.querySelector('[data-testid="terminal-approval-menu"]')).toBeNull();

    trigger.click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="approval-open-global"]')!.click();
    fixture.detectChanges();
    expect(openGlobal).toHaveBeenCalledTimes(1);

    update({ id: 'c2', agentType: 'codex', approvalLevel: 'full' });
    const codexTrigger = root.querySelector<HTMLButtonElement>('[data-testid="terminal-approval-switch"]')!;
    expect(codexTrigger.getAttribute('data-level')).toBe('full');
    codexTrigger.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="terminal-approval-menu"]')?.textContent).toContain(
      '--dangerously-bypass-approvals-and-sandbox',
    );
  });

  it('shows the mode reported by Claude while keeping native settings selected for the next launch', () => {
    const { fixture, root } = mount({ agentType: 'claude', approvalLevel: 'native' });
    TestBed.inject(AgentPermissionsService).observe([{
      agentType: 'claude', terminalId: 'a', eventKey: 'auto', eventType: 'tool.started',
      createdAt: 1, detail: { runtime_revision: 0, permission_mode: 'auto' },
    }]);
    fixture.detectChanges();
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    expect(trigger.dataset['level']).toBe('auto');
    trigger.click();
    fixture.detectChanges();
    expect(root.querySelector('.approval-summary')?.textContent).toContain('auto');
    expect(root.querySelector('.approval-option.active')?.getAttribute('data-level')).toBe('native');
    expect(root.querySelector('.approval-reapply')).toBeNull();
  });

  it('follows a native switch on GLM and lets the user reapply the saved level in both menus', () => {
    const { fixture, root, controls } = mount({
      agentType: 'claude', approvalLevel: 'full', runtimeRevision: 3, profileId: 'glm',
    });
    fixture.componentRef.setInput('modelProfiles', [{ id: 'glm', claudeBaseUrl: 'https://glm.example/api' }]);
    const permissions = TestBed.inject(AgentPermissionsService);
    const report = (mode: string, at: number) => {
      permissions.observe([{
        agentType: 'claude', terminalId: 'a', eventKey: String(at), eventType: 'tool.started',
        createdAt: at, detail: { runtime_revision: 3, permission_mode: mode },
      }]);
      fixture.detectChanges();
    };
    const changed = vi.fn();
    controls.approvalChanged.subscribe(changed);
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    const pickFull = () => {
      trigger.click();
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('[data-testid="approval-option-full"]')!.click();
      fixture.detectChanges();
    };
    report('bypassPermissions', 1);
    expect(trigger.dataset['level']).toBe('full');
    pickFull();
    expect(changed).not.toHaveBeenCalled();
    permissions.beginModeSwitch(controls.terminal());
    fixture.detectChanges();
    expect(trigger.dataset['source']).toBe('pending');
    expect(trigger.dataset['level']).toBeUndefined();
    permissions.observeModeFooter(controls.terminal(), permissions.pendingModeSwitch(controls.terminal())!, 'auto');
    fixture.detectChanges();
    expect(trigger.dataset['source']).toBe('screen');
    const i18n = TestBed.inject(I18nService);
    expect(trigger.textContent?.trim()).toBe(i18n.t('approval.short.auto'));
    expect(trigger.title).toContain(i18n.t('approval.screen', { mode: 'auto' }));
    report('auto', 2);
    expect(trigger.dataset['source']).toBe('reported');
    expect(trigger.dataset['level']).toBe('auto');
    trigger.click();
    fixture.detectChanges();
    const menu = root.querySelector('.terminal-approval-menu')!;
    expect(menu.querySelector('.approval-summary')?.textContent).toContain('auto');
    expect(menu.querySelector('.approval-option.active')?.getAttribute('data-level')).toBe('auto');
    expect(menu.querySelector('[data-level="full"] .approval-reapply')).toBeTruthy();
    menu.querySelector<HTMLButtonElement>('[data-level="full"]')!.click();
    fixture.detectChanges();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ terminalId: 'a', level: 'full' });
    permissions.beginModeSwitch(controls.terminal());
    permissions.observeModeFooter(controls.terminal(), permissions.pendingModeSwitch(controls.terminal())!, 'acceptEdits');
    fixture.detectChanges();
    expect(trigger.textContent?.trim()).toBe(i18n.t('approval.short.acceptEdits'));
    expect(trigger.title).toContain(i18n.t('approval.screen', { mode: 'acceptEdits' }));
    report('acceptEdits', 3);
    expect(trigger.textContent?.trim()).toBe(i18n.t('approval.short.acceptEdits'));
    root.querySelector<HTMLButtonElement>('.more-actions')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.compact-approval-pills [aria-checked="true"]')?.getAttribute('data-level')).toBe('acceptEdits');
    root.querySelector<HTMLButtonElement>('.compact-approval-pills [data-level="full"]')!.click();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith({ terminalId: 'a', level: 'full' });
  });

  it('uses the default endpoint for old or missing profiles but not explicitly native launches', () => {
    const { fixture, root, update } = mount({ agentType: 'claude' });
    fixture.componentRef.setInput('modelProfiles', [
      { id: 'old', claudeEnabled: false },
      { id: 'glm', isDefault: true, claudeEnabled: true, claudeBaseUrl: 'https://glm.example/api' },
    ]);
    for (const profileId of [undefined, 'deleted', 'old', CLI_NATIVE_PROFILE_ID]) {
      update({ id: profileId ?? 'legacy', profileId });
      root.querySelector<HTMLButtonElement>('.approval-switch')!.click();
      fixture.detectChanges();
      const flag = root.querySelector('.approval-option[data-level="auto"] code')?.textContent;
      expect(flag).toBe('--permission-mode auto');
      expect(root.querySelector('.approval-option[data-level="auto"]')?.textContent?.includes('/status'))
        .toBe(profileId !== CLI_NATIVE_PROFILE_ID);
    }
  });

  it('preserves a legacy deny-without-asking choice and explains its effect in both menus', () => {
    const { root, fixture } = mount({ agentType: 'claude', claudePermissionMode: 'dontAsk' });
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    expect(trigger.textContent).toContain('dontAsk');
    expect(trigger.dataset['level']).toBeUndefined();
    trigger.click();
    fixture.detectChanges();
    const warning = root.querySelector('.approval-warning')?.textContent;
    expect(warning).toBeTruthy();
    expect(trigger.title).toContain(warning);
    expect(root.querySelector('.approval-option.active')).toBeNull();
    root.querySelector<HTMLButtonElement>('.more-actions')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.permission-details .attention')?.textContent).toBe(warning);
  });

  it('explains an approval request during confirmed bypass without diagnosing an unreported session', () => {
    const { root, fixture, update } = mount({
      agentType: 'claude', status: 'WAITING_APPROVAL', approvalLevel: 'full',
    });
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    const setting = 'permissions.blockReadsOutsideWorkingDirectories';
    expect(trigger.dataset['attention']).toBe('prompt');
    expect(trigger.title).not.toContain(setting);
    TestBed.inject(AgentPermissionsService).observe([{
      agentType: 'claude', terminalId: 'a', eventKey: 'approval', eventType: 'approval.required',
      createdAt: 1, detail: { runtime_revision: 0, permission_mode: 'bypassPermissions', tool_name: 'Bash' },
    }]);
    fixture.detectChanges();
    expect(trigger.title).toContain(setting);
    expect(trigger.title).toContain('/permissions');
    expect(trigger.dataset['source']).toBe('reported');
    trigger.click();
    fixture.detectChanges();
    expect(root.querySelector('.terminal-approval-menu .approval-warning')?.textContent).toContain(setting);
    root.querySelector<HTMLButtonElement>('.more-actions')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.terminal-session-menu .approval-warning')?.textContent).toContain(setting);
    update({ status: 'IDLE' });
    expect(trigger.title).not.toContain(setting);
    expect(trigger.dataset['attention']).toBeUndefined();
    expect(root.querySelector('.approval-warning')).toBeNull();
  });

  it('shows a native mode without claiming a mapped approval level', () => {
    const { controls, fixture, root, update } = mount({ agentType: 'claude', approvalLevel: 'full' });
    const permissions = TestBed.inject(AgentPermissionsService);
    const trigger = root.querySelector<HTMLElement>('.approval-switch')!;
    for (const [agentType, mode] of [
      ['claude', 'plan'], ['claude', 'dontAsk'], ['codex', 'default'], ['grok', 'always-approve'],
    ] as const) {
      update({ id: mode, agentType });
      permissions.observe([{
        agentType, terminalId: controls.terminal().id, eventKey: mode, eventType: 'tool.started',
        createdAt: 1, detail: { runtime_revision: 0, permission_mode: mode },
      }]);
      fixture.detectChanges();
      expect(trigger.textContent).toContain(mode);
      expect(trigger.dataset['level']).toBeUndefined();
      expect(trigger.dataset['source']).toBe('reported');
    }
  });

  it('keeps the Grok runtime mode and its saved startup choice distinct in both menus', () => {
    const { root, fixture } = mount({ agentType: 'grok', approvalLevel: 'full' });
    const permissions = TestBed.inject(AgentPermissionsService);
    permissions.observe([{
      agentType: 'grok', terminalId: 'a', eventKey: 'g', eventType: 'tool.started',
      createdAt: 1, detail: { runtime_revision: 0, permission_mode: 'ask' },
    }]);
    fixture.detectChanges();
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    expect(trigger.textContent).toContain('ask');
    trigger.click();
    fixture.detectChanges();
    expect(root.querySelector('.approval-summary')?.textContent).toContain('Ctrl+O');
    expect(root.querySelector('[data-level="full"] .approval-reapply')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('.more-actions')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.terminal-session-menu .approval-summary')?.textContent).toContain('ask');
    expect(root.querySelector('.terminal-session-menu .approval-summary')?.textContent).toContain('Ctrl+O');
  });

  it.each(APPROVAL_AGENT_ORDER)('marks unconfirmed %s settings as launch choices and allows explicit reapplication', agentType => {
    const { fixture, root, controls } = mount({ agentType, approvalLevel: 'manual' });
    const changed = vi.fn();
    controls.approvalChanged.subscribe(changed);
    const trigger = root.querySelector<HTMLButtonElement>('.approval-switch')!;
    expect(trigger.dataset['source']).toBe('launch');
    expect(trigger.textContent).toContain('·');
    trigger.click();
    fixture.detectChanges();
    const option = root.querySelector<HTMLButtonElement>('[data-testid="approval-option-manual"]')!;
    expect(option.querySelector('.approval-reapply')).toBeTruthy();
    option.click();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ terminalId: 'a', level: 'manual' });
  });

  it('keeps completion separate from explicit remote termination', () => {
    const { fixture, root, controls } = mount({ status: 'COMPLETED' });
    const confirmed = vi.fn(), closed = vi.fn();
    controls.completionConfirmed.subscribe(confirmed);
    controls.closeRequested.subscribe(closed);
    fixture.componentRef.setInput('remote', true);
    root.querySelector<HTMLButtonElement>('.confirm-completion')!.click();
    expect(confirmed).toHaveBeenCalledWith('a');
    const trigger = root.querySelector<HTMLButtonElement>('.more-actions')!;
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(closed).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('#terminal-session-actions .close-terminal')!.click();
    fixture.detectChanges();
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ terminalId: 'a' }));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
