import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  type AccountProfile,
  type AgentInstallation,
  resolveAccountProfileId,
} from '../core/models/agent.models';
import { AGENT_ICONS, type ApprovalLevel } from '../core/models/workspace.models';
import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';
import { ApprovalLevelPickerComponent } from './approval-level-picker';
import { LaunchDialogShellComponent } from './launch-dialog-shell';

export interface OpenCodeLaunchDialogValue {
  name: string;
  model?: string;
  accountProfileId?: string;
  approvalLevel?: ApprovalLevel;
}

@Component({
  selector: 'app-opencode-launch-dialog',
  imports: [FormsModule, IconComponent, LaunchDialogShellComponent, TranslatePipe, ApprovalLevelPickerComponent],
  template: `
    <app-launch-dialog-shell
      [workspaceId]="workspaceId()"
      [icon]="agentIcon"
      [heading]="'launch.newOpenCode' | t"
      [detecting]="'launch.detectingOpenCode' | t"
      [installation]="installation()"
      [workingDirectory]="workingDirectory()"
      [canLaunch]="canLaunch()"
      [launching]="launching()"
      [blockedReason]="blockedReason()"
      (launched)="submit()"
      (cancelled)="cancelled.emit()"
      (installRequested)="installRequested.emit()"
      (directoryEdited)="directoryEdited.emit($event)"
      (directoryChangeRequested)="directoryChangeRequested.emit()"
    >
      <div class="form-grid">
        <label class="wide session-name-field">
          <span>{{ 'launch.sessionName' | t }}</span>
          <input
            type="text"
            class="input input-bordered input-sm"
            autofocus
            [placeholder]="'launch.openCodeNameExample' | t"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
        </label>
        <label class="wide model-field">
          <span>{{ 'launch.openCodeModel' | t }}</span>
          <input
            type="text"
            class="input input-bordered input-sm"
            [placeholder]="'launch.openCodeModelPlaceholder' | t"
            [ngModel]="model()"
            (ngModelChange)="model.set($event)"
          />
          <small>{{ 'launch.openCodeModelHelp' | t }}</small>
        </label>
        @if (openCodeAccounts().length) {
          <label class="wide">
            <span>{{ 'launch.loginAccount' | t }}</span>
            <select
              class="select select-bordered select-sm"
              [ngModel]="resolvedAccountProfileId()"
              (ngModelChange)="accountProfileId.set($event)"
            >
              @for (profile of openCodeAccounts(); track profile.id) {
                <option [value]="profile.id">
                  {{ profile.name }} ·
                  {{
                    profile.authenticated
                      ? ('common.authenticated' | t)
                      : ('common.unauthenticated' | t)
                  }}
                </option>
              }
            </select>
            @if (selectedAccount() && !selectedAccount()?.authenticated) {
              <p class="account-blocker">
                <app-icon name="triangle-alert" [size]="13" />
                <span>{{ 'launch.accountNotAuthenticated' | t }}</span>
              </p>
            }
          </label>
        }
        <app-approval-level-picker
          agent="opencode"
          [level]="approvalLevel()"
          [busy]="launching()"
          (changed)="approvalLevel.set($event)"
        />
      </div>
    </app-launch-dialog-shell>
  `,
  styleUrls: ['./agent-dialog.scss', './launch-dialog.scss'],
})
export class OpenCodeLaunchDialogComponent {
  /** Passed through to the workbench, which owns the settings window. */
  readonly installRequested = output<void>();
  readonly directoryChangeRequested = output<void>();
  readonly directoryEdited = output<string>();

  /** The agent's own mark, which the heading shows. */
  protected readonly agentIcon = AGENT_ICONS.opencode;

  readonly installation = input<AgentInstallation | null>(null);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly workspaceId = input<string>();
  readonly workingDirectory = input('');
  readonly launching = input(false);
  readonly launched = output<OpenCodeLaunchDialogValue>();
  readonly cancelled = output<void>();

  private readonly i18n = inject(I18nService);
  private readonly approvalSettings = inject(ApprovalSettingsService);

  protected readonly name = signal('');
  protected readonly model = signal('');
  protected readonly accountProfileId = signal('');
  protected readonly approvalLevel = signal<ApprovalLevel>(this.approvalSettings.defaultLevel());
  protected readonly openCodeAccounts = computed(() =>
    this.accountProfiles().filter((profile) => profile.agentType === 'opencode'),
  );
  protected readonly resolvedAccountProfileId = computed(
    () =>
      resolveAccountProfileId(
        this.accountProfiles(),
        'opencode',
        this.accountProfileId() || undefined,
      ) ?? '',
  );
  protected readonly selectedAccount = computed(() =>
    this.openCodeAccounts().find((profile) => profile.id === this.resolvedAccountProfileId()),
  );
  protected readonly canLaunch = computed(() => Boolean(this.installation()?.healthy));
  protected readonly blockedReason = computed(() => {
    if (this.canLaunch()) {
      return '';
    }
    return this.installation()?.diagnostic ?? this.i18n.t('launch.detectingOpenCode');
  });

  protected submit(): void {
    if (!this.canLaunch()) {
      return;
    }
    this.launched.emit({
      name: this.name().trim(),
      model: this.model().trim() || undefined,
      accountProfileId: this.resolvedAccountProfileId() || undefined,
      approvalLevel: this.approvalLevel(),
    });
  }
}
