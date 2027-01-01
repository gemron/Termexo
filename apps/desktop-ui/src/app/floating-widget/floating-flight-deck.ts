import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  activeFloatingAgents,
  activeFloatingQuotaGroups,
  groupFloatingQuotas,
  isLiveAgentStatus,
  primaryQuotaForAgent,
  type FloatingAgentItem,
  type FloatingNoticeItem,
  type FloatingQuotaGroup,
  type FloatingQuotaItem,
  type FloatingWidgetSnapshot,
} from '../core/models/floating-widget.models';
import type { TerminalStatus } from '../core/models/workspace.models';
import { IconComponent } from '../shared/icon/icon';
import {
  agentIconName,
  buildTokenSparkline,
  clampMeterPercent,
  formatMoodHeadline,
  formatQuotaDiagnosticText,
  formatQuotaEntryLabel,
  formatQuotaRemaining,
  formatQuotaResetLabel,
  formatQuotaUsed,
  formatTokenBurnRate,
  formatTokenCount,
  hasQuotaUsedValue,
  noticeBadgeText,
  noticeHeadlineText,
  noticeIconName,
  resolveQuotaLevel,
  resolveSparklineTone,
  SPARKLINE_VIEWBOX_HEIGHT,
  SPARKLINE_VIEWBOX_WIDTH,
  terminalStatusLabel,
  terminalStatusPulse,
  terminalStatusTone,
  type RpmTier,
  type SparklineTone,
  type TokenSparklineGeometry,
} from './floating-widget-format';
import { TermexoHeliCanvasComponent, type HeliSatellite } from './termexo-heli-canvas';

export type FloatingDeckTab = 'active' | 'all' | 'notices';

/**
 * Expanded Obsidian Flight Deck for the desktop floating HUD.
 *
 * Defaults to the focused `active` tab with an adaptive two-zone split so live agents and their
 * corresponding provider quotas remain visible together without scrolling past idle terminals or
 * unrelated accounts. Dedicated `all` and `notices` tabs give one-click access to everything else.
 */
