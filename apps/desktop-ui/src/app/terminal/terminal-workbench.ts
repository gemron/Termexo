import { Component, computed, inject, input, output, signal, viewChildren } from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { ManagedAgentType } from '../core/models/agent.models';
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
import type { TerminalPreviewPage, TerminalStackTab } from './terminal-card-preview';
import { DEFAULT_TERMINAL_FONT_NAME } from './terminal-font';
import { TerminalPanelComponent } from './terminal-panel';
import type { TerminalScreenSnapshot } from './terminal-screen-snapshot';
import type { TerminalCloseRequest } from './terminal-close-request';

@Component({
  selector: 'app-terminal-workbench',
  imports: [WorkspaceOnboardingComponent, TerminalPanelComponent, TranslatePipe],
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
  protected readonly restore = inject(TerminalRestoreService);
  protected readonly readyTerminals = computed(() =>
    this.terminals().filter(terminal => !this.restore.state(terminal)),
  );
  protected readonly pendingPanes = computed(() =>
    this.terminals().filter(terminal =>
      this.restore.state(terminal) && this.visibleTerminalIds().includes(terminal.id)),
  );
  readonly autoFocusEnabled = input(true);
  readonly layoutExpanded = input(false);
  readonly layoutRevision = input(0);
  readonly terminalFontSize = input(12);
  readonly terminalFontName = input(DEFAULT_TERMINAL_FONT_NAME);
  readonly themeColor = input<string>();
  readonly gridColumns = input(DEFAULT_TERMINAL_GRID_DIMENSION);
  readonly gridRows = input(DEFAULT_TERMINAL_GRID_DIMENSION);
  readonly sessionMenuOpen = input(false);
  readonly previewPage = input<TerminalPreviewPage | null>(null);
  readonly switcherStack = input<TerminalStackTab[]>([]);

  readonly terminalSelected = output<string>();
  readonly terminalClosed = output<TerminalCloseRequest>();
  readonly terminalFocusRequested = output<string>();
  readonly terminalLayoutFillRequested = output<string>();
  readonly terminalCompletionConfirmed = output<string>();
  readonly terminalRenamed = output<{ terminalId: string; name: string }>();
  readonly terminalModelSwitchRequested = output<string>();
  readonly terminalSessionMenuRequested = output<HTMLButtonElement>();
  readonly terminalSwapRequested = output<{ sourceId: string; targetId: string }>();
  /** Which of the empty state's launch options was picked; the host opens it. */
  readonly launchRequested = output<AgentType>();
  readonly installRequested = output<ManagedAgentType>();
  readonly terminalStatusChanged = output<{ terminalId: string; status: TerminalStatus }>();
  readonly terminalRuntimeAttached = output<{ terminalId: string; runtimeRevision: number }>();
  readonly linkOpenFailed = output<string>();
  readonly accountLoginRetryRequested = output<string>();
  readonly terminalInput = output<{ terminalId: string; data: string }>();
  readonly terminalOutput = output<{ terminalId: string; data: string }>();

  protected readonly draggedPaneId = signal<string | null>(null);
  protected readonly dropTargetPaneId = signal<string | null>(null);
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

  focusActiveTerminal(): void {
    this.panels().find((panel) => panel.active() && panel.visible())?.focus();
  }

  startTerminalRename(terminalId: string): boolean {
    const panel = this.panels().find((item) => item.session().id === terminalId && item.visible());
    if (!panel) return false;
    panel.startRename();
    return true;
  }

  captureScreenSnapshot(terminalId: string, maxRows: number, maxCols: number): TerminalScreenSnapshot | null {
    const panel = this.panels().find((item) => item.session().id === terminalId);
    return panel?.captureScreenSnapshot(maxRows, maxCols) ?? null;
  }

  captureScreenSnapshots(maxRows: number, maxCols: number): Record<string, TerminalScreenSnapshot> {
    const snapshots: Record<string, TerminalScreenSnapshot> = {};
    for (const panel of this.panels()) {
      const snap = panel.captureScreenSnapshot(maxRows, maxCols);
      if (snap) snapshots[panel.session().id] = snap;
    }
    return snapshots;
  }

  protected startPaneDrag(terminalId: string): void {
    this.draggedPaneId.set(terminalId);
    this.dropTargetPaneId.set(null);
  }

  protected trackPaneDragOver(terminalId: string): void {
    const source = this.draggedPaneId();
    if (!source || source === terminalId) {
      this.dropTargetPaneId.set(null);
      return;
    }
    this.dropTargetPaneId.set(terminalId);
  }

  protected clearPaneDragTarget(terminalId: string): void {
    if (this.dropTargetPaneId() === terminalId) {
      this.dropTargetPaneId.set(null);
    }
  }

  protected dropOnPane(targetId: string): void {
    const sourceId = this.draggedPaneId();
    this.draggedPaneId.set(null);
    this.dropTargetPaneId.set(null);
    if (!sourceId || sourceId === targetId) return;
    this.terminalSwapRequested.emit({ sourceId, targetId });
  }

  protected endPaneDrag(): void {
    this.draggedPaneId.set(null);
    this.dropTargetPaneId.set(null);
  }

  protected commonAction(terminal: TerminalSession): CommonAction | undefined {
    return terminalCommonAction(terminal, this.commonActions());
  }
}
