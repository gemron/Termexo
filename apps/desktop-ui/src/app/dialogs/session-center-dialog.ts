import type { ProjectOpen } from '../project/project-memory';
import { runtimeMode } from '../core/services/tauri-runtime';
import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  type AccountProfile,
  type AgentInstallation,
  type AgentSession,
  type McpProfile,
  type ModelProfile,
  type NativeAgentType,
} from '../core/models/agent.models';
import { AGENT_ICONS } from '../core/models/workspace.models';
import type { HandoffProgress } from '../core/models/handoff-progress';
import { I18nService } from '../core/i18n/i18n.service';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { IconComponent } from '../shared/icon/icon';
import {
  SessionResumeDialogComponent,
  type ResumeSessionValue,
  type SessionLaunchProfiles,
} from './session-resume-dialog';

export type { ResumeSessionValue, SessionLaunchProfiles };

type SessionAgentFilter = 'all' | NativeAgentType;

interface AgentPresentation {
  agentType: NativeAgentType;
  /** Full product name, used by the health strip and the row tag. */
  name: string;
  /** Trimmed name for the filter tabs, where the row has to stay on one line. */
  shortName: string;
  icon: string;
}

/**
 * The single description of every Agent this dialog presents, in the order they appear
 * throughout the app. The health strip, the filter tabs, and the session rows all read from
 * here, so a new Agent is added once instead of in three places that can drift apart.
 */
const AGENT_PRESENTATIONS: readonly AgentPresentation[] = [
  { agentType: 'claude', name: 'Claude Code', shortName: 'Claude', icon: AGENT_ICONS.claude },
  { agentType: 'codex', name: 'Codex CLI', shortName: 'Codex', icon: AGENT_ICONS.codex },
  {
    agentType: 'opencode',
    name: 'OpenCode',
    shortName: 'OpenCode',
    icon: AGENT_ICONS.opencode,
  },
  { agentType: 'pi', name: 'Pi Agent', shortName: 'Pi', icon: AGENT_ICONS.pi },
  {
    agentType: 'grok',
    name: 'Grok Build',
    shortName: 'Grok',
    icon: AGENT_ICONS.grok,
  },
  {
    agentType: 'antigravity',
    name: 'Antigravity',
    shortName: 'Antigravity',
    icon: AGENT_ICONS.antigravity,
  },
  {
    agentType: 'kimi',
    name: 'Kimi Code',
    shortName: 'Kimi',
    icon: AGENT_ICONS.kimi,
  },
  { agentType: 'amp', name: 'Amp CLI', shortName: 'Amp', icon: AGENT_ICONS.amp },
];

const AGENT_FILTERS: readonly SessionAgentFilter[] = [
  'all',
  ...AGENT_PRESENTATIONS.map((entry) => entry.agentType),
];

/**
 * A session read from disk can name an Agent this build does not know about, so the fallback
 * shows the raw type instead of dropping the row out of the list.
 */
function presentationOf(agentType: NativeAgentType): AgentPresentation {
  return (
    AGENT_PRESENTATIONS.find((entry) => entry.agentType === agentType) ?? {
      agentType,
      name: agentType,
      shortName: agentType,
      icon: 'bot',
    }
  );
}

