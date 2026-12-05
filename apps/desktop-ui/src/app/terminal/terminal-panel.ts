import { NgTemplateOutlet } from '@angular/common';
import { ProjectPreviewService } from '../core/services/project-preview.service';
import {
  AfterViewInit,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  NgZone,
  output,
  signal,
  type TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { ILink, ITheme } from '@xterm/xterm';
import { Terminal } from '@xterm/xterm';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  AGENT_ICONS,
  type CommonAction,
  normalizeTerminalFontSize,
  TerminalSession,
  TerminalStatus,
  TERMINAL_STATUS_META,
} from '../core/models/workspace.models';
import { hasTouchInput } from '../core/services/input-device';
import { readClipboardText, writeClipboardText } from '../core/services/clipboard-text';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { runtimeMode } from '../core/services/tauri-runtime';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { AccountLoginFeedbackService } from '../core/services/account-login-feedback.service';
import { IconComponent } from '../shared/icon/icon';
import { TerminalCompositionAnchor } from './terminal-composition-anchor';
import type { TerminalCloseRequest } from './terminal-close-request';
import { DEFAULT_TERMINAL_FONT_NAME, terminalFontFamily } from './terminal-font';
import {
  type QuickKey,
  terminalKeySequence,
  terminalPasteShortcut,
  workbenchShortcut,
} from './terminal-key-sequences';
import {
  continueTerminalPath,
  detectTerminalLinks,
  readLogicalLine,
  TerminalCell,
  TerminalLineText,
  TerminalLink,
  TerminalRow,
} from './terminal-links';
import { TerminalReplayGate } from './terminal-replay-gate';
import { canSetTerminalIdle, terminalStatusAfterStart } from './terminal-startup-status';
import { isFinishedCommonAction, type CommonActionTerminalRequest } from '../core/models/common-action';
import { CommonActionTerminalControlsComponent } from './common-action-terminal-controls';
import { TerminalOutputBuffer } from './terminal-output-buffer';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { AccountLoginCodeComponent } from './account-login-code';
import { TerminalMobileInputComponent } from './terminal-mobile-input';
import {
  bracketedPaste,
  TERMINAL_INPUT_SETTLE_MS,
  TERMINAL_SUBMIT_KEY,
} from '../core/models/terminal-input';
import {
  type ApprovalOption,
  isSubmission,
  readApprovalOptions,
  TerminalInputStatusTracker,
} from './terminal-input-status';
import { TerminalResizeCoordinator } from './terminal-resize-coordinator';
import {
  detectTerminalRuntimeIssue,
  readsRuntimeIssuesFromOutput,
  RUNTIME_ISSUE_OUTPUT_WINDOW,
  RUNTIME_ISSUE_STATUS,
  TerminalRuntimeIssue,
} from './terminal-runtime-diagnostics';
import {
  cursorScrollSequence,
  ScrollRowAccumulator,
  TerminalScrollRoute,
  terminalScrollRoute,
  wheelScrollRows,
} from './terminal-scroll-route';
import { OSC_CLIPBOARD, readClipboardWrite } from './terminal-clipboard';
import { TerminalQuickKeysComponent } from './terminal-quick-keys';
import { createTerminalTheme } from './terminal-theme';
import { AppearancePreferencesService } from '../core/services/appearance-preferences.service';
import { decayInertia, TerminalTouchScroller } from './terminal-touch-scroll';
import { installWebKitIme } from './terminal-webkit-ime';

/** `MouseEvent.button` value for the right button. */
const RIGHT_MOUSE_BUTTON = 2;

/**
 * Whether terminals get the floating keypad.
 *
 * The desktop app always has a physical keyboard, so only a browser — the remote client, or the
 * preview that stands in for it during development — on a touch device qualifies.
 */
function offersQuickKeys(): boolean {
  return runtimeMode() !== 'desktop' && hasTouchInput();
}

/**
 * Row spacing, as a multiple of the font's own line height.
 *
 * 1 is what the Windows console draws, so the same command reads identically inside Termexo and
 * in a native terminal. Anything above it visibly loosens dense output such as diffs and logs.
 */
const TERMINAL_LINE_HEIGHT = 1;
/**
 * Maximum characters fed into xterm per animation frame during a large remote scrollback replay.
 * Splitting on newline boundaries keeps touch interactions responsive even for 600-row ANSI logs.
 */
const REMOTE_REPLAY_CHUNK_CHARS = 24 * 1024;
/** Delay before compiling WebGL shaders so the first visible paint settles without main-thread jank. */
const GPU_RENDERER_DEFER_MS = 180;

/** Splits a large replay payload into newline-aligned chunks so ANSI escapes are never cut mid-sequence. */
export function splitReplayChunks(data: string, maxChars = REMOTE_REPLAY_CHUNK_CHARS): string[] {
  if (data.length <= maxChars) return [data];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < data.length) {
    if (data.length - offset <= maxChars) {
      chunks.push(data.slice(offset));
      break;
    }
    const end = offset + maxChars;
    const newline = data.lastIndexOf('\n', end);
    let splitAt = newline > offset ? newline + 1 : end;
    // Avoid splitting a UTF-16 surrogate pair when a single line exceeds maxChars.
    const code = data.charCodeAt(splitAt - 1);
    if (code >= 0xd800 && code <= 0xdbff && splitAt < data.length) {
      splitAt += 1;
    }
    chunks.push(data.slice(offset, splitAt));
    offset = splitAt;
  }
  return chunks;
}

/**
 * The notice each runtime issue raises over the terminal.
 *
 * A failure has none: the terminal's status already says it failed, and the agent's own error line
 * sits right there on screen.
 */
const RUNTIME_ISSUE_NOTICE_KEYS: Readonly<
  Partial<Record<Exclude<TerminalRuntimeIssue, null>, string>>
> = {
  'rate-limit': 'terminal.rateLimited',
  timeout: 'terminal.timeout',
};

