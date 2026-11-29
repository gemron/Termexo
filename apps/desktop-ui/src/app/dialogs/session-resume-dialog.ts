import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import '../core/i18n/session-resume.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  type AccountProfile,
  type AgentInstallation,
  type AgentProtocol,
  type AgentSession,
  type AntigravityModel,
  isAccountAgentType,
  type McpProfile,
  type ModelProfile,
  type NativeAgentType,
  needsCredential,
  profileModel,
  profileServes,
  resolveAccountProfileId,
} from '../core/models/agent.models';
import {
  CLI_NATIVE_PROFILE_ID,
  explicitCliModel,
  OFFICIAL_MODEL_PREFIX,
  officialModelId,
} from '../core/models/launch-model-choice';
import { AGENT_ICONS, AGENT_LABELS } from '../core/models/workspace.models';
import { AgentService } from '../core/services/agent.service';
import { CodexModelCatalogService } from '../core/services/codex-model-catalog.service';
import { ModelCatalogService } from '../core/services/model-catalog.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';

export interface ResumeSessionValue {
  session: AgentSession;
  /** Target agent chosen to resume or take over this session (defaults to session.agentType). */
  targetAgentType?: NativeAgentType;
  profileId?: string;
  mcpProfileId?: string;
  accountProfileId?: string;
  model?: string;
  autoConfirm?: boolean;
}

/** Profiles and launch settings a previous run of a session used, or null when it never ran here. */
export type SessionLaunchProfiles = {
  profileId?: string;
  mcpProfileId?: string;
  accountProfileId?: string;
  model?: string;
  autoConfirm?: boolean;
} | null;

const TARGET_AGENT_ORDER: readonly NativeAgentType[] = [
  'claude',
  'codex',
  'opencode',
  'pi',
  'grok',
  'antigravity',
];

