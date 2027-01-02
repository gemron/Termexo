import { TerminalModelService } from '../core/services/terminal-model.service';
import { AgentPermissionsService } from '../core/services/agent-permissions.service';
import { claudeModeFooter } from './claude-mode-footer';
import { isDevelopmentAddress } from '../core/models/preview-address';
import { previewUrl, ProjectPreviewService } from '../core/services/project-preview.service';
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
  untracked,
  viewChild,
} from '@angular/core';
import { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { ILink, IMarker, ITheme } from '@xterm/xterm';
import { Terminal } from '@xterm/xterm';

import { I18nService } from '../core/i18n/i18n.service';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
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
import { readClipboardFilePaths, readClipboardText, writeClipboardText } from '../core/services/clipboard-text';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { runtimeMode, workbenchWindowId } from '../core/services/tauri-runtime';
import {
  replacesTerminalHistory,
  type ScreenSyncState,
  supportsDesktopImagePaste,
  TerminalGatewayService,
} from '../core/services/terminal-gateway.service';
import { AccountLoginFeedbackService } from '../core/services/account-login-feedback.service';
import { AppStateService } from '../core/services/app-state.service';
import { CodexUpdateDetector } from '../core/models/codex-update';
import { CodexUpdateService } from '../core/services/codex-update.service';
import { TerminalRestoreService } from '../core/services/terminal-restore.service';
import { IconComponent } from '../shared/icon/icon';
import { TerminalCompositionAnchor } from './terminal-composition-anchor';
import type { TerminalCloseRequest } from './terminal-close-request';
import { DEFAULT_TERMINAL_FONT_NAME, terminalFontFamily } from './terminal-font';
import {
  TerminalCardPreviewComponent,
  type TerminalPreviewPage,
  type TerminalStackTab,
} from './terminal-card-preview';
import {
  type QuickKey,
  agentNewline,
  terminalKeySequence,
  terminalPasteShortcut,
  workbenchShortcut,
} from './terminal-key-sequences';
import {
  locateTerminalLinks,
  parseTerminalOscLink,
  terminalPreviewLinks,
  type LocatedTerminalLink,
  readLogicalLine,
  TerminalCell,
  TerminalLineText,
  TerminalLink,
  TerminalRow,
} from './terminal-links';
import { TerminalReplayGate } from './terminal-replay-gate';
import {
  captureReadingPosition,
  readingHistory,
  type ReadingPosition,
  restoredReadingLine,
} from './terminal-reading-position';
import { TerminalHistoryComponent } from './terminal-history';
import { TerminalPastedImages } from './terminal-pasted-images';
import { TerminalImageHover, TerminalImageViewer } from './terminal-image-viewer';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import './terminal-remote.i18n';
import '../core/i18n/reconnect.i18n';
import {
  captureTerminalScreenSnapshot,
  TERMINAL_PREVIEW_COLUMNS,
  TERMINAL_PREVIEW_ROWS,
  type TerminalScreenSnapshot,
} from './terminal-screen-snapshot';
import { terminalStatusAfterStart } from './terminal-startup-status';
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
  isUnpressedMouseMoveReport,
  mouseWheelTargetPoint,
  ScrollRowAccumulator,
  TerminalScrollRoute,
  terminalScrollRoute,
  type ViewportPoint,
  wheelScrollRows,
} from './terminal-scroll-route';
import {
  clipboardImage,
  encodeClipboardImage,
  OSC_CLIPBOARD,
  readBrowserClipboardImage,
  readClipboardWrite,
} from './terminal-clipboard';
import { TerminalQuickKeysComponent } from './terminal-quick-keys';
import { createTerminalTheme } from './terminal-theme';
import { AppearancePreferencesService } from '../core/services/appearance-preferences.service';
import { decayInertia, TerminalTouchScroller } from './terminal-touch-scroll';
import { installWebKitIme } from './terminal-webkit-ime';
import { installWindowsIme } from './terminal-windows-ime';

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
/** Browser chrome can be tens of pixels tall even when no software keyboard is showing. */
const MOBILE_VIEWPORT_OCCLUSION_PX = 100;
/**
 * Maximum characters fed into xterm per animation frame during a large remote scrollback replay.
 * Splitting on newline boundaries keeps touch interactions responsive even for 600-row ANSI logs.
 */
const REMOTE_REPLAY_CHUNK_CHARS = 24 * 1024;
/** Delay before compiling WebGL shaders so the first visible paint settles without main-thread jank. */
const GPU_RENDERER_DEFER_MS = 180;
/** Bottom rows in Codex CLI occupied by the composer, quota notice and status bar, which ignore wheel reports. */
const CODEX_COMPOSER_AVOID_ROWS = 9;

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
  imports: [IconComponent, TerminalQuickKeysComponent, TranslatePipe, AccountLoginCodeComponent, TerminalMobileInputComponent, CommonActionTerminalControlsComponent, TerminalCardPreviewComponent, TerminalHistoryComponent, AnchoredMenuDirective, TerminalImageHover, TerminalImageViewer],
  templateUrl: './terminal-panel.html',
  styleUrl: './terminal-panel.scss',
})
export class TerminalPanelComponent implements AfterViewInit {
  protected readonly remote = inject(RemoteConnectionService);
  protected readonly readOnly = this.remote.readOnly;
  protected readonly recovery = computed(() => this.remoteOutput ? this.gateway.recovery?.().get(this.session().id) : undefined);
  protected readonly remoteInputBlocked = computed(() => this.remoteOutput &&
    (this.remote.disconnected?.() || !!this.gateway.inputBlocked?.(this.session().id)));
  private readonly gateway = inject(TerminalGatewayService);
  private readonly shortcuts = inject(WorkbenchShortcutsService);
  protected readonly codexUpdates = inject(CodexUpdateService);
  private updateDetector?: CodexUpdateDetector;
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
    scrollback: 4_000,
    scrollOnUserInput: true,
    smoothScrollDuration: 0,
    minimumContrastRatio: 4.5,
    allowTransparency: true,
    theme: createTerminalTheme(undefined, this.appearance.theme()),
    linkHandler: {
      allowNonHttpProtocols: true,
      activate: (event: MouseEvent, uri: string) => this.activateOscLink(event, uri),
      hover: (event, uri, range) => {
        this.hoveredOsc = { uri, range };
        if (event.buttons || this.readOnly() || this.terminal.hasSelection()) return;
        const link = parseTerminalOscLink(uri);
        const image = link?.kind === 'path' && this.pastedImages.fromPath(link.text);
        if (image) this.pastedImages.peek(image, event);
      },
      leave: () => {
        this.hoveredOsc = undefined;
        this.pastedImages.hover.set(null);
      },
    },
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
  private lastMobileViewportHeight: number | null = null;
  private lastMobileHostHeight: number | null = null;
  private mobileFitColumns: { width: number; cols: number } | null = null;
  private readingPositionAfterResize?: IMarker;
  private replayPosition?: ReadingPosition;
  private fitFrame?: number;
  private stabilizationFrame?: number;
  private activationFrame?: number;
  private gpuRendererTimer?: number;
  private gpuRendererScheduled = false;
  /** WebGL addon whose context was lost while hidden; disposed once visible to avoid DomRenderer reflows under display:none. */
  private lostWebglAddon?: WebglAddon;
  private replayChunkFrame?: number;
  private activeReplayChunks?: string[];
  private pendingAfterReplay: Array<{ data: string; replayed: boolean }> = [];
  private compositionAnchor?: TerminalCompositionAnchor;
  private readonly desktop = runtimeMode() === 'desktop';
  private readonly windowsDesktop = this.desktop && /\bWindows\b/.test(navigator.userAgent);
  private compositionActive = false;
  protected readonly runtimeReadyState = signal(false);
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
  protected readonly screenSync = signal<ScreenSyncState>('ready');
  protected readonly hasHistory = signal(false);
  protected readonly alternateScreen = signal(false);
  protected readonly historyOpen = signal(false);
  protected readonly screenLinks = signal<LocatedTerminalLink[] | null>(null);
  protected readonly offersLinkPicker = !this.desktop;
  private scrollbackHydrated = false;
  private hydratingScrollback = false;
  private hydrateAwaitingOutput = false;
  private hydrateEnqueued = false;
  private hydrateWriteId: number | null = null;
  private replayWriteId = 0;
  private hydrateBaseYBefore = 0;
  private pendingHydrateScrollRows = 0;
  private readonly historyButton = viewChild<ElementRef<HTMLButtonElement>>('historyButton');
  protected readonly imageUpload = signal<{ phase: 'reading' | 'sending'; percent: number | null } | null>(null);
  protected readonly pastedImages = new TerminalPastedImages(this.terminal);
  private agentPastePending = false;
  private retryAfterReconnect = false;
  protected readonly startupVisible = signal(false);
  private startupShownAt = 0;
  private startupTimer?: number;
  private readonly viewReady = signal(false);
  private attachedRevision: number | null = null;
  /** Last negotiated PTY grid reported by the backend, even when a hidden desktop view deferred xterm resize. */
  private ptyGrid: { cols: number; rows: number } | null = null;
  /** False once another viewer (e.g. a phone) resizes the shared PTY away from our last claimed grid. */
  private claimedByThisView = false;
  private lastClaimedGrid: { cols: number; rows: number } | null = null;
  private runtimeCleanup?: () => void;
  /** Set when output reaches this view while it is off screen and cannot draw it properly. */
  private wroteWhileHidden = false;
  private outputTail = '';
  private lastRuntimeIssue: TerminalRuntimeIssue = null;
  private readonly replayGate = new TerminalReplayGate();
  protected readonly remoteOutput = runtimeMode() === 'remote';
  private readonly appState = inject(AppStateService);
  private readonly restore = inject(TerminalRestoreService);
  private permissionPrefix = 0;
  private readonly outputBuffer = new TerminalOutputBuffer((data, replayed) => this.writeOutput(data, replayed));
  private readonly inputStatus = new TerminalInputStatusTracker();

