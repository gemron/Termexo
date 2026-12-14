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
