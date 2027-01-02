import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { I18nService } from './core/i18n/i18n.service';
import { AppStateService } from './core/services/app-state.service';
import { WorkspaceRepository } from './core/services/workspace.repository';
import type { TerminalExitEvent } from './core/services/terminal-gateway.service';
import { TerminalTabControlsComponent } from './terminal/terminal-tab-controls';
import { WorkspaceSidebarComponent } from './workspace/workspace-sidebar';

@Component({
  imports: [WorkspaceSidebarComponent, TerminalTabControlsComponent],
  template: `
    <app-workspace-sidebar [workspaces]="state.workspaces()"
      [activeWorkspaceId]="state.activeWorkspace()!.id" [activeTerminalId]="state.activeTerminal()!.id"
      (terminalSelected)="state.selectTerminal($event.terminalId)" />
    <app-terminal-tab-controls [terminal]="state.activeTerminal()!" />
  `,
})
class TerminalStatusView {
  readonly state = inject(AppStateService);
}

describe('terminal process exit', () => {
  let app: { handleTerminalExit(event: TerminalExitEvent): void };
  let state: AppStateService;
  beforeEach(async () => {
    vi.spyOn(App.prototype as unknown as { initialize(): Promise<void> }, 'initialize').mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [{ provide: WorkspaceRepository, useValue: { save: vi.fn().mockResolvedValue(undefined) } }] });
    TestBed.overrideComponent(App, { set: { template: '' } });
    await TestBed.compileComponents();
    app = TestBed.createComponent(App).componentInstance as unknown as typeof app;
    state = TestBed.inject(AppStateService);
    await state.createWorkspace('Linux project', '/tmp/project');
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps the sidebar and selected Codex toolbar in sync through a stale save and a real exit', () => {
    TestBed.inject(I18nService).setPreference('zh-CN');
    const codex = state.createTerminal({ agentType: 'codex', name: 'Codex CLI 17' })!;
    state.adoptTerminalRuntime(codex.id, 1);
    state.updateTerminalStatus(codex.id, 'IDLE');
    state.createTerminal({ agentType: 'codex', name: 'Codex CLI 24' });
    const fixture = TestBed.createComponent(TerminalStatusView);
    const root: HTMLElement = fixture.nativeElement;
    const workspace = state.activeWorkspace()!;
    state.applyExternalWorkspace({
      ...workspace,
      terminals: workspace.terminals.map(t =>
        t.id === codex.id ? { ...t, runtimeRevision: undefined, status: 'FAILED' } : t),
    });
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.workspace-agent-status[title="Codex CLI 17"]')!.click();
    const check = (status: string, label: string, tone: string) => {
      fixture.detectChanges();
      const icon = root.querySelector('.workspace-agent-status[aria-current="true"]');
      expect(icon?.getAttribute('aria-label')).toBe('Codex CLI 17: ' + label);
      expect(icon?.getAttribute('data-status')).toBe(status);
      const badge = root.querySelector('.terminal-status[role="status"]');
      expect(badge?.textContent?.trim()).toBe(label);
      expect(badge?.getAttribute('data-tone')).toBe(tone);
    };
    const exit = { terminalId: codex.id, exitCode: 1, success: false, intentional: false };
    app.handleTerminalExit({ ...exit, runtimeRevision: 0 });
    check('IDLE', '空闲', 'neutral');
    app.handleTerminalExit({ ...exit, runtimeRevision: 1 });
    check('FAILED', '失败', 'danger');
  });

  it.each([
    { intentional: true, expected: 'STOPPED' },
    { intentional: false, expected: 'FAILED' },
  ])('records $expected for an unsuccessful exit with intentional=$intentional', ({ intentional, expected }) => {
    const terminal = state.createTerminal({ agentType: 'shell' })!;
    app.handleTerminalExit({ terminalId: terminal.id, runtimeRevision: terminal.runtimeRevision ?? 0, exitCode: 1, success: false, intentional });
    expect(state.activeWorkspace()?.terminals.find((item) => item.id === terminal.id)?.status).toBe(expected);
  });
});