@Component({
  selector: 'app-session-resume-dialog',
  imports: [FormsModule, IconComponent, ModalFocusDirective, TranslatePipe],
  template: `
    <div class="backdrop modal modal-open" (mousedown)="!busy() && cancelled.emit()">
      <section
        class="dialog resume-dialog modal-box"
        appModal
        (dismissModal)="!busy() && cancelled.emit()"
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-resume-title"
        (mousedown)="$event.stopPropagation()"
      >
        <header>
          <div>
            <h2 id="session-resume-title">{{ 'sessionResume.title' | t }}</h2>
            <p>{{ 'sessionResume.subtitle' | t }}</p>
          </div>
          <button
            type="button"
            class="btn btn-square btn-ghost btn-sm"
            [title]="'common.close' | t"
            [attr.aria-label]="'common.close' | t"
            [disabled]="busy()"
            (click)="cancelled.emit()"
          >
            <app-icon name="x" [size]="15" />
          </button>
        </header>

        <div class="source-card">
          <span class="source-agent-icon" [attr.data-agent]="session().agentType">
            <app-icon [name]="agentIcon(session().agentType)" [size]="15" />
          </span>
          <div class="source-copy">
            <strong [title]="session().title">{{ session().title }}</strong>
            <small>
              <span>{{ agentName(session().agentType) }}</span>
              @if (session().modelName) {
                <i>·</i>
                <span>{{ session().modelName }}</span>
              }
              <i>·</i>
              <span>{{ 'common.messages' | t: { count: session().messageCount } }}</span>
            </small>
          </div>
        </div>

        <div class="resume-field">
          <span class="field-label">{{ 'sessionResume.agentLabel' | t }}</span>
          <div class="agent-grid" role="radiogroup" [attr.aria-label]="'sessionResume.agentLabel' | t">
            @for (agent of agentOrder; track agent) {
              <button
                type="button"
                role="radio"
                class="agent-chip"
                [attr.data-agent]="agent"
                [class.selected]="targetAgent() === agent"
                [class.unavailable]="!isAgentHealthy(agent)"
                [attr.aria-checked]="targetAgent() === agent"
                [disabled]="busy() || !isAgentHealthy(agent)"
                [title]="
                  isAgentHealthy(agent)
                    ? agentName(agent)
                    : ('session.agentUnavailable' | t: { agent: agentName(agent) })
                "
                (click)="selectTargetAgent(agent)"
              >
                <app-icon [name]="agentIcon(agent)" [size]="14" />
                <span>{{ agentName(agent) }}</span>
                @if (agent === session().agentType) {
                  <em>{{ 'sessionResume.previousBadge' | t }}</em>
                }
              </button>
            }
          </div>
        </div>

        <div class="resume-field">
          <label>
            <span class="field-label">{{ 'sessionResume.modelLabel' | t }}</span>
            @if (isProfileAgent()) {
              <select
                class="select select-bordered select-sm"
                data-testid="resume-model-select"
                [disabled]="busy()"
                [ngModel]="profileChoice()"
                (ngModelChange)="profileChoice.set($event)"
              >
                <optgroup [label]="'launch.officialModels' | t">
                  <option [value]="officialPrefix">{{ 'launch.cliDefaultModel' | t }}</option>
                  @for (model of officialModelOptions(); track model.id) {
                    <option [value]="officialPrefix + model.id">{{ model.name }}</option>
                  }
                </optgroup>
                @if (agentModelProfiles().length) {
                  <optgroup [label]="'launch.savedProfiles' | t">
                    @for (profile of agentModelProfiles(); track profile.id) {
                      <option [value]="profile.id">
                        {{ profile.name }} · {{ modelOfProfile(profile) || ('common.defaultModel' | t) }}
                        @if (profileNeedsKey(profile)) {
                          ({{ 'settings.keyRequired' | t }})
                        }
                      </option>
                    }
                  </optgroup>
                }
              </select>
            } @else if (targetAgent() === 'antigravity') {
              <select
                class="select select-bordered select-sm"
                data-testid="resume-model-select"
                [disabled]="busy()"
                [ngModel]="freeformModel()"
                (ngModelChange)="freeformModel.set($event)"
              >
                <option value="">{{ 'launch.cliDefaultModel' | t }}</option>
                @for (model of antigravityModelOptions(); track model.id) {
                  <option [value]="model.id">{{ model.name }}</option>
                }
              </select>
            } @else {
              <input
                type="text"
                class="input input-bordered input-sm"
                data-testid="resume-model-input"
                [disabled]="busy()"
                [placeholder]="'sessionResume.modelPlaceholder' | t"
                [ngModel]="freeformModel()"
                (ngModelChange)="freeformModel.set($event)"
              />
            }
          </label>
          @if (loadingCatalog()) {
            <p class="field-hint">{{ 'sessionResume.loadingModels' | t }}</p>
          }
        </div>

        <div class="resume-field">
          @if (supportsAccounts()) {
            <label>
              <span class="field-label">{{ 'sessionResume.accountLabel' | t }}</span>
              <select
                class="select select-bordered select-sm"
                data-testid="resume-account-select"
                [disabled]="busy() || targetAccounts().length === 0"
                [ngModel]="resolvedAccountProfileId()"
                (ngModelChange)="selectedAccountProfileId.set($event)"
              >
                @for (account of targetAccounts(); track account.id) {
                  <option [value]="account.id">{{ accountOptionLabel(account) }}</option>
                }
              </select>
            </label>
          } @else {
            <div class="self-managed-note">
              <app-icon name="users" [size]="13" />
              <span>{{ 'sessionResume.accountSelfManaged' | t: { agent: agentName(targetAgent()) } }}</span>
            </div>
          }
        </div>

        @if (targetAgent() === 'claude' && mcpProfiles().length > 0) {
          <div class="resume-field">
            <label>
              <span class="field-label">{{ 'sessionResume.mcpLabel' | t }}</span>
              <select
                class="select select-bordered select-sm"
                data-testid="resume-mcp-select"
                [disabled]="busy()"
                [ngModel]="selectedMcpProfileId()"
                (ngModelChange)="selectedMcpProfileId.set($event)"
              >
                <option value="">{{ 'sessionResume.mcpDefault' | t }}</option>
                @for (mcp of mcpProfiles(); track mcp.id) {
                  <option [value]="mcp.id">{{ mcp.name }}</option>
                }
              </select>
            </label>
          </div>
        }

        <label class="checkbox-control auto-confirm-row">
          <input
            type="checkbox"
            data-testid="resume-auto-confirm"
            [disabled]="busy()"
            [ngModel]="autoConfirm()"
            (ngModelChange)="autoConfirm.set($event)"
          />
          <span>
            <strong>{{ 'launch.autoConfirm' | t }}</strong>
            <small>{{ 'launch.autoConfirmHelp' | t }}</small>
          </span>
        </label>

        <div class="strategy-banner" [attr.data-mode]="resumeStrategy()">
          <app-icon [name]="strategyIcon()" [size]="15" />
          <div>
            <strong>{{ strategyTitle() }}</strong>
            <p>{{ strategyBody() }}</p>
          </div>
        </div>

        <footer>
          <button
            type="button"
            class="secondary btn btn-ghost btn-sm"
            [disabled]="busy()"
            (click)="cancelled.emit()"
          >
            {{ 'common.cancel' | t }}
          </button>
          <button
            type="button"
            class="primary btn btn-primary btn-sm"
            data-testid="resume-confirm-button"
            [disabled]="busy() || !canConfirm()"
            (click)="confirm()"
          >
            <app-icon name="play" [size]="12" />
            {{ confirmLabel() }}
          </button>
        </footer>
      </section>
    </div>
  `,
  styleUrls: ['./dialog.scss', './launch-dialog.scss'],
  styles: `
    .resume-dialog {
      width: min(560px, calc(100vw - 28px));
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .source-card {
      display: flex;
      align-items: center;
      gap: 11px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius-lg, 10px);
      background: var(--surface-inset, rgba(255, 255, 255, 0.03));
    }

    .source-agent-icon {
      display: grid;
      place-items: center;
      width: 30px;
      height: 30px;
      flex: none;
      border-radius: 8px;
      background: var(--primary-soft, rgba(62, 198, 145, 0.14));
      color: var(--accent, #3ec691);
    }

    .source-copy {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .source-copy strong {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .source-copy small {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--text-muted);
    }

    .source-copy i {
      font-style: normal;
      opacity: 0.5;
    }

    .resume-field {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .resume-field label {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .field-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary);
    }

    .agent-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 7px;
    }

    .agent-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 9px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-raised, rgba(255, 255, 255, 0.03));
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 0.15s, background 0.15s, color 0.15s;
      min-width: 0;
    }

    .agent-chip span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-chip em {
      margin-left: auto;
      padding: 1px 5px;
      border-radius: 999px;
      background: rgba(62, 198, 145, 0.14);
      color: var(--accent, #3ec691);
      font-style: normal;
      font-size: 9.5px;
      font-weight: 600;
      flex: none;
    }

    .agent-chip:hover:not(:disabled) {
      border-color: var(--border-strong);
      color: var(--text-primary);
    }

    .agent-chip.selected {
      border-color: var(--accent, #3ec691);
      background: var(--primary-soft, rgba(62, 198, 145, 0.15));
      color: var(--text-primary);
    }

    .agent-chip.unavailable {
      opacity: 0.42;
      cursor: not-allowed;
    }

    .self-managed-note {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 8px 10px;
      border: 1px dashed var(--border);
      border-radius: 8px;
      font-size: 11.5px;
      color: var(--text-muted);
    }

    .auto-confirm-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      cursor: pointer;
    }

    .auto-confirm-row span {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .auto-confirm-row strong {
      font-size: 12px;
      color: var(--text-primary);
    }

    .auto-confirm-row small {
      font-size: 11px;
      color: var(--text-muted);
    }

    .strategy-banner {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid rgba(62, 198, 145, 0.3);
      background: rgba(62, 198, 145, 0.08);
      color: var(--text-primary);
    }

    .strategy-banner[data-mode='cross_account'] {
      border-color: rgba(235, 174, 66, 0.36);
      background: rgba(235, 174, 66, 0.09);
    }

    .strategy-banner[data-mode='cross_agent'] {
      border-color: rgba(83, 178, 233, 0.38);
      background: rgba(83, 178, 233, 0.1);
    }

    .strategy-banner app-icon {
      margin-top: 2px;
      flex: none;
      color: var(--accent, #3ec691);
    }

    .strategy-banner[data-mode='cross_account'] app-icon {
      color: var(--warning, #ebae42);
    }

    .strategy-banner[data-mode='cross_agent'] app-icon {
      color: var(--info, #53b2e9);
    }

    .strategy-banner strong {
      display: block;
      font-size: 12px;
      font-weight: 600;
    }

    .strategy-banner p {
      margin: 3px 0 0;
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--text-secondary);
    }

    @media (max-width: 520px) {
      .agent-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  `,
})
export class SessionResumeDialogComponent {
  private readonly i18n = inject(I18nService);
  private readonly agents = inject(AgentService);
  private readonly modelCatalog = inject(ModelCatalogService);
  private readonly codexCatalog = inject(CodexModelCatalogService);

