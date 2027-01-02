import '../core/i18n/checks.i18n';
import '../core/i18n/reconnect.i18n';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import '../core/i18n/delivery.i18n';
import type { DiagnosticContext } from '../core/models/diagnostic-context';
import { DiagnosticChecks, type DiagnosticRow } from '../core/services/diagnostic-checks';
import { EmailNotificationsPanelComponent } from './email-notifications-panel';
import { WechatNotificationsPanelComponent } from './wechat-notifications-panel';
import { registerTranslations } from '../core/i18n/i18n.service';
import { ProfileDrafts, type ProfileSaveCompleted } from './profile-drafts';
import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import { I18nService } from '../core/i18n/i18n.service';
import { registerOnboardingTranslations } from '../core/i18n/onboarding.i18n';
import { AgentService, agentReadiness } from '../core/services/agent.service';
import { ModelCatalogService } from '../core/services/model-catalog.service';
import type { ModelUpgrade } from '../core/models/model-catalog';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  ACCOUNT_LOGIN_OPTIONS,
  accountLoginOption,
  type AccountLoginMethod,
} from '../core/models/account-login';
import {
  AccountAgentType,
  AccountProfile,
  AccountProfileInput,
  AgentInstallation,
  type AgentProtocol,
  CLAUDE_EFFORT_LEVELS,
  CODEX_REASONING_EFFORT_LEVELS,
  CUSTOM_PROVIDER,
  findProviderPreset,
  groupProfilesByProvider,
  McpProfile,
  McpProfileInput,
  ModelProfile,
  ModelProfileInput,
  NetworkProfile,
  NetworkProfileInput,
  NetworkProfileScope,
  NetworkTestResult,
  ManagedAgentType,
  PROVIDER_PRESETS,
  type ProviderApiModel,
} from '../core/models/agent.models';
import { createId } from '../core/models/identifiers';
import { AboutPanelComponent } from './about-panel';
import { AppUpdatePanelComponent } from './app-update-panel';
import { AppearancePanelComponent } from './appearance-panel';
import { ApprovalSettingsPanelComponent } from './approval-settings-panel';
import { ShortcutsPanelComponent } from './shortcuts-panel';
import { WorkbenchPreferencesPanelComponent } from './workbench-preferences-panel';
import '../core/i18n/workbench-preferences.i18n';
import '../core/i18n/approval.i18n';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import { IconComponent } from '../shared/icon/icon';
import { RemoteAccessPanelComponent } from './remote-access-panel';
import { StoragePanelComponent } from './storage-panel';
import { McpServerPanelComponent } from './mcp-server-panel';
import { registerMcpServerTranslations } from '../core/i18n/mcp-server.i18n';
import { AGENT_ICONS, AGENT_LABELS } from '../core/models/workspace.models';
import { AgentInstallPanelComponent } from './agent-install-panel';
import { isTauriRuntime } from '../core/services/tauri-runtime';
import { WindowControlsService, type WindowCloseBehavior } from '../core/services/window-controls.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';

export type SettingsTab =
  | 'shortcuts'
  | 'workbench'
  | 'diagnostics'
  | 'appearance'
  | 'approval'
  | 'window'
  | 'updates'
  | 'about'
  | 'cli'
  | 'accounts'
  | 'models'
  | 'mcp'
  | 'mcp-server'
  | 'email'
  | 'wechat'
  | 'network'
  | 'remote'
  | 'storage';

registerMcpServerTranslations();
registerOnboardingTranslations();
registerTranslations({
  en: {
    'email.keywords': 'mail alert SMTP inbox approval waiting input notify',
    'wechat.tab': 'WeChat notifications',
    'settings.hostCredentialStorage': 'Host operating system credential store',
  },
  'zh-CN': {
    'email.keywords': '邮箱 邮件 绑定 提醒 等待输入 待审批 授权码 SMTP Email',
    'wechat.tab': '微信通知',
    'settings.hostCredentialStorage': '宿主操作系统凭据存储',
  },
});

interface ModelEditorDraft {
  modelName: string;
  modelProvider: string;
  claudeEnabled: boolean;
  claudeModel: string;
  claudeBaseUrl: string;
  codexEnabled: boolean;
  codexModel: string;
  codexBaseUrl: string;
  claudeContext1m: boolean;
  claudeEffort: string;
  codexReasoningEffort: string;
  apiKey: string;
  isDefault: boolean;
  clearCredential: boolean;
  modelPlanAlertThreshold: number;
}

/** Matches the backend default for a profile that has never had a threshold set. */
const DEFAULT_ALERT_THRESHOLD = 80;