@Component({
  selector: 'app-floating-flight-deck',
  imports: [IconComponent, NgTemplateOutlet, TermexoHeliCanvasComponent, TranslatePipe],
  template: `
    <section class="flight-deck" [attr.data-mood]="snapshot().mood">
      <header class="deck-header" (pointerdown)="headerPointerDown.emit($event)">
        <div
          class="deck-drone"
          data-drone-interactive
          [title]="'floatingWidget.droneHint' | t"
          (pointerenter)="droneHoverChange.emit(true)"
          (pointerleave)="droneHoverChange.emit(false)"
          (pointerdown)="dronePointerDown.emit($event)"
          (wheel)="droneWheel.emit($event)"
          (dblclick)="openMain.emit($event)"
        >
          <app-termexo-heli-canvas
            [size]="66"
            [mood]="snapshot().mood"
            [activeCount]="snapshot().activeCount"
            [tokensPerSec]="snapshot().tokensPerSec"
            [satellites]="satellites()"
            [pointerTiltX]="tiltX()"
            [pointerTiltY]="tiltY()"
            [hovered]="droneHovered()"
            [pokeNonce]="pokeNonce()"
            [wheelImpulse]="wheelImpulse()"
            (liveRpm)="liveRpm.emit($event)"
          />
        </div>

        <div class="deck-summary">
          <div class="deck-title-row">
            <span class="brand-name">TERMEXO</span>
            <span class="rpm-chip" [class.parked]="currentRpm() === 0" [attr.data-tier]="rpmTier()">
              {{ 'floatingWidget.rpmLabel' | t: { rpm: currentRpm() } }}
            </span>

            <div class="deck-controls" data-no-drag>
              <button
                type="button"
                class="icon-btn"
                data-testid="floating-open-main"
                [title]="'floatingWidget.openApp' | t"
                [attr.aria-label]="'floatingWidget.openApp' | t"
                (click)="openMain.emit($event)"
              >
                <app-icon name="external" [size]="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="floating-collapse"
                [title]="'floatingWidget.collapse' | t"
                [attr.aria-label]="'floatingWidget.collapse' | t"
                (click)="collapse.emit($event)"
              >
                <app-icon name="chevron-down" [size]="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="floating-dock-expanded"
                [title]="'floatingWidget.dockEdge' | t"
                [attr.aria-label]="'floatingWidget.dockEdge' | t"
                (click)="dockToEdge.emit($event)"
              >
                <app-icon name="minimize" [size]="12" />
              </button>
              <button
                type="button"
                class="icon-btn close-btn"
                data-testid="floating-close-expanded"
                [title]="'floatingWidget.close' | t"
                [attr.aria-label]="'floatingWidget.close' | t"
                (click)="disable.emit($event)"
              >
                <app-icon name="x" [size]="13" />
              </button>
            </div>
          </div>

          <div class="deck-status-row">
            <span class="status-pill" [attr.data-mood]="snapshot().mood">
              <i class="status-dot"></i>
              <strong>{{ moodHeadline() }}</strong>
            </span>
            @if (snapshot().tokensPerSec >= 1) {
              <span class="burn-chip">{{ formatBurnRate(snapshot().tokensPerSec) }}</span>
            }
            <div class="deck-counters">
              @if (snapshot().tokenTelemetryAvailable && snapshot().totalTokens > 0) {
                <span class="tok-total">
                  <b>{{ formatTokens(snapshot().totalTokens) }}</b> {{ 'floatingWidget.tokShort' | t }}
                </span>
              } @else {
                <span><b>{{ snapshot().activeCount }}</b>/{{ snapshot().totalAgents }}</span>
              }
            </div>
          </div>
        </div>
      </header>

      <nav class="deck-tabs" role="tablist" data-no-drag>
        <button
          type="button"
          role="tab"
          class="deck-tab"
          data-testid="floating-tab-active"
          [class.is-active]="activeTab() === 'active'"
          [attr.aria-selected]="activeTab() === 'active'"
          (click)="selectTab('active')"
        >
          <span>{{ 'floatingWidget.tabActive' | t }}</span>
          <em class="tab-count" [class.has-live]="liveAgents().length > 0">
            {{ liveAgents().length }}
          </em>
        </button>

        <button
          type="button"
          role="tab"
          class="deck-tab"
          data-testid="floating-tab-all"
          [class.is-active]="activeTab() === 'all'"
          [attr.aria-selected]="activeTab() === 'all'"
          (click)="selectTab('all')"
        >
          <span>{{ 'floatingWidget.tabAll' | t }}</span>
          <em class="tab-count">{{ snapshot().totalAgents }}</em>
        </button>

        @if (snapshot().notices.length > 0 || activeTab() === 'notices') {
          <button
            type="button"
            role="tab"
            class="deck-tab notice-tab"
            data-testid="floating-tab-notices"
            [class.is-active]="activeTab() === 'notices'"
            [attr.data-tone]="topNoticeTone()"
            [attr.aria-selected]="activeTab() === 'notices'"
            (click)="selectTab('notices')"
          >
            <app-icon name="bell" [size]="11" />
            <span>{{ 'floatingWidget.tabNotices' | t }}</span>
            <em class="tab-count notice-pill" [attr.data-tone]="topNoticeTone()">
              {{ snapshot().notices.length }}
            </em>
          </button>
        }
      </nav>

      <div class="deck-body">
        @switch (activeTab()) {
          @case ('active') {
            <div
              class="active-split"
              [class.no-quotas]="activeQuotaView().groups.length === 0"
              [class.no-agents]="liveAgents().length === 0"
            >
              <section class="split-pane pane-agents" data-testid="floating-active-agents-pane">
                <div class="pane-head">
                  <div class="pane-head-left">
                    <span class="live-dot" [class.idle]="liveAgents().length === 0"></span>
                    <h3>{{ 'floatingWidget.activeAgentsTitle' | t }}</h3>
                    <span class="section-badge">{{ liveAgents().length }}</span>
                  </div>
                  @if (liveAgents().length > 0 && snapshot().totalAgents > liveAgents().length) {
                    <button
                      type="button"
                      class="inline-link-btn"
                      data-testid="floating-active-to-all-agents"
                      (click)="selectTab('all')"
                    >
                      {{ 'floatingWidget.viewAll' | t }} ({{ snapshot().totalAgents }})
                    </button>
                  }
                </div>

                @if (liveAgents().length === 0) {
                  <div class="compact-empty">
                    <span>{{ 'floatingWidget.activeAgentsEmpty' | t }}</span>
                    @if (snapshot().totalAgents > 0) {
                      <button
                        type="button"
                        class="compact-empty-btn"
                        data-testid="floating-active-to-all-agents"
                        (click)="selectTab('all')"
                      >
                        {{ 'floatingWidget.viewAll' | t }} ({{ snapshot().totalAgents }})
                      </button>
                    }
                  </div>
                } @else {
                  <div class="pane-scroll">
                    <div class="agent-list">
                      @for (agent of liveAgents(); track agent.terminalId) {
                        <ng-container
                          [ngTemplateOutlet]="agentRowTpl"
                          [ngTemplateOutletContext]="{
                            $implicit: agent,
                            interactive: true,
                            testId: 'floating-active-agent-row',
                          }"
                        />
                      }
                    </div>
                  </div>
                }
              </section>

              <div class="pane-divider"></div>

              <section class="split-pane pane-quotas" data-testid="floating-active-quotas-pane">
                <div class="pane-head">
                  <div class="pane-head-left">
                    <h3>
                      {{
                        (activeQuotaView().matchedToActive
                          ? 'floatingWidget.activeQuotaTitle'
                          : 'floatingWidget.quotaTitle') | t
                      }}
                    </h3>
                    <span class="section-badge">
                      @if (allQuotaGroups().length > activeQuotaView().groups.length) {
                        {{ activeQuotaView().groups.length }}/{{ allQuotaGroups().length }}
                      } @else {
                        {{ activeQuotaView().groups.length }}
                      }
                    </span>
                  </div>
                  <div class="pane-head-right">
                    @if (allQuotaGroups().length > activeQuotaView().groups.length) {
                      <button
                        type="button"
                        class="inline-link-btn"
                        data-testid="floating-active-to-all-quotas"
                        (click)="selectTab('all')"
                      >
                        {{ 'floatingWidget.viewAll' | t }}
                      </button>
                    }
                    <button
                      type="button"
                      class="refresh-btn"
                      [class.spinning]="refreshingQuota()"
                      [title]="'floatingWidget.refreshQuota' | t"
                      [attr.aria-label]="'floatingWidget.refreshQuota' | t"
                      (click)="refreshQuota.emit()"
                    >
                      <app-icon name="refresh" [size]="12" />
                    </button>
                  </div>
                </div>

                @if (activeQuotaView().groups.length === 0) {
                  <div class="compact-empty">
                    <span>
                      {{
                        (activeQuotaView().matchedToActive && allQuotaGroups().length > 0
                          ? 'floatingWidget.activeQuotaEmpty'
                          : 'floatingWidget.quotaEmpty') | t
                      }}
                    </span>
                    @if (allQuotaGroups().length > 0) {
                      <button
                        type="button"
                        class="compact-empty-btn"
                        (click)="selectTab('all')"
                      >
                        {{ 'floatingWidget.viewAll' | t }} ({{ allQuotaGroups().length }})
                      </button>
                    }
                  </div>
                } @else {
                  <div class="pane-scroll">
                    <div class="quota-group-list">
                      @for (group of activeQuotaView().groups; track group.profileId) {
                        <ng-container
                          [ngTemplateOutlet]="quotaGroupTpl"
                          [ngTemplateOutletContext]="{
                            $implicit: group,
                            interactive: true,
                            testId: 'floating-active-quota-group',
                          }"
                        />
                      }
                    </div>
                  </div>
                }
              </section>
            </div>
          }

          @case ('all') {
            <div class="deck-scroll" data-testid="floating-all-pane">
              <section class="deck-section">
                <div class="section-head">
                  <button
                    type="button"
                    class="section-toggle"
                    [attr.aria-expanded]="allAgentsOpen()"
                    (click)="allAgentsOpen.set(!allAgentsOpen())"
                  >
                    <app-icon
                      [name]="allAgentsOpen() ? 'chevron-down' : 'chevron-up'"
                      [size]="11"
                    />
                    <h3>{{ 'floatingWidget.allAgentsTitle' | t }}</h3>
                    <span class="section-badge">
                      {{ snapshot().activeCount }} / {{ snapshot().totalAgents }}
                    </span>
                  </button>
                </div>

                @if (allAgentsOpen()) {
                  @if (snapshot().agents.length === 0) {
                    <p class="empty-note">{{ 'floatingWidget.agentsEmpty' | t }}</p>
                  } @else {
                    <div class="agent-list">
                      @for (agent of snapshot().agents; track agent.terminalId) {
                        <ng-container
                          [ngTemplateOutlet]="agentRowTpl"
                          [ngTemplateOutletContext]="{
                            $implicit: agent,
                            interactive: false,
                            testId: 'floating-all-agent-row',
                          }"
                        />
                      }
                    </div>
                  }
                }
              </section>

              <section class="deck-section">
                <div class="section-head">
                  <button
                    type="button"
                    class="section-toggle"
                    [attr.aria-expanded]="allQuotasOpen()"
                    (click)="allQuotasOpen.set(!allQuotasOpen())"
                  >
                    <app-icon
                      [name]="allQuotasOpen() ? 'chevron-down' : 'chevron-up'"
                      [size]="11"
                    />
                    <h3>{{ 'floatingWidget.allQuotaTitle' | t }}</h3>
                    <span class="section-badge">{{ allQuotaGroups().length }}</span>
                  </button>
                  <button
                    type="button"
                    class="refresh-btn"
                    [class.spinning]="refreshingQuota()"
                    [title]="'floatingWidget.refreshQuota' | t"
                    [attr.aria-label]="'floatingWidget.refreshQuota' | t"
                    (click)="refreshQuota.emit()"
                  >
                    <app-icon name="refresh" [size]="12" />
                  </button>
                </div>

                @if (allQuotasOpen()) {
                  @if (allQuotaGroups().length === 0) {
                    <p class="empty-note">{{ 'floatingWidget.quotaEmpty' | t }}</p>
                  } @else {
                    <div class="quota-group-list">
                      @for (group of allQuotaGroups(); track group.profileId) {
                        <ng-container
                          [ngTemplateOutlet]="quotaGroupTpl"
                          [ngTemplateOutletContext]="{
                            $implicit: group,
                            interactive: false,
                            testId: 'floating-all-quota-group',
                          }"
                        />
                      }
                    </div>
                  }
                }
              </section>
            </div>
          }

          @case ('notices') {
            <div class="deck-scroll" data-testid="floating-notices-pane">
              <section class="deck-section">
                <div class="section-head">
                  <div class="pane-head-left">
                    <h3>{{ 'floatingWidget.noticesTitle' | t }}</h3>
                    <span class="section-badge notice-count">{{ snapshot().notices.length }}</span>
                  </div>
                  @if (snapshot().notices.length > 0) {
                    <button
                      type="button"
                      class="clear-all-btn"
                      data-testid="floating-notices-clear-all"
                      (click)="clearAllNotices.emit($event)"
                    >
                      {{ 'floatingWidget.noticesClearAll' | t }}
                    </button>
                  }
                </div>

                @if (snapshot().notices.length === 0) {
                  <p class="empty-note">{{ 'floatingWidget.noticesEmpty' | t }}</p>
                } @else {
                  <div class="notice-list">
                    @for (notice of snapshot().notices; track notice.id) {
                      <div class="notice-card" [attr.data-tone]="notice.tone">
                        <button
                          type="button"
                          class="notice-main"
                          [title]="noticeHeadline(notice)"
                          (click)="openNotice.emit({ notice, event: $event })"
                        >
                          <span class="notice-icon" [attr.data-tone]="notice.tone">
                            <app-icon [name]="noticeIcon(notice)" [size]="13" />
                          </span>
                          <span class="notice-body">
                            <span class="notice-title-line">
                              <span class="notice-tag" [attr.data-tone]="notice.tone">
                                {{ noticeBadgeLabel(notice) }}
                              </span>
                              <strong>{{ notice.title }}</strong>
                            </span>
                            @if (notice.detail || notice.workspaceName) {
                              <span class="notice-detail">
                                @if (
                                  notice.workspaceName &&
                                  notice.detail &&
                                  notice.detail !== notice.workspaceName
                                ) {
                                  {{ notice.workspaceName }} · {{ notice.detail }}
                                } @else {
                                  {{ notice.detail || notice.workspaceName }}
                                }
                              </span>
                            }
                          </span>
                          <span class="notice-jump-chip">{{ 'floatingWidget.noticeJump' | t }} ↗</span>
                        </button>
                        <button
                          type="button"
                          class="notice-dismiss"
                          [title]="'floatingWidget.noticeDismiss' | t"
                          [attr.aria-label]="'floatingWidget.noticeDismiss' | t"
                          (click)="dismissNotice.emit({ notice, event: $event })"
                        >
                          <app-icon name="x" [size]="11" />
                        </button>
                      </div>
                    }
                  </div>
                }
              </section>
            </div>
          }
        }
      </div>

      <ng-template #agentRowTpl let-agent let-interactive="interactive" let-testId="testId">
        <button
          type="button"
          class="agent-row"
          [attr.data-testid]="testId"
          [attr.data-tone]="statusTone(agent.status)"
          [class.is-linked]="interactive && isAgentHighlighted(agent)"
          [class.is-inactive]="!interactive && !isLive(agent.status)"
          [title]="'floatingWidget.jumpToTerminal' | t: { name: agent.name }"
          (pointerenter)="interactive && onAgentHover(agent)"
          (pointerleave)="interactive && clearHover()"
          (click)="jumpToAgent.emit(agent)"
        >
          <span class="agent-row-top">
            <span class="agent-icon-box">
              <app-icon [name]="agentIcon(agent.agentType)" [size]="13" />
            </span>
            <span class="agent-meta">
              <span class="agent-name-line">
                <strong>{{ agent.name }}</strong>
                <small class="ws-chip">{{ agent.workspaceName }}</small>
              </span>
              <span class="agent-sub">{{ agent.activityHint || agent.model }}</span>
            </span>
            <span class="agent-right">
              <span
                class="agent-status-chip"
                [attr.data-tone]="statusTone(agent.status)"
                [class.pulse]="statusPulse(agent.status)"
              >
                <i></i>
                {{ statusLabel(agent.status) }}
              </span>
              @if (agentPrimaryQuota(agent); as quota) {
                <span
                  class="agent-quota-pill"
                  [attr.data-level]="quotaLevel(quota.percent)"
                  [title]="agentQuotaTooltip(quota)"
                >
                  {{ formatCompactRemaining(quota) }}
                </span>
              }
            </span>
          </span>

          @if (agentSparkline(agent); as spark) {
            <span
              class="agent-spark-row"
              data-testid="floating-agent-sparkline"
              [attr.data-tone]="sparklineTone(agent, spark)"
              [title]="sparklineTooltip(agent, spark)"
            >
              <svg
                class="spark-svg"
                [attr.viewBox]="sparkViewBox"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path class="spark-area" [attr.d]="spark.areaPath" />
                <path class="spark-line" [attr.d]="spark.linePath" />
              </svg>
              <span class="spark-stats">
                @if (agent.totalTokens !== undefined) {
                  <b>{{ formatTokens(agent.totalTokens) }}</b>
                }
                @if ((agent.tokensPerSec ?? 0) >= 1) {
                  <span class="spark-rate is-live">
                    <i></i>
                    {{ formatBurnRate(agent.tokensPerSec!) }}
                  </span>
                } @else {
                  <span class="spark-rate">{{ formatBurnRate(0) }}</span>
                }
              </span>
            </span>
          }
        </button>
      </ng-template>

      <ng-template #quotaGroupTpl let-group let-interactive="interactive" let-testId="testId">
        @let groupState = quotaGroupState(group);
        <article
          class="quota-group-card"
          [attr.data-testid]="testId"
          [attr.data-quota-state]="groupState"
          [class.is-stale]="groupState === 'stale'"
          [class.is-unknown]="groupState === 'unknown'"
          [class.is-exhausted]="groupState === 'exhausted'"
          [class.is-linked]="interactive && isGroupHighlighted(group)"
          [class.is-active-provider]="!interactive && group.activeAgents.length > 0"
          (pointerenter)="interactive && onGroupHover(group)"
          (pointerleave)="interactive && clearHover()"
        >
          <div class="quota-group-head">
            <strong class="quota-provider-name">{{ group.profileName }}</strong>
            @if (groupState !== 'fresh') {
              <span class="quota-state-chip" [attr.data-state]="groupState">
                {{ ('quota.state.' + groupState) | t }}
              </span>
            }
            @if (group.activeAgents.length > 0) {
              <span class="bound-agents-chip" [title]="boundAgentsTooltip(group.activeAgents)">
                <i></i>
                {{ boundAgentsLabel(group.activeAgents) }}
              </span>
            }
          </div>

          @if (group.entries.length > 0 && groupState !== 'unknown') {
            <div class="quota-entries">
              @for (entry of group.entries; track entry.id) {
                <div class="quota-entry">
                  <div class="quota-entry-line">
                    <span class="quota-entry-label">
                      <span>{{ quotaLabel(entry.label) }}</span>
                      @if (resetLabel(entry.resetsAt); as reset) {
                        <small class="reset-inline">{{ reset }}</small>
                      }
                    </span>
                    <span class="quota-entry-values">
                      @if (hasUsed(entry)) {
                        <span class="val-used">
                          {{ 'floatingWidget.used' | t }} {{ formatUsed(entry) }}
                        </span>
                        <i class="val-sep">·</i>
                      }
                      <strong class="val-rem" [attr.data-level]="quotaEntryLevel(groupState, entry.percent)">
                        {{ 'floatingWidget.remaining' | t }} {{ formatRemaining(entry) }}
                      </strong>
                    </span>
                  </div>
                  @if (entry.percent !== undefined) {
                    <div class="plasma-track">
                      <div
                        class="plasma-fill"
                        [attr.data-level]="quotaEntryLevel(groupState, entry.percent)"
                        [style.width.%]="meterPercent(entry.percent)"
                      ></div>
                    </div>
                  }
                </div>
              }
            </div>
            @if (groupState === 'stale') {
              <p class="quota-stale-line">{{ quotaGroupStaleNotice(group) }}</p>
            }
          } @else {
            <p class="quota-diag">{{ quotaGroupUnknownReason(group) }}</p>
          }
        </article>
      </ng-template>
    </section>
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .flight-deck {
      position: relative;
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background:
        radial-gradient(ellipse 115% 42% at 16% -6%, color-mix(in srgb, var(--accent) 11%, transparent), transparent 68%),
        radial-gradient(ellipse 85% 36% at 92% 104%, rgba(92, 154, 218, 0.08), transparent 66%),
        linear-gradient(180deg, var(--surface-raised) 0%, var(--surface-1) 46%, var(--surface-inset) 100%);
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.55),
        inset 0 1px 0 rgba(255, 255, 255, 0.11),
        0 6px 12px -2px rgba(4, 10, 14, 0.34),
        0 2px 5px rgba(4, 10, 14, 0.22);
    }

    .flight-deck::before {
      content: '';
      position: absolute;
      inset: 0 24px auto 24px;
      height: 1px;
      background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 36%, transparent), transparent);
      pointer-events: none;
      z-index: 4;
    }

    .flight-deck[data-mood='idle'] {
      background:
        radial-gradient(ellipse 110% 40% at 16% -6%, color-mix(in srgb, var(--accent) 8%, transparent), transparent 68%),
        linear-gradient(180deg, var(--surface-raised) 0%, var(--surface-1) 48%, var(--surface-inset) 100%);
    }

    .flight-deck[data-mood='idle']::before {
      background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--text-secondary) 22%, transparent), transparent);
    }

    .flight-deck[data-mood='active'] { border-color: color-mix(in srgb, var(--accent) 24%, transparent); }

    .flight-deck[data-mood='attention'] {
      border-color: rgba(247, 188, 66, 0.3);
      background:
        radial-gradient(ellipse 115% 42% at 16% -6%, rgba(247, 188, 66, 0.12), transparent 68%),
        linear-gradient(180deg, var(--surface-raised) 0%, var(--surface-1) 48%, var(--surface-inset) 100%);
    }

    .flight-deck[data-mood='attention']::before {
      background: linear-gradient(90deg, transparent, rgba(247, 188, 66, 0.45), transparent);
    }

    .flight-deck[data-mood='danger'] {
      border-color: rgba(244, 108, 96, 0.34);
      background:
        radial-gradient(ellipse 115% 42% at 16% -6%, rgba(244, 108, 96, 0.12), transparent 68%),
        linear-gradient(180deg, var(--surface-raised) 0%, var(--surface-1) 48%, var(--surface-inset) 100%);
    }

    .flight-deck[data-mood='danger']::before {
      background: linear-gradient(90deg, transparent, rgba(244, 108, 96, 0.48), transparent);
    }

    /* ── Header ──────────────────────────────────────────────────────────── */
    .deck-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 11px 7px 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      cursor: grab;
      flex: none;
    }

    .deck-header:active { cursor: grabbing; }

    .deck-drone {
      width: 66px;
      height: 66px;
      display: grid;
      place-items: center;
      flex: none;
      cursor: pointer;
      filter: drop-shadow(0 3px 6px rgba(4, 10, 12, 0.34));
    }

    .deck-summary {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .deck-title-row,
    .deck-status-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .brand-name {
      font-size: var(--ui-text-10-5);
      font-weight: 700;
      letter-spacing: 0.14em;
      color: var(--accent);
    }

    .rpm-chip,
    .burn-chip {
      padding: 1.5px 6px;
      border-radius: 999px;
      font: 600 var(--ui-text-9-5)/1.25 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex: none;
    }

    .rpm-chip {
      border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
      background: color-mix(in srgb, var(--accent) 10%, transparent);
      color: var(--accent);
    }

    .rpm-chip.parked {
      border-color: rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.05);
      color: var(--text-muted);
    }

    .rpm-chip[data-tier='cool'] {
      border-color: rgba(104, 206, 248, 0.34);
      background: rgba(84, 184, 242, 0.14);
      color: #8adfff;
    }

    .rpm-chip[data-tier='turbo'] {
      border-color: rgba(255, 192, 56, 0.44);
      background: rgba(255, 170, 44, 0.16);
      color: #ffd166;
    }

    .rpm-chip[data-tier='fire'] {
      border-color: rgba(244, 122, 68, 0.46);
      background: rgba(244, 128, 66, 0.18);
      color: #f8c996;
    }

    .burn-chip {
      border: 1px solid rgba(62, 216, 224, 0.34);
      background: rgba(62, 216, 224, 0.14);
      color: #79f2f0;
    }

    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: var(--ui-text-11-5);
      color: var(--text);
    }

    .status-pill strong {
      font-weight: 650;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .status-dot {
      width: 7px;
      height: 7px;
      flex: none;
      border-radius: 50%;
      background: #6f9487;
    }

    .status-pill[data-mood='active'] .status-dot {
      background: #3aecae;
      box-shadow: 0 0 8px rgba(58, 236, 174, 0.9);
      animation: dot-pulse 1.5s ease-in-out infinite;
    }

    .status-pill[data-mood='attention'] .status-dot {
      background: #f7bc42;
      box-shadow: 0 0 10px rgba(247, 188, 66, 0.95);
      animation: dot-pulse 0.95s ease-in-out infinite;
    }

    .status-pill[data-mood='danger'] .status-dot {
      background: #f46c60;
      box-shadow: 0 0 10px rgba(244, 108, 96, 0.95);
      animation: dot-pulse 1.1s ease-in-out infinite;
    }

    .deck-counters {
      margin-left: auto;
      font-size: var(--ui-text-10-5);
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .deck-counters b { color: var(--text); font-weight: 700; }
    .deck-counters .tok-total b { color: var(--accent); }

    .deck-controls {
      display: flex;
      align-items: center;
      gap: 3px;
      flex: none;
      margin-left: auto;
    }

    .icon-btn,
    .refresh-btn {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.04);
      color: var(--text-secondary);
      cursor: pointer;
      transition: background 0.16s, color 0.16s, border-color 0.16s;
    }

    .icon-btn:hover,
    .refresh-btn:hover {
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      border-color: color-mix(in srgb, var(--accent) 35%, transparent);
      color: #ffffff;
    }

    .icon-btn.close-btn:hover {
      background: rgba(244, 108, 96, 0.22);
      border-color: rgba(244, 108, 96, 0.45);
      color: #ffd5d0;
    }

    .refresh-btn.spinning { animation: spin 0.7s linear infinite; }

    /* ── Tabs ────────────────────────────────────────────────────────────── */
    .deck-tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 5px 11px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      background: rgba(255, 255, 255, 0.018);
      flex: none;
    }

    .deck-tab {
      flex: 1 1 0;
      min-width: 0;
      height: 26px;
      padding: 0 8px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-muted);
      font-size: var(--ui-text-11);
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
      white-space: nowrap;
    }

    .deck-tab:hover {
      background: rgba(255, 255, 255, 0.05);
      color: var(--text);
    }

    .deck-tab.is-active {
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      border-color: color-mix(in srgb, var(--accent) 34%, transparent);
      color: var(--text);
    }

    .deck-tab.notice-tab.is-active[data-tone='attention'] {
      background: rgba(247, 188, 66, 0.16);
      border-color: rgba(247, 188, 66, 0.42);
      color: #ffe39e;
    }

    .deck-tab.notice-tab.is-active[data-tone='danger'] {
      background: rgba(244, 108, 96, 0.16);
      border-color: rgba(244, 108, 96, 0.44);
      color: #ffb8b1;
    }

    .tab-count {
      font: 700 var(--ui-text-9-5)/1.3 var(--font-code, ui-monospace, monospace);
      font-style: normal;
      padding: 0.5px 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }

    .deck-tab.is-active .tab-count {
      background: color-mix(in srgb, var(--accent) 24%, transparent);
      color: var(--accent);
    }

    .tab-count.has-live {
      background: rgba(58, 236, 174, 0.18);
      color: #79f2c8;
    }

    .tab-count.notice-pill[data-tone='attention'],
    .deck-tab.notice-tab.is-active .tab-count.notice-pill[data-tone='attention'] {
      background: rgba(247, 188, 66, 0.24);
      color: #ffd166;
    }

    .tab-count.notice-pill[data-tone='danger'],
    .deck-tab.notice-tab.is-active .tab-count.notice-pill[data-tone='danger'] {
      background: rgba(244, 108, 96, 0.26);
      color: #ff9a91;
    }

    /* ── Body & Split Layout ─────────────────────────────────────────────── */
    .deck-body {
      position: relative;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .active-split {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .split-pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      padding: 7px 11px 6px 12px;
      gap: 5px;
    }

    .pane-agents {
      flex: 0 1 auto;
      max-height: 57%;
    }

    .active-split.no-quotas .pane-agents {
      flex: 1 1 auto;
      max-height: none;
    }

    .pane-quotas {
      flex: 1 1 0;
      min-height: 120px;
      padding-bottom: 12px;
    }

    .active-split.no-quotas .pane-quotas {
      flex: 0 0 auto;
      min-height: 0;
    }

    .pane-divider {
      height: 1px;
      flex: none;
      margin: 0 12px;
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.09), transparent);
    }

    .pane-head,
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex: none;
    }

    .pane-head-left,
    .pane-head-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .pane-head h3,
    .section-head h3 {
      margin: 0;
      font-size: var(--ui-text-10-5);
      font-weight: 700;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .live-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex: none;
      background: #3aecae;
      box-shadow: 0 0 7px rgba(58, 236, 174, 0.75);
    }

    .live-dot.idle {
      background: #617a71;
      box-shadow: none;
    }

    .section-badge {
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      color: var(--text-secondary);
      font: 600 var(--ui-text-9-5)/1.4 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
    }

    .section-badge.notice-count {
      background: rgba(247, 188, 66, 0.16);
      color: #ffd166;
    }

    .section-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
    }

    .section-toggle:hover h3 { color: var(--text); }

    .inline-link-btn,
    .compact-empty-btn,
    .clear-all-btn {
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.04);
      color: var(--accent);
      font-size: var(--ui-text-10);
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }

    .inline-link-btn:hover,
    .compact-empty-btn:hover,
    .clear-all-btn:hover {
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      border-color: color-mix(in srgb, var(--accent) 34%, transparent);
      color: #ffffff;
    }

    .pane-scroll,
    .deck-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: rgba(168, 198, 188, 0.2) transparent;
    }

    .pane-scroll { padding-right: 2px; }

    .deck-scroll {
      padding: 10px 11px 18px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .pane-scroll::-webkit-scrollbar,
    .deck-scroll::-webkit-scrollbar { width: 4px; }
    .pane-scroll::-webkit-scrollbar-thumb,
    .deck-scroll::-webkit-scrollbar-thumb {
      background: rgba(168, 198, 188, 0.2);
      border-radius: 999px;
    }

    .deck-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .compact-empty {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border: 1px dashed rgba(255, 255, 255, 0.1);
      border-radius: 10px;
      color: var(--text-muted);
      font-size: var(--ui-text-11);
    }

    .empty-note {
      margin: 0;
      padding: 11px;
      border: 1px dashed rgba(255, 255, 255, 0.1);
      border-radius: 11px;
      color: var(--text-muted);
      font-size: var(--ui-text-11);
      line-height: 1.45;
    }

    /* ── Agent Rows ──────────────────────────────────────────────────────── */
    .agent-list,
    .quota-group-list,
    .notice-list {
      display: flex;
      flex-direction: column;
      gap: 4.5px;
    }

    .agent-row {
      display: flex;
      flex-direction: column;
      gap: 3px;
      width: 100%;
      padding: 5px 8px 4px;
      border: 1px solid rgba(255, 255, 255, 0.075);
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.032);
      color: var(--text);
      text-align: start;
      cursor: pointer;
      transition: background 0.16s, border-color 0.16s, opacity 0.16s;
    }

    .agent-row-top {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-width: 0;
    }

    .agent-row.is-inactive { opacity: 0.72; }
    .agent-row.is-inactive:hover { opacity: 1; }

    .agent-row:hover,
    .agent-row.is-linked {
      background: color-mix(in srgb, var(--accent) 11%, transparent);
      border-color: color-mix(in srgb, var(--accent) 42%, transparent);
    }

    .agent-row[data-tone='attention'] {
      border-color: rgba(247, 188, 66, 0.34);
      background: rgba(247, 188, 66, 0.06);
    }

    .agent-row[data-tone='danger'] {
      border-color: rgba(244, 108, 96, 0.36);
      background: rgba(244, 108, 96, 0.07);
    }

    .agent-icon-box {
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      flex: none;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: rgba(255, 255, 255, 0.05);
      color: var(--accent);
    }

    .agent-meta {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1.5px;
    }

    .agent-name-line {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .agent-name-line strong {
      font-size: var(--ui-text-11-5);
      font-weight: 650;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ws-chip {
      padding: 1px 5px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.06);
      color: var(--text-muted);
      font-size: var(--ui-text-9);
      flex: none;
      max-width: 62px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .agent-sub {
      min-width: 0;
      font-size: var(--ui-text-10);
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-spark-row {
      display: flex;
      align-items: center;
      gap: 6px;
      width: 100%;
      box-sizing: border-box;
      padding: 1.5px 6px 1.5px 4px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.045);
      background: rgba(6, 12, 16, 0.42);
    }

    .spark-svg {
      flex: 1 1 auto;
      min-width: 0;
      height: 13px;
      display: block;
      overflow: visible;
    }

    .spark-line {
      fill: none;
      stroke: #46e5bd;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
      vector-effect: non-scaling-stroke;
    }

    .spark-area {
      fill: rgba(58, 236, 174, 0.16);
    }

    .agent-spark-row[data-tone='turbo'] .spark-line { stroke: #5de8f5; }
    .agent-spark-row[data-tone='turbo'] .spark-area { fill: rgba(62, 216, 224, 0.2); }
    .agent-spark-row[data-tone='attention'] .spark-line { stroke: #f7bc42; }
    .agent-spark-row[data-tone='attention'] .spark-area { fill: rgba(247, 188, 66, 0.16); }
    .agent-spark-row[data-tone='danger'] .spark-line { stroke: #f46c60; }
    .agent-spark-row[data-tone='danger'] .spark-area { fill: rgba(244, 108, 96, 0.16); }
    .agent-spark-row[data-tone='idle'] .spark-line {
      stroke: rgba(132, 166, 154, 0.45);
      stroke-dasharray: 2.5 2;
    }
    .agent-spark-row[data-tone='idle'] .spark-area { fill: rgba(132, 166, 154, 0.05); }

    .spark-stats {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex: none;
      font: 600 var(--ui-text-9)/1 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .spark-stats b { color: var(--text-secondary); font-weight: 700; }

    .spark-rate {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      color: var(--text-muted);
    }

    .spark-rate.is-live { color: #79f2f0; }

    .spark-rate.is-live i {
      width: 4px;
      height: 4px;
      border-radius: 50%;
      background: #46e5bd;
      box-shadow: 0 0 6px rgba(70, 229, 189, 0.85);
      animation: dot-pulse 1.2s ease-in-out infinite;
    }

    .agent-right {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 3px;
      flex: none;
    }

    .agent-status-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6.5px;
      border-radius: 999px;
      font-size: var(--ui-text-9-5);
      font-weight: 600;
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent);
      white-space: nowrap;
    }

    .agent-status-chip i {
      width: 4.5px;
      height: 4.5px;
      border-radius: 50%;
      background: currentColor;
    }

    .agent-status-chip[data-tone='attention'] { background: rgba(247, 188, 66, 0.18); color: #fbca58; }
    .agent-status-chip[data-tone='danger'] { background: rgba(244, 108, 96, 0.18); color: #ff8a80; }
    .agent-status-chip[data-tone='warning'] { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
    .agent-status-chip[data-tone='success'] { background: rgba(95, 195, 124, 0.16); color: #7ee09b; }
    .agent-status-chip[data-tone='neutral'] { background: rgba(255, 255, 255, 0.08); color: var(--text-secondary); }
    .agent-status-chip[data-tone='muted'] { background: rgba(148, 176, 196, 0.11); color: #8fa6b8; }
    .agent-status-chip.pulse i { animation: dot-pulse 1s ease-in-out infinite; }

    .agent-quota-pill {
      padding: 0.5px 5.5px;
      border-radius: 5px;
      background: rgba(94, 231, 183, 0.1);
      color: #6ee7b7;
      font: 600 var(--ui-text-9)/1.3 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .agent-quota-pill[data-level='warn'] { background: rgba(245, 158, 11, 0.16); color: #fbbf24; }
    .agent-quota-pill[data-level='critical'] { background: rgba(239, 68, 68, 0.18); color: #f87171; }

    /* ── Provider Quota Group Cards ──────────────────────────────────────── */
    .quota-group-card {
      padding: 7px 9px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.032);
      display: flex;
      flex-direction: column;
      gap: 5px;
      transition: border-color 0.16s, background 0.16s;
    }

    .quota-group-card.is-active-provider {
      border-color: color-mix(in srgb, var(--accent) 22%, transparent);
    }

    .quota-group-card.is-stale {
      border-style: dashed;
    }

    .quota-group-card.is-stale .quota-entries {
      opacity: 0.72;
    }

    .quota-group-card.is-exhausted {
      border-color: rgba(247, 188, 66, 0.42);
    }

    .quota-state-chip {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      color: var(--text-muted);
      background: rgba(255, 255, 255, 0.08);
    }

    .quota-state-chip[data-state='exhausted'] {
      color: var(--color-warning);
      background: rgba(247, 188, 66, 0.16);
    }

    .quota-stale-line {
      margin: 2px 0 0;
      font-size: 10.5px;
      color: var(--text-muted);
    }

    .val-rem[data-level='stale'] {
      color: var(--text-muted);
    }

    .plasma-fill[data-level='stale'] {
      background: var(--text-muted);
    }

    .quota-group-card.is-linked,
    .quota-group-card:hover {
      border-color: color-mix(in srgb, var(--accent) 44%, transparent);
      background: color-mix(in srgb, var(--accent) 7%, transparent);
    }

    .quota-group-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }

    .quota-provider-name {
      font-size: var(--ui-text-11-5);
      font-weight: 650;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .bound-agents-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
      max-width: 155px;
      padding: 1.5px 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--accent) 13%, transparent);
      color: var(--accent);
      font-size: var(--ui-text-9-5);
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .bound-agents-chip i {
      width: 4.5px;
      height: 4.5px;
      border-radius: 50%;
      flex: none;
      background: #3aecae;
    }

    .quota-entries {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .quota-entry {
      display: flex;
      flex-direction: column;
      gap: 3.5px;
    }

    .quota-entry-line {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 5px;
      font-size: var(--ui-text-9-5);
      line-height: 1.3;
      font-variant-numeric: tabular-nums;
    }

    .quota-entry-label {
      display: inline-flex;
      align-items: baseline;
      gap: 4px;
      min-width: 0;
      color: var(--text-secondary);
      overflow: hidden;
    }

    .quota-entry-label > span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .reset-inline {
      flex: none;
      padding: 0 4px;
      border-radius: 4px;
      background: rgba(104, 169, 232, 0.12);
      color: #8cc4f6;
      font-size: var(--ui-text-8-5);
      white-space: nowrap;
    }

    .quota-entry-values {
      display: inline-flex;
      align-items: baseline;
      gap: 4px;
      flex: none;
      white-space: nowrap;
    }

    .val-used { color: var(--text-muted); font-size: var(--ui-text-9-5); }
    .val-sep { font-style: normal; opacity: 0.45; }
    .val-rem { font-size: var(--ui-text-10-5); font-weight: 700; color: #5ee7b7; }
    .val-rem[data-level='warn'] { color: #fbbf24; }
    .val-rem[data-level='critical'] { color: #f87171; }

    .plasma-track {
      height: 4px;
      width: 100%;
      overflow: hidden;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.09);
    }

    .plasma-fill {
      height: 100%;
      border-radius: inherit;
      background: linear-gradient(90deg, #3ec691, #3ed0c8, #68a9e8);
      box-shadow: 0 0 8px rgba(62, 208, 200, 0.45);
      transition: width 0.5s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .plasma-fill[data-level='warn'] {
      background: linear-gradient(90deg, #f59e0b, #fbbf24);
      box-shadow: 0 0 8px rgba(245, 158, 11, 0.48);
    }

    .plasma-fill[data-level='critical'] {
      background: linear-gradient(90deg, #ef4444, #f97316);
      box-shadow: 0 0 8px rgba(239, 68, 68, 0.52);
    }

    .quota-diag {
      margin: 0;
      font-size: var(--ui-text-10);
      line-height: 1.4;
      color: var(--text-muted);
    }

    /* ── Notifications Feed ──────────────────────────────────────────────── */
    .notice-card {
      display: flex;
      align-items: stretch;
      border-radius: 11px;
      border: 1px solid color-mix(in srgb, var(--accent) 24%, transparent);
      background: color-mix(in srgb, var(--accent) 6%, transparent);
      overflow: hidden;
    }

    .notice-card[data-tone='attention'] {
      border-color: rgba(247, 188, 66, 0.42);
      background: rgba(247, 188, 66, 0.09);
    }

    .notice-card[data-tone='danger'] {
      border-color: rgba(244, 108, 96, 0.44);
      background: rgba(244, 108, 96, 0.09);
    }

    .notice-card[data-tone='info'] {
      border-color: rgba(104, 169, 232, 0.34);
      background: rgba(104, 169, 232, 0.08);
    }

    .notice-main {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 6px 7px 9px;
      border: 0;
      background: transparent;
      color: var(--text);
      text-align: start;
      cursor: pointer;
    }

    .notice-icon {
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      flex: none;
      border-radius: 8px;
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      color: var(--accent);
    }

    .notice-icon[data-tone='attention'] { background: rgba(247, 188, 66, 0.22); color: #ffd166; }
    .notice-icon[data-tone='danger'] { background: rgba(244, 108, 96, 0.22); color: #ff948a; }
    .notice-icon[data-tone='info'] { background: rgba(104, 169, 232, 0.2); color: #8cc4f6; }

    .notice-body {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .notice-title-line {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .notice-tag {
      flex: none;
      padding: 1px 5px;
      border-radius: 5px;
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      color: var(--accent);
      font-size: var(--ui-text-9-5);
      font-weight: 700;
    }

    .notice-tag[data-tone='attention'] { background: rgba(247, 188, 66, 0.22); color: #ffd166; }
    .notice-tag[data-tone='danger'] { background: rgba(244, 108, 96, 0.24); color: #ff9a91; }
    .notice-tag[data-tone='info'] { background: rgba(104, 169, 232, 0.22); color: #8cc4f6; }

    .notice-title-line strong {
      font-size: var(--ui-text-11-5);
      font-weight: 650;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .notice-detail {
      font-size: var(--ui-text-10);
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .notice-jump-chip {
      flex: none;
      padding: 2px 6px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.07);
      color: var(--accent);
      font-size: var(--ui-text-9-5);
      font-weight: 650;
      white-space: nowrap;
    }

    .notice-main:hover .notice-jump-chip {
      background: color-mix(in srgb, var(--accent) 24%, transparent);
      color: #ffffff;
    }

    .notice-dismiss {
      display: grid;
      place-items: center;
      width: 24px;
      flex: none;
      border: 0;
      border-left: 1px solid rgba(255, 255, 255, 0.06);
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
    }

    .notice-dismiss:hover { background: rgba(244, 108, 96, 0.18); color: #ffd0cb; }

    @keyframes dot-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.8); }
    }

    @keyframes spin {
      to { transform: rotate(360deg); }
    }
  `,
})
export class FloatingFlightDeckComponent {
  private readonly i18n = inject(I18nService);

