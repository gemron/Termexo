import { runtimeMode } from '../core/services/tauri-runtime';
import { DatePipe } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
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
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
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
              type="search"
              [placeholder]="'session.searchPlaceholder' | t"
              [attr.aria-label]="'session.searchAria' | t"
              [ngModel]="search()"
              (ngModelChange)="search.set($event)"
            />
            @if (search()) {
              <button
                type="button"
                class="search-clear"
                [title]="'common.clearSearch' | t"
                [attr.aria-label]="'common.clearSearch' | t"
                (click)="search.set('')"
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

        <div class="session-list" [attr.aria-busy]="busy()">
          @if (busy() && sessions().length === 0) {
            <div class="session-loading">
              <app-icon name="refresh" [size]="18" />
              <strong>{{ 'session.scanning' | t }}</strong>
              <span>{{ 'session.scanningHelp' | t }}</span>
            </div>
          } @else {
            @for (session of visibleSessions(); track session.id) {
              @let target = resumeTarget(session);
              @let canResume = target && canResumeSession(target);
              <article class="session-row" [attr.data-agent]="session.agentType">
                <span class="session-agent" [attr.data-agent]="session.agentType">
                  <app-icon [name]="agentIcon(session)" [size]="15" />
                </span>
                <div class="session-copy">
                  <strong [title]="session.title">{{ session.title }}</strong>
                  <small [title]="session.projectPath ?? ('common.unknownProject' | t)">
                    {{ session.projectPath ?? ('common.unknownProject' | t) }}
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
                  {{ session.lastUsedAt | date: 'MM-dd HH:mm' }}
                </time>
                <button
                  type="button"
                  class="resume-button"
                  [disabled]="busy() || !canResume"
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
              <div class="dialog-empty">
                <app-icon name="history" [size]="22" />
                <strong>{{ emptyTitle() }}</strong>
                <span>{{ emptyDescription() }}</span>
                @if (search()) {
                  <button type="button" class="secondary" (click)="search.set('')">
                    {{ 'common.clearSearch' | t }}
                  </button>
                }
              </div>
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
          <span class="session-result-count">
            {{
              'session.resultCount'
                | t: { visible: filteredSessions().length, total: sessions().length }
            }}
          </span>
          <span class="session-read-only">{{ 'session.readOnly' | t }}</span>
        </footer>

        @if (pendingResumeSession(); as selectedSession) {
          <app-session-resume-dialog
            [session]="selectedSession"
            [installations]="installationMap()"
            [profiles]="profiles()"
            [mcpProfiles]="mcpProfiles()"
            [accountProfiles]="accountProfiles()"
            [previousProfiles]="sessionLaunchProfiles()(selectedSession.nativeSessionId)"
            [projectPath]="projectPath()"
            [busy]="busy()"
            (confirmed)="confirmResume($event)"
            (cancelled)="pendingResumeSession.set(null)"
          />
        }
    </section>
  `,
  styleUrl: './agent-dialog.scss',
})
export class SessionCenterDialogComponent {
  private readonly i18n = inject(I18nService);
  readonly installation = input<AgentInstallation | null>(null);
  readonly codexInstallation = input<AgentInstallation | null>(null);
  readonly openCodeInstallation = input<AgentInstallation | null>(null);
  readonly grokInstallation = input<AgentInstallation | null>(null);
  readonly piInstallation = input<AgentInstallation | null>(null);
  readonly antigravityInstallation = input<AgentInstallation | null>(null);
  readonly kimiInstallation = input<AgentInstallation | null>(null);
  readonly sessions = input<AgentSession[]>([]);
  readonly profiles = input<ModelProfile[]>([]);
  readonly mcpProfiles = input<McpProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly projectPath = input('');
  readonly busy = input(false);
  readonly error = input<string | null>(null);
  /** Resolves the profiles a session last ran with, so resuming keeps them. */
  readonly sessionLaunchProfiles = input<(nativeSessionId: string) => SessionLaunchProfiles>(
    () => null,
  );
  readonly refreshed = output<string | undefined>();
  readonly resumed = output<ResumeSessionValue>();

  protected readonly search = signal('');
  protected readonly onlyWorkspace = linkedSignal(() => !!this.projectPath());
  protected readonly agentFilter = signal<SessionAgentFilter>('all');
  protected readonly pendingResumeSession = signal<AgentSession | null>(null);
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
  /** Counted per Agent from the one description of them, so a new Agent needs no edit here. */
  protected readonly sessionCounts = computed(() => {
    const sessions = this.sessions();
    const counts = { all: sessions.length } as Record<SessionAgentFilter, number>;
    for (const { agentType } of AGENT_PRESENTATIONS) {
      counts[agentType] = sessions.filter((session) => session.agentType === agentType).length;
    }
    return counts;
  });
  protected readonly filteredSessions = computed(() => {
    const query = this.debouncedSearch().trim().toLocaleLowerCase();
    const agentFilter = this.agentFilter();
    return this.sessions().filter((session) => {
      if (agentFilter !== 'all' && session.agentType !== agentFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return [
        session.title,
        session.projectPath,
        session.branch,
        session.modelName,
        session.nativeSessionId,
        session.codexSubagent?.parentSessionId,
        this.agentLabel(session),
      ]
        .filter(Boolean)
        .some((value) => value!.toLocaleLowerCase().includes(query));
    });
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
  protected readonly visibleSessionCount = signal(
    SessionCenterDialogComponent.INITIAL_VISIBLE_ROWS,
  );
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
  /**
   * Reset the visible-row window whenever the filter changes; otherwise a narrowed result can
   * still show the old "load more" tail that no longer exists.
   */
  private resetVisibleRows = effect(() => {
    // Touch the signals so this effect re-runs whenever the user types in the search field or
    // picks a different agent filter.
    this.search();
    this.agentFilter();
    this.visibleSessionCount.set(SessionCenterDialogComponent.INITIAL_VISIBLE_ROWS);
  });

  /**
   * The filter pipeline reads `search` directly to keep the input responsive, but with 2k+
   * sessions a 1ms keystroke can take 4 seconds to filter. Mirror `search` into a debounced
   * signal so the filter only re-runs after the user stops typing for 150ms; the input itself
   * shows the un-debounced value.
   */
  protected readonly debouncedSearch = signal('');
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private rescheduleDebounce = effect(() => {
    const next = this.search();
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debouncedSearch.set(next);
      this.debounceTimer = null;
    }, 150);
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
    return this.i18n.t(this.onlyWorkspace() ? 'session.noWorkspace' : 'session.noLocal');
  });
  protected readonly emptyDescription = computed(() =>
    runtimeMode() === 'preview'
      ? this.i18n.t('preview.notice')
      : this.search().trim()
        ? this.i18n.t('session.tryFilters')
        : this.onlyWorkspace()
          ? this.i18n.t('session.showOtherProjects')
          : this.i18n.t('session.verifyCli'),
  );

  constructor() {
    afterNextRender(() => this.refresh());
    // Both `effect()` instances subscribe to filter signals and reset the visible row window or
    // debounce the search; registering them as field initialisers keeps them alive even though
    // their values are otherwise unused.
    this.resetVisibleRows;
    void this.rescheduleDebounce;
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

  protected openResumePrompt(session: AgentSession): void {
    if (!this.canResumeSession(session)) return;
    this.pendingResumeSession.set(session);
  }

  protected confirmResume(value: ResumeSessionValue): void {
    this.pendingResumeSession.set(null);
    this.resumed.emit(value);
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
    }
  }

  protected shortSessionId(session: AgentSession): string {
    return session.nativeSessionId.slice(0, 8);
  }

  protected sessionDateTime(session: AgentSession): string {
    return new Date(session.lastUsedAt).toISOString();
  }
}