@Component({
  selector: 'app-agent-settings-dialog',
  providers: [DiagnosticChecks],
  imports: [
    EmailNotificationsPanelComponent,
    WechatNotificationsPanelComponent,
    ModalFocusDirective,
    FormsModule,
    IconComponent,
    RemoteAccessPanelComponent,
    StoragePanelComponent,
    McpServerPanelComponent,
    AgentInstallPanelComponent,
    AboutPanelComponent,
    AppUpdatePanelComponent,
    AppearancePanelComponent,
    ApprovalSettingsPanelComponent,
    ShortcutsPanelComponent,
    WorkbenchPreferencesPanelComponent,
    TranslatePipe,
  ],
  template: `
    <div class="backdrop modal modal-open" (mousedown)="requestClose()">
      <section
        class="agent-dialog settings-dialog modal-box"
        appModal
        (dismissModal)="requestClose()"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-settings-title"
        (mousedown)="$event.stopPropagation()"
      >
        <header>
          <div class="dialog-title">
            <span class="title-icon"><app-icon name="settings" [size]="17" /></span>
            <div>
              <h2 id="agent-settings-title">{{ 'workspace.settings' | t }}</h2>
            </div>
          </div>
          <button
            type="button"
            class="btn btn-square btn-ghost btn-sm"
            [title]="'common.close' | t"
            [attr.aria-label]="'common.close' | t"
            (click)="requestClose()"
          >
            <app-icon name="x" [size]="15" />
          </button>
        </header>

        <nav class="settings-navigation" [attr.aria-label]="'settings.categories' | t">
          <label class="settings-search">
            <app-icon name="search" [size]="15" />
            <input type="search" [attr.aria-label]="'settings.findCategory' | t"
              [placeholder]="'settings.findCategory' | t" [ngModel]="categoryQuery()"
              (ngModelChange)="categoryQuery.set($event)" (keydown.escape)="clearSearch($event)"
              (keydown.enter)="openSearchResult($event)" />
          </label>
          @for (group of visibleGroups(); track group.section) {
            <section>
              <h3>{{ group.section | t }}</h3>
              @for (category of group.tabs; track category.id) {
                <button type="button" [class.active]="tab() === category.id"
                  [attr.aria-current]="tab() === category.id ? 'page' : null" (click)="selectTab(category.id)">
                  <app-icon [name]="category.icon" [size]="15" />{{ category.label | t }}
                </button>
              }
            </section>
          } @empty {
            <p role="status">{{ 'settings.noCategory' | t }}</p>
          }
        </nav>
        <select
          class="settings-category-select"
          [attr.aria-label]="'settings.categories' | t"
          [ngModel]="tab()"
          (ngModelChange)="selectTab($event)"
        >
          @for (group of tabGroups; track group.section) {
            <optgroup [label]="group.section | t">
              @for (category of group.tabs; track category.id) {
                <option [value]="category.id">{{ category.label | t }}</option>
              }
            </optgroup>
          }
        </select>
        @if (confirmClose()) {
          <div class="unsaved-notice" role="alert">
            <span>{{ 'settings.unsavedClose' | t }}</span>
            <button type="button" class="secondary" (click)="confirmClose.set(false)">
              {{ 'settings.keepEditing' | t }}
            </button>
            <button type="button" class="danger" (click)="discardChanges()" [disabled]="saving()">
              {{ 'settings.discardClose' | t }}
            </button>
          </div>
        }
        <div class="settings-body">
          @switch (tab()) {
            @case ('workbench') {
              <app-workbench-preferences-panel />
            }
            @case ('shortcuts') {
              <app-shortcuts-panel />
            }
            @case ('appearance') {
              <app-appearance-panel />
            }
            @case ('approval') {
              <app-approval-settings-panel />
            }
            @case ('window') {
              <section class="profile-editor window-close-settings" aria-labelledby="window-settings-title">
                <h3 id="window-settings-title">{{ 'windowClose.settings' | t }}</h3>
                <label>
                  <span>{{ 'windowClose.onClose' | t }}</span>
                  <select class="select" [value]="windowControls.closeBehavior()"
                    [disabled]="windowControls.closeBehaviorSaving()"
                    aria-describedby="window-settings-hint"
                    (change)="setWindowCloseBehavior($any($event.target))">
                    <option value="ask">{{ 'windowClose.ask' | t }}</option>
                    <option value="background">{{ 'windowClose.background' | t }}</option>
                    <option value="exit">{{ 'windowClose.exit' | t }}</option>
                  </select>
                </label>
                <p id="window-settings-hint" class="field-hint">{{ 'windowClose.settingsHint' | t }}</p>
                @if (windowControls.closeBehaviorError()) {
                  <p class="field-error" role="alert">{{ 'windowClose.settingsError' | t }}</p>
                }
                <label>
                  <span>{{ 'windowClose.onStartup' | t }}</span>
                  <select class="select" [value]="restore.mode()"
                    aria-describedby="terminal-restore-hint"
                    (change)="setRestoreMode($any($event.target))">
                    <option value="on-demand">{{ 'windowClose.onDemand' | t }}</option>
                    <option value="batch">{{ 'windowClose.batch' | t }}</option>
                  </select>
                </label>
                <p id="terminal-restore-hint" class="field-hint">
                  {{ (restore.mode() === 'batch' ? 'windowClose.batchHint' : 'windowClose.onDemandHint') | t }}
                </p>
                @if (restore.saveFailed()) {
                  <p class="field-error" role="alert">{{ 'windowClose.settingsError' | t }}</p>
                }
              </section>
            }
            @case ('diagnostics') {
              <section class="diagnostic-panel" aria-labelledby="diagnostic-title">
                @if (diagnosticContext(); as context) {
                  <section class="focused-checks" data-testid="focused-checks">
                    <h3>{{ 'checks.heading' | t }}</h3>
                    <ul aria-live="polite">
                      @for (row of checks.rows(); track row.kind) {
                        <li [attr.data-check]="row.kind" [attr.data-state]="row.state">
                          <strong>{{ 'checks.' + row.kind | t }}</strong>
                          <span>{{ 'checks.' + row.state | t }}</span>
                          @if (row.detail) { <small>{{ row.detail | t }}</small> }
                          @if (row.tab && row.state !== 'passed' && row.state !== 'checking') {
                            <button type="button" class="btn btn-sm" (click)="fixCheck(row)">
                              @if (row.tab === 'remote' && remoteConnection.mode === 'remote') {
                                {{ (remoteConnection.disconnected() ? 'recovery.now' : 'common.retry') | t }}
                              } @else {
                                {{ 'checks.fix' | t }}<app-icon name="arrow-right" [size]="13" />
                              }
                            </button>
                          }
                        </li>
                      }
                    </ul>
                    <div class="check-actions">
                      @if (checks.checking()) {
                        <button type="button" class="btn btn-sm" (click)="checks.cancel()">{{ 'common.cancel' | t }}</button>
                      } @else if (!checks.ready()) {
                        <button type="button" class="btn btn-sm btn-primary" data-testid="retest-failures"
                          (click)="checks.run()">{{ 'checks.retry' | t }}</button>
                      } @else if (context.returnTo; as origin) {
                        <button type="button" class="btn btn-sm btn-primary" data-testid="return-to-issue"
                          (click)="diagnosticReturn.emit(origin)">{{ (origin.kind === 'task' ? 'checks.backTask' : 'checks.backTerminal') | t }}</button>
                      }
                    </div>
                  </section>
                  <button type="button" class="btn btn-sm btn-ghost all-checks" [attr.aria-expanded]="allChecks()"
                    (click)="allChecks.set(!allChecks())">
                    <app-icon [name]="allChecks() ? 'chevron-down' : 'chevron-right'" [size]="14" />{{ 'checks.all' | t }}
                  </button>
                }
                @if (!diagnosticContext() || allChecks()) {
                <header class="maintenance-heading">
                  <span class="maintenance-icon"><app-icon name="activity" [size]="19" /></span>
                  <h2 id="diagnostic-title">{{ 'settings.tabDiagnostics' | t }}</h2>
                  <div class="maintenance-subtitle" role="status">
                    {{ (detecting() ? 'onboarding.status.checking' : 'onboarding.readyCount') | t: { count: readyCount() } }}
                  </div>
                  <button
                    type="button"
                    class="maintenance-action"
                    [title]="'settings.detectBoth' | t"
                    [disabled]="detecting()"
                    [attr.aria-busy]="detecting()"
                    (click)="detectRequested.emit()"
                  >
                    <app-icon name="refresh" [size]="14" />
                    {{ 'onboarding.checkAgain' | t }}
                  </button>
                </header>
                <ul class="diagnostic-list">
                  @for (row of diagnosticRows(); track row.type) {
                    <li [attr.data-agent]="row.type" [attr.data-state]="row.state">
                      <span class="agent-mark"><app-icon [name]="row.icon" [size]="18" /></span>
                      <strong>{{ row.name }}</strong>
                      @if (row.version) {
                        <code>{{ row.version }}</code>
                      }
                      <span class="readiness">{{ row.label | t }}</span>
                      @if (row.detail || row.repairable) {
                        <div class="diagnostic-detail">
                          @if (row.detail) { <span>{{ row.detail }}</span> }
                          @if (row.repairable) {
                            <button type="button"
                              [attr.aria-label]="('settings.tabCli' | t) + ' · ' + row.name"
                              (click)="openInstaller(row.type)">
                              {{ 'settings.tabCli' | t }}<app-icon name="arrow-right" [size]="13" />
                            </button>
                          }
                        </div>
                      }
                    </li>
                  }
                </ul>
                <details class="diagnostic-details">
                  <summary>
                    <app-icon name="terminal" [size]="15" />
                    {{ 'settings.diagnosticDetails' | t }}
                    <app-icon name="chevron-down" [size]="14" />
                  </summary>
                  <dl>
                    @for (row of diagnosticRows(); track row.type) {
                      <div>
                        <dt>{{ row.name }}</dt>
                        <dd>{{ row.path || ((row.repairable || row.state === 'ready' ? 'settings.notFound' : row.label) | t) }}</dd>
                      </div>
                    }
                    <div>
                      <dt>{{ 'settings.credentialStorage' | t }}</dt>
                      <dd>{{ credentialStorage() }}</dd>
                    </div>
                    <div>
                      <dt>{{ 'settings.sessionPolicy' | t }}</dt>
                      <dd>{{ 'settings.sessionPolicyValue' | t }}</dd>
                    </div>
                  </dl>
                </details>
                }
              </section>
            }
            @case ('about') {
              <app-about-panel [installedVersion]="installedVersion()" (updatesRequested)="categoryQuery.set(''); selectTab('updates')" />
            }
            @case ('updates') {
              <app-update-panel [installedVersion]="installedVersion()" />
            }
            @case ('cli') {
              <app-agent-install-panel
                [initialAgent]="installerAgent() || initialCliAgent()"
                [workspaceId]="activeWorkspaceId()"
                (networkRequested)="selectTab('network')"
              />
            }
            @case ('accounts') {
              <div class="settings-split account-settings">
                <div class="profile-nav">
                  @for (profile of accountProfiles(); track profile.id) {
                    <button
                      type="button"
                      [class.active]="profile.id === accountId()"
                      (click)="editAccount(profile)"
                    >
                      <strong>
                        {{ profile.name }}
                        @if (profile.isDefault) {
                          <span class="scope-chip">DEFAULT</span>
                        }
                      </strong>
                      <small>
                        {{ accountAgentLabel(profile.agentType) }}
                        ·
                        {{
                          profile.authenticated
                            ? ('common.authenticated' | t)
                            : ('common.unauthenticated' | t)
                        }}
                      </small>
                    </button>
                  }
                  <button type="button" class="new-profile" (click)="newAccount()">
                    <app-icon name="plus" [size]="13" />{{ 'settings.addAccount' | t }}
                  </button>
                </div>
                <div class="profile-editor account-editor">
                  <div class="profile-fields">
                    <div class="network-intro">
                      <div>
                        <strong>{{ 'settings.accountIsolation' | t }}</strong>
                        <span>{{ 'settings.accountIsolationHelp' | t }}</span>
                      </div>
                      <span class="scope-chip">{{ accountAgentBadge(accountAgentType) }}</span>
                    </div>

                    <div class="two-columns">
                      <label
                        ><span>{{ 'settings.accountName' | t }}</span
                        ><input [(ngModel)]="accountName"
                      /></label>
                      <label>
                        <span>{{ 'settings.cliType' | t }}</span>
                        <select
                          [ngModel]="accountAgentType"
                          (ngModelChange)="changeAccountAgentType($event)"
                          [disabled]="accountSystem()"
                        >
                          <option value="claude">Claude Code</option>
                          <option value="codex">ChatGPT / Codex</option>
                          <option value="opencode">OpenCode</option>
                          <option value="pi">Pi Agent</option>
                          <option value="grok">Grok Build</option>
                          <option value="kimi">Kimi Code</option>
                        </select>
                      </label>
                    </div>

                    <label class="account-login-method">
                      <span>{{ 'account.loginMethod' | t }}</span>
                      <select [(ngModel)]="accountLoginMethod" data-testid="account-login-method">
                        @for (method of accountLoginMethods(); track method.id) {
                          <option [value]="method.id">{{ method.labelKey | t }}</option>
                        }
                      </select>
                      <small>{{ accountLoginChoice().helpKey | t }}</small>
                    </label>

                    @if (selectedAccount(); as profile) {
                      <div
                        class="account-status alert"
                        [class.unavailable]="!profile.authenticated"
                      >
                        <app-icon [name]="profile.authenticated ? 'check' : 'shield'" [size]="16" />
                        <span>
                          <strong>{{
                            profile.authenticated
                              ? ('settings.accountSignedIn' | t)
                              : ('settings.accountNotSignedIn' | t)
                          }}</strong>
                          <small>{{ profile.diagnostic }}</small>
                        </span>
                      </div>
                      <label>
                        <span>{{ 'settings.isolatedConfig' | t }}</span>
                        <input
                          readonly
                          [value]="profile.configDir ?? ('settings.systemAccountFolder' | t)"
                        />
                      </label>
                    } @else {
                      <div class="account-status alert">
                        <app-icon name="shield" [size]="16" />
                        <span>
                          <strong>{{ 'settings.loginAfterSave' | t }}</strong>
                          <small>{{ 'settings.loginAfterSaveHelp' | t }}</small>
                        </span>
                      </div>
                    }

                    <label class="checkbox-control editor-checkbox">
                      <input type="checkbox" [(ngModel)]="accountDefault" />
                      <span>{{ 'settings.defaultAccount' | t }}</span>
                    </label>

                    @if (accountId() && accountAgentType !== 'opencode' && copySourceCandidates().length > 0) {
                      <div class="account-copy">
                        <label>
                          <span>{{ 'settings.copyConfig' | t }}</span>
                          <select
                            [ngModel]="copySourceId()"
                            (ngModelChange)="copySourceId.set($event)"
                          >
                            <option value="">{{ 'settings.copyConfigPick' | t }}</option>
                            @for (candidate of copySourceCandidates(); track candidate.id) {
                              <option [value]="candidate.id">{{ candidate.name }}</option>
                            }
                          </select>
                        </label>
                        <button
                          type="button"
                          class="secondary"
                          [disabled]="busy() || !copySourceId()"
                          (click)="requestConfigCopy()"
                        >
                          <app-icon name="download" [size]="13" />{{
                            'settings.copyConfigAction' | t
                          }}
                        </button>
                        <small>{{ 'settings.copyConfigHelp' | t }}</small>
                      </div>
                    }

                    <p class="workspace-binding">
                      {{ 'settings.accountSafety' | t }}
                    </p>
                    <small class="field-hint">{{ 'settings.antigravitySingleAccountNote' | t }}</small>
                  </div>
                  <div class="editor-actions account-actions">
                    @if (accountDirty()) {
                      <small class="draft-status" role="status">{{ 'settings.unsaved' | t }}</small>
                    }
                    @if (accountId() && !accountSystem()) {
                      @if (pendingAccountDelete() === accountId()) {
                        <div class="inline-confirm" role="alert">
                          <p>{{ 'settings.deleteAccountConfirm' | t }}</p>
                          <div class="inline-confirm-actions">
                            <button
                              type="button"
                              class="secondary"
                              [disabled]="busy()"
                              (click)="pendingAccountDelete.set(null)"
                            >
                              {{ 'common.cancel' | t }}
                            </button>
                            <button
                              type="button"
                              class="danger"
                              [disabled]="busy()"
                              (click)="confirmDeleteAccount()"
                            >
                              {{ 'common.delete' | t }}
                            </button>
                          </div>
                        </div>
                      } @else {
                        <button
                          type="button"
                          class="danger"
                          [disabled]="busy()"
                          (click)="pendingAccountDelete.set(accountId())"
                        >
                          <app-icon name="trash" [size]="13" />{{ 'common.delete' | t }}
                        </button>
                      }
                    }
                    <span></span>
                    @if (accountId()) {
                      <button
                        type="button"
                        class="secondary"
                        [disabled]="busy()"
                        (click)="accountRefreshRequested.emit(accountId())"
                      >
                        <app-icon name="refresh" [size]="13" />{{ 'settings.refreshStatus' | t }}
                      </button>
                    }
                    <button
                      type="button"
                      class="secondary"
                      data-testid="account-login-submit"
                      [disabled]="busy() || !accountName.trim() || !activeWorkspaceId()"
                      [title]="!activeWorkspaceId() ? ('account.loginWorkspaceRequired' | t) : ''"
                      (click)="saveAccount(true)"
                    >
                      <app-icon name="terminal" [size]="13" />{{
                        (!selectedAccount() || accountDirty()
                          ? 'account.saveAndLogin'
                          : 'settings.loginSwitch'
                        ) | t
                      }}
                    </button>
                    <button
                      type="button"
                      class="primary"
                      [disabled]="busy() || !accountName.trim()"
                      (click)="saveAccount()"
                    >
                      {{ 'settings.saveAccount' | t }}
                    </button>
                  </div>
                </div>
              </div>
            }
            @case ('models') {
              <div class="settings-split">
                <div class="profile-nav">
                  @for (group of groupedProfiles(); track group.provider) {
                    <p class="provider-group">{{ group.label }}</p>
                    @for (profile of group.profiles; track profile.id) {
                      <button
                        type="button"
                        [class.active]="profile.id === modelId()"
                        [class.credential-missing]="profileMissingKey(profile)"
                        (click)="editModel(profile)"
                      >
                        <strong>{{ profile.name }}</strong>
                        <small class="agent-badges">
                          @if (profile.claudeEnabled) {
                            <em>Claude · {{ profile.claudeModel }}</em>
                          }
                          @if (profile.codexEnabled) {
                            <em>Codex · {{ profile.codexModel || ('common.defaultModel' | t) }}</em>
                          }
                        </small>
                        @if (profileUsesEndpoint(profile)) {
                          <small class="credential-state" [class.ready]="profile.hasCredential">
                            {{
                              profile.hasCredential
                                ? ('settings.keySaved' | t)
                                : ('settings.keyRequired' | t)
                            }}
                          </small>
                        }
                      </button>
                    }
                  }
                  <button type="button" class="new-profile" (click)="newModel()">
                    <app-icon name="plus" [size]="13" />{{ 'settings.newProfile' | t }}
                  </button>
                </div>
                <div class="profile-editor">
                  <div class="profile-fields">
                    <div class="two-columns">
                      <label>
                        <span>{{ 'settings.modelProvider' | t }}</span>
                        <select [ngModel]="modelProvider" (ngModelChange)="selectProvider($event)">
                          @for (preset of allPresets; track preset.provider) {
                            <option [value]="preset.provider">{{ preset.label }}</option>
                          }
                          @if (!isPresetProvider(modelProvider)) {
                            <option [value]="modelProvider">{{ modelProvider }}</option>
                          }
                        </select>
                      </label>
                      <label>
                        <span>{{ 'settings.name' | t }}</span>
                        <input [(ngModel)]="modelName" />
                      </label>
                    </div>
                    <fieldset class="agent-endpoint model-agent">
                      <label class="checkbox-control">
                        <input type="checkbox" [(ngModel)]="claudeEnabled" />
                        <span>{{ 'settings.enableForClaude' | t }}</span>
                      </label>
                      @if (claudeEnabled) {
                        <select
                            data-testid="claude-model-choice"
                            [ngModel]="claudeModel"
                            (ngModelChange)="claudeModel = $event"
                            [attr.aria-label]="('settings.catalogPick' | t) + ' · Claude'"
                          >
                            <option [value]="claudeModel">
                              {{ claudeModel || ('settings.catalogPick' | t) }}
                            </option>
                            @if (fetchedClaudeModels().length) {
                              <optgroup [label]="'settings.apiModels' | t">
                                @for (model of fetchedClaudeModels(); track model.id) {
                                  @if (model.id !== claudeModel) {
                                    <option [value]="model.id">
                                      {{ model.name === model.id ? model.id : model.name + ' · ' + model.id }}
                                    </option>
                                  }
                                }
                              </optgroup>
                            }
                            @for (
                              model of catalog.choices(modelProvider, 'claude');
                              track model.id
                            ) {
                              @if (model.id !== claudeModel && !hasFetchedClaudeModel(model.id)) {
                                <option [value]="model.id">
                                  {{ model.name }} · {{ model.id }}
                                </option>
                              }
                            }</select>
                      }
                    </fieldset>
                    <fieldset class="agent-endpoint model-agent">
                      <label class="checkbox-control">
                        <input type="checkbox" [(ngModel)]="codexEnabled" />
                        <span>{{ 'settings.enableForCodex' | t }}</span>
                      </label>
                      @if (codexEnabled) {
                        <select
                            data-testid="codex-model-choice"
                            [ngModel]="codexModel"
                            (ngModelChange)="codexModel = $event"
                            [attr.aria-label]="('settings.catalogPick' | t) + ' · Codex'"
                          >
                            <option [value]="codexModel">
                              {{ codexModel || ((modelProvider === 'OpenAI' && !codexBaseUrl.trim() ? 'launch.cliDefaultModel' : 'settings.catalogPick') | t) }}
                            </option>
                            @if (modelProvider === 'OpenAI' && codexModel && !codexBaseUrl.trim()) {
                              <option value="">{{ 'launch.cliDefaultModel' | t }}</option>
                            }
                            @if (fetchedCodexModels().length) {
                              <optgroup [label]="'settings.apiModels' | t">
                                @for (model of fetchedCodexModels(); track model.id) {
                                  @if (model.id !== codexModel) {
                                    <option [value]="model.id">
                                      {{ model.name === model.id ? model.id : model.name + ' · ' + model.id }}
                                    </option>
                                  }
                                }
                              </optgroup>
                            }
                            @for (
                              model of catalog.choices(modelProvider, 'codex');
                              track model.id
                            ) {
                              @if (model.id !== codexModel && !hasFetchedCodexModel(model.id)) {
                                <option [value]="model.id">
                                  {{ model.name }} · {{ model.id }}
                                </option>
                              }
                            }</select>
                      }
                    </fieldset>
                    <label>
                      <span>{{ (usesEndpoint() ? 'settings.requiredKey' : 'settings.optionalKey') | t }}</span>
                      <input
                        type="password"
                        [disabled]="clearCredential"
                        [placeholder]="
                          hasUsableModelKey()
                            ? ('settings.keySavedPlaceholder' | t)
                            : usesEndpoint()
                              ? ('settings.keyThirdPartyRequired' | t)
                              : ('settings.keyOfficialOptional' | t)
                        "
                        [(ngModel)]="apiKey"
                      />
                    </label>
                    <div class="model-catalog-tools">
                      <button
                        type="button"
                        class="secondary"
                        data-testid="fetch-provider-models"
                        [disabled]="busy() || fetchingProviderModels() || !canFetchProviderModels()"
                        (click)="fetchProviderModels()"
                      >
                        <app-icon name="refresh" [size]="13" />
                        {{
                          (fetchingProviderModels()
                            ? 'settings.fetchingApiModels'
                            : 'settings.fetchApiModels'
                          ) | t
                        }}
                      </button>
                      @if (providerModelsMessage()) {
                        <small role="status">{{ providerModelsMessage() }}</small>
                      } @else if (providerModelsError()) {
                        <small class="error-hint" role="alert">{{ providerModelsError() }}</small>
                      }
                    </div>
                    @if (hasCredential() && !hasUsableModelKey()) {
                      <p class="field-hint">{{ 'settings.providerKeyChange' | t }}</p>
                    }
                    @if (modelCredentialMissing()) {
                      <div class="credential-warning" role="alert">
                        <app-icon name="triangle-alert" [size]="15" />
                        <div>
                          <strong>{{ 'settings.profileKeyMissing' | t }}</strong>
                          <span>{{ 'settings.profileKeyHelp' | t }}</span>
                        </div>
                      </div>
                    }
                    <label class="checkbox-control editor-checkbox">
                      <input type="checkbox" [(ngModel)]="isDefault" />
                      <span>{{ 'settings.defaultProfile' | t }}</span>
                    </label>
                    @if (!claudeEnabled && !codexEnabled) {
                      <p class="field-hint">{{ 'settings.chooseAgent' | t }}</p>
                    } @else if (missingModelId()) {
                      <p class="field-hint">{{ 'settings.enterModel' | t }}</p>
                    }
                    @for (upgrade of selectedModelUpgrades(); track upgrade.key) {
                      <div class="model-upgrade" role="status" data-testid="model-upgrade">
                        <strong>{{
                          'settings.modelUpgrade'
                            | t: { agent: upgrade.agent === 'claude' ? 'Claude' : 'Codex' }
                        }}</strong>
                        <p>{{ upgrade.current }} → {{ upgrade.model.id }}</p>
                        <small>{{ 'settings.modelUpgradeHelp' | t }}</small>
                        <div>
                          <button
                            type="button"
                            class="secondary"
                            [disabled]="busy()"
                            (click)="catalog.dismiss(upgrade)"
                          >
                            {{ 'settings.modelUpgradeDismiss' | t }}
                          </button>
                          <button
                            type="button"
                            class="primary"
                            [disabled]="busy()"
                            (click)="applyModelUpgrade(upgrade)"
                          >
                            {{ 'settings.modelUpgradeUse' | t }}
                          </button>
                        </div>
                      </div>
                    }
                    <details class="model-advanced" [open]="modelProvider === customProvider">
                      <summary>{{ 'settings.modelAdvanced' | t }}</summary>
                      @if (claudeEnabled) {
                        <fieldset class="agent-endpoint">
                          <legend>Claude Code</legend>
                          <div class="two-columns">
                            <label><span>{{ 'settings.catalogCustom' | t }} · Claude Code</span><input [(ngModel)]="claudeModel" /></label>
                            <label><span>{{ 'settings.endpointAnthropic' | t }}</span>
                              <input [(ngModel)]="claudeBaseUrl" [placeholder]="'settings.endpointPlaceholder' | t" /></label>
                            <label><span>{{ 'settings.effortLevel' | t }}</span>
                              <select [(ngModel)]="claudeEffort">
                                <option value="">{{ 'settings.effortDefault' | t }}</option>
                                @for (level of claudeEffortLevels; track level) { <option [value]="level">{{ level }}</option> }
                              </select>
                            </label>
                            <label class="checkbox-control" [title]="'settings.context1mHelp' | t">
                              <input type="checkbox" [(ngModel)]="claudeContext1m" />
                              <span>{{ 'settings.context1m' | t }}</span>
                            </label>
                          </div>
                        </fieldset>
                      }
                      @if (codexEnabled) {
                        <fieldset class="agent-endpoint">
                          <legend>Codex CLI</legend>
                          <div class="two-columns">
                            <label><span>{{ 'settings.catalogCustom' | t }} · Codex CLI</span><input [(ngModel)]="codexModel" /></label>
                            <label><span>{{ 'settings.endpointOpenAI' | t }}</span>
                              <input [(ngModel)]="codexBaseUrl" [placeholder]="'settings.endpointPlaceholder' | t" /></label>
                            <label><span>{{ 'settings.effortLevel' | t }}</span>
                              <select [(ngModel)]="codexReasoningEffort">
                                <option value="">{{ 'settings.effortDefault' | t }}</option>
                                @for (level of codexEffortLevels; track level) { <option [value]="level">{{ level }}</option> }
                              </select>
                            </label>
                          </div>
                        </fieldset>
                      }
                      <fieldset class="agent-endpoint">
                        <legend>{{ 'settings.planMonitoring' | t }}</legend>
                        <label
                          ><span>{{ 'settings.planAlertThreshold' | t }}</span
                          ><input
                            type="number"
                            min="1"
                            max="100"
                            [(ngModel)]="modelPlanAlertThreshold"
                        /></label>
                        <small class="preset-source">{{ 'settings.planQuotaHelp' | t }}</small>
                      </fieldset>
                      @if (hasUsableModelKey()) {
                        <label class="checkbox-control editor-checkbox">
                          <input type="checkbox" [(ngModel)]="clearCredential" />
                          <span>{{ 'settings.clearKey' | t }}</span>
                        </label>
                      }
                      @if (presetDocsUrl()) {
                        <small class="preset-source">{{
                          'settings.presetSource' | t: { url: presetDocsUrl() }
                        }}</small>
                      }

                      <div class="model-catalog-tools">
                        <strong>{{ 'settings.modelCatalog' | t }}</strong>
                        <button
                          type="button"
                          class="secondary"
                          data-testid="model-catalog-refresh"
                          [disabled]="catalog.loading()"
                          (click)="catalog.refresh(true)"
                        >
                          <app-icon name="refresh" [size]="13" />
                          {{
                            (catalog.loading()
                              ? 'settings.catalogChecking'
                              : 'settings.catalogRefresh'
                            ) | t
                          }}
                        </button>
                      </div>
                      <p class="model-catalog-help">{{ 'settings.catalogHelp' | t }}</p>
                      @if (catalog.error()) {
                        <p class="model-catalog-help" role="status">
                          {{ 'settings.catalogOffline' | t }}
                        </p>
                      }
                    </details>
                  </div>
                  <div class="editor-actions">
                    @if (modelDirty()) {
                      <small class="draft-status" role="status">{{ 'settings.unsaved' | t }}</small>
                    }
                    @if (modelId() && modelId() !== 'claude-default') {
                      @if (pendingModelDelete() === modelId()) {
                        <div class="inline-confirm" role="alert">
                          <p>{{ 'settings.deleteModelConfirm' | t }}</p>
                          <div class="inline-confirm-actions">
                            <button
                              type="button"
                              class="secondary"
                              [disabled]="busy()"
                              (click)="pendingModelDelete.set(null)"
                            >
                              {{ 'common.cancel' | t }}
                            </button>
                            <button
                              type="button"
                              class="danger"
                              [disabled]="busy()"
                              (click)="confirmDeleteModel()"
                            >
                              {{ 'common.delete' | t }}
                            </button>
                          </div>
                        </div>
                      } @else {
                        <button
                          type="button"
                          class="danger"
                          [disabled]="busy()"
                          (click)="pendingModelDelete.set(modelId())"
                        >
                          <app-icon name="trash" [size]="13" />{{ 'common.delete' | t }}
                        </button>
                      }
                    }
                    <span></span>
                    @if (switchAgent()) {
                      <button type="button" class="secondary" [disabled]="saving()" (click)="requestClose()">
                        {{ 'modelSwitch.return' | t }}
                      </button>
                    }
                    <button
                      type="button"
                      class="primary"
                      [disabled]="busy() || !canSaveModel()"
                      (click)="saveModel()"
                    >
                      {{ 'settings.saveProfile' | t }}
                    </button>
                  </div>
                </div>
              </div>
            }
            @case ('mcp') {
              <div class="settings-split">
                <div class="profile-nav">
                  @for (profile of mcpProfiles(); track profile.id) {
                    <button
                      type="button"
                      [class.active]="profile.id === mcpId()"
                      (click)="editMcp(profile)"
                    >
                      <strong>{{ profile.name }}</strong>
                      <small>{{ 'settings.independentMcp' | t }}</small>
                    </button>
                  }
                  <button type="button" class="new-profile" (click)="newMcp()">
                    <app-icon name="plus" [size]="13" />{{ 'settings.newMcp' | t }}
                  </button>
                </div>
                <div class="profile-editor">
                  <div class="profile-fields">
                    <label
                      ><span>{{ 'settings.name' | t }}</span
                      ><input [(ngModel)]="mcpName"
                    /></label>
                    <label class="json-field">
                      <span>{{ 'settings.configJson' | t }}</span>
                      <textarea
                        spellcheck="false"
                        [(ngModel)]="mcpConfig"
                        [attr.aria-invalid]="mcpError() ? true : null"
                        [attr.aria-describedby]="mcpError() ? 'mcp-error' : null"
                      ></textarea>
                      @if (mcpError(); as error) {
                        <small id="mcp-error" class="field-error" role="alert">{{ error }}</small>
                      }
                    </label>
                  </div>
                  <div class="editor-actions">
                    @if (mcpDirty()) {
                      <small class="draft-status" role="status">{{ 'settings.unsaved' | t }}</small>
                    }
                    @if (mcpId()) {
                      @if (pendingMcpDelete() === mcpId()) {
                        <div class="inline-confirm" role="alert">
                          <p>{{ 'settings.deleteMcpConfirm' | t }}</p>
                          <div class="inline-confirm-actions">
                            <button
                              type="button"
                              class="secondary"
                              [disabled]="busy()"
                              (click)="pendingMcpDelete.set(null)"
                            >
                              {{ 'common.cancel' | t }}
                            </button>
                            <button
                              type="button"
                              class="danger"
                              [disabled]="busy()"
                              (click)="confirmDeleteMcp()"
                            >
                              {{ 'common.delete' | t }}
                            </button>
                          </div>
                        </div>
                      } @else {
                        <button
                          type="button"
                          class="danger"
                          [disabled]="busy()"
                          (click)="pendingMcpDelete.set(mcpId())"
                        >
                          <app-icon name="trash" [size]="13" />{{ 'common.delete' | t }}
                        </button>
                      }
                    }
                    <span></span>
                    <button
                      type="button"
                      class="primary"
                      [disabled]="busy() || !mcpName.trim() || !!mcpError()"
                      (click)="saveMcp()"
                    >
                      {{ 'settings.saveMcp' | t }}
                    </button>
                  </div>
                </div>
              </div>
            }
            @case ('network') {
              <div class="settings-split network-settings">
                <div class="profile-nav">
                  @for (profile of networkProfiles(); track profile.id) {
                    <button
                      type="button"
                      [class.active]="profile.id === networkId()"
                      (click)="editNetwork(profile)"
                    >
                      <strong>{{ profile.name }}</strong>
                      <small>
                        {{ profile.scope === 'global' ? ('settings.global' | t) : 'Workspace' }}
                        ·
                        {{ profile.enabled ? ('settings.enabled' | t) : ('settings.disabled' | t) }}
                      </small>
                    </button>
                  }
                  <button type="button" class="new-profile" (click)="newNetwork()">
                    <app-icon name="plus" [size]="13" />{{ 'settings.newProxy' | t }}
                  </button>
                </div>
                <div class="profile-editor network-editor">
                  <div class="profile-fields">
                    <div class="network-intro">
                      <div>
                        <strong>{{ 'settings.devNetwork' | t }}</strong>
                        <span>{{ 'settings.devNetworkHelp' | t }}</span>
                      </div>
                      <span class="scope-chip">{{
                        networkScope === 'global' ? 'GLOBAL' : 'WORKSPACE'
                      }}</span>
                    </div>

                    <div class="two-columns">
                      <label
                        ><span>{{ 'settings.name' | t }}</span
                        ><input [(ngModel)]="networkName"
                      /></label>
                      <label>
                        <span>{{ 'settings.scope' | t }}</span>
                        <select [(ngModel)]="networkScope" (ngModelChange)="changeNetworkScope()">
                          <option value="workspace">{{ 'settings.currentWorkspace' | t }}</option>
                          <option value="global">{{ 'settings.globalDefault' | t }}</option>
                        </select>
                      </label>
                    </div>
                    @if (networkScope === 'workspace') {
                      <p class="workspace-binding">
                        {{ 'settings.boundTo' | t: { name: networkWorkspaceLabel() } }}
                      </p>
                    }

                    <div class="network-section">
                      <h3>{{ 'settings.systemAgentProxy' | t }}</h3>
                      <div class="two-columns">
                        <label>
                          <span>HTTP_PROXY</span>
                          <input placeholder="http://proxy.internal:8080" [(ngModel)]="httpProxy" />
                        </label>
                        <label>
                          <span>HTTPS_PROXY</span>
                          <input
                            placeholder="http://proxy.internal:8080"
                            [(ngModel)]="httpsProxy"
                          />
                          <small class="field-hint">{{ 'settings.httpsProxyHint' | t }}</small>
                        </label>
                        <label>
                          <span>ALL_PROXY / SOCKS</span>
                          <input placeholder="socks5://127.0.0.1:1080" [(ngModel)]="allProxy" />
                        </label>
                        <label>
                          <span>NO_PROXY</span>
                          <input placeholder="localhost,.internal.example" [(ngModel)]="noProxy" />
                          <small class="field-hint">{{ 'settings.noProxyHint' | t }}</small>
                        </label>
                      </div>
                    </div>

                    <div class="network-section">
                      <h3>npm</h3>
                      <label>
                        <span>registry</span>
                        <input
                          placeholder="https://registry.npmjs.org/"
                          [(ngModel)]="npmRegistry"
                        />
                      </label>
                      <div class="two-columns">
                        <label>
                          <span>proxy</span>
                          <input placeholder="http://proxy.internal:8080" [(ngModel)]="npmProxy" />
                        </label>
                        <label>
                          <span>https-proxy</span>
                          <input
                            placeholder="http://proxy.internal:8080"
                            [(ngModel)]="npmHttpsProxy"
                          />
                        </label>
                      </div>
                      <label>
                        <span>{{ 'settings.enterpriseCa' | t }}</span>
                        <input placeholder="/path/to/internal-ca.pem" [(ngModel)]="npmCaPath" />
                      </label>
                    </div>

                    <div class="network-section">
                      <h3>{{ 'settings.proxyCredentials' | t }}</h3>
                      <div class="two-columns">
                        <label
                          ><span>{{ 'settings.username' | t }}</span
                          ><input [(ngModel)]="proxyUsername"
                        /></label>
                        <label>
                          <span>{{ 'settings.password' | t }}</span>
                          <input
                            type="password"
                            [placeholder]="
                              hasNetworkCredential()
                                ? ('settings.keySavedPlaceholder' | t)
                                : ('settings.passwordOptional' | t)
                            "
                            [(ngModel)]="proxyPassword"
                          />
                        </label>
                      </div>
                      @if (hasNetworkCredential()) {
                        <label class="checkbox-control editor-checkbox">
                          <input type="checkbox" [(ngModel)]="clearNetworkCredential" />
                          <span>{{ 'settings.clearProxyPassword' | t }}</span>
                        </label>
                      }
                    </div>

                    <div class="network-options">
                      <label class="checkbox-control">
                        <input type="checkbox" [(ngModel)]="networkEnabled" />
                        <span>{{ 'settings.enableProfile' | t }}</span>
                      </label>
                      <label class="checkbox-control">
                        <input type="checkbox" [(ngModel)]="networkDefault" />
                        <span>{{ 'settings.defaultForScope' | t }}</span>
                      </label>
                      <label class="checkbox-control">
                        <input type="checkbox" [(ngModel)]="npmStrictSsl" />
                        <span>npm strict-ssl</span>
                      </label>
                    </div>

                    @if (networkTestResult() && networkTestResult()?.profileId === networkId()) {
                      <div
                        class="network-test-result"
                        [class.unavailable]="!networkTestResult()?.healthy"
                      >
                        <app-icon
                          [name]="networkTestResult()?.healthy ? 'check' : 'shield'"
                          [size]="14"
                        />
                        <span>
                          <strong>{{ networkTestResult()?.message }}</strong>
                          <small>
                            {{ networkTestResult()?.target }} ·
                            {{ networkTestResult()?.latencyMs }} ms
                          </small>
                        </span>
                      </div>
                    }
                  </div>
                  <div class="editor-actions network-actions">
                    @if (networkDirty()) {
                      <small class="draft-status" role="status">{{ 'settings.unsaved' | t }}</small>
                    }
                    @if (networkId()) {
                      @if (pendingNetworkDelete() === networkId()) {
                        <div class="inline-confirm" role="alert">
                          <p>{{ 'settings.deleteNetworkConfirm' | t }}</p>
                          <div class="inline-confirm-actions">
                            <button
                              type="button"
                              class="secondary"
                              [disabled]="busy()"
                              (click)="pendingNetworkDelete.set(null)"
                            >
                              {{ 'common.cancel' | t }}
                            </button>
                            <button
                              type="button"
                              class="danger"
                              [disabled]="busy()"
                              (click)="confirmDeleteNetwork()"
                            >
                              {{ 'common.delete' | t }}
                            </button>
                          </div>
                        </div>
                      } @else {
                        <button
                          type="button"
                          class="danger"
                          [disabled]="busy()"
                          (click)="pendingNetworkDelete.set(networkId())"
                        >
                          <app-icon name="trash" [size]="13" />{{ 'common.delete' | t }}
                        </button>
                      }
                    }
                    <span></span>
                    <button
                      type="button"
                      class="secondary"
                      [disabled]="busy()"
                      [title]="'settings.detectSystemProxyHint' | t"
                      (click)="networkSystemProxyRequested.emit()"
                    >
                      <app-icon name="radio" [size]="13" />{{ 'settings.detectSystemProxy' | t }}
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      [disabled]="busy()"
                      [title]="'settings.importProxyHint' | t"
                      (click)="networkImportRequested.emit()"
                    >
                      <app-icon name="upload" [size]="13" />{{ 'settings.importProxy' | t }}
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      [disabled]="busy() || networkProfiles().length === 0"
                      [title]="'settings.exportProxyHint' | t"
                      (click)="networkExportRequested.emit()"
                    >
                      <app-icon name="download" [size]="13" />{{ 'settings.exportProxy' | t }}
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      [disabled]="busy() || !networkId() || networkDirty()"
                      [title]="networkDirty() ? ('settings.saveBeforeTest' | t) : ''"
                      (click)="networkTestRequested.emit(networkId())"
                    >
                      <app-icon name="radio" [size]="13" />{{ 'settings.testConnection' | t }}
                    </button>
                    <button
                      type="button"
                      class="primary"
                      [disabled]="busy() || !canSaveNetwork()"
                      (click)="saveNetwork()"
                    >
                      {{ 'settings.saveProxy' | t }}
                    </button>
                  </div>
                </div>
              </div>
            }
            @case ('storage') {
              @defer (on immediate) {
                <app-storage-panel />
              } @placeholder {
                <section class="profile-editor"></section>
              }
            }
            @case ('email') {
              @defer (on immediate) {
                <app-email-notifications-panel (remoteRequested)="selectTab('remote')" />
              }
            }
            @case ('wechat') {
              @defer (on immediate) {
                <app-wechat-notifications-panel />
              }
            }
            @case ('mcp-server') {
              @defer (on immediate) {
                <app-mcp-server-panel />
              } @placeholder {
                <section class="profile-editor"></section>
              }
            }
            @case ('remote') {
              @defer (on immediate) {
                <app-remote-access-panel />
              } @placeholder {
                <div class="profile-editor">
                  <p class="field-hint">{{ 'common.loading' | t }}</p>
                </div>
              }
            }
          }
        </div>
      </section>
    </div>
  `,
  styleUrls: ['./agent-dialog.scss', './settings-layout.scss'],
})
export class AgentSettingsDialogComponent {
  private readonly i18n = inject(I18nService);
  private readonly agents = inject(AgentService);
  protected readonly windowControls = inject(WindowControlsService);
  protected readonly restore = inject(TerminalRestoreService);
  protected readonly credentialStorage = computed(() => {
    // A remote browser's OS does not identify the desktop that stores the credentials.
    if (!isTauriRuntime()) return this.i18n.t('settings.hostCredentialStorage');
    return /Mac/i.test(navigator.userAgent)
      ? 'macOS Keychain'
      : /Linux/i.test(navigator.userAgent)
        ? 'Secret Service (GNOME Keyring / KWallet)'
        : 'Windows Credential Manager';
  });
  protected readonly catalog = inject(ModelCatalogService);
  readonly installation = input<AgentInstallation | null>(null);
  readonly codexInstallation = input<AgentInstallation | null>(null);
  readonly openCodeInstallation = input<AgentInstallation | null>(null);
  readonly grokInstallation = input<AgentInstallation | null>(null);
  readonly piInstallation = input<AgentInstallation | null>(null);
  readonly antigravityInstallation = input<AgentInstallation | null>(null);
  readonly kimiInstallation = input<AgentInstallation | null>(null);
  readonly ampInstallation = input<AgentInstallation | null>(null);
  protected readonly installerAgent = signal<ManagedAgentType | ''>('');
  protected readonly diagnosticRows = computed(() => {
    const installations: Record<ManagedAgentType, AgentInstallation | null> = {
      claude: this.installation(),
      codex: this.codexInstallation(),
      opencode: this.openCodeInstallation(),
      antigravity: this.antigravityInstallation(),
      pi: this.piInstallation(),
      grok: this.grokInstallation(),
      kimi: this.kimiInstallation(),
      amp: this.ampInstallation(),
    };
    const detections = this.agents.detectionStates();
    return (Object.keys(installations) as ManagedAgentType[]).map((type) => {
      const item = installations[type];
      const detection = detections[type];
      const state = !item && !detection ? 'waiting' : agentReadiness(item, detection);
      const repairable = state === 'missing' || state === 'unhealthy';
      const current = state === 'ready' || repairable;
      return {
        type, state, repairable,
        name: AGENT_LABELS[type],
        icon: AGENT_ICONS[type],
        label: state === 'waiting' ? 'settings.awaitingDetection' : 'onboarding.status.' + state,
        version: current ? item?.version : undefined,
        path: current ? item?.executablePath : undefined,
        detail: detection?.status === 'error' ? detection.message : repairable ? item?.diagnostic : '',
      };
    });
  });
  protected readonly readyCount = computed(() =>
    this.diagnosticRows().filter((row) => row.state === 'ready').length,
  );
  protected readonly detecting = computed(() =>
    this.diagnosticRows().some((row) => row.state === 'checking'),
  );