  readonly snapshot = input.required<FloatingWidgetSnapshot>();
  readonly now = input.required<number>();
  readonly satellites = input<readonly HeliSatellite[]>([]);
  readonly tiltX = input(0);
  readonly tiltY = input(0);
  readonly droneHovered = input(false);
  readonly pokeNonce = input(0);
  readonly wheelImpulse = input<{ nonce: number; delta: number }>({ nonce: 0, delta: 0 });
  readonly currentRpm = input(0);
  readonly rpmTier = input<RpmTier>('parked');
  readonly refreshingQuota = input(false);
  readonly initialTab = input<FloatingDeckTab>('active');

  readonly headerPointerDown = output<PointerEvent>();
  readonly droneHoverChange = output<boolean>();
  readonly dronePointerDown = output<PointerEvent>();
  readonly droneWheel = output<WheelEvent>();
  readonly liveRpm = output<number>();
  readonly openMain = output<Event | undefined>();
  readonly collapse = output<Event>();
  readonly dockToEdge = output<Event>();
  readonly disable = output<Event>();
  readonly jumpToAgent = output<FloatingAgentItem>();
  readonly openNotice = output<{ notice: FloatingNoticeItem; event: Event }>();
  readonly dismissNotice = output<{ notice: FloatingNoticeItem; event: Event }>();
  readonly clearAllNotices = output<Event>();
  readonly refreshQuota = output<void>();

