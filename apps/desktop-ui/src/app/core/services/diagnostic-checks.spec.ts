import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentService } from './agent.service';
import { DiagnosticChecks } from './diagnostic-checks';
import { RemoteConnectionService } from './remote-connection.service';

describe('focused diagnostics', () => {
  const disconnected = signal(false);
  const agents = {
    modelProfiles: () => [{ id: 'key', hasCredential: true }],
    networkProfiles: () => [
      { id: 'global', enabled: true, isDefault: true, scope: 'global' },
      { id: 'team', enabled: true, isDefault: true, scope: 'workspace', workspaceId: 'second' },
    ],
    accountProfiles: () => [{ id: 'personal', agentType: 'codex', name: 'Test' }],
    checkInstallation: vi.fn(),
    testNetworkProfile: vi.fn(),
  };
  let checks: DiagnosticChecks;
  beforeEach(() => {
    disconnected.set(false);
    TestBed.configureTestingModule({
      providers: [
        DiagnosticChecks,
        { provide: AgentService, useValue: agents },
        { provide: RemoteConnectionService, useValue: { disconnected, mode: 'remote' } },
      ],
    });
    checks = TestBed.inject(DiagnosticChecks);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('restricts a quota failure to its account and originating workspace, then rechecks just the failure', async () => {
    const invoke = vi.fn().mockResolvedValue({ authenticated: true });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    agents.testNetworkProfile
      .mockRejectedValueOnce(new Error('timed out'))
      .mockResolvedValueOnce({ healthy: true, target: 'local', latencyMs: 12 });
    await checks.start(
      {
        source: 'quota',
        focusChecks: ['account', 'network', 'network'],
        quotaProfileId: 'agent:personal',
        returnTo: { kind: 'task', workspaceId: 'second', id: 'job' },
      },
      'first',
    );
    expect(invoke.mock.calls[0].slice(0, 2)).toEqual([
      'check_account_login',
      { profileId: 'personal' },
    ]);
    expect(agents.testNetworkProfile).toHaveBeenCalledWith('team');
    expect(checks.rows().map((row) => row.state)).toEqual(['passed', 'failed']);
    expect(checks.ready()).toBe(false);
    await checks.run();
    expect(invoke).toHaveBeenCalledOnce();
    expect(agents.testNetworkProfile).toHaveBeenCalledTimes(2);
    expect(agents.checkInstallation).not.toHaveBeenCalled();
    expect(checks.ready()).toBe(true);
  });

  it('ignores an in-flight result on cancel, even if the next issue uses the same check', async () => {
    let resolve!: (value: { healthy: boolean }) => void;
    agents.checkInstallation
      .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
      .mockResolvedValueOnce({ healthy: true, version: '2' });
    const pending = checks.start(
      { source: 'task', agentType: 'claude', focusChecks: ['cli', 'network'] },
      'a',
    );
    expect(checks.checking()).toBe(true);
    checks.cancel();
    expect(checks.rows().map((row) => row.state)).toEqual(['cancelled', 'cancelled']);
    await checks.start({ source: 'task', agentType: 'codex', focusChecks: ['cli'] }, 'b');
    resolve({ healthy: false });
    await pending;
    expect(agents.checkInstallation.mock.calls).toEqual([['claude'], ['codex']]);
    expect(agents.testNetworkProfile).not.toHaveBeenCalled();
    expect(checks.rows()[0].detail).toContain('Codex');
    expect(checks.ready()).toBe(true);
  });

  it('does not queue a remote probe while offline and validates the host on retry', async () => {
    const invoke = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    disconnected.set(true);
    await checks.start({ source: 'remote', focusChecks: ['remote'] }, '');
    expect(checks.rows()[0]).toMatchObject({ state: 'failed', tab: 'remote' });
    expect(invoke).not.toHaveBeenCalled();
    disconnected.set(false);
    await checks.run();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['list_live_terminals']);
    expect(checks.ready()).toBe(true);
  });
});
