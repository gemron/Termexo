import {
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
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
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import type { ClaudePermissionMode } from '../core/models/workspace.models';
import { ClaudePermissionsComponent, type ClaudePermissionChoice, savedClaudeChoice, claudeLaunchPermissions } from './claude-permissions';

export type TerminalHandoffSource = Pick<
  AgentSession,
  'agentType' | 'title' | 'projectPath' | 'modelName' | 'accountProfileId' | 'branch'
> & { terminalId: string };

type SessionResumeSource = AgentSession | TerminalHandoffSource;

export interface ResumeSessionValue {
  session: SessionResumeSource;
  /** Target agent chosen to resume or take over this session (defaults to session.agentType). */
  targetAgentType?: NativeAgentType;
  profileId?: string;
  mcpProfileId?: string;
  accountProfileId?: string;
  model?: string;
  autoConfirm?: boolean;
  claudePermissionMode?: ClaudePermissionMode;
  skipPermissions?: boolean;
}

/** Profiles and launch settings a previous run of a session used, or null when it never ran here. */
export type SessionLaunchProfiles = {
  profileId?: string;
  mcpProfileId?: string;
  accountProfileId?: string;
  model?: string;
  autoConfirm?: boolean;
  claudePermissionMode?: ClaudePermissionMode;
} | null;

const TARGET_AGENT_ORDER: readonly NativeAgentType[] = [
  'claude',
  'codex',
  'opencode',
  'pi',
  'grok',
  'antigravity',
  'kimi',
  'amp',
];

@Component({
  selector: 'app-session-resume-dialog',
  imports: [FormsModule, IconComponent, ModalFocusDirective, TranslatePipe, ClaudePermissionsComponent],
  template: `
    <div class="backdrop modal modal-open" (mousedown)="!busy() && cancelled.emit()">
      <section
        class="dialog resume-dialog modal-box"
        appModal
        (dismissModal)="!busy() && cancelled.emit()"
        role="dialog"
        aria-modal="true"
        [attr.aria-busy]="busy()"
        aria-labelledby="session-resume-title"
        (mousedown)="$event.stopPropagation()"
      >
        <header>
          <div>
            <h2 id="session-resume-title">{{ 'sessionResume.title' | t }}</h2>
            <p>{{ (isTerminalHandoff() ? 'sessionResume.terminalSubtitle' : 'sessionResume.subtitle') | t }}</p>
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

        <div class="resume-body">
          <div class="source-card" role="group" [attr.aria-label]="'sessionResume.sourceLabel' | t">
            <span class="source-agent-icon" [attr.data-agent]="session().agentType">
              <app-icon [name]="agentIcon(session().agentType)" [size]="16" />
            </span>
            <div class="source-copy">
              <strong [title]="session().title">{{ session().title }}</strong>
              <small>
                <span class="source-meta-tag">{{ agentName(session().agentType) }}</span>
                @if (session().modelName) {
                  <i>·</i>
                  <span class="source-model" [title]="session().modelName ?? ''">{{ session().modelName }}</span>
                }
                <i>·</i>
                @if (isTerminalHandoff()) {
                  <span>{{ 'handoff.currentTerminal' | t }}</span>
                } @else {
                  <span>{{ 'common.messages' | t: { count: sourceMessageCount() } }}</span>
                }
              </small>
              @let directory = session().projectPath || projectPath();
              @if (sourceAccount() || directory) {
                <small class="source-location">
                  @if (sourceAccount(); as account) {
                    <span class="source-account" [title]="'sessionResume.sourceAccount' | t: { name: account }">
                      <app-icon name="users" [size]="12" />
                      <bdi>{{ account }}</bdi>
                    </span>
                  }
                  @if (directory) {
                    <span class="source-project" [title]="directory">
                      <app-icon name="folder" [size]="12" />
                      <span dir="rtl"><bdi dir="ltr">{{ directory }}</bdi></span>
                    </span>
                  }
                </small>
              }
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
                  <span class="agent-chip-icon">
                    <app-icon [name]="agentIcon(agent)" [size]="14" />
                  </span>
                  <span class="agent-chip-name">{{ agentName(agent) }}</span>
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
              @if (resumeAmpThread()) {
                <span class="field-hint">{{ 'launch.ampModelLocked' | t }}</span>
              } @else if (isProfileAgent()) {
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
                  [placeholder]="(targetAgent() === 'amp' ? 'launch.ampModelHelp' : 'sessionResume.modelPlaceholder') | t"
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

          @if (targetAgent() === 'claude') {
            <app-claude-permissions [choice]="claudePermission()" [customEndpoint]="customClaudeEndpoint()" [busy]="busy()"
              (changed)="claudePermission.set($event)" />
          } @else if (targetAgent() !== 'amp' && targetAgent() !== 'pi') {
            <div class="auto-confirm-section">
              <label class="auto-confirm-card" [class.enabled]="autoConfirm()" [class.disabled]="busy()">
                <span class="auto-confirm-copy">
                  <strong>{{ (targetAgent() === 'grok' || targetAgent() === 'antigravity' || targetAgent() === 'kimi'
                    ? 'launch.autoAll' : 'launch.autoConfirm') | t }}</strong>
                  <small>{{ ('launch.' + targetAgent() + 'AutoConfirmHelp') | t }}</small>
                </span>
                <input
                  type="checkbox"
                  class="switch-input"
                  data-testid="resume-auto-confirm"
                  [disabled]="busy()"
                  [ngModel]="autoConfirm()"
                  (ngModelChange)="autoConfirm.set($event)"
                />
              </label>
            </div>
          } @else {
            <small>{{ 'launch.nativePermissions' | t }}</small>
          }

          <div class="strategy-banner" [attr.data-mode]="resumeStrategy()">
            <span class="strategy-icon">
              <app-icon [name]="strategyIcon()" [size]="15" />
            </span>
            <div class="strategy-copy">
              <strong>{{ strategyTitle() }}</strong>
              <p>{{ strategyBody() }}</p>
            </div>
          </div>
        </div>

        <footer>
          @if (retryAvailable()) {
            <div class="resume-retry" id="resume-error" role="alert">
              <app-icon name="triangle-alert" [size]="14" />
              <span [title]="retryMessage()">{{ retryMessage() }}</span>
            </div>
          }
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
            [attr.aria-describedby]="retryAvailable() ? 'resume-error' : null"
            [title]="confirmLabel()"
            [disabled]="busy() || !canConfirm()"
            (click)="confirm()"
          >
            <app-icon [name]="retryAvailable() ? 'refresh' : 'play'" [size]="12" />
            {{ busy() ? ('status.starting' | t) : retryAvailable() ? ('common.retry' | t) : confirmLabel() }}
          </button>
        </footer>
      </section>
    </div>
  `,
  styleUrls: ['./dialog.scss', './launch-dialog.scss'],
  styles: `
    .backdrop > .resume-dialog {
      width: min(568px, 100%);
      min-height: 0;
      max-height: calc(100vh - 36px);
      max-height: calc(100dvh - 36px);
      overflow: hidden;
      padding: 0 20px 18px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr) auto;
      border-color: color-mix(in oklab, var(--border-strong) 82%, var(--color-primary) 18%);
      box-shadow:
        0 26px 78px rgb(0 0 0 / 54%),
        inset 0 1px 0 color-mix(in oklab, white 7%, transparent);
    }

    .resume-body {
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      margin: 0 -8px;
      padding: 14px 8px;
      scroll-padding-block: 12px;
      gap: 14px;
      scrollbar-width: thin;
    }

    .resume-body > * {
      flex-shrink: 0;
      min-width: 0;
    }

    .resume-dialog > header {
      min-height: 66px;
      padding: 4px 0;
    }

    .resume-dialog > footer {
      margin-top: 0;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      flex-wrap: wrap;
      gap: 8px;
    }

    .resume-dialog > footer button {
      height: 34px;
      padding: 0 15px;
      font-size: var(--ui-text-12);
      font-weight: 560;
      gap: 6px;
    }

    .source-card {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: linear-gradient(
        135deg,
        color-mix(in oklab, var(--surface-inset) 84%, var(--surface-2)),
        color-mix(in oklab, var(--surface-inset) 95%, transparent)
      );
      box-shadow: inset 0 1px 0 color-mix(in oklab, white 4%, transparent);
    }

    .source-agent-icon {
      display: grid;
      place-items: center;
      width: 36px;
      height: 36px;
      flex: none;
      border-radius: 10px;
      border: 1px solid color-mix(in oklab, var(--color-primary) 26%, var(--border));
      background: color-mix(in oklab, var(--color-primary) 14%, var(--surface-2));
      color: var(--color-primary);
    }

    .source-agent-icon[data-agent='claude'] {
      border-color: rgba(235, 145, 80, 0.34);
      background: rgba(235, 145, 80, 0.14);
      color: #f2a96b;
    }

    .source-agent-icon[data-agent='codex'] {
      border-color: rgba(62, 198, 145, 0.34);
      background: rgba(62, 198, 145, 0.14);
      color: #4fdca5;
    }

    .source-agent-icon[data-agent='antigravity'] {
      border-color: rgba(105, 165, 250, 0.34);
      background: rgba(105, 165, 250, 0.14);
      color: #7eb8ff;
    }

    .source-copy {
      min-width: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .source-copy strong {
      font-size: var(--ui-text-13-5);
      font-weight: 650;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .source-copy small {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      font-size: var(--ui-text-11-5);
      color: var(--text-muted);
    }

    .source-copy .source-location {
      flex-wrap: nowrap;
      gap: 12px;
      color: var(--text-secondary);
      font-size: var(--ui-text-11);
    }

    .source-account,
    .source-project,
    .resume-retry {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .source-account:not(:only-child) {
      flex: none;
      max-width: 44%;
    }

    .source-project {
      color: var(--text-muted);
    }

    .source-model,
    .source-account bdi,
    .source-project > span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .resume-retry {
      flex: 0 0 100%;
      gap: 8px;
      color: var(--text-secondary);
      font-size: var(--ui-text-11-5);
      line-height: 1.45;
    }

    .resume-retry app-icon {
      flex: none;
      color: var(--color-warning);
    }

    .resume-retry span {
      display: -webkit-box;
      overflow: hidden;
      overflow-wrap: anywhere;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
    }

    .source-meta-tag {
      padding: 1px 6px;
      border-radius: 5px;
      background: var(--surface-2);
      color: var(--text-secondary);
      font-weight: 540;
    }

    .source-copy i {
      font-style: normal;
      opacity: 0.45;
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

    .resume-field select,
    .resume-field input[type='text'] {
      width: 100%;
      height: 36px;
      border-radius: 9px;
      border-color: var(--border-strong);
      background: var(--surface-inset);
      color: var(--text);
      font-size: var(--ui-text-12-5);
      transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
    }

    .resume-field select:hover:not(:disabled),
    .resume-field input[type='text']:hover:not(:disabled) {
      border-color: color-mix(in oklab, var(--border-strong) 65%, var(--text-secondary));
    }

    .resume-field select:focus,
    .resume-field input[type='text']:focus {
      outline: none;
      border-color: var(--color-primary);
      box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-primary) 16%, transparent);
    }

    .field-label {
      font-size: var(--ui-text-11-5);
      font-weight: 620;
      color: var(--text-secondary);
      letter-spacing: 0.01em;
    }

    .agent-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }

    .agent-chip {
      display: flex;
      container-type: inline-size;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: color-mix(in oklab, var(--surface-2) 56%, var(--surface-inset));
      color: var(--text-secondary);
      font-size: var(--ui-text-12);
      font-weight: 540;
      text-align: left;
      cursor: pointer;
      transition:
        border-color 0.16s ease,
        background 0.16s ease,
        color 0.16s ease,
        box-shadow 0.16s ease,
        transform 0.12s ease;
      min-width: 0;
    }

    .agent-chip-icon {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      flex: none;
      border-radius: 6px;
      background: color-mix(in oklab, var(--surface-inset) 80%, transparent);
      color: var(--text-secondary);
      transition: background 0.16s ease, color 0.16s ease;
    }

    .agent-chip-name {
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-chip em {
      margin-left: auto;
      padding: 2px 6px;
      border-radius: 999px;
      background: color-mix(in oklab, var(--color-primary) 16%, transparent);
      color: var(--color-primary);
      font-style: normal;
      font-size: var(--ui-text-9-5);
      font-weight: 620;
      line-height: 1.2;
      flex: none;
    }

    /* Keep the Agent name readable. The source card above already identifies the original. */
    @container (max-width: 144px) {
      .agent-chip em {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }

      .agent-chip-name {
        white-space: normal;
        overflow-wrap: anywhere;
      }
    }

    .agent-chip:hover:not(:disabled) {
      border-color: var(--border-strong);
      background: color-mix(in oklab, var(--surface-2) 86%, var(--surface-inset));
      color: var(--text);
      transform: translateY(-1px);
    }

    .agent-chip.selected {
      border-color: color-mix(in oklab, var(--color-primary) 72%, var(--border));
      background: linear-gradient(
        145deg,
        color-mix(in oklab, var(--color-primary) 18%, var(--surface-2)),
        color-mix(in oklab, var(--color-primary) 9%, var(--surface-raised))
      );
      color: var(--text);
      font-weight: 620;
      box-shadow:
        0 4px 14px color-mix(in oklab, var(--color-primary) 14%, transparent),
        inset 0 1px 0 color-mix(in oklab, white 8%, transparent);
    }

    .agent-chip.selected .agent-chip-icon {
      background: color-mix(in oklab, var(--color-primary) 20%, transparent);
      color: var(--color-primary);
    }

    .agent-chip.unavailable {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .self-managed-note {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 9px 12px;
      border: 1px dashed var(--border-strong);
      border-radius: 9px;
      background: color-mix(in oklab, var(--surface-inset) 70%, transparent);
      font-size: var(--ui-text-11-5);
      color: var(--text-muted);
    }

    .auto-confirm-section {
      display: block;
    }

    .auto-confirm-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 11px 13px;
      border: 1px solid var(--border);
      border-radius: 11px;
      background: color-mix(in oklab, var(--surface-2) 48%, var(--surface-inset));
      cursor: pointer;
      transition: border-color 0.16s ease, background 0.16s ease;
    }

    .auto-confirm-card:hover:not(.disabled) {
      border-color: var(--border-strong);
      background: color-mix(in oklab, var(--surface-2) 72%, var(--surface-inset));
    }

    .auto-confirm-card.enabled {
      border-color: color-mix(in oklab, var(--color-warning, #ebae42) 48%, var(--border));
      background: color-mix(in oklab, var(--color-warning, #ebae42) 9%, var(--surface-raised));
    }

    .auto-confirm-card.disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .auto-confirm-copy {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }

    .auto-confirm-copy strong {
      font-size: var(--ui-text-12-5);
      font-weight: 620;
      color: var(--text);
    }

    .auto-confirm-copy small {
      font-size: var(--ui-text-11);
      line-height: 1.45;
      color: var(--text-muted);
    }

    .switch-input {
      appearance: none;
      -webkit-appearance: none;
      position: relative;
      flex: none;
      width: 38px;
      height: 22px;
      margin: 0;
      padding: 0;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--surface-inset);
      cursor: pointer;
      transition: background 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
    }

    .switch-input::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 999px;
      background: var(--text-secondary);
      box-shadow: 0 1px 3px rgb(0 0 0 / 35%);
      transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.18s ease;
    }

    .switch-input:checked {
      border-color: var(--color-warning, #ebae42);
      background: var(--color-warning, #ebae42);
    }

    .switch-input:checked::after {
      transform: translateX(16px);
      background: #14191c;
    }

    .switch-input:focus-visible {
      outline: none;
      box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-primary) 28%, transparent);
    }

    .strategy-banner {
      display: flex;
      align-items: flex-start;
      gap: 11px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid rgba(62, 198, 145, 0.3);
      background: linear-gradient(135deg, rgba(62, 198, 145, 0.11), rgba(62, 198, 145, 0.04));
      color: var(--text);
    }

    .strategy-banner[data-mode='cross_account'] {
      border-color: rgba(235, 174, 66, 0.38);
      background: linear-gradient(135deg, rgba(235, 174, 66, 0.12), rgba(235, 174, 66, 0.04));
    }

    .strategy-banner:is([data-mode='cross_agent'], [data-mode='terminal_handoff']) {
      border-color: rgba(83, 178, 233, 0.38);
      background: linear-gradient(135deg, rgba(83, 178, 233, 0.13), rgba(83, 178, 233, 0.04));
    }

    .strategy-icon {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      flex: none;
      margin-top: 1px;
      border-radius: 8px;
      background: rgba(62, 198, 145, 0.16);
      color: var(--accent, #3ec691);
    }

    .strategy-banner[data-mode='cross_account'] .strategy-icon {
      background: rgba(235, 174, 66, 0.16);
      color: var(--warning, #ebae42);
    }

    .strategy-banner:is([data-mode='cross_agent'], [data-mode='terminal_handoff']) .strategy-icon {
      background: rgba(83, 178, 233, 0.18);
      color: var(--info, #53b2e9);
    }

    .strategy-copy {
      min-width: 0;
    }

    .strategy-banner strong {
      display: block;
      font-size: var(--ui-text-12-5);
      font-weight: 650;
      color: var(--text);
    }

    .strategy-banner p {
      margin: 4px 0 0;
      font-size: var(--ui-text-11-5);
      line-height: 1.55;
      color: var(--text-secondary);
    }

    @media (max-width: 520px) {
      .backdrop > .resume-dialog {
        padding: 0 12px 12px;
      }

      .resume-body {
        padding-block: 11px;
        gap: 11px;
      }

      .source-card {
        padding: 10px;
        gap: 8px;
      }

      .source-copy .source-location {
        align-items: flex-start;
        flex-direction: column;
        gap: 4px;
      }

      .source-copy .source-account,
      .source-project {
        max-width: 100%;
      }

      .resume-dialog > footer {
        padding-top: 10px;
      }

      .resume-dialog > footer button {
        height: auto;
        min-height: 36px;
        padding: 7px 12px;
        white-space: normal;
      }

      .agent-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @media (max-width: 370px) {
      .agent-chip {
        gap: 5px;
        padding-inline: 6px;
      }

      .source-copy small i {
        display: none;
      }
    }

    @media (max-height: 480px) {
      .backdrop > .resume-dialog {
        padding-bottom: 8px;
      }

      .resume-dialog > header {
        min-height: 40px;
      }

      .resume-dialog > header p {
        display: none;
      }

      .resume-dialog > footer {
        padding-top: 8px;
      }

      .resume-retry span {
        -webkit-line-clamp: 2;
      }
    }
  `,
})
export class SessionResumeDialogComponent {
  private readonly i18n = inject(I18nService);
  private readonly agents = inject(AgentService);
  private readonly modelCatalog = inject(ModelCatalogService);
  private readonly codexCatalog = inject(CodexModelCatalogService);
  private readonly readOnly = inject(RemoteConnectionService).readOnly;

  readonly session = input.required<SessionResumeSource>();
  readonly installations = input.required<Record<NativeAgentType, AgentInstallation | null>>();
  readonly profiles = input<ModelProfile[]>([]);
  readonly mcpProfiles = input<McpProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly previousProfiles = input<SessionLaunchProfiles>(null);
  readonly projectPath = input('');
  readonly busy = input(false);
  readonly retryAvailable = input(false);
  readonly resumeError = input<string | null>(null);
  protected readonly retryMessage = computed(() => {
    const message = this.resumeError()?.replace(/\s+/g, ' ').trim();
    if (!message) return this.i18n.t('sessionResume.retryHint');
    const chars = Array.from(message);
    return chars.length > 160 ? chars.slice(0, 159).join('') + '…' : message;
  });

  readonly confirmed = output<ResumeSessionValue>();
  readonly cancelled = output<void>();

  protected readonly agentOrder = TARGET_AGENT_ORDER;
  protected readonly officialPrefix = OFFICIAL_MODEL_PREFIX;

  protected readonly isTerminalHandoff = computed(() => 'terminalId' in this.session());
  protected readonly sourceMessageCount = computed(() => {
    const source = this.session();
    return 'terminalId' in source ? 0 : source.messageCount;
  });
  protected readonly sourceAccount = computed(() => {
    const session = this.session();
    const id = session.accountProfileId || this.previousProfiles()?.accountProfileId;
    if (!id) return '';
    return this.accountProfiles().find(
      (account) => account.agentType === session.agentType && account.id === id,
    )?.name ?? id;
  });
  private readonly chosenAgent = linkedSignal<SessionResumeSource, NativeAgentType | null>({
    source: this.session,
    computation: () => null,
  });
  protected readonly targetAgent = computed(() => {
    const chosen = this.chosenAgent();
    if (chosen) return chosen;
    const source = this.session().agentType;
    if (this.isTerminalHandoff()) {
      const other = TARGET_AGENT_ORDER.find((agent) => agent !== source && this.isAgentHealthy(agent));
      if (other) return other;
    }
    return this.isAgentHealthy(source)
      ? source
      : (TARGET_AGENT_ORDER.find((agent) => this.isAgentHealthy(agent)) ?? source);
  });
  protected readonly profileChoice = signal<string>(OFFICIAL_MODEL_PREFIX);
  protected readonly freeformModel = signal<string>('');
  protected readonly selectedAccountProfileId = signal<string>('');
  protected readonly selectedMcpProfileId = signal<string>('');
  // Permission flags have different meanings across CLIs. Never carry an Auto
  // preference across an agent change (it could become a full bypass).
  protected readonly autoConfirm = linkedSignal({
    source: () => ({ session: this.session(), target: this.targetAgent() }),
    computation: ({ session, target }) =>
      target === session.agentType && untracked(() => Boolean(this.previousProfiles()?.autoConfirm)),
  });
  protected readonly customClaudeEndpoint = computed(() =>
    !!this.agentModelProfiles().find(profile => profile.id === this.profileChoice())?.claudeBaseUrl?.trim(),
  );
  protected readonly claudePermission = linkedSignal({
    source: () => ({
      session: this.session(), target: this.targetAgent(), profile: this.profileChoice(),
      account: this.resolvedAccountProfileId(), mcp: this.selectedMcpProfileId(),
    }),
    computation: (source, previous): ClaudePermissionChoice => {
      if (previous?.source.session === source.session && previous.source.target === source.target) {
        return savedClaudeChoice(previous.value);
      }
      if (source.target !== 'claude' || source.session.agentType !== 'claude') return 'default';
      const saved = untracked(() => this.previousProfiles());
      return saved?.autoConfirm ? 'auto' : savedClaudeChoice(saved?.claudePermissionMode);
    },
  });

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

  protected readonly resumeStrategy = computed(() => {
    if (this.isTerminalHandoff()) return 'terminal_handoff';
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

  protected readonly resumeAmpThread = computed(
    () => this.targetAgent() === 'amp' && this.resumeStrategy() === 'native',
  );

  protected readonly strategyIcon = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'cross_agent' || mode === 'terminal_handoff') return 'sparkles';
    if (mode === 'cross_account') return 'users';
    return 'history';
  });

  protected readonly strategyTitle = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'terminal_handoff') return this.i18n.t('sessionResume.strategyTerminalTitle');
    if (mode === 'cross_agent') return this.i18n.t('sessionResume.strategyCrossAgentTitle');
    if (mode === 'cross_account') return this.i18n.t('sessionResume.strategyCrossAccountTitle');
    return this.i18n.t('sessionResume.strategyNativeTitle');
  });

  protected readonly strategyBody = computed(() => {
    const mode = this.resumeStrategy();
    if (mode === 'terminal_handoff') return this.i18n.t('sessionResume.strategyTerminalBody');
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
    if (mode === 'cross_agent' || mode === 'terminal_handoff') {
      return this.i18n.t('sessionResume.confirmCrossAgent', {
        agent: this.agentName(this.targetAgent()),
      });
    }
    if (mode === 'cross_account') {
      return this.i18n.t('sessionResume.confirmAccountSwitch');
    }
    return this.i18n.t('sessionResume.confirm');
  });

  protected readonly canConfirm = computed(
    () => !this.readOnly() && this.isAgentHealthy(this.targetAgent()) &&
      (this.targetAgent() !== 'claude' || this.claudePermission() !== 'review'),
  );

  constructor() {
    // Apply defaults when the session or target changes. Background refreshes must not
    // reapply the defaults over the user's selections.
    effect(() => {
      this.session();
      const agent = this.targetAgent();
      untracked(() => this.applyDefaultsForTarget(agent));
    });

    // Only the active target owns the loading indicator. Switching Agent or Codex account
    // invalidates both the old catalog and any late reply without resetting the selection.
    effect((onCleanup) => {
      const agent = this.targetAgent();
      this.codexModels.set([]);
      this.loadingCatalog.set(false);
      if (this.readOnly() || (agent !== 'codex' && agent !== 'antigravity')) return;
      if (agent === 'antigravity' && untracked(this.antigravityModels).length > 0) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      this.loadingCatalog.set(true);
      const finish = () => {
        if (active) this.loadingCatalog.set(false);
      };
      if (agent === 'antigravity') {
        void this.agents.listAntigravityModels().then((models) => {
          if (active) this.antigravityModels.set(models);
          finish();
        }, finish);
        return;
      }
      const accountId = this.resolvedAccountProfileId();
      const directory = this.session().projectPath || this.projectPath();
      void this.codexCatalog.load(accountId, directory).then(
        (catalog) => {
          if (!active) return;
          this.codexModels.set(
            catalog.models.map((m) => ({ id: m.id, name: m.displayName || m.id })),
          );
          finish();
        },
        finish,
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
    this.chosenAgent.set(agent);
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
    if (this.busy() || !this.canConfirm()) return;
    const sess = this.session();
    const target = this.targetAgent();
    const accountId = this.supportsAccounts() ? this.resolvedAccountProfileId() || undefined : undefined;
    const autoConfirm = target === 'amp' || target === 'pi' ? undefined : this.autoConfirm() || undefined;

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
        ...(target === 'claude' ? claudeLaunchPermissions(this.claudePermission()) : { autoConfirm }),
      });
      return;
    }

    this.confirmed.emit({
      session: sess,
      targetAgentType: target,
      accountProfileId: accountId,
      model: this.resumeAmpThread() ? undefined : this.freeformModel().trim() || undefined,
      autoConfirm,
    });
  }
}
