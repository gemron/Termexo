import '../core/i18n/attention.i18n';
import type { DiagnosticContext } from '../core/models/diagnostic-context';
import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';

import {
  AccountProfile,
  AgentEvent,
  ModelProfile,
  ProviderQuota,
  QuotaEntry,
  terminalAccountName,
} from '../core/models/agent.models';
import { I18nService } from '../core/i18n/i18n.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { localizeQuotaLabel } from '../core/models/quota-label';
import { quotaReading, type QuotaReading } from '../core/models/quota-status';
import { localizeQuotaDiagnostic, resolveTerminalQuotaIds } from '../core/models/terminal-quota';
import {
  RepositoryChange,
  RepositoryOverview,
  repositoryChangeStatus,
} from '../core/models/git.models';
import {
  AGENT_ICONS,
  AGENT_LABELS,
  type AgentType,
  TerminalSession,
  TerminalStatus,
  Workspace,
} from '../core/models/workspace.models';
import { FloatingWidgetToggleComponent } from '../shared/floating-widget-toggle';
import { IconComponent } from '../shared/icon/icon';

const EVENT_LABELS: Readonly<Record<string, string>> = {
  'session.started': 'event.sessionStarted',
  'agent.thinking': 'event.agentThinking',
  'tool.started': 'event.toolStarted',
  'tool.completed': 'event.toolCompleted',
  'tool.failed': 'event.toolFailed',
  'approval.required': 'event.approvalRequired',
  'user.input.required': 'event.inputRequired',
  'agent.rate_limited': 'event.rateLimited',
  'agent.timeout': 'event.timeout',
  'task.completed': 'event.taskCompleted',
  'agent.failed': 'event.agentFailed',
  'session.ended': 'event.sessionEnded',
};

/** Matches the backend default for a profile that has never had a threshold set. */
const DEFAULT_ALERT_THRESHOLD = 80;

/** The collapsible sections below the overview; the overview itself is always open. */
type SectionKey = 'details' | 'changes' | 'quota' | 'activity';

/** What opens on a first run: the code changes, since that is what a working Agent produces. */
const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  details: false,
  changes: true,
  quota: false,
  activity: false,
};

/** Statuses that count an Agent as working, for the "running" figure in the overview. */
const ACTIVE_STATUSES: readonly TerminalStatus[] = [
  'STARTING',
  'RUNNING',
  'THINKING',
  'WAITING_INPUT',
  'WAITING_APPROVAL',
];

const SECTION_STATE_KEY = 'termexo.inspector.sections.v1';

/** Reads the remembered open/closed state, falling back to the defaults for anything missing. */
function readStoredSections(): Record<SectionKey, boolean> {
  try {
    const raw = window.localStorage.getItem(SECTION_STATE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object') {
      return { ...DEFAULT_SECTIONS, ...(parsed as Partial<Record<SectionKey, boolean>>) };
    }
  } catch {
    // A restricted or corrupt store only costs the remembered layout, not the panel.
  }
  return { ...DEFAULT_SECTIONS };
}

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
/** Keeps the minute-precision countdown honest without re-rendering every second. */
const COUNTDOWN_TICK_MS = 20_000;