  protected readonly activeTab = signal<FloatingDeckTab>('active');
  protected readonly allAgentsOpen = signal(true);
  protected readonly allQuotasOpen = signal(true);
  protected readonly sparkViewBox = `0 0 ${SPARKLINE_VIEWBOX_WIDTH} ${SPARKLINE_VIEWBOX_HEIGHT}`;
  private readonly hoveredProfileIds = signal<ReadonlySet<string>>(new Set());

  protected readonly liveAgents = computed(() => activeFloatingAgents(this.snapshot()));
  protected readonly allQuotaGroups = computed(() => groupFloatingQuotas(this.snapshot()));
  protected readonly quotaGroupsById = computed(
    () => new Map(this.allQuotaGroups().map((group) => [group.profileId, group])),
  );
  protected readonly activeQuotaView = computed(() =>
    activeFloatingQuotaGroups(this.snapshot(), this.allQuotaGroups()),
  );
  protected readonly moodHeadline = computed(() => formatMoodHeadline(this.snapshot(), this.i18n));
  protected readonly topNoticeTone = computed(() => {
    const notices = this.snapshot().notices;
    if (notices.some((notice) => notice.tone === 'danger')) return 'danger';
    if (notices.some((notice) => notice.tone === 'attention')) return 'attention';
    return 'success';
  });

