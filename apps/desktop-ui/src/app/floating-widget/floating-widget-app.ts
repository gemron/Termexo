import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';

import '../core/i18n/floating-widget.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  createPreviewFloatingSnapshot,
  type FloatingAgentItem,
  type FloatingNoticeItem,
  type FloatingQuotaItem,
  type FloatingWidgetSnapshot,
} from '../core/models/floating-widget.models';
import { localizeQuotaLabel } from '../core/models/quota-label';
import { AGENT_ICONS, TERMINAL_STATUS_META, type TerminalStatus } from '../core/models/workspace.models';
import { invoke, listen, type UnlistenFn } from '../core/services/backend-bridge';
import { isTauriRuntime } from '../core/services/tauri-runtime';
import { IconComponent } from '../shared/icon/icon';
import { TermexoHeliCanvasComponent, type HeliSatellite } from './termexo-heli-canvas';

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
const DRAG_THRESHOLD_PX = 5;

/**
 * Dedicated standalone root rendered inside the transparent always-on-top Tauri floating window
 * (`index.html?window=floating-widget`). Supports a compact hovering 3D helicopter pod with live
 * agent status, real-time token consumption & burn rate, actionable notifications with one-click
 * jump, and an expandable Obsidian Flight Deck.
 */
@Component({
  selector: 'app-root',
  imports: [IconComponent, TermexoHeliCanvasComponent, TranslatePipe],
  template: `
    <div
      class="hud-viewport"
      [class.is-expanded]="expanded()"
      [attr.data-mood]="snapshot().mood"
      (pointermove)="onPointerMove($event)"
      (pointerleave)="onPointerLeave()"
    >
      @if (!expanded()) {
        <section
          class="compact-pod"
          [title]="'floatingWidget.dragHint' | t"
          (pointerdown)="onPodPointerDown($event)"
          (dblclick)="openMainApp()"
        >
          <div
            class="drone-stage"
            data-drone-interactive
            [title]="'floatingWidget.droneHint' | t"
            (pointerenter)="droneHovered.set(true)"
            (pointerleave)="droneHovered.set(false)"
            (pointerdown)="onDronePointerDown($event)"
            (wheel)="onDroneWheel($event)"
            (dblclick)="openMainApp($event)"
          >
            <app-termexo-heli-canvas
              [size]="98"
              [mood]="snapshot().mood"
              [activeCount]="snapshot().activeCount"
              [tokensPerSec]="snapshot().tokensPerSec"
              [satellites]="satellites()"
              [pointerTiltX]="tiltX()"
              [pointerTiltY]="tiltY()"
              [hovered]="droneHovered()"
              [pokeNonce]="pokeNonce()"
              [wheelImpulse]="wheelImpulse()"
              (liveRpm)="currentRpm.set($event)"
            />
          </div>

          <div class="compact-glass">
            <div class="compact-top">
              <span class="status-pill" [attr.data-mood]="snapshot().mood">
                <i class="status-dot"></i>
                <strong>{{ moodHeadline() }}</strong>
              </span>
              @if (snapshot().tokensPerSec >= 1) {
                <span class="burn-chip">{{ formatBurnRate(snapshot().tokensPerSec) }}</span>
              }
              <div class="compact-actions" data-no-drag>
                @if (snapshot().notices.length > 0) {
                  <button
                    type="button"
                    class="notice-badge-btn"
                    [attr.data-tone]="topNoticeTone()"
                    [title]="'floatingWidget.noticeOpenPanel' | t: { count: snapshot().notices.length }"
                    [attr.aria-label]="'floatingWidget.noticeOpenPanel' | t: { count: snapshot().notices.length }"
                    (click)="toggleExpanded($event)"
                  >
                    <app-icon name="bell" [size]="11" />
                    <span>{{ snapshot().notices.length }}</span>
                  </button>
                }
                <button
                  type="button"
                  class="icon-btn"
                  data-testid="floating-expand"
                  [title]="'floatingWidget.expand' | t"
                  [attr.aria-label]="'floatingWidget.expand' | t"
                  (click)="toggleExpanded($event)"
                >
                  <app-icon name="chevron-up" [size]="13" />
                </button>
                <button
                  type="button"
                  class="icon-btn close-btn"
                  data-testid="floating-close"
                  [title]="'floatingWidget.close' | t"
                  [attr.aria-label]="'floatingWidget.close' | t"
                  (click)="disableWidget($event)"
                >
                  <app-icon name="x" [size]="12" />
                </button>
              </div>
            </div>

            @if (activeTickerNotice(); as notice) {
              <button
                type="button"
                class="ticker-row ticker-notice"
                data-no-drag
                [attr.data-tone]="notice.tone"
                [title]="noticeHeadline(notice)"
                (click)="openNotice(notice, $event)"
              >
                <span class="ticker-dot" [attr.data-tone]="notice.tone"></span>
                <span class="ticker-name">{{ noticeBadgeLabel(notice) }}</span>
                <span class="ticker-state">{{ notice.title }}</span>
                <span class="ticker-jump">↗</span>
              </button>
            } @else {
              <div class="ticker-row" [attr.title]="tickerText()">
                @if (activeTickerAgent(); as agent) {
                  <span class="ticker-dot" [attr.data-tone]="statusTone(agent.status)"></span>
                  <span class="ticker-name">{{ agent.name }}</span>
                  <span class="ticker-state">{{ agent.activityHint || statusLabel(agent.status) }}</span>
                  @if (agent.totalTokens) {
                    <span class="ticker-tok">{{ formatTokens(agent.totalTokens) }}</span>
                  }
                } @else {
                  <span class="ticker-idle">{{ 'floatingWidget.standby' | t }}</span>
                }
              </div>
            }

            <div class="compact-quota">
              @if (activeTickerQuota(); as quota) {
                <div class="quota-mini-head">
                  <span class="quota-mini-label">
                    @if (snapshot().tokenTelemetryAvailable && snapshot().totalTokens > 0) {
                      {{ formatTokens(snapshot().totalTokens) }} {{ 'floatingWidget.tokShort' | t }}
                    } @else {
                      {{ quota.profileName }}
                    }
                  </span>
                  <span class="quota-mini-values">
                    <span>{{ 'floatingWidget.used' | t }} {{ formatUsed(quota) }}</span>
                    <i>·</i>
                    <strong>{{ 'floatingWidget.remaining' | t }} {{ formatRemaining(quota) }}</strong>
                  </span>
                </div>
                <div class="plasma-track">
                  <div
                    class="plasma-fill"
                    [attr.data-level]="quotaLevel(quota.percent)"
                    [style.width.%]="meterPercent(quota.percent)"
                  ></div>
                </div>
              } @else if (snapshot().tokenTelemetryAvailable && snapshot().totalTokens > 0) {
                <div class="quota-mini-head">
                  <span class="quota-mini-label">{{ 'floatingWidget.tokens' | t }}</span>
                  <span class="quota-mini-values">
                    <strong>{{ formatTokens(snapshot().totalTokens) }} {{ 'floatingWidget.tokShort' | t }}</strong>
                  </span>
                </div>
                <div class="plasma-track">
                  <div class="plasma-fill" [style.width.%]="tokenPulseWidth()"></div>
                </div>
              } @else {
                <div class="quota-mini-empty">{{ 'floatingWidget.noQuotaShort' | t }}</div>
              }
            </div>
          </div>
        </section>
      } @else {
        <section class="flight-deck">
          <header class="deck-header" (pointerdown)="onPodPointerDown($event)">
            <div
              class="deck-drone"
              data-drone-interactive
              [title]="'floatingWidget.droneHint' | t"
              (pointerenter)="droneHovered.set(true)"
              (pointerleave)="droneHovered.set(false)"
              (pointerdown)="onDronePointerDown($event)"
              (wheel)="onDroneWheel($event)"
              (dblclick)="openMainApp($event)"
            >
              <app-termexo-heli-canvas
                [size]="88"
                [mood]="snapshot().mood"
                [activeCount]="snapshot().activeCount"
                [tokensPerSec]="snapshot().tokensPerSec"
                [satellites]="satellites()"
                [pointerTiltX]="tiltX()"
                [pointerTiltY]="tiltY()"
                [hovered]="droneHovered()"
                [pokeNonce]="pokeNonce()"
                [wheelImpulse]="wheelImpulse()"
                (liveRpm)="currentRpm.set($event)"
              />
            </div>

            <div class="deck-summary">
              <div class="deck-title-row">
                <span class="brand-name">TERMEXO</span>
                <span class="rpm-chip" [class.parked]="currentRpm() === 0" [attr.data-tier]="rpmTier()">
                  {{ 'floatingWidget.rpmLabel' | t: { rpm: currentRpm() } }}
                </span>
              </div>
              <div class="deck-mood-line">
                <span class="status-pill" [attr.data-mood]="snapshot().mood">
                  <i class="status-dot"></i>
                  <strong>{{ moodHeadline() }}</strong>
                </span>
                @if (snapshot().tokensPerSec >= 1) {
                  <span class="burn-chip">{{ formatBurnRate(snapshot().tokensPerSec) }}</span>
                }
              </div>
              <div class="deck-counters">
                <span><b>{{ snapshot().activeCount }}</b> {{ 'status.running' | t }}</span>
                <span [class.warn]="snapshot().waitingCount > 0">
                  <b>{{ snapshot().waitingCount }}</b> {{ 'floatingWidget.waitingCount' | t: { count: '' } }}
                </span>
                @if (snapshot().tokenTelemetryAvailable && snapshot().totalTokens > 0) {
                  <span class="tok-total">
                    <b>{{ formatTokens(snapshot().totalTokens) }}</b> {{ 'floatingWidget.tokShort' | t }}
                  </span>
                } @else {
                  <span><b>{{ snapshot().totalAgents }}</b> Agent</span>
                }
              </div>
            </div>

            <div class="deck-controls" data-no-drag>
              <button
                type="button"
                class="icon-btn"
                data-testid="floating-open-main"
                [title]="'floatingWidget.openApp' | t"
                [attr.aria-label]="'floatingWidget.openApp' | t"
                (click)="openMainApp()"
              >
                <app-icon name="external" [size]="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                data-testid="floating-collapse"
                [title]="'floatingWidget.collapse' | t"
                [attr.aria-label]="'floatingWidget.collapse' | t"
                (click)="toggleExpanded($event)"
              >
                <app-icon name="chevron-down" [size]="13" />
              </button>
              <button
                type="button"
                class="icon-btn close-btn"
                data-testid="floating-close-expanded"
                [title]="'floatingWidget.close' | t"
                [attr.aria-label]="'floatingWidget.close' | t"
                (click)="disableWidget($event)"
              >
                <app-icon name="x" [size]="13" />
              </button>
            </div>
          </header>

          <div class="deck-body">
          <div class="deck-scroll">
            @if (snapshot().notices.length > 0) {
              <section class="deck-section notices-section">
                <div class="section-head">
                  <div class="section-head-left">
                    <h3>{{ 'floatingWidget.noticesTitle' | t }}</h3>
                    <span class="section-badge notice-count">{{ snapshot().notices.length }}</span>
                  </div>
                  <button
                    type="button"
                    class="clear-all-btn"
                    data-testid="floating-notices-clear-all"
                    (click)="clearAllNotices($event)"
                  >
                    {{ 'floatingWidget.noticesClearAll' | t }}
                  </button>
                </div>

                <div class="notice-list">
                  @for (notice of snapshot().notices; track notice.id) {
                    <div class="notice-card" [attr.data-tone]="notice.tone">
                      <button
                        type="button"
                        class="notice-main"
                        [title]="noticeHeadline(notice)"
                        (click)="openNotice(notice, $event)"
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
                              @if (notice.workspaceName && notice.detail && notice.detail !== notice.workspaceName) {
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
                        (click)="dismissNotice(notice, $event)"
                      >
                        <app-icon name="x" [size]="11" />
                      </button>
                    </div>
                  }
                </div>
              </section>
            }

            <section class="deck-section">
              <div class="section-head">
                <h3>{{ 'floatingWidget.agentsTitle' | t }}</h3>
                <span class="section-badge">{{ snapshot().activeCount }} / {{ snapshot().totalAgents }}</span>
              </div>

              @if (snapshot().agents.length === 0) {
                <p class="empty-note">{{ 'floatingWidget.agentsEmpty' | t }}</p>
              } @else {
                <div class="agent-list">
                  @for (agent of snapshot().agents; track agent.terminalId) {
                    <button
                      type="button"
                      class="agent-row"
                      [attr.data-tone]="statusTone(agent.status)"
                      [title]="'floatingWidget.jumpToTerminal' | t: { name: agent.name }"
                      (click)="jumpToAgent(agent)"
                    >
                      <span class="agent-icon-box">
                        <app-icon [name]="agentIcon(agent.agentType)" [size]="14" />
                      </span>
                      <span class="agent-meta">
                        <span class="agent-name-line">
                          <strong>{{ agent.name }}</strong>
                          <small class="ws-chip">{{ agent.workspaceName }}</small>
                        </span>
                        <span class="agent-sub-line">
                          <span class="agent-sub">{{ agent.activityHint || agent.model }}</span>
                          @if (agent.totalTokens) {
                            <small class="tok-chip">
                              {{ formatTokens(agent.totalTokens) }}
                              @if ((agent.tokensPerSec ?? 0) >= 1) {
                                <em>· {{ formatBurnRate(agent.tokensPerSec!) }}</em>
                              }
                            </small>
                          }
                        </span>
                      </span>
                      <span
                        class="agent-status-chip"
                        [attr.data-tone]="statusTone(agent.status)"
                        [class.pulse]="statusPulse(agent.status)"
                      >
                        <i></i>
                        {{ statusLabel(agent.status) }}
                      </span>
                    </button>
                  }
                </div>
              }
            </section>

            <section class="deck-section">
              <div class="section-head">
                <h3>{{ 'floatingWidget.quotaTitle' | t }}</h3>
                <button
                  type="button"
                  class="refresh-btn"
                  [class.spinning]="refreshingQuota()"
                  [title]="'floatingWidget.refreshQuota' | t"
                  [attr.aria-label]="'floatingWidget.refreshQuota' | t"
                  (click)="refreshQuota()"
                >
                  <app-icon name="refresh" [size]="12" />
                </button>
              </div>

              @if (snapshot().quotas.length === 0) {
                <p class="empty-note">{{ 'floatingWidget.quotaEmpty' | t }}</p>
              } @else {
                <div class="quota-list">
                  @for (quota of snapshot().quotas; track quota.id) {
                    <article class="quota-card">
                      <div class="quota-card-top">
                        <div>
                          <strong>{{ quota.profileName }}</strong>
                          <small>{{ quotaLabel(quota.label) }}</small>
                        </div>
                        @if (resetLabel(quota.resetsAt); as reset) {
                          <span class="reset-chip">{{ reset }}</span>
                        }
                      </div>

                      <div class="quota-metrics">
                        <span class="metric-used">
                          <label>{{ 'floatingWidget.used' | t }}</label>
                          <b>{{ formatUsed(quota) }}</b>
                        </span>
                        <span class="metric-rem" [attr.data-level]="quotaLevel(quota.percent)">
                          <label>{{ 'floatingWidget.remaining' | t }}</label>
                          <b>{{ formatRemaining(quota) }}</b>
                        </span>
                      </div>

                      @if (quota.percent !== undefined) {
                        <div class="plasma-track">
                          <div
                            class="plasma-fill"
                            [attr.data-level]="quotaLevel(quota.percent)"
                            [style.width.%]="meterPercent(quota.percent)"
                          ></div>
                        </div>
                      }
                    </article>
                  }
                </div>
              }
            </section>
          </div>
          </div>
        </section>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      background: transparent;
      user-select: none;
      -webkit-user-select: none;
    }

    .hud-viewport {
      width: 100%;
      height: 100%;
      /* Generous transparent shadow buffer prevents OS window edges from clipping box-shadow on light wallpapers. */
      padding: 14px 16px 20px 16px;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      font-family: var(--font-ui, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
      color: #e6f2ec;
    }

    .hud-viewport.is-expanded {
      padding: 18px 20px 24px 20px;
      align-items: stretch;
      justify-content: stretch;
    }

    /* ── Compact Hovering Pod ─────────────────────────────────────────────── */
    .compact-pod {
      position: relative;
      display: flex;
      align-items: center;
      width: 100%;
      height: 100%;
      cursor: grab;
    }

    .compact-pod:active {
      cursor: grabbing;
    }

    .drone-stage {
      position: relative;
      z-index: 3;
      width: 98px;
      height: 98px;
      margin-right: -18px;
      display: grid;
      place-items: center;
      cursor: pointer;
      filter: drop-shadow(0 3px 6px rgba(4, 10, 12, 0.34));
    }

    .compact-glass {
      position: relative;
      z-index: 2;
      flex: 1;
      min-width: 0;
      height: 92px;
      padding: 9px 11px 10px 22px;
      border-radius: 18px;
      border: 1px solid rgba(255, 255, 255, 0.11);
      background:
        radial-gradient(ellipse 95% 110% at 6% 0%, rgba(62, 198, 145, 0.13), transparent 64%),
        linear-gradient(168deg, rgba(18, 25, 29, 0.975), rgba(11, 16, 20, 0.985));
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.52),
        inset 0 1px 0 rgba(255, 255, 255, 0.1),
        0 5px 10px -2px rgba(4, 10, 14, 0.32),
        0 2px 4px rgba(4, 10, 14, 0.2);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 4px;
    }

    [data-mood='active'] .compact-glass {
      border-color: rgba(88, 211, 170, 0.28);
    }

    [data-mood='idle'] .compact-glass {
      border-color: rgba(255, 255, 255, 0.11);
      background:
        radial-gradient(ellipse 90% 100% at 8% 0%, rgba(120, 178, 164, 0.08), transparent 60%),
        linear-gradient(168deg, rgba(18, 24, 28, 0.975), rgba(11, 16, 19, 0.985));
    }

    [data-mood='attention'] .compact-glass {
      border-color: rgba(247, 188, 66, 0.38);
      background:
        radial-gradient(ellipse 95% 110% at 6% 0%, rgba(247, 188, 66, 0.14), transparent 64%),
        linear-gradient(168deg, rgba(22, 20, 15, 0.975), rgba(12, 15, 18, 0.985));
    }

    [data-mood='danger'] .compact-glass {
      border-color: rgba(244, 108, 96, 0.42);
      background:
        radial-gradient(ellipse 95% 110% at 6% 0%, rgba(244, 108, 96, 0.14), transparent 64%),
        linear-gradient(168deg, rgba(24, 16, 17, 0.975), rgba(12, 15, 18, 0.985));
    }

    .compact-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
    }

    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: none;
      min-width: 0;
      font-size: 11.5px;
      letter-spacing: -0.01em;
      color: #f1fbf6;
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

    .burn-chip {
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid rgba(62, 216, 224, 0.34);
      background: rgba(62, 216, 224, 0.14);
      color: #79f2f0;
      font: 600 9.5px/1.2 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex: none;
    }

    .notice-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 22px;
      padding: 0 6px;
      border-radius: 7px;
      border: 1px solid rgba(88, 211, 170, 0.36);
      background: rgba(88, 211, 170, 0.14);
      color: #79ecc4;
      font: 700 10px/1 var(--font-code, ui-monospace, monospace);
      cursor: pointer;
      transition: transform 0.15s, background 0.16s;
    }

    .notice-badge-btn:hover {
      transform: scale(1.06);
      background: rgba(88, 211, 170, 0.24);
    }

    .notice-badge-btn[data-tone='attention'] {
      border-color: rgba(247, 188, 66, 0.52);
      background: rgba(247, 188, 66, 0.18);
      color: #ffd166;
    }

    .notice-badge-btn[data-tone='danger'] {
      border-color: rgba(244, 108, 96, 0.55);
      background: rgba(244, 108, 96, 0.2);
      color: #ff9a91;
    }

    .compact-actions,
    .deck-controls {
      display: flex;
      align-items: center;
      gap: 3px;
      flex: none;
      margin-left: auto;
    }

    .icon-btn {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.04);
      color: #9cb4aa;
      cursor: pointer;
      transition: background 0.16s, color 0.16s, border-color 0.16s;
    }

    .icon-btn:hover {
      background: rgba(88, 211, 170, 0.16);
      border-color: rgba(88, 211, 170, 0.35);
      color: #ffffff;
    }

    .icon-btn.close-btn:hover {
      background: rgba(244, 108, 96, 0.22);
      border-color: rgba(244, 108, 96, 0.45);
      color: #ffd5d0;
    }

    .ticker-row {
      display: flex;
      align-items: center;
      flex: none;
      gap: 5px;
      min-width: 0;
      width: 100%;
      height: 18px;
      padding: 0;
      border: 0;
      background: transparent;
      font-size: 11px;
      line-height: 18px;
      color: #b7ccc2;
      white-space: nowrap;
      overflow: hidden;
      text-align: start;
    }

    .ticker-notice {
      padding: 0 5px;
      margin-inline: -5px;
      width: calc(100% + 10px);
      border-radius: 6px;
      cursor: pointer;
      transition: background 0.16s;
    }

    .ticker-notice:hover {
      background: rgba(255, 255, 255, 0.08);
    }

    .ticker-notice[data-tone='attention'] .ticker-name {
      color: #ffd166;
    }

    .ticker-notice[data-tone='danger'] .ticker-name {
      color: #ff9a91;
    }

    .ticker-notice[data-tone='success'] .ticker-name {
      color: #7ee09b;
    }

    .ticker-jump {
      flex: none;
      color: #79e5c3;
      font-size: 10.5px;
      font-weight: 700;
    }

    .ticker-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      flex: none;
      background: #58d3aa;
    }

    .ticker-dot[data-tone='attention'] { background: #f7bc42; }
    .ticker-dot[data-tone='danger'] { background: #f46c60; }
    .ticker-dot[data-tone='warning'] { background: #f59e0b; }
    .ticker-dot[data-tone='info'] { background: #68a9e8; }
    .ticker-dot[data-tone='neutral'] { background: #7f948c; }

    .ticker-name {
      color: #eef8f3;
      font-weight: 600;
      flex: none;
    }

    .ticker-state,
    .ticker-idle {
      color: #92aca1;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
      flex: 1 1 auto;
    }

    .ticker-tok {
      flex: none;
      color: #7ee5c4;
      font: 600 9.5px/1 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
    }

    .compact-quota {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .quota-mini-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 10px;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .quota-mini-label {
      color: #829f94;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1 1 auto;
    }

    .quota-mini-values {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 4px;
      color: #9cb4aa;
      white-space: nowrap;
    }

    .quota-mini-values span,
    .quota-mini-values strong {
      white-space: nowrap;
    }

    .quota-mini-values i {
      font-style: normal;
      opacity: 0.45;
    }

    .quota-mini-values strong {
      color: #62e3b4;
      font-weight: 650;
    }

    .quota-mini-empty {
      font-size: 10px;
      color: #70887f;
    }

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
      box-shadow: 0 0 10px rgba(62, 208, 200, 0.55);
      transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .plasma-fill[data-level='warn'] {
      background: linear-gradient(90deg, #f59e0b, #fbbf24);
      box-shadow: 0 0 10px rgba(245, 158, 11, 0.55);
    }

    .plasma-fill[data-level='critical'] {
      background: linear-gradient(90deg, #ef4444, #f97316);
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.6);
    }

    /* ── Expanded Obsidian Flight Deck ────────────────────────────────────── */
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
        radial-gradient(ellipse 115% 46% at 16% -6%, rgba(62, 198, 145, 0.11), transparent 68%),
        radial-gradient(ellipse 85% 36% at 92% 104%, rgba(92, 154, 218, 0.08), transparent 66%),
        linear-gradient(180deg, #121a1e 0%, #0e1418 46%, #0b1014 100%);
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
      background: linear-gradient(90deg, transparent, rgba(114, 232, 192, 0.36), transparent);
      pointer-events: none;
      z-index: 4;
    }

    [data-mood='idle'] .flight-deck {
      border-color: rgba(255, 255, 255, 0.1);
      background:
        radial-gradient(ellipse 110% 42% at 16% -6%, rgba(128, 184, 170, 0.08), transparent 68%),
        linear-gradient(180deg, #13191d 0%, #0e1417 48%, #0b1013 100%);
    }

    [data-mood='idle'] .flight-deck::before {
      background: linear-gradient(90deg, transparent, rgba(190, 220, 212, 0.22), transparent);
    }

    [data-mood='active'] .flight-deck {
      border-color: rgba(88, 211, 170, 0.24);
    }

    [data-mood='attention'] .flight-deck {
      border-color: rgba(247, 188, 66, 0.3);
      background:
        radial-gradient(ellipse 115% 44% at 16% -6%, rgba(247, 188, 66, 0.12), transparent 68%),
        linear-gradient(180deg, #181713 0%, #0f1316 48%, #0b1014 100%);
    }

    [data-mood='attention'] .flight-deck::before {
      background: linear-gradient(90deg, transparent, rgba(247, 188, 66, 0.45), transparent);
    }

    [data-mood='danger'] .flight-deck {
      border-color: rgba(244, 108, 96, 0.34);
      background:
        radial-gradient(ellipse 115% 44% at 16% -6%, rgba(244, 108, 96, 0.12), transparent 68%),
        linear-gradient(180deg, #191314 0%, #0f1316 48%, #0b1014 100%);
    }

    [data-mood='danger'] .flight-deck::before {
      background: linear-gradient(90deg, transparent, rgba(244, 108, 96, 0.48), transparent);
    }

    .deck-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px 10px 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      cursor: grab;
      flex: none;
    }

    .deck-header:active {
      cursor: grabbing;
    }

    .deck-drone {
      width: 88px;
      height: 88px;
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

    .deck-title-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
    }

    .brand-name {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.14em;
      color: #58d3aa;
    }

    .rpm-chip {
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid rgba(88, 211, 170, 0.25);
      background: rgba(88, 211, 170, 0.1);
      color: #8ee5c6;
      font: 600 9.5px/1.2 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
    }

    .rpm-chip.parked {
      border-color: rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.05);
      color: #8ea69c;
    }

    .rpm-chip[data-tier='cool'] {
      border-color: rgba(104, 206, 248, 0.34);
      background: rgba(84, 184, 242, 0.14);
      color: #8adfff;
    }

    .rpm-chip[data-tier='cruise'] {
      border-color: rgba(88, 211, 170, 0.3);
      background: rgba(88, 211, 170, 0.12);
      color: #8ee5c6;
    }

    .rpm-chip[data-tier='turbo'] {
      border-color: rgba(255, 192, 56, 0.44);
      background: rgba(255, 170, 44, 0.16);
      color: #ffd166;
    }

    .rpm-chip[data-tier='fire'] {
      border-color: rgba(244, 122, 68, 0.46);
      background: linear-gradient(135deg, rgba(244, 128, 66, 0.2), rgba(232, 82, 54, 0.16));
      color: #f8c996;
      box-shadow: 0 0 6px rgba(242, 108, 62, 0.2);
    }

    .deck-mood-line {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: nowrap;
      min-width: 0;
    }

    .deck-counters {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 10.5px;
      color: #8da69c;
      font-variant-numeric: tabular-nums;
    }

    .deck-counters b {
      color: #eef8f3;
      font-weight: 700;
    }

    .deck-counters .warn,
    .deck-counters .warn b {
      color: #f7bc42;
    }

    .deck-counters .tok-total b {
      color: #6ce8bc;
    }

    .deck-controls {
      align-self: flex-start;
      margin-top: 2px;
    }

    .deck-body {
      position: relative;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .deck-body::after {
      content: '';
      position: absolute;
      inset: auto 0 0 0;
      height: 30px;
      background: linear-gradient(
        to bottom,
        rgba(11, 16, 20, 0) 0%,
        rgba(11, 16, 20, 0.78) 62%,
        #0b1014 100%
      );
      pointer-events: none;
      z-index: 3;
    }

    .deck-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 12px 11px 28px 13px;
      display: flex;
      flex-direction: column;
      gap: 13px;
      scrollbar-width: thin;
      scrollbar-color: rgba(168, 198, 188, 0.2) transparent;
    }

    .deck-scroll::-webkit-scrollbar {
      width: 5px;
    }

    .deck-scroll::-webkit-scrollbar-track {
      background: transparent;
      margin: 8px 0 18px;
    }

    .deck-scroll::-webkit-scrollbar-thumb {
      background: rgba(168, 198, 188, 0.18);
      border-radius: 999px;
    }

    .deck-scroll::-webkit-scrollbar-thumb:hover {
      background: rgba(88, 211, 170, 0.42);
    }

    .deck-section {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .section-head-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .section-head h3 {
      margin: 0;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #7d998e;
    }

    .section-badge {
      padding: 1px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      color: #b7ccc2;
      font: 600 10px/1.4 var(--font-code, ui-monospace, monospace);
    }

    .section-badge.notice-count {
      background: rgba(247, 188, 66, 0.16);
      color: #ffd166;
    }

    .clear-all-btn {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.04);
      color: #96b0a5;
      font-size: 10px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
    }

    .clear-all-btn:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }

    /* ── Notifications Feed ───────────────────────────────────────────────── */
    .notice-list {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .notice-card {
      display: flex;
      align-items: stretch;
      border-radius: 11px;
      border: 1px solid rgba(88, 211, 170, 0.24);
      background: rgba(88, 211, 170, 0.06);
      overflow: hidden;
      transition: border-color 0.16s, background 0.16s;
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

    .notice-card:hover {
      border-color: rgba(88, 211, 170, 0.52);
    }

    .notice-card[data-tone='attention']:hover {
      border-color: rgba(247, 188, 66, 0.68);
    }

    .notice-card[data-tone='danger']:hover {
      border-color: rgba(244, 108, 96, 0.68);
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
      color: #eff9f4;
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
      background: rgba(88, 211, 170, 0.16);
      color: #6ce8bc;
    }

    .notice-icon[data-tone='attention'] {
      background: rgba(247, 188, 66, 0.22);
      color: #ffd166;
    }

    .notice-icon[data-tone='danger'] {
      background: rgba(244, 108, 96, 0.22);
      color: #ff948a;
    }

    .notice-icon[data-tone='info'] {
      background: rgba(104, 169, 232, 0.2);
      color: #8cc4f6;
    }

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
      background: rgba(88, 211, 170, 0.18);
      color: #7ee5c4;
      font-size: 9.5px;
      font-weight: 700;
    }

    .notice-tag[data-tone='attention'] {
      background: rgba(247, 188, 66, 0.22);
      color: #ffd166;
    }

    .notice-tag[data-tone='danger'] {
      background: rgba(244, 108, 96, 0.24);
      color: #ff9a91;
    }

    .notice-tag[data-tone='info'] {
      background: rgba(104, 169, 232, 0.22);
      color: #8cc4f6;
    }

    .notice-title-line strong {
      font-size: 11.5px;
      font-weight: 650;
      color: #f3fcf8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .notice-detail {
      font-size: 10px;
      color: #93afa4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .notice-jump-chip {
      flex: none;
      padding: 2px 6px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.07);
      color: #9de8ce;
      font-size: 9.5px;
      font-weight: 650;
      white-space: nowrap;
      transition: background 0.15s, color 0.15s;
    }

    .notice-main:hover .notice-jump-chip {
      background: rgba(88, 211, 170, 0.24);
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
      color: #7f9a8f;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
    }

    .notice-dismiss:hover {
      background: rgba(244, 108, 96, 0.18);
      color: #ffd0cb;
    }

    .refresh-btn {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.04);
      color: #9cb4aa;
      cursor: pointer;
      transition: background 0.16s, color 0.16s;
    }

    .refresh-btn:hover {
      background: rgba(88, 211, 170, 0.16);
      color: #ffffff;
    }

    .refresh-btn.spinning {
      animation: spin 0.7s linear infinite;
    }

    .empty-note {
      margin: 0;
      padding: 12px;
      border: 1px dashed rgba(255, 255, 255, 0.1);
      border-radius: 12px;
      color: #7a9288;
      font-size: 11.5px;
      line-height: 1.5;
    }

    .agent-list,
    .quota-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .agent-row {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      padding: 6px 9px;
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.032);
      color: #e6f2ec;
      text-align: start;
      cursor: pointer;
      transition: background 0.18s, border-color 0.18s, transform 0.18s;
    }

    .agent-row:hover {
      background: rgba(88, 211, 170, 0.1);
      border-color: rgba(88, 211, 170, 0.32);
      transform: translateY(-1px);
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
      width: 28px;
      height: 28px;
      flex: none;
      border-radius: 9px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: rgba(255, 255, 255, 0.05);
      color: #9be5ca;
    }

    .agent-meta {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .agent-name-line {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .agent-name-line strong {
      font-size: 12px;
      font-weight: 650;
      color: #f2fbf7;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ws-chip {
      padding: 1px 5px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.06);
      color: #8ea79d;
      font-size: 9.5px;
      flex: none;
      max-width: 64px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .tok-chip {
      padding: 1px 5px;
      border-radius: 5px;
      background: rgba(88, 211, 170, 0.1);
      color: #79e5c3;
      font: 600 9.5px/1.25 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      flex: none;
      white-space: nowrap;
    }

    .tok-chip em {
      font-style: normal;
      color: #79f2f0;
    }

    .agent-sub-line {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .agent-sub {
      flex: 1;
      min-width: 0;
      font-size: 10.5px;
      color: #849f94;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-status-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex: none;
      padding: 3px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: rgba(88, 211, 170, 0.14);
      color: #6ce8bc;
    }

    .agent-status-chip i {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: currentColor;
    }

    .agent-status-chip[data-tone='attention'] {
      background: rgba(247, 188, 66, 0.18);
      color: #fbca58;
    }

    .agent-status-chip[data-tone='danger'] {
      background: rgba(244, 108, 96, 0.18);
      color: #ff8a80;
    }

    .agent-status-chip[data-tone='success'] {
      background: rgba(95, 195, 124, 0.16);
      color: #7ee09b;
    }

    .agent-status-chip[data-tone='neutral'] {
      background: rgba(255, 255, 255, 0.08);
      color: #9cb2a8;
    }

    .agent-status-chip[data-tone='muted'] {
      background: rgba(148, 176, 196, 0.11);
      color: #8fa6b8;
    }

    .agent-status-chip.pulse i {
      animation: dot-pulse 1s ease-in-out infinite;
    }

    .quota-card {
      padding: 10px 11px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 13px;
      background: rgba(255, 255, 255, 0.032);
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .quota-card-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }

    .quota-card-top strong {
      display: block;
      font-size: 12px;
      font-weight: 650;
      color: #eff9f4;
    }

    .quota-card-top small {
      display: block;
      margin-top: 2px;
      font-size: 10px;
      color: #829d92;
    }

    .reset-chip {
      flex: none;
      padding: 2px 6px;
      border-radius: 6px;
      background: rgba(104, 169, 232, 0.12);
      color: #8cc4f6;
      font-size: 9.5px;
      font-variant-numeric: tabular-nums;
    }

    .quota-metrics {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      font-variant-numeric: tabular-nums;
    }

    .quota-metrics > span {
      display: inline-flex;
      align-items: baseline;
      gap: 5px;
    }

    .quota-metrics label {
      font-size: 10px;
      color: #7e978d;
    }

    .metric-used b {
      font-size: 12px;
      font-weight: 650;
      color: #d6e6df;
    }

    .metric-rem b {
      font-size: 12.5px;
      font-weight: 700;
      color: #5ee7b7;
    }

    .metric-rem[data-level='warn'] b {
      color: #fbbf24;
    }

    .metric-rem[data-level='critical'] b {
      color: #f87171;
    }

    @keyframes dot-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.8); }
    }

    @keyframes spin {
      to { transform: rotate(360deg); }
    }
  `,
})
export class FloatingWidgetApp {
  private readonly i18n = inject(I18nService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly expanded = signal(false);
  protected readonly snapshot = signal<FloatingWidgetSnapshot>(
    isTauriRuntime()
      ? {
          updatedAt: Date.now(),
          language: this.i18n.activeLanguage(),
          mood: 'idle',
          activeCount: 0,
          waitingCount: 0,
          failedCount: 0,
          totalAgents: 0,
          totalTokens: 0,
          tokensPerSec: 0,
          tokenTelemetryAvailable: false,
          agents: [],
          quotas: [],
          notices: [],
        }
      : createPreviewFloatingSnapshot(
          this.i18n.activeLanguage(),
          new URLSearchParams(window.location.search).get('idle') === '1',
        ),
  );
  protected readonly tickerIndex = signal(0);
  protected readonly now = signal(Date.now());
  protected readonly tiltX = signal(0);
  protected readonly tiltY = signal(0);
  protected readonly droneHovered = signal(false);
  protected readonly pokeNonce = signal(0);
  protected readonly wheelImpulse = signal<{ nonce: number; delta: number }>({ nonce: 0, delta: 0 });
  protected readonly currentRpm = signal(0);
  protected readonly rpmTier = computed<'parked' | 'cool' | 'cruise' | 'turbo' | 'fire'>(() => {
    const rpm = this.currentRpm();
    if (rpm === 0) return 'parked';
    if (rpm <= 1200) return 'cool';
    if (rpm <= 2050) return 'cruise';
    if (rpm <= 3050) return 'turbo';
    return 'fire';
  });
  protected readonly refreshingQuota = signal(false);

  protected readonly satellites = computed<readonly HeliSatellite[]>(() =>
    this.snapshot()
      .agents.filter((a) =>
        ['RUNNING', 'THINKING', 'WAITING_APPROVAL', 'WAITING_INPUT', 'FAILED', 'RATE_LIMITED'].includes(
          a.status,
        ),
      )
      .slice(0, 6)
      .map((a) => ({ status: a.status })),
  );

  protected readonly topNoticeTone = computed(() => {
    const notices = this.snapshot().notices;
    if (notices.some((n) => n.tone === 'danger')) return 'danger';
    if (notices.some((n) => n.tone === 'attention')) return 'attention';
    return 'success';
  });

  /**
   * Alternates between actionable notifications and active running agents in the compact ticker
   * so pending notifications are immediately clickable with one tap without hiding live activity.
   */
  protected readonly activeTickerNotice = computed<FloatingNoticeItem | null>(() => {
    const notices = this.snapshot().notices;
    if (!notices.length) return null;
    const hasActiveAgents = this.snapshot().activeCount > 0;
    // Always show notices when no agents are running; otherwise interleave every other beat.
    if (!hasActiveAgents || this.tickerIndex() % 2 === 0) {
      return notices[Math.floor(this.tickerIndex() / (hasActiveAgents ? 2 : 1)) % notices.length] ?? null;
    }
    return null;
  });

  protected readonly activeTickerAgent = computed<FloatingAgentItem | null>(() => {
    const all = this.snapshot().agents;
    const activeOnly = all.filter((a) =>
      ['RUNNING', 'THINKING', 'WAITING_APPROVAL', 'WAITING_INPUT', 'FAILED'].includes(a.status),
    );
    const pool = activeOnly.length > 0 ? activeOnly : all;
    if (!pool.length) return null;
    return pool[this.tickerIndex() % pool.length] ?? null;
  });

  protected readonly activeTickerQuota = computed<FloatingQuotaItem | null>(() => {
    const quotas = this.snapshot().quotas;
    if (!quotas.length) return null;
    return quotas[this.tickerIndex() % quotas.length] ?? null;
  });

  protected readonly tickerText = computed(() => {
    const agent = this.activeTickerAgent();
    if (!agent) return this.i18n.t('floatingWidget.standby');
    return `${agent.name} · ${agent.activityHint || this.statusLabel(agent.status)}`;
  });

  protected readonly moodHeadline = computed(() => {
    const snap = this.snapshot();
    if (snap.failedCount > 0) {
      return this.i18n.t('floatingWidget.failedCount', { count: snap.failedCount });
    }
    if (snap.waitingCount > 0) {
      return this.i18n.t('floatingWidget.waitingCount', { count: snap.waitingCount });
    }
    if (snap.activeCount > 0) {
      return this.i18n.t('floatingWidget.activeCount', { count: snap.activeCount });
    }
    return this.i18n.t('floatingWidget.standby');
  });

  protected readonly tokenPulseWidth = computed(() => {
    const tps = this.snapshot().tokensPerSec;
    if (tps <= 0) return 14;
    return Math.min(100, Math.max(18, Math.round(Math.log1p(tps / 8) * 32)));
  });

  constructor() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('expanded') === '1') {
      this.expanded.set(true);
    }
    if (!isTauriRuntime()) {
      const tier = params.get('tier');
      if (tier === 'cool') {
        this.snapshot.update((s) => ({
          ...s,
          mood: 'active',
          activeCount: 1,
          waitingCount: 0,
          tokensPerSec: 0,
        }));
      } else if (tier === 'cruise') {
        this.snapshot.update((s) => ({
          ...s,
          mood: 'active',
          activeCount: 2,
          waitingCount: 0,
          tokensPerSec: 12,
        }));
      } else if (tier === 'turbo') {
        this.snapshot.update((s) => ({
          ...s,
          mood: 'active',
          activeCount: 4,
          waitingCount: 0,
          tokensPerSec: 1200,
        }));
      } else if (tier === 'fire') {
        this.snapshot.update((s) => ({
          ...s,
          mood: 'active',
          activeCount: 6,
          waitingCount: 0,
          tokensPerSec: 6500,
        }));
      }
    }