@Component({
  selector: 'app-session-center-dialog',
  imports: [DatePipe, FormsModule, IconComponent, SessionResumeDialogComponent, TranslatePipe],
  template: `
    <section class="agent-dialog session-center" aria-labelledby="session-center-title">
        <header>
          <div class="dialog-title">
            <span class="title-icon"><app-icon name="history" [size]="17" /></span>
            <div>
              <h2 id="session-center-title">{{ 'session.title' | t }}</h2>
              <p>
                {{
                  'session.summary'
                    | t
                      : {
                          count: sessions().length,
                          scope: onlyWorkspace()
                            ? ('session.currentWorkspace' | t)
                            : ('session.allProjects' | t),
                        }
                }}
              </p>
            </div>
          </div>
          @if (projectPath() && !readOnly()) {
            @if (projectEnabled()) {
              <button type="button" data-testid="session-project" class="session-prompts project-button"
                [attr.aria-label]="'project.title' | t" [title]="'project.title' | t"
                (click)="projectRequested.emit({ page: search().trim() ? 'sources' : 'notes', query: search().trim() })">
                <app-icon name="bookmark" [size]="14" />
                <span>{{ 'project.title' | t }}</span>
              </button>
            }
            <button
              type="button"
              class="session-prompts"
              [title]="('prompt.open' | t) + shortcuts.hint('openPromptLibrary')"
              [attr.aria-label]="'prompt.open' | t"
              [attr.aria-keyshortcuts]="shortcuts.aria('openPromptLibrary')"
              (click)="promptLibraryRequested.emit()"
            >
              <app-icon name="message" [size]="14" />
              {{ 'prompt.button' | t }}
            </button>
          }
        </header>

        <div class="agent-health-strip" [attr.aria-label]="'session.connectionStatus' | t">
          @for (health of agentHealth(); track health.agentType) {
            <article
              class="agent-health"
              [attr.data-agent]="health.agentType"
              [class.unavailable]="!health.installation?.healthy"
            >
              <span class="agent-health-icon">
                <app-icon [name]="health.icon" [size]="13" />
              </span>
              <strong>{{ health.name }}</strong>
              <code [title]="health.installation?.diagnostic ?? ''">
                {{ health.installation?.version ?? ('common.notConnected' | t) }}
              </code>
            </article>
          }
        </div>

        <div class="session-toolbar">
          <label class="dialog-search input input-bordered input-sm">
            <app-icon name="search" [size]="14" />
            <input
              #searchBox
              type="search"
              autocomplete="off"
              aria-controls="session-results"
              aria-describedby="session-shortcuts"
              aria-keyshortcuts="ArrowUp ArrowDown Enter Escape"
              [attr.aria-activedescendant]="activeIndex() >= 0 ? 'session-row-' + activeIndex() : null"
              [placeholder]="'sessionResume.searchPlaceholder' | t"
              [title]="'sessionResume.searchPlaceholder' | t"
              [attr.aria-label]="'session.searchAria' | t"
              [ngModel]="search()"
              (ngModelChange)="search.set($event)"
              (focus)="searchFocused.set(true)"
              (blur)="searchFocused.set(false)"
              (keydown)="onSearchKey($event)"
            />
            @if (search()) {
              <button
                type="button"
                class="search-clear"
                [title]="'common.clearSearch' | t"
                [attr.aria-label]="'common.clearSearch' | t"
                (click)="clearSearch()"
              >
                <app-icon name="x" [size]="11" />
              </button>
            }
          </label>
          <nav
            class="session-agent-filter"
            role="tablist"
            [attr.aria-label]="'session.filterAria' | t"
          >
            @for (filter of agentFilters; track filter) {
              <button
                type="button"
                role="tab"
                class="tab"
                [class.active]="agentFilter() === filter"
                [attr.aria-selected]="agentFilter() === filter"
                (click)="agentFilter.set(filter)"
              >
                {{ filterLabel(filter) }}
                <span>{{ countFor(filter) }}</span>
              </button>
            }
          </nav>
          <select
            class="compact-agent-filter"
            [attr.aria-label]="'session.filterAria' | t"
            [ngModel]="agentFilter()"
            (ngModelChange)="agentFilter.set($event)"
          >
            @for (filter of agentFilters; track filter) {
              <option [value]="filter">{{ filterLabel(filter) }} ({{ countFor(filter) }})</option>
            }
          </select>
          <label class="scope-control">
            <input
              type="checkbox"
              [ngModel]="onlyWorkspace()"
              (ngModelChange)="onlyWorkspace.set($event); refresh()"
            />
            <span>{{ 'session.onlyWorkspace' | t }}</span>
          </label>
          <button
            type="button"
            class="icon-action"
            [class.spinning]="busy()"
            [title]="'session.rescan' | t"
            [attr.aria-label]="'session.rescan' | t"
            [disabled]="busy()"
            (click)="refresh()"
          >
            <app-icon name="refresh" [size]="14" />
          </button>
        </div>

        @if (error()) {
          <div class="session-error alert alert-error" role="alert">
            <app-icon name="shield" [size]="14" />
            <span>{{ error() }}</span>
            <button type="button" [disabled]="busy()" (click)="refresh()">
              {{ 'common.retry' | t }}
            </button>
          </div>
        }

        <div #sessionList id="session-results" class="session-list" [attr.aria-busy]="busy() || searchPending()">
          @if (busy() && sessions().length === 0) {
            <div class="session-loading">
              <app-icon name="refresh" [size]="18" />
              <strong>{{ 'session.scanning' | t }}</strong>
              <span>{{ 'session.scanningHelp' | t }}</span>
            </div>
          } @else {
            @for (session of visibleSessions(); track session.id; let index = $index) {
              @let target = resumeTarget(session);
              @let canResume = target && canResumeSession(target);
              <article
                class="session-row"
                [id]="'session-row-' + index"
                [class.keyboard-current]="index === activeIndex()"
                [attr.aria-current]="index === activeIndex() ? 'true' : null"
                [attr.data-agent]="session.agentType"
              >
                <span class="session-agent" [attr.data-agent]="session.agentType">
                  <app-icon [name]="agentIcon(session)" [size]="15" />
                </span>
                <div class="session-copy">
                  <strong [title]="session.title">{{ session.title }}</strong>
                  <small class="session-location">
                    @if (sourceAccount(session); as account) {
                      <span class="session-account" [title]="'sessionResume.sourceAccount' | t: { name: account }">
                        <app-icon name="users" [size]="11" />
                        <bdi>{{ account }}</bdi>
                      </span>
                    }
                    <span class="session-path" [title]="session.projectPath ?? ('common.unknownProject' | t)">
                      {{ session.projectPath ?? ('common.unknownProject' | t) }}
                    </span>
                  </small>
                  <div class="session-metadata">
                    <span class="agent-tag" [attr.data-agent]="session.agentType">
                      {{ agentLabel(session) }}
                    </span>
                    @if (session.codexSubagent) {
                      <span class="session-subagent" [title]="target?.title ?? ('session.codexParentMissing' | t)">
                        {{ 'session.codexSubagent' | t }}
                      </span>
                    }
                    <span class="session-branch">{{
                      session.branch ?? ('common.noBranch' | t)
                    }}</span>
                    <span>{{ session.modelName ?? ('common.defaultModel' | t) }}</span>
                    <span>{{ 'common.messages' | t: { count: session.messageCount } }}</span>
                    <span class="session-id" [title]="session.nativeSessionId">
                      {{ shortSessionId(session) }}
                    </span>
                  </div>
                </div>
                <time
                  [attr.datetime]="sessionDateTime(session)"
                  [title]="session.lastUsedAt | date: 'yyyy-MM-dd HH:mm:ss'"
                >
                  @if (projectEnabled() && onlyWorkspace() && !readOnly()) {
                    <button type="button" class="source-search" data-testid="session-source"
                      [attr.aria-label]="'project.searchSession' | t" [title]="'project.searchSession' | t"
                      (click)="projectRequested.emit({ page: 'sources', sessionId: session.id })">
                      <app-icon name="search" [size]="13" />
                    </button>
                  }
                  {{ session.lastUsedAt | date: 'MM-dd HH:mm' }}
                </time>
                <button
                  type="button"
                  class="resume-button"
                  [disabled]="busy() || searchPending() || resuming() || readOnly() || !canResume"
                  [title]="
                    !target
                      ? ('session.codexParentMissing' | t)
                      : canResume
                        ? (session.codexSubagent ? target.title : ('session.resumeThis' | t))
                        : ('session.agentUnavailable' | t: { agent: agentLabel(session) })
                  "
                  (click)="target && openResumePrompt(target)"
                >
                  <app-icon name="play" [size]="12" />
                  {{
                    !target
                      ? ('session.codexParentUnavailable' | t)
                      : canResume
                        ? ((session.codexSubagent ? 'session.resumeCodexParent' : 'terminal.resume') | t)
                        : ('common.unavailable' | t)
                  }}
                </button>
              </article>
            } @empty {
              @if (!error() && !searchPending() && !busy()) {
                <div class="dialog-empty">
                  <app-icon name="history" [size]="22" />
                  <strong>{{ emptyTitle() }}</strong>
                  <span>{{ emptyDescription() }}</span>
                  <div class="empty-actions">
                    @if (hasFilters()) {
                      <button type="button" class="clear-filters" (click)="clearFilters()">
                        <app-icon name="x" [size]="12" />
                        {{ 'sessionResume.clearFilters' | t }}
                      </button>
                    }
                    @if (onlyWorkspace() && projectPath()) {
                      <button type="button" class="all-projects" (click)="showAllProjects()">
                        <app-icon name="folder" [size]="13" />
                        {{ 'sessionResume.allProjects' | t }}
                      </button>
                    }
                  </div>
                </div>
              }
            }
            @if (hiddenSessionCount() > 0) {
              <button
                type="button"
                class="load-more"
                data-testid="session-load-more"
                (click)="loadMoreSessions()"
              >
                {{ 'session.loadMore' | t: { count: hiddenSessionCount() } }}
              </button>
            }
          }
        </div>

        <footer class="session-footer">
          <span class="session-result-count" role="status" [attr.aria-busy]="searchPending()">
            {{
              'sessionResume.resultCount'
                | t: { visible: filteredSessions().length, total: sessions().length }
            }}
          </span>
          <span class="session-read-only">{{ 'session.readOnly' | t }}</span>
          <span class="session-shortcuts" id="session-shortcuts">
            <span><kbd>↑↓</kbd>{{ 'sessionResume.move' | t }}</span>
            <span><kbd>Enter</kbd>{{ 'sessionResume.configure' | t }}</span>
            <span><kbd>Esc</kbd>{{ 'sessionResume.clear' | t }}</span>
          </span>
        </footer>

        @if (pendingResumeSession(); as selectedSession) {
          <app-session-resume-dialog
            [session]="selectedSession"
            [installations]="installationMap()"
            [profiles]="profiles()"
            [mcpProfiles]="mcpProfiles()"
            [accountProfiles]="accountProfiles()"
            [previousProfiles]="sessionLaunchProfiles()(selectedSession.nativeSessionId, selectedSession.agentType)"
            [projectPath]="projectPath()"
            [busy]="busy() || resuming()"
            [progress]="resuming() ? handoffProgress() : null"
            [retryAvailable]="resumeError() !== null"
            [resumeError]="resumeError()"
            (confirmed)="confirmResume($event)"
            (cancelled)="cancelResume()"
          />
        }
    </section>
  `,
  styleUrl: './agent-dialog.scss',
  styles: `
    :host { container: session-panel / size; }
    .session-center > header {
      gap: 10px;
    }

    .session-center .dialog-title > div {
      min-width: 0;
    }

    .session-center > header .project-button { margin-inline-start: auto; }
    .session-center .session-row .source-search {
      padding: 3px;
      border: 0;
      background: none;
      color: var(--text-muted);
      vertical-align: middle;
      cursor: pointer;
    }
    .session-center .session-row .source-search:hover { color: var(--accent); }
    @container session-panel (max-width: 620px) {
      .project-button span { display: none; }
    }

    .session-center > header .session-prompts {
      display: inline-flex;
      flex: none;
      width: auto;
      gap: 6px;
      align-items: center;
      padding: 0 9px;
      border: 1px solid var(--border);
      border-radius: var(--radius-field);
      background: var(--surface-2);
      color: var(--text-secondary);
      font-size: var(--ui-text-11);
      white-space: nowrap;
    }

    .session-center > header .session-prompts:hover,
    .empty-actions button:hover {
      color: var(--color-primary);
      border-color: var(--color-primary);
    }

    .session-center .dialog-search,
    .session-center .dialog-search input,
    .session-center .session-agent-filter {
      min-width: 0;
      width: 100%;
    }

    .session-center .dialog-search input::-webkit-search-cancel-button {
      appearance: none;
    }

    .session-center .dialog-search:focus-within {
      border-color: var(--color-primary);
      box-shadow: 0 0 0 2px var(--primary-soft);
    }

    .session-center .dialog-search input:focus {
      outline: none;
      box-shadow: none;
    }

    .session-center .dialog-search input {
      text-overflow: ellipsis;
    }

    .session-center .session-agent-filter {
      overflow-x: auto;
      scrollbar-width: thin;
    }

    .session-agent-filter button {
      flex: none;
      white-space: nowrap;
    }

    .session-center .session-list {
      min-height: 0;
    }

    .session-center .session-row.keyboard-current {
      background: var(--primary-soft);
      box-shadow: inset 2px 0 var(--color-primary);
    }

    .session-center .session-row.keyboard-current .resume-button:enabled {
      border-color: var(--color-primary);
    }

    .session-error span {
      overflow-wrap: anywhere;
      max-height: 4.5em;
      overflow-y: auto;
    }

    .session-center .dialog-empty {
      min-height: min(100%, 220px);
      padding: 16px;
    }

    .empty-actions,
    .empty-actions button,
    .session-shortcuts,
    .session-shortcuts > span {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .empty-actions {
      flex-wrap: wrap;
      justify-content: center;
    }

    .empty-actions:not(:empty) {
      margin-top: 14px;
    }

    .empty-actions button {
      min-height: 30px;
      padding: 4px 10px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-field);
      color: var(--text-secondary);
      background: var(--surface-2);
      font-size: var(--ui-text-11);
    }

    .session-shortcuts {
      gap: 11px;
      color: var(--text-muted);
      font-size: var(--ui-text-10);
    }

    .session-shortcuts kbd {
      padding: 2px 4px;
      border: 1px solid var(--border);
      border-radius: var(--radius-selector);
      background: var(--surface-inset);
      color: var(--text-secondary);
      font: var(--ui-text-10)/1 var(--mono);
    }

    .session-center > .session-footer {
      flex: none;
      padding-block: 8px;
    }

    .compact-agent-filter { display: none; }

    @container session-panel (min-width: 721px) {
      .session-center .session-toolbar {
        grid-template-columns: minmax(185px, 1fr) minmax(0, auto) auto 30px;
      }
    }

    @container session-panel (max-width: 1100px) {
      .session-center .agent-health-strip {
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: thin;
        flex: none;
      }

      .session-center .agent-health {
        flex: none;
        max-width: 180px;
      }
    }

    @container session-panel (max-width: 720px) {
      .session-center > header {
        padding-inline: 10px;
      }

      .session-center .session-toolbar {
        grid-template-columns: minmax(0, 1fr) auto 32px;
        padding-inline: 10px;
        gap: 6px;
      }

      .session-center .session-toolbar .dialog-search {
        grid-column: 1 / 3;
        grid-row: 1;
        min-width: 0;
      }
      .session-center .session-toolbar > .icon-action {
        grid-column: 3;
        grid-row: 1;
      }
      .session-center .session-agent-filter { display: none; }
      .session-center .compact-agent-filter {
        display: block;
        min-width: 0;
        width: 100%;
        height: 32px;
        grid-column: 1;
        grid-row: 2;
        background: var(--surface-inset);
        color: var(--text);
        padding-inline: 8px;
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-field);
        font-size: var(--ui-text-11);
        text-overflow: ellipsis;
      }
      .session-center .compact-agent-filter:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
      }
      .session-center .scope-control {
        grid-column: 2 / -1;
        grid-row: 2;
        justify-self: stretch;
        height: 32px;
        padding-inline: 7px;
      }
      .session-center .agent-health-strip { padding-inline: 10px; }
      .session-center .session-row time { display: none; }

      .session-center .session-row {
        grid-template-columns: 26px minmax(0, 1fr) auto;
        padding-inline: 10px;
        gap: 7px;
      }

      .session-center .resume-button {
        max-width: 28cqi;
        white-space: normal;
        min-height: 32px;
        height: auto;
        padding: 5px 7px;
        overflow-wrap: anywhere;
      }

      .session-center > .session-footer {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        padding: 7px 10px;
        gap: 6px;
      }

      .session-shortcuts {
        gap: 7px;
        flex-wrap: wrap;
      }

      .session-shortcuts > span {
        gap: 3px;
      }
    }

    @container session-panel (max-width: 400px) {
      .session-center .session-shortcuts {
        display: none;
      }

      .session-center .title-icon {
        display: none;
      }

      .session-center .dialog-title h2 {
        font-size: var(--ui-text-13);
      }
    }

    @container session-panel (max-height: 360px) {
      .session-center { overflow-y: auto; scrollbar-width: thin; }
      .session-center > header { min-height: 38px; padding-block: 3px; }
      .session-center .dialog-title p,
      .session-center .session-shortcuts,
      .session-center .dialog-empty > app-icon { display: none; }
      .session-center .session-toolbar { padding-block: 4px; gap: 4px; }
      .session-center .agent-health-strip { padding-block: 2px; }
      .session-center .session-list { min-height: 96px; overscroll-behavior: auto; }
      .session-center .dialog-empty { padding: 5px; }
      .session-center .dialog-empty strong { margin-top: 0; }
      .session-center .empty-actions { margin-top: 6px; }
      .session-center > .session-footer { padding-block: 3px; }
    }
    @container session-panel (max-height: 360px) and (min-width: 460px) and (max-width: 720px) {
      .session-center .session-toolbar {
        grid-template-columns: minmax(0, 1fr) minmax(100px, 24%) auto 32px;
      }
      .session-center .session-toolbar .dialog-search { grid-column: 1; }
      .session-center .compact-agent-filter { grid-area: 1 / 2; }
      .session-center .scope-control { grid-area: 1 / 3; }
      .session-center .session-toolbar > .icon-action { grid-column: 4; }
    }

    @media (pointer: coarse) {
      .session-shortcuts { display: none; }
    }

    .session-copy > .session-location,
    .session-account {
      display: flex;
      align-items: center;
      min-width: 0;
      gap: 6px;
    }

    .session-account {
      flex: 0 1 auto;
      max-width: 44%;
      padding-right: 7px;
      border-right: 1px solid var(--border-strong);
      gap: 4px;
      color: var(--text-secondary);
      font: 550 var(--ui-text-10)/1.3 var(--sans);
    }

    .session-account bdi,
    .session-path {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
})
export class SessionCenterDialogComponent {
  protected readonly shortcuts = inject(WorkbenchShortcutsService);
  private readonly i18n = inject(I18nService);
  protected readonly readOnly = inject(RemoteConnectionService).readOnly;
  readonly installation = input<AgentInstallation | null>(null);
  readonly codexInstallation = input<AgentInstallation | null>(null);
  readonly openCodeInstallation = input<AgentInstallation | null>(null);
  readonly grokInstallation = input<AgentInstallation | null>(null);
  readonly piInstallation = input<AgentInstallation | null>(null);
  readonly antigravityInstallation = input<AgentInstallation | null>(null);
  readonly kimiInstallation = input<AgentInstallation | null>(null);
  readonly ampInstallation = input<AgentInstallation | null>(null);
  readonly sessions = input<AgentSession[]>([]);
  readonly profiles = input<ModelProfile[]>([]);
  readonly mcpProfiles = input<McpProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly projectPath = input('');
  readonly projectEnabled = input(false);
  readonly projectRequested = output<ProjectOpen>();
  readonly busy = input(false);
  readonly error = input<string | null>(null);
  /** Resolves the profiles a session last ran with, so resuming keeps them. */
  readonly sessionLaunchProfiles = input<(nativeSessionId: string, agentType: NativeAgentType) => SessionLaunchProfiles>(
    () => null,
  );
  readonly resumeHandler = input<(value: ResumeSessionValue) => Promise<boolean>>();
  readonly handoffProgress = input<HandoffProgress | null>(null);
  readonly refreshed = output<string | undefined>();
  readonly promptLibraryRequested = output<void>();
  readonly resumed = output<ResumeSessionValue>();

  protected readonly search = signal('');
  protected readonly debouncedSearch = signal('');
  protected readonly searchPending = computed(() => this.search() !== this.debouncedSearch());
  protected readonly searchFocused = signal(false);
  private readonly searchBox = viewChild.required<ElementRef<HTMLInputElement>>('searchBox');
  private readonly sessionList = viewChild.required<ElementRef<HTMLElement>>('sessionList');
  protected readonly onlyWorkspace = linkedSignal(() => !!this.projectPath());
  protected readonly agentFilter = signal<SessionAgentFilter>('all');
  protected readonly hasFilters = computed(
    () => !!this.search().trim() || this.agentFilter() !== 'all',
  );
  protected readonly pendingResumeSession = signal<AgentSession | null>(null);
  protected readonly resuming = signal(false);
  // Null before a retry is needed, empty for a declined launch with no additional detail.
  protected readonly resumeError = signal<string | null>(null);
  private readonly accountsById = computed(
    () => new Map(this.accountProfiles().map((account) => [account.id, account])),
  );
  protected readonly agentFilters = AGENT_FILTERS;
  protected readonly installationMap = computed<Record<NativeAgentType, AgentInstallation | null>>(
    () => ({
      claude: this.installation(),
      codex: this.codexInstallation(),
      opencode: this.openCodeInstallation(),
      pi: this.piInstallation(),
      grok: this.grokInstallation(),
      antigravity: this.antigravityInstallation(),
      kimi: this.kimiInstallation(),
      amp: this.ampInstallation(),
    }),
  );
  protected readonly hasAnyHealthyAgent = computed(() =>
    Object.values(this.installationMap()).some((inst) => Boolean(inst?.healthy)),
  );
  protected readonly agentHealth = computed(() =>
    AGENT_PRESENTATIONS.map((entry) => ({
      ...entry,
      installation: this.installationOf(entry.agentType),
    })),
  );
  // Build searchable text lazily, once per scan. Repeated keystrokes only check substrings.
  private readonly searchText = computed(() =>
    this.sessions().map((session) =>
      [
        session.title,
        session.summary,
        session.projectPath,
        session.branch,
        session.modelName,
        session.nativeSessionId,
        session.codexSubagent?.parentSessionId,
        session.accountProfileId,
        this.sourceAccount(session),
        this.agentLabel(session),
        session.agentType,
        session.agentType === 'antigravity' ? 'agy' : '',
      ].join(' ').replaceAll('\\', '/').toLocaleLowerCase(),
    ),
  );
  private readonly matches = computed(() => {
    const query = this.debouncedSearch().trim().replaceAll('\\', '/').toLocaleLowerCase();
    if (!query) return this.sessions();
    const keywords = query.split(/\s+/);
    const text = this.searchText();
    return this.sessions().filter((_, index) => keywords.every((word) => text[index].includes(word)));
  });
  protected readonly sessionCounts = computed(() => {
    const sessions = this.matches();
    const counts = { all: sessions.length } as Record<SessionAgentFilter, number>;
    for (const { agentType } of AGENT_PRESENTATIONS) {
      counts[agentType] = sessions.filter((session) => session.agentType === agentType).length;
    }
    return counts;
  });
  protected readonly filteredSessions = computed(() => {
    const agentFilter = this.agentFilter();
    return agentFilter === 'all'
      ? this.matches()
      : this.matches().filter((session) => session.agentType === agentFilter);
  });

  private readonly codexSessionsByAccount = computed(() => {
    const accounts = new Map<string | undefined, Map<string, AgentSession>>();
    for (const session of this.sessions()) {
      if (session.agentType !== 'codex') continue;
      let sessions = accounts.get(session.accountProfileId);
      if (!sessions) {
        sessions = new Map();
        accounts.set(session.accountProfileId, sessions);
      }
      sessions.set(session.nativeSessionId, session);
    }
    return accounts;
  });

  /**
   * Hard cap on rendered rows. A workspace can carry thousands of sessions; rendering all of
   * them freezes the workbench for the duration of the diff. The user can paginate forward via
   * `loadMoreSessions()`.
   */
  private static readonly INITIAL_VISIBLE_ROWS = 80;
  private static readonly ROW_INCREMENT = 80;
  protected readonly visibleSessionCount = linkedSignal<number>(() => {
    this.debouncedSearch();
    this.agentFilter();
    this.onlyWorkspace();
    return SessionCenterDialogComponent.INITIAL_VISIBLE_ROWS;
  });
  protected readonly visibleSessions = computed(() =>
    this.filteredSessions().slice(0, this.visibleSessionCount()),
  );
  protected readonly hiddenSessionCount = computed(() => {
    const total = this.filteredSessions().length;
    const shown = this.visibleSessionCount();
    return total > shown ? total - shown : 0;
  });
  protected loadMoreSessions(): void {
    this.visibleSessionCount.update((count) => count + SessionCenterDialogComponent.ROW_INCREMENT);
  }
  // Keep a cursor by full account-qualified row ID even if a rescan reorders the list.
  private readonly cursor = linkedSignal<string | null>(() => {
    this.debouncedSearch();
    this.agentFilter();
    this.onlyWorkspace();
    return null;
  });
  protected readonly activeIndex = computed(() => {
    if (!this.searchFocused() || this.searchPending() || this.busy()) return -1;
    const rows = this.visibleSessions();
    const id = this.cursor();
    if (id) return rows.findIndex((session) => session.id === id);
    return rows.length && this.debouncedSearch().trim() ? 0 : -1;
  });

  protected readonly emptyTitle = computed(() => {
    if (this.search().trim()) {
      return this.i18n.t('session.noMatch');
    }
    if (this.agentFilter() === 'claude') {
      return this.i18n.t('session.noClaude');
    }
    if (this.agentFilter() === 'codex') {
      return this.i18n.t('session.noCodex');
    }
    if (this.agentFilter() === 'opencode') {
      return this.i18n.t('session.noOpenCode');
    }
    if (this.agentFilter() !== 'all') return this.i18n.t('session.noMatch');
    return this.i18n.t(this.onlyWorkspace() ? 'session.noWorkspace' : 'session.noLocal');
  });
  protected readonly emptyDescription = computed(() =>
    this.hasFilters()
      ? this.i18n.t('session.tryFilters')
      : runtimeMode() === 'preview'
        ? this.i18n.t('preview.notice')
        : this.onlyWorkspace()
          ? this.i18n.t('session.showOtherProjects')
          : this.i18n.t('session.verifyCli'),
  );

  constructor() {
    afterNextRender(() => {
      this.refresh();
      if (window.innerWidth > 720 && !window.matchMedia?.('(pointer: coarse)').matches) {
        this.focusSearch();
      }
    });
    effect((onCleanup) => {
      const next = this.search();
      if (!next.trim()) {
        this.debouncedSearch.set(next);
        return;
      }
      const timer = setTimeout(() => this.debouncedSearch.set(next), 150);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      const index = this.activeIndex();
      if (index < 0) return;
      const list = this.sessionList().nativeElement;
      // A new page may still be rendering when the cursor crosses the page boundary.
      queueMicrotask(() => {
        if (this.activeIndex() !== index) return;
        list.querySelector<HTMLElement>('#session-row-' + index)
          ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      });
    });
  }

  focusSearch(): void {
    if (this.pendingResumeSession()) return;
    const input = this.searchBox().nativeElement;
    input.focus({ preventScroll: true });
    input.select();
  }

  protected clearSearch(): void {
    this.search.set('');
    this.debouncedSearch.set('');
    this.focusSearch();
  }

  protected clearFilters(): void {
    this.agentFilter.set('all');
    this.clearSearch();
  }

  protected showAllProjects(): void {
    if (this.busy() || !this.onlyWorkspace()) return;
    this.onlyWorkspace.set(false);
    this.refresh();
    this.focusSearch();
  }

  protected onSearchKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return;
    if (event.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && !this.search()) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      this.clearSearch();
      return;
    }
    if (
      this.busy() || this.resuming() || this.pendingResumeSession() || this.searchPending() ||
      this.searchBox().nativeElement.value !== this.debouncedSearch()
    ) return;

    const index = this.activeIndex();
    if (event.key === 'Enter') {
      if (event.repeat || index < 0) return;
      const target = this.resumeTarget(this.visibleSessions()[index]);
      if (target) this.openResumePrompt(target);
      return;
    }
    const rows = this.filteredSessions();
    if (!rows.length) return;
    const next = event.key === 'ArrowDown'
      ? Math.min(index + 1, rows.length - 1)
      : Math.max(index - 1, 0);
    if (next >= this.visibleSessionCount()) this.loadMoreSessions();
    this.cursor.set(rows[next].id);
  }

  protected filterLabel(filter: SessionAgentFilter): string {
    return filter === 'all' ? this.i18n.t('session.filterAll') : presentationOf(filter).shortName;
  }

  protected countFor(filter: SessionAgentFilter): number {
    return this.sessionCounts()[filter];
  }

  protected refresh(): void {
    this.refreshed.emit(this.onlyWorkspace() ? this.projectPath() : undefined);
  }

  /** Any session can be resumed as long as either its native Agent or another Agent is available. */
  protected canResumeSession(session: AgentSession): boolean {
    return Boolean(this.installationFor(session)?.healthy) || this.hasAnyHealthyAgent();
  }

  protected resumeTarget(session: AgentSession): AgentSession | undefined {
    if (!session.codexSubagent) return session;
    const sessions = this.codexSessionsByAccount().get(session.accountProfileId);
    const visited = new Set<string>();
    let current: AgentSession | undefined = session;
    while (current?.codexSubagent) {
      const parentId: string | null | undefined = current.codexSubagent.parentSessionId;
      if (!parentId || visited.has(current.nativeSessionId)) return undefined;
      visited.add(current.nativeSessionId);
      current = sessions?.get(parentId);
    }
    return current;
  }

  protected sourceAccount(session: AgentSession): string {
    if (!session.accountProfileId) return '';
    const account = this.accountsById().get(session.accountProfileId);
    // A deleted profile must not make an old session look like it used today's default.
    return account?.agentType === session.agentType ? account.name : session.accountProfileId;
  }

  protected openResumePrompt(session: AgentSession): void {
    if (this.readOnly() || this.busy() || this.resuming() || !this.canResumeSession(session)) return;
    this.resumeError.set(null);
    this.pendingResumeSession.set(session);
  }

  protected cancelResume(): void {
    if (this.resuming()) return;
    this.pendingResumeSession.set(null);
    this.resumeError.set(null);
  }

  protected async confirmResume(value: ResumeSessionValue): Promise<void> {
    if (
      this.readOnly() ||
      this.busy() ||
      this.resuming() ||
      value.session !== this.pendingResumeSession()
    ) return;
    const handle = this.resumeHandler();
    if (!handle) {
      this.cancelResume();
      this.resumed.emit(value);
      return;
    }
    this.resuming.set(true);
    this.resumeError.set(null);
    try {
      if (await handle(value)) {
        this.pendingResumeSession.set(null);
      } else {
        this.resumeError.set('');
      }
    } catch (error) {
      // The launch handler exposes user-facing messages as Errors. Avoid rendering raw RPC data.
      this.resumeError.set(error instanceof Error ? error.message : '');
    } finally {
      this.resuming.set(false);
    }
  }

  protected installationFor(session: AgentSession): AgentInstallation | null {
    return this.installationOf(session.agentType);
  }

  protected agentLabel(session: AgentSession): string {
    return presentationOf(session.agentType).name;
  }

  protected agentIcon(session: AgentSession): string {
    return presentationOf(session.agentType).icon;
  }

  /**
   * Every agent answers for itself. The chain this replaces fell through to OpenCode for anything
   * that was not Claude or Codex, so Antigravity sessions reported OpenCode's version and offered
   * to resume even with Antigravity missing. A `switch` over the union makes a new agent a
   * compile error here rather than a silently wrong installation.
   */
  private installationOf(agentType: NativeAgentType): AgentInstallation | null {
    switch (agentType) {
      case 'claude':
        return this.installation();
      case 'codex':
        return this.codexInstallation();
      case 'opencode':
        return this.openCodeInstallation();
      case 'pi':
        return this.piInstallation();
      case 'grok':
        return this.grokInstallation();
      case 'antigravity':
        return this.antigravityInstallation();
      case 'kimi':
        return this.kimiInstallation();
      case 'amp':
        return this.ampInstallation();
    }
  }

  protected shortSessionId(session: AgentSession): string {
    return session.nativeSessionId.slice(0, 8);
  }

  protected sessionDateTime(session: AgentSession): string {
    return new Date(session.lastUsedAt).toISOString();
  }
}