  constructor() {
    effect(() => {
      const preferred = this.initialTab();
      const hasNotices = untracked(() => this.snapshot().notices.length > 0);
      this.activeTab.set(preferred === 'notices' && !hasNotices ? 'active' : preferred);
    });

    // Return to the Active tab automatically when the last notice is cleared.
    effect(() => {
      if (this.snapshot().notices.length === 0 && untracked(() => this.activeTab() === 'notices')) {
        this.activeTab.set('active');
      }
    });
  }

  protected selectTab(tab: FloatingDeckTab): void {
    this.clearHover();
    this.activeTab.set(tab);
  }

  protected onAgentHover(agent: FloatingAgentItem): void {
    this.hoveredProfileIds.set(new Set(agent.quotaProfileIds ?? []));
  }

  protected onGroupHover(group: FloatingQuotaGroup): void {
    this.hoveredProfileIds.set(new Set([group.profileId]));
  }

  protected clearHover(): void {
    if (this.hoveredProfileIds().size > 0) {
      this.hoveredProfileIds.set(new Set());
    }
  }

  protected isAgentHighlighted(agent: FloatingAgentItem): boolean {
    const highlighted = this.hoveredProfileIds();
    if (highlighted.size === 0 || !agent.quotaProfileIds?.length) return false;
    return agent.quotaProfileIds.some((id) => highlighted.has(id));
  }

