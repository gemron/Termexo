import { DestroyRef, inject, Injectable, NgZone, signal } from '@angular/core';

import { TerminalPromptCapture } from '../models/prompt-assets';
import { isApprovalLevel } from '../models/approval.models';
import { type ApprovalLevel, TerminalSession } from '../models/workspace.models';
import { REVERSE_TAB_SEQUENCE } from '../../terminal/terminal-key-sequences';
import { AgentPermissionsService } from './agent-permissions.service';
import { invoke, listen, UnlistenFn } from './backend-bridge';
import { RemoteConnectionService } from './remote-connection.service';
import { WorkbenchPreferencesService } from './workbench-preferences.service';
import { hasBackend, runtimeClientId, runtimeMode, workbenchWindowId } from './tauri-runtime';

interface TerminalOutputEvent {
  terminalId: string;
  runtimeRevision: number;
  data: string;
  /** Position in the terminal's output stream, used to drop what a replay already covered. */
  sequence?: number;
}

/** The size a terminal settled on, once every attached viewer's claim was considered. */
export interface TerminalResizedEvent {
  terminalId: string;
  cols: number;
  rows: number;
}

type TerminalGrid = Pick<TerminalResizedEvent, 'cols' | 'rows'>;

interface RemoteScreenView {
  grid(): TerminalGrid;
  readingHistory?(): boolean;
  /** Drop pending writes superseded by the snapshot and align the emulator before parsing it. */
  prepareSnapshot(grid?: TerminalGrid): void;
  refresh(): void;
}

function sameGrid(a: TerminalGrid, b: TerminalGrid): boolean {
  return a.cols === b.cols && a.rows === b.rows;
}

function validGrid({ cols, rows }: TerminalGrid): boolean {
  // Both dimensions are positive u16 values on the PTY.
  return [cols, rows].every((value) => Number.isInteger(value) && value > 0 && value <= 0xffff);
}

/** Emitted once when a terminal's process ends, however it ended. */
export interface TerminalExitEvent {
  terminalId: string;
  runtimeRevision: number;
  exitCode: number;
  success: boolean;
  intentional?: boolean;
}

/** What `create_terminal` reports back: whether it adopted a PTY that was already running. */
export interface TerminalStartResult {
  attached: boolean;
  runtimeRevision: number;
  /** The grid the PTY is running at, which a joining client must draw rather than its own fit. */
  cols: number;
  rows: number;
}

export type ScreenSyncState = 'loading' | 'ready' | 'retrying' | 'failed';

type ScreenRequest =
  | { kind: 'screen'; includeScrollback?: boolean }
  | { kind: 'history' }
  | { kind: 'resume'; stream: string; sequence: number };

/** The output a terminal has produced so far, plus the point that snapshot reaches. */
export interface ReadOnlyHandlers {
  sequence?: number;
  instanceId?: string;
  onRevalidated?(): void;
  onOutput(event: TerminalOutputEvent): void;
  onInvalidated(reason: 'restarted' | 'exited'): void;
}

interface ReadOnlyViewer extends ReadOnlyHandlers {
  revision: number;
  lastSequence: number;
}

export type TerminalRecovery = {
  kind: 'checking' | 'failed' | 'ended' | 'gap';
  liveRevision?: number;
};

export interface TerminalScrollback {
  instanceId?: string;
  /** ANSI screen for the negotiated PTY grid, a contiguous delta, or a separate text history. */
  data: string;
  sequence: number;
  runtimeRevision: number;
  /** Absent on older hosts, desktop scrollback and plain history. */
  grid?: TerminalGrid;
  stream?: string;
  delta?: boolean;
  historyRows?: number;
}

/** Clears the current line and parks the cursor at its start, ready for a redraw. */
const ERASE_LINE = '\x1b[2K\r';
/**
 * Wipes the screen and the scrollback above it, so a replay does not stack on what it replaces.
 *
 * A snapshot carries the lines that scrolled off as well as the visible grid, so clearing only
 * what is on screen would leave the previous replay's copy of that history standing above the
 * new one, and every resync would add another.
 */
const CLEAR_SCREEN = '\x1b[H\x1b[2J\x1b[3J';
// A full remote replacement may have missed the program leaving the alternate screen, disabling
// mouse tracking, or finishing an escape sequence. Cancel partial input and reset those modes.
const RESET_REMOTE_SCREEN = '\x18\x1bc';

export function replacesTerminalHistory(data: string): boolean {
  return data.startsWith(CLEAR_SCREEN) || data.startsWith(RESET_REMOTE_SCREEN);
}

/** All interactive coding agent terminals accept staged clipboard image paths via Ctrl+V. */
export function supportsDesktopImagePaste(agentType: TerminalSession['agentType']): boolean {
  return agentType !== 'shell';
}

const TERMINAL_OUTPUT_EVENT = 'terminal-output';
const TERMINAL_EXIT_EVENT = 'terminal-exit';
const TERMINAL_RESIZED_EVENT = 'terminal-resized';
/** Raised by the remote bridge when the server had to drop frames for this connection. */
const RESYNC_EVENT = 'resync';

/**
 * How long a redraw may be waited on before the terminal is released instead of held silent.
 *
 * Generous, because a redraw competes with the output the terminal is producing: reading a screen
 * out of the backend takes the same lock the reader takes for every chunk that arrives, and a busy
 * agent holds it often. This bounds the wait; it is not a deadline a healthy redraw approaches.
 */
const REPLAY_TIMEOUT_MS = 5_000;
const REMOTE_READ_TIMEOUTS = [8_000, 12_000, 18_000];
const REMOTE_RETRY_DELAYS = [600, 1_800];
const MAX_BUFFERED_CHARS = 512 * 1024;
/** Background desktop tabs still update task/status signals, without waking change detection at 60 fps. */
const HIDDEN_DESKTOP_UI_SYNC_DELAY_MS = 150;

/** A terminal the backend still has a process for. */
interface LiveTerminal {
  instanceId?: string;
  terminalId: string;
  runtimeRevision: number;
}

type TerminalRuntimeEvent = Pick<TerminalExitEvent, 'terminalId' | 'runtimeRevision'>;

/** Prevents delayed events from a replaced PTY from affecting its successor with the same id. */
export function terminalEventMatchesSession(
  event: TerminalRuntimeEvent,
  session: Pick<TerminalSession, 'id' | 'runtimeRevision'>,
): boolean {
  return (
    event.terminalId === session.id && event.runtimeRevision === (session.runtimeRevision ?? 0)
  );
}

/** The default colours a terminal is drawn in, as `#rrggbb`. */
export interface TerminalPalette {
  foreground: string;
  background: string;
}

interface TerminalStartRequest {
  environment?: Record<string, string>;
  terminalId: string;
  runtimeRevision: number;
  shell: string;
  workingDirectory: string;
  command?: string;
  hideInitialCommand?: boolean;
  accountLogin?: boolean;
  cols: number;
  rows: number;
  /** Which client these dimensions describe, so several viewers can share one PTY. */
  viewerId: string;
  agentType?: string;
  nativeSessionId?: string;
  accountProfileId?: string;
  profileId?: string;
  workspaceId?: string;
  approvalLevel?: ApprovalLevel;
}

