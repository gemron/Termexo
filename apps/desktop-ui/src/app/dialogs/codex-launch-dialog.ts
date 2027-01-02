import { AgentTuningFieldsComponent } from '../shared/agent-tuning-fields';
import { tuningOptions } from '../core/models/agent-tuning';
import { Component, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  AccountProfile,
  AgentInstallation,
  isNativeModel,
  profileModel,
  profileServes,
  resolveAccountProfileId,
  ModelProfile,
} from '../core/models/agent.models';
import { AGENT_ICONS, type ApprovalLevel } from '../core/models/workspace.models';
import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { IconComponent } from '../shared/icon/icon';
import { ApprovalLevelPickerComponent } from './approval-level-picker';
import { LaunchDialogShellComponent } from './launch-dialog-shell';
import { CodexModelCatalogService, type CodexModelCatalog } from '../core/services/codex-model-catalog.service';
import { launchProfileId, officialModelId, OFFICIAL_MODEL_PREFIX } from '../core/models/launch-model-choice';

export interface CodexLaunchDialogValue {
  personalMemory?: string;
  name: string;
  model?: string;
  profileId?: string;
  accountProfileId?: string;
  approvalLevel?: ApprovalLevel;
  /** Overrides the profile's reasoning depth for this launch only; omitted keeps what it stores. */
  reasoningEffort?: string;
  fastMode?: boolean;
}

@Component({
  selector: 'app-codex-launch-dialog',
  imports: [AgentTuningFieldsComponent, FormsModule, IconComponent, LaunchDialogShellComponent, TranslatePipe, ApprovalLevelPickerComponent],
  template: `
    <app-launch-dialog-shell
      [workspaceId]="workspaceId()"
      [icon]="agentIcon"
      [heading]="'launch.newCodex' | t"
      [detecting]="'launch.detectingCodex' | t"
      [installation]="installation()"
      [workingDirectory]="workingDirectory()"
      [directoryLocked]="!!gitPrompt()"
      [canLaunch]="canLaunch()"
      [launching]="launching()"
      [blockedReason]="blockedReason()"
      (launched)="submit($event)"
      (cancelled)="cancelled.emit()"
      (installRequested)="installRequested.emit()"
      (directoryEdited)="directoryEdited.emit($event)"
      (directoryChangeRequested)="directoryChangeRequested.emit()"
    >
      @if (gitPrompt()) {
        <details class="git-prompt">
          <summary>{{ 'git.ui.launchTask' | t }}</summary>
          <p>{{ gitPrompt() }}</p>
        </details>
      }
      <div class="form-grid">
        <label class="wide session-name-field">
          <span>{{ 'launch.sessionName' | t }}</span>
          <input
            type="text"
            class="input input-bordered input-sm"
            autofocus
            [placeholder]="'launch.codexNameExample' | t"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
        </label>
        <label class="profile-field">
          <span>{{ 'launch.modelChoice' | t }}</span>
          <select
            class="select select-bordered select-sm"
            [ngModel]="resolvedProfileId()"
            (ngModelChange)="onProfileChange($event)"
          >
            <optgroup [label]="'launch.officialModels' | t">
              <option value="official:">{{ 'launch.cliDefaultModel' | t }}{{ configuredDefault() ? ' · ' + configuredDefault() : '' }}</option>
              @for (model of officialModels(); track model) { <option [value]="'official:' + model">{{ model }}</option> }
            </optgroup>
            <optgroup [label]="'launch.savedProfiles' | t">
              @for (profile of codexProfiles(); track profile.id) {
              <option [value]="profile.id">
                {{ profile.name }} · {{ modelOf(profile) }}
                @if (isNativeModel(profile)) {
                  ({{ 'settings.nativeModel' | t }})
                }
              </option>
              }
            </optgroup>
          </select>
        </label>
        <label class="account-field">
          <span>{{ 'launch.chatgptAccount' | t }}</span>
          <select
            class="select select-bordered select-sm"
            [ngModel]="resolvedAccountProfileId()"
            (ngModelChange)="accountProfileId.set($event)"
          >
            @for (profile of codexAccounts(); track profile.id) {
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
          @if (!codexAccounts().length) {
            <small class="account-warning">{{ 'launch.noAccountProfile' | t }}</small>
          } @else if (selectedAccount() && !selectedAccount()?.authenticated) {
            <!-- Matches the Claude dialog: launching is allowed, but the CLI will ask to log in. -->
            <p class="account-blocker">
              <app-icon name="triangle-alert" [size]="13" />
              <span>{{ 'launch.accountNotAuthenticated' | t }}</span>
            </p>
          }
        </label>
        <label class="wide model-field">
          <span>{{ 'launch.codexModel' | t }}</span>
          <input
            type="text"
            class="input input-bordered input-sm"
            list="codex-model-suggestions"
            [placeholder]="configuredDefault() || ('launch.codexModelPlaceholder' | t)"
            [attr.aria-label]="'launch.codexModel' | t"
            [ngModel]="resolvedModel()"
            (ngModelChange)="model.set($event)"
          />
          <datalist id="codex-model-suggestions">
            @for (suggestion of modelSuggestions(); track suggestion) {
              <option [value]="suggestion"></option>
            }
          </datalist>
          <small>{{ 'launch.codexModelHelp' | t }}</small>
          <button type="button" class="btn btn-xs btn-ghost" (click)="refreshModels()" [disabled]="modelsLoading()">{{ (modelsLoading() ? 'launch.loadingModels' : 'launch.refreshModels') | t }}</button>
          @if (modelsError()) { <small role="status">{{ modelsError() | t }}</small> }
        </label>
        <app-agent-tuning-fields [options]="tuning()" />
        <app-approval-level-picker
          agent="codex"
          [level]="approvalLevel()"
          [busy]="launching()"
          (changed)="approvalLevel.set($event)"
        />
      </div>
    </app-launch-dialog-shell>
  `,
  styleUrls: ['./agent-dialog.scss', './launch-dialog.scss'],
  styles: `
    .git-prompt { color: var(--text-secondary); font-size: var(--ui-text-12); }
    .git-prompt summary { cursor: pointer; color: var(--accent); }
    .git-prompt p { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 120px; overflow: auto; }
  `,
})
export class CodexLaunchDialogComponent {
  /** Passed through to the workbench, which owns the settings window. */
  readonly installRequested = output<void>();
  readonly directoryChangeRequested = output<void>();
  readonly directoryEdited = output<string>();

