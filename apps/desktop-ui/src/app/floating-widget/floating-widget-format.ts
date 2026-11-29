import type { I18nService } from '../core/i18n/i18n.service';
import type {
  FloatingAgentItem,
  FloatingNoticeItem,
  FloatingQuotaItem,
  FloatingWidgetSnapshot,
} from '../core/models/floating-widget.models';
import { localizeQuotaLabel } from '../core/models/quota-label';
import { localizeQuotaDiagnostic } from '../core/models/terminal-quota';
import { AGENT_ICONS, TERMINAL_STATUS_META, type TerminalStatus } from '../core/models/workspace.models';

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
const QUOTA_WARN_PERCENT = 75;
const QUOTA_CRITICAL_PERCENT = 90;

export const SPARKLINE_VIEWBOX_WIDTH = 140;
export const SPARKLINE_VIEWBOX_HEIGHT = 18;
const SPARKLINE_PAD_X = 1.5;
const SPARKLINE_PAD_TOP = 2.5;
const SPARKLINE_PAD_BOTTOM = 2.5;
/** Soft floor prevents tiny 2–3 tok/s trickles from saturating the full curve height. */
const SPARKLINE_MIN_SCALE_TPS = 20;

export interface TokenSparklineGeometry {
  linePath: string;
  areaPath: string;
  peak: number;
  active: boolean;
}

export type RpmTier = 'parked' | 'cool' | 'cruise' | 'turbo' | 'fire';
export type QuotaLevel = 'normal' | 'warn' | 'critical';
export type SparklineTone = 'active' | 'turbo' | 'attention' | 'danger' | 'idle';

export function computeRpmTier(rpm: number): RpmTier {
  if (rpm === 0) return 'parked';
  if (rpm <= 1200) return 'cool';
  if (rpm <= 2050) return 'cruise';
  if (rpm <= 3050) return 'turbo';
  return 'fire';
}

export function formatMoodHeadline(snapshot: FloatingWidgetSnapshot, i18n: I18nService): string {
  if (snapshot.failedCount > 0) {
    return i18n.t('floatingWidget.failedCount', { count: snapshot.failedCount });
  }
  if (snapshot.waitingCount > 0) {
    return i18n.t('floatingWidget.waitingCount', { count: snapshot.waitingCount });
  }
  if (snapshot.activeCount > 0) {
    return i18n.t('floatingWidget.activeCount', { count: snapshot.activeCount });
  }
  return i18n.t('floatingWidget.standby');
}

export function agentIconName(type: FloatingAgentItem['agentType']): string {
  return AGENT_ICONS[type] ?? 'terminal';
}

export function terminalStatusTone(status: TerminalStatus): string {
  if (status === 'STARTING') return 'muted';
  return TERMINAL_STATUS_META[status]?.tone ?? 'neutral';
}

export function terminalStatusPulse(status: TerminalStatus): boolean {
  return TERMINAL_STATUS_META[status]?.pulse ?? false;
}

export function terminalStatusLabel(status: TerminalStatus, i18n: I18nService): string {
  return i18n.t(TERMINAL_STATUS_META[status]?.labelKey ?? 'status.idle');
}

export function noticeIconName(notice: FloatingNoticeItem): string {
  if (notice.kind === 'update') return 'download';
  if (notice.tone === 'danger') return 'triangle-alert';
  if (notice.tone === 'attention') return 'bell';
  if (notice.tone === 'success') return 'check';
  return 'info';
}

export function noticeBadgeText(notice: FloatingNoticeItem, i18n: I18nService): string {
  if (notice.terminalStatus) {
    return terminalStatusLabel(notice.terminalStatus, i18n);
  }
  if (notice.kind === 'update') return 'NEW';
  if (notice.tone === 'danger') return i18n.t('status.failed');
  return i18n.t('floatingWidget.noticesTitle');
}

export function noticeHeadlineText(notice: FloatingNoticeItem, i18n: I18nService): string {
  return [noticeBadgeText(notice, i18n), notice.title, notice.detail].filter(Boolean).join(' · ');
}

export function formatQuotaEntryLabel(label: string, i18n: I18nService): string {
  return localizeQuotaLabel(label, (key, params) => i18n.t(key, params));
}

export function formatQuotaDiagnosticText(diagnostic: string, i18n: I18nService): string {
  return localizeQuotaDiagnostic(diagnostic, (key) => i18n.t(key));
}