@Component({
  selector: 'app-inspector-panel',
  imports: [FloatingWidgetToggleComponent, IconComponent, TranslatePipe],
  templateUrl: './inspector-panel.html',
  styleUrl: './inspector-panel.scss',
})
export class InspectorPanelComponent {
  private readonly i18n = inject(I18nService);
  protected readonly restore = inject(TerminalRestoreService);
  readonly workspace = input<Workspace | null>(null);
  readonly tabbed = input(false);
  readonly activeTerminal = input<TerminalSession | null>(null);
  readonly events = input<AgentEvent[]>([]);
  readonly quotas = input<ProviderQuota[]>([]);
  readonly quotaLoading = input(false);
  readonly modelProfiles = input<ModelProfile[]>([]);
  readonly accountProfiles = input<AccountProfile[]>([]);
  readonly repository = input<RepositoryOverview | null>(null);
  readonly refreshQuotas = output<void>();
  readonly diagnostics = output<DiagnosticContext>();
  protected diagnoseQuota(quota:ProviderQuota):void {
    const workspace = this.workspace();
    const terminal = this.activeTerminal();
    this.diagnostics.emit({
      source:'quota', quotaProfileId:quota.profileId, focusChecks:['account','network'],
      returnTo:workspace && terminal ? {kind:'terminal', workspaceId:workspace.id,id:terminal.id} : undefined,
      agentType:terminal?.agentType, accountProfileId:terminal?.accountProfileId,
    });
  }
  readonly gitRequested = output<RepositoryChange | void>();
  readonly openSettingsRequested = output<'models' | 'accounts' | 'mcp'>();
  readonly terminalSelected = output<string>();
  readonly collapseRequested = output<void>();
  readonly floatingWidgetFailed = output<string>();
  protected readonly showAllQuotas = signal(false);
  /** Empty for a plain shell or OpenCode, which run on no account of their own. */
  protected readonly activeAccountName = computed(() => {
    const terminal = this.activeTerminal();
    return terminal
      ? terminalAccountName(this.accountProfiles(), terminal.agentType, terminal.accountProfileId)
      : '';
  });
  /** Drives the reset countdown so a panel left open does not keep showing a stale minute. */
  private readonly now = signal(Date.now());

  constructor() {
    const ticker = setInterval(() => this.now.set(Date.now()), COUNTDOWN_TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(ticker));
  }

  /**
   * Shows only the allowance sources used by the active terminal unless the user explicitly asks
   * for the complete list. Model profiles and signed-in Agent accounts have separate readings.
   */
  /** Alert thresholds by profile id, so a reading can be judged against the profile that owns it. */
  private readonly thresholds = computed(
    () =>
      new Map(
        this.modelProfiles().map((profile) => [
          profile.id,
          profile.planAlertThreshold ?? DEFAULT_ALERT_THRESHOLD,
        ]),
      ),
  );

  /** The allowance sources the active terminal actually spends, used to scope the current view. */
  private readonly currentQuotaIds = computed<Set<string>>(() => {
    const terminal = this.activeTerminal();
    if (!terminal) {
      return new Set<string>();
    }
    return new Set(
      resolveTerminalQuotaIds(terminal, this.modelProfiles(), this.accountProfiles()),
    );
  });

  /**
   * Shows only the allowance sources used by the active terminal unless the user explicitly asks
   * for the complete list. Model profiles and signed-in Agent accounts have separate readings.
   */
  protected readonly quotaRows = computed(() => {
    const thresholds = this.thresholds();
    const currentQuotaIds = this.currentQuotaIds();
    const quotas = this.showAllQuotas()
      ? this.quotas()
      : this.quotas().filter((quota) => currentQuotaIds.has(quota.profileId));

    return quotas.map((quota) => {
      const reading = quotaReading(quota);
      const threshold = thresholds.get(quota.profileId) ?? DEFAULT_ALERT_THRESHOLD;
      return {
        quota,
        reading,
        entries:
          reading.state === 'unknown'
            ? []
            : quota.entries.map((entry) => ({
                entry,
                alerting:
                  reading.alertsEnabled &&
                  entry.percent !== undefined &&
                  entry.percent >= threshold,
              })),
      };
    });
  });

  /**
   * The tightest allowance the active terminal spends, for the overview headline.
   *
   * Always scoped to the current terminal regardless of the "show all" toggle: the headline is
   * about what this session is running on. `percent` is consumption, so the lowest remaining is
   * the highest used, and that is the one worth surfacing.
   */
  protected readonly overviewUnknown = computed(() => this.quotas().some(quota =>
    this.currentQuotaIds().has(quota.profileId) && quotaReading(quota).state === 'unknown'));

