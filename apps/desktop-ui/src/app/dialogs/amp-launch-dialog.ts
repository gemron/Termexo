import { AgentTuningFieldsComponent } from '../shared/agent-tuning-fields';
import { tuningOptions } from '../core/models/agent-tuning';
import { Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import '../core/i18n/amp.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { AgentInstallation, AmpLaunchRequest } from '../core/models/agent.models';
import { AGENT_ICONS, type ApprovalLevel } from '../core/models/workspace.models';
import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { ApprovalLevelPickerComponent } from './approval-level-picker';
import { LaunchDialogShellComponent } from './launch-dialog-shell';

export interface AmpLaunchDialogValue extends Pick<
  AmpLaunchRequest,
  'model' | 'continueLast' | 'pickThread' | 'approvalLevel' | 'effort' | 'fastMode'
> {
  name: string;
}

@Component({
  selector: 'app-amp-launch-dialog',
  imports: [AgentTuningFieldsComponent, FormsModule, LaunchDialogShellComponent, TranslatePipe, ApprovalLevelPickerComponent],
  template: `
    <app-launch-dialog-shell
      [workspaceId]="workspaceId()"
      [icon]="agentIcon"
      [heading]="'launch.newAmp' | t"
      [detecting]="'launch.detectingAmp' | t"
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
            [placeholder]="'launch.ampNameExample' | t"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
        </label>
        <label class="wide">
          <span>{{ 'launch.ampThread' | t }}</span>
          <select
            class="select select-bordered select-sm"
            [ngModel]="thread()"
            (ngModelChange)="thread.set($event)"
          >
            <option value="new">{{ 'launch.ampNew' | t }}</option>
            <option value="last">{{ 'launch.ampLast' | t }}</option>
            <option value="pick">{{ 'launch.ampPicker' | t }}</option>
          </select>
          @if (thread() !== 'new') {
            <small>{{ 'launch.ampModelLocked' | t }}</small>
          }
        </label>
        @if (thread() === 'new') {
          <label class="wide model-field">
            <span>{{ 'launch.ampModel' | t }}</span>
            <input
              type="text"
              class="input input-bordered input-sm"
              list="amp-modes"
              [placeholder]="'launch.ampModelPlaceholder' | t"
              [ngModel]="model()"
              (ngModelChange)="model.set($event)"
            />
            <datalist id="amp-modes">
              @for (mode of modes; track mode) {
                <option [value]="mode"></option>
              }
            </datalist>
            <small>{{ 'launch.ampModelHelp' | t }}</small>
          </label>
          <app-agent-tuning-fields [options]="tuning()" [newThread]="true" />
        }
        <app-approval-level-picker
          agent="amp"
          [level]="approvalLevel()"
          [busy]="launching()"
          (changed)="approvalLevel.set($event)"
        />
        <small class="wide">{{ 'launch.ampHelp' | t }}</small>
      </div>
    </app-launch-dialog-shell>
  `,
  styleUrls: ['./agent-dialog.scss', './launch-dialog.scss'],
})
export class AmpLaunchDialogComponent {
  readonly installation = input<AgentInstallation | null>(null);
  readonly workspaceId = input<string>();
  readonly workingDirectory = input('');
  readonly launching = input(false);
  readonly launched = output<AmpLaunchDialogValue>();
  readonly cancelled = output<void>();
  readonly installRequested = output<void>();
  readonly directoryChangeRequested = output<void>();
  readonly directoryEdited = output<string>();

  private readonly i18n = inject(I18nService);
  private readonly approvalSettings = inject(ApprovalSettingsService);
  protected readonly agentIcon = AGENT_ICONS.amp;
  protected readonly modes = ['low', 'medium', 'high', 'ultra', 'claude-code'];
  private readonly fields = viewChild(AgentTuningFieldsComponent);
  protected readonly tuning = computed(() => tuningOptions('amp', this.model()));
  protected readonly name = signal('');
  protected readonly model = signal('');
  protected readonly thread = signal<'new' | 'last' | 'pick'>('new');
  protected readonly approvalLevel = signal<ApprovalLevel>(this.approvalSettings.defaultLevel());
  protected readonly canLaunch = computed(() => Boolean(this.installation()?.healthy));
  protected readonly blockedReason = computed(() =>
    this.canLaunch() ? '' : (this.installation()?.diagnostic ?? this.i18n.t('launch.detectingAmp')),
  );

  protected submit(): void {
    if (!this.canLaunch() || this.launching()) return;
    this.launched.emit({
      name: this.name().trim(),
      model: this.thread() === 'new' ? this.model().trim() || undefined : undefined,
      continueLast: this.thread() === 'last',
      pickThread: this.thread() === 'pick',
      ...(this.thread() === 'new' && this.fields()?.value()),
      approvalLevel: this.approvalLevel(),
    });
  }
}
