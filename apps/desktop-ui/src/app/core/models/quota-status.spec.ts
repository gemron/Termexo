import { describe, expect, it } from 'vitest';

import type { ProviderQuota } from './agent.models';
import { quotaReading } from './quota-status';

function makeQuota(overrides: Partial<ProviderQuota> = {}): ProviderQuota {
  return {
    profileId: 'p1',
    profileName: 'GLM',
    provider: 'GLM',
    official: true,
    entries: [],
    checkedAt: 2_000,
    ...overrides,
  };
}

describe('quotaReading', () => {
  it('handles explicit fresh, stale, exhausted, and unknown states', () => {
    const entry = { label: '5h', unit: 'percent' as const, percent: 85 };

    const fresh = quotaReading(makeQuota({ status: 'fresh', entries: [entry] }));
    expect(fresh).toMatchObject({
      state: 'fresh',
      stateKey: 'quota.state.fresh',
      alertsEnabled: true,
      lastSuccessAt: 2_000,
    });
    expect(fresh.failureKey).toBeUndefined();

    const stale = quotaReading(
      makeQuota({
        status: 'stale',
        failure: 'timeout',
        entries: [entry],
        lastSuccessAt: 1_000,
      }),
    );
    expect(stale).toMatchObject({
      state: 'stale',
      stateKey: 'quota.state.stale',
      failure: 'timeout',
      failureKey: 'quota.failure.timeout',
      lastSuccessAt: 1_000,
      alertsEnabled: false,
    });

    const exhausted = quotaReading(
      makeQuota({
        status: 'exhausted',
        entries: [{ label: 'Tokens', unit: 'tokens', total: 100, remaining: 0, percent: 100 }],
      }),
    );
    expect(exhausted).toMatchObject({
      state: 'exhausted',
      stateKey: 'quota.state.exhausted',
      alertsEnabled: false,
      lastSuccessAt: 2_000,
    });

    const unknown = quotaReading(
      makeQuota({
        status: 'unknown',
        failure: 'unauthenticated',
        diagnostic: 'Not signed in',
      }),
    );
    expect(unknown).toMatchObject({
      state: 'unknown',
      stateKey: 'quota.state.unknown',
      failure: 'unauthenticated',
      failureKey: 'quota.failure.unauthenticated',
      alertsEnabled: false,
    });
    expect(unknown.lastSuccessAt).toBeUndefined();
  });

  it('infers fresh or unknown when older servers omit status fields', () => {
    const withEntries = quotaReading(
      makeQuota({
        entries: [{ label: 'Balance', unit: 'currency', currency: 'USD', remaining: 12 }],
      }),
    );
    expect(withEntries.state).toBe('fresh');
    expect(withEntries.alertsEnabled).toBe(true);
    expect(withEntries.lastSuccessAt).toBe(2_000);

    const empty = quotaReading(makeQuota({ diagnostic: 'old server error' }));
    expect(empty.state).toBe('unknown');
    expect(empty.alertsEnabled).toBe(false);
    expect(empty.lastSuccessAt).toBeUndefined();
  });

  it('downgrades empty fresh/stale payloads to unknown instead of reporting zero', () => {
    expect(quotaReading(makeQuota({ status: 'fresh', entries: [] })).state).toBe('unknown');
    expect(quotaReading(makeQuota({ status: 'stale', entries: [] })).state).toBe('unknown');
  });

  it('maps every structured failure reason to its translation key', () => {
    for (const failure of [
      'timeout',
      'rate_limited',
      'unauthenticated',
      'unsupported',
      'network',
      'parse',
    ] as const) {
      expect(quotaReading(makeQuota({ status: 'unknown', failure })).failureKey).toBe(
        `quota.failure.${failure}`,
      );
    }
  });
});
