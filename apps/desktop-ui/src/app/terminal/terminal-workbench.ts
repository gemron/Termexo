import { Component, computed, input, output, type TemplateRef, viewChildren } from '@angular/core';

import { AccountProfile, ManagedAgentType, terminalAccountName } from '../core/models/agent.models';
import { terminalCommonAction, type CommonActionTerminalRequest } from '../core/models/common-action';
import {
  AgentType,
  type CommonAction,
  DEFAULT_TERMINAL_GRID_DIMENSION,
  LayoutMode,
  normalizeTerminalGridDimension,
  TerminalSession,
  TerminalStatus,
  Workspace,
} from '../core/models/workspace.models';
import { WorkspaceOnboardingComponent } from '../workspace/workspace-onboarding';
import { DEFAULT_TERMINAL_FONT_NAME } from './terminal-font';
import { TerminalPanelComponent } from './terminal-panel';
import type { TerminalCloseRequest } from './terminal-close-request';

@Component({
  selector: 'app-terminal-workbench',
  imports: [WorkspaceOnboardingComponent, TerminalPanelComponent],
  templateUrl: './terminal-workbench.html',
  styleUrl: './terminal-workbench.scss',
})
export class TerminalWorkbenchComponent {
  private readonly panels = viewChildren(TerminalPanelComponent);
  readonly terminals = input.required<TerminalSession[]>();
  readonly commonActions = input<CommonAction[]>([]);
  readonly commonActionBusy = input(false);
  readonly commonActionRequested = output<CommonActionTerminalRequest>();
  /** Passed to each panel so a reconnecting terminal can rebuild its launch environment. */
  readonly workspaceId = input('');
  readonly workspace = input<Pick<Workspace, 'name' | 'projectPath'> | null>(null);
  readonly layout = input.required<LayoutMode>();
  readonly activeTerminalId = input<string | null>(null);
  readonly activeGitBranch = input('');
  readonly visibleTerminalIds = input<string[]>([]);
  readonly tabNamedTerminalId = input<string | null>(null);
  readonly terminalFillsLayout = input(false);
  readonly focusMode = input(false);
  readonly windowControlsTemplate = input<TemplateRef<unknown> | null>(null);
  readonly layoutRevision = input(0);
  readonly terminalFontSize = input(12);
  readonly terminalFontName = input(DEFAULT_TERMINAL_FONT_NAME);
  readonly themeColor = input<string>();
  /** Resolves each terminal's account into the name its panel shows. */
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly gridColumns = input(DEFAULT_TERMINAL_GRID_DIMENSION);
  readonly gridRows = input(DEFAULT_TERMINAL_GRID_DIMENSION);

  readonly terminalSelected = output<string>();
  readonly terminalClosed = output<TerminalCloseRequest>();
  readonly terminalFocusRequested = output<string>();
  readonly terminalLayoutFillRequested = output<string>();
  /** Which of the empty state's launch options was picked; the host opens it. */
  readonly launchRequested = output<AgentType>();
  readonly installRequested = output<ManagedAgentType>();
  readonly terminalStatusChanged = output<{ terminalId: string; status: TerminalStatus }>();
  readonly terminalRuntimeAttached = output<{ terminalId: string; runtimeRevision: number }>();
  readonly terminalCompletionConfirmed = output<string>();
  readonly terminalRenamed = output<{ terminalId: string; name: string }>();
  readonly linkOpenFailed = output<string>();
  readonly terminalModelSwitchRequested = output<string>();
  readonly terminalAccountSwitchRequested = output<string>();
  readonly accountLoginRetryRequested = output<string>();
  readonly terminalInput = output<{ terminalId: string; data: string }>();
  readonly terminalOutput = output<{ terminalId: string; data: string }>();

  protected readonly renderedGridColumns = computed(() =>
    Math.min(
      normalizeTerminalGridDimension(this.gridColumns()),
      Math.max(1, this.visibleTerminalIds().length),
    ),
  );
  protected readonly renderedGridRows = computed(() =>
    Math.min(
      normalizeTerminalGridDimension(this.gridRows()),
      Math.max(1, Math.ceil(this.visibleTerminalIds().length / this.renderedGridColumns())),
    ),
  );

  protected isVisible(terminalId: string): boolean {
    return this.visibleTerminalIds().includes(terminalId);
  }

  focusActiveTerminal(): void {
    this.panels().find((panel) => panel.active() && panel.visible())?.focus();
  }

  renameActiveTerminal(): void {
    this.panels().find((panel) => panel.active() && panel.visible())?.startRename();
  }

  protected accountName(terminal: TerminalSession): string {
    return terminalAccountName(
      this.accountProfiles(),
      terminal.agentType,
      terminal.accountProfileId,
    );
  }

  protected commonAction(terminal: TerminalSession): CommonAction | undefined {
    return terminalCommonAction(terminal, this.commonActions());
  }
}