  /** The agent's own mark, which the heading shows. */
  protected readonly agentIcon = AGENT_ICONS.codex;

  readonly installation = input<AgentInstallation | null>(null);
  readonly profiles = input<ModelProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly workspaceId = input<string>();
  readonly workingDirectory = input('');
  readonly gitPrompt = input('');
  readonly launching = input(false);
  readonly launched = output<CodexLaunchDialogValue>();
  readonly cancelled = output<void>();

  private readonly i18n = inject(I18nService);
  private readonly approvalSettings = inject(ApprovalSettingsService);

  private readonly fields = viewChild(AgentTuningFieldsComponent);
  protected readonly tuning = computed(() => tuningOptions('codex', this.resolvedModel(), this.catalog(), this.codexProfiles().find(p => p.id === this.resolvedProfileId())));
  protected readonly name = signal('');
  protected readonly model = signal('');
  protected readonly profileId = signal('');
  protected readonly accountProfileId = signal('');
  protected readonly approvalLevel = signal<ApprovalLevel>(this.approvalSettings.defaultLevel());
  private readonly catalogs = inject(CodexModelCatalogService);
  protected readonly modelSuggestions = signal<string[]>([]);
  protected readonly modelsLoading = signal(false);
  protected readonly modelsError = signal('');
  private catalogGeneration = 0;
  private readonly catalog = signal<CodexModelCatalog | null>(null);
  protected readonly configuredDefault = signal('');
  protected readonly officialModels = computed(() => {
    const selected = officialModelId(this.resolvedProfileId());
    return [...new Set([...this.modelSuggestions(), ...(selected ? [selected] : [])])];
  });

  constructor() {
    effect(() => { if (this.installation()?.healthy && this.resolvedAccountProfileId()) void this.refreshModels(); });
  }