  /**
   * Whether Ctrl is down, which is what shows a link and what opens it.
   *
   * Underlining every path an agent mentions would make ordinary output look clickable and put a
   * link under every stray click. Showing them only while the modifier is held is what a code
   * editor does, and it leaves plain clicking to selection.
   */
  private ctrlHeld = false;
  private copyingWithKeyboard = false;
  /** The link under the pointer, whose underline follows Ctrl while the pointer stays put. */
  private hoveredLink?: ILink;
  private hoveredOsc?: { uri: string; range: ILink['range'] };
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
  private readonly modelReports = inject(TerminalModelService);
  protected readonly liveModel = computed(() => this.modelReports.model(this.session()));
  private readonly permissions = inject(AgentPermissionsService);
  protected readonly permission = computed(() => this.permissions.status(this.session()));
  readonly commonAction = input<CommonAction>();
  readonly commonActionBusy = input(false);
  readonly commonActionRequested = output<CommonActionTerminalRequest>();
  /** The active terminal's current Git branch, supplied by the repository overview. */
  readonly gitBranch = input('');
  /** Needed when reconnecting, to rebuild the workspace's proxy settings. */
  readonly workspaceId = input('');
  readonly active = input(false);
  readonly visible = input(true);
  // Ordinary task/status updates must not reset the sampling window.
  private readonly modelScreenScope = computed(() => {
    const session = this.session();
    if (!this.visible() || session.accountLogin || session.commonActionId ||
        !['codex', 'claude', 'antigravity', 'pi'].includes(session.agentType)) return null;
    return JSON.stringify([session.id, session.agentType, session.runtimeRevision ?? 0]);
  });
  /** 0-based visible slot index when rendered in a multi-pane split or grid. */
  readonly paneIndex = input(-1);
  readonly multiPane = input(false);
  readonly autoFocusEnabled = input(true);
  readonly layoutExpanded = input(false);
  readonly layoutRevision = input(0);
  readonly fontSize = input(12);
  readonly fontName = input(DEFAULT_TERMINAL_FONT_NAME);
  readonly previewPage = input<TerminalPreviewPage | null>(null);
  readonly switcherStack = input<TerminalStackTab[]>([]);
  protected readonly agentIcons = AGENT_ICONS;
  protected readonly stackLayers = computed(() => {
    const all = this.switcherStack();
    if (all.length <= 1) return [];
    const frontId = this.previewPage()?.id ?? this.session().id;
    const frontIndex = all.findIndex((tab) => tab.id === frontId);
    if (frontIndex < 0) {
      return all.filter((tab) => tab.id !== frontId).slice(0, 5);
    }
    // Keep tabs after the hovered card immediately behind it, and cycle tabs that used to sit
    // in front of it smoothly to the back of the stack (translucent) so nothing blocks the front card.
    const after = all.slice(frontIndex + 1).map((tab) => ({ ...tab, cycled: false }));
    const before = all.slice(0, frontIndex).map((tab) => ({ ...tab, cycled: true }));
    return [...after, ...before].slice(0, 5);
  });
  protected readonly stackExtraCount = computed(() =>
    Math.max(0, this.switcherStack().length - 1 - 5),
  );
  protected readonly stackSinkPx = computed(() => {
    const layers = this.stackLayers().length;
    if (!this.switcherStack().length) return 0;
    return layers > 0 ? Math.min(18 + layers * 20, 118) : 18;
  });
  protected readonly previewFontFamily = computed(() => terminalFontFamily(this.fontName()));
  protected readonly previewFontSize = computed(() => normalizeTerminalFontSize(this.fontSize()));
  protected readonly capturePreviewOrigin = () =>
    this.captureScreenSnapshot(TERMINAL_PREVIEW_ROWS, TERMINAL_PREVIEW_COLUMNS);
  readonly themeColor = input<string>();
  readonly sessionMenuOpen = input(false);
  readonly paneDragging = input(false);
  readonly paneDropTarget = input(false);
  readonly selected = output<string>();
  readonly closeRequested = output<TerminalCloseRequest>();
  readonly focusModeRequested = output<string>();
  readonly layoutFillRequested = output<string>();
  readonly completionConfirmed = output<string>();
  readonly renameRequested = output<{ terminalId: string; name: string }>();
  readonly modelSwitchRequested = output<string>();
  readonly sessionMenuRequested = output<HTMLButtonElement>();
  readonly paneDragStarted = output<string>();
  readonly paneDragOver = output<string>();
  readonly paneDragLeft = output<string>();
  readonly paneDropped = output<string>();
  readonly paneDragEnded = output<void>();
  readonly statusChanged = output<{ terminalId: string; status: TerminalStatus }>();
  readonly runtimeAttached = output<{ terminalId: string; runtimeRevision: number }>();
  readonly accountLoginRetryRequested = output<string>();
  readonly inputCaptured = output<{ terminalId: string; data: string }>();
  readonly outputCaptured = output<{ terminalId: string; data: string }>();
  /** User actions that failed, reported by the shell without touching the terminal buffer. */
  readonly interactionFailed = output<string>();

  protected readonly agentIcon = computed(() => AGENT_ICONS[this.session().agentType]);
  protected readonly canSwitchModel = computed(() => {
    const { agentType } = this.session();
    return agentType === 'claude' || agentType === 'codex';
  });
  protected readonly paneSlotNumber = computed(() => {
    const index = this.paneIndex();
    return this.multiPane() && index >= 0 ? index + 1 : null;
  });
  protected readonly renaming = signal(false);

  startRename(): void {
    this.renaming.set(true);
    setTimeout(() => {
      const input = this.container()
        .nativeElement.closest('.terminal-panel')
        ?.querySelector<HTMLInputElement>('.pane-rename-input');
      input?.focus();
      input?.select();
    });
  }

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

  protected readonly touchInput = offersQuickKeys();
  protected readonly quickKeysEnabled = this.touchInput;
  protected readonly mobileInputDisabled = computed(() => {
    const session = this.session();
    if (this.readOnly() || this.remoteInputBlocked() || this.historyOpen() || !this.runtimeReadyState() || isFinishedCommonAction(session)) return true;
    // A saved agent status can describe a failed turn even though its PTY is still accepting input.
    if (this.remoteOutput) return this.appState.hasTerminalExited(session.id);
    return this.connectingRuntime() || ['FAILED', 'STOPPED', 'DISCONNECTED'].includes(session.status);
  });
  protected readonly sendMobileText = async (text: string): Promise<void> => {
    if (this.mobileInputDisabled()) {
      throw new Error('Terminal input is unavailable');
    }
    const hasNewline = /[\r\n]/.test(text);
    const useBracketedPaste = hasNewline &&
      (this.terminal.modes.bracketedPasteMode || this.isAgentInput(this.session()));
    const payload = useBracketedPaste
      ? bracketedPaste(text)
      : text.replace(/\r?\n/g, '\r').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');

    if (!hasNewline && !this.terminal.modes.bracketedPasteMode && this.session().agentType === 'shell') {
      await this.writeUserInput(payload + TERMINAL_SUBMIT_KEY);
      return;
    }

    // Deliver the text and the submitting Enter as separate PTY writes: Ink/Bubble Tea/Crossterm
    // agent TUIs (Claude Code, Codex, Antigravity) otherwise collapse a bracketed paste and its
    // trailing Enter into one chunk and leave the draft sitting unsubmitted in the prompt box.
    const revision = this.attachedRevision;
    const epoch = this.remote.connectionEpoch?.();
    await this.writeUserInput(payload);
    if (this.destroyRef.destroyed) throw new Error('workbench.offline');
    const settleMs = useBracketedPaste
      ? this.session().agentType === 'codex'
        ? 350
        : TERMINAL_INPUT_SETTLE_MS
      : 40;
    await new Promise<void>((resolve) => window.setTimeout(resolve, settleMs));
    if (this.destroyRef.destroyed || this.mobileInputDisabled() || this.attachedRevision !== revision ||
        epoch !== this.remote.connectionEpoch?.()) throw new Error('workbench.offline');
    await this.writeUserInput(TERMINAL_SUBMIT_KEY);
  };
  protected readonly sendMobileRaw = async (data: string): Promise<void> => {
    if (this.mobileInputDisabled()) throw new Error('Terminal input is unavailable');
    await this.writeUserInput(data);
  };

