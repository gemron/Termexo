import { computed, Injectable, signal } from '@angular/core';

import { RemoteConnectionState } from '../models/remote-access.models';
import { getRemoteClient } from './backend-bridge';
import type { RemoteBridgeClient } from './remote-bridge-client';
import { clearRemoteToken, resolveRemoteToken, storeRemoteToken } from './remote-token';
import { RuntimeMode, runtimeMode } from './tauri-runtime';

/**
 * Exposes the remote WebSocket bridge to the UI as signals.
 *
 * Everything below the transport stays unaware of the connection: only the gate and the status
 * badge need to know whether the browser is authorized, connecting or catching up again.
 */
@Injectable({ providedIn: 'root' })
export class RemoteConnectionService {
  readonly mode: RuntimeMode = runtimeMode();

  private readonly stateValue = signal<RemoteConnectionState>('idle');
  private readonly errorValue = signal<string | null>(null);
  private readonly storedTokenValue = signal(false);
  private readonly reconnectedHandlers = new Set<() => void>();
  private clientPromise: Promise<RemoteBridgeClient> | null = null;
  private establishedReadOnly: boolean | undefined;

  readonly state = this.stateValue.asReadonly();
  readonly disconnected = computed(() => this.mode === 'remote' && this.state() !== 'ready');
  readonly lastSyncAt = signal<number | null>(null);
  readonly connectionEpoch = signal(0);
  readonly reconnectNow = () => {
    if (this.mode === 'remote' && this.state() !== 'unauthorized') {
      void this.client().then(client => client.reconnectNow());
    }
  };
  readonly error = this.errorValue.asReadonly();
  readonly hasStoredToken = this.storedTokenValue.asReadonly();
  readonly readOnly = signal(false);
  readonly agentNetwork = signal(false);

  constructor() {
    if (this.mode !== 'remote') {
      return;
    }
    // Resolving here strips a token carried in the URL as early as possible, before any component
    // can render an address bar screenshot or a shareable link with it still attached.
    this.storedTokenValue.set(Boolean(resolveRemoteToken()));
    window.addEventListener('online', this.reconnectNow);
    void this.client();
  }

  ngOnDestroy(): void {
    if (this.mode === 'remote') window.removeEventListener('online', this.reconnectNow);
  }

  /** Resolve once after authentication, including manual entry and rejected-token retries. */
  async whenReady(): Promise<void> {
    if (this.mode !== 'remote') return;
    const client = await this.client();
    if (client.state === 'ready') return;
    await new Promise<void>((resolve) => {
      const stop = client.onStateChange((state) => {
        if (state !== 'ready') return;
        stop();
        resolve();
      });
    });
  }

  /** Stores a token the user typed and reconnects with it. */
  submitToken(token: string): void {
    const normalized = token.trim();
    if (!normalized) {
      return;
    }
    storeRemoteToken(normalized);
    this.storedTokenValue.set(true);
    this.errorValue.set(null);
    void this.client().then((client) => client.setToken(normalized));
  }

  /** Forgets the token and drops the connection, sending the user back to the token gate. */
  forget(): void {
    clearRemoteToken();
    this.lastSyncAt.set(null);
    this.storedTokenValue.set(false);
    void this.client().then((client) => client.forget());
  }

  /** Runs `handler` after a dropped connection is restored, never after the first connect. */
  onReconnected(handler: () => void): () => void {
    this.reconnectedHandlers.add(handler);
    return () => this.reconnectedHandlers.delete(handler);
  }

  setTerminalSubscriptions(ids: string[]): void {
    if (this.mode === 'remote') {
      void this.client().then((client) => client.setTerminalSubscriptions(ids));
    }
  }

  private client(): Promise<RemoteBridgeClient> {
    return (this.clientPromise ??= this.attach());
  }

  private async attach(): Promise<RemoteBridgeClient> {
    const client = await getRemoteClient();
    client.listen<boolean>('agent-network-changed', ({ payload }) => {
      this.agentNetwork.set(payload === true);
    });
    client.onStateChange((state, error) => {
      if (state === 'ready') {
        const changedRole = this.establishedReadOnly !== undefined && this.establishedReadOnly !== client.readOnly;
        this.establishedReadOnly = client.readOnly;
        if (changedRole) {
          // Controllers and viewers initialize different services. A credential switch starts
          // a fresh page so a viewer never inherits controller automation or editing state.
          window.location.reload();
          return;
        }
      }
      this.readOnly.set(client.readOnly);
      this.applyState(state, error);
    });
    client.onReconnected(() => {
      for (const handler of [...this.reconnectedHandlers]) {
        handler();
      }
    });
    this.readOnly.set(client.readOnly);
    this.applyState(client.state, client.error);
    return client;
  }

  private applyState(state: RemoteConnectionState, error: string | null): void {
    if (this.stateValue() === 'ready' && state !== 'ready') {
      this.connectionEpoch.update(epoch => epoch + 1);
      this.lastSyncAt.set(Date.now());
    }
    this.stateValue.set(state);
    if (state !== 'ready') this.agentNetwork.set(false);
    this.errorValue.set(error);
    if (state === 'unauthorized') {
      // A token the server rejected is worse than no token: keeping it would retry on every reload
      // and count against the failed-attempt lockout for this address.
      clearRemoteToken();
      this.storedTokenValue.set(false);
    }
  }
}
