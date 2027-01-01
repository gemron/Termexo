import { Component, computed, inject, input, output } from '@angular/core';
import '../core/i18n/attention.i18n';
import '../core/i18n/delivery.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AGENT_CAPABILITIES } from '../core/models/agent-capabilities';
import type { ProviderQuota } from '../core/models/agent.models';
import { requestedClaudeMode } from '../core/models/approval.models';
import type { DiagnosticContext } from '../core/models/diagnostic-context';
import { localizeQuotaLabel } from '../core/models/quota-label';
import { quotaReading } from '../core/models/quota-status';
import { resolveTerminalQuotaIds } from '../core/models/terminal-quota';
import type { WorkItem } from '../core/models/work-center';
import type { TerminalSession } from '../core/models/workspace.models';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { AgentService } from '../core/services/agent.service';
import { IconComponent } from '../shared/icon/icon';

export function relevantQuotas(ids: readonly string[], quotas: readonly ProviderQuota[]) {
  const rank = { exhausted: 0, stale: 1, unknown: 2, fresh: 3 };
  return quotas
    .filter((row) => ids.includes(row.profileId))
    .map((quota) => ({ quota, reading: quotaReading(quota) }))
    .sort((a, b) => rank[a.reading.state] - rank[b.reading.state])
    .slice(0, 2);
}