  protected isGroupHighlighted(group: FloatingQuotaGroup): boolean {
    return this.hoveredProfileIds().has(group.profileId);
  }

  protected isLive(status: TerminalStatus): boolean {
    return isLiveAgentStatus(status);
  }

  protected agentPrimaryQuota(agent: FloatingAgentItem): FloatingQuotaItem | null {
    return primaryQuotaForAgent(agent, this.quotaGroupsById());
  }

  protected agentSparkline(agent: FloatingAgentItem): TokenSparklineGeometry | null {
    return buildTokenSparkline(agent.tokenHistory, agent.tokensPerSec ?? 0);
  }

  protected sparklineTone(agent: FloatingAgentItem, spark: TokenSparklineGeometry): SparklineTone {
    return resolveSparklineTone(agent, spark);
  }

  protected sparklineTooltip(agent: FloatingAgentItem, spark: TokenSparklineGeometry): string {
    return this.i18n.t('floatingWidget.tokenCurveTooltip', {
      peak: formatTokenBurnRate(spark.peak, this.i18n),
      total: `${formatTokenCount(agent.totalTokens ?? 0)} ${this.i18n.t('floatingWidget.tokShort')}`,
    });
  }

  protected formatCompactRemaining(quota: FloatingQuotaItem): string {
    return this.i18n.t('floatingWidget.remainingShort', {
      value: formatQuotaRemaining(quota, this.i18n.activeLanguage()),
    });
  }