  protected openInstaller(type: ManagedAgentType): void {
    this.installerAgent.set(type);
    this.selectTab('cli');
  }
  readonly modelProfiles = input<ModelProfile[]>([]);
  readonly profileSaveCompleted = input<ProfileSaveCompleted | null>(null);
  readonly mcpProfiles = input<McpProfile[]>([]);
  readonly networkProfiles = input<NetworkProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly activeWorkspaceId = input('');
  readonly activeWorkspaceName = input('');
  readonly diagnosticContext = input<DiagnosticContext | null>(null);
  readonly diagnosticReturn = output<NonNullable<DiagnosticContext['returnTo']>>();
  protected readonly checks = inject(DiagnosticChecks);
  protected readonly allChecks = signal(false);
  protected readonly remoteConnection = inject(RemoteConnectionService);
  protected fixCheck(row: DiagnosticRow):void {
    if (!row.tab) return;
    if (row.tab === 'remote' && this.remoteConnection.mode === 'remote') {
      if (this.remoteConnection.disconnected()) this.remoteConnection.reconnectNow();
      else void this.checks.run();
      return;
    }
    const agent = this.diagnosticContext()?.agentType;
    if (row.tab === 'cli' && agent && agent !== 'shell') return this.openInstaller(agent);
    this.selectTab(row.tab);
    const account = this.accountProfiles().find(item => item.id === row.profileId);
    const network = this.networkProfiles().find(item => item.id === row.profileId);
    const model = this.modelProfiles().find(item => item.id === row.profileId);
    if (row.tab === 'accounts' && account) this.editAccount(account);
    if (row.tab === 'network' && network) this.editNetwork(network);
    if (row.tab === 'models' && model) this.editModel(model);
  }
  readonly initialTab = input<SettingsTab>('diagnostics');
  readonly installedVersion = input('');
  /** The agent the CLI tab opens on, when something sent the user here to install it. */
  readonly initialCliAgent = input<ManagedAgentType | ''>('');
  readonly initialModelProfileId = input('');
  readonly switchAgent = input<AgentProtocol | null>(null);
  readonly networkTestResult = input<NetworkTestResult | null>(null);
  readonly busy = input(false);
  /** A profile save is in flight; its result lands in this dialog, so it cannot close meanwhile. */
  readonly saving = input(false);
  readonly cancelled = output<void>();
  readonly detectRequested = output<void>();
  readonly modelSaved = output<ModelProfileInput>();
  readonly deleteModelRequested = output<string>();
  readonly mcpSaved = output<McpProfileInput>();
  readonly deleteMcpRequested = output<string>();
  readonly networkSaved = output<NetworkProfileInput>();
  readonly deleteNetworkRequested = output<string>();
  readonly networkTestRequested = output<string>();
  readonly networkExportRequested = output<void>();
  readonly networkImportRequested = output<void>();
  readonly networkSystemProxyRequested = output<void>();
  readonly accountSaved = output<AccountProfileInput>();
  readonly deleteAccountRequested = output<string>();
  readonly accountLoginRequested = output<AccountProfileInput>();
  readonly accountRefreshRequested = output<string>();
  readonly accountConfigCopyRequested = output<{ sourceId: string; targetId: string }>();

