import {
  MailSessionReady,
  RemoteConnectionState,
  RemoteSealedEnvelope,
  RemoteServerFrame,
} from '../models/remote-access.models';
import type { BackendEvent, UnlistenFn } from './backend-bridge';
import {
  negotiateSession,
  SealedSession,
  SESSION_PROTOCOL_VERSION,
  webCryptoAvailable,
} from './remote-session-crypto';
import { resolveRemoteToken } from './remote-token';
import { remoteRuntimeInfo, runtimeClientId } from './tauri-runtime';

/** The slice of `WebSocket` this client uses, so tests can supply a socket that never dials out. */
export interface RemoteSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type RemoteSocketFactory = (url: string) => RemoteSocket;

/** Backoff between reconnection attempts, holding at the last entry. */
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const PING_INTERVAL_MS = 20_000;
/** No frame at all for this long means the socket is dead even though it never reported a close. */
const IDLE_TIMEOUT_MS = 45_000;
/** Resolved against the page's base, so it is `/ws` on a LAN page and `/d/<id>/ws` behind a relay. */
const BRIDGE_PATH = 'ws';

const UNAUTHORIZED_ERROR = '未授权';
export const DISCONNECTED_ERROR = '连接已断开';
// Live input and user decisions must not silently move to a later connection.
const NON_QUEUEABLE_COMMANDS = new Set([
  'write_terminal', 'write_terminal_bulk', 'paste_terminal_image', 'resize_terminal',
  'create_terminal', 'close_terminal', 'restart_terminal', 'finish_codex_update',
  'claim_todo_delivery', 'settle_todo_delivery', 'save_todo_boards', 'delete_todo_snapshot',
  'set_personal_memory_dir', 'open_personal_memory_dir',
  // Preparation can carry one-time instructions for one specific launch.
  'prepare_claude_launch', 'prepare_codex_launch', 'prepare_opencode_launch',
  'prepare_antigravity_launch', 'prepare_pi_launch', 'prepare_grok_launch',
  'prepare_kimi_launch', 'prepare_amp_launch',
]);
/** A plaintext frame on a sealed session is either tampering or a peer that lost its keys. */
const UNSEALED_FRAME_ERROR = '连接收到了未加密的帧，已断开重连。';
const UNEXPECTED_SEAL_ERROR = '尚未完成加密握手就收到了封装帧，已断开重连。';
const NESTED_SEAL_ERROR = '连接收到了嵌套的封装帧，已断开重连。';
/**
 * Why the page stopped before sending anything: it cannot seal the session, and this link refuses
 * the older handshake. The token is the part worth saying out loud — it was never sent.
 */
const INSECURE_PAGE_ERROR =
  '这个页面不是通过 HTTPS 打开的，无法加密连接。为保护访问令牌，页面没有发送令牌。请为中继启用 HTTPS 后再打开。';

/** The event the client raises when the server reports that outbound frames were dropped. */
export const RESYNC_EVENT = 'resync';

interface PendingRequest {
  resolve: (value: never) => void;
  reject: (reason: unknown) => void;
}

interface QueuedRequest extends PendingRequest {
  command: string;
  args?: Record<string, unknown>;
}

type EventHandler = (event: BackendEvent<never>) => void;
type StateHandler = (state: RemoteConnectionState, error: string | null) => void;

function defaultSocketFactory(url: string): RemoteSocket {
  // The browser WebSocket carries richer event objects than this client reads; only `data` matters.
  return new WebSocket(url) as unknown as RemoteSocket;
}

/**
 * Which frames a sealed session still accepts in the clear.
 *
 * Only the refusal, and only before the session is up: the server produces it before it installs a
 * key, so it has nowhere else to travel. Everything after `ready` must come out of an envelope.
 */