  protected agentQuotaTooltip(quota: FloatingQuotaItem): string {
    return [
      quota.profileName,
      formatQuotaEntryLabel(quota.label, this.i18n),
      `${this.i18n.t('floatingWidget.remaining')} ${formatQuotaRemaining(quota, this.i18n.activeLanguage())}`,
    ].join(' · ');
  }

  protected boundAgentsLabel(agents: readonly FloatingAgentItem[]): string {
    if (agents.length === 0) return '';
    if (agents.length === 1) return agents[0].name;
    return `${agents[0].name} +${agents.length - 1}`;
  }

  protected boundAgentsTooltip(agents: readonly FloatingAgentItem[]): string {
    return agents.map((agent) => `${agent.name} (${agent.workspaceName})`).join(' · ');
  }

  protected agentIcon(type: FloatingAgentItem['agentType']): string {
    return agentIconName(type);
  }

  protected statusTone(status: TerminalStatus): string {
    return terminalStatusTone(status);
  }

  protected statusPulse(status: TerminalStatus): boolean {
    return terminalStatusPulse(status);
  }

  protected statusLabel(status: TerminalStatus): string {
    return terminalStatusLabel(status, this.i18n);
  }

  protected noticeIcon(notice: FloatingNoticeItem): string {
    return noticeIconName(notice);
  }