@Component({
  selector: 'app-terminal-panel',
  imports: [NgTemplateOutlet, IconComponent, TerminalQuickKeysComponent, TranslatePipe, AccountLoginCodeComponent, TerminalMobileInputComponent, CommonActionTerminalControlsComponent],
  templateUrl: './terminal-panel.html',
  styleUrl: './terminal-panel.scss',
})
export class TerminalPanelComponent implements AfterViewInit {
  protected readonly readOnly = inject(RemoteConnectionService).readOnly;
  private readonly gateway = inject(TerminalGatewayService);
  private readonly appearance = inject(AppearancePreferencesService);
  private readonly loginFeedback = inject(AccountLoginFeedbackService);
  private readonly ptyBackend = inject(PtyBackendService);
  private readonly i18n = inject(I18nService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly container = viewChild.required<ElementRef<HTMLDivElement>>('terminal');
  private readonly terminal = new Terminal({
    cursorBlink: true,
    cursorStyle: 'bar',
    fontFamily: terminalFontFamily(DEFAULT_TERMINAL_FONT_NAME),
    fontSize: 12,
    lineHeight: TERMINAL_LINE_HEIGHT,
    scrollback: 10_000,
    scrollOnUserInput: true,
    smoothScrollDuration: 0,
    minimumContrastRatio: 4.5,
    allowTransparency: true,
    theme: createTerminalTheme(undefined, this.appearance.theme()),
  });
  private readonly fitAddon = new FitAddon();
  /** Absent whenever the GPU renderer is unavailable or its context was lost. */
  private webglAddon?: WebglAddon;
  private readonly resizeCoordinator = new TerminalResizeCoordinator(
    ({ cols, rows }) => this.gateway.resize(this.session().id, cols, rows),
    (error) => {
      if (!this.destroyRef.destroyed) {
        console.warn('Terminal resize failed', {
          terminalId: this.session().id,
          error: this.errorMessage(error),
        });
      }
    },
    // Soft-keyboard open/close animates over ~250ms on iOS/Android; a calmer debounce coalesces
    // those frames into one PTY resize instead of triggering repeated CLI redraws mid-typing.
    offersQuickKeys() ? 220 : 80,
  );
  private resizeObserver?: ResizeObserver;
  private fitFrame?: number;
  private stabilizationFrame?: number;
  private activationFrame?: number;
  private gpuRendererTimer?: number;
  private gpuRendererScheduled = false;
  private replayChunkFrame?: number;
  private replayChunksActive = false;
  private pendingLiveAfterReplay: string[] = [];
  private compositionAnchor?: TerminalCompositionAnchor;
  private readonly runtimeReadyState = signal(false);
  private get runtimeReady(): boolean {
    return this.runtimeReadyState();
  }
  private set runtimeReady(value: boolean) {
    this.runtimeReadyState.set(value);
  }
  private runtimeInitialized = false;
  private initialReplayCompleted = false;
  protected readonly connectingRuntime = signal(false);
  protected readonly connectionNotice = signal<string | null>(null);
  private retryAfterReconnect = false;
  protected readonly startupVisible = signal(false);
  private startupShownAt = 0;
  private startupTimer?: number;
  private viewReady = false;
  private attachedRevision: number | null = null;
  private runtimeCleanup?: () => void;
  /** Set when output reaches this view while it is off screen and cannot draw it properly. */
  private wroteWhileHidden = false;
  private outputTail = '';
  private lastRuntimeIssue: TerminalRuntimeIssue = null;
  private readonly replayGate = new TerminalReplayGate();
  private readonly remoteOutput = runtimeMode() === 'remote';
  private readonly outputBuffer = new TerminalOutputBuffer((data, replayed) => this.writeOutput(data, replayed));
  private readonly inputStatus = new TerminalInputStatusTracker();

  /** The mark of the agent this terminal runs, drawn in its title. */
  protected readonly agentIcon = computed(() => AGENT_ICONS[this.session().agentType]);
  /**
   * Whether Ctrl is down, which is what shows a link and what opens it.
   *
   * Underlining every path an agent mentions would make ordinary output look clickable and put a
   * link under every stray click. Showing them only while the modifier is held is what a code
   * editor does, and it leaves plain clicking to selection.
   */
  private ctrlHeld = false;
  /** The link under the pointer, whose underline follows Ctrl while the pointer stays put. */
  private hoveredLink?: ILink;
  private readonly touchScroller = new TerminalTouchScroller(() => this.rowHeight());
  /** Carries the fraction of a row a wheel event left over, so a trackpad still scrolls. */
  private readonly wheelRows = new ScrollRowAccumulator();
  private inertiaFrame?: number;
  private inertiaVelocity = 0;
  private inertiaAt = 0;
  /**
   * Where the finger last was, carried into the synthetic wheel events.
   *
   * An agent that tracks the mouse receives the wheel as a mouse report carrying cell coordinates,
   * and a multi-pane TUI such as OpenCode scrolls the pane under them. Reporting the top-left cell
   * would scroll whichever pane happens to sit there instead of the one being dragged.
   */
  private touchPoint = { x: 0, y: 0 };

  readonly session = input.required<TerminalSession>();
  readonly commonAction = input<CommonAction>();
  readonly commonActionBusy = input(false);
  readonly commonActionRequested = output<CommonActionTerminalRequest>();
  protected readonly canSetIdle = computed(() => canSetTerminalIdle(this.session()));

  protected setIdle(): void {
    if (this.canSetIdle()) this.statusChanged.emit({ terminalId: this.session().id, status: 'IDLE' });
  }
  /** The active terminal's current Git branch, supplied by the repository overview. */
  readonly gitBranch = input('');
  /** Needed when reconnecting, to rebuild the workspace's proxy settings. */
  readonly workspaceId = input('');
  readonly active = input(false);
  readonly visible = input(true);
  readonly nameShownInTab = input(false);
  readonly fillsLayout = input(false);
  readonly focusMode = input(false);
  readonly windowControlsTemplate = input<TemplateRef<unknown> | null>(null);
  /** Name of the signed-in account this terminal runs on; empty for agents without one. */
  readonly accountName = input('');
  readonly layoutRevision = input(0);
  readonly fontSize = input(12);
  readonly fontName = input(DEFAULT_TERMINAL_FONT_NAME);
  readonly themeColor = input<string>();
  readonly selected = output<string>();
  readonly closeRequested = output<TerminalCloseRequest>();
  readonly focusModeRequested = output<string>();
  readonly layoutFillRequested = output<string>();
  readonly statusChanged = output<{ terminalId: string; status: TerminalStatus }>();
  readonly runtimeAttached = output<{ terminalId: string; runtimeRevision: number }>();
  readonly completionConfirmed = output<string>();
  readonly renameRequested = output<{ terminalId: string; name: string }>();
  readonly modelSwitchRequested = output<string>();
  readonly accountSwitchRequested = output<string>();
  readonly accountLoginRetryRequested = output<string>();
  readonly inputCaptured = output<{ terminalId: string; data: string }>();
  readonly outputCaptured = output<{ terminalId: string; data: string }>();
  /** User actions that failed, reported by the shell without touching the terminal buffer. */
  readonly interactionFailed = output<string>();

  protected readonly renaming = signal(false);
  protected readonly touchInput = offersQuickKeys();
  protected readonly quickKeysEnabled = this.touchInput;
  protected readonly mobileInputDisabled = computed(
    () =>
      this.readOnly() ||
      this.connectingRuntime() ||
      !this.runtimeReadyState() ||
      isFinishedCommonAction(this.session()) ||
      ['FAILED', 'STOPPED', 'DISCONNECTED'].includes(this.session().status),
  );
  protected readonly sendMobileText = async (text: string): Promise<void> => {
    if (this.mobileInputDisabled() || this.replayGate.replaying) {
      throw new Error('Terminal input is unavailable');
    }
    const hasNewline = /[\r\n]/.test(text);
    const useBracketedPaste = hasNewline && this.terminal.modes.bracketedPasteMode;
    const payload = useBracketedPaste
      ? bracketedPaste(text)
      : text.replace(/\r?\n/g, '\r').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');

    if (!hasNewline && !this.terminal.modes.bracketedPasteMode && this.session().agentType === 'shell') {
      await this.handleUserInput(payload + TERMINAL_SUBMIT_KEY);
      return;
    }

    // Deliver the text and the submitting Enter as separate PTY writes: Ink/Bubble Tea/Crossterm
    // agent TUIs (Claude Code, Codex, Antigravity) otherwise collapse a bracketed paste and its
    // trailing Enter into one chunk and leave the draft sitting unsubmitted in the prompt box.
    await this.handleUserInput(payload);
    if (this.destroyRef.destroyed) return;
    const settleMs = useBracketedPaste
      ? this.session().agentType === 'codex'
        ? 350
        : TERMINAL_INPUT_SETTLE_MS
      : 40;
    await new Promise<void>((resolve) => window.setTimeout(resolve, settleMs));
    if (this.destroyRef.destroyed) return;
    await this.handleUserInput(TERMINAL_SUBMIT_KEY);
  };
  protected readonly sendMobileRaw = async (data: string): Promise<void> => {
    if (this.mobileInputDisabled() || this.replayGate.replaying) throw new Error('Terminal input is unavailable');
    await this.handleUserInput(data);
  };

  /**
   * Types a keypad key as if it came from a keyboard.
   *
   * Going through xterm's own input path rather than straight to the PTY keeps a keypad Enter
   * doing what a typed one does — scrolling to the bottom, recording the prompt and moving the
   * status — and lets the arrows follow the cursor-key mode the agent asked for.
   */
  protected async sendQuickKey(key: QuickKey): Promise<void> {
    if (this.mobileInputDisabled() || this.replayGate.replaying) return;
    // Touch-only encodings stay out of the desktop's initial bundle.
    const { quickKeySequence } = await import('./terminal-quick-key-sequences');
    if (this.destroyRef.destroyed) return;
    this.terminal.input(quickKeySequence(key, this.terminal.modes.applicationCursorKeysMode));
  }

  startRename(): void {
    if (this.readOnly() || this.renaming()) return;
    this.renaming.set(true);
    // The input only exists after this render, so focusing waits for it to be in the DOM.
    setTimeout(() => {
      const input = this.container()
        .nativeElement.closest('.terminal-panel')
        ?.querySelector<HTMLInputElement>('.terminal-rename');
      input?.focus();
      input?.select();
    });
  }

  /** Applies a rename, ignoring an empty name or one that did not change. */
  protected commitRename(value: string): void {
    if (!this.renaming()) {
      return;
    }
    this.renaming.set(false);
    const name = value.trim();
    if (name && name !== this.session().name) {
      this.renameRequested.emit({ terminalId: this.session().id, name });
    }
  }

  private readonly runtimeIssue = signal<TerminalRuntimeIssue>(null);
  protected readonly runtimeNotice = computed(() => {
    const issue = this.runtimeIssue();
    const key = issue ? RUNTIME_ISSUE_NOTICE_KEYS[issue] : undefined;
    return key ? this.i18n.t(key) : null;
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.outputBuffer.dispose());
    const stopReconnect = this.gateway.onReconnected(() => {
      if (!this.viewReady || this.destroyRef.destroyed || this.runtimeReady) return;
      // Remote hidden tabs that have never been opened attach lazily when first viewed.
      if (this.remoteOutput && !this.visible() && !this.runtimeInitialized) return;
      if (this.connectingRuntime()) {
        this.retryAfterReconnect = true;
      } else {
        void this.initializeRuntime();
      }
    });
    this.destroyRef.onDestroy(stopReconnect);
    effect(() => {
      this.terminal.options.fontSize = normalizeTerminalFontSize(this.fontSize());
      if (this.viewReady && this.visible()) {
        this.scheduleFit();
      }
    });
    effect(() => {
      this.terminal.options.fontFamily = terminalFontFamily(this.fontName());
      if (this.viewReady && this.visible()) {
        this.scheduleFit();
      }
    });
    effect(() => {
      const backend = this.ptyBackend.backend();
      if (backend?.backend === 'conpty') {
        // Without this xterm assumes it owns reflow. An old system ConPTY rewrites wrapped lines
        // itself, and a second reflow on top of that corrupts them; xterm suppresses its own once
        // it knows the build it is talking to.
        this.terminal.options.windowsPty = {
          backend: backend.backend,
          buildNumber: backend.buildNumber,
        };
      }
    });
    effect(() => {
      const color = this.appearance.useWorkspaceAccent() ? this.themeColor() : undefined;
      const theme = createTerminalTheme(color, this.appearance.theme());
      this.terminal.options.theme = theme;
      if (this.viewReady && this.visible()) {
        this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
      }
      // Read without tracking: the session changes with every status update, the colours do not.
      // On remote clients, hidden tabs defer backend RPCs until they are actually viewed.
      if (!this.remoteOutput || this.visible() || this.runtimeInitialized) {
        void this.reportPalette(
          untracked(() => this.session().id),
          theme,
        );
      }
    });
    effect(() => {
      const shouldActivate = this.active() && this.visible();
      if (this.viewReady && shouldActivate) {
        this.scheduleActivation();
      }
    });
    effect(() => {
      if (!this.viewReady || !this.visible()) {
        return;
      }
      // Remote hidden tabs skip connecting, scrollback replay, and WebGL setup on initial page load
      // so opening a workspace with many terminals never stalls the active session.
      if (this.remoteOutput && !this.runtimeInitialized && !this.connectingRuntime()) {
        void this.initializeRuntime();
        return;
      }
      if (this.runtimeReady) {
        this.scheduleGpuRenderer();
      }
      // Switching to a panel that received output while it was hidden: it is showing a screen laid
      // out for a grid it never had, so it takes its own grid and is drawn again from the backend.
      if (this.wroteWhileHidden) {
        this.wroteWhileHidden = false;
        void this.redrawForOwnGrid();
      }
    });
    effect(() => {
      this.layoutRevision();
      if (this.viewReady && this.visible()) {
        this.scheduleFit();
      }
    });
    effect(() => {
      // Only re-initialize when a genuine restart moves the terminal onto a different PTY revision.
      // Self-adoption sets `attachedRevision` before emitting `runtimeAttached`, so adopting a
      // running PTY never tears down and remounts the view that just attached to it.
      const nextRevision = this.session().runtimeRevision ?? 0;
      if (
        this.viewReady &&
        this.attachedRevision !== null &&
        nextRevision !== this.attachedRevision &&
        !this.connectingRuntime()
      ) {
        this.runtimeReady = false;
        this.attachedRevision = null;
        this.runtimeCleanup?.();
        this.runtimeCleanup = undefined;
        this.terminal.reset();
        void this.initializeRuntime();
      }
    });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.terminal.attachCustomKeyEventHandler(this.handleCustomKey);
    // Links are offered whether or not Ctrl is down. xterm keeps the links it was given for a line
    // until the pointer leaves that line, so offering them only with Ctrl held meant pressing Ctrl
    // over a link — the usual order — found none, and clicking it did nothing.
    this.terminal.registerLinkProvider({
      provideLinks: (bufferLineNumber, callback) => callback(this.linksOnLine(bufferLineNumber)),
    });
    this.terminal.parser.registerOscHandler(OSC_CLIPBOARD, this.copyForProgram);
    this.terminal.attachCustomWheelEventHandler(this.handleCustomWheel);
    this.terminal.loadAddon(this.fitAddon);
    const terminalContainer = this.container().nativeElement;
    // Outside Angular on purpose: xterm registers its own keyboard, IME and animation-frame
    // listeners here, and inside the zone every keystroke and every rendered frame would run
    // change detection across the whole workbench. The callbacks that do move the UI come back in
    // through `zone.run`.
    this.zone.runOutsideAngular(() => {
      this.terminal.open(terminalContainer);
      const textarea = this.terminal.textarea;
      if (textarea && runtimeMode() === 'desktop' && /\bLinux\b/.test(navigator.userAgent)) {
        this.destroyRef.onDestroy(installWebKitIme(textarea, (text) => this.terminal.input(text)));
      }
    });
    this.disableMobileTerminalInput();
    if (!this.touchInput) this.compositionAnchor = new TerminalCompositionAnchor(terminalContainer, () => {
      const buffer = this.terminal.buffer.active;
      return {
        cols: this.terminal.cols,
        rows: this.terminal.rows,
        cursorX: buffer.cursorX,
        cursorY: buffer.cursorY,
        baseY: buffer.baseY,
        viewportY: buffer.viewportY,
      };
    });
    terminalContainer.addEventListener('wheel', this.prepareWheelInteraction, {
      capture: true,
      passive: true,
    });
    terminalContainer.addEventListener('wheel', this.stopWheelPropagation, { passive: true });
    // Not passive: a drag that scrolls the buffer must stop the page from panning as well.
    terminalContainer.addEventListener('touchstart', this.handleTouchStart, { passive: true });
    terminalContainer.addEventListener('touchmove', this.handleTouchMove, { passive: false });
    terminalContainer.addEventListener('touchend', this.handleTouchEnd, { passive: true });
    terminalContainer.addEventListener('touchcancel', this.handleTouchCancel, { passive: true });
    window.addEventListener('keydown', this.trackModifier);
    window.addEventListener('keyup', this.trackModifier);
    window.addEventListener('blur', this.releaseModifier);
    terminalContainer.addEventListener('mousedown', this.suppressRightButtonReport, true);
    terminalContainer.addEventListener('contextmenu', this.handleContextMenu);
    terminalContainer.addEventListener('compositionstart', this.prepareComposition, true);
    terminalContainer.addEventListener('compositionstart', this.beginComposition);
    terminalContainer.addEventListener('compositionupdate', this.restoreCompositionAfterUpdate);
    terminalContainer.addEventListener('compositionend', this.endComposition);
    terminalContainer.addEventListener('focusin', this.prepareComposition);
    terminalContainer.addEventListener('focusin', this.claimOnFocus);
    // Focus alone misses the case where this view never lost it — returning to a window that was
    // already focused fires nothing — so any desktop press in the terminal claims it too. Touch
    // views skip raw pointerdown claiming so scrolling to read never triggers a resize fight.
    if (!this.touchInput) {
      terminalContainer.addEventListener('pointerdown', this.claimOnFocus, { passive: true });
    }
    terminalContainer.addEventListener('focusout', this.endComposition);
    this.fitTerminal();
    this.scheduleFit();
    if (this.active() && this.visible()) {
      this.scheduleActivation();
    }

    if (!this.remoteOutput || this.visible()) {
      void this.initializeRuntime();
    }
    const inputDisposable = this.terminal.onData((data) => {
      void this.handleUserInput(data).catch(() => this.zone.run(() => {
        this.connectionNotice.set(this.i18n.t('terminal.mobileSendFailed'));
      }));
    });
    // xterm repositions its IME elements on every render. Registering after open means this runs
    // after xterm's own render listener, so it wins for both the caret captured at
    // compositionstart and the live cursor the next composition will start from.
    const renderDisposable = this.terminal.onRender(this.syncCompositionAfterRender);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.visible()) {
        this.scheduleFit(false);
      }
    });
    this.resizeObserver.observe(terminalContainer);

    this.destroyRef.onDestroy(() => {
      inputDisposable.dispose();
      renderDisposable.dispose();
      this.resizeObserver?.disconnect();
      terminalContainer.removeEventListener('mousedown', this.suppressRightButtonReport, true);
      window.removeEventListener('keydown', this.trackModifier);
      window.removeEventListener('keyup', this.trackModifier);
      window.removeEventListener('blur', this.releaseModifier);
      terminalContainer.removeEventListener('contextmenu', this.handleContextMenu);
      terminalContainer.removeEventListener('compositionstart', this.prepareComposition, true);
      terminalContainer.removeEventListener('compositionstart', this.beginComposition);
      terminalContainer.removeEventListener(
        'compositionupdate',
        this.restoreCompositionAfterUpdate,
      );
      terminalContainer.removeEventListener('compositionend', this.endComposition);
      terminalContainer.removeEventListener('focusin', this.prepareComposition);
      terminalContainer.removeEventListener('focusin', this.claimOnFocus);
      terminalContainer.removeEventListener('pointerdown', this.claimOnFocus);
      terminalContainer.removeEventListener('focusout', this.endComposition);
      terminalContainer.removeEventListener('wheel', this.prepareWheelInteraction, true);
      terminalContainer.removeEventListener('wheel', this.stopWheelPropagation);
      terminalContainer.removeEventListener('touchstart', this.handleTouchStart);
      terminalContainer.removeEventListener('touchmove', this.handleTouchMove);
      terminalContainer.removeEventListener('touchend', this.handleTouchEnd);
      terminalContainer.removeEventListener('touchcancel', this.handleTouchCancel);
      this.stopInertia();
      this.runtimeCleanup?.();
      this.runtimeCleanup = undefined;
      this.resizeCoordinator.dispose();
      if (this.fitFrame !== undefined) {
        window.cancelAnimationFrame(this.fitFrame);
      }
      if (this.stabilizationFrame !== undefined) {
        window.cancelAnimationFrame(this.stabilizationFrame);
      }
      if (this.activationFrame !== undefined) {
        window.cancelAnimationFrame(this.activationFrame);
      }
      if (this.gpuRendererTimer !== undefined) {
        window.clearTimeout(this.gpuRendererTimer);
      }
      this.cancelPendingReplayChunks();
      this.compositionAnchor?.end();
      // Released before the terminal so the GPU context goes back to the pool right away; a
      // workspace can hold many terminals and the browser caps how many contexts exist at once.
      this.webglAddon?.dispose();
      this.webglAddon = undefined;
      this.terminal.dispose();
    });
  }

  private async handleUserInput(data: string): Promise<void> {
    // History being redrawn, not the user typing: xterm is answering a query the replayed
    // scrollback still carried, and sending that answer would type it into the program.
    if (this.replayGate.replaying || this.readOnly()) {
      return;
    }
    const session = this.session();
    if (isFinishedCommonAction(session)) return;
    this.inputCaptured.emit({ terminalId: session.id, data });
    // Read before the key reaches the agent, while the screen still shows what it answers.
    const status = this.inputStatus.statusAfterInput(data, {
      agentType: session.agentType,
      status: session.status,
      readApprovalOptions: this.readScreenApprovalOptions,
    });
    const submitted = isSubmission(data);
    if (submitted) {
      this.terminal.scrollToBottom();
      this.lastRuntimeIssue = null;
      this.outputTail = '';
    }
    if (submitted || status) {
      // Submitting clears the runtime notice and a key can move the terminal's status, both of
      // which the workbench draws, so this part re-enters the zone.
      this.zone.run(() => {
        if (submitted) {
          this.runtimeIssue.set(null);
        }
        if (status) {
          this.statusChanged.emit({ terminalId: session.id, status });
        }
      });
    }
    await this.gateway.write(session, data);
  }

  private scheduleGpuRenderer(): void {
    if (
      this.destroyRef.destroyed ||
      this.webglAddon ||
      this.gpuRendererScheduled ||
      !this.visible()
    ) {
      return;
    }
    this.gpuRendererScheduled = true;
    this.gpuRendererTimer = window.setTimeout(() => {
      this.gpuRendererTimer = undefined;
      if (this.destroyRef.destroyed || !this.visible() || this.webglAddon) {
        this.gpuRendererScheduled = false;
        return;
      }
      this.zone.runOutsideAngular(() => {
        void this.enableGpuRenderer();
      });
    }, GPU_RENDERER_DEFER_MS);
  }

  /**
   * Draws the grid on the GPU instead of as DOM nodes.
   *
   * The DOM renderer rebuilds a row of elements per repaint, which is what makes scrolling a long
   * scrollback stutter. The addon is imported on demand so its shaders stay out of the initial
   * bundle — the terminal renders through the DOM until it arrives, a frame or two later.
   *
   * Loading is best-effort: a machine without a usable GPU, or a lost context after too many
   * terminals, keeps the DOM renderer, which draws the same output and only costs speed.
   */
  private async enableGpuRenderer(): Promise<void> {
    try {
      const { WebglAddon } = await import('@xterm/addon-webgl');
      if (this.destroyRef.destroyed) {
        return;
      }
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        this.webglAddon = undefined;
      });
      this.terminal.loadAddon(addon);
      this.webglAddon = addon;
    } catch {
      // Keeps the DOM renderer; nothing about the terminal's behaviour changes.
    }
  }

  focus(): void {
    this.activateTerminal();
  }

  protected dismissRuntimeNotice(): void {
    this.runtimeIssue.set(null);
    this.connectionNotice.set(null);
  }

  protected retryConnection(): void {
    void this.initializeRuntime();
  }

  protected statusLabel(status: TerminalStatus): string {
    return this.i18n.t(TERMINAL_STATUS_META[status].labelKey);
  }

  protected statusTone(): string {
    return TERMINAL_STATUS_META[this.session().status].tone;
  }

  private async initializeRuntime(): Promise<void> {
    if (this.connectingRuntime() || this.destroyRef.destroyed) return;
    this.runtimeInitialized = true;
    this.initialReplayCompleted = false;
    this.connectingRuntime.set(true);
    this.connectionNotice.set(null);
    this.runtimeCleanup?.();
    this.runtimeCleanup = undefined;
    let unlisten: (() => void) | undefined;
    let stopResizeUpdates: (() => void) | undefined;
    let startingProcess = false;
    try {
      const session = this.session();
      unlisten = await this.gateway.connect(
        session.id,
        session.runtimeRevision ?? 0,
        (data, replayed) => this.handleOutput(data, replayed),
      );
      if (this.destroyRef.destroyed) {
        unlisten();
        unlisten = undefined;
        return;
      }
      this.runtimeCleanup = () => {
        unlisten?.();
        unlisten = undefined;
        stopResizeUpdates?.();
        stopResizeUpdates = undefined;
        if (this.startupTimer !== undefined) {
          window.clearTimeout(this.startupTimer);
          this.startupTimer = undefined;
        }
      };

      // A finished operation is a read-only console. Replay its output without spawning its command again.
      if (isFinishedCommonAction(this.session())) {
        await this.gateway.replayInitial(session.id);
        if (!this.destroyRef.destroyed)
          this.terminal.writeln('\r\n此常用操作已结束。可在“常用操作”中重新启动。');
        return;
      }

      // The PTY is shared, so its size is negotiated across every attached client; the emulator
      // follows that rather than its own fit, or it would keep drawing columns the agent has
      // stopped refreshing.
      stopResizeUpdates = await this.gateway.onResized((event) => {
        if (event.terminalId !== this.session().id) {
          return;
        }
        // Only a column width change invalidates wrapped frames and requires a full backend
        // redraw. Rows-only resizes (such as a phone soft keyboard opening/closing) resize the
        // viewport cleanly without clearing and replaying the screen.
        const previousCols = this.terminal.cols;
        if (
          this.applyDimensions(event.cols, event.rows) &&
          this.runtimeReady &&
          this.initialReplayCompleted &&
          previousCols !== event.cols
        ) {
          void this.gateway.redraw(this.session().id);
        }
      });
      if (this.destroyRef.destroyed) {
        this.runtimeCleanup?.();
        this.runtimeCleanup = undefined;
        return;
      }

      if (this.session().agentType === 'codex' && this.session().command) {
        this.terminal.writeln(
          `\u001b[38;2;150;157;164m${this.i18n.t('terminal.codexStarting')}\u001b[0m`,
        );
      }
      if (this.session().status === 'STARTING') {
        this.startupShownAt = performance.now();
        this.startupVisible.set(true);
        this.startupTimer = window.setTimeout(() => this.startupVisible.set(false), 8_000);
      }
      startingProcess = true;
      const { cols, rows, runtimeRevision } = await this.gateway.start(
        this.session(),
        Math.max(this.terminal.cols, 20),
        Math.max(this.terminal.rows, 5),
        this.workspaceId() || undefined,
      );
      startingProcess = false;
      if (this.destroyRef.destroyed) return;
      this.attachedRevision = runtimeRevision;
      this.runtimeAttached.emit({ terminalId: this.session().id, runtimeRevision });
      this.runtimeReady = true;
      // The PTY runs at one grid, set by the desktop window. A client whose own window differs —
      // a phone, or the desktop joining a terminal a phone started — has to draw that grid rather
      // than its own, or the agent's redraws would land on the wrong columns.
      this.applyDimensions(cols, rows);
      // A view the user is working in takes the grid the moment it is focused, and focusing a
      // window it has just opened is the ordinary case. Letting that happen after the history is
      // written resizes the emulator underneath a screen an agent drew for the grid before it,
      // and what xterm makes of that — a frame rewrapped or clipped, with the agent's next redraw
      // painted over the remains — is precisely the mangled terminal a focused browser came back
      // to, while one left in the background stayed clean. Taking the grid first leaves nothing
      // written for a grid this view is about to leave behind.
      if (this.active() && this.visible()) {
        await this.claimTerminalSize();
      }
      // Only now, with the grid settled, is history worth writing.
      await this.gateway.replayInitial(this.session().id);
      if (this.destroyRef.destroyed) return;
      this.initialReplayCompleted = true;
      if (this.visible()) {
        this.scheduleGpuRenderer();
      }
      // A startup hook can report that the agent has reached its prompt before the PTY returns.
      // Keep that newer state rather than overwriting it with a generic running status.
      const startedStatus = terminalStatusAfterStart(this.session());
      if (startedStatus && runtimeMode() !== 'remote') {
        this.statusChanged.emit({ terminalId: this.session().id, status: startedStatus });
      }
      this.fitTerminal();
    } catch (error) {
      this.startupVisible.set(false);
      if (this.startupTimer !== undefined) window.clearTimeout(this.startupTimer);
      // The subscription holds output back until the history is written, so a launch that failed
      // still has to release it or anything the PTY produced afterwards is stranded in the buffer.
      await this.gateway.replayInitial(this.session().id).catch(() => undefined);
      this.runtimeCleanup?.();
      this.runtimeCleanup = undefined;
      this.runtimeReady = false;
      this.attachedRevision = null;
      if (this.destroyRef.destroyed) return;
      if (runtimeMode() === 'desktop' && startingProcess) {
        // Only the desktop owns process startup. A phone's failed attachment says nothing
        // about whether the shared agent is working, and must never overwrite its status.
        this.statusChanged.emit({ terminalId: this.session().id, status: 'FAILED' });
        this.terminal.writeln(
          `\u001b[38;2;224;108;117m${this.i18n.t('terminal.startFailed', { error: this.errorMessage(error) })}\u001b[0m`,
        );
      } else {
        this.connectionNotice.set(
          this.i18n.t('terminal.connectFailed', { error: this.errorMessage(error) }),
        );
      }
    } finally {
      this.connectingRuntime.set(false);
      if (this.retryAfterReconnect) {
        this.retryAfterReconnect = false;
        if (!this.runtimeReady && !this.destroyRef.destroyed) void this.initializeRuntime();
      }
    }
  }

  /**
   * Reports how much this client could display, leaving the actual size to the backend.
   *
   * The PTY is shared, so its size is the smallest of every attached viewer. Resizing the emulator
   * to what fits here would put it out of step with the PTY whenever another, narrower client is
   * watching: the agent only redraws the columns it believes exist, and everything past them would
   * keep showing stale output. The negotiated size arrives back as `terminal-resized`.
   */
  private fitTerminal(): void {
    if (!this.visible()) {
      return;
    }
    try {
      const proposed = this.fitAddon.proposeDimensions();
      if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) {
        return;
      }
      if (!this.runtimeReady) {
        // Nothing has been negotiated yet, so this client's own size is the best first guess.
        this.applyDimensions(proposed.cols, proposed.rows);
        return;
      }
      this.resizeCoordinator.schedule({
        cols: Math.max(proposed.cols, 1),
        rows: Math.max(proposed.rows, 1),
      });
    } catch {
      // The container may be temporarily hidden while the layout is changing.
    }
  }

  /**
   * Matches the emulator to a size, redrawing so the change is visible immediately.
   *
   * Reports whether the grid actually moved, because what is already on screen was drawn for the
   * grid this replaces and does not survive being rewrapped into the new one.
   */
  private applyDimensions(cols: number, rows: number): boolean {
    const safeCols = Math.max(Math.trunc(cols), 1);
    const safeRows = Math.max(Math.trunc(rows), 1);
    if (this.terminal.cols === safeCols && this.terminal.rows === safeRows) {
      return false;
    }
    try {
      this.terminal.resize(safeCols, safeRows);
      this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
      return true;
    } catch {
      // A terminal being torn down rejects the resize; the next fit will settle it.
      return false;
    }
  }

  private scheduleFit(stabilize = true): void {
    if (this.fitFrame !== undefined) {
      window.cancelAnimationFrame(this.fitFrame);
    }
    this.fitFrame = window.requestAnimationFrame(() => {
      this.fitFrame = undefined;
      if (this.destroyRef.destroyed || !this.visible()) {
        return;
      }
      this.fitTerminal();
      if (stabilize) {
        if (this.stabilizationFrame !== undefined) {
          window.cancelAnimationFrame(this.stabilizationFrame);
        }
        this.stabilizationFrame = window.requestAnimationFrame(() => {
          this.stabilizationFrame = undefined;
          if (!this.destroyRef.destroyed && this.visible()) {
            this.fitTerminal();
          }
        });
      }
    });
  }

  private readonly stopWheelPropagation = (event: WheelEvent): void => {
    event.stopPropagation();
  };

  private readonly prepareWheelInteraction = (event: WheelEvent): void => {
    // Touch scrolling synthesises wheel events; letting those focus the terminal would raise the
    // on-screen keyboard every time the user drags to read.
    if (!event.isTrusted) {
      return;
    }
    this.activateTerminal();
  };

  /**
   * Scrolls a full-screen agent by the wheel at the speed everything else scrolls at.
   *
   * On the alternate buffer xterm answers a wheel event with exactly one arrow key, however far
   * the wheel turned, so Codex CLI crawled a line per notch where Windows Terminal moves three and
   * xterm's own scrollback moves about the same. Taking the event here sends the whole distance.
   * Every other case is left to xterm, which already scrolls it at the right speed.
   */
  private readonly handleCustomWheel = (event: WheelEvent): boolean => {
    // Shift makes a wheel horizontal, which is not a scroll the buffer underneath can answer.
    if (event.shiftKey || this.scrollRoute() !== 'cursorKeys') {
      return true;
    }
    const rows = this.wheelRows.take(wheelScrollRows(event, this.terminal.rows));
    if (rows !== 0) {
      this.sendCursorScroll(rows);
    }
    return false;
  };

  /**
   * Scrolls with a finger, which xterm 6 does not do on its own.
   *
   * It renders to a canvas and moves its own scrollbar, so a drag reaches no scrollable element
   * and a phone can only ever see the last screenful. A tap is left alone so it still focuses the
   * terminal and raises the on-screen keyboard.
   */
  private readonly handleTouchStart = (event: TouchEvent): void => {
    if (event.touches.length !== 1) {
      return;
    }
    // A second touch during a glide means the user is reaching for a spot, not extending the flick.
    this.stopInertia();
    this.rememberTouchPoint(event.touches[0]);
    this.touchScroller.begin(event.touches[0].clientY, event.timeStamp, event.touches[0].clientX);
  };

  private readonly handleTouchMove = (event: TouchEvent): void => {
    if (event.touches.length !== 1) {
      return;
    }
    this.rememberTouchPoint(event.touches[0]);
    const rows = this.touchScroller.drag(
      event.touches[0].clientY,
      event.timeStamp,
      event.touches[0].clientX,
    );
    if (!this.touchScroller.active) {
      return;
    }
    // Once this counts as a scroll, the page must not pan or rubber-band behind the terminal.
    event.preventDefault();
    if (rows !== 0) {
      this.scrollByRows(rows);
    }
  };

  private readonly handleTouchEnd = (event: TouchEvent): void => {
    const velocity = this.touchScroller.release(event.timeStamp);
    if (velocity !== 0) {
      this.inertiaVelocity = velocity;
      this.inertiaAt = performance.now();
      this.inertiaFrame = window.requestAnimationFrame(this.stepInertia);
    }
  };

  private readonly handleTouchCancel = (): void => {
    this.touchScroller.cancel();
    this.stopInertia();
  };

  /** Keeps a flick gliding after the finger lifts, the way a native scroll view does. */
  private readonly stepInertia = (now: number): void => {
    const frameMs = Math.max(1, now - this.inertiaAt);
    this.inertiaAt = now;
    const rows = this.touchScroller.glide(this.inertiaVelocity, frameMs);
    if (rows !== 0) {
      this.scrollByRows(rows);
    }
    this.inertiaVelocity = decayInertia(this.inertiaVelocity, frameMs);
    if (this.inertiaVelocity === 0 || this.destroyRef.destroyed) {
      this.inertiaFrame = undefined;
      return;
    }
    this.inertiaFrame = window.requestAnimationFrame(this.stepInertia);
  };

  private stopInertia(): void {
    if (this.inertiaFrame !== undefined) {
      window.cancelAnimationFrame(this.inertiaFrame);
      this.inertiaFrame = undefined;
    }
    this.inertiaVelocity = 0;
  }

  /**
   * Moves the terminal by the rows a drag covered, through whichever primitive reaches the agent.
   *
   * Handing xterm a synthetic wheel event covers every case but not at the finger's speed: it
   * damps pixel deltas under 50px to 30%, reading a row-sized step as a trackpad's, and answers
   * the alternate buffer with a single arrow key however far the wheel turned. A finger had to
   * travel four rows to move the buffer one, and Codex CLI — which runs full-screen without
   * tracking the mouse, so it only ever sees those arrow keys — could not be scrolled on a phone
   * at all. Routing each case explicitly keeps a drag tracking the finger row for row.
   */
  private scrollByRows(rows: number): void {
    const route = this.scrollRoute();
    if (route === 'mouseReport') {
      this.reportWheel(rows);
      return;
    }
    if (route === 'cursorKeys') {
      this.sendCursorScroll(rows);
      return;
    }
    this.terminal.scrollLines(rows);
  }

  private scrollRoute(): TerminalScrollRoute {
    return terminalScrollRoute(
      this.terminal.modes.mouseTrackingMode,
      this.terminal.buffer.active.type,
    );
  }

  /** Scrolls a full-screen agent, which reads a scroll as the arrow keys it binds to one. */
  private sendCursorScroll(rows: number): void {
    this.terminal.input(
      cursorScrollSequence(rows, this.terminal.modes.applicationCursorKeysMode),
      true,
    );
  }

  /**
   * Hands the drag to an agent that tracks the mouse, as the wheel it expects.
   *
   * xterm reports one wheel event per turn of the wheel and the agent scrolls by its own step, so
   * the damping that holds the other routes back lands close to the finger's own speed here.
   */
  private reportWheel(rows: number): void {
    const target = this.terminal.element?.querySelector<HTMLElement>('.xterm-viewport');
    if (!target) {
      return;
    }
    target.dispatchEvent(
      new WheelEvent('wheel', {
        // Negative rows mean older output, which is also the direction a negative deltaY scrolls.
        deltaY: rows * this.rowHeight(),
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientX: this.touchPoint.x,
        clientY: this.touchPoint.y,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  private rememberTouchPoint(touch: Touch): void {
    this.touchPoint = { x: touch.clientX, y: touch.clientY };
  }

  /**
   * Height of one row in CSS pixels.
   *
   * Measured from the rendered screen rather than the font settings, so it stays correct whatever
   * the font, the zoom, or the device pixel ratio turn the row into.
   */
  private rowHeight(): number {
    const screen = this.terminal.element?.querySelector<HTMLElement>('.xterm-screen');
    if (!screen || this.terminal.rows <= 0) {
      return 0;
    }
    return screen.clientHeight / this.terminal.rows;
  }

  /**
   * Writes sequences xterm does not produce, then stops it from handling the event.
   *
   * Returning false also prevents the browser from treating Shift+Tab as focus navigation,
   * which would move focus out of the terminal entirely.
   */
  private readonly handleCustomKey = (event: KeyboardEvent): boolean => {
    if (this.readOnly()) return false;
    // Tab shortcuts belong to the workbench. Declining them here keeps xterm from writing an
    // escape sequence to the PTY; the event still bubbles to the shell, which acts on it.
    const restoreLayout = event.shiftKey && event.key === 'Escape' && (this.focusMode() || this.fillsLayout());
    if (workbenchShortcut(event) || restoreLayout) {
      return false;
    }
    if (terminalPasteShortcut(event)) {
      event.preventDefault();
      if (!event.repeat) {
        void this.pasteFromClipboard();
      }
      return false;
    }
    const sequence = terminalKeySequence(event);
    if (!sequence) {
      return true;
    }
    event.preventDefault();
    if (isFinishedCommonAction(this.session())) return false;
    void this.gateway.write(this.session(), sequence);
    return false;
  };

  private readonly prepareComposition = (): void => this.compositionAnchor?.prepare();

  private readonly beginComposition = (): void => this.compositionAnchor?.begin();

  private readonly restoreCompositionAfterUpdate = (): void =>
    this.compositionAnchor?.restoreAfterBrowserUpdate();

  private readonly syncCompositionAfterRender = (): void =>
    this.compositionAnchor?.syncAfterRender();

  private readonly endComposition = (): void => this.compositionAnchor?.end();

  /**
   * Keeps the right button away from xterm so this component alone acts on it.
   *
   * Agents that switch on mouse reporting — Claude Code sends `?1000h` — otherwise receive the
   * click through xterm and paste the clipboard themselves, landing the text a second time next
   * to {@link handleContextMenu}. Capturing above xterm stops the press before it is encoded, and
   * xterm only reports the release of a press it handled, so this covers the whole gesture.
   * Activating here stands in for the focus xterm would have taken on the same event.
   */
  private readonly suppressRightButtonReport = (event: MouseEvent): void => {
    if (event.button !== RIGHT_MOUSE_BUTTON) {
      return;
    }
    // Preventing the default and focusing is the pair xterm applied before it was cut out of the
    // gesture; keeping it stops the browser from starting a selection of its own.
    event.preventDefault();
    event.stopPropagation();
    this.activateTerminal();
  };

  private readonly trackModifier = (event: KeyboardEvent): void => {
    this.setCtrlHeld(event.ctrlKey);
  };

  /** A window that loses focus never reports the key going up, so the modifier is cleared here. */
  private readonly releaseModifier = (): void => {
    this.setCtrlHeld(false);
  };

  private setCtrlHeld(held: boolean): void {
    this.ctrlHeld = held;
    this.showHoveredLink();
  }

  /**
   * Underlines the link under the pointer, and gives it the hand cursor, exactly while Ctrl is down.
   *
   * xterm watches a hovered link's decorations and redraws when they change, so pressing or
   * releasing Ctrl over a link needs no pointer movement to show or hide it.
   */
  private showHoveredLink(): void {
    const decorations = this.hoveredLink?.decorations;
    if (decorations) {
      decorations.underline = this.ctrlHeld;
      decorations.pointerCursor = this.ctrlHeld;
    }
  }

  /**
   * Puts what a program copies through `OSC 52` on this viewer's clipboard.
   *
   * History and background viewers must not replace the clipboard the user is working with.
   */
  private readonly copyForProgram = (payload: string): boolean => {
    const text =
      this.replayGate.replaying || !document.hasFocus() ? null : readClipboardWrite(payload);
    if (text !== null) {
      // Program-initiated copies have no user action to report an error against.
      void writeClipboardText(text).catch(() => undefined);
    }
    return true;
  };

  private async copySelection(text: string): Promise<void> {
    try {
      await writeClipboardText(text);
      this.terminal.clearSelection();
    } catch (error) {
      this.reportClipboardFailure('copy', error);
    }
  }

  private reportClipboardFailure(action: 'copy' | 'paste', error: unknown): void {
    this.zone.run(() =>
      this.interactionFailed.emit(
        this.i18n.t(`terminal.${action}Failed`, { error: this.errorMessage(error) }),
      ),
    );
  }

  /**
   * The links on the logical line the buffer row belongs to.
   *
   * Rows are joined back into the line the agent wrote, because a path or address long enough to
   * matter is exactly the one the terminal wrapped: matching per row would find its halves and
   * open neither.
   */
  private linksOnLine(bufferLineNumber: number): ILink[] | undefined {
    const { text, positions } = this.terminalLine(bufferLineNumber);
    const links = detectTerminalLinks(text)
      .map((link) => this.toTerminalLink(link, positions))
      .filter((link) => link.range.start.y <= bufferLineNumber && link.range.end.y >= bufferLineNumber);
    return links.length ? links : undefined;
  }

  private terminalLine(bufferLineNumber: number): TerminalLineText {
    const buffer = this.terminal.buffer.active;
    // A buffer position is numbered from one while the buffer itself is indexed from zero, and
    // reading a row by its position lands on the row below it.
    const lineAt = (row: number) => buffer.getLine(row - 1);

    let firstRow = bufferLineNumber;
    while (firstRow > 1 && lineAt(firstRow)?.isWrapped) {
      firstRow -= 1;
    }

    const rows: TerminalRow[] = [];
    for (let row = firstRow; row <= buffer.length; row += 1) {
      const line = lineAt(row);
      if (!line || (row > firstRow && !line.isWrapped)) {
        break;
      }
      // Read cell by cell rather than as a string: a full-width character is one character in two
      // columns, and only the cells say which column each one starts at.
      const cells: TerminalCell[] = [];
      for (let column = 0; column < line.length; column += 1) {
        const cell = line.getCell(column);
        cells.push({ chars: cell?.getChars() ?? '', width: cell?.getWidth() ?? 1 });
      }
      rows.push({ row, cells });
    }

    return readLogicalLine(rows);
  }

  private toTerminalLink(link: TerminalLink, positions: TerminalLineText['positions']): ILink {
    const last = Math.min(link.end, positions.length) - 1;
    const terminalLink: ILink = {
      range: {
        start: positions[link.start],
        // A range ends on the last cell it covers rather than the one after it.
        end: positions[Math.max(link.start, last)],
      },
      text: link.text,
      decorations: { underline: this.ctrlHeld, pointerCursor: this.ctrlHeld },
      hover: () => {
        this.hoveredLink = terminalLink;
        // xterm starts watching the decorations only after this callback returns, and Ctrl may
        // have changed since the line's links were offered.
        queueMicrotask(() => this.showHoveredLink());
      },
      leave: () => {
        if (this.hoveredLink === terminalLink) {
          this.hoveredLink = undefined;
        }
      },
      activate: (event: MouseEvent) => {
        if (event.ctrlKey) this.activateLink(link, terminalLink.range.start);
      },
    };
    return terminalLink;
  }

  private activateLink(link: TerminalLink, start: { x: number; y: number }): void {
    // The link provider may have run before the rest of the path arrived in the buffer.
    // Only refresh the same match, so reused screen cells cannot redirect an earlier link.
    const line = this.terminalLine(start.y);
    const current = detectTerminalLinks(line.text).find((candidate) => {
      const position = line.positions[candidate.start];
      return position.x === start.x && position.y === start.y
        && candidate.kind === link.kind && candidate.text.startsWith(link.text);
    });
    const lastRow = line.positions.at(-1)?.y;
    const following = lastRow === undefined ? '' :
      this.terminal.buffer.active.getLine(lastRow)?.translateToString(true) ?? '';
    const continuation = current && continueTerminalPath(current, line, following, this.terminal.cols);
    void this.openLink(current ?? link, continuation);
  }

  /**
   * Hands the target to the backend, which is the only side that can reach the machine.
   *
   * A failure is reported to the shell rather than written here. Anything written into the
   * emulator lands in the middle of whatever the agent is drawing — its composer above all — and
   * an agent redraws relative to its own cursor, so a line it never produced pushes its frame out
   * of place. The user still needs to know why nothing opened, so the shell raises a toast.
   */
  private readonly projectPreview = inject(ProjectPreviewService);

  private async openLink(
    { kind, text, line = 1, column = 1 }: TerminalLink,
    continuation?: TerminalLink,
  ): Promise<void> {
    try {
      await (kind === 'url'
        ? Promise.resolve(this.projectPreview.openUrl(text, this.workspaceId()))
        : this.projectPreview.openFile(
            this.workspaceId(),
            text,
            this.session().workingDirectory,
            line,
            column,
            undefined,
            continuation && { path: continuation.text, line: continuation.line, column: continuation.column },
          ));
    } catch (error) {
      this.zone.run(() =>
        this.interactionFailed.emit(
          this.i18n.t('terminal.openFailed', {
            target: text,
            error: this.errorMessage(error),
          }),
        ),
      );
    }
  }

  protected async openWorkingDirectory(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    try {
      await this.gateway.openDirectory(this.session().workingDirectory);
    } catch (error) {
      this.interactionFailed.emit(
        this.i18n.t('terminal.openFailed', {
          target: this.session().workingDirectory,
          error: this.errorMessage(error),
        }),
      );
    }
  }

  protected readonly canOpenDirectory = runtimeMode() === 'desktop';

  /**
   * Handles right-click as copy-or-paste, the convention terminals on Windows follow.
   *
   * The native WebView2 menu is suppressed: letting it paste as well delivers the text twice,
   * once through the menu and once through this handler.
   */
  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    const selection = this.terminal.getSelection();
    if (selection) {
      void this.copySelection(selection);
      return;
    }
    void this.pasteFromClipboard();
  };

  /**
   * Writes clipboard text once through the shared keyboard and context-menu paste path.
   * The handlers suppress the WebView's default paste before calling this method.
   */
  private async pasteFromClipboard(): Promise<void> {
    if (this.readOnly() || isFinishedCommonAction(this.session())) return;
    try {
      const text = await readClipboardText();
      if (text) {
        await this.gateway.write(this.session(), text);
      }
    } catch (error) {
      this.reportClipboardFailure('paste', error);
    }
  }

  private scheduleActivation(): void {
    // A phone opens its keyboard only from a deliberate tap, never from a render/status change.
    if (this.touchInput) return;
    if (this.activationFrame !== undefined) {
      window.cancelAnimationFrame(this.activationFrame);
    }
    this.activationFrame = window.requestAnimationFrame(() => {
      this.activationFrame = undefined;
      if (this.destroyRef.destroyed || !this.active() || !this.visible()) {
        return;
      }
      this.fitTerminal();
      // Never grab focus (and trigger a viewport claim) when another app or remote viewer is
      // active and this desktop window is in the background.
      if (document.hasFocus() && !this.renaming()) {
        this.terminal.focus();
      }
    });
  }

  /**
   * Hands this view the terminal's size, because the user is now working in it.
   *
   * Sent only when this window actually holds focus and would draw a different grid than the
   * terminal currently uses, so background focus/tab changes on desktop never fight a remote phone.
   */
  private async claimTerminalSize(): Promise<void> {
    if (!this.runtimeReady || !this.visible() || !document.hasFocus()) {
      return;
    }
    const proposed = this.fitAddon.proposeDimensions();
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) {
      return;
    }
    const cols = Math.max(proposed.cols, 1);
    const rows = Math.max(proposed.rows, 1);
    if (cols === this.terminal.cols && rows === this.terminal.rows) {
      return;
    }
    try {
      await this.gateway.resize(this.session().id, cols, rows, true);
    } catch (error) {
      console.warn('Terminal claim failed', this.errorMessage(error));
    }
  }

  /** Any sign the user started working in this view hands it the terminal's size. */
  private readonly claimOnFocus = (): void => void this.claimTerminalSize();

  /**
   * Lets the PTY answer the program's colour queries with the colours this terminal is drawn in.
   *
   * Every viewer reports the same colours, since they come from the workspace, so whichever report
   * lands last is as good as any. One that fails leaves the queries to the viewers, as before.
   */
  private async reportPalette(terminalId: string, theme: ITheme): Promise<void> {
    const { foreground, background } = theme;
    if (!foreground || !background) {
      return;
    }
    try {
      await this.gateway.setPalette(terminalId, { foreground, background });
    } catch (error) {
      console.warn('Terminal palette report failed', this.errorMessage(error));
    }
  }

  /**
   * Draws this view again now that it is on screen with a grid of its own.
   *
   * The grid is taken first: claiming it after the screen was written would resize the emulator
   * underneath frames drawn for the grid before it, which is the same rewrap this redraw exists to
   * undo. A view that is visible without being the active one does not claim — the terminal
   * belongs to whoever the user is working in — and redraws at the grid the PTY already has.
   */
  private async redrawForOwnGrid(): Promise<void> {
    if (this.active()) {
      await this.claimTerminalSize();
    }
    await this.gateway.redraw(this.session().id);
  }

  private activateTerminal(): void {
    if (this.destroyRef.destroyed || !this.visible() || this.readOnly()) {
      return;
    }
    if (!this.active()) {
      this.selected.emit(this.session().id);
    }
    if (!this.touchInput) this.terminal.focus();
    void this.claimTerminalSize();
  }

  private disableMobileTerminalInput(): void {
    if (!this.touchInput || !this.terminal.textarea) return;
    // CSS positioning alone cannot stop Chrome from following xterm's native input element.
    // A disabled element cannot gain focus, even through xterm's internal mouse/IME handlers.
    this.terminal.textarea.blur();
    this.terminal.textarea.disabled = true;
    this.terminal.textarea.readOnly = true;
    this.terminal.textarea.inputMode = 'none';
    this.terminal.textarea.tabIndex = -1;
  }

  private handleOutput(data: string, replayed = false): void {
    if (data && this.startupVisible()) {
      if (this.startupTimer !== undefined) window.clearTimeout(this.startupTimer);
      const remaining = Math.max(0, 500 - (performance.now() - this.startupShownAt));
      this.startupTimer = window.setTimeout(() => this.startupVisible.set(false), remaining);
    }
    if (!this.visible()) {
      // A hidden panel is `display: none`: it has no size to fit to, it never claims the terminal,
      // and its renderer has no box to paint onto. Whatever lands here was laid out for whichever
      // grid the PTY happened to have and drawn by a renderer that could not draw, so it has to be
      // drawn again once the view is on screen with a grid of its own.
      this.wroteWhileHidden = true;
    }
    if (this.remoteOutput) this.outputBuffer.enqueue(data, replayed);
    else this.writeOutput(data, replayed);
    // Replayed scrollback was already analysed when it first arrived. Feeding a whole terminal's
    // history back through the task, handoff and startup readers on every reconnect is what made
    // restoring terminals stall, and it would count the same output twice.
    if (replayed) {
      return;
    }
    if (this.session().accountLogin) this.loginFeedback.observeOutput(this.session().id, data);
    this.outputCaptured.emit({ terminalId: this.session().id, data });
    this.diagnoseOutput(data);
  }

  private writeOutput(data: string, replayed: boolean): void {
    if (!replayed && this.replayChunksActive) {
      this.pendingLiveAfterReplay.push(data);
      return;
    }
    if (replayed && this.remoteOutput && data.length > REMOTE_REPLAY_CHUNK_CHARS) {
      this.writeChunkedReplay(data);
      return;
    }
    if (replayed) {
      this.cancelPendingReplayChunks();
      // The callback runs after this complete history update has been parsed.
      this.replayGate.begin();
      this.terminal.write(data, () => this.replayGate.end());
    } else {
      this.terminal.write(data);
    }
  }

  /**
   * Feeds a large remote scrollback snapshot across animation frames so a 600-row ANSI log
   * never blocks touch gestures or UI interactions on mobile browsers.
   */
  private writeChunkedReplay(data: string): void {
    this.cancelPendingReplayChunks();
    const chunks = splitReplayChunks(data, REMOTE_REPLAY_CHUNK_CHARS);
    this.replayChunksActive = true;
    this.replayGate.begin();
    let index = 0;

    const writeNext = (): void => {
      this.replayChunkFrame = undefined;
      if (this.destroyRef.destroyed || !this.replayChunksActive) return;
      const chunk = chunks[index];
      index += 1;
      const isLast = index >= chunks.length;
      if (!isLast) {
        this.terminal.write(chunk, () => {
          if (this.destroyRef.destroyed || !this.replayChunksActive) return;
          this.replayChunkFrame = window.requestAnimationFrame(writeNext);
        });
        return;
      }
      this.terminal.write(chunk, () => {
        if (!this.replayChunksActive) return;
        this.replayChunksActive = false;
        this.replayGate.end();
        const queued = this.pendingLiveAfterReplay.splice(0);
        for (const live of queued) {
          if (!this.destroyRef.destroyed) {
            this.terminal.write(live);
          }
        }
      });
    };

    writeNext();
  }

  private cancelPendingReplayChunks(): void {
    if (this.replayChunkFrame !== undefined) {
      window.cancelAnimationFrame(this.replayChunkFrame);
      this.replayChunkFrame = undefined;
    }
    if (this.replayChunksActive) {
      this.replayChunksActive = false;
      this.pendingLiveAfterReplay = [];
      this.replayGate.end();
    }
  }

  /**
   * Raises a rate limit, timeout or failure the agent printed but reported through no event.
   *
   * Agents whose failures arrive as events, and plain shells, are skipped before any output is
   * kept, so their output costs nothing here.
   */
  private diagnoseOutput(data: string): void {
    const { id, agentType } = this.session();
    if (!readsRuntimeIssuesFromOutput(agentType)) {
      return;
    }
    this.outputTail = `${this.outputTail}${data}`.slice(-RUNTIME_ISSUE_OUTPUT_WINDOW);
    const issue = detectTerminalRuntimeIssue(this.outputTail, agentType);
    if (!issue || issue === this.lastRuntimeIssue) {
      return;
    }
    this.lastRuntimeIssue = issue;
    this.runtimeIssue.set(issue);
    this.statusChanged.emit({ terminalId: id, status: RUNTIME_ISSUE_STATUS[issue] });
  }

  /** The choice dialog on screen, for a key that may be answering one. */
  private readonly readScreenApprovalOptions = (): ApprovalOption[] =>
    readApprovalOptions(this.screenRows());

  /**
   * The rows of the live screen, top to bottom.
   *
   * Read from the bottom of the buffer rather than the viewport: an agent draws its dialog on the
   * live screen, and the user may have scrolled up through the history above it.
   */
  private screenRows(): string[] {
    const buffer = this.terminal.buffer.active;
    const rows: string[] = [];
    for (let row = 0; row < this.terminal.rows; row += 1) {
      rows.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '');
    }
    return rows;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
