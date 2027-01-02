import { AgentTuningFieldsComponent } from '../shared/agent-tuning-fields';
import { tuningOptions } from '../core/models/agent-tuning';
import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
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

export interface PiLaunchDialogValue {
  personalMemory?: string;
  name: string;
  model?: string;
  accountProfileId?: string;
  effort?: string;
  continueLast?: boolean;
  approvalLevel?: ApprovalLevel;
}

@Component({
  selector: 'app-pi-launch-dialog',
  imports: [AgentTuningFieldsComponent, FormsModule, IconComponent, LaunchDialogShellComponent, TranslatePipe, ApprovalLevelPickerComponent],
  template: `
    <app-launch-dialog-shell
      [workspaceId]="workspaceId()"
      [resuming]="continueLast()"
      [icon]="agentIcon"
      [heading]="'launch.newPi' | t"
      [detecting]="'launch.detectingPi' | t"
      [installation]="installation()"
      [workingDirectory]="workingDirectory()"
      [canLaunch]="canLaunch()"
      [launching]="launching()"
      [blockedReason]="blockedReason()"
      (launched)="submit($event)"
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
            [placeholder]="'launch.piNameExample' | t"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
        </label>
        <label class="wide model-field">
          <span>{{ 'launch.piModel' | t }}</span>
          <input
            type="text"
            class="input input-bordered input-sm"
            [placeholder]="'launch.piModelPlaceholder' | t"
            [ngModel]="model()"
            (ngModelChange)="model.set($event)"
          />
          <small>{{ 'launch.piModelHelp' | t }}</small>
        </label>
        @if (piAccounts().length) {
          <label class="wide">
            <span>{{ 'launch.loginAccount' | t }}</span>
            <select
              class="select select-bordered select-sm"
              [ngModel]="resolvedAccountProfileId()"
              (ngModelChange)="accountProfileId.set($event)"
            >
              @for (profile of piAccounts(); track profile.id) {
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
        <label class="wide checkbox-control">
          <input
            type="checkbox"
            [ngModel]="continueLast()"
            (ngModelChange)="continueLast.set($event)"
          />
          <span
            ><strong>{{ 'launch.piContinue' | t }}</strong></span
          >
        </label>
        <app-agent-tuning-fields [options]="tuning()" />
        <app-approval-level-picker
          agent="pi"
          [level]="approvalLevel()"
          [busy]="launching()"
          (changed)="approvalLevel.set($event)"
        />
      </div>
    </app-launch-dialog-shell>
  `,
  styleUrls: ['./agent-dialog.scss', './launch-dialog.scss'],
})
export class PiLaunchDialogComponent {
  readonly installRequested = output<void>();
  readonly directoryChangeRequested = output<void>();
  readonly directoryEdited = output<string>();
  readonly installation = input<AgentInstallation | null>(null);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly workspaceId = input<string>();
  readonly workingDirectory = input('');
  readonly launching = input(false);
  readonly launched = output<PiLaunchDialogValue>();
  readonly cancelled = output<void>();

  private readonly approvalSettings = inject(ApprovalSettingsService);
  protected readonly agentIcon = AGENT_ICONS.pi;
  private readonly fields = viewChild(AgentTuningFieldsComponent);
  protected readonly tuning = computed(() => tuningOptions('pi', this.model()));
  protected readonly name = signal('');
  protected readonly model = signal('');
  protected readonly accountProfileId = signal('');
  protected readonly continueLast = signal(false);
  protected readonly approvalLevel = signal<ApprovalLevel>(this.approvalSettings.defaultLevel());
  protected readonly piAccounts = computed(() =>
    this.accountProfiles().filter((profile) => profile.agentType === 'pi'),
  );
  protected readonly resolvedAccountProfileId = computed(
    () =>
      resolveAccountProfileId(
        this.accountProfiles(),
        'pi',
        this.accountProfileId() || undefined,
      ) ?? '',
  );
  protected readonly selectedAccount = computed(() =>
    this.piAccounts().find((profile) => profile.id === this.resolvedAccountProfileId()),
  );
  protected readonly canLaunch = computed(() => Boolean(this.installation()?.healthy));
  private readonly i18n = inject(I18nService);
  protected readonly blockedReason = computed(() =>
    this.canLaunch() ? '' : (this.installation()?.diagnostic ?? this.i18n.t('launch.detectingPi')),
  );

  protected submit(personalMemory?: string): void {
    if (!this.canLaunch()) return;
    this.launched.emit({
      ...(personalMemory ? {personalMemory} : {}),
      name: this.name().trim(),
      model: this.model().trim() || undefined,
      accountProfileId: this.resolvedAccountProfileId() || undefined,
      continueLast: this.continueLast(),
      ...(this.fields()?.value().effort && { effort: this.fields()?.value().effort }),
      approvalLevel: this.approvalLevel(),
    });
  }
}