export function clampMeterPercent(percent?: number): number {
  if (percent === undefined || !Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

export function resolveQuotaLevel(percent?: number): QuotaLevel {
  if (percent === undefined) return 'normal';
  if (percent >= QUOTA_CRITICAL_PERCENT) return 'critical';
  if (percent >= QUOTA_WARN_PERCENT) return 'warn';
  return 'normal';
}

export function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}k`;
  return String(Math.round(value));
}

export function formatTokenBurnRate(tps: number, i18n: I18nService): string {
  const rate = tps >= 1000 ? `${(tps / 1000).toFixed(1)}k` : String(Math.round(tps));
  return i18n.t('floatingWidget.tokPerSec', { rate });
}

export function hasQuotaUsedValue(quota: FloatingQuotaItem): boolean {
  if (quota.unit === 'percent') {
    return quota.percent !== undefined;
  }
  return quota.used !== undefined || quota.percent !== undefined;
}

export function formatQuotaUsed(quota: FloatingQuotaItem, language: string): string {
  if (quota.unit === 'percent') {
    return quota.percent === undefined ? '—' : `${Math.round(quota.percent)}%`;
  }
  if (quota.used !== undefined) {
    return formatQuotaScalar(quota, quota.used, language);
  }
  if (quota.percent !== undefined) {
    return `${Math.round(quota.percent)}%`;
  }
  return '—';
}

export function formatQuotaRemaining(quota: FloatingQuotaItem, language: string): string {
  if (quota.unit === 'percent') {
    return quota.percent === undefined ? '—' : `${Math.max(0, Math.round(100 - quota.percent))}%`;
  }
  if (quota.remaining !== undefined) {
    return formatQuotaScalar(quota, quota.remaining, language);
  }
  if (quota.percent !== undefined) {
    return `${Math.max(0, Math.round(100 - quota.percent))}%`;
  }
  return '—';
}

function formatQuotaScalar(quota: FloatingQuotaItem, value: number, language: string): string {
  if (quota.unit === 'currency') {
    try {
      return new Intl.NumberFormat(language, {
        style: 'currency',
        currency: quota.currency ?? 'USD',
        maximumFractionDigits: 2,
      }).format(value);
    } catch {
      return `${value.toFixed(2)} ${quota.currency ?? ''}`.trim();
    }
  }
  return new Intl.NumberFormat(language, {
    notation: value >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatQuotaResetLabel(
  timestamp: number | undefined,
  nowMs: number,
  i18n: I18nService,
): string {
  if (!timestamp) return '';
  const remaining = timestamp - nowMs;
  if (remaining <= 0) return i18n.t('quota.resetDue');
  const totalMinutes = Math.max(1, Math.floor(remaining / MINUTE_MS));
  const minutes = totalMinutes % HOUR_MINUTES;
  if (totalMinutes < HOUR_MINUTES) {
    return i18n.t('quota.resetMinutes', { minutes: totalMinutes });
  }
  if (totalMinutes < DAY_MINUTES) {
    return i18n.t('quota.resetHoursMinutes', {
      hours: Math.floor(totalMinutes / HOUR_MINUTES),
      minutes,
    });
  }
  return i18n.t('quota.resetDaysHoursMinutes', {
    days: Math.floor(totalMinutes / DAY_MINUTES),
    hours: Math.floor((totalMinutes % DAY_MINUTES) / HOUR_MINUTES),
    minutes,
  });
}

function roundCoord(value: number): string {
  return value.toFixed(1);
}

/**
 * Builds a smooth midpoint-quadratic SVG sparkline path from a terminal's burn-rate history.
 *
 * Midpoint quadratic splines stay strictly within `[PAD_TOP, baselineY]` so the curve never
 * overshoots below zero during sharp bursts or abrupt pauses.
 */
export function buildTokenSparkline(
  samples: readonly number[] | undefined,
  currentTps = 0,
): TokenSparklineGeometry | null {
  if (!samples || samples.length < 2) return null;

  const baselineY = SPARKLINE_VIEWBOX_HEIGHT - SPARKLINE_PAD_BOTTOM;
  const usableWidth = SPARKLINE_VIEWBOX_WIDTH - SPARKLINE_PAD_X * 2;
  const usableHeight = baselineY - SPARKLINE_PAD_TOP;
  const sanitized = samples.map((value) => (Number.isFinite(value) && value > 0 ? value : 0));
  const peak = Math.max(...sanitized, Number.isFinite(currentTps) && currentTps > 0 ? currentTps : 0);

  if (peak <= 0) {
    const startX = roundCoord(SPARKLINE_PAD_X);
    const endX = roundCoord(SPARKLINE_VIEWBOX_WIDTH - SPARKLINE_PAD_X);
    const y = roundCoord(baselineY);
    const linePath = `M ${startX} ${y} L ${endX} ${y}`;
    const areaPath = `${linePath} L ${endX} ${SPARKLINE_VIEWBOX_HEIGHT} L ${startX} ${SPARKLINE_VIEWBOX_HEIGHT} Z`;
    return { linePath, areaPath, peak: 0, active: false };
  }

  const scaleMax = Math.max(peak, SPARKLINE_MIN_SCALE_TPS);
  const lastIndex = sanitized.length - 1;
  const points = sanitized.map((value, index) => ({
    x: SPARKLINE_PAD_X + (index / lastIndex) * usableWidth,
    y: baselineY - Math.min(1, value / scaleMax) * usableHeight,
  }));

  let linePath = `M ${roundCoord(points[0].x)} ${roundCoord(points[0].y)}`;
  if (points.length === 2) {
    linePath += ` L ${roundCoord(points[1].x)} ${roundCoord(points[1].y)}`;
  } else {
    for (let index = 1; index < points.length - 1; index += 1) {
      const current = points[index];
      const next = points[index + 1];
      const midX = (current.x + next.x) / 2;
      const midY = (current.y + next.y) / 2;
      linePath += ` Q ${roundCoord(current.x)} ${roundCoord(current.y)}, ${roundCoord(midX)} ${roundCoord(midY)}`;
    }
    const finalPoint = points[points.length - 1];
    linePath += ` L ${roundCoord(finalPoint.x)} ${roundCoord(finalPoint.y)}`;
  }

  const first = points[0];
  const last = points[points.length - 1];
  const areaPath = `${linePath} L ${roundCoord(last.x)} ${SPARKLINE_VIEWBOX_HEIGHT} L ${roundCoord(first.x)} ${SPARKLINE_VIEWBOX_HEIGHT} Z`;

  return {
    linePath,
    areaPath,
    peak,
    active: currentTps >= 1,
  };
}

export function resolveSparklineTone(
  agent: Pick<FloatingAgentItem, 'status' | 'tokensPerSec'>,
  spark: TokenSparklineGeometry,
): SparklineTone {
  const tone = terminalStatusTone(agent.status);
  if (tone === 'danger') return 'danger';
  if (tone === 'attention' || tone === 'warning') return 'attention';
  if ((agent.tokensPerSec ?? 0) >= 120) return 'turbo';
  if (spark.active || spark.peak > 0) return 'active';
  return 'idle';
}