  protected readonly confirmClose = signal(false);

  /**
   * Each editor asks for the id of the profile it's about to delete, so the panel can replace the
   * row with an inline confirmation block until the user confirms or backs out. `null` keeps the
   * normal delete button visible. The shared `inline-confirm` styling in `dialog.scss` keeps the
   * four editors looking the same.
   */
  protected readonly pendingModelDelete = signal<string | null>(null);
  protected readonly pendingAccountDelete = signal<string | null>(null);
  protected readonly pendingMcpDelete = signal<string | null>(null);
  protected readonly pendingNetworkDelete = signal<string | null>(null);
  protected readonly categoryQuery = signal('');
  protected readonly tabGroups: readonly {
    section: string;
    tabs: readonly { id: SettingsTab; label: string; icon: string; keywords: string }[];
  }[] = [
    {
      section: 'settings.sectionBasics',
      tabs: [
        { id: 'models', label: 'settings.tabModels', icon: 'sliders', keywords: 'settings.modelSearchTerms' },
        { id: 'accounts', label: 'settings.tabAccounts', icon: 'users', keywords: 'settings.accountSearchTerms' },
        { id: 'approval', label: 'approval.tab', icon: 'shield', keywords: 'approval.search' },
        { id: 'cli', label: 'settings.tabCli', icon: 'download', keywords: 'settings.installSearchTerms' },
        { id: 'appearance', label: 'appearance.title', icon: 'palette', keywords: 'appearance.search' },
        { id: 'workbench', label: 'workPrefs.title', icon: 'columns', keywords: 'workPrefs.search' },
        { id: 'shortcuts', label: 'keys.title', icon: 'keyboard', keywords: 'keys.search' },
        ...(this.windowControls.canSetCloseBehavior
          ? [{ id: 'window' as const, label: 'windowClose.settings', icon: 'layout', keywords: 'windowClose.search' }]
          : []),
      ],
    },
    {
      section: 'settings.sectionConnections',
      tabs: [
        { id: 'remote', label: 'settings.tabRemote', icon: 'devices', keywords: 'settings.remoteSearchTerms' },
        { id: 'network', label: 'settings.tabNetwork', icon: 'wifi', keywords: 'settings.networkSearchTerms' },
        { id: 'email', label: 'email.tab', icon: 'mail', keywords: 'email.keywords' },
        { id: 'wechat', label: 'wechat.tab', icon: 'message', keywords: 'wechat.tab' },
      ],
    },
    {
      section: 'settings.sectionTools',
      tabs: [
        { id: 'updates', label: 'update.section', icon: 'download', keywords: 'update.check' },
        { id: 'about', label: 'about.title', icon: 'info', keywords: 'about.keywords' },
        { id: 'diagnostics', label: 'settings.tabDiagnostics', icon: 'activity', keywords: 'settings.tabDiagnostics' },
        { id: 'storage', label: 'settings.tabStorage', icon: 'boxes', keywords: 'settings.tabStorage' },
        { id: 'mcp', label: 'settings.tabMcp', icon: 'link', keywords: 'settings.tabMcp' },
        { id: 'mcp-server', label: 'mcpServer.tab', icon: 'server', keywords: 'mcpServer.tab' },
      ],
    },
  ];