  readonly session = input.required<AgentSession>();
  readonly installations = input.required<Record<NativeAgentType, AgentInstallation | null>>();
  readonly profiles = input<ModelProfile[]>([]);
  readonly mcpProfiles = input<McpProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly previousProfiles = input<SessionLaunchProfiles>(null);
  readonly projectPath = input('');
  readonly busy = input(false);

  readonly confirmed = output<ResumeSessionValue>();
  readonly cancelled = output<void>();

  protected readonly agentOrder = TARGET_AGENT_ORDER;
  protected readonly officialPrefix = OFFICIAL_MODEL_PREFIX;

  protected readonly targetAgent = signal<NativeAgentType>('claude');
  protected readonly profileChoice = signal<string>(OFFICIAL_MODEL_PREFIX);
  protected readonly freeformModel = signal<string>('');
  protected readonly selectedAccountProfileId = signal<string>('');
  protected readonly selectedMcpProfileId = signal<string>('');
  protected readonly autoConfirm = signal<boolean>(false);

  private readonly codexModels = signal<Array<{ id: string; name: string }>>([]);
  private readonly antigravityModels = signal<AntigravityModel[]>([]);
  protected readonly loadingCatalog = signal(false);

  protected readonly isProfileAgent = computed(
    () => this.targetAgent() === 'claude' || this.targetAgent() === 'codex',
  );

