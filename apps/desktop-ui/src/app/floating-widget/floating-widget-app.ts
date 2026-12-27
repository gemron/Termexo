import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

import '../core/i18n/floating-widget.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  activeFloatingAgents,
  activeFloatingQuotaGroups,
  createPreviewFloatingSnapshot,
  type FloatingAgentItem,
  type FloatingDisplayMode,
  type FloatingDockEdge,
  type FloatingNoticeItem,
  type FloatingQuotaItem,
  type FloatingWidgetModePayload,
  type FloatingWidgetSnapshot,
} from '../core/models/floating-widget.models';
import type { TerminalStatus } from '../core/models/workspace.models';
import { invoke, listen, type UnlistenFn } from '../core/services/backend-bridge';
import { isTauriRuntime } from '../core/services/tauri-runtime';
import { IconComponent } from '../shared/icon/icon';
import { FloatingFlightDeckComponent, type FloatingDeckTab } from './floating-flight-deck';
import {
  clampMeterPercent,
  computeRpmTier,
  formatMoodHeadline,
  formatQuotaRemaining,
  formatQuotaUsed,
  formatTokenBurnRate,
  formatTokenCount,
  noticeBadgeText,
  noticeHeadlineText,
  resolveQuotaLevel,
  terminalStatusLabel,
  terminalStatusTone,
} from './floating-widget-format';
import { TermexoHeliCanvasComponent, type HeliSatellite } from './termexo-heli-canvas';

const DRAG_THRESHOLD_PX = 5;
const TICKER_INTERVAL_MS = 3400;
const QUOTA_REFRESH_SPIN_MS = 900;
const MAX_SATELLITES = 6;

/**
 * Dedicated standalone root rendered inside the transparent always-on-top Tauri floating window
 * (`index.html?window=floating-widget`). Supports three display modes:
 * - `compact`: hovering 3D helicopter pod with live status, ticker, and mini quota bar
 * - `docked`: shrunk mini edge pill flush against the left/right screen edge (auto-snaps on edge drag)
 * - `expanded`: tabbed Obsidian Flight Deck (`FloatingFlightDeckComponent`)
 */