  protected noticeBadgeLabel(notice: FloatingNoticeItem): string {
    return noticeBadgeText(notice, this.i18n);
  }

  protected noticeHeadline(notice: FloatingNoticeItem): string {
    return noticeHeadlineText(notice, this.i18n);
  }

  protected quotaLabel(label: string): string {
    return formatQuotaEntryLabel(label, this.i18n);
  }

  protected quotaDiagnostic(diagnostic: string): string {
    return formatQuotaDiagnosticText(diagnostic, this.i18n);
  }

  protected meterPercent(percent?: number): number {
    return clampMeterPercent(percent);
  }

  protected quotaLevel(percent?: number): 'normal' | 'warn' | 'critical' {
    return resolveQuotaLevel(percent);
  }

  protected quotaGroupState(group: FloatingQuotaGroup): 'fresh' | 'stale' | 'exhausted' | 'unknown' {
    if (group.status) return group.status;
    return group.entries.length > 0 ? 'fresh' : 'unknown';
  }

  protected quotaEntryLevel(
    state: 'fresh' | 'stale' | 'exhausted' | 'unknown',
    percent?: number,
  ): 'normal' | 'warn' | 'critical' | 'stale' {
    if (state === 'stale') return 'stale';
    if (state === 'exhausted') return 'critical';
    return resolveQuotaLevel(percent);
  }

  protected quotaGroupStaleNotice(group: FloatingQuotaGroup): string {
    const time = this.i18n.formatTime(group.checkedAt);
    if (group.failure) {
      return this.i18n.t('quota.staleNotice', {
        time,
        reason: this.i18n.t(`quota.failure.${group.failure}`),
      });
    }
    return this.i18n.t('quota.staleNoticeSimple', { time });
  }

  protected quotaGroupUnknownReason(group: FloatingQuotaGroup): string {
    if (group.diagnostic) return this.quotaDiagnostic(group.diagnostic);
    if (group.failure) return this.i18n.t(`quota.failure.${group.failure}`);
    return this.i18n.t('quota.state.unknown');
  }

  protected hasUsed(quota: FloatingQuotaItem): boolean {
    return hasQuotaUsedValue(quota);
  }

  protected formatTokens(value: number): string {
    return formatTokenCount(value);
  }

  protected formatBurnRate(tps: number): string {
    return formatTokenBurnRate(tps, this.i18n);
  }

  protected formatUsed(quota: FloatingQuotaItem): string {
    return formatQuotaUsed(quota, this.i18n.activeLanguage());
  }

  protected formatRemaining(quota: FloatingQuotaItem): string {
    return formatQuotaRemaining(quota, this.i18n.activeLanguage());
  }

  protected resetLabel(timestamp?: number): string {
    return formatQuotaResetLabel(timestamp, this.now(), this.i18n);
  }
}
