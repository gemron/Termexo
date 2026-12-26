import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '../core/models/workspace.models';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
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
    expect(root.querySelector('.auto-confirm')).toBeTruthy();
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
    expect(root.querySelector('.model-slot, .handoff-action, .account-action')).toBeNull();
    expect(root.querySelector('.more-actions')).toBeTruthy();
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