@Component({
  selector: 'app-root',
  imports: [FloatingFlightDeckComponent, IconComponent, TermexoHeliCanvasComponent, TranslatePipe],
  template: `
    <div
      class="hud-viewport"
      (window:blur)="releaseTickerHold()"
      [class.is-expanded]="expanded()"
      [class.is-docked]="docked()"
      [attr.data-edge]="docked() ? dockEdge() : null"
      [attr.data-mood]="snapshot().mood"
      (pointermove)="onPointerMove($event)"
      (pointerleave)="onPointerLeave()"
    >
      @if (docked()) {
        <section
          class="docked-pill"
          data-testid="floating-docked-pill"
          [attr.data-edge]="dockEdge()"
          [attr.data-mood]="snapshot().mood"
          [title]="dockedPillTooltip()"
          (pointerdown)="onDockedPointerDown($event)"
        >
          <span class="dock-bezel" aria-hidden="true"></span>

          <div
            class="dock-drone"
            (pointerenter)="droneHovered.set(true)"
            (pointerleave)="droneHovered.set(false)"
            (wheel)="onDroneWheel($event)"
          >
            <app-termexo-heli-canvas
              [size]="44"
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

          <span class="dock-badge" [attr.data-mood]="snapshot().mood">
            <i></i>
            <b>{{ dockedBadgeCount() }}</b>
          </span>

          <button
            type="button"
            class="dock-expand-btn"
            data-testid="floating-dock-expand"
            data-no-drag
            [title]="'floatingWidget.expand' | t"
            [attr.aria-label]="'floatingWidget.expand' | t"
            (click)="expandToTab('active', $event)"
          >
            <app-icon name="chevron-up" [size]="11" />
          </button>
        </section>
      } @else if (!expanded()) {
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
              <span class="status-pill" [attr.data-mood]="snapshot().mood" [title]="moodHeadline()">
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
                    [attr.aria-label]="
                      'floatingWidget.noticeOpenPanel' | t: { count: snapshot().notices.length }
                    "
                    (click)="expandToTab('notices', $event)"
                  >
                    <app-icon name="bell" [size]="11" />
                    <span>{{ snapshot().notices.length }}</span>
                  </button>
                }
                <button
                  type="button"
                  class="icon-btn"
                  data-testid="floating-dock"
                  [title]="'floatingWidget.dockEdge' | t"
                  [attr.aria-label]="'floatingWidget.dockEdge' | t"
                  (click)="dockToEdge($event)"
                >
                  <app-icon name="minimize" [size]="12" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  data-testid="floating-expand"
                  [title]="'floatingWidget.expand' | t"
                  [attr.aria-label]="'floatingWidget.expand' | t"
                  (click)="expandToTab('active', $event)"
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

            <div
              class="ticker-slot"
              (pointerenter)="$event.pointerType !== 'touch' && setTickerHold('pointer', true)"
              (pointerleave)="setTickerHold('pointer', false)"
              (focusin)="setTickerHold('focus', true)"
              (focusout)="setTickerHold('focus', false)"
            >
              @if (activeTickerNotice(); as notice) {
                <button
                  type="button"
                  class="ticker-row ticker-notice"
                  data-no-drag
                  [attr.data-tone]="notice.tone"
                  [title]="noticeHeadline(notice)"
                  (click)="openNotice(notice, $event)"
                  (dblclick)="$event.stopPropagation()"
                >
                  <span class="ticker-dot" [attr.data-tone]="notice.tone"></span>
                  <span class="ticker-name">{{ noticeBadgeLabel(notice) }}</span>
                  <span class="ticker-state">{{ notice.title }}</span>
                  <span class="ticker-jump" aria-hidden="true">↗</span>
                </button>
              } @else if (activeTickerAgent(); as agent) {
                @let jumpLabel = 'floatingWidget.jumpToTerminal' | t: { name: agent.name + ' · ' + agent.workspaceName };
                <button
                  type="button"
                  class="ticker-row ticker-agent"
                  [attr.aria-disabled]="heldAgentMissing() || null"
                  [title]="jumpLabel"
                  [attr.aria-label]="jumpLabel"
                  (pointerdown)="onTickerAgentPointerDown($event, agent)"
                  (click)="onTickerAgentClick($event, agent)"
                  (dblclick)="$event.stopPropagation()"
                >
                  <span class="ticker-dot" [attr.data-tone]="statusTone(agent.status)"></span>
                  <span class="ticker-name">{{ agent.name }}</span>
                  @if (heldAgent()) {
                    <span class="ticker-state ticker-workspace">{{ agent.workspaceName }}</span>
                  } @else {
                    <span class="ticker-state">{{ agent.activityHint || statusLabel(agent.status) }}</span>
                    @if (agent.totalTokens) {
                      <span class="ticker-tok">{{ formatTokens(agent.totalTokens) }}</span>
                    }
                  }
                  <span class="ticker-jump" aria-hidden="true">↗</span>
                </button>
              } @else {
                <div class="ticker-row">
                  <span class="ticker-idle">{{ 'floatingWidget.standby' | t }}</span>
                </div>
              }
            </div>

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
                    <strong>
                      {{ formatTokens(snapshot().totalTokens) }} {{ 'floatingWidget.tokShort' | t }}
                    </strong>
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
        <app-floating-flight-deck
          [snapshot]="snapshot()"
          [now]="now()"
          [satellites]="satellites()"
          [tiltX]="tiltX()"
          [tiltY]="tiltY()"
          [droneHovered]="droneHovered()"
          [pokeNonce]="pokeNonce()"
          [wheelImpulse]="wheelImpulse()"
          [currentRpm]="currentRpm()"
          [rpmTier]="rpmTier()"
          [refreshingQuota]="refreshingQuota()"
          [initialTab]="expandedInitialTab()"
          (headerPointerDown)="onPodPointerDown($event)"
          (droneHoverChange)="droneHovered.set($event)"
          (dronePointerDown)="onDronePointerDown($event)"
          (droneWheel)="onDroneWheel($event)"
          (liveRpm)="currentRpm.set($event)"
          (openMain)="openMainApp($event)"
          (collapse)="collapseFromExpanded($event)"
          (dockToEdge)="dockToEdge($event)"
          (disable)="disableWidget($event)"
          (jumpToAgent)="jumpToAgent($event)"
          (openNotice)="openNotice($event.notice, $event.event)"
          (dismissNotice)="dismissNotice($event.notice, $event.event)"
          (clearAllNotices)="clearAllNotices($event)"
          (refreshQuota)="refreshQuota()"
        />
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: transparent;
      user-select: none;
      -webkit-user-select: none;
    }

    .hud-viewport {
      width: 100%;
      height: 100%;
      /* Generous transparent shadow buffer prevents OS window edges from clipping box-shadow on light wallpapers. */
      padding: 14px 16px 22px 16px;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      font-family: var(--font-ui, 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif);
      color: var(--text);
    }

    .hud-viewport.is-expanded {
      padding: 16px 18px 26px 18px;
      align-items: stretch;
      justify-content: stretch;
    }

    .hud-viewport.is-docked {
      padding: 14px 0 20px 18px;
      align-items: stretch;
      justify-content: flex-end;
    }

    .hud-viewport.is-docked[data-edge='left'] {
      padding: 14px 18px 20px 0;
      justify-content: flex-start;
    }

    /* ── Docked Shrunk Edge Pill ─────────────────────────────────────────── */
    .docked-pill {
      position: relative;
      width: min(100%, 58px);
      height: min(100%, 102px);
      padding: 6px 6px 5px;
      box-sizing: border-box;
      border-radius: 17px 0 0 17px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-right: 0;
      background:
        radial-gradient(ellipse 120% 70% at 30% 10%, color-mix(in srgb, var(--accent) 15%, transparent), transparent 68%),
        linear-gradient(175deg, color-mix(in srgb, var(--surface-raised) 97.5%, transparent), color-mix(in srgb, var(--surface-inset) 98.5%, transparent));
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.52),
        inset 0 1px 0 rgba(255, 255, 255, 0.1),
        -2px 3px 8px -1px rgba(4, 10, 14, 0.34);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      gap: 2px;
      cursor: pointer;
      touch-action: none;
      transition: border-color 0.16s;
    }

    .docked-pill[data-edge='left'] {
      border-radius: 0 17px 17px 0;
      border-right: 1px solid rgba(255, 255, 255, 0.12);
      border-left: 0;
      box-shadow:
        0 0 0 0.5px rgba(0, 0, 0, 0.52),
        inset 0 1px 0 rgba(255, 255, 255, 0.1),
        2px 3px 8px -1px rgba(4, 10, 14, 0.34);
    }

    .docked-pill:hover { border-color: color-mix(in srgb, var(--accent) 42%, transparent); }

    .docked-pill[data-mood='attention'] {
      border-color: rgba(247, 188, 66, 0.45);
      background:
        radial-gradient(ellipse 120% 70% at 30% 10%, rgba(247, 188, 66, 0.16), transparent 68%),
        linear-gradient(175deg, var(--surface-raised), var(--surface-inset));
    }

    .docked-pill[data-mood='danger'] {
      border-color: rgba(244, 108, 96, 0.48);
      background:
        radial-gradient(ellipse 120% 70% at 30% 10%, rgba(244, 108, 96, 0.16), transparent 68%),
        linear-gradient(175deg, var(--surface-raised), var(--surface-inset));
    }

    .dock-bezel {
      position: absolute;
      inset: 14px 0 14px auto;
      width: 2.5px;
      border-radius: 999px 0 0 999px;
      background: rgba(111, 148, 135, 0.55);
    }

    .docked-pill[data-edge='left'] .dock-bezel {
      inset: 14px auto 14px 0;
      border-radius: 0 999px 999px 0;
    }

    .docked-pill[data-mood='active'] .dock-bezel { background: #3aecae; box-shadow: 0 0 8px rgba(58, 236, 174, 0.8); }
    .docked-pill[data-mood='attention'] .dock-bezel { background: #f7bc42; box-shadow: 0 0 8px rgba(247, 188, 66, 0.85); }
    .docked-pill[data-mood='danger'] .dock-bezel { background: #f46c60; box-shadow: 0 0 8px rgba(244, 108, 96, 0.85); }

    .dock-drone {
      width: 44px;
      height: 44px;
      display: grid;
      place-items: center;
      flex: none;
    }

    .dock-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1.5px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      font: 700 var(--ui-text-10)/1.2 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
    }

    .dock-badge i {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: #6f9487;
    }

    .dock-badge[data-mood='active'] { background: rgba(58, 236, 174, 0.16); color: #7ef7cf; }
    .dock-badge[data-mood='active'] i { background: #3aecae; animation: dot-pulse 1.5s ease-in-out infinite; }
    .dock-badge[data-mood='attention'] { background: rgba(247, 188, 66, 0.18); color: #ffd166; }
    .dock-badge[data-mood='attention'] i { background: #f7bc42; animation: dot-pulse 0.95s ease-in-out infinite; }
    .dock-badge[data-mood='danger'] { background: rgba(244, 108, 96, 0.2); color: #ff9a91; }
    .dock-badge[data-mood='danger'] i { background: #f46c60; animation: dot-pulse 1.1s ease-in-out infinite; }

    .dock-expand-btn {
      width: 30px;
      height: 18px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(255, 255, 255, 0.04);
      color: var(--text-muted);
      display: grid;
      place-items: center;
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }

    .dock-expand-btn:hover {
      background: color-mix(in srgb, var(--accent) 20%, transparent);
      border-color: color-mix(in srgb, var(--accent) 40%, transparent);
      color: #ffffff;
    }

    /* ── Compact Hovering Pod ────────────────────────────────────────────── */
    .compact-pod {
      position: relative;
      display: flex;
      align-items: center;
      width: min(100%, 348px);
      height: min(100%, 104px);
      cursor: grab;
    }

    .compact-pod:active { cursor: grabbing; }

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
        radial-gradient(ellipse 95% 110% at 6% 0%, color-mix(in srgb, var(--accent) 13%, transparent), transparent 64%),
        linear-gradient(168deg, color-mix(in srgb, var(--surface-raised) 97.5%, transparent), color-mix(in srgb, var(--surface-inset) 98.5%, transparent));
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

    [data-mood='active'] .compact-glass { border-color: color-mix(in srgb, var(--accent) 28%, transparent); }

    [data-mood='idle'] .compact-glass {
      background:
        radial-gradient(ellipse 90% 100% at 8% 0%, color-mix(in srgb, var(--accent) 8%, transparent), transparent 60%),
        linear-gradient(168deg, color-mix(in srgb, var(--surface-raised) 97.5%, transparent), color-mix(in srgb, var(--surface-inset) 98.5%, transparent));
    }

    [data-mood='attention'] .compact-glass {
      border-color: rgba(247, 188, 66, 0.38);
      background:
        radial-gradient(ellipse 95% 110% at 6% 0%, rgba(247, 188, 66, 0.14), transparent 64%),
        linear-gradient(168deg, var(--surface-raised), var(--surface-inset));
    }

    [data-mood='danger'] .compact-glass {
      border-color: rgba(244, 108, 96, 0.42);
      background:
        radial-gradient(ellipse 95% 110% at 6% 0%, rgba(244, 108, 96, 0.14), transparent 64%),
        linear-gradient(168deg, var(--surface-raised), var(--surface-inset));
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
      flex: 0 1 auto;
      min-width: 0;
      font-size: var(--ui-text-11-5);
      letter-spacing: -0.01em;
      color: var(--text);
    }

    .status-pill strong {
      font-weight: 650;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .status-dot {
      flex: none;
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
      padding: 2px 4px;
      border-radius: 999px;
      border: 1px solid rgba(62, 216, 224, 0.34);
      background: rgba(62, 216, 224, 0.14);
      color: #79f2f0;
      font: 600 var(--ui-text-9-5)/1.2 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex: none;
    }

    .notice-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 22px;
      padding: 0 4px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, var(--accent) 36%, transparent);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent);
      font: 700 var(--ui-text-10)/1 var(--font-code, ui-monospace, monospace);
      cursor: pointer;
      transition: transform 0.15s, background 0.16s;
    }

    .notice-badge-btn:hover { transform: scale(1.06); background: color-mix(in srgb, var(--accent) 24%, transparent); }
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

    .compact-actions {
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
      color: var(--text-secondary);
      cursor: pointer;
      transition: background 0.16s, color 0.16s, border-color 0.16s;
    }

    .icon-btn:hover {
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      border-color: color-mix(in srgb, var(--accent) 35%, transparent);
      color: #ffffff;
    }

    .icon-btn.close-btn:hover {
      background: rgba(244, 108, 96, 0.22);
      border-color: rgba(244, 108, 96, 0.45);
      color: #ffd5d0;
    }

    .ticker-slot { display: grid; min-width: 0; }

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
      font-size: var(--ui-text-11);
      line-height: 18px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-align: start;
    }

    button.ticker-row {
      height: 24px;
      padding: 0 5px;
      margin-inline: -5px;
      width: calc(100% + 10px);
      border-radius: 6px;
      cursor: pointer;
      transition: background 0.16s;
    }

    button.ticker-row:hover { background: rgba(255, 255, 255, 0.08); }
    button.ticker-row:focus-visible {
      outline: 1px solid var(--accent);
      outline-offset: 1px;
      background: color-mix(in srgb, var(--accent) 12%, transparent);
    }
    .ticker-agent[aria-disabled='true'] { opacity: 0.55; cursor: default; }
    .ticker-agent .ticker-name { max-width: 52%; overflow: hidden; text-overflow: ellipsis; }
    .ticker-agent .ticker-workspace {
      color: var(--accent);
      text-align: end;
      font-size: var(--ui-text-10);
    }
    @media (max-width: 365px) {
      .compact-top:has(.notice-badge-btn) .burn-chip { display: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      button.ticker-row { transition: none; }
    }
    .ticker-notice[data-tone='attention'] .ticker-name { color: #ffd166; }
    .ticker-notice[data-tone='danger'] .ticker-name { color: #ff9a91; }
    .ticker-notice[data-tone='success'] .ticker-name { color: #7ee09b; }

    .ticker-jump { flex: none; color: var(--accent); font-size: var(--ui-text-10-5); font-weight: 700; }

    .ticker-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      flex: none;
      background: var(--accent);
    }

    .ticker-dot[data-tone='attention'] { background: #f7bc42; }
    .ticker-dot[data-tone='danger'] { background: #f46c60; }
    .ticker-dot[data-tone='warning'] { background: #f59e0b; }
    .ticker-dot[data-tone='info'] { background: #68a9e8; }
    .ticker-dot[data-tone='neutral'] { background: #7f948c; }

    .ticker-name { color: var(--text); font-weight: 600; flex: none; }

    .ticker-state,
    .ticker-idle {
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
      flex: 1 1 auto;
    }

    .ticker-tok {
      flex: none;
      color: var(--accent);
      font: 600 var(--ui-text-9-5)/1 var(--font-code, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
    }

    .compact-quota { display: flex; flex-direction: column; gap: 4px; }

    .quota-mini-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: var(--ui-text-10);
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .quota-mini-label {
      color: var(--text-muted);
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
      color: var(--text-secondary);
      white-space: nowrap;
    }

    .quota-mini-values i { font-style: normal; opacity: 0.45; }
    .quota-mini-values strong { color: #62e3b4; font-weight: 650; }
    .quota-mini-empty { font-size: var(--ui-text-10); color: var(--text-muted); }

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

    @keyframes dot-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.8); }
    }
  `,
})
export class FloatingWidgetApp {
  private readonly i18n = inject(I18nService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly displayMode = signal<FloatingDisplayMode>('compact');
  protected readonly dockEdge = signal<FloatingDockEdge>('right');
  protected readonly expanded = computed(() => this.displayMode() === 'expanded');
  protected readonly docked = computed(() => this.displayMode() === 'docked');
  private collapsedPreviewMode: 'compact' | 'docked' = 'compact';
  private nativeModePending = false;
  private nativeModeEvents = 0;
  private cancelPointerGesture?: () => void;

  protected readonly expandedInitialTab = signal<FloatingDeckTab>('active');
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
  private tickerPointerInside = false;
  private tickerFocusTarget: Element | null = null;
  protected readonly heldAgent = signal<FloatingAgentItem | null>(null);
  private readonly currentHeldAgent = computed(() => {
    const held = this.heldAgent();
    return held && this.snapshot().agents.find((agent) => this.sameTerminal(agent, held));
  });
  protected readonly heldAgentMissing = computed(() => !!this.heldAgent() && !this.currentHeldAgent());
  private clickedAgent: FloatingAgentItem | null = null;
  protected readonly now = signal(Date.now());
  protected readonly tiltX = signal(0);
  protected readonly tiltY = signal(0);
  protected readonly droneHovered = signal(false);
  protected readonly pokeNonce = signal(0);
  protected readonly wheelImpulse = signal<{ nonce: number; delta: number }>({ nonce: 0, delta: 0 });
  protected readonly currentRpm = signal(0);
  protected readonly rpmTier = computed(() => computeRpmTier(this.currentRpm()));
  protected readonly refreshingQuota = signal(false);

  protected readonly satellites = computed<readonly HeliSatellite[]>(() =>
    activeFloatingAgents(this.snapshot())
      .slice(0, MAX_SATELLITES)
      .map((agent) => ({ status: agent.status })),
  );

  protected readonly dockedBadgeCount = computed(() => {
    const snap = this.snapshot();
    if (snap.failedCount > 0) return snap.failedCount;
    if (snap.waitingCount > 0) return snap.waitingCount;
    if (snap.activeCount > 0) return snap.activeCount;
    return snap.notices.length > 0 ? snap.notices.length : 0;
  });

  protected readonly dockedPillTooltip = computed(
    () => `${this.moodHeadline()} · ${this.i18n.t('floatingWidget.undockHint')}`,
  );

  protected readonly topNoticeTone = computed(() => {
    const notices = this.snapshot().notices;
    if (notices.some((notice) => notice.tone === 'danger')) return 'danger';
    if (notices.some((notice) => notice.tone === 'attention')) return 'attention';
    return 'success';
  });

  /**
   * Alternates between actionable notifications and active running agents in the compact ticker
   * so pending notifications are immediately clickable with one tap without hiding live activity.
   */
  protected readonly activeTickerNotice = computed<FloatingNoticeItem | null>(() => {
    if (this.heldAgent()) return null;
    const notices = this.snapshot().notices;
    if (!notices.length) return null;
    const hasActiveAgents = this.snapshot().activeCount > 0;
    if (!hasActiveAgents || this.tickerIndex() % 2 === 0) {
      return notices[Math.floor(this.tickerIndex() / (hasActiveAgents ? 2 : 1)) % notices.length] ?? null;
    }
    return null;
  });

  protected readonly activeTickerAgent = computed<FloatingAgentItem | null>(() => {
    const held = this.heldAgent();
    if (held) return this.currentHeldAgent() ?? held;
    const live = activeFloatingAgents(this.snapshot());
    const pool = live.length > 0 ? live : this.snapshot().agents;
    if (!pool.length) return null;
    const alternates = this.snapshot().notices.length > 0 && this.snapshot().activeCount > 0;
    const index = alternates ? Math.floor(this.tickerIndex() / 2) : this.tickerIndex();
    return pool[index % pool.length] ?? null;
  });

  /** Prefers provider quotas matching active agents in the compact pod ticker when available. */
  protected readonly activeTickerQuota = computed<FloatingQuotaItem | null>(() => {
    const activeEntries = activeFloatingQuotaGroups(this.snapshot()).groups.flatMap(
      (group) => group.entries,
    );
    const pool = activeEntries.length > 0 ? activeEntries : this.snapshot().quotas;
    if (!pool.length) return null;
    return pool[this.tickerIndex() % pool.length] ?? null;
  });

  protected readonly moodHeadline = computed(() => formatMoodHeadline(this.snapshot(), this.i18n));

  protected readonly tokenPulseWidth = computed(() => {
    const tps = this.snapshot().tokensPerSec;
    if (tps <= 0) return 14;
    return Math.min(100, Math.max(18, Math.round(Math.log1p(tps / 8) * 32)));
  });

  constructor() {
    const params = new URLSearchParams(window.location.search);
    const dockedParam = params.get('docked');
    if (dockedParam === 'left' || dockedParam === 'right') {
      this.displayMode.set('docked');
      this.dockEdge.set(dockedParam);
      this.collapsedPreviewMode = 'docked';
    } else if (params.get('expanded') === '1') {
      this.displayMode.set('expanded');
    }
    const requestedTab = params.get('tab');
    if (requestedTab === 'all' || requestedTab === 'notices' || requestedTab === 'active') {
      this.expandedInitialTab.set(requestedTab);
    }
    if (!isTauriRuntime()) {
      this.applyPreviewTierOverride(params.get('tier'));
    }

    effect(() => {
      const lang = this.snapshot().language;
      if (lang && lang !== this.i18n.activeLanguage()) {
        this.i18n.setPreference(lang as Parameters<I18nService['setPreference']>[0]);
      }
    });

    const tickerTimer = window.setInterval(() => {
      // A native snapshot can remove a focused notice without firing focusout in the webview.
      if (this.tickerFocusTarget && this.tickerFocusTarget !== document.activeElement) {
        this.setTickerHold('focus', false);
      }
      if (!this.tickerPointerInside && !this.tickerFocusTarget) {
        this.tickerIndex.update((n) => n + 1);
      }
      this.now.set(Date.now());
    }, TICKER_INTERVAL_MS);

    let unlisteners: UnlistenFn[] = [];
    if (isTauriRuntime()) {
      void this.connectDesktopBridge().then((fns) => {
        if (this.destroyRef.destroyed) {
          for (const unlisten of fns) unlisten();
        } else {
          unlisteners = fns;
        }
      });
    }

    this.destroyRef.onDestroy(() => {
      this.cancelPointerGesture?.();
      window.clearInterval(tickerTimer);
      for (const unlisten of unlisteners) {
        unlisten();
      }
    });
  }

  private applyModePayload(payload: FloatingWidgetModePayload | null | undefined): void {
    if (!payload) return;
    if (payload.dockEdge === 'left' || payload.dockEdge === 'right') {
      this.dockEdge.set(payload.dockEdge);
    }
    if (payload.mode === 'compact' || payload.mode === 'expanded' || payload.mode === 'docked') {
      if (payload.mode !== this.displayMode()) this.releaseTickerHold();
      this.displayMode.set(payload.mode);
    }
  }

  private applyPreviewTierOverride(tier: string | null): void {
    const overrides: Record<string, { activeCount: number; tokensPerSec: number }> = {
      cool: { activeCount: 1, tokensPerSec: 0 },
      cruise: { activeCount: 2, tokensPerSec: 12 },
      turbo: { activeCount: 4, tokensPerSec: 1200 },
      fire: { activeCount: 6, tokensPerSec: 6500 },
    };
    const preset = tier ? overrides[tier] : undefined;
    if (!preset) return;
    this.snapshot.update((current) => ({
      ...current,
      mood: 'active',
      waitingCount: 0,
      ...preset,
    }));
  }

  private async connectDesktopBridge(): Promise<UnlistenFn[]> {
    let receivedSnapshot = false;
    const unlisteners = await Promise.all([
      listen<FloatingWidgetSnapshot>('floating-widget:snapshot', (event) => {
        if (event.payload) {
          receivedSnapshot = true;
          this.snapshot.set({ ...event.payload, notices: event.payload.notices ?? [] });
        }
      }),
      listen<FloatingWidgetModePayload>('floating-widget:mode', (event) => {
        this.nativeModeEvents++;
        this.applyModePayload(event.payload);
      }),
    ]);
    const [cached, currentMode] = await Promise.all([
      invoke<FloatingWidgetSnapshot | null>('read_floating_widget_snapshot').catch(() => null),
      invoke<FloatingWidgetModePayload | null>('read_floating_widget_mode').catch(() => null),
    ]);
    if (cached && !receivedSnapshot) {
      this.snapshot.set({ ...cached, notices: cached.notices ?? [] });
    }
    if (this.nativeModeEvents === 0) this.applyModePayload(currentMode);
    return unlisteners;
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
    this.trackDragOrClick(event, () => {
      this.pokeNonce.update((n) => n + 1);
    });
  }

  protected setTickerHold(source: 'pointer' | 'focus', inside: boolean): void {
    if (source === 'pointer') {
      this.tickerPointerInside = inside;
    } else {
      this.tickerFocusTarget = inside ? document.activeElement : null;
    }
    if (!this.tickerPointerInside && !this.tickerFocusTarget) {
      this.heldAgent.set(null);
    } else if (inside && !this.heldAgent() && !this.activeTickerNotice()) {
      this.heldAgent.set(this.activeTickerAgent());
    }
  }

  protected releaseTickerHold(): void {
    this.tickerPointerInside = false;
    this.tickerFocusTarget = null;
    this.heldAgent.set(null);
    this.clickedAgent = null;
  }

  private sameTerminal(a: FloatingAgentItem, b: FloatingAgentItem): boolean {
    return a.terminalId === b.terminalId && a.workspaceId === b.workspaceId;
  }

  protected onTickerAgentPointerDown(event: PointerEvent, agent: FloatingAgentItem): void {
    if (event.button !== 0 || !event.isPrimary) return;
    this.clickedAgent = null;
    this.trackDragOrClick(event, () => { this.clickedAgent = agent; });
  }

  protected onTickerAgentClick(event: MouseEvent, agent: FloatingAgentItem): void {
    const pointerTarget = this.clickedAgent;
    this.clickedAgent = null;
    // Native keyboard and assistive activation produce a click without a pointer gesture.
    if (event.detail > 0 && (!pointerTarget || !this.sameTerminal(pointerTarget, agent))) return;
    if (this.snapshot().agents.some((item) => this.sameTerminal(item, agent))) {
      void this.jumpToAgent(agent);
    }
  }

  protected onDockedPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag]')) return;
    this.trackDragOrClick(event, () => {
      void this.applyWidgetMode('compact');
    });
  }

  private trackDragOrClick(event: PointerEvent, onClick: () => void): void {
    if (this.nativeModePending || !event.isPrimary) return;
    this.cancelPointerGesture?.();
    const target = event.currentTarget as HTMLElement;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const moved = (pointer: PointerEvent) =>
      Math.hypot(pointer.clientX - startX, pointer.clientY - startY) >= DRAG_THRESHOLD_PX;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', cleanup);
      target.removeEventListener('lostpointercapture', onCancel);
      this.cancelPointerGesture = undefined;
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId || !moved(moveEvent)) return;
      cleanup();
      void this.beginNativeDrag();
    };

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      if (!moved(upEvent)) onClick();
    };

    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) cleanup();
    };

    this.cancelPointerGesture = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', cleanup);
    target.addEventListener('lostpointercapture', onCancel);
    try {
      target.setPointerCapture?.(pointerId);
    } catch {
      // The pointer may already have left the webview. The window listeners still cancel it.
    }
  }

  protected onPodPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag], [data-drone-interactive]')) return;
    void this.beginNativeDrag();
  }

  private async beginNativeDrag(): Promise<void> {
    if (!isTauriRuntime() || this.nativeModePending) return;
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // Ignore transient drag cancellation.
    }
  }

  protected async expandToTab(tab: FloatingDeckTab, event: Event): Promise<void> {
    event.stopPropagation();
    this.expandedInitialTab.set(tab);
    if (this.displayMode() !== 'expanded') {
      this.collapsedPreviewMode = this.displayMode() === 'docked' ? 'docked' : 'compact';
    }
    await this.applyWidgetMode('expanded');
  }

  protected async collapseFromExpanded(event: Event): Promise<void> {
    event.stopPropagation();
    if (isTauriRuntime()) {
      await this.requestNativeMode('resize_floating_widget', { expanded: false });
      return;
    }
    this.displayMode.set(this.collapsedPreviewMode);
  }

  protected async dockToEdge(event: Event): Promise<void> {
    event.stopPropagation();
    this.collapsedPreviewMode = 'docked';
    await this.applyWidgetMode('docked');
  }

  private async applyWidgetMode(
    mode: FloatingDisplayMode,
    dockEdge?: FloatingDockEdge,
  ): Promise<void> {
    if (isTauriRuntime()) {
      await this.requestNativeMode('set_floating_widget_mode', { mode, dockEdge: dockEdge ?? null });
    } else {
      this.applyModePayload({ mode, dockEdge });
    }
  }

  private async requestNativeMode(command: string, args: Record<string, unknown>): Promise<void> {
    if (this.nativeModePending) return;
    this.nativeModePending = true;
    const previousEvents = this.nativeModeEvents;
    try {
      const mode = await invoke<FloatingWidgetModePayload>(command, args);
      if (this.nativeModeEvents === previousEvents) this.applyModePayload(mode);
    } catch {
      // The native geometry is unchanged or has been restored. Retain its current mode.
    } finally {
      this.nativeModePending = false;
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
      this.snapshot.update((current) => ({
        ...current,
        notices: current.notices.filter((item) => item.id !== notice.id),
      }));
      return;
    }
    try {
      await invoke('focus_main_terminal', {
        workspaceId: notice.workspaceId ?? null,
        terminalId: notice.terminalId ?? null,
        action: notice.action ?? null,
        noticeId: notice.kind === 'toast' || notice.kind === 'terminal' ? notice.id : null,
      });
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected async dismissNotice(notice: FloatingNoticeItem, event: Event): Promise<void> {
    event.stopPropagation();
    this.snapshot.update((current) => ({
      ...current,
      notices: current.notices.filter((item) => item.id !== notice.id),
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
    this.snapshot.update((current) => ({ ...current, notices: [] }));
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
    window.setTimeout(() => this.refreshingQuota.set(false), QUOTA_REFRESH_SPIN_MS);
    if (!isTauriRuntime()) return;
    try {
      await invoke('request_floating_widget_quota_refresh');
    } catch {
      // Ignore if main window is unavailable.
    }
  }

  protected noticeBadgeLabel(notice: FloatingNoticeItem): string {
    return noticeBadgeText(notice, this.i18n);
  }

  protected noticeHeadline(notice: FloatingNoticeItem): string {
    return noticeHeadlineText(notice, this.i18n);
  }

  protected statusTone(status: TerminalStatus): string {
    return terminalStatusTone(status);
  }

  protected statusLabel(status: TerminalStatus): string {
    return terminalStatusLabel(status, this.i18n);
  }

  protected meterPercent(percent?: number): number {
    return clampMeterPercent(percent);
  }

  protected quotaLevel(percent?: number): 'normal' | 'warn' | 'critical' {
    return resolveQuotaLevel(percent);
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
}
