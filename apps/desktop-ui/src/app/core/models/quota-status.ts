import '../i18n/quota-status.i18n';
import type { ProviderQuota, QuotaFailure, QuotaStatus } from './agent.models';

export interface QuotaReading {
  readonly state: QuotaStatus;
  readonly stateKey: string;
  readonly failure?: QuotaFailure;
  readonly failureKey?: string;
  readonly checkedAt: number;
  readonly lastSuccessAt?: number;
  /** Low-allowance threshold alerts fire only on fresh readings, never on stale or unknown data. */
  readonly alertsEnabled: boolean;
}

const VALID_STATES: ReadonlySet<string> = new Set(['fresh', 'stale', 'exhausted', 'unknown']);
const VALID_FAILURES: ReadonlySet<string> = new Set([
  'timeout',
  'rate_limited',
  'unauthenticated',
  'unsupported',
  'network',
  'parse',
]);

/**
 * Resolves the reliability state of a quota reading.
 *
 * Older servers omit `status`, `failure` and `lastSuccessAt`; in that case any non-empty reading
 * is treated as `fresh` and an empty reading as `unknown`, never as zero remaining.
 */
export function quotaReading(
  quota: Pick<ProviderQuota, 'entries' | 'checkedAt' | 'status' | 'failure' | 'lastSuccessAt'>,
): QuotaReading {
  const hasEntries = quota.entries.length > 0;
  let state: QuotaStatus;
  if (quota.status && VALID_STATES.has(quota.status)) {
    state =
      !hasEntries && (quota.status === 'fresh' || quota.status === 'stale')
        ? 'unknown'
        : quota.status;
  } else {
    state = hasEntries ? 'fresh' : 'unknown';
  }

  const failure = quota.failure && VALID_FAILURES.has(quota.failure) ? quota.failure : undefined;
  const lastSuccessAt =
    quota.lastSuccessAt ??
    (state === 'fresh' || state === 'exhausted' ? quota.checkedAt : undefined);

  return {
    state,
    stateKey: `quota.state.${state}`,
    failure,
    failureKey: failure ? `quota.failure.${failure}` : undefined,
    checkedAt: quota.checkedAt,
    lastSuccessAt,
    alertsEnabled: state === 'fresh',
  };
}