/** One attached terminal view and how far through the output stream it has been fed. */
interface TerminalConnection {
  id: string;
  runtimeRevision: number;
  /** `replayed` marks history being redrawn, which must not be analysed a second time. */
  onOutput: (data: string, replayed: boolean) => void;
  /** Live output that arrived while a replay was in flight, held back to keep the order right. */
  buffered: TerminalOutputEvent[];
  replaying: boolean;
  lastSequence: number;
  /** Desktop-only visibility hint used to throttle UI sync for hidden background tabs. */
  desktopVisible: boolean;
  /** The redraw this terminal is already doing, so a second signal joins it rather than repeating it. */
  replayInFlight?: Promise<boolean>;
  remote?: {
    visible: boolean;
    initialized: boolean;
    stream?: string;
    instanceId?: string;
    validating?: boolean;
    needsVerification?: boolean;
    onSync?: (state: ScreenSyncState, historyRows?: number) => void;
    view?: RemoteScreenView;
    controller?: AbortController;
    retryTimer?: ReturnType<typeof setTimeout>;
    bufferedChars: number;
    syncAgain?: boolean;
  };
}

@Injectable({ providedIn: 'root' })
export class TerminalGatewayService {
  private readonly preferences = inject(WorkbenchPreferencesService);
  private readonly permissions = inject(AgentPermissionsService);
  private readonly remoteConnection = inject(RemoteConnectionService);
  private readonly zone = inject(NgZone);
  readonly recovery = signal<ReadonlyMap<string,TerminalRecovery>>(new Map());
  readonly revalidated = signal(0);
  private readonly attachOnNextStart = new Set<string>();
  private validation = 0;
  private reconnectListener?: UnlistenFn;
  private readonly connections = new Map<string, TerminalConnection>();
  private readonly readOnlyViewers = new Map<string, Set<ReadOnlyViewer>>();
  private readonly previewScreens = new Map<string, TerminalScrollback>();
  private viewerExitListener?: Promise<UnlistenFn>;
  private readonly starting = new Map<string, Promise<TerminalStartResult>>();
  /** Only large local writes need a queue. Remote input is already ordered by the host. */
  private readonly bulkWrites = new Map<string, { revision: number; promise: Promise<void> }>();
  private readonly closing = new Map<string, { operation: Promise<void>; preserveBaseline: boolean }>();
  private readonly browserListeners = new Map<string, (data: string) => void>();
  private readonly browserInputs = new Map<string, TerminalPromptCapture>();
  /** The one output subscription every terminal is dispatched from. */
  private outputListener?: Promise<UnlistenFn>;
  /** The redraw pass currently running, and whether a signal arrived while it ran. */
  private replayAllInFlight?: Promise<void>;
  private replayAllPending = false;
  private uiSyncHandle?: number;
  private uiSyncTimer?: ReturnType<typeof setTimeout>;
  private pageHidden = this.remoteConnection.mode === 'remote' && document.hidden;