@Component({
  selector: 'app-attention-card',
  imports: [TranslatePipe, IconComponent],
  template: `
    <section class="attention-card" [attr.aria-label]="'attention.reason' | t">
      @if (approval(); as text) {
        <div>
          <span>{{ 'attention.approval' | t }}</span>
          <p>
            {{ text.current }}
            @if (text.launch) {
              <span class="launch"
                >{{ text.launch }}
                @if (text.changed) {
                  <span class="metric changed">{{ 'attention.changed' | t }}</span>
                }
              </span>
            }
          </p>
        </div>
      }
      @if (showQuota()) {
        <div>
          <span>{{ 'attention.balance' | t }}</span>
          <p>
            @for (row of quotas(); track row.quota.profileId) {
              <span class="reading" [attr.data-state]="row.reading.state">
                {{ row.quota.profileName }} {{ amount(row.quota) }}
                <span class="metric">{{ row.reading.stateKey | t }}</span>
                @if (row.reading.state === 'stale' && row.reading.lastSuccessAt) {
                  <span class="metric"> {{ i18n.formatDateTime(row.reading.lastSuccessAt) }}</span>
                }
                @if (row.reading.failureKey) {
                  <span class="metric">{{ row.reading.failureKey | t }}</span>
                }
              </span>
            } @empty {
              {{ 'quota.state.unknown' | t }}
            }
          </p>
        </div>
      }
      @if (item().status === 'UNCONFIRMED') {
        <div class="uncertain">
          <span>{{ 'attention.delivery' | t }}</span>
          <p>{{ 'taskFlow.error.deliveryUnknown' | t }}</p>
        </div>
      } @else if (!terminal()) {
        <p>{{ 'taskFlow.error.originalTerminalClosed' | t }}</p>
      }
      @if (actions()) {
        <footer>
          <button type="button" class="btn btn-sm btn-primary" (click)="open.emit()">
            <app-icon [name]="terminal() ? 'terminal' : 'layout'" [size]="13" />
            {{ (terminal() ? 'attention.open' : 'workCenter.task') | t }}
          </button>
          @if (needsRefresh()) {
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              [disabled]="agents.quotaLoading()"
              (click)="agents.refreshProviderQuotas(item().workspaceId, true)"
            >
              {{ (agents.quotaLoading() ? 'quota.refreshing' : 'attention.refresh') | t }}
            </button>
          }
          <button type="button" class="btn btn-sm btn-ghost" (click)="diagnose()">
            {{ 'attention.diagnose' | t }}
          </button>
        </footer>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .attention-card {
        display: grid;
        gap: 7px;
        padding: 11px 12px;
        background: var(--surface-1);
        border: 1px solid var(--border);
        border-radius: var(--radius-field);
        color: var(--text-secondary);
        font: normal var(--ui-text-11)/1.55 var(--sans, inherit);
        font-size: var(--ui-text-11);
        line-height: 1.55;
      }
      div {
        display: grid;
        grid-template-columns: minmax(46px, auto) minmax(0, 1fr);
        gap: 8px;
      }
      div > span {
        color: var(--text-muted);
        font-weight: 550;
      }
      p {
        margin: 0;
        overflow-wrap: anywhere;
        user-select: text;
      }
      .reading {
        display: block;
        font-variant-numeric: tabular-nums;
        text-wrap: pretty;
      }
      .metric {
        display: inline-block;
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .metric::before {
        content: '·';
        color: var(--text-muted);
        margin-inline: 0.4em;
      }
      .launch {
        display: block;
        color: var(--text-muted);
      }
      .changed {
        color: var(--text-secondary);
      }
      .reading + .reading {
        margin-top: 4px;
      }
      @media (max-width: 440px) {
        div > span {
          overflow-wrap: anywhere;
        }
      }
      .reading[data-state='stale'],
      .reading[data-state='unknown'] {
        color: var(--text-muted);
      }
      .reading[data-state='exhausted'],
      .uncertain p {
        color: var(--color-warning);
      }
      footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-top: 3px;
      }
      footer button {
        height: auto;
        white-space: normal;
      }
      @media (max-width: 600px) {
        .attention-card {
          font-size: 13px;
          gap: 9px;
          border-radius: 12px;
        }
        div {
          grid-template-columns: minmax(42px, 22%) minmax(0, 1fr);
          gap: 10px;
        }
        footer button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class AttentionCardComponent {
  readonly item = input.required<WorkItem>();
  readonly terminal = input<TerminalSession>();
  readonly actions = input(true);
  readonly now = input(Date.now());
  readonly open = output<void>();
  readonly diagnostics = output<DiagnosticContext>();
  protected readonly agents = inject(AgentService);
  protected readonly i18n = inject(I18nService);
  private readonly permissions = inject(AgentPermissionsService);

  protected readonly approval = computed<{
    current: string;
    launch?: string;
    changed?: boolean;
  } | null>(() => {
    const terminal = this.terminal();
    if (
      !terminal ||
      terminal.agentType === 'shell' ||
      terminal.accountLogin ||
      terminal.commonActionId
    )
      return null;
    const { saved, level, mode, source, reportedAt } = this.permissions.approvalState(terminal);
    const chosen = this.i18n.t(saved ? 'approval.short.' + saved : 'approval.native');
    if (
      source === 'launch' ||
      AGENT_CAPABILITIES[terminal.agentType].reportsPermissionMode === 'none'
    ) {
      return { current: this.i18n.t('attention.launch', { level: chosen }) };
    }
    if (source === 'pending') return { current: this.i18n.t('approval.pendingShort') };
    const elapsed = reportedAt
      ? Math.max(0, Math.floor((this.now() - reportedAt) / 60000))
      : undefined;
    const time =
      elapsed === 0
        ? this.i18n.t('attention.justNow')
        : elapsed != null
          ? this.i18n.t('attention.ago', { n: elapsed })
          : '';
    return {
      current: [this.i18n.t('attention.' + source, { mode: mode ?? '' }), time]
        .filter(Boolean)
        .join(' · '),
      launch: this.i18n.t('approval.launch', { level: chosen }),
      changed:
        !!saved &&
        saved !== 'native' &&
        (level
          ? saved !== level
          : terminal.agentType === 'claude' && !!mode && requestedClaudeMode(terminal) !== mode),
    };
  });
  private readonly quotaIds = computed(() => {
    const terminal = this.terminal();
    return terminal
      ? resolveTerminalQuotaIds(
          terminal,
          this.agents.modelProfiles(),
          this.agents.accountProfiles(),
        )
      : [];
  });
  protected readonly showQuota = computed(
    () => !!this.terminal() && AGENT_CAPABILITIES[this.item().agentType].quotaSource !== 'none',
  );
  protected readonly quotas = computed(() =>
    relevantQuotas(this.quotaIds(), this.agents.providerQuotas()),
  );
  protected readonly needsRefresh = computed(
    () =>
      this.showQuota() &&
      (!this.quotas().length || this.quotas().some((row) => row.reading.state !== 'fresh')),
  );

  protected amount(quota: ProviderQuota): string {
    if (quotaReading(quota).state === 'unknown') return '';
    // A later window may be exhausted even when the first one has ample headroom.
    const entry =
      quota.entries.find(
        (item) => (item.total ?? 0) > 0 && item.remaining != null && item.remaining <= 0,
      ) ??
      quota.entries.reduce(
        (worst, item) => ((item.percent ?? -1) > (worst?.percent ?? -1) ? item : worst),
        quota.entries[0],
      );
    if (!entry) return '';
    const value =
      entry.percent != null
        ? Math.max(0, Math.round(100 - entry.percent)) + '%'
        : entry.remaining != null
          ? [entry.currency, entry.remaining.toLocaleString(this.i18n.locale())]
              .filter(Boolean)
              .join(' ')
          : '';
    return [
      localizeQuotaLabel(entry.label, (key, params) => this.i18n.t(key, params)),
      value && this.i18n.t('quota.remaining'),
      value,
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected diagnose(): void {
    const item = this.item();
    this.diagnostics.emit({
      source: 'work-center',
      returnTo: { workspaceId: item.workspaceId, ...item.destination },
      agentType: item.agentType,
      accountProfileId: this.terminal()?.accountProfileId,
      quotaProfileId: this.quotas()[0]?.quota.profileId ?? this.quotaIds()[0],
      focusChecks: this.needsRefresh() ? ['account', 'network'] : ['cli', 'account'],
    });
  }
}