  protected readonly supportsAccounts = computed(() => isAccountAgentType(this.targetAgent()));

  protected readonly agentModelProfiles = computed(() => {
    const agent = this.targetAgent();
    if (agent !== 'claude' && agent !== 'codex') return [];
    return this.profiles().filter((profile) => profileServes(profile, agent));
  });

  protected readonly targetAccounts = computed(() => {
    const agent = this.targetAgent();
    if (!isAccountAgentType(agent)) return [];
    return this.accountProfiles().filter((account) => account.agentType === agent);
  });

  protected readonly sourceAccountProfileId = computed(() => {
    const sess = this.session();
    const prev = this.previousProfiles();
    const agent = sess.agentType;
    if (!isAccountAgentType(agent)) return '';
    return (
      sess.accountProfileId ||
      prev?.accountProfileId ||
      resolveAccountProfileId(this.accountProfiles(), agent) ||
      ''
    );
  });

  protected readonly resolvedAccountProfileId = computed(() => {
    const accounts = this.targetAccounts();
    if (!accounts.length) return '';
    const picked = this.selectedAccountProfileId();
    if (picked && accounts.some((a) => a.id === picked)) return picked;
    if (this.targetAgent() === this.session().agentType) {
      const sourceId = this.sourceAccountProfileId();
      if (sourceId && accounts.some((a) => a.id === sourceId)) return sourceId;
    }
    return accounts.find((a) => a.isDefault)?.id ?? accounts[0].id;
  });

  protected readonly officialModelOptions = computed(() => {
    const agent = this.targetAgent();
    const base =
      agent === 'claude'
        ? this.modelCatalog.choices('Anthropic', 'claude')
        : agent === 'codex'
          ? this.codexModels()
          : [];
    const currentId = officialModelId(this.profileChoice());
    if (currentId && !base.some((item) => item.id === currentId)) {
      return [{ id: currentId, name: currentId }, ...base];
    }
    return base;
  });

  protected readonly antigravityModelOptions = computed(() => {
    const base = this.antigravityModels().map((m) => ({
      id: m.slug,
      name: m.displayName || m.slug,
    }));
    const current = this.freeformModel().trim();
    if (current && !base.some((m) => m.id === current)) {
      return [{ id: current, name: current }, ...base];
    }
    return base;
  });

