import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { Component, computed, inject, input, model, output, type OutputEmitterRef } from '@angular/core';

import { type AccountProfile, type ModelProfile, terminalAccountName } from '../core/models/agent.models';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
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
  readonly modelProfiles = input<ModelProfile[]>([]);
  protected readonly claudeDetails = computed(() => {
    const terminal = this.terminal();
    const details = this.permissions.claudeDetails(terminal);
    if (!details) return null;
    const account = this.accountProfiles().find(profile =>
      profile.agentType === 'claude' && profile.id === terminal.accountProfileId);
    // Describe the linked settings without exposing a path, URL, token or command line.
    const profile = this.modelProfiles().find(profile => profile.id === terminal.profileId);
    const model = profile?.claudeBaseUrl?.trim() ? 'terminal.configEndpoint' : 'terminal.configProfile';
    return {
      ...details,
      account: account ? (account.isSystem ? 'terminal.configSystem' : 'terminal.configSeparate') : null,
      model: terminal.profileId === CLI_NATIVE_PROFILE_ID ? 'terminal.configCli' : profile ? model : null,
    };
  });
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