  protected readonly overviewQuota = computed(() => {
    const ids = this.currentQuotaIds();
    const thresholds = this.thresholds();
    let worst: { remaining: number; alerting: boolean; stale: boolean; reading: QuotaReading } | null = null;
    for (const quota of this.quotas()) {
      if (!ids.has(quota.profileId)) {
        continue;
      }
      const reading = quotaReading(quota);
      if (reading.state === 'unknown') {
        continue;
      }
      const threshold = thresholds.get(quota.profileId) ?? DEFAULT_ALERT_THRESHOLD;
      for (const entry of quota.entries) {
        if (entry.percent === undefined) {
          continue;
        }
        const remaining = Math.max(0, Math.round(100 - entry.percent));
        const alerting =
          reading.state === 'exhausted' ||
          (reading.alertsEnabled && entry.percent >= threshold);
        if (worst === null || remaining < worst.remaining) {
          worst = { remaining, alerting, stale: reading.state === 'stale', reading };
        }
      }
    }
    return worst;
  });

  /** Agents actively working right now, for the overview figure; a plain shell is not counted. */
  protected readonly runningAgentCount = computed(
    () =>
      (this.workspace()?.terminals ?? []).filter(
        (terminal) => terminal.agentType !== 'shell' && !this.restore.inactive(terminal) && ACTIVE_STATUSES.includes(terminal.status),
      ).length,
  );

  protected readonly changeCount = computed(() => this.repository()?.changes.length ?? 0);

  /** The branch shown in the overview: the repository's when known, else the terminal's record. */
  protected readonly overviewBranch = computed(
    () => this.repository()?.branch || this.activeTerminal()?.branch || '',
  );

  /** Which collapsible sections are open; seeded from the last visit and remembered on change. */
  protected readonly sections = signal<Record<SectionKey, boolean>>(readStoredSections());

  protected isOpen(key: SectionKey): boolean {
    return this.sections()[key];
  }

  protected toggleSection(key: SectionKey): void {
    this.setSection(key, !this.sections()[key]);
  }

  /** Opens a section without closing it if it was already open; used by the overview shortcuts. */
  protected openSection(key: SectionKey): void {
    if (!this.sections()[key]) {
      this.setSection(key, true);
    }
  }

  private setSection(key: SectionKey, open: boolean): void {
    const next = { ...this.sections(), [key]: open };
    this.sections.set(next);
    try {
      window.localStorage.setItem(SECTION_STATE_KEY, JSON.stringify(next));
    } catch {
      // The choice simply will not survive a restart when storage is unavailable.
    }
  }

  protected toggleQuotaScope(): void {
    this.showAllQuotas.update((showAll) => !showAll);
  }

  protected readonly recentEvents = computed(() => {
    const terminalId = this.activeTerminal()?.id;
    return this.events()
      .filter((event) => !terminalId || event.terminalId === terminalId)
      .slice(0, 12);
  });
  protected readonly recentCodeChanges = computed(
    () => this.repository()?.changes.slice(0, 8) ?? [],
  );
  protected readonly repositoryChangeStatus = repositoryChangeStatus;

  protected readonly agentLabels = AGENT_LABELS;

  protected agentIcon(agentType: AgentType): string {
    return AGENT_ICONS[agentType];
  }

  protected eventLabel(event: AgentEvent): string {
    return this.i18n.t(EVENT_LABELS[event.eventType] ?? 'event.updated', {
      name: AGENT_LABELS[event.agentType],
    });
  }

  protected eventDetail(event: AgentEvent): string {
    const detail = event.detail;
    return String(
      detail['tool_name'] ??
        detail['notification_type'] ??
        detail['error_details'] ??
        detail['error'] ??
        detail['message'] ??
        detail['source'] ??
        event.nativeSessionId ??
        AGENT_LABELS[event.agentType],
    );
  }

  protected eventTime(event: AgentEvent): string {
    return this.i18n.formatTime(event.createdAt);
  }

  protected formatTokens(value: number): string {
    return new Intl.NumberFormat(this.i18n.activeLanguage(), {
      notation: value >= 10_000 ? 'compact' : 'standard',
      maximumFractionDigits: 1,
    }).format(value);
  }