    effect(() => {
      const lang = this.snapshot().language;
      if (lang && lang !== this.i18n.activeLanguage()) {
        this.i18n.setPreference(lang as Parameters<I18nService['setPreference']>[0]);
      }
    });

    const tickerTimer = window.setInterval(() => {
      this.tickerIndex.update((n) => n + 1);
      this.now.set(Date.now());
    }, 3400);

    let unlistenSnapshot: UnlistenFn | undefined;
    if (isTauriRuntime()) {
      void this.connectDesktopBridge().then((fn) => {
        unlistenSnapshot = fn;
      });
    }

    this.destroyRef.onDestroy(() => {
      window.clearInterval(tickerTimer);
      unlistenSnapshot?.();
    });
  }

  private async connectDesktopBridge(): Promise<UnlistenFn> {
    try {
      const cached = await invoke<FloatingWidgetSnapshot | null>('read_floating_widget_snapshot');
      if (cached) {
        this.snapshot.set({ ...cached, notices: cached.notices ?? [] });
      }
    } catch {
      // Initial snapshot may not exist yet during early boot; the event listener will populate it.
    }
    return listen<FloatingWidgetSnapshot>('floating-widget:snapshot', (event) => {
      if (event.payload) {
        this.snapshot.set({ ...event.payload, notices: event.payload.notices ?? [] });
      }
    });
  }

  protected onPointerMove(event: PointerEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    this.tiltX.set(Math.max(-1, Math.min(1, nx)));
    this.tiltY.set(Math.max(-1, Math.min(1, ny)));
  }

  protected onPointerLeave(): void {
    this.tiltX.set(0);
    this.tiltY.set(0);
    this.droneHovered.set(false);
  }

  protected onDroneWheel(event: WheelEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const prev = this.wheelImpulse();
    this.wheelImpulse.set({ nonce: prev.nonce + 1, delta: event.deltaY });
  }

  protected onDronePointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragged = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', cleanup);
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (dragged) return;
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= DRAG_THRESHOLD_PX) {
        dragged = true;
        cleanup();
        void this.beginNativeDrag();
      }
    };

    const onUp = () => {
      cleanup();
      if (!dragged) {
        this.pokeNonce.update((n) => n + 1);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', cleanup);
  }

  protected onPodPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag], [data-drone-interactive]')) return;
    void this.beginNativeDrag();
  }

  private async beginNativeDrag(): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch {
      // Ignore transient drag cancellation.
    }
  }

  protected async toggleExpanded(event: Event): Promise<void> {
    event.stopPropagation();
    const next = !this.expanded();
    this.expanded.set(next);
    if (isTauriRuntime()) {
      try {
        await invoke('resize_floating_widget', { expanded: next });
      } catch {
        // Keep UI consistent even if resize is rejected.
      }
    }
  }

  protected async disableWidget(event: Event): Promise<void> {
    event.stopPropagation();
    if (!isTauriRuntime()) return;
    try {
      await invoke('set_floating_widget_enabled', { enabled: false });
    } catch {
      // Ignore if already closing.
    }
  }

  protected async openMainApp(event?: Event): Promise<void> {
    event?.stopPropagation();
    if (!isTauriRuntime()) return;
    try {
      await invoke('focus_main_terminal', {
        workspaceId: null,
        terminalId: null,
        action: null,
        noticeId: null,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async jumpToAgent(agent: FloatingAgentItem): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke('focus_main_terminal', {
        workspaceId: agent.workspaceId,
        terminalId: agent.terminalId,
        action: null,
        noticeId: null,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async openNotice(notice: FloatingNoticeItem, event: Event): Promise<void> {
    event.stopPropagation();
    if (!isTauriRuntime()) {
      this.snapshot.update((s) => ({
        ...s,
        notices: s.notices.filter((n) => n.id !== notice.id),
      }));
      return;
    }
    try {
      await invoke('focus_main_terminal', {
        workspaceId: notice.workspaceId ?? null,
        terminalId: notice.terminalId ?? null,
        action: notice.action ?? null,
        noticeId: notice.kind === 'toast' ? notice.id : null,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async dismissNotice(notice: FloatingNoticeItem, event: Event): Promise<void> {
    event.stopPropagation();
    this.snapshot.update((s) => ({
      ...s,
      notices: s.notices.filter((n) => n.id !== notice.id),
    }));
    if (!isTauriRuntime()) return;
    try {
      await invoke('dismiss_floating_widget_notice', {
        noticeId: notice.id,
        terminalId: notice.terminalId ?? null,
        clearAll: false,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async clearAllNotices(event: Event): Promise<void> {
    event.stopPropagation();
    this.snapshot.update((s) => ({ ...s, notices: [] }));
    if (!isTauriRuntime()) return;
    try {
      await invoke('dismiss_floating_widget_notice', {
        noticeId: null,
        terminalId: null,
        clearAll: true,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async refreshQuota(): Promise<void> {
    this.refreshingQuota.set(true);
    window.setTimeout(() => this.refreshingQuota.set(false), 900);
    if (!isTauriRuntime()) return;
    try {
      await invoke('request_floating_widget_quota_refresh');
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected noticeIcon(notice: FloatingNoticeItem): string {
    if (notice.kind === 'update') return 'download';
    if (notice.tone === 'danger') return 'triangle-alert';
    if (notice.tone === 'attention') return 'bell';
    if (notice.tone === 'success') return 'check';
    return 'info';
  }

  protected noticeBadgeLabel(notice: FloatingNoticeItem): string {
    if (notice.terminalStatus) {
      return this.statusLabel(notice.terminalStatus);
    }
    if (notice.kind === 'update') return 'NEW';
    if (notice.tone === 'danger') return this.i18n.t('status.failed');
    if (notice.tone === 'attention') return this.i18n.t('floatingWidget.noticesTitle');
    return this.i18n.t('floatingWidget.noticesTitle');
  }

  protected noticeHeadline(notice: FloatingNoticeItem): string {
    const parts = [this.noticeBadgeLabel(notice), notice.title, notice.detail].filter(Boolean);
    return parts.join(' · ');
  }

  protected agentIcon(type: FloatingAgentItem['agentType']): string {
    return AGENT_ICONS[type] ?? 'terminal';
  }

  protected statusTone(status: TerminalStatus): string {
    if (status === 'STARTING') return 'muted';
    return TERMINAL_STATUS_META[status]?.tone ?? 'neutral';
  }

  protected statusPulse(status: TerminalStatus): boolean {
    return TERMINAL_STATUS_META[status]?.pulse ?? false;
  }

  protected statusLabel(status: TerminalStatus): string {
    return this.i18n.t(TERMINAL_STATUS_META[status]?.labelKey ?? 'status.idle');
  }

  protected quotaLabel(label: string): string {
    return localizeQuotaLabel(label, (key, params) => this.i18n.t(key, params));
  }

  protected meterPercent(percent?: number): number {
    if (percent === undefined || !Number.isFinite(percent)) return 0;
    return Math.min(100, Math.max(0, Math.round(percent)));
  }

  protected quotaLevel(percent?: number): 'normal' | 'warn' | 'critical' {
    if (percent === undefined) return 'normal';
    if (percent >= 90) return 'critical';
    if (percent >= 75) return 'warn';
    return 'normal';
  }

  protected formatTokens(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
    if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(2)}k`;
    return String(Math.round(value));
  }

  protected formatBurnRate(tps: number): string {
    const rate = tps >= 1000 ? `${(tps / 1000).toFixed(1)}k` : String(Math.round(tps));
    return this.i18n.t('floatingWidget.tokPerSec', { rate });
  }

  protected formatUsed(quota: FloatingQuotaItem): string {
    if (quota.unit === 'percent') {
      return quota.percent === undefined ? '—' : `${Math.round(quota.percent)}%`;
    }
    if (quota.used !== undefined) {
      return this.formatScalar(quota, quota.used);
    }
    if (quota.percent !== undefined) {
      return `${Math.round(quota.percent)}%`;
    }
    return '—';
  }

  protected formatRemaining(quota: FloatingQuotaItem): string {
    if (quota.unit === 'percent') {
      return quota.percent === undefined ? '—' : `${Math.max(0, Math.round(100 - quota.percent))}%`;
    }
    if (quota.remaining !== undefined) {
      return this.formatScalar(quota, quota.remaining);
    }
    if (quota.percent !== undefined) {
      return `${Math.max(0, Math.round(100 - quota.percent))}%`;
    }
    return '—';
  }

  private formatScalar(quota: FloatingQuotaItem, value: number): string {
    if (quota.unit === 'currency') {
      try {
        return new Intl.NumberFormat(this.i18n.activeLanguage(), {
          style: 'currency',
          currency: quota.currency ?? 'USD',
          maximumFractionDigits: 2,
        }).format(value);
      } catch {
        return `${value.toFixed(2)} ${quota.currency ?? ''}`.trim();
      }
    }
    return new Intl.NumberFormat(this.i18n.activeLanguage(), {
      notation: value >= 10_000 ? 'compact' : 'standard',
      maximumFractionDigits: 1,
    }).format(value);
  }

  protected resetLabel(timestamp?: number): string {
    if (!timestamp) return '';
    const remaining = timestamp - this.now();
    if (remaining <= 0) return this.i18n.t('quota.resetDue');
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
}