  protected setRestoreMode(select: HTMLSelectElement): void {
    this.restore.setMode(select.value);
    select.value = this.restore.mode();
  }

  protected async setWindowCloseBehavior(select: HTMLSelectElement): Promise<void> {
    await this.windowControls.setCloseBehavior(select.value as WindowCloseBehavior);
    select.value = this.windowControls.closeBehavior();
  }

  protected readonly visibleGroups = computed(() => {
    const query = this.categoryQuery().trim().toLocaleLowerCase();
    if (!query) return this.tabGroups;
    const terms = query.split(/\s+/);
    return this.tabGroups.map(group => ({
      section: group.section,
      tabs: group.tabs.filter(category => {
        const text = [this.i18n.t(category.label), this.i18n.t(category.keywords), this.i18n.t(group.section)]
          .join(' ').toLocaleLowerCase();
        return terms.every(term => text.includes(term));
      }),
    })).filter(group => group.tabs.length);
  });

  protected clearSearch(event: Event): void {
    if (!this.categoryQuery()) return;
    event.stopPropagation();
    event.preventDefault();
    this.categoryQuery.set('');
  }

  protected openSearchResult(event: Event): void {
    if (!this.categoryQuery().trim()) return;
    event.preventDefault();
    const first = this.visibleGroups()[0]?.tabs[0];
    if (first) this.selectTab(first.id);
  }
  private readonly modelDrafts = new ProfileDrafts<ModelEditorDraft>();
  private readonly accountDrafts = new ProfileDrafts<ReturnType<typeof this.captureAccountDraft>>();
  private readonly mcpDrafts = new ProfileDrafts<ReturnType<typeof this.captureMcpDraft>>();
  private readonly networkDrafts = new ProfileDrafts<ReturnType<typeof this.captureNetworkDraft>>();
  protected readonly tab = signal<SettingsTab>('diagnostics');
  protected readonly modelId = signal('claude-default');
  protected readonly hasCredential = signal(false);
  protected readonly fetchedClaudeModels = signal<ProviderApiModel[]>([]);
  protected readonly fetchedCodexModels = signal<ProviderApiModel[]>([]);
  protected readonly fetchingProviderModels = signal(false);
  protected readonly providerModelsMessage = signal('');
  protected readonly providerModelsError = signal('');
  private providerModelsFetchSeq = 0;
  protected readonly mcpId = signal('');
  protected readonly networkId = signal('');
  protected readonly accountId = signal('');
  protected readonly accountSystem = signal(false);
  protected readonly copySourceId = signal('');
  /**
   * Accounts the selected one can copy from: same agent, and not itself.
   *
   * Credentials never travel, so copying from the system account — where the user's real
   * settings and plugins usually live — is the common case rather than a special one.
   */
  protected readonly copySourceCandidates = computed(() => {
    const target = this.accountProfiles().find((profile) => profile.id === this.accountId());
    if (!target) {
      return [];
    }
    return this.accountProfiles().filter(
      (profile) => profile.id !== target.id && profile.agentType === target.agentType,
    );
  });
  protected readonly hasNetworkCredential = signal(false);
  protected readonly customProvider = CUSTOM_PROVIDER;
  protected readonly allPresets = PROVIDER_PRESETS;
  protected modelName = 'Claude Sonnet';
  protected modelProvider = 'Anthropic';
  protected claudeEnabled = true;
  protected claudeModel = 'sonnet';
  protected claudeBaseUrl = '';
  protected codexEnabled = false;
  protected codexModel = '';
  protected codexBaseUrl = '';
  protected claudeContext1m = false;
  protected claudeEffort = '';
  protected codexReasoningEffort = '';
  protected readonly claudeEffortLevels = CLAUDE_EFFORT_LEVELS;
  protected readonly codexEffortLevels = CODEX_REASONING_EFFORT_LEVELS;
  protected apiKey = '';
  protected isDefault = true;
  protected clearCredential = false;
  protected modelPlanAlertThreshold = DEFAULT_ALERT_THRESHOLD;
  protected mcpName = '';
  protected mcpConfig = '{\n  "mcpServers": {}\n}';
  protected networkName = this.i18n.t('settings.workspaceProxy');
  protected networkScope: NetworkProfileScope = 'workspace';
  protected networkWorkspaceId = '';
  protected networkEnabled = true;
  protected networkDefault = true;
  protected httpProxy = '';
  protected httpsProxy = '';
  protected allProxy = '';
  protected noProxy = 'localhost,127.0.0.1,::1';
  protected npmRegistry = '';
  protected npmProxy = '';
  protected npmHttpsProxy = '';
  protected npmStrictSsl = true;
  protected npmCaPath = '';
  protected proxyUsername = '';
  protected proxyPassword = '';
  protected clearNetworkCredential = false;
  protected accountName = '';
  protected accountAgentType: AccountAgentType = 'claude';
  protected accountLoginMethod: AccountLoginMethod = 'browser';
  protected accountDefault = false;
  private initialSelectionApplied = false;