  constructor() {
    if (hasBackend()) {
      void this.watchReplaySignals();
      document.addEventListener('visibilitychange', this.onPageVisibility);
      window.addEventListener('pagehide', this.onPageHide);
      window.addEventListener('pageshow', this.onPageVisibility);
    }
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', this.onPageVisibility);
      window.removeEventListener('pagehide', this.onPageHide);
      window.removeEventListener('pageshow', this.onPageVisibility);
      for (const connection of this.connections.values()) this.cancelReplay(connection);
      this.validation++;
      this.reconnectListener?.();
      this.connections.clear();
      this.readOnlyViewers.clear();
      void this.viewerExitListener?.then(stop => stop()).catch(() => undefined);
      this.updateSubscriptions();
      if (this.uiSyncHandle !== undefined) {
        cancelAnimationFrame(this.uiSyncHandle);
      }
      if (this.uiSyncTimer !== undefined) {
        clearTimeout(this.uiSyncTimer);
      }
      // Nothing depends on the unsubscribe succeeding — the app is going away with it.
      void this.outputListener?.then((unlisten) => unlisten()).catch(() => undefined);
    });
  }

  /**
   * Subscribes a terminal view to a PTY that may already be running.
   *
   * The subscription is installed before the scrollback is read so nothing produced in between is
   * lost: output that arrives from here on waits in a buffer until {@link replayInitial} has
   * written the history, and whatever the snapshot already covered is then dropped by sequence
   * number. The history is deliberately not written yet — the emulator is still at the size this
   * client guessed for itself, and parsing an agent's frames at the wrong width wraps them where
   * the agent never did. The caller settles the grid first and then asks for the replay.
   */
  async connect(
    terminalId: string,
    runtimeRevision: number,
    onOutput: (data: string, replayed: boolean) => void,
    onSync?: (state: ScreenSyncState, historyRows?: number) => void,
    view?: RemoteScreenView,
  ): Promise<UnlistenFn> {
    if (!hasBackend()) {
      if (this.previewScreens.get(terminalId)?.runtimeRevision !== runtimeRevision) {
        this.invalidateViewers(terminalId, 'restarted');
        this.previewScreens.set(terminalId, { data: '', sequence: 0, runtimeRevision });
      }
      this.browserListeners.set(terminalId, (data) => onOutput(data, false));
      return () => {
        this.browserListeners.delete(terminalId);
        this.browserInputs.delete(terminalId);
      };
    }

    const connection: TerminalConnection = {
      id: terminalId,
      runtimeRevision,
      onOutput,
      buffered: [],
      replaying: true,
      lastSequence: 0,
      desktopVisible: true,
      remote: this.remoteConnection.mode === 'remote'
        ? { visible: true, initialized: false, bufferedChars: 0, onSync, view }
        : undefined,
    };
    const previous = this.connections.get(terminalId);
    if (previous) this.cancelReplay(previous);
    this.connections.set(terminalId, connection);
    if (previous?.remote) this.updateSubscriptions();

    try {
      await this.ensureOutputListener();
    } catch (error) {
      if (this.connections.get(terminalId) === connection) this.connections.delete(terminalId);
      throw error;
    }

    return () => this.detach(connection);
  }

  private detach(connection: TerminalConnection): void {
    if (this.connections.get(connection.id) !== connection) return;
    this.cancelReplay(connection);
    this.connections.delete(connection.id);
    if (connection.remote) this.updateSubscriptions();
  }

  private updateSubscriptions(): void {
    if (this.remoteConnection.mode !== 'remote') return;
    this.remoteConnection.setTerminalSubscriptions(
      this.pageHidden ? [] : Array.from(new Set([
        ...[...this.connections.values()].filter(({ id, remote }) => remote?.visible && remote.initialized && this.recovery().get(id)?.kind !== 'ended').map(({ id }) => id),
        ...this.readOnlyViewers.keys(),
      ])),
    );
  }

  private readonly onPageHide = (): void => this.setPageHidden(true);
  private readonly onPageVisibility = (): void => this.setPageHidden(document.hidden);

  /** A back/forward cache restore may signal pageshow as well as visibilitychange. */
  setPageHidden(hidden: boolean): void {
    if (this.remoteConnection.mode !== 'remote' || this.pageHidden === hidden) return;
    this.pageHidden = hidden;
    if (this.pageHidden) {
      this.validation++;
      this.updateSubscriptions();
      for (const connection of this.connections.values()) this.cancelReplay(connection);
    } else {
      void this.revalidateRemote();
    }
  }

  setDesktopVisible(terminalId: string, visible: boolean): void {
    const connection = this.connections.get(terminalId);
    if (!connection || connection.remote) return;
    connection.desktopVisible = visible;
  }

  setVisible(terminalId: string, visible: boolean): void {
    const connection = this.connections.get(terminalId);
    const remote = connection?.remote;
    if (!connection || !remote || remote.visible === visible) return;
    remote.visible = visible;
    if (!remote.initialized || this.pageHidden) return;
    this.updateSubscriptions();
    if (visible) {
      void this.replay(connection, true, true);
    } else {
      this.cancelReplay(connection);
    }
  }

  /**
   * Writes the history a terminal missed, once its grid matches the PTY's.
   *
   * Must be called for every {@link connect}, including when the launch it was waiting on failed:
   * the buffer that {@link connect} started filling is only released here, and output held in it
   * would otherwise never reach the screen.
   */
  async replayInitial(terminalId: string): Promise<void> {
    const connection = this.connections.get(terminalId);
    if (connection) {
      if (connection.remote) {
        connection.remote.initialized = true;
        this.updateSubscriptions();
      }
      await this.replay(connection, false);
    }
  }

  /**
   * Draws one terminal again from the backend's screen, replacing what it is showing.
   *
   * A grid change is not something an emulator can absorb on its own. What is on screen was drawn
   * for the old width by a program that positions itself in columns, and rewrapping those frames
   * produces something the program never drew — the agent then redraws its live region over the
   * misplaced remains. The backend re-lays its own screen out whenever the PTY's grid moves, so
   * asking it again is the only thing that puts the two back in step.
   */
  async redraw(terminalId: string): Promise<void> {
    const connection = this.connections.get(terminalId);
    if (connection) {
      if (connection.remote) {
        // A previous read was for another grid. Its response cannot satisfy this redraw.
        connection.remote.stream = undefined;
        this.cancelReplay(connection);
      }
      await this.replay(connection, true);
    }
  }

  /** Loads the host's full ANSI scrollback into the live remote terminal on demand. */
  async loadScrollback(terminalId: string): Promise<boolean> {
    const connection = this.connections.get(terminalId);
    if (!connection?.remote?.visible || !connection.remote.initialized || this.pageHidden) {
      return false;
    }
    connection.remote.stream = undefined;
    this.cancelReplay(connection);
    return this.replay(connection, true, false, 0, true);
  }

  /**
   * Reads the backend's rendered ANSI screen snapshot without attaching or resizing the PTY.
   * Used by the terminal switcher on remote/mobile clients where hidden tabs attach lazily.
   */
  async readScreenPreview(terminalId: string): Promise<string | null> {
    if (!hasBackend()) {
      return null;
    }
    try {
      const scrollback = await this.readScreenSnapshot(terminalId);
      return scrollback.data || null;
    } catch {
      return null;
    }
  }

  async readScreenSnapshot(terminalId: string): Promise<TerminalScrollback> {
    if (!hasBackend()) {
      const snapshot = this.previewScreens.get(terminalId);
      if (!snapshot) throw new Error('No active preview terminal');
      return snapshot;
    }
    return this.readScrollback(terminalId, { kind: 'screen', includeScrollback: false });
  }

  /** Fans out output without creating a connection, acquiring a viewport or registering an input handler. */
  async observeReadOnly(terminalId: string, revision: number, handlers: ReadOnlyHandlers): Promise<UnlistenFn> {
    const viewer: ReadOnlyViewer = { ...handlers, revision, lastSequence: handlers.sequence ?? 0 };
    const viewers = this.readOnlyViewers.get(terminalId) ?? new Set<ReadOnlyViewer>();
    viewers.add(viewer);
    this.readOnlyViewers.set(terminalId, viewers);
    const stop = () => {
      if (!viewers.delete(viewer) || viewers.size || this.readOnlyViewers.get(terminalId) !== viewers) return;
      this.readOnlyViewers.delete(terminalId);
      this.updateSubscriptions();
    };
    try {
      if (hasBackend()) {
        await Promise.all([
          this.ensureOutputListener(),
          this.viewerExitListener ??= this.onExit(event =>
            this.invalidateViewers(event.terminalId, 'exited', event.runtimeRevision)
          ).catch(error => { this.viewerExitListener = undefined; throw error; }),
        ]);
      }
      this.updateSubscriptions();
      return stop;
    } catch (error) {
      stop();
      throw error;
    }
  }

  private invalidateViewers(id: string, reason: 'restarted' | 'exited', revision?: number, instanceId?: string): void {
    const viewers = this.readOnlyViewers.get(id);
    if (!viewers) return;
    for (const viewer of [...viewers]) {
      const replaced = viewer.instanceId && instanceId && viewer.instanceId !== instanceId;
      if (!replaced && revision != null && (reason === 'exited' ? viewer.revision !== revision : viewer.revision === revision)) continue;
      viewers.delete(viewer);
      viewer.onInvalidated(reason);
    }
    if (!viewers.size) {
      this.readOnlyViewers.delete(id);
      this.updateSubscriptions();
    }
  }

  private notifyViewers(event: TerminalOutputEvent): void {
    const viewers = this.readOnlyViewers.get(event.terminalId);
    if (!viewers || this.pageHidden) return;
    this.invalidateViewers(event.terminalId, 'restarted', event.runtimeRevision);
    for (const viewer of viewers) {
      if (viewer.revision !== event.runtimeRevision || event.sequence == null || event.sequence <= viewer.lastSequence) continue;
      viewer.lastSequence = event.sequence;
      viewer.onOutput(event);
    }
  }

  /** History is a standalone text snapshot. Reading it never pauses or rewrites the live PTY. */
  async readHistory(terminalId: string, controller: AbortController): Promise<string> {
    const connection = this.connections.get(terminalId);
    if (!connection?.remote?.visible) return '';
    const result = await this.readScrollback(terminalId, { kind: 'history' }, 20_000, controller);
    if (this.connections.get(terminalId) !== connection || result.runtimeRevision !== connection.runtimeRevision) {
      return '';
    }
    return result.data;
  }

  private async readScrollback(
    terminalId: string,
    request: ScreenRequest | undefined,
    timeout = REPLAY_TIMEOUT_MS,
    controller = new AbortController(),
  ): Promise<TerminalScrollback> {
    const remote = this.remoteConnection.mode === 'remote';
    return this.withReplayTimeout(
      invoke<TerminalScrollback>(
        'read_terminal_scrollback',
        request ? { terminalId, request } : { terminalId },
        remote ? controller.signal : undefined,
      ),
      timeout,
      controller,
    );
  }

  /**
   * Subscribes to the output stream once for the whole app, rather than once per terminal.
   *
   * The backend raises one event per PTY read for every terminal, so a listener per terminal made
   * each event wake every open terminal and deserialise its payload again — quadratic in the number
   * of terminals, and the reason typing stuttered while an agent was producing output. The single
   * listener dispatches by id instead.
   *
   * It stays registered for the life of the app: terminals come and go through `connections`, and
   * re-registering on the last disconnect would only trade this cost for a reconnect race.
   */
  private async ensureOutputListener(): Promise<void> {
    // Outside Angular: an agent writing output would otherwise run change detection over the whole
    // workbench for every chunk it produces. What the output does move on screen is flushed once a
    // frame by `scheduleUiSync`.
    const pending = (this.outputListener ??= this.zone.runOutsideAngular(() =>
      listen<TerminalOutputEvent>(TERMINAL_OUTPUT_EVENT, (event) =>
        this.handleOutput(event.payload),
      ),
    ));
    try {
      await pending;
    } catch (error) {
      // A failed first subscription must not poison every later reconnect with the same rejection.
      if (this.outputListener === pending) this.outputListener = undefined;
      throw error;
    }
  }

  /**
   * Runs one change detection per frame for visible terminals, and coalesces hidden desktop
   * background output so busy background agents never drive whole-workbench change detection at
   * 60 fps.
   */
  private scheduleUiSync(urgent = true): void {
    if (this.uiSyncHandle !== undefined) {
      return;
    }
    if (urgent) {
      if (this.uiSyncTimer !== undefined) {
        clearTimeout(this.uiSyncTimer);
        this.uiSyncTimer = undefined;
      }
      this.uiSyncHandle = requestAnimationFrame(() => {
        this.uiSyncHandle = undefined;
        this.zone.run(() => undefined);
      });
      return;
    }
    if (this.uiSyncTimer !== undefined) {
      return;
    }
    this.uiSyncTimer = setTimeout(() => {
      this.uiSyncTimer = undefined;
      this.scheduleUiSync(true);
    }, HIDDEN_DESKTOP_UI_SYNC_DELAY_MS);
  }

  /**
   * Listens for terminals whose process ended.
   *
   * This is the only signal that a launch failed: a missing executable, a rejected key, or a CLI
   * that exits at once all leave a terminal that produced no output and never will.
   */
  async onExit(handler: (event: TerminalExitEvent) => void): Promise<UnlistenFn> {
    if (!hasBackend()) {
      // The emulated browser shell has no process to outlive.
      return () => undefined;
    }
    return listen<TerminalExitEvent>(TERMINAL_EXIT_EVENT, (event) => handler(event.payload));
  }

  /**
   * Listens for the size a terminal settled on once every viewer's claim was considered.
   *
   * The emulator has to follow this rather than its own fit: the PTY is shared, so it is only ever
   * as wide as the narrowest client watching.
   */
  async onResized(handler: (event: TerminalResizedEvent) => void): Promise<UnlistenFn> {
    if (!hasBackend()) {
      return () => undefined;
    }
    return listen<TerminalResizedEvent>(TERMINAL_RESIZED_EVENT, (event) => handler(event.payload));
  }

  /** A view whose initial attachment failed can try again when the bridge returns. */
  onReconnected(handler: () => void): UnlistenFn {
    return this.remoteConnection.onReconnected(handler);
  }

  start(
    session: TerminalSession,
    cols: number,
    rows: number,
    workspaceId?: string,
  ): Promise<TerminalStartResult> {
    if (this.closing.has(session.id)) return Promise.reject(new Error('Terminal is closing'));
    const pending = this.starting.get(session.id);
    if (pending) return pending;
    const operation = this.startRuntime(session, cols, rows, workspaceId).finally(() => {
      if (this.starting.get(session.id) === operation) this.starting.delete(session.id);
    });
    this.starting.set(session.id, operation);
    return operation;
  }

  // Existing panes must never start (or resurrect) a PTY, including after a reconnect.
  // A task explicitly launched from this window can still create its own new terminal.
  private readonly newPaneTerminals = new Set<string>();

  allowNewPaneTerminal(terminalId: string): void {
    this.newPaneTerminals.add(terminalId);
  }

  isPaneAttachment(terminalId: string): boolean {
    return !!workbenchWindowId() && !this.newPaneTerminals.has(terminalId);
  }

  private async startRuntime(
    session: TerminalSession,
    cols: number,
    rows: number,
    workspaceId?: string,
  ): Promise<TerminalStartResult> {
    const request: TerminalStartRequest = {
      environment: this.preferences.launchEnvironment(session),
      terminalId: session.id,
      runtimeRevision: session.runtimeRevision ?? 0,
      shell: session.shell,
      workingDirectory: session.workingDirectory,
      command: session.command,
      accountLogin: session.accountLogin,
      hideInitialCommand: session.agentType !== 'shell' && !!session.command,
      cols,
      rows,
      viewerId: runtimeClientId(),
      // Carried so a reconnecting terminal can rebuild the launch environment, which the backend
      // hands out once and loses on restart. Without them it would start as the default account.
      agentType: session.agentType,
      nativeSessionId: session.nativeSessionId,
      accountProfileId: session.accountProfileId,
      profileId: session.profileId,
      workspaceId,
      // The PTY API only accepts the shared levels. Claude-specific options are
      // already part of the prepared command (or deliberately omitted for native).
      approvalLevel: isApprovalLevel(session.approvalLevel) ? session.approvalLevel : undefined,
    };

    if (hasBackend()) {
      const connection = this.connections.get(session.id);
      const attachOnly = this.remoteConnection.readOnly() || this.isPaneAttachment(session.id) || this.attachOnNextStart.has(session.id);
      const result = attachOnly
        ? await invoke<TerminalStartResult>('attach_terminal', { terminalId: session.id })
        : await invoke<TerminalStartResult>('create_terminal', { request });
      this.attachOnNextStart.delete(session.id);
      this.newPaneTerminals.delete(session.id);
      const runtimeRevision = result?.runtimeRevision ?? request.runtimeRevision;
      if (
        connection &&
        this.connections.get(session.id) === connection &&
        connection.runtimeRevision !== runtimeRevision
      ) {
        connection.runtimeRevision = runtimeRevision;
        connection.lastSequence = 0;
        connection.buffered = connection.buffered.filter(
          (event) => event.runtimeRevision === runtimeRevision,
        );
      }
      return {
        attached: result?.attached === true,
        runtimeRevision,
        cols: result?.cols || cols,
        rows: result?.rows || rows,
      };
    }

    const prompt = this.browserPrompt(session);
    this.emit(
      session.id,
      [
        '\u001b[38;2;88;199;160mTermexo browser runtime\u001b[0m',
        `Workspace: ${session.workingDirectory}`,
        `Agent: ${session.name}  Model: ${session.model}`,
        'Install Rust and run `npm run tauri:dev` for a real PTY.',
        '',
        prompt,
      ].join('\r\n'),
    );
    return { attached: false, runtimeRevision: request.runtimeRevision, cols, rows };
  }

  async write(session: TerminalSession, data: string, options?: { guardRuntimeRevision?: boolean }): Promise<void> {
    if (this.inputBlocked(session.id)) throw Object.assign(new Error('workbench.offline'),{notSent:true});
    if (this.remoteConnection.readOnly()) return;
    const modeKey = (data === REVERSE_TAB_SEQUENCE && (session.agentType === 'claude' || session.agentType === 'grok')) ||
      (session.agentType === 'grok' && data === '\x0f'); // Ctrl+O in Grok Build
    if (hasBackend()) {
      const previous = this.bulkWrites.get(session.id);
      const runtimeRevision = session.runtimeRevision ?? 0;
      const pending = previous?.revision === runtimeRevision ? previous.promise : undefined;
      if (pending || ((options?.guardRuntimeRevision || data.length >= 4096) && runtimeMode() === 'desktop')) {
        const terminalId = session.id;
        // A paste is a single PTY write, even for multi-megabyte clipboard contents. Keys
        // pressed afterwards must not race it or reach a different launch after a restart.
        const write = () => this.sendTerminalInput(session, data, modeKey, runtimeRevision);
        const operation = pending ? pending.then(write) : write();
        this.bulkWrites.set(terminalId, { revision: runtimeRevision, promise: operation });
        try {
          await operation;
        } finally {
          if (this.bulkWrites.get(terminalId)?.promise === operation) this.bulkWrites.delete(terminalId);
        }
        return;
      }
      await this.sendTerminalInput(session, data, modeKey);
      return;
    }

    if (modeKey) this.permissions.beginModeSwitch(session);
    this.handleBrowserInput(session, data);
  }

  private sendTerminalInput(session: TerminalSession, data: string, modeKey: boolean, runtimeRevision?: number) {
    // Desktop keyboard and touch shortcuts share this path. Mark the switch when a queued
    // key actually leaves, before a fast redraw can arrive.
    const rollback = modeKey ? this.permissions.beginModeSwitch(session) : undefined;
    const terminalId = session.id;
    const sent = runtimeRevision === undefined
      ? invoke<void>('write_terminal', { terminalId, data,
          ...(runtimeMode() === 'remote' ? {runtimeRevision:session.runtimeRevision ?? 0} : {}) })
      : invoke<void>('write_terminal_bulk', { terminalId, runtimeRevision, data });
    if (!rollback) return sent;
    return sent.catch(error => {
      rollback();
      throw error;
    });
  }

  async pasteImage(session: TerminalSession, runtimeRevision: number, imageBase64: string): Promise<string | null> {
    const mode = runtimeMode();
    const supported =
      mode === 'remote' ||
      (mode === 'desktop' && supportsDesktopImagePaste(session.agentType) && !session.commonActionId);
    if (this.inputBlocked(session.id) || !supported || this.remoteConnection.readOnly() || session.accountLogin) {
      throw new Error('Image paste is unavailable in this terminal');
    }
    return invoke<string | null>('paste_terminal_image', {
      terminalId: session.id,
      runtimeRevision,
      imageBase64,
      shellArgument: session.agentType === 'shell',
    });
  }

  /** A local shortcut can use Windows bitmap formats that WebView2 does not expose. */
  async pasteWindowsClipboardImage(
    session: TerminalSession, runtimeRevision: number,
  ): Promise<{ name: string; png: string } | null> {
    if (runtimeMode() !== 'desktop' || !supportsDesktopImagePaste(session.agentType) ||
        this.remoteConnection.readOnly() || session.accountLogin || session.commonActionId) {
      throw new Error('Local clipboard image paste is unavailable in this terminal');
    }
    return invoke<{ name: string; png: string } | null>('paste_windows_clipboard_image', {
      terminalId: session.id, runtimeRevision,
    });
  }

  /**
   * Reports what this window can display.
   *
   * The agent draws for one grid, so the terminal's size belongs to whichever view the user is
   * working in: `claim` marks that view and hands it the terminal. A report without it only counts
   * when this client already owns the terminal, which is how a background window relaying out
   * itself leaves the one in use alone.
   */
  async resize(terminalId: string, cols: number, rows: number, claim = false): Promise<void> {
    // A debounced fit can fire after the phone has already left the foreground.
    if (this.pageHidden || this.remoteConnection.readOnly() || this.inputBlocked(terminalId)) return;
    if (hasBackend()) {
      await invoke('resize_terminal', {
        terminalId,
        viewerId: runtimeClientId(),
        cols,
        rows,
        claim,
      });
    }
  }

  /**
   * Tells the backend the colours a terminal is drawn in, which the PTY answers colour queries with.
   *
   * Left to the viewers, every window showing the terminal answered Codex's query, and any answer
   * after the first — or one that crossed the relay too late — was typed into its prompt as
   * `]11;rgb:…`. The browser preview has no program to ask.
   */
  async setPalette(terminalId: string, palette: TerminalPalette): Promise<void> {
    if (this.remoteConnection.readOnly()) return;
    if (hasBackend()) {
      await invoke('set_terminal_palette', {
        terminalId,
        foreground: palette.foreground,
        background: palette.background,
      });
    }
  }

  /**
   * The terminals whose process is still running, mapped to the launch that is running.
   *
   * Loading is not the same as starting: a reloaded window and a second client both arrive at a
   * backend whose terminals are still working, and relaunching those would kill the agents in
   * them. Empty without a backend, where nothing is running to begin with.
   */
  async liveTerminals(): Promise<Map<string, number>> {
    if (!hasBackend()) {
      return new Map();
    }
    try {
      const live = await invoke<LiveTerminal[]>('list_live_terminals');
      return new Map(live.map((terminal) => [terminal.terminalId, terminal.runtimeRevision]));
    } catch (error) {
      // Treated as nothing running, which restores terminals the way every release before this
      // one did rather than leaving the workbench with terminals it refuses to start.
      console.warn('Unable to read the running terminals.', error);
      return new Map();
    }
  }

  /** Opens an address a terminal printed, in the default browser on the machine running the PTY. */
  async openUrl(url: string): Promise<void> {
    await invoke('open_terminal_url', { url });
  }

  /**
   * Opens a file or folder a terminal printed.
   *
   * The working directory travels with it because most of what an agent prints is relative to
   * where it was standing, and only the backend knows whether the result is really there.
   */
  async openPath(path: string, workingDirectory?: string): Promise<void> {
    await invoke('open_terminal_path', { path, workingDirectory });
  }

  /** Opens the directory's contents in the file manager on the machine running the PTY. */
  async openDirectory(path: string): Promise<void> {
    await invoke('open_directory', { path });
  }

  /** Only the local host can verify PowerShell's exit signal. Never fall back to a blind close. */
  async finishCodexUpdate(terminalId: string, runtimeRevision: number): Promise<boolean> {
    if (runtimeMode() !== 'desktop' || this.remoteConnection.readOnly() ||
        this.closing.has(terminalId) || this.starting.has(terminalId)) return false;
    const finished = await invoke<boolean>('finish_codex_update', { terminalId, runtimeRevision });
    if (finished) {
      const connection = this.connections.get(terminalId);
      if (connection?.runtimeRevision === runtimeRevision) this.detach(connection);
    }
    return finished;
  }

  close(terminalId: string, preserveRepositoryBaseline = false): Promise<void> {
    if (this.remoteConnection.readOnly()) return Promise.resolve();
    const pending = this.closing.get(terminalId);
    if (pending) {
      // A permanent close still has to clear the baseline if a model-switch close kept it.
      return pending.operation.then(() => {
        if (!preserveRepositoryBaseline && pending.preserveBaseline)
          return this.close(terminalId, false);
        return undefined;
      });
    }
    const operation = this.closeRuntime(terminalId, preserveRepositoryBaseline).finally(() => {
      if (this.closing.get(terminalId)?.operation === operation) this.closing.delete(terminalId);
    });
    this.closing.set(terminalId, { operation, preserveBaseline: preserveRepositoryBaseline });
    return operation;
  }

  private async closeRuntime(terminalId: string, preserveRepositoryBaseline: boolean): Promise<void> {
    // A failed start can still leave a partially created PTY. Its caller handles the launch
    // error; closing must finish cleanup even in that case, and must not race a pending spawn.
    await this.starting.get(terminalId)?.catch(() => undefined);
    if (hasBackend()) {
      try {
        await invoke('close_terminal', { terminalId, preserveRepositoryBaseline });
      } catch (error) {
        // Older hosts report a duplicate close as an error. Never suppress real I/O or RPC errors.
        const message = error instanceof Error ? error.message : String(error);
        if (message !== `terminal ${terminalId} was not found`) throw error;
      }
    }
    const connection = this.connections.get(terminalId);
    if (connection) this.detach(connection);
    this.invalidateViewers(terminalId, 'exited');
    this.previewScreens.delete(terminalId);
    this.browserListeners.delete(terminalId);
    this.browserInputs.delete(terminalId);
  }

  /**
   * Redraws every attached terminal, coalescing the signals that arrive while one redraw runs.
   *
   * Resyncs come in bursts: the server raises one per gap it had to leave, and a client that is
   * still settling after a reload leaves several. Letting each one start its own pass asked the
   * backend for the same snapshot repeatedly and wrote every answer to the same terminal, which
   * drew the screen twice over and released the buffered live output alongside each copy.
   *
   * The compounding part is worse than the duplication. Every extra copy is work the UI thread
   * must finish before it can read the socket again, and falling behind the socket is exactly what
   * raises the next resync — the signal and its own remedy feed each other until the window stops
   * responding. One pass at a time, with a later signal folded into a single follow-up, is what
   * breaks that loop.
   */
  private updateRecovery(id:string, value?: TerminalRecovery):void {
    this.recovery.update(current => {
      if (!value && !current.has(id)) return current;
      const next = new Map(current);
      if (value) next.set(id,value);
      else next.delete(id);
      return next;
    });
  }

  inputBlocked(id:string):boolean {
    const notice = this.recovery().get(id);
    return this.remoteConnection.mode === 'remote' &&
      (this.pageHidden || !!this.remoteConnection.disconnected?.() || (!!notice && notice.kind !== 'gap'));
  }

  /** Entering from a read-only preview may only attach to the displayed host process. */
  requireAttachment(id:string):void {
    if(this.remoteConnection.mode==='remote' && !this.connections.has(id)) this.attachOnNextStart.add(id);
  }

  acknowledgeRecovery(id:string):void {
    const record = this.recovery().get(id);
    if (record?.kind === 'ended' && record.liveRevision != null) this.attachOnNextStart.add(id);
    this.updateRecovery(id);
  }

  private ended(connection:TerminalConnection, liveRevision?:number):void {
    this.cancelReplay(connection);
    this.updateRecovery(connection.id,{kind:'ended',liveRevision});
    this.invalidateViewers(connection.id,liveRevision == null ? 'exited':'restarted');
    this.updateSubscriptions();
  }

  /** Verify every attached process before replaying or allowing input. Reconnects
   * and foreground restores share this path, including still-ready xterm views. */
  async revalidateRemote():Promise<void> {
    if (this.remoteConnection.mode !== 'remote') return this.replayAll();
    if (this.pageHidden || this.remoteConnection.disconnected?.()) return;
    const pass = ++this.validation;
    const connections = [...this.connections.values()].filter(c => c.remote?.initialized);
    for (const connection of connections) {
      this.cancelReplay(connection);
      connection.replaying = true;
      connection.remote!.validating = true;
      if (this.recovery().get(connection.id)?.kind !== 'ended') this.updateRecovery(connection.id,{kind:'checking'});
    }
    this.updateSubscriptions();
    const current = () => pass === this.validation && !this.pageHidden && !this.remoteConnection.disconnected?.();
    let live:Map<string,LiveTerminal>|undefined;
    try {
      const entries = await invoke<LiveTerminal[]>('list_live_terminals');
      if (Array.isArray(entries) && entries.every(item => typeof item?.terminalId === 'string')) {
        live = new Map(entries.map(item => [item.terminalId,item]));
      }
    } catch (error) {
      if (!current()) return;
      if (!/not found|unsupported|unknown command|不支持/i.test(String(error))) {
        for (const connection of connections) {
          if (this.connections.get(connection.id) !== connection) continue;
          this.cancelReplay(connection);
          if (this.recovery().get(connection.id)?.kind !== 'ended') this.updateRecovery(connection.id,{kind:'failed'});
        }
        return;
      }
    }
    if (!current()) return;
    for (const id of this.readOnlyViewers.keys()) {
      const host = live?.get(id);
      if (live && !host) this.invalidateViewers(id,'exited');
      else if (host?.runtimeRevision != null) this.invalidateViewers(id,'restarted',host.runtimeRevision,host.instanceId);
      // A quiet process may never emit again after a missed chunk. Refresh its screen once.
      for (const viewer of this.readOnlyViewers.get(id) ?? []) viewer.onRevalidated?.();
    }
    const reload:Promise<boolean>[] = [];
    for (const connection of connections) {
      if (this.connections.get(connection.id) !== connection) continue;
      const remote = connection.remote!;
      remote.validating = false;
      const host = live?.get(connection.id);
      if (this.recovery().get(connection.id)?.kind === 'ended' ||
          (live && !host) || (host?.runtimeRevision != null && host.runtimeRevision !== connection.runtimeRevision) ||
          (remote.instanceId && host?.instanceId && remote.instanceId !== host.instanceId)) {
        this.ended(connection,host?.runtimeRevision);
        continue;
      }
      remote.needsVerification = true;
      if (host?.runtimeRevision == null) remote.stream = undefined;
      if (remote.visible) reload.push(this.replay(connection,true,true));
      else this.cancelReplay(connection);
    }
    this.updateSubscriptions();
    this.revalidated.update(n => n + 1);
    await Promise.all(reload);
  }

  async replayAll(): Promise<void> {
    if (this.replayAllInFlight) {
      this.replayAllPending = true;
      return this.replayAllInFlight;
    }
    this.replayAllInFlight = Promise.all(
      [...this.connections.values()].map((connection) => this.replay(connection, true, true)),
    ).then(() => undefined);
    try {
      await this.replayAllInFlight;
    } finally {
      this.replayAllInFlight = undefined;
    }
    if (this.replayAllPending) {
      this.replayAllPending = false;
      await this.replayAll();
    }
  }

  /** Replays after the output stream was interrupted, whichever way it was interrupted. */
  private async watchReplaySignals(): Promise<void> {
    const stop = this.remoteConnection.onReconnected(() => void this.revalidateRemote());
    this.reconnectListener = stop;
    await listen(RESYNC_EVENT, () => void this.replayAll());
  }

  private handleOutput(payload: TerminalOutputEvent): void {
    const kind = this.recovery().get(payload.terminalId)?.kind;
    if (kind === 'ended' || kind === 'failed') return;
    if (kind !== 'checking') this.notifyViewers(payload);
    const connection = this.connections.get(payload.terminalId);
    if (!connection || !terminalEventMatchesSession(payload, connection)) {
      return;
    }
    const remote = connection.remote;
    if (remote && (this.pageHidden || !remote.visible || !remote.initialized ||
        ((remote.validating || remote.needsVerification) && !connection.replaying))) return;
    if (!connection.replaying && remote?.stream && (payload.sequence ?? 0) > connection.lastSequence + 1) {
      // Some transports can lose an output event without dropping the connection.
      void this.replay(connection, true, true);
    }
    if (connection.replaying) {
      connection.buffered.push(payload);
      if (remote) {
        remote.bufferedChars += payload.data.length;
        if (remote.bufferedChars >= MAX_BUFFERED_CHARS || connection.buffered.length >= 1024) {
          if (remote.validating || remote.needsVerification) {
            connection.buffered.length = 0;
            remote.bufferedChars = 0;
            remote.syncAgain = true;
          } else this.releaseBuffered(connection);
        }
      }
      return;
    }
    this.deliver(connection, payload);
  }

  private deliver(connection: TerminalConnection, payload: TerminalOutputEvent): void {
    const sequence = payload.sequence ?? 0;
    if (sequence > 0) {
      if (sequence <= connection.lastSequence) {
        // Already covered by the replayed scrollback.
        return;
      }
      connection.lastSequence = sequence;
    }
    connection.onOutput(payload.data, false);
    this.scheduleUiSync(connection.desktopVisible);
  }

  private releaseBuffered(connection: TerminalConnection): void {
    connection.replaying = false;
    const remote = connection.remote;
    if (remote) remote.bufferedChars = 0;
    const buffered = connection.buffered.splice(0);
    if (this.connections.get(connection.id) !== connection) return;
    if (remote?.validating || remote?.needsVerification || this.recovery().get(connection.id)?.kind === 'ended') return;
    for (const payload of buffered) {
      if (remote?.stream && (payload.sequence ?? 0) > connection.lastSequence + 1) {
        // A gap inside the buffer cannot be used as a resume cursor.
        remote.stream = undefined;
        remote.syncAgain = true;
      }
      this.deliver(connection, payload);
    }
    this.scheduleUiSync(connection.desktopVisible);
  }

  private cancelReplay(connection: TerminalConnection): void {
    const remote = connection.remote;
    if (!remote) return;
    clearTimeout(remote.retryTimer);
    remote.controller?.abort();
    remote.controller = undefined;
    remote.syncAgain = false;
    remote.bufferedChars = 0;
    connection.buffered.length = 0;
    connection.replaying = false;
    connection.replayInFlight = undefined;
  }

  /**
   * Redraws one terminal, joining the redraw already running rather than starting a second.
   *
   * `replayInitial` and a resync can reach the same terminal at once, and two passes over one
   * connection corrupt it rather than merely repeating work: each releases `buffered` when it
   * finishes, so live output held for the first pass is delivered in the middle of the second
   * one's history, and each writes its own `lastSequence`, which decides what is dropped as
   * already-seen.
   */
  private replay(
    connection: TerminalConnection,
    clearScreen: boolean,
    resume = false,
    attempt = 0,
    includeScrollback = false,
  ): Promise<boolean> {
    const remote = connection.remote;
    if (remote && (this.pageHidden || !remote.visible || !remote.initialized || remote.validating ||
        this.recovery().get(connection.id)?.kind === 'ended')) return Promise.resolve(false);
    if (connection.replayInFlight) {
      if (remote && resume) remote.syncAgain = true;
      return connection.replayInFlight;
    }
    const operation = this.replayOnce(connection, clearScreen, resume, attempt, includeScrollback).finally(() => {
      if (connection.replayInFlight !== operation) return;
      connection.replayInFlight = undefined;
      if (remote?.syncAgain) {
        remote.syncAgain = false;
        void this.replay(connection, true, true);
      }
    });
    connection.replayInFlight = operation;
    return operation;
  }

  private async replayOnce(
    connection: TerminalConnection,
    clearScreen: boolean,
    resume: boolean,
    attempt: number,
    includeScrollback = false,
  ): Promise<boolean> {
    const remote = connection.remote;
    const controller = new AbortController();
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const base = connection.lastSequence;
    const initialGrid = remote?.view?.grid();
    const request: ScreenRequest = resume && remote?.stream
      ? { kind: 'resume', stream: remote.stream, sequence: base }
      : includeScrollback
        ? { kind: 'screen', includeScrollback: true }
        : { kind: 'screen' };
    connection.replaying = true;
    if (remote) {
      clearTimeout(remote.retryTimer);
      remote.controller = controller;
      if (!attempt) remote.onSync?.('loading');
      // Stop holding live output at five seconds, but allow a slow, still-current screen
      // to arrive afterwards. An idle terminal might never send another live event.
      releaseTimer = setTimeout(() => {
        if (remote.controller === controller) this.releaseBuffered(connection);
      }, REPLAY_TIMEOUT_MS);
    }
    const current = () => this.connections.get(connection.id) === connection &&
      (!remote || remote.controller === controller);
    try {
      let screen = await this.readScrollback(
        connection.id,
        remote ? request : undefined,
        remote ? REMOTE_READ_TIMEOUTS[attempt] : REPLAY_TIMEOUT_MS,
        controller,
      );
      if (!current()) return false;
      // A resume delta preserves the reader's local buffer. Only fetch history when the
      // host fell back to a screen-only snapshot that would erase the row being read.
      if (
        remote &&
        clearScreen &&
        !includeScrollback &&
        !screen.delta &&
        screen.historyRows &&
        screen.runtimeRevision === connection.runtimeRevision &&
        remote.view?.readingHistory?.()
      ) {
        screen = await this.readScrollback(
          connection.id,
          { kind: 'screen', includeScrollback: true },
          REMOTE_READ_TIMEOUTS[attempt],
          controller,
        );
        if (!current()) return false;
      }
      if ((screen.runtimeRevision !== connection.runtimeRevision && !(remote?.needsVerification && screen.runtimeRevision == null)) ||
          (remote?.instanceId && screen.instanceId && remote.instanceId !== screen.instanceId)) {
        if (remote?.needsVerification || (remote?.instanceId && screen.instanceId)) this.ended(connection,screen.runtimeRevision);
        else remote?.onSync?.('failed');
        return false;
      }
      const newStream = !screen.delta && screen.stream && screen.stream !== remote?.stream;
      const older = screen.sequence < connection.lastSequence;
      const advancedWhileWaiting = connection.lastSequence !== base;
      if (remote && ((older && (!newStream || advancedWhileWaiting)) ||
          (screen.delta && (request.kind !== 'resume' || screen.stream !== request.stream ||
            advancedWhileWaiting)))) {
        throw new Error('Stale terminal screen');
      }
      if (remote?.view && screen.grid && initialGrid) {
        if (!validGrid(screen.grid)) throw new Error('Invalid terminal grid');
        const currentGrid = remote.view.grid();
        // A delta needs its original grid, even when the delta is empty. Also avoid rolling
        // back a resize that overtook this read. The fresh snapshot covers buffered output.
        if (!sameGrid(screen.grid, currentGrid) && (screen.delta || !sameGrid(initialGrid, currentGrid))) {
          return includeScrollback
            ? this.loadScrollback(connection.id)
            : this.redraw(connection.id).then(() => false);
        }
      }
      const replace = !screen.delta && (clearScreen || (remote && advancedWhileWaiting));
      if (remote && !screen.delta && (screen.grid || (replace && screen.historyRows !== undefined))) {
        remote.view?.prepareSnapshot(screen.grid);
      }
      if (screen.data || (remote && !screen.delta && clearScreen && screen.historyRows !== undefined)) {
        // A delta is appended, including the no-op of an unchanged screen. Feed a replacement
        // and its clear together so xterm cannot paint a blank frame between them.
        const clear = remote && screen.historyRows !== undefined ? RESET_REMOTE_SCREEN : CLEAR_SCREEN;
        connection.onOutput((replace ? clear : '') + screen.data, true);
      } else if (screen.delta) {
        // A resumed tab may have lost its drawing surface even if the PTY was idle.
        remote?.view?.refresh();
      }
      if (remote || screen.data) connection.lastSequence = screen.sequence;
      if (remote) {
        remote.stream = screen.stream;
        remote.instanceId = screen.instanceId ?? remote.instanceId;
        if (remote.needsVerification || (request.kind === 'resume' && !screen.delta)) {
          this.updateRecovery(connection.id,screen.delta ? undefined : {kind:'gap'});
          remote.needsVerification = false;
        }
        remote.onSync?.('ready', screen.historyRows);
      }
      return true;
    } catch (error) {
      if (!current()) return false;
      if (!remote) {
        console.warn('Unable to replay terminal scrollback.', error);
        return false;
      }
      remote.stream = undefined;
      const delay = REMOTE_RETRY_DELAYS[attempt];
      if (delay === undefined) {
        if (remote.needsVerification) this.updateRecovery(connection.id,{kind:'failed'});
        remote.onSync?.('failed');
      } else {
        remote.onSync?.('retrying');
        remote.retryTimer = setTimeout(() => {
          if (this.connections.get(connection.id) === connection && remote.visible) {
            void this.replay(connection, true, false, attempt + 1);
          }
        }, delay);
      }
      return false;
    } finally {
      clearTimeout(releaseTimer);
      if (current()) {
        if (remote) remote.controller = undefined;
        this.releaseBuffered(connection);
      }
    }
  }

  /**
   * Fails a redraw that never comes back, rather than letting it hold the terminal silent.
   *
   * Everything a terminal produces while a redraw is in flight waits in `buffered`, and only the
   * end of that redraw releases it. A backend that never answers therefore does not merely fail to
   * redraw: it stops the terminal showing anything at all, for as long as the app stays open. The
   * screen that arrives after a timeout may be behind, but a live terminal recovers from that on
   * the agent's next frame, where a silent one recovers from nothing.
   */
  private async withReplayTimeout<T>(
    pending: Promise<T>,
    timeout: number,
    controller: AbortController,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('read_terminal_scrollback timed out'));
            controller.abort();
          }, timeout);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Mirrors how an agent CLI reads its input, so the preview shows what the desktop app really
   * writes: control keys, bracketed pastes and the Enter that submits them all arrive separately.
   */
  private handleBrowserInput(session: TerminalSession, data: string): void {
    const capture = this.browserInputFor(session.id);
    const result = capture.consume(data);
    if (result.submitted.length === 0) {
      this.emit(session.id, `${ERASE_LINE}${this.browserPrompt(session)}${result.draft}`);
      return;
    }
    for (const command of result.submitted) {
      this.emit(session.id, '\r\n');
      this.runBrowserCommand(session, command);
    }
  }

  private browserInputFor(terminalId: string): TerminalPromptCapture {
    let capture = this.browserInputs.get(terminalId);
    if (!capture) {
      capture = new TerminalPromptCapture();
      this.browserInputs.set(terminalId, capture);
    }
    return capture;
  }

  private runBrowserCommand(session: TerminalSession, command: string): void {
    const prompt = this.browserPrompt(session);
    const responses: Record<string, string> = {
      help: 'Commands: help, status, git status, clear',
      status: `${session.name}: ${session.status} · ${session.model}`,
      'git status': `On branch ${session.branch}\r\nworking tree clean`,
    };

    if (command === 'clear') {
      this.emit(session.id, '\u001bc' + prompt);
      return;
    }

    const response = command
      ? (responses[command.toLowerCase()] ?? `Command preview: ${command}`)
      : '';
    this.emit(session.id, `${response}${response ? '\r\n' : ''}${prompt}`);
  }

  private browserPrompt(session: TerminalSession): string {
    return `\u001b[38;2;104;169;232m${session.agentType}\u001b[0m \u001b[38;2;150;157;164m${session.branch}\u001b[0m > `;
  }

  private emit(terminalId: string, data: string): void {
    const current = this.previewScreens.get(terminalId);
    if (current) {
      const sequence = current.sequence + 1;
      this.previewScreens.set(terminalId, { ...current, sequence, data: (current.data + data).slice(-32768) });
      this.notifyViewers({ terminalId, sequence, runtimeRevision: current.runtimeRevision, data });
    }
    this.browserListeners.get(terminalId)?.(data);
  }
}
