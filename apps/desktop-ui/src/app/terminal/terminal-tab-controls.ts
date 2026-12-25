import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { Component, computed, inject, input, model, output, type OutputEmitterRef } from '@angular/core';

import { type AccountProfile, terminalAccountName } from '../core/models/agent.models';
import { AGENT_ICONS, type TerminalSession } from '../core/models/workspace.models';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';
import type { TerminalCloseRequest } from './terminal-close-request';
import { canSetTerminalIdle } from './terminal-startup-status';

export type TerminalPaneLayoutAction = 'split' | 'fill' | 'restore';

@Component({
  selector: 'app-terminal-tab-controls',
  imports: [AnchoredMenuDirective, IconComponent, TranslatePipe],
  templateUrl: './terminal-tab-controls.html',
  styleUrl: './terminal-tab-controls.scss',
})
export class TerminalTabControlsComponent {
  readonly remote = input(false);
  readonly inPane = input(false);
  protected readonly menuId = computed(() =>
    this.inPane() ? 'terminal-session-actions-' + this.terminal().id : 'terminal-session-actions',
  );
  readonly terminal = input.required<TerminalSession>();
  private readonly permissions = inject(AgentPermissionsService);
  protected readonly permission = computed(() => this.permissions.status(this.terminal()));
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly layoutAction = input<TerminalPaneLayoutAction | null>(null);
  readonly focusMode = input(false);
  readonly selected = output<string>();
  readonly menuOpen = model(false);
  readonly completionConfirmed = output<string>();
  readonly idleRequested = output<string>();
  readonly modelRequested = output<string>();
  readonly accountRequested = output<string>();
  readonly layoutRequested = output<string>();
  readonly focusRequested = output<string>();
  readonly renameRequested = output<string>();
  readonly handoffRequested = output<string>();
  readonly closeRequested = output<TerminalCloseRequest>();

  private readonly restore = inject(TerminalRestoreService);
  protected readonly agentIcons = AGENT_ICONS;
  protected readonly status = computed(() => this.restore.statusMeta(this.terminal()));
  protected readonly canConfirm = computed(() =>
    this.terminal().status === 'COMPLETED' && this.status().tone === 'success',
  );
  protected readonly canHandoff = computed(() =>
    this.terminal().agentType !== 'shell' && !this.terminal().accountLogin,
  );
  protected readonly canSetIdle = computed(() => canSetTerminalIdle(this.terminal()));
  protected readonly canSwitchModel = computed(() => {
    const { agentType } = this.terminal();
    return agentType === 'claude' || agentType === 'codex';
  });
  protected readonly accountName = computed(() => {
    const { agentType, accountProfileId } = this.terminal();
    return terminalAccountName(this.accountProfiles(), agentType, accountProfileId);
  });
  protected readonly layoutLabels = {
    split: 'terminal.splitColumns',
    fill: 'terminal.fillLayout',
    restore: 'terminal.restoreSplit',
  } as const;

  protected runMenuAction(trigger: HTMLButtonElement, action: OutputEmitterRef<string>): void {
    this.menuOpen.set(false);
    trigger.focus({ preventScroll: true });
    action.emit(this.terminal().id);
  }

  protected closeTerminal(trigger: HTMLButtonElement, event: MouseEvent): void {
    this.menuOpen.set(false);
    trigger.focus({ preventScroll: true });
    this.closeRequested.emit({ terminalId: this.terminal().id, event });
  }
}