  constructor() {
    effect(() => {
      const context = this.diagnosticContext();
      if (context) untracked(() => void this.checks.start(context,this.activeWorkspaceId()));
    });
    effect(() => {
      const saved = this.profileSaveCompleted();
      if (saved) untracked(() => this.acknowledgeProfileSave(saved));
    });
    effect(() => {
      if (this.initialSelectionApplied) {
        return;
      }
      const requestedTab = this.initialTab();
      const requestedModelId = this.initialModelProfileId();
      const profiles = this.modelProfiles();
      const requestedProfile = requestedModelId
        ? profiles.find((profile) => profile.id === requestedModelId)
        : undefined;
      if (requestedModelId && !requestedProfile) {
        return;
      }
      this.initialSelectionApplied = true;
      this.tab.set(requestedTab);
      if (requestedProfile) {
        this.editModel(requestedProfile);
      }
    });
    effect(() => {
      const profiles = this.modelProfiles();
      untracked(() => this.syncModelProfileEditor(profiles));
    });
    effect(() => {
      const profiles = this.mcpProfiles();
      untracked(() => this.syncMcpProfileEditor(profiles));
    });
    effect(() => {
      const profiles = this.networkProfiles();
      untracked(() => this.syncNetworkProfileEditor(profiles));
    });
    effect(() => {
      const profiles = this.accountProfiles();
      untracked(() => this.syncAccountProfileEditor(profiles));
    });
  }

  protected selectTab(tab: SettingsTab): void {
    this.tab.set(tab);
    if (tab === 'accounts') {
      this.syncAccountProfileEditor(this.accountProfiles());
    } else if (tab === 'models') {
      this.syncModelProfileEditor(this.modelProfiles());
    } else if (tab === 'mcp') {
      this.syncMcpProfileEditor(this.mcpProfiles());
    } else if (tab === 'network') {
      this.syncNetworkProfileEditor(this.networkProfiles());
    }
  }

  protected selectedAccount(): AccountProfile | undefined {
    return this.accountProfiles().find((profile) => profile.id === this.accountId());
  }

  protected accountAgentLabel(agentType: AccountAgentType): string {
    switch (agentType) {
      case 'claude':
        return 'Claude Code';
      case 'codex':
        return 'ChatGPT / Codex';
      case 'opencode':
        return 'OpenCode';
      case 'pi':
        return 'Pi Agent';
      case 'grok':
        return 'Grok Build';
      case 'kimi':
        return 'Kimi Code';
    }
  }

  protected accountAgentBadge(agentType: AccountAgentType): string {
    switch (agentType) {
      case 'claude':
        return 'CLAUDE';
      case 'codex':
        return 'CHATGPT';
      case 'opencode':
        return 'OPENCODE';
      case 'pi':
        return 'PI';
      case 'grok':
        return 'GROK';
      case 'kimi':
        return 'KIMI';
    }
  }

  protected accountLoginMethods() {
    return ACCOUNT_LOGIN_OPTIONS[this.accountAgentType];
  }

  protected accountLoginChoice() {
    return accountLoginOption(this.accountAgentType, this.accountLoginMethod);
  }

  protected changeAccountAgentType(agentType: AccountAgentType): void {
    this.accountAgentType = agentType;
    this.accountLoginMethod = this.accountLoginChoice().id;
  }

  protected editAccount(profile: AccountProfile): void {
    this.accountDrafts.remember(this.accountId(), this.captureAccountDraft());
    this.accountId.set(profile.id);
    this.accountName = profile.name;
    this.accountAgentType = profile.agentType;
    this.accountLoginMethod = accountLoginOption(profile.agentType, profile.loginMethod).id;
    this.accountDefault = profile.isDefault;
    this.accountSystem.set(profile.isSystem);
    // The previous pick belongs to the account being left, not this one.
    this.copySourceId.set('');
    Object.assign(this, this.accountDrafts.restore(this.accountId(), this.captureAccountDraft()));
  }

  protected requestConfigCopy(): void {
    const sourceId = this.copySourceId();
    const targetId = this.accountId();
    if (!sourceId || !targetId) {
      return;
    }
    this.accountConfigCopyRequested.emit({ sourceId, targetId });
  }

  protected newAccount(): void {
    this.accountDrafts.remember(this.accountId(), this.captureAccountDraft());
    this.accountId.set('');
    this.accountName = '';
    this.accountAgentType = 'claude';
    this.accountLoginMethod = 'browser';
    this.accountDefault = false;
    this.accountSystem.set(false);
    Object.assign(this, this.accountDrafts.restore(this.accountId(), this.captureAccountDraft()));
  }

  protected saveAccount(loginAfterSave = false): void {
    if (this.busy() || !this.accountName.trim()) return;
    const profileId = this.accountId() || createId();
    this.accountDrafts.beginSave(this.accountId(), profileId, this.captureAccountDraft());
    this.accountId.set(profileId);
    const input: AccountProfileInput = {
      id: profileId,
      name: this.accountName.trim(),
      agentType: this.accountAgentType,
      loginMethod: this.accountLoginChoice().id,
      isDefault: this.accountDefault,
    };
    if (loginAfterSave) this.accountLoginRequested.emit(input);
    else this.accountSaved.emit(input);
  }

  /**
   * Confirms inside the editor clear the pending flag and re-emit the original event so the
   * surrounding `App` handler runs unchanged. The pending signals themselves are the truth the
   * templates read, so the busy input stays the single source of "saving in progress".
   */
  protected confirmDeleteModel(): void {
    const id = this.pendingModelDelete();
    if (!id) return;
    this.pendingModelDelete.set(null);
    this.deleteModelRequested.emit(id);
  }

  protected confirmDeleteAccount(): void {
    const id = this.pendingAccountDelete();
    if (!id) return;
    this.pendingAccountDelete.set(null);
    this.deleteAccountRequested.emit(id);
  }

  protected confirmDeleteMcp(): void {
    const id = this.pendingMcpDelete();
    if (!id) return;
    this.pendingMcpDelete.set(null);
    this.deleteMcpRequested.emit(id);
  }

  protected confirmDeleteNetwork(): void {
    const id = this.pendingNetworkDelete();
    if (!id) return;
    this.pendingNetworkDelete.set(null);
    this.deleteNetworkRequested.emit(id);
  }