  /** Renders an amount in whichever unit the provider charges against. */
  protected formatAmount(entry: QuotaEntry, value?: number): string {
    // Subscriptions report only a share, so what is left is the inverse of what was consumed.
    if (entry.unit === 'percent') {
      return entry.percent === undefined ? '—' : `${Math.round(100 - entry.percent)}%`;
    }
    if (value === undefined) {
      return '—';
    }
    if (entry.unit !== 'currency') {
      return this.formatTokens(value);
    }
    try {
      return new Intl.NumberFormat(this.i18n.activeLanguage(), {
        style: 'currency',
        currency: entry.currency ?? 'USD',
      }).format(value);
    } catch {
      // A provider is free to report a currency code Intl does not know.
      return `${this.formatTokens(value)} ${entry.currency ?? ''}`.trim();
    }
  }

  /** Counts down to the minute; providers publish reset moments that are minutes apart. */
  protected resetLabel(timestamp?: number): string {
    if (!timestamp) return '';
    const remaining = timestamp - this.now();
    if (remaining <= 0) return this.i18n.t('quota.resetDue');
    // Whole minutes elapsed, so the reading never overstates what is left; a final partial
    // minute still shows as one rather than collapsing to zero.
    const totalMinutes = Math.max(1, Math.floor(remaining / MINUTE_MS));
    const minutes = totalMinutes % HOUR_MINUTES;
    if (totalMinutes < HOUR_MINUTES) {
      return this.i18n.t('quota.resetMinutes', { minutes: totalMinutes });
    }
    if (totalMinutes < DAY_MINUTES) {
      return this.i18n.t('quota.resetHoursMinutes', {
        hours: Math.floor(totalMinutes / HOUR_MINUTES),
        minutes,
      });
    }
    return this.i18n.t('quota.resetDaysHoursMinutes', {
      days: Math.floor(totalMinutes / DAY_MINUTES),
      hours: Math.floor((totalMinutes % DAY_MINUTES) / HOUR_MINUTES),
      minutes,
    });
  }

  /** The countdown is relative, so the tooltip pins the exact moment it refers to. */
  protected resetTooltip(timestamp?: number): string {
    if (!timestamp) return '';
    return this.i18n.t('quota.resetAt', { time: this.i18n.formatDateTime(timestamp) });
  }

  /**
   * The backend names allowance lines in Chinese, so the ones it is known to produce are shown
   * in the interface language. Anything else is a provider's own wording and passes through.
   */
  protected quotaLabel(label: string): string {
    return localizeQuotaLabel(label, (key, params) => this.i18n.t(key, params));
  }

  /** A diagnostic the backend is known to write is shown in the interface language. */
  protected quotaDiagnostic(text: string): string {
    return localizeQuotaDiagnostic(text, (key) => this.i18n.t(key));
  }

  protected quotaStaleNotice(reading: QuotaReading): string {
    const time = this.i18n.formatTime(reading.checkedAt);
    if (reading.failureKey) {
      return this.i18n.t('quota.staleNotice', { time, reason: this.i18n.t(reading.failureKey) });
    }
    return this.i18n.t('quota.staleNoticeSimple', { time });
  }

  protected quotaUnknownReason(quota: ProviderQuota, reading: QuotaReading): string {
    if (quota.diagnostic) {
      return this.quotaDiagnostic(quota.diagnostic);
    }
    if (reading.failureKey) {
      return this.i18n.t(reading.failureKey);
    }
    return this.i18n.t(reading.stateKey);
  }

  protected usedLabel(percent: number): string {
    return this.i18n.t('quota.used', { percent: Math.round(percent) });
  }

  /** Providers occasionally report an overage, which must not overflow the meter track. */
  protected meterValue(percent: number): number {
    return Math.min(100, Math.max(0, Math.round(percent)));
  }

  protected checkedLabel(timestamp: number): string {
    return this.i18n.formatTime(timestamp);
  }
}
