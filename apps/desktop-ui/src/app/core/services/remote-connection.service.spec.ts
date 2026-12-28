import { TestBed } from '@angular/core/testing';
import { ApprovalSettingsService } from './approval-settings.service';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteConnectionState } from '../models/remote-access.models';
import { getRemoteClient } from './backend-bridge';
import { RemoteConnectionService } from './remote-connection.service';
import { clearRemoteToken } from './remote-token';

describe('RemoteConnectionService.whenReady', () => {
  afterEach(() => {
    document.querySelector('meta[name="termexo-remote"]')?.remove();
    clearRemoteToken();
    vi.restoreAllMocks();
  });

  it('loads the host approval policy after authentication and refreshes it on reconnect', async () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = '{"version":"1","secure":true,"headless":true}';
    document.head.append(marker);
    localStorage.setItem('termexo.defaultApprovalLevel', 'full');
    const client = await getRemoteClient();
    const invoke = vi.spyOn(client, 'invoke').mockResolvedValueOnce('manual').mockResolvedValueOnce('auto');
    const listen = vi.spyOn(client, 'listen');
    let connected!: () => void;
    let reconnect!: () => void;
    const ready = new Promise<void>(resolve => { connected = resolve; });
    TestBed.configureTestingModule({ providers: [{ provide: RemoteConnectionService, useValue: {
      mode: 'remote', whenReady: () => ready,
      onReconnected: (cb: () => void) => { reconnect = cb; return () => {}; },
    } }] });
    const settings = TestBed.inject(ApprovalSettingsService);
    expect(settings.defaultLevel()).toBe('manual');
    expect(invoke).not.toHaveBeenCalled();
    connected();
    await settings.initialSync;
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(settings.defaultLevel()).toBe('manual');
    reconnect();
    await vi.waitFor(() => expect(settings.defaultLevel()).toBe('auto'));
    const broadcast = listen.mock.calls.find(([event]) => event === 'default-approval-changed')?.[1];
    expect(broadcast).toBeDefined();
    broadcast!({ event: 'default-approval-changed', payload: 'manual' });
    expect(settings.defaultLevel()).toBe('manual');
    localStorage.removeItem('termexo.defaultApprovalLevel');
  });

  it('initializes previews without contacting a server', async () => {
    await new RemoteConnectionService().whenReady();
  });

  it('waits through missing and rejected tokens, then releases initialization once', async () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = '{"version":"1","secure":true,"headless":true}';
    document.head.append(marker);
    const listeners = new Set<(state: RemoteConnectionState, error: string | null) => void>();
    const client = await getRemoteClient();
    let state: RemoteConnectionState = 'unauthorized';
    vi.spyOn(client, 'state', 'get').mockImplementation(() => state);
    vi.spyOn(client, 'onReconnected').mockReturnValue(() => {});
    vi.spyOn(client, 'onStateChange').mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    vi.spyOn(client, 'setToken').mockImplementation((token) => {
      client.readOnly = token === 'viewer';
      state = client.readOnly ? 'ready' : 'unauthorized';
      listeners.forEach((listener) => listener(state, client.readOnly ? null : 'rejected'));
    });
    const connection = new RemoteConnectionService();
    const initialized = vi.fn();
    const ready = connection.whenReady().then(initialized);
    await vi.waitFor(() => expect(listeners.size).toBe(2));
    connection.submitToken('invalid');
    await vi.waitFor(() => expect(connection.error()).toBe('rejected'));
    expect(initialized).not.toHaveBeenCalled();
    expect(connection.hasStoredToken()).toBe(false);
    connection.submitToken(' viewer ');
    await ready;
    expect(connection.readOnly()).toBe(true);
    expect(connection.error()).toBeNull();
    expect(initialized).toHaveBeenCalledTimes(1);
    await connection.whenReady();
    expect(listeners.size).toBe(1);
    client.readOnly = false;
  });
});