  private captureModelDraft(): ModelEditorDraft {
    return {
      modelName: this.modelName,
      modelProvider: this.modelProvider,
      claudeEnabled: this.claudeEnabled,
      claudeModel: this.claudeModel,
      claudeBaseUrl: this.claudeBaseUrl,
      codexEnabled: this.codexEnabled,
      codexModel: this.codexModel,
      codexBaseUrl: this.codexBaseUrl,
      claudeContext1m: this.claudeContext1m,
      claudeEffort: this.claudeEffort,
      codexReasoningEffort: this.codexReasoningEffort,
      apiKey: this.apiKey,
      isDefault: this.isDefault,
      clearCredential: this.clearCredential,
      modelPlanAlertThreshold: this.modelPlanAlertThreshold,
    };
  }

  private captureAccountDraft() {
    return {
      accountName: this.accountName,
      accountAgentType: this.accountAgentType,
      accountLoginMethod: this.accountLoginMethod,
      accountDefault: this.accountDefault,
    };
  }

  protected accountDirty(): boolean {
    return this.accountDrafts.dirty(this.accountId(), this.captureAccountDraft());
  }

  private captureMcpDraft() {
    return {
      mcpName: this.mcpName,
      mcpConfig: this.mcpConfig,
    };
  }

  protected mcpDirty(): boolean {
    return this.mcpDrafts.dirty(this.mcpId(), this.captureMcpDraft());
  }

  private captureNetworkDraft() {
    return {
      networkName: this.networkName,
      networkScope: this.networkScope,
      networkWorkspaceId: this.networkWorkspaceId,
      networkEnabled: this.networkEnabled,
      networkDefault: this.networkDefault,
      httpProxy: this.httpProxy,
      httpsProxy: this.httpsProxy,
      allProxy: this.allProxy,
      noProxy: this.noProxy,
      npmRegistry: this.npmRegistry,
      npmProxy: this.npmProxy,
      npmHttpsProxy: this.npmHttpsProxy,
      npmStrictSsl: this.npmStrictSsl,
      npmCaPath: this.npmCaPath,
      proxyUsername: this.proxyUsername,
      proxyPassword: this.proxyPassword,
      clearNetworkCredential: this.clearNetworkCredential,
    };
  }

  protected networkDirty(): boolean {
    return this.networkDrafts.dirty(this.networkId(), this.captureNetworkDraft());
  }

  private rememberModelDraft(): void {
    this.modelDrafts.remember(this.modelId(), this.captureModelDraft());
  }

  private restoreModelDraft(): void {
    Object.assign(this, this.modelDrafts.restore(this.modelId(), this.captureModelDraft()));
  }

  protected modelDirty(): boolean {
    return this.modelDrafts.dirty(this.modelId(), this.captureModelDraft());
  }

  protected selectedModelUpgrades(): ModelUpgrade[] {
    return this.catalog
      .upgrades()
      .filter(
        (upgrade) =>
          upgrade.profileId === this.modelId() &&
          upgrade.current === (upgrade.agent === 'claude' ? this.claudeModel : this.codexModel),
      );
  }

  protected applyModelUpgrade(upgrade: ModelUpgrade): void {
    if (this.busy() || !this.selectedModelUpgrades().some((item) => item.key === upgrade.key))
      return;
    const previous = this.catalog
      .models()
      .find(
        (model) =>
          model.provider === this.modelProvider &&
          model.id === upgrade.current.replace(/\[1m\]$/, ''),
      );
    if (this.modelName === previous?.name || this.modelName === upgrade.current)
      this.modelName = upgrade.model.name;
    if (upgrade.agent === 'claude') this.claudeModel = upgrade.model.id;
    else this.codexModel = upgrade.model.id;
  }

  private acknowledgeProfileSave(saved: ProfileSaveCompleted): void {
    this.rememberAllDrafts();
    switch (saved.kind) {
      case 'models': {
        const draft = this.modelDrafts.acknowledge(saved.id, (value) => ({
          ...value,
          apiKey: '',
          clearCredential: false,
        }));
        if (draft && this.modelId() === saved.id) {
          Object.assign(this, draft);
          this.hasCredential.set(
            this.modelProfiles().find((profile) => profile.id === saved.id)?.hasCredential ?? false,
          );
        }
        break;
      }
      case 'accounts': {
        const draft = this.accountDrafts.acknowledge(saved.id, (value) => value);
        if (draft && this.accountId() === saved.id) Object.assign(this, draft);
        break;
      }
      case 'mcp': {
        const draft = this.mcpDrafts.acknowledge(saved.id, (value) => value);
        if (draft && this.mcpId() === saved.id) Object.assign(this, draft);
        break;
      }
      case 'network': {
        const draft = this.networkDrafts.acknowledge(saved.id, (value) => ({
          ...value,
          proxyPassword: '',
          clearNetworkCredential: false,
        }));
        if (draft && this.networkId() === saved.id) {
          Object.assign(this, draft);
          this.hasNetworkCredential.set(
            this.networkProfiles().find((profile) => profile.id === saved.id)?.hasCredential ??
              false,
          );
        }
        break;
      }
    }
  }

  private rememberAllDrafts(): void {
    this.rememberModelDraft();
    this.accountDrafts.remember(this.accountId(), this.captureAccountDraft());
    this.mcpDrafts.remember(this.mcpId(), this.captureMcpDraft());
    this.networkDrafts.remember(this.networkId(), this.captureNetworkDraft());
  }

  protected requestClose(): void {
    // Only a profile save holds the dialog open, since its result updates the drafts shown here.
    // Detection and CLI installs run on in the background, so they must not trap the user inside.
    if (this.saving()) return;
    this.rememberAllDrafts();
    if (
      [this.modelDrafts, this.accountDrafts, this.mcpDrafts, this.networkDrafts].some((drafts) =>
        drafts.hasChanges(),
      )
    ) {
      this.confirmClose.set(true);
      return;
    }
    this.cancelled.emit();
  }

  protected discardChanges(): void {
    if (!this.saving()) this.cancelled.emit();
  }

  protected editModel(profile: ModelProfile): void {
    this.rememberModelDraft();
    this.clearFetchedProviderModels();
    this.modelId.set(profile.id);
    this.modelName = profile.name;
    this.modelProvider = profile.provider;
    this.claudeEnabled = profile.claudeEnabled;
    this.claudeModel = profile.claudeModel;
    this.claudeBaseUrl = profile.claudeBaseUrl ?? '';
    this.codexEnabled = profile.codexEnabled;
    this.codexModel = profile.codexModel;
    this.codexBaseUrl = profile.codexBaseUrl ?? '';
    this.claudeContext1m = profile.claudeContext1m ?? false;
    this.claudeEffort = profile.claudeEffort ?? '';
    this.codexReasoningEffort = profile.codexReasoningEffort ?? '';
    this.apiKey = '';
    this.isDefault = profile.isDefault;
    this.clearCredential = false;
    this.hasCredential.set(profile.hasCredential);
    this.modelPlanAlertThreshold = profile.planAlertThreshold || DEFAULT_ALERT_THRESHOLD;
    this.restoreModelDraft();
  }

  protected newModel(): void {
    this.rememberModelDraft();
    this.clearFetchedProviderModels();
    this.modelId.set('');
    this.selectProvider(this.switchAgent() === 'codex' ? 'OpenAI' : 'Anthropic');
    this.apiKey = '';
    this.isDefault = false;
    this.clearCredential = false;
    this.hasCredential.set(false);
    this.modelPlanAlertThreshold = DEFAULT_ALERT_THRESHOLD;
    this.claudeContext1m = false;
    this.claudeEffort = '';
    this.codexReasoningEffort = '';
    this.restoreModelDraft();
  }

  protected saveModel(): void {
    if (this.busy() || !this.canSaveModel()) {
      return;
    }
    const profileId = this.modelId() || createId();
    this.modelDrafts.beginSave(this.modelId(), profileId, this.captureModelDraft());
    this.modelId.set(profileId);
    this.modelSaved.emit({
      id: profileId,
      name: this.modelName.trim(),
      provider: this.modelProvider.trim(),
      apiKey: this.clearCredential ? undefined : this.apiKey.trim() || undefined,
      clearCredential: this.clearCredential || (this.hasCredential() && !this.hasUsableModelKey() && !this.apiKey.trim()),
      isDefault: this.isDefault,
      claudeEnabled: this.claudeEnabled,
      claudeModel: this.claudeModel.trim(),
      claudeBaseUrl: this.claudeBaseUrl.trim() || undefined,
      codexEnabled: this.codexEnabled,
      codexModel: this.codexModel.trim(),
      claudeContext1m: this.claudeContext1m,
      claudeEffort: this.claudeEffort,
      codexReasoningEffort: this.codexReasoningEffort,
      codexBaseUrl: this.codexBaseUrl.trim() || undefined,
      planAlertThreshold: Math.min(
        100,
        Math.max(1, this.modelPlanAlertThreshold || DEFAULT_ALERT_THRESHOLD),
      ),
    });
  }

  /**
   * Fills both agents from the provider's documented parameters.
   *
   * A side the provider does not publish an endpoint for is switched off rather than left half
   * configured, which is what keeps "enabled" meaning "reachable".
   */
  protected selectProvider(provider: string): void {
    if (this.modelProvider !== provider) {
      this.apiKey = '';
      this.clearCredential = false;
      this.clearFetchedProviderModels();
    }
    this.modelProvider = provider;
    const preset = findProviderPreset(provider);
    if (!preset) {
      return;
    }
    this.modelName = preset.label;
    this.claudeModel = preset.claudeModel;
    this.claudeBaseUrl = preset.claudeBaseUrl;
    this.codexModel = preset.codexModel;
    this.codexBaseUrl = preset.codexBaseUrl;
    this.claudeEnabled = Boolean(preset.claudeModel) || preset.provider === CUSTOM_PROVIDER;
    this.codexEnabled = Boolean(preset.codexModel) || preset.provider === CUSTOM_PROVIDER || preset.provider === 'OpenAI';
  }

  protected canFetchProviderModels(): boolean {
    if (!this.claudeEnabled && !this.codexEnabled) return false;
    if (this.clearCredential) return false;
    return Boolean(this.apiKey.trim()) || this.hasUsableModelKey();
  }

  protected hasFetchedClaudeModel(id: string): boolean {
    return this.fetchedClaudeModels().some((model) => model.id === id);
  }

  protected hasFetchedCodexModel(id: string): boolean {
    return this.fetchedCodexModels().some((model) => model.id === id);
  }

  protected clearFetchedProviderModels(): void {
    this.providerModelsFetchSeq += 1;
    this.fetchedClaudeModels.set([]);
    this.fetchedCodexModels.set([]);
    this.fetchingProviderModels.set(false);
    this.providerModelsMessage.set('');
    this.providerModelsError.set('');
  }