  protected async refreshModels(): Promise<void> {
    const account = this.resolvedAccountProfileId(), directory = this.workingDirectory();
    const generation = ++this.catalogGeneration;
    this.catalog.set(null);
    this.modelsLoading.set(true); this.modelsError.set(''); this.modelSuggestions.set([]); this.configuredDefault.set('');
    try {
      const catalog = await this.catalogs.load(account, directory, true);
      if (generation !== this.catalogGeneration) return;
      this.catalog.set(catalog);
      this.modelSuggestions.set(catalog.models.map(model => model.id));
      this.configuredDefault.set(catalog.configuredDefault || catalog.models.find(model => model.isDefault)?.id || '');
    } catch {
      if (generation === this.catalogGeneration) this.modelsError.set('launch.codexCatalogError');
    } finally { if (generation === this.catalogGeneration) this.modelsLoading.set(false); }
  }
  protected readonly codexAccounts = computed(() =>
    this.accountProfiles().filter((profile) => profile.agentType === 'codex'),
  );
  protected readonly selectedAccount = computed(() =>
    this.codexAccounts().find((profile) => profile.id === this.resolvedAccountProfileId()),
  );
  protected readonly codexProfiles = computed(() =>
    this.profiles().filter((profile) => profileServes(profile, 'codex')),
  );
  protected readonly resolvedAccountProfileId = computed(
    () => resolveAccountProfileId(this.accountProfiles(), 'codex', this.accountProfileId()) ?? '',
  );
  protected readonly resolvedProfileId = computed(
    () =>
      this.profileId() ||
      this.codexProfiles().find((profile) => profile.isDefault)?.id ||
      this.codexProfiles()[0]?.id ||
      OFFICIAL_MODEL_PREFIX,
  );
  protected readonly resolvedModel = computed(() => {
    const explicit = this.model().trim();
    if (explicit) {
      return explicit;
    }
    const native = officialModelId(this.resolvedProfileId());
    if (native !== undefined) return native;
    const profile = this.codexProfiles().find(
      (candidate) => candidate.id === this.resolvedProfileId(),
    );
    return profile ? profileModel(profile, 'codex') : '';
  });
  protected readonly canLaunch = computed(
    () =>
      Boolean(this.installation()?.healthy) &&
      Boolean(this.resolvedProfileId()) &&
      Boolean(this.resolvedAccountProfileId()),
  );
  protected readonly blockedReason = computed(() => {
    if (this.canLaunch()) {
      return '';
    }
    const installation = this.installation();
    if (!installation?.healthy) {
      return installation?.diagnostic ?? this.i18n.t('launch.detectingCodex');
    }
    return this.i18n.t(
      this.resolvedProfileId() ? 'launch.noAccountProfile' : 'launch.noModelProfile',
    );
  });

  protected isNativeModel(profile: ModelProfile): boolean {
    return isNativeModel(profile, 'codex');
  }

  protected modelOf(profile: ModelProfile): string {
    return profileModel(profile, 'codex');
  }

  protected onProfileChange(profileId: string): void {
    this.profileId.set(profileId);
    const native = officialModelId(profileId);
    if (native !== undefined) { this.model.set(native); return; }
    const profile = this.codexProfiles().find((p) => p.id === profileId);
    if (profile) {
      // A model name belongs to its provider. Retaining the previous profile's value can launch an
      // official OpenAI provider with a MiniMax/DeepSeek model (or the inverse).
      this.model.set(profileModel(profile, 'codex'));
    }
  }

  protected submit(personalMemory?: string): void {
    if (!this.canLaunch()) {
      return;
    }
    this.launched.emit({
      ...(personalMemory ? {personalMemory} : {}),
      name: this.name().trim(),
      model: this.resolvedModel() || undefined,
      profileId: launchProfileId(this.resolvedProfileId()),
      accountProfileId: this.resolvedAccountProfileId() || undefined,
      approvalLevel: this.approvalLevel(),
      reasoningEffort: this.fields()?.value().effort,
      fastMode: this.fields()?.value().fastMode,
    });
  }
}