  /** Sends a keypad key using the current terminal cursor-key mode. */
  protected async sendQuickKey(key: QuickKey): Promise<void> {
    if (this.mobileInputDisabled()) return;
    // Touch-only encodings stay out of the desktop's initial bundle.
    const { quickKeySequence } = await import('./terminal-quick-key-sequences');
    if (this.destroyRef.destroyed || this.mobileInputDisabled()) return;
    this.terminal.scrollToBottom();
    try {
      await this.writeUserInput(quickKeySequence(key, this.terminal.modes.applicationCursorKeysMode));
    } catch {
      this.connectionNotice.set(this.i18n.t('terminal.mobileSendFailed'));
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
    // CSI cursor moves and split writes make raw PTY chunks ambiguous. Read the
    // parsed grid at most ten times per second, only for a visible terminal.
    effect((cleanup) => {
      const scope = this.modelScreenScope();
      if (!scope) return;
      let pending: ReturnType<typeof setTimeout> | undefined;
      const sample = () => {
        if (pending !== undefined) return;
        pending = setTimeout(() => {
          pending = undefined;
          if (this.destroyRef.destroyed || scope !== this.modelScreenScope() || this.replayGate.replaying) return;
          const current = this.session();
          if (this.attachedRevision !== null && this.attachedRevision !== (current.runtimeRevision ?? 0)) return;
          this.modelReports.observeScreen(current, this.terminal);
        }, 100);
      };
      const parsed = this.terminal.onWriteParsed(sample);
      sample();
      cleanup(() => {
        parsed.dispose();
        clearTimeout(pending);
      });
    });
    const stopReconnect = this.gateway.onReconnected(() => {
      // Already attached views are verified together by TerminalGatewayService.
      if (!this.viewReady() || this.destroyRef.destroyed || this.runtimeReady || this.recovery()) return;
      // Remote hidden tabs that have never been opened attach lazily when first viewed.
      if (this.remoteOutput && !this.visible()) return;
      if (this.connectingRuntime()) {
        this.retryAfterReconnect = true;
      } else {
        void this.initializeRuntime();
      }
    });
    this.destroyRef.onDestroy(stopReconnect);
    effect(() => {
      this.terminal.options.fontSize = normalizeTerminalFontSize(this.fontSize());
      this.mobileFitColumns = null;
      if (untracked(this.viewReady) && this.visible()) {
        this.scheduleFit();
      }
    });
    effect(() => {
      this.terminal.options.fontFamily = terminalFontFamily(this.fontName());
      this.mobileFitColumns = null;
      if (untracked(this.viewReady) && this.visible()) {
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
      if (this.viewReady() && this.visible()) {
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
      if (!shouldActivate || this.historyOpen()) this.screenLinks.set(null);
      if (!this.visible() || this.historyOpen() || this.readOnly()) this.pastedImages.dismiss();
      if (this.viewReady() && shouldActivate) {
        this.scheduleActivation();
      }
    });
    effect(() => {
      if (!this.viewReady()) return;
      const visible = this.visible();
      if (this.remoteOutput) {
        untracked(() => this.gateway.setVisible(this.session().id, visible));
        if (!visible) this.historyOpen.set(false);
      } else if (this.desktop) {
        untracked(() => this.gateway.setDesktopVisible?.(this.session().id, visible));
      }
      if (!visible) {
        if (this.gpuRendererTimer !== undefined) {
          window.clearTimeout(this.gpuRendererTimer);
          this.gpuRendererTimer = undefined;
          this.gpuRendererScheduled = false;
        }
        return;
      }
      if (this.rendererPending) untracked(() => this.openRenderer());
      // Retry when an unattached tab is revealed. An attachment failure alone should never loop.
      untracked(() => {
        if (this.lostWebglAddon) {
          const lost = this.lostWebglAddon;
          this.lostWebglAddon = undefined;
          lost.dispose();
        }
        if (this.remoteOutput && !this.runtimeReady &&
            (!this.runtimeInitialized || !isFinishedCommonAction(this.session()))) {
          void this.initializeRuntime();
          return;
        }
        if (this.runtimeReady) {
          this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
          this.scheduleGpuRenderer();
        }
        if (this.wroteWhileHidden) {
          this.wroteWhileHidden = false;
          void this.redrawForOwnGrid();
        }
      });
    });
    effect(() => {
      this.layoutRevision();
      if (this.viewReady() && this.visible()) {
        this.scheduleFit();
      }
    });
    effect(() => {
      // Only re-initialize when a genuine restart moves the terminal onto a different PTY revision.
      // Self-adoption sets `attachedRevision` before emitting `runtimeAttached`, so adopting a
      // running PTY never tears down and remounts the view that just attached to it.
      const nextRevision = this.session().runtimeRevision ?? 0;
      if (this.remoteInputBlocked()) return;
      if (
        this.viewReady() &&
        this.attachedRevision !== null &&
        nextRevision !== this.attachedRevision &&
        !this.connectingRuntime()
      ) {
        this.runtimeReady = false;
        this.attachedRevision = null;
        this.ptyGrid = null;
        this.claimedByThisView = false;
        this.lastClaimedGrid = null;
        this.updateDetector = undefined;
        this.outputTail = '';
        this.lastRuntimeIssue = null;
        this.runtimeIssue.set(null);
        this.permissionPrefix = 0;
        this.runtimeCleanup?.();
        this.runtimeCleanup = undefined;
        this.outputBuffer.reset();
        this.cancelPendingReplayChunks();
        this.replayPosition = undefined;
        this.resetScrollbackHydration();
        this.pastedImages.reset();
        this.terminal.reset();
        if (!this.remoteOutput || this.visible()) void this.initializeRuntime();
      }
    });
  }

  ngAfterViewInit(): void {
    this.terminal.attachCustomKeyEventHandler(this.handleCustomKey);
    // Links are offered whether or not Ctrl is down. xterm keeps the links it was given for a line
    // until the pointer leaves that line, so offering them only with Ctrl held meant pressing Ctrl
    // over a link — the usual order — found none, and clicking it did nothing.
    this.terminal.registerLinkProvider({
      provideLinks: (row, callback) => {
        if (this.readOnly() || !this.pastedImages.items().length) return callback(undefined);
        const links = this.pastedImages.links(this.terminalLine(row), row);
        callback(links.length ? links : undefined);
      },
    });
    this.terminal.registerLinkProvider({
      provideLinks: (bufferLineNumber, callback) => callback(this.linksOnLine(bufferLineNumber)),
    });
    this.terminal.parser.registerOscHandler(OSC_CLIPBOARD, this.copyForProgram);
    this.terminal.attachCustomWheelEventHandler(this.handleCustomWheel);
    this.terminal.loadAddon(this.fitAddon);
    // Hidden desktop tabs still parse PTY queries and track tasks. Only attach the DOM and
    // measure the font when a pane actually has a grid to draw into.
    this.rendererPending = this.desktop && !this.visible();
    if (!this.rendererPending) this.openRenderer();
    this.fitTerminal();
    this.scheduleFit();
    if (this.active() && this.visible()) {
      this.scheduleActivation();
    }

    if (!this.remoteOutput) {
      void this.initializeRuntime();
    }
    const inputDisposable = this.terminal.onData((data) => {
      // xterm can flush an empty composition immediately before the next keystroke.
      if (!data) return;
      void this.handleUserInput(data).catch(() => this.zone.run(() => {
        this.connectionNotice.set(this.i18n.t('terminal.mobileSendFailed'));
      }));
    });
    this.viewReady.set(true);

    this.destroyRef.onDestroy(() => {
      inputDisposable.dispose();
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
        this.gpuRendererTimer = undefined;
      }
      this.cancelPendingReplayChunks();
      this.compositionAnchor?.end();
      // Released before the terminal so the GPU context goes back to the pool right away; a
      // workspace can hold many terminals and the browser caps how many contexts exist at once.
      this.lostWebglAddon?.dispose();
      this.lostWebglAddon = undefined;
      this.webglAddon?.dispose();
      this.webglAddon = undefined;
      this.pastedImages.reset();
      this.terminal.dispose();
    });
  }

  private rendererPending = false;

  private openRenderer(): void {
    this.rendererPending = false;
    const terminalContainer = this.container().nativeElement;
    // Outside Angular on purpose: xterm registers its own keyboard, IME and animation-frame
    // listeners here, and inside the zone every keystroke and every rendered frame would run
    // change detection across the whole workbench. The callbacks that do move the UI come back in
    // through `zone.run`.
    this.zone.runOutsideAngular(() => {
      this.terminal.open(terminalContainer);
      const textarea = this.terminal.textarea;
      if (textarea && this.windowsDesktop && !this.touchInput) {
        this.destroyRef.onDestroy(installWindowsIme(textarea, this.terminal));
      }
      if (textarea && this.desktop && /\bLinux\b/.test(navigator.userAgent)) {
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
    terminalContainer.addEventListener('wheel', this.handleHostWheel, { passive: false });
    // Not passive: a drag that scrolls the buffer must stop the page from panning as well.
    terminalContainer.addEventListener('touchstart', this.handleTouchStart, { passive: true });
    terminalContainer.addEventListener('touchmove', this.handleTouchMove, { passive: false });
    terminalContainer.addEventListener('touchend', this.handleTouchEnd, { passive: true });
    terminalContainer.addEventListener('touchcancel', this.handleTouchCancel, { passive: true });
    window.addEventListener('keydown', this.trackModifier);
    window.addEventListener('keyup', this.trackModifier);
    window.addEventListener('blur', this.releaseModifier);
    window.addEventListener('focus', this.claimOnWindowFocus);
    terminalContainer.addEventListener('mousedown', this.suppressRightButtonReport, true);
    terminalContainer.addEventListener('contextmenu', this.handleContextMenu);
    terminalContainer.addEventListener('compositionstart', this.prepareComposition, true);
    terminalContainer.addEventListener('compositionstart', this.beginComposition);
    terminalContainer.addEventListener('compositionupdate', this.restoreCompositionAfterUpdate);
    terminalContainer.addEventListener('compositionend', this.endComposition);
    terminalContainer.addEventListener('focusin', this.prepareComposition);
    terminalContainer.addEventListener('focusin', this.claimOnFocus);
    // Capture images before xterm consumes the clipboard's plain text representation.
    terminalContainer.addEventListener('paste', this.handleBrowserPaste, true);
    // Focus alone misses the case where this view never lost it — returning to a window that was
    // already focused fires nothing — so any desktop press in the terminal claims it too. Touch
    // views skip raw pointerdown claiming so scrolling to read never triggers a resize fight.
    if (!this.touchInput) {
      terminalContainer.addEventListener('pointerdown', this.claimOnFocus, { passive: true });
    }
    terminalContainer.addEventListener('focusout', this.endComposition);
    // xterm repositions its IME elements on every render. Registering after open means this runs
    // after xterm's own render listener, so it wins for both the caret captured at
    // compositionstart and the live cursor the next composition will start from.
    const renderDisposable = this.terminal.onRender(() => {
      this.pastedImages.bindLabels();
      this.compositionAnchor?.syncAfterRender();
      if (this.remoteOutput) this.alternateScreen.set(this.terminal.buffer.active.type === 'alternate');
    });

    this.resizeObserver = new ResizeObserver(() => {
      if (this.visible()) {
        this.scheduleFit(false);
      }
    });
    this.resizeObserver.observe(terminalContainer);
    this.destroyRef.onDestroy(() => {
      renderDisposable.dispose();
      this.resizeObserver?.disconnect();
      terminalContainer.removeEventListener('mousedown', this.suppressRightButtonReport, true);
      window.removeEventListener('keydown', this.trackModifier);
      window.removeEventListener('keyup', this.trackModifier);
      window.removeEventListener('blur', this.releaseModifier);
      window.removeEventListener('focus', this.claimOnWindowFocus);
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
      terminalContainer.removeEventListener('paste', this.handleBrowserPaste, true);
      terminalContainer.removeEventListener('pointerdown', this.claimOnFocus);
      terminalContainer.removeEventListener('focusout', this.endComposition);
      terminalContainer.removeEventListener('wheel', this.prepareWheelInteraction, true);
      terminalContainer.removeEventListener('wheel', this.handleHostWheel);
      terminalContainer.removeEventListener('touchstart', this.handleTouchStart);
      terminalContainer.removeEventListener('touchmove', this.handleTouchMove);
      terminalContainer.removeEventListener('touchend', this.handleTouchEnd);
      terminalContainer.removeEventListener('touchcancel', this.handleTouchCancel);
    });
  }

  private async handleUserInput(data: string): Promise<void> {
    // History being redrawn, not the user typing: xterm is answering a query the replayed
    // scrollback still carried, and sending that answer would type it into the program.
    if (this.replayGate.replaying || this.remoteInputBlocked()) return;
    // Agents using crossterm (e.g. Codex CLI) enable DECSET 1003 (`any` mouse motion). Forwarding
    // bare hover movement over remote WebSockets floods the ordered write queue and stalls scrolls.
    if (this.remoteOutput && isUnpressedMouseMoveReport(data)) return;
    await this.writeUserInput(data);
  }

  private async writeUserInput(data: string): Promise<void> {
    if (this.remoteInputBlocked()) throw new Error('workbench.offline');
    if (this.readOnly()) return;
    const session = this.session();
    if (isFinishedCommonAction(session)) return;
    if (!this.touchInput && this.active() && this.visible() && !this.claimedByThisView) {
      void this.claimTerminalSize();
    }
    this.replayPosition = undefined;
    this.inputCaptured.emit({ terminalId: session.id, data });
    // Read before the key reaches the agent, while the screen still shows what it answers.
    const status = this.inputStatus.statusAfterInput(data, {
      agentType: session.agentType,
      status: session.status,
      questionPending: session.status === 'WAITING_INPUT' && !this.runtimeIssue(),
      readApprovalOptions: this.readScreenApprovalOptions,
    });
    const submitted = isSubmission(data);
    if (submitted) {
      this.pastedImages.submit();
      this.pendingHydrateScrollRows = 0;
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
      if (this.destroyRef.destroyed || !this.visible() || this.webglAddon) {
        this.gpuRendererScheduled = false;
        return;
      }
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (this.webglAddon === addon) {
          this.webglAddon = undefined;
        }
        this.gpuRendererScheduled = false;
        if (this.destroyRef.destroyed || this.visible()) {
          addon.dispose();
        } else {
          // Disposing WebglAddon while hidden installs xterm's DomRenderer under `display: none`,
          // where WidthCache.offsetWidth returns 0 and never caches — causing O(rows*cols) forced
          // synchronous style/layout passes per frame. Defer disposal until revealed or destroyed.
          this.lostWebglAddon = addon;
          this.wroteWhileHidden = true;
        }
      });
      this.terminal.loadAddon(addon);
      this.webglAddon = addon;
    } catch {
      // Keeps the DOM renderer; nothing about the terminal's behaviour changes.
      this.gpuRendererScheduled = false;
    }
  }

  focus(): void {
    this.activateTerminal();
  }

  captureScreenSnapshot(maxRows = 28, maxCols = 110): TerminalScreenSnapshot | null {
    // Hidden desktop tabs defer xterm writes while off-screen; return null so callers read the
    // authoritative Rust screen snapshot instead of displaying a stale buffer.
    if (this.wroteWhileHidden) {
      return null;
    }
    return captureTerminalScreenSnapshot(this.terminal, maxRows, maxCols);
  }

  protected dismissRuntimeNotice(): void {
    this.runtimeIssue.set(null);
    this.connectionNotice.set(null);
  }

  protected async resolveRecovery(): Promise<void> {
    const notice = this.recovery();
    if (!notice || this.remote.disconnected() || this.connectingRuntime()) return;
    const id = this.session().id;
    if (notice.kind === 'failed') return this.gateway.revalidateRemote();
    if (notice.kind === 'gap') { this.gateway.acknowledgeRecovery(id); return; }
    if (notice.kind !== 'ended' || (this.readOnly() && notice.liveRevision == null)) return;
    this.runtimeReady = false;
    this.attachedRevision = null;
    this.ptyGrid = null;
    this.claimedByThisView = false;
    this.lastClaimedGrid = null;
    this.runtimeCleanup?.();
    this.runtimeCleanup = undefined;
    this.outputBuffer.reset();
    this.cancelPendingReplayChunks();
    this.replayPosition = undefined;
    this.resetScrollbackHydration();
    this.pastedImages.reset();
    this.terminal.reset();
    this.gateway.acknowledgeRecovery(id);
    await this.initializeRuntime();
  }

  protected retryConnection(): void {
    void this.initializeRuntime();
  }

  protected retryScreen(): void {
    void this.gateway.redraw(this.session().id);
  }

  protected openHistory(): void {
    if (!this.hasHistory() || this.historyOpen() || this.terminal.buffer.active.type === 'alternate') return;
    this.stopInertia();
    this.touchScroller.cancel();
    this.historyOpen.set(true);
  }

  protected closeHistory(): void {
    this.historyOpen.set(false);
    this.historyButton()?.nativeElement.focus({ preventScroll: true });
  }

  private touchPaneDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    targetId: string | null;
  } | null = null;

  protected startPaneDrag(event: DragEvent): void {
    if (!this.multiPane() || this.renaming()) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input')) {
      event.preventDefault();
      return;
    }
    event.dataTransfer?.setData('text/plain', this.session().id);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
    this.paneDragStarted.emit(this.session().id);
  }

  protected handlePaneDragOver(event: DragEvent): void {
    if (!this.multiPane()) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    this.paneDragOver.emit(this.session().id);
  }

  protected handlePaneDragLeave(event: DragEvent): void {
    if (!this.multiPane()) return;
    const current = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as Node | null;
    if (current && related && current.contains(related)) return;
    this.paneDragLeft.emit(this.session().id);
  }

  protected handlePaneDrop(event: DragEvent): void {
    if (!this.multiPane()) return;
    event.preventDefault();
    this.paneDropped.emit(this.session().id);
  }

  protected startTouchPaneDrag(event: PointerEvent): void {
    if (event.pointerType === 'mouse' || !this.multiPane() || this.renaming()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input')) return;
    this.touchPaneDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      targetId: null,
    };
  }

  protected moveTouchPaneDrag(event: PointerEvent): void {
    const drag = this.touchPaneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 10) return;
      drag.active = true;
      try {
        (event.currentTarget as HTMLElement | null)?.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic or detached pointers may reject capture; continue hit-testing cleanly.
      }
      this.paneDragStarted.emit(this.session().id);
    }
    event.preventDefault();
    const targetId = this.resolvePaneIdAtPoint(event.clientX, event.clientY);
    if (targetId !== drag.targetId) {
      drag.targetId = targetId;
      this.paneDragOver.emit(targetId ?? this.session().id);
    }
  }

  protected finishTouchPaneDrag(event: PointerEvent): void {
    const drag = this.touchPaneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.touchPaneDrag = null;
    try {
      (event.currentTarget as HTMLElement | null)?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture was not held.
    }
    if (!drag.active) return;
    const dropTargetId = this.resolvePaneIdAtPoint(event.clientX, event.clientY) ?? drag.targetId;
    if (dropTargetId && dropTargetId !== this.session().id) {
      this.paneDropped.emit(dropTargetId);
    } else {
      this.paneDragEnded.emit();
    }
  }

  protected cancelTouchPaneDrag(event: PointerEvent): void {
    const drag = this.touchPaneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const wasActive = drag.active;
    this.touchPaneDrag = null;
    try {
      (event.currentTarget as HTMLElement | null)?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture was not held.
    }
    if (wasActive) {
      this.paneDragEnded.emit();
    }
  }

  private resolvePaneIdAtPoint(clientX: number, clientY: number): string | null {
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const element of elements) {
      if (element instanceof HTMLElement && element.matches('section.terminal-panel[data-terminal-id]')) {
        return element.dataset['terminalId'] ?? null;
      }
    }
    return null;
  }

  protected statusLabel(status: TerminalStatus): string {
    return this.i18n.t(TERMINAL_STATUS_META[status].labelKey);
  }

  protected statusTone(): string {
    return TERMINAL_STATUS_META[this.session().status].tone;
  }

  private async initializeRuntime(): Promise<void> {
    if (this.connectingRuntime() || this.destroyRef.destroyed || this.remoteInputBlocked()) return;
    this.runtimeInitialized = true;
    this.initialReplayCompleted = false;
    this.ptyGrid = null;
    this.claimedByThisView = false;
    this.lastClaimedGrid = null;
    this.lastMobileHostHeight = null;
    this.mobileFitColumns = null;
    this.connectingRuntime.set(true);
    this.connectionNotice.set(null);
    this.screenSync.set('ready');
    this.historyOpen.set(false);
    this.hasHistory.set(false);
    this.resetScrollbackHydration();
    this.runtimeCleanup?.();
    this.runtimeCleanup = undefined;
    let unlisten: (() => void) | undefined;
    let stopResizeUpdates: (() => void) | undefined;
    let startingProcess = false;
    const session = this.session();
    const initialStatus = this.appState.statusOccurrence(session.id);
    const attaching = runtimeMode() === 'remote' ||
      (!!workbenchWindowId() && this.gateway.isPaneAttachment(session.id));
    try {
      unlisten = await this.gateway.connect(
        session.id,
        session.runtimeRevision ?? 0,
        (data, replayed) => this.handleOutput(data, replayed),
        (state, historyRows) => {
          this.screenSync.set(state);
          if (historyRows !== undefined) this.hasHistory.set(historyRows > 0);
          if (state === 'failed') this.startupVisible.set(false);
        },
        {
          grid: () => ({ cols: this.terminal.cols, rows: this.terminal.rows }),
          readingHistory: () =>
            !this.hydratingScrollback && readingHistory(this.terminal.buffer.active),
          refresh: () => this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1)),
          prepareSnapshot: (grid) => {
            // A suspended browser can still have a partially parsed frame and queued writes.
            // The replacement covers both. Match the host locally without claiming its PTY.
            this.outputBuffer.reset();
            this.cancelPendingReplayChunks();
            if (!this.hydratingScrollback) {
              this.resetScrollbackHydration();
            }
            if (grid) {
              this.ptyGrid = { cols: grid.cols, rows: grid.rows };
              this.applyDimensions(grid.cols, grid.rows);
              if (this.terminal.cols !== grid.cols || this.terminal.rows !== grid.rows) {
                throw new Error('Unable to match terminal screen dimensions');
              }
            }
          },
        },
      );
      if (this.destroyRef.destroyed) {
        unlisten();
        unlisten = undefined;
        return;
      }
      if (this.desktop) {
        this.gateway.setDesktopVisible?.(session.id, this.visible());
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
        // Track the authoritative backend PTY grid even when a hidden desktop view defers xterm
        // resizing, so revealing or focusing the tab knows it still needs to reclaim desktop width.
        const previousCols = this.ptyGrid?.cols ?? this.terminal.cols;
        this.ptyGrid = { cols: event.cols, rows: event.rows };
        if (
          !this.lastClaimedGrid ||
          this.lastClaimedGrid.cols !== event.cols ||
          this.lastClaimedGrid.rows !== event.rows
        ) {
          this.claimedByThisView = false;
        }
        // Only a column width change invalidates wrapped frames and requires a full backend
        // redraw. Rows-only resizes (such as a phone soft keyboard opening/closing) resize the
        // viewport cleanly without clearing and replaying the screen.
        const resized = this.applyDimensions(event.cols, event.rows);
        if (
          (resized || (this.visible() && previousCols !== event.cols)) &&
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
      // Layout may have changed since ngAfterViewInit (window restore, dock,
      // font load). Sample it immediately before spawning, not after replay.
      if (this.desktop && !attaching) this.fitTerminal();
      const initial = this.desktop && !attaching && !this.visible()
        ? this.restore.startupGrid() : undefined;
      startingProcess = true;
      const { cols, rows, runtimeRevision, attached } = await this.gateway.start(
        this.session(),
        Math.max(initial?.cols ?? this.terminal.cols, 20),
        Math.max(initial?.rows ?? this.terminal.rows, 5),
        this.workspaceId() || undefined,
      );
      startingProcess = false;
      if (this.destroyRef.destroyed) return;
      this.attachedRevision = runtimeRevision;
      this.runtimeAttached.emit({ terminalId: this.session().id, runtimeRevision });
      this.runtimeReady = true;
      this.ptyGrid = { cols, rows };
      if (!attaching) {
        this.claimedByThisView = true;
        this.lastClaimedGrid = { cols, rows };
      }
      // The PTY runs at one grid, set by the desktop window. A client whose own window differs —
      // a phone, or the desktop joining a terminal a phone started — has to draw that grid rather
      // than its own, or the agent's redraws would land on the wrong columns.
      this.applyDimensions(cols, rows);
      // Desktop claims its grid before reading history to avoid rewrapping that first screen.
      // A mobile browser loads at the negotiated grid so a slow resize cannot hide the output.
      const remoteMobile = this.remoteOutput && this.touchInput;
      if (!remoteMobile && this.active() && this.visible()) {
        await this.claimTerminalSize();
      }
      await this.gateway.replayInitial(this.session().id);
      if (this.destroyRef.destroyed) return;
      this.initialReplayCompleted = true;
      if (this.visible()) {
        this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
        this.scheduleGpuRenderer();
      }
      // Live output and hooks can arrive before Angular refreshes the panel's session input.
      if (!attaching && !this.runtimeIssue() && !this.appState.hasTerminalExited(session.id) &&
          this.appState.statusOccurrence(session.id) === initialStatus) {
        const spawned = attached === false && runtimeRevision === (session.runtimeRevision ?? 0);
        const status = terminalStatusAfterStart(this.session(), spawned ? session : undefined);
        if (status) this.statusChanged.emit({ terminalId: session.id, status });
      }
      if (remoteMobile && this.active()) void this.claimTerminalSize();
      this.fitTerminal();
    } catch (error) {
      this.startupVisible.set(false);
      if (this.startupTimer !== undefined) window.clearTimeout(this.startupTimer);
      // Keep diagnostics from a failed local launch. A failed remote attachment has no confirmed
      // PTY revision, so leave history to the next successful attachment.
      if (!attaching) {
        await this.gateway.replayInitial(this.session().id).catch(() => undefined);
      }
      this.runtimeCleanup?.();
      this.runtimeCleanup = undefined;
      this.runtimeReady = false;
      this.attachedRevision = null;
      this.ptyGrid = null;
      this.claimedByThisView = false;
      this.lastClaimedGrid = null;
      if (this.destroyRef.destroyed) return;
      if (this.desktop && !attaching && startingProcess) {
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
      this.restore.settled(session.id, session.runtimeRevision ?? 0);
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
  private terminalHostElement(): HTMLElement | null {
    try {
      return this.container().nativeElement;
    } catch {
      return null;
    }
  }

  private fitTerminal(): void {
    if (!this.visible() || (this.remoteOutput && document.hidden)) {
      return;
    }
    try {
      if (this.keepMobileGridForKeyboard()) return;
      const proposed = this.proposeTerminalDimensions();
      if (!proposed) return;
      if (this.desktop) this.restore.rememberGrid(proposed);
      if (!this.runtimeReady) {
        // Nothing has been negotiated yet, so this client's own size is the best first guess.
        this.applyDimensions(proposed.cols, proposed.rows);
        return;
      }
      if (this.remoteOutput && this.touchInput && !this.initialReplayCompleted) return;
      if (this.touchInput && proposed.cols === this.terminal.cols && proposed.rows === this.terminal.rows) {
        this.resizeCoordinator.cancelPending();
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

  private proposeTerminalDimensions(): { cols: number; rows: number } | undefined {
    const proposed = this.fitAddon.proposeDimensions();
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
    if (!this.touchInput) return proposed;

    const width = this.terminalHostElement()?.offsetWidth ?? 0;
    if (width <= 0) return;
    // Keep the previous column fit at the same layout width. Font measurements can settle during
    // a keyboard transition, but changing columns then would rewrap and replay the terminal.
    if (this.mobileFitColumns?.width !== width) this.mobileFitColumns = { width, cols: proposed.cols };
    return { cols: this.mobileFitColumns.cols, rows: proposed.rows };
  }

  private keepMobileGridForKeyboard(): boolean {
    if (!this.touchInput) return false;
    const host = this.terminalHostElement();
    if (host && host.clientHeight > 0) this.anchorMobileHostScroll(host);

    const viewport = window.visualViewport;
    const layoutHeight = window.innerHeight;
    const height = viewport && viewport.height > 0
      ? Math.round(viewport.height * viewport.scale)
      : layoutHeight;
    const editing = document.activeElement?.matches(
      'textarea:not([readonly]), input:not([readonly]), [contenteditable="true"]',
    );
    // Safari can overlay the layout viewport. Android can shrink both viewports, so compare to
    // their last unobscured height while a field is focused.
    const unobscuredHeight = this.lastMobileViewportHeight ?? height;
    const occluded = layoutHeight - height >= MOBILE_VIEWPORT_OCCLUSION_PX ||
      (editing && unobscuredHeight - height >= MOBILE_VIEWPORT_OCCLUSION_PX);
    if (occluded) {
      this.resizeCoordinator.cancelPending();
      return true;
    }
    this.lastMobileViewportHeight = editing ? Math.max(height, unobscuredHeight) : height;
    return false;
  }

  private anchorMobileHostScroll(host: HTMLElement): void {
    const nextHeight = host.clientHeight;
    const previousHeight = this.lastMobileHostHeight;
    this.lastMobileHostHeight = nextHeight;
    if (previousHeight === null || previousHeight === nextHeight) {
      return;
    }
    const maxScroll = Math.max(0, host.scrollHeight - host.clientHeight);
    const previousMaxScroll = Math.max(0, host.scrollHeight - previousHeight);
    // Keep the prompt in view if the user is at the bottom. Leave a reader's position alone.
    if (host.scrollTop >= Math.min(maxScroll, previousMaxScroll) - 1) {
      host.scrollTop = maxScroll;
    }
  }

  protected refitAfterMobileInputBlur(): void {
    this.scheduleFit();
  }

  /**
   * Matches the emulator to a size, redrawing so the change is visible immediately.
   *
   * Reports whether the grid actually moved, because what is already on screen was drawn for the
   * grid this replaces and does not survive being rewrapped into the new one.
   */
  private isHiddenDesktopRenderer(): boolean {
    return this.desktop && !this.visible() && !this.rendererPending;
  }

  private shouldDeferHiddenDesktopWrite(data: string, replayed: boolean): boolean {
    if (!this.isHiddenDesktopRenderer()) {
      return false;
    }
    // Never feed xterm's DomRenderer while hidden under `display: none`: its WidthCache reads
    // `offsetWidth` (always 0 while hidden), skips caching, and forces a full-document reflow per
    // cell.
    if (!this.webglAddon) {
      return true;
    }
    // Replays and routine output on a hidden desktop WebGL tab would otherwise upload glyphs and
    // render off-screen only to be discarded by `redrawForOwnGrid()` on reveal.
    if (replayed) {
      return true;
    }
    if (
      this.session().agentType === 'claude' &&
      this.permissions.pendingModeSwitch(this.session())
    ) {
      return false;
    }
    return !/\x1b\[(?:[0?]?[cn]|>c)/.test(data);
  }

  private applyDimensions(cols: number, rows: number): boolean {
    const safeCols = Math.max(Math.trunc(cols), 1);
    const safeRows = Math.max(Math.trunc(rows), 1);
    if (this.terminal.cols === safeCols && this.terminal.rows === safeRows) {
      return false;
    }
    if (this.isHiddenDesktopRenderer()) {
      this.wroteWhileHidden = true;
      return false;
    }
    let readingPosition: IMarker | undefined;
    try {
      const mobileRowsOnly = this.touchInput && this.terminal.cols === safeCols;
      if (!mobileRowsOnly) {
        this.readingPositionAfterResize?.dispose();
        this.readingPositionAfterResize = undefined;
      } else if (!this.readingPositionAfterResize && this.visible()) {
        const buffer = this.terminal.buffer.active;
        if (buffer.viewportY < buffer.baseY) {
          readingPosition = this.terminal.registerMarker(buffer.viewportY - buffer.baseY - buffer.cursorY);
        }
      }
      this.terminal.resize(safeCols, safeRows);
      this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
      if (readingPosition) this.restoreReadingPositionAfterResize(readingPosition);
      return true;
    } catch {
      readingPosition?.dispose();
      // A terminal being torn down rejects the resize; the next fit will settle it.
      return false;
    }
  }

  private restoreReadingPositionAfterResize(marker: IMarker): void {
    this.readingPositionAfterResize = marker;
    // Give xterm a frame to update its scroll range before restoring the history anchor.
    window.requestAnimationFrame(() => {
      if (this.readingPositionAfterResize !== marker) return;
      this.readingPositionAfterResize = undefined;
      if (!this.destroyRef.destroyed && this.visible() && !marker.isDisposed) {
        this.restoreReadingLine(Math.min(marker.line, this.terminal.buffer.active.baseY));
      }
      marker.dispose();
    });
  }

  private restoreReadingLine(line: number): void {
    this.terminal.scrollToLine(line);
    // xterm's relative scroll can start from a scrollbar offset left over from before a
    // resize or a full replay. Once reconciled, complete the move in the same frame.
    if (this.terminal.buffer.active.viewportY !== line) this.terminal.scrollToLine(line);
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

  private readonly handleHostWheel = (event: WheelEvent): void => {
    event.stopPropagation();
    const host = this.terminalHostElement();
    const xtermElement = this.terminal.element;
    // When a shared PTY grid is smaller than the remote browser window, wheel events in the
    // surrounding margin miss `.xterm` completely. Forward them unless `.terminal-host` itself
    // still has room to pan vertically in that direction.
    if (
      !event.isTrusted ||
      event.shiftKey ||
      event.ctrlKey ||
      event.deltaY === 0 ||
      !host ||
      !xtermElement ||
      (event.target instanceof Node && xtermElement.contains(event.target))
    ) {
      return;
    }
    const maxHostScroll = host.scrollHeight - host.clientHeight;
    if (
      maxHostScroll > 1 &&
      (event.deltaY < 0 ? host.scrollTop > 0 : host.scrollTop < maxHostScroll - 1)
    ) {
      return;
    }
    event.preventDefault();
    const route = this.scrollRoute();
    if (route === 'mouseReport') {
      this.reportWheel(Math.sign(event.deltaY), { x: event.clientX, y: event.clientY });
      return;
    }
    if (route === 'cursorKeys') {
      const rows = this.wheelRows.take(wheelScrollRows(event, this.terminal.rows));
      if (rows !== 0) {
        this.sendCursorScroll(rows);
      }
      return;
    }
    if (
      this.remoteOutput &&
      event.deltaY < 0 &&
      this.terminal.buffer.active.viewportY === 0 &&
      this.hasHistory() &&
      !this.scrollbackHydrated
    ) {
      const rows = Math.min(-1, Math.trunc(wheelScrollRows(event, this.terminal.rows)) || -3);
      this.hydrateRemoteScrollback(rows);
      return;
    }
    const rows = this.wheelRows.take(wheelScrollRows(event, this.terminal.rows));
    if (rows !== 0) {
      this.terminal.scrollLines(rows);
    }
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
    if (this.remoteOutput && event.deltaY < 0 && !event.shiftKey && !event.ctrlKey &&
        this.scrollRoute() === 'viewport' && this.terminal.buffer.active.viewportY === 0 &&
        this.hasHistory() && !this.scrollbackHydrated && !this.terminalHostElement()?.scrollTop) {
      const rows = Math.min(-1, Math.trunc(wheelScrollRows(event, this.terminal.rows)) || -3);
      this.hydrateRemoteScrollback(rows);
      return false;
    }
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
    let remainingRows = rows;
    if (this.touchInput && remainingRows !== 0) {
      const host = this.terminalHostElement();
      const maxHostScroll = host ? host.scrollHeight - host.clientHeight : 0;
      if (host && maxHostScroll > 2) {
        const rowPx = Math.max(12, host.scrollHeight / Math.max(this.terminal.rows, 1));
        const desired = host.scrollTop + remainingRows * rowPx;
        const clamped = Math.max(0, Math.min(maxHostScroll, desired));
        const consumedPx = clamped - host.scrollTop;
        if (Math.abs(consumedPx) >= 1) {
          host.scrollTop = clamped;
          const consumedRows = Math.trunc(consumedPx / rowPx);
          remainingRows -= consumedRows;
          if (remainingRows === 0 || (desired >= 0 && desired <= maxHostScroll)) {
            return;
          }
        }
      }
    }
    const route = this.scrollRoute();
    if (route === 'mouseReport') {
      this.reportWheel(remainingRows);
      return;
    }
    if (route === 'cursorKeys') {
      this.sendCursorScroll(remainingRows);
      return;
    }
    if (remainingRows < 0 && this.remoteOutput && this.terminal.buffer.active.viewportY === 0 &&
        this.hasHistory() && !this.scrollbackHydrated) {
      this.hydrateRemoteScrollback(remainingRows);
      return;
    }
    this.terminal.scrollLines(remainingRows);
  }

  private resetScrollbackHydration(): void {
    this.scrollbackHydrated = false;
    this.hydratingScrollback = false;
    this.hydrateAwaitingOutput = false;
    this.hydrateEnqueued = false;
    this.hydrateWriteId = null;
    this.hydrateBaseYBefore = 0;
    this.pendingHydrateScrollRows = 0;
  }

  /**
   * Loads the host's ANSI scrollback into the live terminal the first time a remote viewer scrolls
   * past the top of a screen-only replay, instead of covering the terminal with a plain-text modal.
   */
  private hydrateRemoteScrollback(rows: number): void {
    if (
      !this.remoteOutput ||
      !this.runtimeReady ||
      this.terminal.buffer.active.type === 'alternate'
    ) {
      return;
    }
    this.pendingHydrateScrollRows += rows;
    if (this.hydratingScrollback) {
      return;
    }
    this.hydratingScrollback = true;
    this.hydrateAwaitingOutput = true;
    this.hydrateEnqueued = false;
    this.hydrateWriteId = null;
    this.hydrateBaseYBefore = this.terminal.buffer.active.baseY;
    const sessionId = this.session().id;
    const revision = this.attachedRevision;
    void this.gateway.loadScrollback(sessionId).then(
      (loaded) => {
        if (
          this.destroyRef.destroyed ||
          this.session().id !== sessionId ||
          this.attachedRevision !== revision
        ) {
          return;
        }
        this.hydratingScrollback = false;
        if (!loaded || !this.hydrateEnqueued) {
          this.hydrateAwaitingOutput = false;
          this.hydrateEnqueued = false;
          this.hydrateWriteId = null;
          this.pendingHydrateScrollRows = 0;
          return;
        }
        this.scrollbackHydrated = true;
        if (!this.hydrateAwaitingOutput && this.hydrateWriteId === null) {
          this.applyPendingHydrateScroll();
        }
      },
      () => {
        this.hydratingScrollback = false;
        this.hydrateAwaitingOutput = false;
        this.hydrateEnqueued = false;
        this.hydrateWriteId = null;
        this.pendingHydrateScrollRows = 0;
      },
    );
  }

  private finishReplayWrite(writeId: number): void {
    if (this.replayPosition && writeId === this.replayWriteId && !this.destroyRef.destroyed) {
      const position = this.replayPosition;
      this.replayPosition = undefined;
      const buffer = this.terminal.buffer.active;
      if (buffer.type === 'normal' && buffer.baseY > 0) {
        this.restoreReadingLine(restoredReadingLine(buffer, position));
      }
    }
    if (this.hydrateWriteId !== writeId) return;
    this.hydrateWriteId = null;
    if (!this.hydratingScrollback) {
      this.applyPendingHydrateScroll();
    }
  }

  private applyPendingHydrateScroll(): void {
    if (this.pendingHydrateScrollRows === 0) return;
    const delta = this.pendingHydrateScrollRows;
    this.pendingHydrateScrollRows = 0;
    if (this.terminal.buffer.active.type !== 'normal') return;
    const buffer = this.terminal.buffer.active;
    if (buffer.baseY > 0) {
      const target = Math.max(0, buffer.baseY - this.hydrateBaseYBefore + delta);
      this.terminal.scrollToLine(target);
      return;
    }
    // Older hosts ignore `includeScrollback` and reply with the visible screen alone.
    if (delta < 0 && buffer.viewportY === 0 && this.hasHistory()) {
      this.zone.run(() => this.openHistory());
    }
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
   * Hands a drag or host-margin wheel turn to an agent that tracks the mouse.
   *
   * Uses `DOM_DELTA_LINE` so xterm skips its `<50px` pixel-trackpad 0.3x damping (which swallowed
   * single-row finger drags), and clamps the target cell into the rendered grid — staying above
   * Codex CLI's bottom composer/status region, where wheel reports are ignored.
   */
  private reportWheel(rows: number, pointer: ViewportPoint = this.touchPoint): void {
    if (rows === 0) {
      return;
    }
    const target = this.terminal.element?.querySelector<HTMLElement>('.xterm-viewport');
    const screen = this.terminal.element?.querySelector<HTMLElement>('.xterm-screen');
    if (!target || !screen) {
      return;
    }
    const point = mouseWheelTargetPoint(screen.getBoundingClientRect(), pointer, {
      avoidBottomRows: this.session().agentType === 'codex' ? CODEX_COMPOSER_AVOID_ROWS : 0,
      rowHeight: this.rowHeight(),
    });
    target.dispatchEvent(
      new WheelEvent('wheel', {
        // Negative rows mean older output, which is also the direction a negative deltaY scrolls.
        deltaY: rows,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        clientX: point.x,
        clientY: point.y,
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
    // xterm turns Ctrl+C into ETX even with a selection. Intercept only viewer-owned
    // selections so an agent's own selection and OSC 52 handling keep working.
    const copyKey = event.key.toLowerCase() === 'c' || event.key === '\x03' ||
      event.keyCode === 67 || (event.key === 'Unidentified' && event.code === 'KeyC');
    if (copyKey && event.type === 'keyup') this.copyingWithKeyboard = false;
    if (copyKey && event.type === 'keydown' && !event.isComposing && !this.compositionActive &&
        !event.altKey && (event.ctrlKey !== event.metaKey) && !(event.metaKey && event.shiftKey)) {
      const selection = this.terminal.getSelection();
      // The clipboard may have completed and cleared the selection before auto-repeat.
      if (!event.repeat) this.copyingWithKeyboard = !!selection;
      if (selection || this.copyingWithKeyboard) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && selection) void this.copySelection(selection);
        return false;
      }
    }
    if (this.readOnly()) return false;
    // Windows speech IMEs can emit a virtual key while revising the sentence (xterm.js #6398).
    // Let the IME continue without xterm committing the draft ahead of compositionend.
    if (
      this.windowsDesktop &&
      event.type === 'keydown' &&
      (this.compositionActive || event.isComposing) &&
      (event.keyCode === 252 || event.key === 'Unidentified')
    ) {
      return false;
    }
    // Tab shortcuts belong to the workbench. Declining them here keeps xterm from writing an
    // escape sequence to the PTY; the event still bubbles to the shell, which acts on it.
    const restoreLayout = event.shiftKey && event.key === 'Escape' && this.layoutExpanded();
    if (workbenchShortcut(event, this.shortcuts.bindings(), true) || restoreLayout) {
      return false;
    }
    if (
      event.type === 'keydown' && event.key === 'Enter' && event.shiftKey &&
      !event.altKey && !event.ctrlKey && !event.metaKey && this.isAgentInput(this.session())
    ) {
      // Leave the candidate selection to the IME, without forwarding a CR to the PTY.
      if (this.compositionActive || event.isComposing || event.keyCode === 229) return false;
      event.preventDefault();
      this.terminal.input(agentNewline(this.session().agentType));
      return false;
    }
    // Some Windows input methods report Ctrl+V as a control character or an unidentified key.
    // WebView2 may not emit a paste event at all for native file references.
    if (
      this.windowsDesktop && this.isAgentInput(this.session()) && event.type === 'keydown' &&
      event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey &&
      (event.key.toLowerCase() === 'v' || event.key === '\x16' || event.keyCode === 86 ||
        (event.key === 'Unidentified' && event.code === 'KeyV'))
    ) {
      event.preventDefault();
      if (!event.repeat) void this.pasteFromClipboard(this.acceptsDesktopImagePaste());
      return false;
    }
    if (terminalPasteShortcut(event, this.remoteOutput)) {
      // Let the WebView deliver both image and text formats in a single paste event.
      // macOS binds native paste to Cmd+V, so Ctrl+V there needs an explicit clipboard read.
      const desktopImagePaste = this.acceptsDesktopImagePaste() && event.ctrlKey && !event.shiftKey;
      const nativePaste = this.remoteOutput || (desktopImagePaste && !/Macintosh/.test(navigator.userAgent));
      if (nativePaste && !event.repeat) return false;
      event.preventDefault();
      if (!event.repeat) void this.pasteFromClipboard(desktopImagePaste);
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

  private readonly beginComposition = (): void => {
    this.compositionActive = true;
    this.compositionAnchor?.begin();
  };

  private readonly restoreCompositionAfterUpdate = (): void =>
    this.compositionAnchor?.restoreAfterBrowserUpdate();

  private readonly endComposition = (): void => {
    this.compositionActive = false;
    this.compositionAnchor?.end();
  };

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
    this.pastedImages.hover.set(null);
    this.copyingWithKeyboard = false;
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
      if (!this.destroyRef.destroyed && this.terminal.getSelection() === text) this.terminal.clearSelection();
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
    const links = this.locatedLinksOnLine(bufferLineNumber).map((link) => this.toTerminalLink(link));
    return links.length ? links : undefined;
  }

  /** Read only the current screen, and only when requested. No scanning on PTY output. */
  protected toggleScreenLinks(): void {
    if (this.screenLinks()) {
      this.screenLinks.set(null);
      return;
    }
    const buffer = this.terminal.buffer.active;
    const lines: TerminalLineText[] = [];
    const last = Math.min(buffer.length, buffer.viewportY + this.terminal.rows);
    for (let row = buffer.viewportY + 1; row <= last;) {
      const logical = this.terminalLine(row);
      if (logical.text.length <= 8192) lines.push(logical);
      row = Math.max(row, logical.positions.at(-1)?.y ?? row) + 1;
    }
    const session = this.session();
    this.screenLinks.set(terminalPreviewLinks(lines, this.terminal.cols, {
      branch: this.gitBranch() || session.branch,
      directory: session.workingDirectory,
    }));
  }

  protected openScreenLink(item: LocatedTerminalLink): void {
    this.screenLinks.set(null);
    if (this.readOnly() || this.session().accountLogin) return;
    void this.openLink(item.link, item.fallback);
  }

  private locatedLinksOnLine(bufferLineNumber: number): LocatedTerminalLink[] {
    // Read a handful of neighboring logical lines for programs that issue their own line breaks.
    // Soft-wrapped rows already belong to the same logical line and are read together.
    const lines = [this.terminalLine(bufferLineNumber)];
    const lastBufferRow = this.terminal.buffer.active.length;
    for (let distance = 0; distance < 6; distance += 1) {
      const before = (lines[0].positions[0]?.y ?? 1) - 1;
      const after = (lines.at(-1)?.positions.at(-1)?.y ?? lastBufferRow) + 1;
      if (before > 0) lines.unshift(this.terminalLine(before));
      if (after <= lastBufferRow) lines.push(this.terminalLine(after));
      if (before <= 0 && after > lastBufferRow) break;
    }
    return locateTerminalLinks(lines, this.terminal.cols)
      .filter(({ range }) => range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber);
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

  private toTerminalLink(match: LocatedTerminalLink): ILink {
    const terminalLink: ILink = {
      range: match.range,
      text: match.link.text,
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
        if (event.ctrlKey && event.button === 0) this.activateLink(match);
      },
    };
    return terminalLink;
  }

  private activateLink(match: LocatedTerminalLink): void {
    // The link provider may have run before the rest of the path arrived in the buffer.
    // Only refresh the same match, so reused screen cells cannot redirect an earlier link.
    const { link, range: { start } } = match;
    const current = this.locatedLinksOnLine(start.y).find((candidate) =>
      candidate.range.start.x === start.x && candidate.range.start.y === start.y &&
      candidate.link.kind === link.kind && candidate.link.text.startsWith(link.text),
    ) ?? match;
    void this.openLink(current.link, current.fallback);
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

  private activateOscLink(event: MouseEvent, uri: string): void {
    if (event.button !== 0 || this.terminal.hasSelection()) return;
    const link = parseTerminalOscLink(uri);
    if (!link) return;
    const image = link.kind === 'path' && this.pastedImages.fromPath(link.text);
    if (image && !this.readOnly()) return this.pastedImages.open(image);
    void this.openLink(link);
  }

  private async openUrlLink(raw: string): Promise<void> {
    const url = previewUrl(raw);
    if (isDevelopmentAddress(url)) {
      this.projectPreview.openUrl(url, this.workspaceId());
      return;
    }
    if (this.desktop) {
      await this.gateway.openUrl(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  private async openLink(
    { kind, text, line = 1, column = 1 }: Omit<TerminalLink, 'start' | 'end'>,
    continuation?: TerminalLink,
    destination: 'preview' | 'external' = 'preview',
  ): Promise<void> {
    try {
      if (destination === 'external' && kind === 'path') {
        await this.gateway.openPath(text, this.session().workingDirectory);
        return;
      }
      await (kind === 'url'
        ? this.openUrlLink(text)
        : this.projectPreview.openUserPath(this.workspaceId(), text, {
            workingDirectory: this.session().workingDirectory,
            line,
            column,
            continuation: continuation && {
              path: continuation.text,
              line: continuation.line,
              column: continuation.column,
            },
          }));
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

  protected readonly canOpenDirectory = this.desktop;

  private openExternalPathAt(event: MouseEvent): void {
    // A context menu can arrive before xterm's async link provider has fired hover.
    // Use buffer cells, including scrollback and wrapped lines, for the hit test.
    const screen = this.terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
    if (!screen?.width || !screen.height) return;
    const x = 1 + Math.floor((event.clientX - screen.left) * this.terminal.cols / screen.width);
    const row = 1 + Math.floor((event.clientY - screen.top) * this.terminal.rows / screen.height);
    if (x < 1 || x > this.terminal.cols || row < 1 || row > this.terminal.rows) return;
    const y = this.terminal.buffer.active.viewportY + row;
    const hit = ({ start, end }: ILink['range']) =>
      (y > start.y || (y === start.y && x >= start.x)) &&
      (y < end.y || (y === end.y && x <= end.x));
    const link = this.hoveredOsc && hit(this.hoveredOsc.range)
      ? parseTerminalOscLink(this.hoveredOsc.uri)
      : this.locatedLinksOnLine(y).find(({ range }) => hit(range))?.link;
    if (link?.kind === 'path') void this.openLink(link, undefined, 'external');
  }

  /**
   * Handles right-click as copy-or-paste, the convention terminals on Windows follow.
   *
   * The native WebView2 menu is suppressed: letting it paste as well delivers the text twice,
   * once through the menu and once through this handler.
   */
  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    if (event.ctrlKey && event.button === RIGHT_MOUSE_BUTTON) {
      if (this.desktop && !this.readOnly() && !this.session().accountLogin) this.openExternalPathAt(event);
      return;
    }
    const selection = this.terminal.getSelection();
    if (selection) {
      void this.copySelection(selection);
      return;
    }
    void this.pasteFromClipboard();
  };

  private isDesktopCodex(): boolean {
    return this.desktop && this.session().agentType === 'codex' && !this.session().accountLogin;
  }

  private acceptsDesktopImagePaste(): boolean {
    const session = this.session();
    return (
      this.desktop &&
      supportsDesktopImagePaste(session.agentType) &&
      this.isAgentInput(session)
    );
  }

  private isAgentInput(session: TerminalSession): boolean {
    return session.agentType !== 'shell' && !session.accountLogin && !session.commonActionId;
  }

  /** Clipboard insertion never includes a submit key. Some TUIs enable mode 2004 before
   * the viewer attaches, so a missing mode flag must not turn pasted lines into commands. */
  private async pasteText(text: string, target: TerminalSession): Promise<void> {
    const current = this.session();
    if (!text || this.destroyRef.destroyed || this.readOnly() || isFinishedCommonAction(current) ||
        target.id !== current.id || target.runtimeRevision !== current.runtimeRevision) return;
    if (!this.isAgentInput(current)) {
      await this.gateway.write(current, text);
      return;
    }
    if (!this.runtimeReady || this.attachedRevision === null ||
        this.appState.hasTerminalExited(current.id)) {
      throw new Error('Terminal input is unavailable');
    }
    await this.writeUserInput(bracketedPaste(text));
  }

  private readonly handleBrowserPaste = (event: ClipboardEvent): void => {
    const acceptsImage = this.remoteOutput || this.acceptsDesktopImagePaste();
    if (!acceptsImage && !this.isAgentInput(this.session())) return;
    if (!event.clipboardData || event.defaultPrevented) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (this.agentPastePending || this.readOnly() || isFinishedCommonAction(this.session())) return;

    const image = acceptsImage ? clipboardImage(event.clipboardData) : null;
    const text = event.clipboardData.getData('text/plain');
    // Snapshot the event before an asynchronous native read invalidates its DataTransfer.
    if (this.desktop && this.isAgentInput(this.session()) &&
        (!text || event.clipboardData.files.length || event.clipboardData.types?.includes('Files'))) {
      void this.pasteFromClipboard(false, { image, text });
      return;
    }
    const paste = image
      ? this.pasteTerminalImage(image)
      : this.pasteText(text, this.session());
    void paste.catch((error) => this.reportClipboardFailure('paste', error));
  };

  private imagePasteTarget(): { session: TerminalSession; revision: number } {
    const revision = this.attachedRevision;
    if (
      !this.runtimeReady || revision === null || this.readOnly() ||
      isFinishedCommonAction(this.session()) || this.session().accountLogin ||
      this.appState.hasTerminalExited(this.session().id)
    ) {
      throw new Error('Terminal input is unavailable');
    }
    if (this.imageUpload()) throw new Error(this.i18n.t('terminal.imageUploadBusy'));
    return { session: this.session(), revision };
  }

  private async tryPasteWindowsImage(session: TerminalSession, revision: number): Promise<boolean> {
    // Keep the image progress indicator out of ordinary text pastes.
    const progress = window.setTimeout(() => {
      this.imageUpload.set({ phase: 'reading', percent: null });
    }, 150);
    try {
      // Only a definite "no image" permits a text paste. Retrying a failed PTY write
      // could insert an image twice or type its accompanying text into the prompt.
      const before = this.pastedImages.beforePaste();
      const result = await this.gateway.pasteWindowsClipboardImage(session, revision);
      if (!result) return false;
      if (result.png && this.sameImageTarget(session, revision)) {
        this.pastedImages.remember(result.name, result.png, before);
      }
      return true;
    } finally {
      window.clearTimeout(progress);
      this.imageUpload.set(null);
    }
  }

  private sameImageTarget(session: TerminalSession, revision: number): boolean {
    return !this.destroyRef.destroyed && !this.readOnly() && this.session().id === session.id &&
      this.attachedRevision === revision && (this.session().runtimeRevision ?? 0) === revision;
  }

  protected readonly pasteTerminalImage = async (image: Blob): Promise<void> => {
    const { session, revision } = this.imagePasteTarget();
    this.imageUpload.set({ phase: 'reading', percent: null });
    try {
      const encoded = await encodeClipboardImage(image, (percent) =>
        this.imageUpload.set({ phase: 'reading', percent }),
      );
      // Neither transport reports progress while the host stages and inserts the image.
      this.imageUpload.set({ phase: 'sending', percent: null });
      const before = this.pastedImages.beforePaste();
      const name = await this.gateway.pasteImage(session, revision, encoded);
      if (this.sameImageTarget(session, revision)) this.pastedImages.remember(name, encoded, before);
    } finally {
      this.imageUpload.set(null);
    }
  };

  private async pasteFromClipboard(
    readImage = this.remoteOutput,
    captured?: { image: File | null; text: string },
  ): Promise<void> {
    const session = this.session();
    const revision = this.attachedRevision;
    if (this.agentPastePending || this.readOnly() || isFinishedCommonAction(session)) return;
    const localAgent = this.desktop && this.isAgentInput(session);
    if (localAgent && (this.imageUpload() || !this.runtimeReady || revision === null)) return;
    const current = () => !this.destroyRef.destroyed && !this.readOnly() &&
      this.session().id === session.id && this.session().runtimeRevision === session.runtimeRevision &&
      this.attachedRevision === revision && (!localAgent ||
        (this.runtimeReady && this.isAgentInput(this.session()) && !this.appState.hasTerminalExited(session.id)));
    if (localAgent) this.agentPastePending = true;
    try {
      if (localAgent) {
        const paths = await readClipboardFilePaths();
        if (!current()) return;
        if (paths) {
          await this.pasteText(paths, session);
          return;
        }
      }
      if (readImage && this.windowsDesktop && this.acceptsDesktopImagePaste() && revision !== null) {
        if (await this.tryPasteWindowsImage(session, revision) || !current()) return;
      } else {
        const image = captured?.image ?? (readImage ? await readBrowserClipboardImage() : null);
        if (image) {
          if (current()) await this.pasteTerminalImage(image);
          return;
        }
      }
      const text = captured?.text ?? await readClipboardText();
      if (current()) await this.pasteText(text, session);
    } catch (error) {
      if (!this.destroyRef.destroyed) this.reportClipboardFailure('paste', error);
    } finally {
      if (localAgent) this.agentPastePending = false;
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
      if (document.hasFocus()) {
        if (this.desktop) {
          void this.claimTerminalSize();
        }
        if (this.autoFocusEnabled() && !this.pastedImages.selected()) {
          this.terminal.focus();
        }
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
    if (this.remoteOutput && this.touchInput && !this.initialReplayCompleted) return;
    if (this.keepMobileGridForKeyboard()) return;
    const proposed = this.proposeTerminalDimensions();
    if (!proposed) return;
    const cols = Math.max(proposed.cols, 1);
    const rows = Math.max(proposed.rows, 1);
    const currentCols = this.ptyGrid?.cols ?? this.terminal.cols;
    const currentRows = this.ptyGrid?.rows ?? this.terminal.rows;
    const matchesPty = cols === currentCols && rows === currentRows;
    if (matchesPty && cols === this.terminal.cols && rows === this.terminal.rows) {
      this.claimedByThisView = true;
      this.lastClaimedGrid = { cols, rows };
      return;
    }
    if (matchesPty) {
      this.claimedByThisView = true;
      this.lastClaimedGrid = { cols, rows };
      this.applyDimensions(cols, rows);
      return;
    }
    try {
      this.lastClaimedGrid = { cols, rows };
      await this.gateway.resize(this.session().id, cols, rows, true);
      this.claimedByThisView = true;
    } catch (error) {
      this.claimedByThisView = false;
      console.warn('Terminal claim failed', this.errorMessage(error));
    }
  }

  /** Any sign the user started working in this view hands it the terminal's size. */
  private readonly claimOnFocus = (): void => void this.claimTerminalSize();

  /** Returning to the desktop window reclaims desktop width even when xterm kept DOM focus. */
  private readonly claimOnWindowFocus = (): void => {
    if (this.desktop && this.active() && this.visible()) {
      void this.claimTerminalSize();
    }
  };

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
    if (!this.claimedByThisView && this.ptyGrid) {
      this.applyDimensions(this.ptyGrid.cols, this.ptyGrid.rows);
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
    if (!this.visible() && !(this.remoteOutput && this.touchInput)) {
      // A hidden panel is `display: none`: it has no size to fit to, it never claims the terminal,
      // and its renderer has no box to paint onto. Whatever lands here was laid out for whichever
      // grid the PTY happened to have and drawn by a renderer that could not draw, so it has to be
      // drawn again once the view is on screen with a grid of its own.
      this.wroteWhileHidden = true;
    }
    if (replayed && this.hydrateAwaitingOutput) {
      this.hydrateEnqueued = true;
    }
    // Defer xterm parsing and off-screen WebGL/DOM rendering on hidden desktop tabs; `wroteWhileHidden`
    // guarantees a clean backend redraw when the tab is revealed, while remote mode stays untouched.
    if (!this.shouldDeferHiddenDesktopWrite(data, replayed)) {
      if (this.remoteOutput) this.outputBuffer.enqueue(data, replayed);
      else this.writeOutput(data, replayed);
    }
    // Replayed scrollback was already analysed when it first arrived. Feeding a whole terminal's
    // history back through the task, handoff and startup readers on every reconnect is what made
    // restoring terminals stall, and it would count the same output twice.
    if (replayed) {
      return;
    }
    if (this.session().agentType === 'claude') {
      this.permissionPrefix = this.permissions.observeOutput(this.session(), data, this.permissionPrefix);
    }
    if (this.windowsDesktop && this.isDesktopCodex() && !this.readOnly()) {
      const phase = (this.updateDetector ??= new CodexUpdateDetector()).ingest(data);
      if (phase) {
        void this.codexUpdates.handle(
          this.session(),
          this.workspaceId(),
          phase,
          Math.max(this.terminal.cols, 20),
          Math.max(this.terminal.rows, 5),
        );
      }
    }
    if (this.session().accountLogin) this.loginFeedback.observeOutput(this.session().id, data);
    this.outputCaptured.emit({ terminalId: this.session().id, data });
    this.diagnoseOutput(data);
  }

  private writeOutput(data: string, replayed: boolean): void {
    if (this.activeReplayChunks) {
      // A reconnect can append a delta while the preceding screen is still being parsed.
      // Keep the suffix and live writes in wire order until that screen is complete.
      this.pendingAfterReplay.push({ data, replayed });
      return;
    }
    if (replayed) {
      const writeId = ++this.replayWriteId;
      if (!this.hydratingScrollback && replacesTerminalHistory(data)) {
        this.replayPosition ??= captureReadingPosition(this.terminal.buffer.active);
      }
      if (this.hydrateAwaitingOutput) {
        this.hydrateAwaitingOutput = false;
        this.hydrateWriteId = writeId;
      }
      if (this.remoteOutput && data.length > REMOTE_REPLAY_CHUNK_CHARS) {
        this.writeChunkedReplay(data, writeId);
        return;
      }
      // The callback runs after this complete history update has been parsed.
      this.replayGate.begin();
      this.terminal.write(data, () => {
        this.replayGate.end();
        this.finishReplayWrite(writeId);
      });
      return;
    }
    const session = this.session();
    const pending = session.agentType === 'claude' && this.permissions.pendingModeSwitch(session);
    if (!pending) {
      this.terminal.write(data);
      return;
    }
    // A keepalive or cursor blink must not promote a footer left over from a replay.
    const before = this.renderedClaudeMode();
    this.terminal.write(data, () => {
      if (this.destroyRef.destroyed || this.permissions.pendingModeSwitch(this.session()) !== pending) return;
      const mode = this.renderedClaudeMode();
      if (mode && mode !== before) this.permissions.observeModeFooter(session, pending, mode);
    });
  }

  private renderedClaudeMode() {
    const buffer = this.terminal.buffer.active;
    // ConPTY can leave the cursor on the redrawn footer or move it to an unrelated
    // animation. Other renderers restore it to the input above the status lines.
    const rows: string[] = [];
    const bottom = Math.max(0, this.terminal.rows - 3);
    for (let row = this.terminal.rows - 1; row >= bottom; row--) {
      rows.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '');
    }
    for (let row = buffer.cursorY; row < Math.min(bottom, buffer.cursorY + 9); row++) {
      rows.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '');
    }
    return claudeModeFooter(rows);
  }

  /**
   * Feeds a large remote scrollback snapshot across animation frames so a 600-row ANSI log
   * never blocks touch gestures or UI interactions on mobile browsers.
   */
  private writeChunkedReplay(data: string, writeId: number): void {
    const chunks = splitReplayChunks(data, REMOTE_REPLAY_CHUNK_CHARS);
    this.activeReplayChunks = chunks;
    this.replayGate.begin();
    let index = 0;

    const writeNext = (): void => {
      if (this.destroyRef.destroyed || this.activeReplayChunks !== chunks) return;
      this.replayChunkFrame = undefined;
      const chunk = chunks[index];
      index += 1;
      const isLast = index >= chunks.length;
      if (!isLast) {
        this.terminal.write(chunk, () => {
          if (this.destroyRef.destroyed || this.activeReplayChunks !== chunks) return;
          this.replayChunkFrame = window.requestAnimationFrame(writeNext);
        });
        return;
      }
      this.terminal.write(chunk, () => {
        if (this.activeReplayChunks !== chunks) return;
        this.activeReplayChunks = undefined;
        this.replayGate.end();
        this.finishReplayWrite(writeId);
        const queued = this.pendingAfterReplay.splice(0);
        for (const pending of queued) {
          if (!this.destroyRef.destroyed) {
            this.writeOutput(pending.data, pending.replayed);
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
    if (this.activeReplayChunks) {
      this.activeReplayChunks = undefined;
      this.pendingAfterReplay = [];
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
    // The primary workbench already sees the same PTY output.
    if (!workbenchWindowId()) {
      this.statusChanged.emit({ terminalId: id, status: RUNTIME_ISSUE_STATUS[issue] });
    }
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