  protected readonly resumeStrategy = computed<'native' | 'cross_account' | 'cross_agent'>(() => {
    const sess = this.session();
    const target = this.targetAgent();
    if (target !== sess.agentType) {
      return 'cross_agent';
    }
    if (isAccountAgentType(target)) {
      const sourceAccount = this.sourceAccountProfileId();
      const chosenAccount = this.resolvedAccountProfileId();
      if (sourceAccount && chosenAccount && sourceAccount !== chosenAccount) {
        return 'cross_account';
      }
    }
    return 'native';
  });

  protected readonly strategyIcon = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'cross_agent') return 'sparkles';
    if (mode === 'cross_account') return 'users';
    return 'history';
  });

  protected readonly strategyTitle = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'cross_agent') return this.i18n.t('sessionResume.strategyCrossAgentTitle');
    if (mode === 'cross_account') return this.i18n.t('sessionResume.strategyCrossAccountTitle');
    return this.i18n.t('sessionResume.strategyNativeTitle');
  });

  protected readonly strategyBody = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'cross_agent') {
      return this.i18n.t('sessionResume.strategyCrossAgentBody', {
        source: this.agentName(this.session().agentType),
        target: this.agentName(this.targetAgent()),
      });
    }
    if (mode === 'cross_account') {
      return this.i18n.t('sessionResume.strategyCrossAccountBody');
    }
    return this.i18n.t('sessionResume.strategyNativeBody');
  });

  protected readonly confirmLabel = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'cross_agent') {
      return this.i18n.t('sessionResume.confirmCrossAgent', {
        agent: this.agentName(this.targetAgent()),
      });
    }
    if (mode === 'cross_account') {
      return this.i18n.t('sessionResume.confirmAccountSwitch');
    }
    return this.i18n.t('sessionResume.confirm');
  });

  protected readonly canConfirm = computed(() => this.isAgentHealthy(this.targetAgent()));

  constructor() {
    // Initialize form state from the selected session and its prior launch profiles.
    effect(() => {
      const sess = this.session();
      const prev = this.previousProfiles();
      const initialAgent = this.isAgentHealthy(sess.agentType)
        ? sess.agentType
        : (TARGET_AGENT_ORDER.find((agent) => this.isAgentHealthy(agent)) ?? sess.agentType);
      this.targetAgent.set(initialAgent);
      this.autoConfirm.set(Boolean(prev?.autoConfirm));
      this.applyDefaultsForTarget(initialAgent);
    });

    // Dynamically load Codex models for the currently selected Codex account.
    effect((onCleanup) => {
      if (this.targetAgent() !== 'codex') {
        this.codexModels.set([]);
        return;
      }
      const accountId = this.resolvedAccountProfileId();
      const directory = this.session().projectPath || this.projectPath();
      let active = true;
      onCleanup(() => {
        active = false;
      });
      this.loadingCatalog.set(true);
      void this.codexCatalog.load(accountId, directory).then(
        (catalog) => {
          if (!active) return;
          this.codexModels.set(
            catalog.models.map((m) => ({ id: m.id, name: m.displayName || m.id })),
          );
          this.loadingCatalog.set(false);
        },
        () => {
          if (active) this.loadingCatalog.set(false);
        },
      );
    });

    // Dynamically load Antigravity models when Antigravity is targeted.
    effect((onCleanup) => {
      if (this.targetAgent() !== 'antigravity') return;
      if (this.antigravityModels().length > 0) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      this.loadingCatalog.set(true);
      void this.agents.listAntigravityModels().then(
        (models) => {
          if (!active) return;
          this.antigravityModels.set(models);
          this.loadingCatalog.set(false);
        },
        () => {
          if (active) this.loadingCatalog.set(false);
        },
      );
    });
  }

  protected isAgentHealthy(agent: NativeAgentType): boolean {
    return Boolean(this.installations()[agent]?.healthy);
  }

  protected agentName(agent: NativeAgentType): string {
    return AGENT_LABELS[agent] ?? agent;
  }

  protected agentIcon(agent: NativeAgentType): string {
    return AGENT_ICONS[agent] ?? 'bot';
  }

  protected selectTargetAgent(agent: NativeAgentType): void {
    if (!this.isAgentHealthy(agent) || this.targetAgent() === agent) return;
    this.targetAgent.set(agent);
    this.applyDefaultsForTarget(agent);
  }

  private applyDefaultsForTarget(agent: NativeAgentType): void {
    const sess = this.session();
    const prev = this.previousProfiles();
    const isSameAgent = agent === sess.agentType;

    // Account default
    if (isAccountAgentType(agent)) {
      const preferredAccount = isSameAgent
        ? sess.accountProfileId || prev?.accountProfileId
        : undefined;
      this.selectedAccountProfileId.set(
        resolveAccountProfileId(this.accountProfiles(), agent, preferredAccount) ?? '',
      );
    } else {
      this.selectedAccountProfileId.set('');
    }

    // MCP default (Claude only)
    this.selectedMcpProfileId.set(agent === 'claude' && isSameAgent ? (prev?.mcpProfileId ?? '') : '');

    // Model / profile default
    if (agent === 'claude' || agent === 'codex') {
      const profiles = this.profiles().filter((p) => profileServes(p, agent));
      const rawPrevModel = explicitCliModel(prev?.model ?? '') ?? explicitCliModel(sess.modelName ?? '');
      if (isSameAgent && prev?.profileId) {
        if (prev.profileId === CLI_NATIVE_PROFILE_ID) {
          this.profileChoice.set(OFFICIAL_MODEL_PREFIX + (rawPrevModel ?? ''));
          return;
        }
        if (profiles.some((p) => p.id === prev.profileId)) {
          this.profileChoice.set(prev.profileId);
          return;
        }
      }
      if (isSameAgent && rawPrevModel) {
        const matchedProfile = profiles.find((p) => profileModel(p, agent) === rawPrevModel);
        if (matchedProfile) {
          this.profileChoice.set(matchedProfile.id);
          return;
        }
        this.profileChoice.set(OFFICIAL_MODEL_PREFIX + rawPrevModel);
        return;
      }
      const defaultProfile = profiles.find((p) => p.isDefault);
      this.profileChoice.set(defaultProfile?.id ?? OFFICIAL_MODEL_PREFIX);
      return;
    }

    // OpenCode / Pi / Grok / Antigravity
    if (isSameAgent) {
      this.freeformModel.set(
        explicitCliModel(prev?.model ?? '') ?? explicitCliModel(sess.modelName ?? '') ?? '',
      );
    } else {
      this.freeformModel.set('');
    }
  }

  protected modelOfProfile(profile: ModelProfile): string {
    const agent = this.targetAgent();
    if (agent !== 'claude' && agent !== 'codex') return '';
    return profileModel(profile, agent as AgentProtocol);
  }

  protected profileNeedsKey(profile: ModelProfile): boolean {
    const agent = this.targetAgent();
    if (agent !== 'claude' && agent !== 'codex') return false;
    return needsCredential(profile, agent as AgentProtocol);
  }

  protected accountOptionLabel(account: AccountProfile): string {
    const tags: string[] = [];
    if (account.isDefault) tags.push(this.i18n.t('accountSwitch.default'));
    tags.push(this.i18n.t(account.authenticated ? 'common.authenticated' : 'common.unauthenticated'));
    return `${account.name} (${tags.join(' · ')})`;
  }

  protected confirm(): void {
    if (!this.canConfirm()) return;
    const sess = this.session();
    const target = this.targetAgent();
    const accountId = this.supportsAccounts() ? this.resolvedAccountProfileId() || undefined : undefined;
    const autoConfirm = this.autoConfirm() || undefined;

    if (target === 'claude' || target === 'codex') {
      const choice = this.profileChoice();
      const official = officialModelId(choice);
      const profileId = official !== undefined ? CLI_NATIVE_PROFILE_ID : choice || undefined;
      const model = official !== undefined ? official || undefined : undefined;
      this.confirmed.emit({
        session: sess,
        targetAgentType: target,
        profileId,
        mcpProfileId: target === 'claude' ? this.selectedMcpProfileId() || undefined : undefined,
        accountProfileId: accountId,
        model,
        autoConfirm,
      });
      return;
    }

    this.confirmed.emit({
      session: sess,
      targetAgentType: target,
      accountProfileId: accountId,
      model: this.freeformModel().trim() || undefined,
      autoConfirm,
    });
  }
}