  protected async fetchProviderModels(): Promise<void> {
    if (this.fetchingProviderModels() || !this.canFetchProviderModels()) {
      return;
    }
    const seq = ++this.providerModelsFetchSeq;
    this.fetchingProviderModels.set(true);
    this.providerModelsMessage.set('');
    this.providerModelsError.set('');

    const apiKey = this.apiKey.trim() || undefined;
    const profileId = !apiKey && this.hasUsableModelKey() ? this.modelId() || undefined : undefined;
    const workspaceId = this.activeWorkspaceId() || undefined;

    const tasks: Promise<{ agent: 'claude' | 'codex'; models: ProviderApiModel[] }>[] = [];
    if (this.claudeEnabled) {
      tasks.push(
        this.agents
          .fetchProviderModels({
            protocol: 'anthropic',
            baseUrl: this.claudeBaseUrl.trim() || undefined,
            apiKey,
            profileId,
            workspaceId,
          })
          .then((models) => ({ agent: 'claude' as const, models })),
      );
    }
    if (this.codexEnabled) {
      tasks.push(
        this.agents
          .fetchProviderModels({
            protocol: 'openai',
            baseUrl: this.codexBaseUrl.trim() || undefined,
            apiKey,
            profileId,
            workspaceId,
          })
          .then((models) => ({ agent: 'codex' as const, models })),
      );
    }

    try {
      const results = await Promise.allSettled(tasks);
      if (seq !== this.providerModelsFetchSeq) return;
      let total = 0;
      const errors: string[] = [];
      for (const result of results) {
        if (result.status === 'fulfilled') {
          const { agent, models } = result.value;
          if (agent === 'claude') {
            this.fetchedClaudeModels.set(models);
          } else {
            this.fetchedCodexModels.set(models);
          }
          total = Math.max(total, models.length);
        } else {
          const message =
            result.reason instanceof Error ? result.reason.message : String(result.reason);
          errors.push(message);
        }
      }
      if (total > 0) {
        this.providerModelsMessage.set(
          this.i18n.t('settings.apiModelsLoaded', { count: total }),
        );
      }
      if (errors.length > 0 && total === 0) {
        this.providerModelsError.set(errors[0]);
      } else if (total === 0) {
        this.providerModelsError.set(this.i18n.t('settings.apiModelsEmpty'));
      }
    } finally {
      if (seq === this.providerModelsFetchSeq) {
        this.fetchingProviderModels.set(false);
      }
    }
  }

  protected presetDocsUrl(): string {
    return findProviderPreset(this.modelProvider)?.docsUrl ?? '';
  }

  protected isPresetProvider(provider: string): boolean {
    return Boolean(findProviderPreset(provider));
  }

  protected groupedProfiles(): { provider: string; label: string; profiles: ModelProfile[] }[] {
    return groupProfilesByProvider(this.modelProfiles());
  }

  protected profileUsesEndpoint(profile: ModelProfile): boolean {
    return Boolean(
      (profile.claudeEnabled && profile.claudeBaseUrl) ||
      (profile.codexEnabled && profile.codexBaseUrl),
    );
  }

  protected profileMissingKey(profile: ModelProfile): boolean {
    return this.profileUsesEndpoint(profile) && !profile.hasCredential;
  }

  /** True when either enabled side goes through a compatibility endpoint that needs our key. */
  protected usesEndpoint(): boolean {
    return (
      (this.claudeEnabled && Boolean(this.claudeBaseUrl.trim())) ||
      (this.codexEnabled && Boolean(this.codexBaseUrl.trim()))
    );
  }

  protected hasUsableModelKey(): boolean {
    const saved = this.modelProfiles().find(profile => profile.id === this.modelId());
    return this.hasCredential() && saved?.provider === this.modelProvider;
  }

  protected modelCredentialMissing(): boolean {
    return (
      this.usesEndpoint() && (this.clearCredential || (!this.hasUsableModelKey() && !this.apiKey.trim()))
    );
  }

  protected canSaveModel(): boolean {
    if (!this.modelName.trim() || this.modelCredentialMissing()) {
      return false;
    }
    if (!this.claudeEnabled && !this.codexEnabled) {
      return false;
    }
    return !this.missingModelId();
  }

  protected missingModelId(): boolean {
    return (this.claudeEnabled && !this.claudeModel.trim()) ||
      (this.codexEnabled && !this.codexModel.trim() && (this.modelProvider !== 'OpenAI' || !!this.codexBaseUrl.trim()));
  }

  protected editMcp(profile: McpProfile): void {
    this.mcpDrafts.remember(this.mcpId(), this.captureMcpDraft());
    this.mcpId.set(profile.id);
    this.mcpName = profile.name;
    this.mcpConfig = profile.configJson;
    Object.assign(this, this.mcpDrafts.restore(this.mcpId(), this.captureMcpDraft()));
  }

  protected newMcp(): void {
    this.mcpDrafts.remember(this.mcpId(), this.captureMcpDraft());
    this.mcpId.set('');
    this.mcpName = '';
    this.mcpConfig = '{\n  "mcpServers": {}\n}';
    Object.assign(this, this.mcpDrafts.restore(this.mcpId(), this.captureMcpDraft()));
  }

  protected mcpError(): string {
    try {
      const config: unknown = JSON.parse(this.mcpConfig);
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return this.i18n.t('settings.mcpObjectRequired');
      }
      return '';
    } catch {
      return this.i18n.t('settings.mcpInvalidJson');
    }
  }

  protected saveMcp(): void {
    if (!this.mcpName.trim() || this.mcpError() || this.busy()) return;
    const profileId = this.mcpId() || createId();
    this.mcpDrafts.beginSave(this.mcpId(), profileId, this.captureMcpDraft());
    this.mcpId.set(profileId);
    this.mcpSaved.emit({
      id: profileId,
      name: this.mcpName.trim(),
      configJson: this.mcpConfig,
    });
  }

  protected editNetwork(profile: NetworkProfile): void {
    this.networkDrafts.remember(this.networkId(), this.captureNetworkDraft());
    this.networkId.set(profile.id);
    this.networkName = profile.name;
    this.networkScope = profile.scope;
    this.networkWorkspaceId = profile.workspaceId ?? '';
    this.networkEnabled = profile.enabled;
    this.networkDefault = profile.isDefault;
    this.httpProxy = profile.httpProxy ?? '';
    this.httpsProxy = profile.httpsProxy ?? '';
    this.allProxy = profile.allProxy ?? '';
    this.noProxy = profile.noProxy ?? '';
    this.npmRegistry = profile.npmRegistry ?? '';
    this.npmProxy = profile.npmProxy ?? '';
    this.npmHttpsProxy = profile.npmHttpsProxy ?? '';
    this.npmStrictSsl = profile.npmStrictSsl;
    this.npmCaPath = profile.npmCaPath ?? '';
    this.proxyUsername = profile.proxyUsername ?? '';
    this.proxyPassword = '';
    this.clearNetworkCredential = false;
    this.hasNetworkCredential.set(profile.hasCredential);
    Object.assign(this, this.networkDrafts.restore(this.networkId(), this.captureNetworkDraft()));
  }

  protected newNetwork(): void {
    this.networkDrafts.remember(this.networkId(), this.captureNetworkDraft());
    this.networkId.set('');
    this.networkName = this.i18n.t(
      this.activeWorkspaceId() ? 'settings.workspaceProxy' : 'settings.globalProxy',
    );
    this.networkScope = this.activeWorkspaceId() ? 'workspace' : 'global';
    this.networkWorkspaceId = this.activeWorkspaceId();
    this.networkEnabled = true;
    this.networkDefault = true;
    this.httpProxy = '';
    this.httpsProxy = '';
    this.allProxy = '';
    this.noProxy = 'localhost,127.0.0.1,::1';
    this.npmRegistry = '';
    this.npmProxy = '';
    this.npmHttpsProxy = '';
    this.npmStrictSsl = true;
    this.npmCaPath = '';
    this.proxyUsername = '';
    this.proxyPassword = '';
    this.clearNetworkCredential = false;
    this.hasNetworkCredential.set(false);
    Object.assign(this, this.networkDrafts.restore(this.networkId(), this.captureNetworkDraft()));
  }

  protected changeNetworkScope(): void {
    if (this.networkScope === 'workspace' && !this.networkWorkspaceId) {
      this.networkWorkspaceId = this.activeWorkspaceId();
    }
  }

  protected networkWorkspaceLabel(): string {
    if (!this.networkWorkspaceId) {
      return this.i18n.t('settings.noWorkspace');
    }
    return this.networkWorkspaceId === this.activeWorkspaceId()
      ? this.activeWorkspaceName()
      : this.networkWorkspaceId;
  }

  protected canSaveNetwork(): boolean {
    return Boolean(
      this.networkName.trim() &&
      (this.networkScope === 'global' ||
        this.networkWorkspaceId.trim() ||
        this.activeWorkspaceId().trim()),
    );
  }

  protected saveNetwork(): void {
    if (this.busy() || !this.canSaveNetwork()) return;
    const profileId = this.networkId() || createId();
    this.networkDrafts.beginSave(this.networkId(), profileId, this.captureNetworkDraft());
    this.networkId.set(profileId);
    this.networkSaved.emit({
      id: profileId,
      name: this.networkName.trim(),
      scope: this.networkScope,
      workspaceId:
        this.networkScope === 'workspace'
          ? this.networkWorkspaceId || this.activeWorkspaceId()
          : undefined,
      enabled: this.networkEnabled,
      isDefault: this.networkDefault,
      httpProxy: this.httpProxy.trim() || undefined,
      httpsProxy: this.httpsProxy.trim() || undefined,
      allProxy: this.allProxy.trim() || undefined,
      noProxy: this.noProxy.trim() || undefined,
      npmRegistry: this.npmRegistry.trim() || undefined,
      npmProxy: this.npmProxy.trim() || undefined,
      npmHttpsProxy: this.npmHttpsProxy.trim() || undefined,
      npmStrictSsl: this.npmStrictSsl,
      npmCaPath: this.npmCaPath.trim() || undefined,
      proxyUsername: this.proxyUsername.trim() || undefined,
      proxyPassword: this.proxyPassword || undefined,
      clearCredential: this.clearNetworkCredential,
    });
  }

  private syncModelProfileEditor(profiles: ModelProfile[]): void {
    const selectedId = untracked(this.modelId);
    const selectedProfile = profiles.find((profile) => profile.id === selectedId);
    if (
      this.modelDrafts.reconcile(
        profiles.map((profile) => profile.id),
        selectedId,
        this.captureModelDraft(),
      )
    ) {
      const fallback =
        selectedProfile ?? profiles.find((profile) => profile.isDefault) ?? profiles[0];
      fallback ? this.editModel(fallback) : this.newModel();
    }
  }

  private syncMcpProfileEditor(profiles: McpProfile[]): void {
    const selectedId = untracked(this.mcpId);
    const selectedProfile = profiles.find((profile) => profile.id === selectedId);
    if (
      this.mcpDrafts.reconcile(
        profiles.map((profile) => profile.id),
        selectedId,
        this.captureMcpDraft(),
      )
    ) {
      const fallback = selectedProfile ?? profiles[0];
      fallback ? this.editMcp(fallback) : this.newMcp();
    }
  }

  private syncNetworkProfileEditor(profiles: NetworkProfile[]): void {
    const selectedId = untracked(this.networkId);
    const selectedProfile = profiles.find((profile) => profile.id === selectedId);
    if (
      this.networkDrafts.reconcile(
        profiles.map((profile) => profile.id),
        selectedId,
        this.captureNetworkDraft(),
      )
    ) {
      const fallback =
        selectedProfile ??
        profiles.find(
          (profile) =>
            profile.scope === 'workspace' &&
            profile.workspaceId === this.activeWorkspaceId() &&
            profile.isDefault,
        ) ??
        profiles.find((profile) => profile.scope === 'global' && profile.isDefault) ??
        profiles[0];
      fallback ? this.editNetwork(fallback) : this.newNetwork();
    }
  }

  private syncAccountProfileEditor(profiles: AccountProfile[]): void {
    const selectedId = untracked(this.accountId);
    const selectedProfile = profiles.find((profile) => profile.id === selectedId);
    if (
      this.accountDrafts.reconcile(
        profiles.map((profile) => profile.id),
        selectedId,
        this.captureAccountDraft(),
      )
    ) {
      const fallback =
        selectedProfile ?? profiles.find((profile) => profile.isDefault) ?? profiles[0];
      fallback ? this.editAccount(fallback) : this.newAccount();
    }
  }
}
