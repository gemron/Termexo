import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { Component, computed, effect, inject, input, model, output, signal, type OutputEmitterRef } from '@angular/core';

import '../core/i18n/approval.i18n';
import { type AccountProfile, type ModelProfile, terminalAccountName } from '../core/models/agent.models';
import {
  agentApprovalOption,
  agentApprovalOptions,
  claudeApprovalProfile,
  customAnthropicEndpoint,
  type ApprovalLevel,
} from '../core/models/approval.models';
import { CLI_NATIVE_PROFILE_ID } from '../core/models/launch-model-choice';
import { AGENT_ICONS, AGENT_LABELS, type TerminalSession } from '../core/models/workspace.models';
import { AgentStartupService } from '../core/services/agent-startup.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { HandoffProgressComponent } from '../shared/handoff-progress';
import { IconComponent } from '../shared/icon/icon';
import type { TerminalCloseRequest } from './terminal-close-request';
import { canSetTerminalIdle } from './terminal-startup-status';

export type TerminalPaneLayoutAction = 'split' | 'fill' | 'restore';

@Component({
  selector: 'app-terminal-tab-controls',
  imports: [AnchoredMenuDirective, IconComponent, TranslatePipe, HandoffProgressComponent],
  templateUrl: './terminal-tab-controls.html',
  styleUrl: './terminal-tab-controls.scss',
})
export class TerminalTabControlsComponent {
  readonly remote = input(false);
  readonly inPane = input(false);
  readonly approvalDisabled = input(false);
  protected readonly menuId = computed(() =>
    this.inPane() ? 'terminal-session-actions-' + this.terminal().id : 'terminal-session-actions',
  );
  protected readonly approvalMenuId = computed(() =>
    this.inPane() ? 'terminal-approval-menu-' + this.terminal().id : 'terminal-approval-menu',
  );
  readonly terminal = input.required<TerminalSession>();
  private readonly permissions = inject(AgentPermissionsService);
  private readonly i18n = inject(I18nService);
  protected readonly permission = computed(() => this.permissions.status(this.terminal()));
  protected readonly approvalMenuOpen = signal(false);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly modelProfiles = input<ModelProfile[]>([]);
  protected readonly customClaudeEndpoint = computed(() => {
    const terminal = this.terminal();
    if (terminal.agentType !== 'claude') return false;
    const profile = claudeApprovalProfile(this.modelProfiles(), terminal.profileId);
    return customAnthropicEndpoint(profile?.claudeBaseUrl) ||
      (this.claudeDetails()?.requested === 'acceptEdits' && !terminal.claudePermissionMode);
  });
  protected readonly isAttachedClaude = computed(() => {
    const terminal = this.terminal();
    return terminal.agentType === 'claude' && /\sattach\s+['"]?[\w-]+['"]?$/.test(terminal.command ?? '');
  });
  protected readonly canSwitchApproval = computed(() => {
    const terminal = this.terminal();
    return terminal.agentType !== 'shell' && !terminal.accountLogin && !terminal.commonActionId && !this.isAttachedClaude();
  });
  protected readonly approval = computed(() => {
    const terminal = this.terminal();
    const { level, saved, source, mode } = this.permissions.approvalState(terminal);
    const savedLabel = saved ? this.i18n.t('approval.short.' + saved)
      : this.claudeDetails()?.requested ?? this.i18n.t('approval.native');
    const launch = this.i18n.t('approval.launch', { level: savedLabel });
    const info = source === 'launch'
      ? this.i18n.t('approval.unreported')
      : this.i18n.t('approval.' + source, { mode: mode ?? '' });
    const label = source === 'launch' ? launch
      : source === 'pending' ? this.i18n.t('approval.pendingShort')
      : level === 'full' || level === 'manual' ? this.i18n.t('approval.short.' + level)
      : mode === 'auto' ? 'Auto' : mode;
    const reapply = saved && !this.permissions.alreadyApplied(terminal, saved) ? saved : undefined;
    // The Auto picker may launch acceptEdits on this endpoint. A native Auto mode
    // reached by Shift+Tab is then not the option the user would actually launch.
    const selected = level === 'auto' && mode &&
      (mode === 'acceptEdits') !== this.customClaudeEndpoint() ? undefined : level;
    const denyWithoutAsking = terminal.agentType === 'claude' &&
      (source === 'launch' ? this.claudeDetails()?.requested : mode) === 'dontAsk';
    const fullPrompt = terminal.status === 'WAITING_APPROVAL' &&
      (saved === 'full' || mode === 'bypassPermissions' || mode === 'always-approve');
    const promptHelp = fullPrompt
      ? this.i18n.t(terminal.agentType === 'claude' && mode === 'bypassPermissions'
        ? 'approval.claudeOutsideRead' : 'approval.nativePrompt')
      : '';
    const help = denyWithoutAsking ? this.i18n.t('launch.claudeDontAskHelp')
      : saved && source === 'launch'
        ? this.i18n.t(agentApprovalOption(terminal.agentType, saved, this.customClaudeEndpoint()).detailKey)
        : '';
    return {
      level, mode, source, label, launch, info, reapply, selected, denyWithoutAsking, promptHelp,
      title: [promptHelp, ...(source === 'launch' ? [launch, info] : [info, launch]), help].filter(Boolean).join(' · '),
    };
  });
  protected readonly approvalOptions = computed(() =>
    agentApprovalOptions(this.terminal().agentType, this.customClaudeEndpoint()),
  );
  protected readonly claudeAutoUnavailable = computed(() =>
    Boolean(this.claudeDetails()?.unavailable),
  );
  protected readonly agentLabel = computed(
    () => AGENT_LABELS[this.terminal().agentType] ?? this.terminal().agentType,
  );
  protected readonly claudeDetails = computed(() => {
    const terminal = this.terminal();
    const details = this.permissions.claudeDetails(terminal);
    if (!details) return null;
    const account = this.accountProfiles().find(profile =>
      profile.agentType === 'claude' && profile.id === terminal.accountProfileId);
    // Describe the linked settings without exposing a path, URL, token or command line.
    const profile = claudeApprovalProfile(this.modelProfiles(), terminal.profileId);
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
  readonly approvalChanged = output<{ terminalId: string; level: ApprovalLevel }>();
  readonly approvalSettingsRequested = output<void>();
  readonly closeRequested = output<TerminalCloseRequest>();

  constructor() {
    effect(() => {
      // Close the approval menu when switching tabs or opening the main action menu.
      this.terminal().id;
      if (this.menuOpen()) {
        this.approvalMenuOpen.set(false);
      }
    });
    effect(() => {
      this.terminal().id;
      this.approvalMenuOpen.set(false);
    });
  }

  private readonly restore = inject(TerminalRestoreService);
  private readonly startup = inject(AgentStartupService);
  protected readonly handoffProgress = computed(() => {
    const { id, status } = this.terminal();
    const progress = this.startup.handoffProgress(id);
    // A native prompt can start work or ask for approval before the startup watcher settles.
    if (status === 'STARTING' || status === 'RUNNING' || status === 'IDLE') return progress;
    return status === 'WAITING_INPUT' && progress?.stage === 'confirm' ? progress : null;
  });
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

  protected toggleApprovalMenu(): void {
    if (!this.canSwitchApproval() || this.approvalDisabled()) return;
    if (!this.approvalMenuOpen()) {
      this.menuOpen.set(false);
    }
    this.approvalMenuOpen.update((open) => !open);
  }

  protected selectApprovalLevel(trigger: HTMLButtonElement | null, level: ApprovalLevel): void {
    this.approvalMenuOpen.set(false);
    this.menuOpen.set(false);
    trigger?.focus({ preventScroll: true });
    if (!this.canSwitchApproval() || this.approvalDisabled() ||
        this.permissions.alreadyApplied(this.terminal(), level)) return;
    this.approvalChanged.emit({ terminalId: this.terminal().id, level });
  }

  protected openApprovalSettings(trigger: HTMLButtonElement | null): void {
    this.approvalMenuOpen.set(false);
    this.menuOpen.set(false);
    trigger?.focus({ preventScroll: true });
    this.approvalSettingsRequested.emit();
  }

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