function acceptsUnsealed(type: RemoteServerFrame['type'], state: RemoteConnectionState): boolean {
  return type === 'auth-failed' && state !== 'ready';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Derives the bridge URL from the page the remote workbench was served from.
 *
 * It follows `<base href>` rather than the host alone: a relay serves this same app under
 * `/d/<deviceId>/`, where the bridge sits beside the page instead of at the site root.
 */
export function bridgeUrl(): string {
  const url = new URL(BRIDGE_PATH, document.baseURI);
  const scheme = url.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${url.host}${url.pathname}`;
}

/**
 * Carries `invoke` calls and backend events over the remote-access WebSocket.
 *
 * The transport is deliberately resilient rather than transparent: a dropped connection is retried
 * with a growing backoff and calls made meanwhile are queued, because the desktop app on the other
 * end keeps running and this browser is expected to catch up rather than fail the whole session.
 */
export class RemoteBridgeClient {
  private readonly pending = new Map<number, PendingRequest>();
  private readonly queue: QueuedRequest[] = [];
  private readonly listeners = new Map<string, Set<EventHandler>>();
  private readonly stateHandlers = new Set<StateHandler>();
  private readonly reconnectedHandlers = new Set<() => void>();

  private socket: RemoteSocket | null = null;
  /** Set once the handshake produced keys; null on a v1 session and between connections. */
  private sealed: SealedSession | null = null;
  private token: string | null = null;
  private stateValue: RemoteConnectionState = 'idle';
  private errorValue: string | null = null;
  readOnly = false;
  private nextRequestId = 1;
  private reconnectAttempt = 0;
  private establishedOnce = false;
  private terminalIds: string[] = [];
  private supportsSubscriptions = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly createSocket: RemoteSocketFactory = defaultSocketFactory,
    /** Whether this page can seal a session; a capability, so it is injected like the socket. */
    private readonly canSeal: () => boolean = webCryptoAvailable,
    private readonly mail?: { id: string; ready: (value: MailSessionReady) => void },
    private readonly random = Math.random,
  ) {}

  get state(): RemoteConnectionState {
    return this.stateValue;
  }

  get error(): string | null {
    return this.errorValue;
  }

  onStateChange(handler: StateHandler): UnlistenFn {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  /** Fires after a connection is restored, never after the first one is established. */
  onReconnected(handler: () => void): UnlistenFn {
    this.reconnectedHandlers.add(handler);
    return () => this.reconnectedHandlers.delete(handler);
  }

  /** Keep only the latest set during a disconnect. Never queue a stale sequence of tab changes. */
  setTerminalSubscriptions(ids: string[]): void {
    if (this.mail) return;
    this.terminalIds = ids;
    if (this.stateValue === 'ready' && this.supportsSubscriptions) {
      this.send({ type: 'terminal-subscriptions', terminalIds: ids });
    }
  }

  /** Adopts a token and (re)connects with it; a null token leaves the client unauthorized. */
  setToken(token: string | null): void {
    if (!token) {
      this.forget();
      return;
    }
    if (this.token === token && this.stateValue !== 'unauthorized' && this.socket) {
      return;
    }
    this.token = token;
    this.errorValue = null;
    this.reconnectAttempt = 0;
    this.connect();
  }

  /** Drops the token, closes the socket and fails everything that was waiting on it. */
  forget(): void {
    this.token = null;
    this.clearReconnectTimer();
    this.dropConnection();
    this.rejectQueue(UNAUTHORIZED_ERROR);
    this.setState('unauthorized', this.errorValue);
  }

  reconnectNow(): void {
    if (this.token && this.stateValue !== 'unauthorized' && this.stateValue !== 'ready') {
      this.connect();
    }
  }

  invoke<T>(command: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    if (!this.token) {
      return Promise.reject(new Error(UNAUTHORIZED_ERROR));
    }
    if (NON_QUEUEABLE_COMMANDS.has(command) && (this.stateValue !== 'ready' || !this.socket)) {
      return Promise.reject(Object.assign(new Error(DISCONNECTED_ERROR), { notSent: true }));
    }
    // A cancellable read describes this connection only. On reconnect its owner will request
    // a fresh screen, so don't queue timed-out reads behind the next handshake.
    if (signal && (signal.aborted || this.stateValue !== 'ready' || !this.socket)) {
      return Promise.reject(new Error(DISCONNECTED_ERROR));
    }
    let cancel: (() => void) | undefined;
    const result = new Promise<T>((resolve, reject) => {
      const request = { command, args, resolve, reject } as unknown as QueuedRequest;
      if (this.stateValue === 'ready' && this.socket) {
        const id = this.dispatch(request);
        if (signal && id !== undefined) {
          cancel = () => {
            if (this.pending.delete(id)) reject(new Error('Request cancelled'));
          };
          signal.addEventListener('abort', cancel, { once: true });
        }
        return;
      }
      // Connecting or reconnecting: the call waits rather than failing, so a brief network blip
      // does not surface as an error in the UI.
      this.queue.push(request);
    });
    return signal ? result.finally(() => {
      if (cancel) signal.removeEventListener('abort', cancel);
    }) : result;
  }

  listen<T>(event: string, handler: (event: BackendEvent<T>) => void): UnlistenFn {
    const handlers = this.listeners.get(event) ?? new Set<EventHandler>();
    handlers.add(handler as EventHandler);
    this.listeners.set(event, handlers);
    return () => {
      handlers.delete(handler as EventHandler);
      if (handlers.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  private connect(): void {
    if (!this.token) {
      return;
    }
    this.clearReconnectTimer();
    this.dropConnection();
    this.setState(this.establishedOnce ? 'reconnecting' : 'connecting', this.errorValue);

    let socket: RemoteSocket;
    try {
      socket = this.createSocket(bridgeUrl());
    } catch (error) {
      this.errorValue = error instanceof Error ? error.message : String(error);
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    socket.onopen = () => this.handleOpen();
    socket.onmessage = (event) => this.handleFrame(event.data);
    socket.onclose = () => this.handleDisconnect();
    // A socket error is always followed by a close, which is where the retry is scheduled.
    socket.onerror = () => undefined;
  }

  private handleOpen(): void {
    if (!this.token) {
      this.dropConnection();
      return;
    }
    this.setState('authenticating', this.errorValue);
    // The server speaks first: nothing is sent until its challenge names the nonce the session
    // keys are derived from.
    this.pingTimer = setInterval(() => this.send({ type: 'ping' }), PING_INTERVAL_MS);
    this.restartIdleTimer();
  }

  private handleFrame(data: unknown): void {
    this.restartIdleTimer();
    let frame: RemoteServerFrame;
    try {
      frame = JSON.parse(String(data)) as RemoteServerFrame;
    } catch {
      // A frame this client cannot parse is not worth tearing the connection down for.
      return;
    }
    if (frame.type === 'sealed') {
      this.openSealed(frame);
      return;
    }
    if (this.sealed && !acceptsUnsealed(frame.type, this.stateValue)) {
      this.failSession(UNSEALED_FRAME_ERROR);
      return;
    }
    this.deliver(frame);
  }

  /** Acts on one frame, whether it arrived in the clear or came out of an envelope. */
  private deliver(frame: RemoteServerFrame): void {
    switch (frame.type) {
      case 'challenge':
        this.handleChallenge(frame.protocol, frame.nonceS, frame.sealedRequired ?? false);
        return;
      case 'ready':
        if (this.mail) {
          if (!this.sealed || !frame.mail || !frame.mail.resume || frame.mail.remainingMs <= 0) {
            this.handleAuthFailed('link_expired');
            return;
          }
          this.token = frame.mail.resume;
          this.mail.ready(frame.mail);
        } else if (frame.mail) {
          this.handleAuthFailed('link_forbidden');
          return;
        }
        this.readOnly = frame.readOnly === true;
        this.supportsSubscriptions = !this.mail && frame.terminalSubscriptions === true;
        this.handleReady();
        return;
      case 'auth-failed':
        this.handleAuthFailed(frame.reason);
        return;
      case 'result':
        this.settle(frame);
        return;
      case 'event':
        this.emit(frame.name, frame.payload);
        return;
      case 'resync':
        // The server dropped outbound frames for this connection; subscribers replay their state.
        this.emit(RESYNC_EVENT, undefined);
        return;
      default:
        return;
    }
  }

  /**
   * Answers the server's challenge.
   *
   * A page without WebCrypto — plain http — has no way to seal the session. On the local network
   * the server still takes the older frame, which carries the token in the clear. Anywhere a relay
   * or https is involved it does not, and the challenge says so before this page sends a byte:
   * **the token is withheld rather than sent and then refused**, because a refusal arrives only
   * after the token has already crossed the network and passed through the relay.
   */
  private handleChallenge(protocol: number, nonceS: string, sealedRequired: boolean): void {
    const token = this.token;
    const socket = this.socket;
    if (!token || !socket) {
      return;
    }
    if (protocol < SESSION_PROTOCOL_VERSION || !this.canSeal()) {
      if (sealedRequired || this.mail) {
        // Ends the way a rejected token does: reconnecting would fetch the same challenge and stop
        // again forever, and only reopening the page over HTTPS can get past it.
        this.handleAuthFailed(INSECURE_PAGE_ERROR);
        return;
      }
      this.writeFrame({ type: 'auth', token, clientId: runtimeClientId(), terminalSubscriptions: true });
      return;
    }
    negotiateSession(token, nonceS).then(
      (handshake) => {
        if (this.socket !== socket) {
          return;
        }
        // Installed before the frame goes out, because the server seals its `ready` reply with it.
        this.sealed = handshake.session;
        this.writeFrame({
          type: 'auth',
          protocol: SESSION_PROTOCOL_VERSION,
          clientId: runtimeClientId(),
          nonceC: handshake.nonceC,
          proof: handshake.proof,
          ...(this.mail ? { mailId: this.mail.id } : { terminalSubscriptions: true }),
        });
      },
      (error: unknown) => {
        if (this.socket === socket) {
          this.failSession(errorMessage(error));
        }
      },
    );
  }

  /** Opens one envelope and delivers what was inside it, in the order the counters were issued. */
  private openSealed(envelope: RemoteSealedEnvelope): void {
    const session = this.sealed;
    const socket = this.socket;
    if (!session) {
      this.failSession(UNEXPECTED_SEAL_ERROR);
      return;
    }
    session.open(envelope).then(
      (plaintext) => {
        if (this.socket !== socket) {
          return;
        }
        let frame: RemoteServerFrame;
        try {
          frame = JSON.parse(plaintext) as RemoteServerFrame;
        } catch {
          // The desktop holds the key, so an unreadable payload is version skew, not an attack.
          return;
        }
        if (frame.type === 'sealed') {
          this.failSession(NESTED_SEAL_ERROR);
          return;
        }
        this.deliver(frame);
      },
      (error: unknown) => {
        if (this.socket === socket) {
          this.failSession(errorMessage(error));
        }
      },
    );
  }

  /** Ends a connection whose frames broke the session envelope, and retries with fresh keys. */
  private failSession(message: string): void {
    this.errorValue = message;
    this.handleDisconnect();
  }

  private handleReady(): void {
    this.reconnectAttempt = 0;
    // The server starts opted-in sockets with no PTY output. Subscribe before queued reads
    // and reconnect handlers so live chunks cannot fall between the snapshot and the stream.
    if (this.supportsSubscriptions && this.terminalIds.length) {
      this.send({ type: 'terminal-subscriptions', terminalIds: this.terminalIds });
    }
    this.setState('ready', null);
    this.flushQueue();
    if (this.establishedOnce) {
      for (const handler of [...this.reconnectedHandlers]) {
        handler();
      }
      return;
    }
    this.establishedOnce = true;
  }

  private handleAuthFailed(reason: string): void {
    // A rejected token stays rejected, so retrying would only lock this address out of the server.
    this.token = null;
    this.clearReconnectTimer();
    this.dropConnection();
    this.rejectQueue(UNAUTHORIZED_ERROR);
    this.setState('unauthorized', reason || UNAUTHORIZED_ERROR);
  }

  private settle(frame: Extract<RemoteServerFrame, { type: 'result' }>): void {
    const request = this.pending.get(frame.id);
    if (!request) {
      return;
    }
    this.pending.delete(frame.id);
    if (frame.ok) {
      request.resolve(frame.value as never);
      return;
    }
    // Command errors pass through unchanged so callers see exactly what the desktop app sees.
    request.reject(frame.error);
  }

  private emit(name: string, payload: unknown): void {
    const handlers = this.listeners.get(name);
    if (!handlers) {
      return;
    }
    for (const handler of [...handlers]) {
      handler({ event: name, payload: payload as never });
    }
  }

  private dispatch(request: QueuedRequest): number | undefined {
    // Recheck after every handshake, including for calls queued during a reconnect.
    // A server refusal after the SMTP password crossed a v1 socket would be too late.
    if (
      request.command === 'email_notifications' &&
      (!this.sealed || remoteRuntimeInfo()?.secure === false)
    ) {
      request.reject('secure_connection_required');
      return;
    }
    const id = this.nextRequestId++;
    this.pending.set(id, request);
    this.send({ type: 'invoke', id, command: request.command, args: request.args });
    return id;
  }

  private flushQueue(): void {
    for (const request of this.queue.splice(0)) {
      if (NON_QUEUEABLE_COMMANDS.has(request.command)) {
        request.reject(new Error(DISCONNECTED_ERROR));
      } else {
        this.dispatch(request);
      }
    }
  }

  private rejectQueue(message: string): void {
    for (const request of this.queue.splice(0)) {
      request.reject(new Error(message));
    }
  }

  private rejectPending(message: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const request of pending) {
      request.reject(new Error(message));
    }
  }

  /**
   * Sends a frame, sealed once the session has keys.
   *
   * Sealing is asynchronous, so the writes are chained inside the session: the frames leave in the
   * order their counters were issued rather than in whatever order the cipher finished.
   */
  private send(frame: unknown): void {
    const session = this.sealed;
    const text = JSON.stringify(frame);
    if (!session) {
      this.write(text);
      return;
    }
    const socket = this.socket;
    session.seal(text).then(
      (sealed) => {
        if (this.socket === socket) {
          this.write(sealed);
        }
      },
      () => undefined,
    );
  }

  /** Writes a frame exactly as given; only the handshake uses it, before any key exists. */
  private writeFrame(frame: unknown): void {
    this.write(JSON.stringify(frame));
  }

  private write(text: string): void {
    try {
      this.socket?.send(text);
    } catch {
      // A socket that refuses a write is already closing; the close handler schedules the retry.
    }
  }

  /** Closes the current socket without letting its own close handler run a second time. */
  private dropConnection(): void {
    const socket = this.socket;
    this.socket = null;
    // The keys belong to this socket alone; the next connection derives a fresh pair.
    this.sealed = null;
    this.stopTimers();
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // Closing an already-closed socket is not worth reporting.
      }
    }
    this.rejectPending(DISCONNECTED_ERROR);
  }

  private handleDisconnect(): void {
    this.dropConnection();
    if (!this.token) {
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay =
      RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.setState(this.establishedOnce ? 'reconnecting' : 'connecting', this.errorValue);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, Math.round(delay * (0.8 + 0.4 * this.random())));
  }

  private restartIdleTimer(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => this.handleDisconnect(), IDLE_TIMEOUT_MS);
  }

  private stopTimers(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private setState(state: RemoteConnectionState, error: string | null): void {
    if (this.stateValue === state && this.errorValue === error) {
      return;
    }
    this.stateValue = state;
    this.errorValue = error;
    for (const handler of [...this.stateHandlers]) {
      handler(state, error);
    }
  }
}

let instance: RemoteBridgeClient | null = null;

/** The one client a remote session shares, connected with the token this browser holds. */
export function remoteBridgeClient(): RemoteBridgeClient {
  if (!instance) {
    instance = new RemoteBridgeClient();
    instance.setToken(resolveRemoteToken());
  }
  return instance;
}
