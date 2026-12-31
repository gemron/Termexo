import { NgTemplateOutlet } from '@angular/common';
import { NewYearGreetingComponent } from './shared/new-year-greeting';
import './core/i18n/approval.i18n';
import './core/i18n/terminal-switcher.i18n';
import './core/i18n/session-resume.i18n';
import './core/i18n/workspace-tools.i18n';
import { RemoteReadOnlyViewComponent } from './remote/remote-read-only-view';
import { ProjectPreviewPanelComponent } from './preview/project-preview-panel';
import { agentReference, type FileInsertion, type ReferenceTarget } from './preview/file-reference';
import { ProjectPreviewService, type ProjectPreviewSession } from './core/services/project-preview.service';
import { CommonActionsDialogComponent } from './dialogs/common-actions-dialog';
import { PinnedActionsBarComponent } from './workspace/pinned-actions-bar';
import { CommonActionsService } from './core/services/common-actions.service';
import { ampStartupError, isOpenCodeComposerIdle, normalizeStartupFrame } from './core/models/agent-startup';
import { isGitAgent, matchesGitTask, type GitTask } from './core/models/git-agent';
import { normalizedActionDirectory, terminalCommonAction, type CommonActionTerminalRequest } from './core/models/common-action';
import type { ProfileSaveCompleted, SettingsProfileKind } from './dialogs/profile-drafts';
import { ModelCatalogService } from './core/services/model-catalog.service';
import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  Injector,
  linkedSignal,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';

import {
  ACCOUNT_AGENT_TYPES,
  type AccountAgentType,
  type AccountProfile,
  AccountProfileInput,
  type AgentEvent,
  AgentProtocol,
  BackgroundSessionResolution,
  chronologicalAgentEvents,
  ClaudeBackgroundSession,
  compatibleNativeSessionId,
  isAccountAgentType,
  matchesAgentRuntime,
  type ManagedAgentType,
  McpProfileInput,
  type ModelProfile,
  ModelProfileInput,
  needsCredential,
  type NativeAgentType,
  NetworkProfileInput,
  NetworkTestResult,
  profileModel,
  profileServes,
  resolveAccountProfileId,
  type SessionContextHandoff,
} from './core/models/agent.models';
import {
  AgentType,
  type ApprovalLevel,
  DEFAULT_TERMINAL_FONT_SIZE,
  LayoutMode,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  normalizeTerminalFontSize,
  normalizeTerminalGridDimension,
  ANTIGRAVITY_DEFAULT_MODEL,
  KIMI_DEFAULT_MODEL,
  OPENCODE_DEFAULT_MODEL,
  TerminalStatus,
  TerminalSession,
  Workspace,
  AGENT_ICONS,
  AGENT_LABELS,
  TERMINAL_STATUS_META,
} from './core/models/workspace.models';
import type { HandoffPackage, HandoffRecord } from './core/models/handoff';
import type { HandoffProgress } from './core/models/handoff-progress';
import { MAX_PROMPT_BYTES, redactSensitiveContent, type PromptAsset } from './core/models/prompt-assets';
import type { RepositoryTarget } from './core/models/git.models';
import { createId } from './core/models/identifiers';

/** Visual tone for the corner toast region; the template maps each tone to a colour and icon. */
export type ToastTone = 'success' | 'info' | 'attention' | 'error';
export type TabSwitcherStyle = 'stack' | 'split';
const TAB_SWITCHER_STYLE_STORAGE_KEY = 'termexo.tabSwitcherStyle';
import {
  BRACKETED_PASTE_START,
  bracketedPaste,
  CODEX_LONG_PROMPT_CHARS,
  CodexPromptPaste,
  generatedAgentPrompt,
  TERMINAL_INPUT_SETTLE_MS,
  TERMINAL_PASTE_SETTLE_MS,
  terminalPromptWrites,
} from './core/models/terminal-input';
import type { TodoContinuationRequest, TodoTask } from './core/models/todo.models';
import {
  compatibleTodoSessionId,
  isReusableTodoTerminal,
  todoWorkingDirectory,
} from './core/models/todo.models';
import { I18nService } from './core/i18n/i18n.service';
import { WorkbenchShortcutsService } from './core/services/workbench-shortcuts.service';
import { localizeQuotaLabel } from './core/models/quota-label';
import { TranslatePipe } from './core/i18n/translate.pipe';
import {
  clearedNoticeStatus,
  collectGlobalTerminalNotices,
  createAttentionBanner,
  type GlobalNoticeCategory,
  globalNoticeCategory,
  globalNoticeKey,
  GlobalTerminalNotice,
  isAttentionNotice,
  newGlobalNotices,
} from './core/models/terminal-notifications';
import { AppearancePreferencesService } from './core/services/appearance-preferences.service';
import { AgentService } from './core/services/agent.service';
import { AccountLoginFeedbackService } from './core/services/account-login-feedback.service';
import { AppStateService } from './core/services/app-state.service';
import { DirectoryPickerService } from './core/services/directory-picker.service';
import { DesktopNotificationService } from './core/services/desktop-notification.service';
import { HandoffService } from './core/services/handoff.service';
import { GitService } from './core/services/git.service';
import { PromptAssetService } from './core/services/prompt-asset.service';
import { AgentStartupService } from './core/services/agent-startup.service';
import { ApprovalSettingsService } from './core/services/approval-settings.service';
import { isApprovalFor, launchOverrides, resolveTerminalApprovalLevel } from './core/models/approval.models';
import { AgentPermissionsService } from './core/services/agent-permissions.service';
import { CodexUpdateService } from './core/services/codex-update.service';
import { TerminalRestoreService } from './core/services/terminal-restore.service';
import { TodoService } from './core/services/todo.service';
import { RemoteConnectionService } from './core/services/remote-connection.service';
import {
  hasBackend,
  isTauriRuntime,
  remoteRuntimeInfo,
  runtimeMode,
  workbenchWindowId,
} from './core/services/tauri-runtime';
import { openPaneWindow, PaneWindow, type PaneTarget } from './workbench/pane-window';
import { UpdateCheck, UpdateService } from './core/services/update.service';
import { FloatingWidgetService } from './core/services/floating-widget.service';
import {
  buildFloatingWidgetSnapshot,
  type FloatingNoticeAction,
  type FloatingNoticeItem,
} from './core/models/floating-widget.models';
import { WebviewStatusService } from './core/services/webview-status.service';
import { WindowControlsService } from './core/services/window-controls.service';
import {
  TerminalExitEvent,
  terminalEventMatchesSession,
  TerminalGatewayService,
} from './core/services/terminal-gateway.service';
import { AgentSettingsDialogComponent, type SettingsTab } from './dialogs/agent-settings-dialog';
import {
  ClaudeLaunchDialogComponent,
  ClaudeLaunchDialogValue,
} from './dialogs/claude-launch-dialog';
import { CodexLaunchDialogComponent, CodexLaunchDialogValue } from './dialogs/codex-launch-dialog';
import {
  AntigravityLaunchDialogComponent,
  type AntigravityLaunchDialogValue,
} from './dialogs/antigravity-launch-dialog';
import {
  OpenCodeLaunchDialogComponent,
  type OpenCodeLaunchDialogValue,
} from './dialogs/opencode-launch-dialog';
import { PiLaunchDialogComponent, type PiLaunchDialogValue } from './dialogs/pi-launch-dialog';
import {
  GrokLaunchDialogComponent,
  type GrokLaunchDialogValue,
} from './dialogs/grok-launch-dialog';
import {
  KimiLaunchDialogComponent,
  type KimiLaunchDialogValue,
} from './dialogs/kimi-launch-dialog';
import { AmpLaunchDialogComponent, type AmpLaunchDialogValue } from './dialogs/amp-launch-dialog';
import './core/i18n/amp.i18n';
import { CreateWorkspaceDialogComponent } from './dialogs/create-workspace-dialog';
import { DirectoryPromptDialogComponent } from './dialogs/directory-prompt-dialog';
import { WebviewUpgradeDialogComponent } from './dialogs/webview-upgrade-dialog';
import { WindowCloseDialogComponent } from './dialogs/window-close-dialog';
import { BackgroundSessionDialogComponent } from './dialogs/background-session-dialog';
import { DeleteWorkspaceDialogComponent } from './dialogs/delete-workspace-dialog';
import { EditWorkspaceDialogComponent } from './dialogs/edit-workspace-dialog';
import type { WorkspaceAppearanceValue } from './dialogs/edit-workspace-dialog';
import { MergeWorkspaceDialogComponent } from './dialogs/merge-workspace-dialog';
import { AccountSwitchDialogComponent } from './dialogs/account-switch-dialog';
import { ModelSwitchDialogComponent, ModelSwitchValue } from './dialogs/model-switch-dialog';
import { BatchModelDialogComponent, type BatchProgress } from './dialogs/batch-model-dialog';
import {
  batchTargets, canSwitchAgentModel, defaultModelLabel, matchesBatchChoice, runningProfile, sameBatchTarget,
  type BatchChoice, type BatchRequest, type BatchTarget,
} from './core/models/batch-model-switch';
import { prepareModelLaunch } from './core/services/batch-model-launch';
import { terminalStatusAfterStart } from './terminal/terminal-startup-status';
import {
  HandoffDialogComponent,
  type HandoffGenerateRequest,
  type HandoffSendRequest,
} from './dialogs/handoff-dialog';
import { PromptLibraryDialogComponent } from './dialogs/prompt-library-dialog';
import { RemoteHostsDialogComponent } from './dialogs/remote-hosts-dialog';
import { SessionCenterDialogComponent } from './dialogs/session-center-dialog';
import {
  type ResumeSessionValue,
  SessionResumeDialogComponent,
  type SessionLaunchProfiles,
  type TerminalHandoffSource,
} from './dialogs/session-resume-dialog';
import { InspectorPanelComponent } from './inspector/inspector-panel';
import { RemoteAccessGateComponent } from './remote/remote-access-gate';
import { RemoteConnectionBadgeComponent } from './remote/remote-connection-badge';
import { AgentLaunchOptionsComponent } from './shared/agent-launch-options/agent-launch-options';
import { AnchoredMenuDirective } from './shared/anchored-menu.directive';
import { IconComponent } from './shared/icon/icon';
import { TopbarOverflowMenuComponent } from './shared/topbar-overflow-menu/topbar-overflow-menu';
import { WorkspaceOnboardingComponent } from './workspace/workspace-onboarding';
import {
  DEFAULT_TERMINAL_FONT_NAME,
  isTerminalFontAvailable,
  normalizeTerminalFontName,
  terminalFontFamily,
  TERMINAL_FONT_NAME_STORAGE_KEY,
} from './terminal/terminal-font';
import { TerminalInputStatusTracker } from './terminal/terminal-input-status';
import { AGENT_INTERRUPT_SEQUENCE, AMP_INTERRUPT_SEQUENCE, workbenchShortcut } from './terminal/terminal-key-sequences';
import { quickKeySequence } from './terminal/terminal-quick-key-sequences';
import { DockTabsComponent } from './workbench/dock-tabs';
import { DockSurfaceComponent } from './workbench/dock-surface';
import { WORKSPACE_TOOL_TABS, type WorkspaceTool } from './workbench/workspace-tools';
import { WorkbenchDock, workbenchStorageKey, type DockTab, type TabDrop, type TabAction } from './workbench/workbench-dock';
import { type DockSource, layoutCapacity, reconcile } from './workbench/dock-layout';
import { TerminalToolbarComponent } from './terminal/terminal-toolbar';
import { TerminalTabControlsComponent, type TerminalPaneLayoutAction } from './terminal/terminal-tab-controls';
import { TerminalWorkbenchComponent } from './terminal/terminal-workbench';
import type { TerminalPreviewPage, TerminalStackTab } from './terminal/terminal-card-preview';
import {
  parseAnsiScreenSnapshot,
  TERMINAL_PREVIEW_COLUMNS,
  TERMINAL_PREVIEW_ROWS,
  type TerminalScreenSnapshot,
} from './terminal/terminal-screen-snapshot';
import { createTerminalTheme } from './terminal/terminal-theme';
import { TerminalCloseConfirmComponent } from './terminal/terminal-close-confirm';
import type { CloseConfirmAnchor } from './terminal/terminal-close-request';
import { TodoBoardComponent } from './todo/todo-board';
import { ProjectPanelComponent } from './project/project-panel';
import { ProjectRecordsService, projectScope } from './core/services/project-records.service';
import type { MemoryTransfer, ProjectOpen } from './project/project-memory';
import type { WorkScene } from './project/work-scene';
import { ServerQueueComponent } from './remote/server-queue';
import { WorkCenterComponent } from './work-center/work-center';
import { WorkCenterState } from './work-center/work-center-state';
import { taskItem, type WorkItem } from './core/models/work-center';
import { CLI_NATIVE_PROFILE_ID, explicitCliModel, matchesRunningModel } from './core/models/launch-model-choice';
import { ProjectFilesComponent } from './workspace/project-files';
import { PaneResizerComponent } from './shared/pane-resizer';
import { WorkspaceSidebarComponent } from './workspace/workspace-sidebar';
import { GitWorkbenchComponent } from './git/git-workbench';

type SidebarResizeTarget = 'workspace' | 'inspector';
type OpenWorkspaceTool = { workspaceId: string | null; tool: WorkspaceTool };
type WorkspaceView = 'terminal' | 'preview' | WorkspaceTool;
type TabScope = 'current' | 'all' | 'attention';
type WorkbenchTab =
  | { view: 'terminal'; id: string; terminal: TerminalSession; workspaceId: string; workspaceName: string }
  | { view: 'preview'; id: string; preview: ProjectPreviewSession }
  | { view: WorkspaceTool; id: WorkspaceTool };

const WORKSPACE_TOOL_TABS_STORAGE_KEY = 'termexo.workspaceToolTabs.v1';

/** How a resume should proceed once the CLI's hold on the session has been dealt with. */
interface BackgroundReclaim {
  /** False when the user chose to leave a running session alone, so nothing is launched. */
  proceed: boolean;
  forkSession: boolean;
  attachShortId?: string;
}

interface BackgroundPlan {
  blocking: Map<string, ClaudeBackgroundSession>;
  resolution: BackgroundSessionResolution;
}

/** `MouseEvent.button` value for the middle button, which closes a tab. */
const WORKSPACE_SIDEBAR_DEFAULT_WIDTH = 208;
const WORKSPACE_SIDEBAR_MIN_WIDTH = 168;
const WORKSPACE_SIDEBAR_MAX_WIDTH = 360;
const INSPECTOR_DEFAULT_WIDTH = 280;
const INSPECTOR_MIN_WIDTH = 240;
const INSPECTOR_MAX_WIDTH = 460;
const INSPECTOR_AUTO_COLLAPSE_WIDTH = 900;
const WORKSPACE_SIDEBAR_AUTO_COLLAPSE_WIDTH = 760;
/**
 * Below this the window is a phone held upright, reached through remote access.
 *
 * At that width the split layouts stop being usable — two panels would each get a strip too
 * short to read a wrapped agent reply in — so the workspace is drawn single, and the controls
 * that only steer splitting leave the toolbar to the tab strip.
 */
const PHONE_LAYOUT_MAX_WIDTH = 640;
// Leave room for the file tree and a usable terminal after both sidebars are measured.
const FILES_DOCK_MIN_WIDTH = 580;
const FILES_WIDTH_KEY = 'termexo.projectFilesWidth';
const FILES_MAX_WIDTH = 640;
const FILES_PIN_KEY = 'termexo.projectFilesPinned';
const FILES_RIGHT_KEY = 'termexo.projectFilesPinnedRight';
const RIGHT_DOCK_TAB_KEY = 'termexo.rightDockTab';
const RIGHT_DOCK_TABS = [
  { id: 'files', icon: 'folder-tree', label: 'files.title' },
  { id: 'status', icon: 'gauge', label: 'inspector.title' },
] as const;
type RightDockTab = (typeof RIGHT_DOCK_TABS)[number]['id'];
const TAB_DRAG_EDGE_PX = 32;
/** How often the repository is re-read while a view that shows it is open and unwatched. */
const GIT_POLL_INTERVAL_MS = 3_000;
/**
 * The safety net once the backend watches the repository: changes arrive as events, and this only
 * catches one the watcher missed — a file system that delivers them late, or not at all.
 */
const GIT_WATCHED_POLL_INTERVAL_MS = 60_000;
/** The task board needs the repository only for the count on the Git tab, so it checks rarely. */
const GIT_IDLE_POLL_INTERVAL_MS = 15_000;
/** Matches the backend default for a profile that has never had a threshold set. */
const DEFAULT_ALERT_THRESHOLD = 80;
/** Checks for model activity often, while the backend cache controls actual provider requests. */
const QUOTA_ACTIVITY_CHECK_INTERVAL_MS = 30_000;
/** Keeps a short completed model turn eligible for the next automatic refresh. */
const QUOTA_RECENT_ACTIVITY_WINDOW_MS = 90_000;
/**
 * How a finished sign-in is noticed.
 *
 * The login CLI writes its credentials the moment the browser flow returns, but it does not
 * necessarily exit — waiting for the process to end can mean waiting forever. Polling the
 * account instead catches the new state a few seconds after the user finishes, whether or not
 * the terminal is still open.
 */
const ACCOUNT_LOGIN_POLL_INTERVAL_MS = 4_000;
const ACCOUNT_LOGIN_POLL_TIMEOUT_MS = 300_000;
/** The global notice button's summary, one count per kind of notice in this order. */
const GLOBAL_NOTICE_SUMMARY_KEYS: ReadonlyArray<{ category: GlobalNoticeCategory; key: string }> = [
  { category: 'waiting', key: 'notice.waitingCount' },
  { category: 'issue', key: 'notice.issueCount' },
  { category: 'completed', key: 'notice.completedCount' },
];

function readStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value === 'true';
  } catch {
    return fallback;
  }
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  } catch {
    return fallback;
  }
}

function readStoredString(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function readStoredWorkspaceTools(): OpenWorkspaceTool[] {
  try {
    const saved: unknown = JSON.parse(readStoredString(workbenchStorageKey(WORKSPACE_TOOL_TABS_STORAGE_KEY), '[]'));
    if (!Array.isArray(saved)) return [];

    const tabs: OpenWorkspaceTool[] = [];
    for (const item of saved) {
      if (!item || typeof item !== 'object') continue;
      const { workspaceId, tool } = item as Partial<OpenWorkspaceTool>;
      if (typeof tool !== 'string' || !Object.hasOwn(WORKSPACE_TOOL_TABS, tool)) continue;
      if (typeof workspaceId !== 'string' && workspaceId !== null) continue;
      if (workspaceId === '' || (workspaceId === null && tool !== 'sessions')) continue;
      if (!tabs.some((tab) => tab.workspaceId === workspaceId && tab.tool === tool)) {
        tabs.push({ workspaceId, tool });
      }
    }
    return tabs;
  } catch {
    return [];
  }
}

@Component({
  selector: 'app-root',
  imports: [
    NgTemplateOutlet,
    NewYearGreetingComponent,
    DockTabsComponent,
    DockSurfaceComponent,
    RemoteReadOnlyViewComponent,
    ProjectPreviewPanelComponent,
    CommonActionsDialogComponent,
    PinnedActionsBarComponent,
    AgentLaunchOptionsComponent,
    AnchoredMenuDirective,
    AgentSettingsDialogComponent,
    ClaudeLaunchDialogComponent,
    CodexLaunchDialogComponent,
    AntigravityLaunchDialogComponent,
    OpenCodeLaunchDialogComponent,
    GrokLaunchDialogComponent,
    KimiLaunchDialogComponent,
    AmpLaunchDialogComponent,
    PiLaunchDialogComponent,
    CreateWorkspaceDialogComponent,
    DirectoryPromptDialogComponent,
    BackgroundSessionDialogComponent,
    DeleteWorkspaceDialogComponent,
    EditWorkspaceDialogComponent,
    HandoffDialogComponent,
    GitWorkbenchComponent,
    IconComponent,
    InspectorPanelComponent,
    TopbarOverflowMenuComponent,
    WorkspaceOnboardingComponent,
    MergeWorkspaceDialogComponent,
    AccountSwitchDialogComponent,
    ModelSwitchDialogComponent,
    BatchModelDialogComponent,
    PromptLibraryDialogComponent,
    RemoteAccessGateComponent,
    RemoteConnectionBadgeComponent,
    RemoteHostsDialogComponent,
    SessionCenterDialogComponent,
    SessionResumeDialogComponent,
    TerminalToolbarComponent,
    TerminalTabControlsComponent,
    TerminalWorkbenchComponent,
    TerminalCloseConfirmComponent,
    TodoBoardComponent,
    WorkCenterComponent,
    ServerQueueComponent,
    ProjectPanelComponent,
    TranslatePipe,
    WebviewUpgradeDialogComponent,
    WindowCloseDialogComponent,
    ProjectFilesComponent,
    PaneResizerComponent,
    WorkspaceSidebarComponent,
  ],
  templateUrl: './app.html',
  styleUrls: ['./app.scss', './attention-banner.scss'],
})
export class App {
  private readonly injector = inject(Injector);
  protected readonly state = inject(AppStateService);
  protected readonly shortcuts = inject(WorkbenchShortcutsService);
  private readonly appearance = inject(AppearancePreferencesService);
  protected readonly commonActions = inject(CommonActionsService);
  protected readonly hasPinnedActions = computed(() =>
    this.state.activeWorkspace()?.commonActions?.some(action => action.pinned),
  );
  protected readonly preview = inject(ProjectPreviewService);
  private pendingCommonActionLaunch: string | null = null;
  private readonly pendingCodexPastes = new Map<string, CodexPromptPaste>();
  private readonly returnToCommonActionReview = signal<{ workspaceId: string; requestId: string } | null>(null);
  protected readonly agents = inject(AgentService);
  private readonly loginFeedback = inject(AccountLoginFeedbackService);
  protected readonly modelCatalog = inject(ModelCatalogService);
  protected readonly i18n = inject(I18nService);
  protected readonly updates = inject(UpdateService);
  protected readonly windowControls = inject(WindowControlsService);
  protected readonly remoteConnection = inject(RemoteConnectionService);
  protected readonly previewMode = runtimeMode() === 'preview';
  protected readonly canOpenDirectory = runtimeMode() === 'desktop';
  protected readonly profileSaving = signal(false);
  /**
   * Set while a profile delete round-trip is in flight so the four delete buttons (and their
   * confirmation row) stay disabled for the duration. The dialog disables every editor button
   * via its `busy()` input, but that input previously had no delete signal and only `agents.busy()`
   * flipped when something else (CLI install, npm update) was busy — so a delete could fire while
   * another profile's save was still running, and the user could double-submit a delete.
   */
  protected readonly profileDeleting = signal(false);
  /** True only in the browser client served by the desktop app's remote access server. */
  protected readonly remoteMode = this.remoteConnection.mode === 'remote';
  protected readonly standaloneServer = this.remoteMode && !!remoteRuntimeInfo()?.headless;
  private readonly paneId = workbenchWindowId();
  protected readonly paneWindow = this.paneId ? new PaneWindow(this.paneId) : null;
  protected readonly paneState = signal<'loading' | 'ready' | 'unavailable'>('loading');
  private readonly paneTerminalIds = signal<ReadonlySet<string>>(new Set());
  protected readonly directoryPicker = inject(DirectoryPickerService);
  protected readonly webviewStatus = inject(WebviewStatusService);
  private readonly desktopNotifications = inject(DesktopNotificationService);
  private readonly floatingWidget = inject(FloatingWidgetService);
  private readonly terminalGateway = inject(TerminalGatewayService);
  protected readonly restore = inject(TerminalRestoreService);
  private readonly restoreReady = signal(runtimeMode() !== 'desktop');
  protected readonly promptAssets = inject(PromptAssetService);
  protected readonly handoffs = inject(HandoffService);
  protected readonly git = inject(GitService);
  protected readonly todos = inject(TodoService);
  private readonly projectRecords = inject(ProjectRecordsService);
  protected readonly projectPanel = linkedSignal<ProjectOpen | null>(() => {
    this.projectIdentity();
    return null;
  });
  private readonly projectIdentity = computed(() => {
    const w = this.state.activeWorkspace();
    return w && !this.remoteMode && this.workCenterEnabled ? JSON.stringify(projectScope(w)) : '';
  });
  protected readonly workCenter = new WorkCenterState(this.state, this.todos, this.restore);
  protected get workCenterEnabled(): boolean {
    return (!this.remoteMode || this.standaloneServer) && !this.paneWindow && !this.remoteConnection.readOnly();
  }
  protected readonly sourceError = signal<'workspaces' | 'tasks' | null>(null);
  protected readonly workProblem = computed(() => {
    if (this.sourceError()) return this.sourceError();
    if (this.todos.storageError()) return 'save' as const;
    return this.workCenter.overview().unavailable.length ? 'tasks' as const : null;
  });
  protected readonly workRetrying = signal(false);
  protected readonly workOrigin = signal<{
    workspaceId: string; key: string; name: string; zoom: boolean;
    terminal?: { id: string; revision: number; sessionId?: string };
  } | null>(null);
  protected readonly agentStartup = inject(AgentStartupService);
  protected readonly approvalSettings = inject(ApprovalSettingsService);
  private readonly agentPermissions = inject(AgentPermissionsService);
  protected readonly switchingApprovalTerminalId = signal<string | null>(null);
  private readonly codexUpdates = inject(CodexUpdateService);
  private readonly handledEventKeys = new Set<string>();
  private readonly handledPlanAlertKeys = new Set<string>();
  private readonly mountedWorkspaceIds = signal<string[]>([]);
  /** Set once the stored workspaces are in place, which is when notices start meaning anything. */
  protected readonly workspacesLoaded = signal(false);
  /** Null until the notices this client loaded with have been taken as already announced. */
  private previousGlobalNoticeKeys: ReadonlySet<string> | null = null;
  private resizeStartX = 0;
  private resizeStartWidth = 0;
  private previousViewportWidth = Number.POSITIVE_INFINITY;
  private recentsDrag?: {
    pointerId: number;
    terminalId: string;
    row: HTMLElement;
    startY: number;
    startScroll: number;
    x: number;
    y: number;
  };
  private recentsDragFrame?: number;
  private recentsReturnFocus?: HTMLElement;
  private recentsHoverOnly = false;
  private recentsHoverTimer?: number;
  /** Pending or settled load of the task-flow wording; see {@link loadTodoTranslations}. */
  private todoTranslations?: Promise<void>;

  /** True while the window is phone width; kept in step by `adaptLayoutToViewport`. */
  protected readonly phoneLayout = signal(window.innerWidth <= PHONE_LAYOUT_MAX_WIDTH);
  protected readonly createWorkspaceOpen = signal(false);
  protected readonly creatingWorkspace = signal(false);
  protected readonly createWorkspaceError = signal<string | null>(null);
  private readonly pendingOnboardingAgent = signal<AgentType | null>(null);
  private readonly workspaceTabScope = computed(() => this.state.activeWorkspace()?.id ?? null);
  protected readonly workspaceView = linkedSignal({
    source: this.workspaceTabScope,
    computation: (): WorkspaceView => 'terminal',
  });
  // A delayed lazy import must never open an old task when the user returns later.
  protected readonly workDetailRequest = linkedSignal<WorkItem | null>(() => {
    this.workspaceTabScope();
    this.workspaceView();
    return null;
  });
  private readonly openedWorkspaceTools = signal<OpenWorkspaceTool[]>(this.paneWindow ? [] : readStoredWorkspaceTools());
  protected readonly workspaceTools = computed(() => {
    const workspaceId = this.workspaceTabScope();
    return this.openedWorkspaceTools().filter((tab) => tab.workspaceId === workspaceId);
  });
  protected readonly workspaceToolTabs = WORKSPACE_TOOL_TABS;
  private readonly workspaceMain = viewChild<ElementRef<HTMLElement>>('workspaceMain');
  protected readonly filesButton = viewChild<ElementRef<HTMLButtonElement>>('filesButton');
  protected readonly rightSidebarButton = viewChild<ElementRef<HTMLButtonElement>>('rightSidebarButton');
  private readonly workspaceMainWidth = signal(0);
  private readonly workspaceWithInspectorWidth = signal(0);
  protected readonly preferredFilesWidth = signal(readStoredWidth(FILES_WIDTH_KEY, 0, 196, FILES_MAX_WIDTH));
  protected readonly filesWidthLimit = computed(() =>
    Math.max(196, Math.min(FILES_MAX_WIDTH, this.workspaceMainWidth() - 340)),
  );
  protected readonly filesWidth = computed(() => Math.min(this.filesWidthLimit(),
    this.preferredFilesWidth() || Math.max(218, Math.min(304, Math.round(this.workspaceMainWidth() * 0.26))),
  ));
  protected readonly rightDockLimit = computed(() =>
    Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, this.workspaceMainWidth() - 320)),
  );
  protected readonly rightDockWidth = computed(() => Math.min(this.inspectorWidth(), this.rightDockLimit()));
  private readonly filesPinned = signal(readStoredBoolean(FILES_PIN_KEY, false));
  private readonly filesRight = signal(readStoredBoolean(FILES_RIGHT_KEY, false));
  private readonly filesHidden = signal(false);
  protected readonly canDockFiles = computed(() =>
    !this.phoneLayout() && this.workspaceMainWidth() >= FILES_DOCK_MIN_WIDTH,
  );
  protected readonly canDockFilesRight = computed(() =>
    !this.phoneLayout() && this.workspaceWithInspectorWidth() >= FILES_DOCK_MIN_WIDTH,
  );
  protected readonly filesDockAvailable = computed(() =>
    !this.paneWindow && this.filesPinned() && !!this.workspaceTabScope() &&
    !this.terminalFocusMode() && (this.filesRight() ? this.canDockFilesRight() : this.canDockFiles()),
  );
  protected readonly filesDocked = computed(() => this.filesDockAvailable() && !this.filesHidden());
  // The shared switch stays in place even when both right panes are collapsed.
  protected readonly rightDockAvailable = computed(() => this.filesDockAvailable() && this.filesRight());
  protected readonly rightSidebarAvailable = computed(() =>
    !this.paneWindow && !this.phoneLayout() && !this.terminalFocusMode() &&
    (this.rightDockAvailable() || (!!this.state.activeWorkspace() && this.hasVisibleTerminal())),
  );
  protected readonly filesDockedRight = computed(() => this.rightDockAvailable() && !this.filesHidden());
  protected readonly rightTabs = RIGHT_DOCK_TABS;
  protected readonly rightTab = signal<RightDockTab>(
    RIGHT_DOCK_TABS.find(tab => tab.id === readStoredString(RIGHT_DOCK_TAB_KEY, 'files'))?.id ?? 'files',
  );
  protected readonly projectFilesVisible = computed(() => this.filesFloating() ||
    (this.filesDocked() && (!this.filesRight() || this.rightTab() === 'files')));
  // Use the total width (including the inspector) so hiding it can't trigger an
  // immediate reopen loop. An explicit reveal still wins in the current split.
  private readonly tightSplit = computed(() => {
    const width = this.workspaceWithInspectorWidth();
    const min = this.dock.scene().min.width;
    const tree = this.filesPinned() && !this.filesRight() && !this.filesHidden()
      ? this.preferredFilesWidth() || 304 : 0;
    return min && width && width < min + this.inspectorWidth() + tree + 16 ?
      this.workspaceTabScope() + ':' + min : null;
  });
  private readonly revealTightInspector = linkedSignal({
    source: this.tightSplit, computation: (): boolean => false,
  });
  protected readonly inspectorVisible = computed(() => !this.paneWindow && this.inspectorOpen() &&
    !this.rightDockAvailable() && (!this.tightSplit() || this.revealTightInspector()));
  protected readonly filesFloating = linkedSignal({
    source: () => this.filesDocked() || this.terminalFocusMode() ? null : this.workspaceTabScope(),
    computation: () => false,
  });
  private readonly sessionCenter = viewChild<SessionCenterDialogComponent>('sessionCenter');
  private readonly tabMenuTrigger = viewChild<ElementRef<HTMLButtonElement>>('tabMenuTrigger');
  private readonly recentsDialog = viewChild<ElementRef<HTMLElement>>('recentsDialog');
  private readonly recentsDeck = viewChild<ElementRef<HTMLElement>>('recentsDeck');
  private readonly tabSearchInput = viewChild<ElementRef<HTMLInputElement>>('tabSearchInput');
  private readonly workbenches = viewChildren(TerminalWorkbenchComponent);
  protected readonly workbenchTabs = computed<WorkbenchTab[]>(() => {
    const workspace = this.state.activeWorkspace();
    const terminals = workspace?.terminals.filter(t => !this.paneWindow || this.paneTerminalIds().has(t.id)).map((terminal) => ({
      view: 'terminal' as const, id: terminal.id, terminal,
      workspaceId: workspace.id, workspaceName: workspace.name,
    })) ?? [];
    return [
      ...terminals,
      ...this.preview.workspaceTabs().map((preview) => ({
        view: 'preview' as const, id: preview.id, preview,
      })),
      ...this.workspaceTools().map(({ tool }) => ({ view: tool, id: tool })),
    ];
  });
  private readonly activeWorkbenchTabIndex = computed(() => {
    const view = this.workspaceView();
    const id = view === 'terminal' ? this.activeTerminalId()
      : view === 'preview' ? this.preview.activeTab()?.id : view;
    return this.workbenchTabs().findIndex((tab) => tab.view === view && tab.id === id);
  });
  protected readonly activeWorkbenchTab = computed(() =>
    this.workbenchTabs()[this.activeWorkbenchTabIndex()],
  );
  private tabKey(tab: WorkbenchTab): string {
    return this.workbenchTabId(tab.view, tab.id);
  }

  private readonly dockSource = computed<DockSource>(() => {
    const workspace = this.state.activeWorkspace();
    const active = this.activeWorkbenchTab();
    return {
      workspace: this.paneWindow ? null : workspace?.id ?? null,
      keys: this.workbenchTabs().map(tab => this.tabKey(tab)),
      selected: active ? this.tabKey(active) : '',
      legacyPins: (workspace?.terminals ?? []).filter(t => t.tabPinned).map(t => this.workbenchTabId('terminal', t.id)),
      mode: this.paneWindow ? 'single' : workspace?.layout ?? 'single',
      columns: normalizeTerminalGridDimension(workspace?.gridColumns),
      rows: normalizeTerminalGridDimension(workspace?.gridRows),
    };
  }, { equal: (a,b) => a.workspace === b.workspace && a.selected === b.selected &&
    a.mode === b.mode && a.columns === b.columns && a.rows === b.rows &&
    a.keys.length === b.keys.length && a.keys.every((key,i) => key === b.keys[i]) &&
    a.legacyPins.length === b.legacyPins.length && a.legacyPins.every((key,i) => key === b.legacyPins[i]) });

  protected readonly dock = new WorkbenchDock(
    this.dockSource, () => this.phoneLayout() || this.terminalFocusMode(),
    () => this.workspacesLoaded() && !this.remoteConnection.readOnly(),
  );
  private readonly tabByKey = computed(() => new Map(this.workbenchTabs().map(tab => [this.tabKey(tab), tab])));
  private readonly orderedTabs = computed(() => this.dock.keys().map(key => this.tabByKey().get(key)!));
  private readonly pickerTabs = computed(() => [
    ...this.orderedTabs(),
    ...this.dock.layout().hidden.map(key => this.tabByKey().get(key)!),
  ]);
  protected readonly dockTabs = computed<DockTab[]>(() => {
    const pins = new Set(this.dock.layout().pins);
    return this.orderedTabs().map((tab): DockTab => {
      const key = this.tabKey(tab);
      const pinned = pins.has(key);
      if (tab.view === 'terminal') return {
        key, pinned, kind: 'terminal', label: tab.terminal.name,
        title: this.terminalTabTitle(tab.terminal), icon: this.agentIcons[tab.terminal.agentType],
        tone: this.restore.statusMeta(tab.terminal).tone, paneId: 'terminal-pane-' + tab.id,
      };
      if (tab.view === 'preview') return {
        key, pinned, kind: 'preview', label: tab.preview.title(),
        title: tab.preview.file()?.path || tab.preview.url() || tab.preview.title(),
        icon: tab.preview.url() ? 'link' : 'folder-tree', paneId: 'content-preview-panel-' + tab.id,
      };
      const tool = WORKSPACE_TOOL_TABS[tab.view];
      const label = this.i18n.t(tool.label);
      return { key, pinned, label, title: label, kind: 'tool', icon: tool.icon, paneId: 'workspace-tool-panel-' + tab.id };
    });
  });
  protected readonly backgroundTabs = computed(() =>
    this.pickerTabs().filter(tab => !this.dock.insets().has(this.tabKey(tab))),
  );
  protected readonly hasVisibleTerminal = computed(() => this.visibleTerminalIds().length > 0);
  protected readonly gitPaneVisible = computed(() => this.dock.insets().has(this.workbenchTabId('git', 'git')));
  protected readonly foldedTabPreviewIcons = computed(() =>
    this.backgroundTabs().slice(0, 3)
      .map((tab) => ({
        id: this.workbenchTabId(tab.view, tab.id),
        icon:
          tab.view === 'terminal'
            ? this.agentIcons[tab.terminal.agentType]
            : tab.view === 'preview'
              ? 'folder'
              : WORKSPACE_TOOL_TABS[tab.view].icon,
        tone: tab.view === 'terminal' ? this.restore.statusMeta(tab.terminal).tone : ('neutral' as const),
      })),
  );
  protected readonly foldedTabsSummary = computed(() => {
    let attention = 0;
    let progress = 0;
    let completed = 0;
    for (const tab of this.backgroundTabs()) {
      if (tab.view !== 'terminal') continue;
      const tone = this.restore.statusMeta(tab.terminal).tone;
      if (tone === 'attention' || tone === 'warning' || tone === 'danger') attention += 1;
      else if (tone === 'progress') progress += 1;
      else if (tone === 'success') completed += 1;
    }
    const pulseTone: 'attention' | 'progress' | 'success' | null = attention
      ? 'attention'
      : progress
        ? 'progress'
        : completed
          ? 'success'
          : null;
    return { attention, progress, completed, pulseTone };
  });
  // A session menu belongs to one visible pane, even when another pane owns input.
  // Live status updates should not dismiss it or retarget its actions.
  protected readonly terminalMenuId = linkedSignal({
    source: computed(() => [this.dock.layout().focus, ...this.visibleTerminalIds()].join('|')),
    computation: (): string | null => null,
  });
  protected readonly tabMenuOpen = linkedSignal({
    source: this.workspaceTabScope,
    computation: () => false,
  });
  protected readonly tabQuery = linkedSignal({
    source: this.tabMenuOpen,
    computation: () => '',
  });
  protected readonly otherTerminalCount = computed(() => this.state.workspaces()
    .reduce((count, workspace) => count + (workspace.id === this.workspaceTabScope() ? 0 : workspace.terminals.length), 0));
  protected readonly attentionNotices = computed(() => this.globalTerminalNotices().filter(isAttentionNotice));
  private readonly chosenTabScope = linkedSignal<TabScope | null>(() => {
    this.tabMenuOpen();
    return null;
  });
  protected readonly tabScope = computed<TabScope>(() => this.chosenTabScope() ??
    (this.otherTerminalCount() && (this.tabQuery().trim() || this.workbenchTabs().length < 2) ? 'all' : 'current'));
  protected readonly tabScopesVisible = computed(() =>
    !!this.otherTerminalCount() || !!this.attentionNotices().length || this.tabScope() !== 'current');
  protected readonly tabScopes = ['current', 'all', 'attention'] as const;
  private readonly allPickerTabs = computed<WorkbenchTab[]>(() => [
    ...this.pickerTabs(),
    ...this.state.workspaces().filter(workspace => workspace.id !== this.workspaceTabScope())
      .flatMap(workspace => workspace.terminals.map(terminal => ({
        view: 'terminal' as const, id: terminal.id, terminal,
        workspaceId: workspace.id, workspaceName: workspace.name,
      }))),
  ]);
  private readonly scopedPickerTabs = computed(() => {
    const scope = this.tabScope();
    if (scope === 'current') return this.pickerTabs();
    const all = this.allPickerTabs();
    if (scope === 'all') return all;
    const terminals = new Map(all.filter(tab => tab.view === 'terminal').map(tab => [tab.id, tab]));
    return this.attentionNotices().flatMap(notice => {
      const tab = terminals.get(notice.terminalId);
      return tab && tab.workspaceId === notice.workspaceId ? [tab] : [];
    });
  });
  protected readonly tabPickerItems = computed(() => {
    const query = this.tabQuery().trim().toLocaleLowerCase();
    const candidates = this.scopedPickerTabs();
    if (!query) return candidates;
    const words = query.split(/\s+/);
    return candidates.filter(tab => {
      const fields = tab.view === 'terminal'
        ? [tab.terminal.name, tab.workspaceName, tab.terminal.agentType, AGENT_LABELS[tab.terminal.agentType],
          tab.terminal.model, tab.terminal.branch, tab.terminal.workingDirectory, this.terminalStatusLabel(tab.terminal)]
        : [tab.view === 'preview' ? tab.preview.title() : this.i18n.t(WORKSPACE_TOOL_TABS[tab.view].label)];
      const text = fields.join(' ').toLocaleLowerCase();
      return words.every(word => text.includes(word));
    });
  });
  protected readonly recentsFocusIndex = linkedSignal({
    source: () => ({ open: this.tabMenuOpen(), query: this.tabQuery(), scope: this.tabScope(), items: this.tabPickerItems() }),
    computation: ({ open, query, scope, items }, previous): number => {
      if (!open || !previous?.source.open) return Math.max(0, items.findIndex(tab => this.tabKey(tab) === untracked(this.dock.layout).focus));
      if (previous.source.scope !== scope && scope === 'attention') {
        return Math.max(0, items.findIndex(tab => tab.id !== untracked(this.activeTerminalId)));
      }
      if (previous.source.scope !== scope) return 0;
      if (previous.source.query !== query) return 0;
      const focused = previous.source.items[previous.value];
      if (!focused) return 0;
      const index = items.findIndex((tab) => tab.id === focused.id && tab.view === focused.view);
      return index >= 0 ? index : Math.max(0, Math.min(previous.value, items.length - 1));
    },
  });
  protected readonly tabSwitcherStyle = signal<TabSwitcherStyle>(
    readStoredString(TAB_SWITCHER_STYLE_STORAGE_KEY, 'stack') === 'split' ? 'split' : 'stack',
  );
  protected readonly recentsPreviewTab = computed(() => this.tabPickerItems()[this.recentsFocusIndex()]);
  private readonly recentsPeekMode = signal<'pointer' | 'keyboard' | null>(null);
  protected readonly recentsPreviewDirection = signal<-1 | 0 | 1>(0);
  private readonly recentsPreviewId = computed(() => {
    if (!this.tabMenuOpen()) return null;
    const tab = this.recentsPreviewTab();
    if (this.tabSwitcherStyle() === 'split') {
      return this.tabScope() !== 'current' && tab?.view === 'terminal' ? tab.id : null;
    }
    return this.tabMenuOpen() && this.recentsPeekMode() && this.workspaceView() === 'terminal' &&
      !this.draggedTerminalId() && tab?.view === 'terminal' && tab.id !== this.activeTerminalId()
      ? tab.id
      : null;
  });
  private readonly recentsSnapshot = signal<{
    id: string;
    screen: TerminalScreenSnapshot | null;
    loading: boolean;
  } | null>(null);
  private readonly recentsPreviewWorkspace = computed(() => {
    const tab = this.recentsPreviewTab();
    return tab?.view === 'terminal' ? tab.workspaceId : null;
  });
  protected readonly terminalSwitcherStack = computed<TerminalStackTab[]>(() => {
    if (!this.tabMenuOpen() || this.tabSwitcherStyle() !== 'stack' || this.workspaceView() !== 'terminal') {
      return [];
    }
    const activeId = this.activeTerminalId();
    const focused = this.recentsPreviewTab();
    const focusedId = focused?.view === 'terminal' ? focused.id : null;
    return this.scopedPickerTabs()
      .filter((tab): tab is Extract<WorkbenchTab, { view: 'terminal' }> => tab.view === 'terminal')
      .map((tab) => ({
        id: tab.id,
        title: tab.terminal.name,
        agent: tab.terminal.agentType,
        tone: this.restore.statusMeta(tab.terminal).tone,
        current: tab.id === activeId,
        focused: tab.id === focusedId,
      }));
  });
  protected readonly terminalPreviewPage = computed<TerminalPreviewPage | null>(() => {
    if (this.tabSwitcherStyle() !== 'stack') return null;
    const snapshot = this.recentsSnapshot();
    if (!snapshot || snapshot.id !== this.recentsPreviewId()) return null;
    const tabs = this.scopedPickerTabs();
    const index = tabs.findIndex((tab) => tab.view === 'terminal' && tab.id === snapshot.id);
    const tab = tabs[index];
    if (tab?.view !== 'terminal') return null;
    return {
      id: tab.id,
      title: this.tabScope() === 'current' ? tab.terminal.name : tab.workspaceName + ' · ' + tab.terminal.name,
      agent: tab.terminal.agentType,
      index,
      activeIndex: tabs.findIndex(item => item === this.activeWorkbenchTab()),
      screen: snapshot.screen,
      loading: snapshot.loading,
    };
  });
  protected readonly recentsInset = signal(8);
  protected readonly recentsSnapshots = signal<Record<string, TerminalScreenSnapshot>>({});
  protected readonly recentsCardFontFamily = computed(() => terminalFontFamily(this.terminalFontName()));
  protected readonly recentsCardFontSize = computed(() => normalizeTerminalFontSize(this.terminalFontSize()));
  private readonly recentsDropTarget = signal<{ id: string; after: boolean } | null>(null);
  protected readonly recentsDropGap = computed(() => {
    const target = this.recentsDropTarget();
    if (!target) return null;
    const index = this.tabPickerItems().findIndex((tab) => tab.view === 'terminal' && tab.id === target.id);
    return index < 0 ? null : index + Number(target.after);
  });
  protected readonly renamingTerminalId = linkedSignal({
    source: this.workspaceTabScope,
    computation: (): string | null => null,
  });
  protected readonly busyTodoTaskId = signal<string | null>(null);
  protected readonly editingWorkspaceId = signal<string | null>(null);
  protected readonly claudeLaunchOpen = signal(false);
  protected readonly codexLaunchOpen = signal(false);
  protected readonly pendingGitLaunch = signal<GitTask | null>(null);
  protected readonly openCodeLaunchOpen = signal(false);
  protected readonly grokLaunchOpen = signal(false);
  protected readonly piLaunchOpen = signal(false);
  protected readonly launchingPi = signal(false);
  protected readonly antigravityLaunchOpen = signal(false);
  protected readonly launchingAntigravity = signal(false);
  protected readonly kimiLaunchOpen = signal(false);
  protected readonly launchingKimi = signal(false);
  protected readonly ampLaunchOpen = signal(false);
  protected readonly launchingAmp = signal(false);
  protected readonly remoteHostsOpen = signal(false);
  // Pin the library to what the user opened. A background switch must never retarget a paste.
  protected readonly promptLibraryOpen = signal<{
    workspaceId: string;
    terminalId?: string;
    revision?: number;
  } | null>(null);
  protected readonly canSavePrompt = computed(() =>
    !!this.promptLibraryOpen() && !this.remoteConnection.readOnly() &&
    this.promptLibraryOpen()?.workspaceId === this.state.activeWorkspace()?.id,
  );
  protected readonly promptTarget = computed(() => {
    const source = this.promptLibraryOpen();
    const terminal = this.state.activeTerminal();
    if (!this.canSavePrompt() || !source || !terminal || terminal.id !== source.terminalId ||
        (terminal.runtimeRevision ?? 0) !== source.revision || terminal.agentType === 'shell' ||
        terminal.accountLogin || this.state.hasTerminalExited(terminal.id) ||
        ['STARTING', 'STOPPED', 'DISCONNECTED', 'FAILED', 'WAITING_APPROVAL'].includes(terminal.status)) {
      return null;
    }
    return terminal;
  });
  protected readonly promptTargetHasDraft = computed(() => {
    const target = this.promptTarget();
    return !!target && this.promptAssets.hasDraft(target.id);
  });
  protected readonly fileTarget = computed<ReferenceTarget | null>(() => {
    const workspace = this.state.activeWorkspace();
    const terminal = this.state.activeTerminal();
    if (!workspace || !terminal || terminal.agentType === 'shell' || terminal.accountLogin ||
        terminal.commonActionId || this.remoteConnection.readOnly() || this.state.hasTerminalExited(terminal.id) ||
        ['STARTING', 'STOPPED', 'DISCONNECTED', 'FAILED', 'WAITING_APPROVAL'].includes(terminal.status) ||
        this.codexUpdates.current(terminal)) return null;
    return {
      id: terminal.id, workspaceId: workspace.id, revision: terminal.runtimeRevision ?? 0,
      name: terminal.name, workingDirectory: terminal.workingDirectory || workspace.projectPath,
    };
  });

  protected async insertFileReference({ file, target }: FileInsertion): Promise<void> {
    const current = this.fileTarget();
    const terminal = this.state.activeTerminal();
    // A context menu can outlive a tab change, an exit or a restart of the same terminal.
    if (!terminal || !current || current.id !== target.id || current.workspaceId !== target.workspaceId ||
        current.revision !== target.revision || current.workingDirectory !== target.workingDirectory ||
        this.state.hasTerminalExited(target.id) || this.pendingCodexPastes.has(target.id)) {
      this.showToast(this.i18n.t('files.noAgent'), 'attention');
      return;
    }
    const reference = agentReference(file, current.workingDirectory);
    if (!reference) {
      this.showToast(this.i18n.t('files.badReference'), 'attention');
      return;
    }
    // A single paste at the caret preserves the rest of the draft and never submits it.
    const space = this.promptAssets.needsSeparator(terminal.id) ? ' ' : '';
    const data = bracketedPaste(space + reference + ' ');
    const view = this.workspaceView();
    const tab = this.preview.activeTabId();
    try {
      await this.terminalGateway.write(terminal, data, { guardRuntimeRevision: true });
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
      return;
    }
    const latest = this.findTerminal(target.id);
    if (latest?.workspace.id !== target.workspaceId ||
        (latest.terminal.runtimeRevision ?? 0) !== target.revision) return;
    this.handleTerminalInput({ terminalId: target.id, data });
    if (this.fileTarget()?.id !== target.id || this.workspaceView() !== view ||
        this.preview.activeTabId() !== tab) return;
    this.filesFloating.set(false);
    this.selectTerminal(target.id);
    this.focusSelectedTerminal();
    this.showToast(this.i18n.t('files.inserted', { name: target.name }));
  }
  /** Empty until the shell reports it, and in browser preview, where there is no packaged build. */
  protected readonly appVersion = signal('');
  /** Login terminal id to the account it signs in, so its exit can refresh that account. */
  private readonly pendingAccountLogins = new Map<string, string>();
  protected readonly handoffOpen = signal(false);
  protected readonly handoffPreview = signal<HandoffPackage | null>(null);
  protected readonly packageProgress = signal<HandoffProgress | null>(null);
  protected readonly centerHandoffProgress = signal<HandoffProgress | null>(null);
  protected readonly terminalHandoffProgress = signal<HandoffProgress | null>(null);
  protected readonly terminalHandoff = signal<{
    session: TerminalHandoffSource;
    previousProfiles: SessionLaunchProfiles;
  } | null>(null);
  protected readonly terminalHandoffStarting = signal(false);
  protected readonly terminalHandoffError = signal<string | null>(null);
  protected readonly settingsOpen = signal(false);
  protected readonly settingsInitialTab = signal<SettingsTab>('diagnostics');
  protected readonly settingsInitialModelProfileId = signal('');
  protected readonly profileSaveCompleted = signal<ProfileSaveCompleted | null>(null);
  /** The agent the settings window opens on when a launch dialog sent the user to install it. */
  protected readonly settingsInitialCliAgent = signal<ManagedAgentType | ''>('');
  protected readonly modelSwitchOpen = signal(false);
  protected readonly batchModelAgent = signal<NativeAgentType | null>(null);
  protected readonly batchProgress = signal<BatchProgress | null>(null);
  protected readonly batchSnapshot = signal<readonly BatchTarget[] | null>(null);
  protected readonly batchFailures = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly batchNotice = signal('');
  protected readonly batchModelTargets = computed(() => batchTargets(this.state.workspaces()));
  protected readonly canBatchSwitchModels = computed(() =>
    !this.remoteConnection.readOnly() && !this.batchProgress() &&
    this.state.workspaces().some(workspace => workspace.terminals.some(canSwitchAgentModel)),
  );
  /** Only the single-terminal dialog may use this ID. Batch operations carry explicit targets. */
  protected readonly modelSwitchTerminalId = signal<string | null>(null);
  /** Agent type to preselect when the switch targets one terminal. */
  protected readonly modelSwitchAgentType = signal<AgentProtocol | null>(null);
  protected readonly modelSwitchTerminal = computed(() =>
    this.state.activeWorkspace()?.terminals.find(terminal => terminal.id === this.modelSwitchTerminalId()),
  );
  protected readonly switchSettingsProfile = signal('');
  protected readonly accountSwitchOpen = signal(false);
  protected readonly switchingAccount = signal(false);
  /** Terminal the account switch applies to; accounts are always switched one terminal at a time. */
  protected readonly accountSwitchTerminalId = signal<string | null>(null);
  protected readonly accountSwitchAgentType = signal<AccountAgentType | null>(null);
  protected readonly accountSwitchTerminal = computed(() => {
    const terminalId = this.accountSwitchTerminalId();
    if (!terminalId) {
      return null;
    }
    return this.state.activeWorkspace()?.terminals.find((item) => item.id === terminalId) ?? null;
  });
  /** Resolved the same way the terminal's own chip is labelled, so both name one account. */
  protected readonly accountSwitchCurrentId = computed(() => {
    const terminal = this.accountSwitchTerminal();
    if (!terminal || !isAccountAgentType(terminal.agentType)) {
      return '';
    }
    return (
      resolveAccountProfileId(
        this.agents.accountProfiles(),
        terminal.agentType,
        terminal.accountProfileId,
      ) ?? ''
    );
  });
  protected readonly agentMenuOpen = signal(false);
  /** Background sessions awaiting the user's decision; empty closes the dialog. */
  protected readonly backgroundSessions = signal<readonly ClaudeBackgroundSession[]>([]);
  private readonly backgroundQuestions: {
    sessions: readonly ClaudeBackgroundSession[];
    resolve: (resolution: BackgroundSessionResolution) => void;
  }[] = [];
  private claudeRestoreBatch?: {
    workspaceId: string;
    sessions: Map<string, string>;
    plan: Promise<BackgroundPlan & { idle: Set<string> }>;
  };
  /** The tab being dragged, which also tells the strip a reorder is in progress. */
  protected readonly draggedTerminalId = signal<string | null>(null);
  /** The gap the dragged tab would drop into, counted between tabs rather than over them. */
  protected readonly workspaceSidebarOpen = signal(
    readStoredBoolean('termexo.workspaceSidebarOpen', true),
  );
  protected readonly inspectorOpen = signal(readStoredBoolean('termexo.inspectorOpen', true));
  protected readonly terminalFontSize = signal(
    readStoredWidth(
      'termexo.terminalFontSize',
      DEFAULT_TERMINAL_FONT_SIZE,
      MIN_TERMINAL_FONT_SIZE,
      MAX_TERMINAL_FONT_SIZE,
    ),
  );
  protected readonly terminalFontName = signal(
    this.availableTerminalFontName(
      readStoredString(TERMINAL_FONT_NAME_STORAGE_KEY, DEFAULT_TERMINAL_FONT_NAME),
    ),
  );
  protected readonly workspaceSidebarWidth = signal(
    readStoredWidth(
      'termexo.workspaceSidebarWidth',
      WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
      WORKSPACE_SIDEBAR_MIN_WIDTH,
      WORKSPACE_SIDEBAR_MAX_WIDTH,
    ),
  );
  protected readonly inspectorWidth = signal(
    readStoredWidth(
      'termexo.inspectorWidth',
      INSPECTOR_DEFAULT_WIDTH,
      INSPECTOR_MIN_WIDTH,
      INSPECTOR_MAX_WIDTH,
    ),
  );
  protected readonly resizingSidebar = signal<SidebarResizeTarget | null>(null);
  protected readonly terminalFillsLayout = this.dock.zoom;
  protected readonly layoutRevision = signal(0);
  protected readonly launchingClaude = signal(false);
  protected readonly launchingCodex = signal(false);
  protected readonly launchingOpenCode = signal(false);
  protected readonly launchingGrok = signal(false);
  /** Stable reference so the session center input does not change every check. */
  protected readonly sessionLaunchProfiles = (nativeSessionId: string, agentType: NativeAgentType) =>
    this.state.findSessionLaunchProfiles(nativeSessionId, agentType);
  protected readonly selectedTerminalDirectory = signal<string | null>(null);
  protected readonly toastMessage = signal<string | null>(null);
  protected readonly toastAction = signal<{ label: string; run: () => void } | null>(null);
  private readonly floatingToastNotices = signal<FloatingNoticeItem[]>([]);
  private readonly dismissedUpdateNoticeVersion = signal<string | null>(null);
  protected readonly toastTone = signal<ToastTone>('success');
  /** A running terminal waits for confirmation near the close action's click position. */
  protected readonly pendingTerminalClose = signal<string | null>(null);
  protected readonly terminalCloseAnchor = signal<CloseConfirmAnchor>({ x: 0, y: 0 });
  /**
   * Set while a forced close is round-tripping through the gateway so a double-click on the
   * "Close anyway" button does not call `terminalGateway.close` twice on the same id.
   */
  protected readonly closingTerminal = signal(false);
  /** IDs successive toasts, so a fresh message replaces the running auto-dismiss timer. */
  private toastTimer: number | null = null;
  protected readonly dismissedNoticeKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly workspacePendingDeletion = signal<Workspace | null>(null);
  protected readonly deletingWorkspace = signal(false);
  protected readonly workspacePendingMerge = signal<Workspace | null>(null);
  protected readonly mergingWorkspace = signal(false);
  protected readonly networkTestResult = signal<NetworkTestResult | null>(null);
  /** The agents' own marks, for the tab strip. */
  protected readonly agentIcons = AGENT_ICONS;

  protected readonly activeTerminalId = computed(() => this.state.activeTerminal()?.id ?? null);
  protected readonly terminalFocusMode = linkedSignal<string | null, boolean>({
    source: () => this.workspaceView() === 'terminal' && this.activeTerminalId()
      ? this.workspaceTabScope()
      : null,
    computation: (workspaceId, previous) =>
      workspaceId !== null && previous?.source === workspaceId && previous.value,
  });
  protected readonly showOnlyActiveTerminal = computed(
    () => this.terminalFillsLayout() || this.terminalFocusMode(),
  );
  protected readonly paneLayoutAction = computed<TerminalPaneLayoutAction | null>(() => {
    const workspace = this.state.activeWorkspace();
    if (!workspace || this.dock.keys().length < 2 || this.phoneLayout() || this.terminalFocusMode()) {
      return null;
    }
    if (this.terminalFillsLayout()) return 'restore';
    return this.dock.split() ? 'fill' : 'split';
  });
  protected readonly gitViewReader = computed(() => {
    const workspaceId = this.workspaceTabScope();
    return workspaceId && !this.remoteConnection.readOnly() ? this.git.readerFor(workspaceId) : this.git;
  });
  protected readonly gitTarget = computed<RepositoryTarget | null>(
    () => {
      const workspace = this.state.activeWorkspace();
      const terminal = this.state.activeTerminal();
      if (!workspace || !terminal) return null;
      return {
        workspaceId: workspace.id,
        terminalId: terminal.id,
        runtimeRevision: terminal.runtimeRevision ?? 0,
      };
    },
    {
      equal: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.workspaceId === right.workspaceId &&
          left.terminalId === right.terminalId &&
          left.runtimeRevision === right.runtimeRevision),
    },
  );
  protected readonly activeTodoCount = computed(() => {
    const workspaceId = this.state.activeWorkspace()?.id;
    return workspaceId ? this.todos.tasksFor(workspaceId).length : 0;
  });
  protected readonly activePromptAssets = computed(() =>
    this.promptAssets.forWorkspace(this.state.activeWorkspace()?.id ?? ''),
  );
  protected readonly libraryAssets = computed(() =>
    this.promptAssets.forWorkspace(this.promptLibraryOpen()?.workspaceId ?? ''),
  );
  protected readonly activeHandoffRecords = computed(() =>
    this.handoffs.forWorkspace(this.state.activeWorkspace()?.id ?? ''),
  );
  protected readonly activeAgentTerminals = computed(
    () =>
      this.state
        .activeWorkspace()
        ?.terminals.filter(
          (terminal): terminal is TerminalSession & { agentType: NativeAgentType } =>
            terminal.agentType !== 'shell',
        ) ?? [],
  );
  protected readonly agentInstallations = computed(() => ({
    codex: this.agents.codexInstallation(),
    claude: this.agents.installation(),
    opencode: this.agents.openCodeInstallation(),
    antigravity: this.agents.antigravityInstallation(),
    kimi: this.agents.kimiInstallation(),
    amp: this.agents.ampInstallation(),
    pi: this.agents.piInstallation(),
    grok: this.agents.grokInstallation(),
  }));
  protected readonly installedNativeAgents = computed<readonly NativeAgentType[]>(() => {
    const installations = this.agentInstallations();
    return (Object.keys(installations) as NativeAgentType[]).filter(
      (agent) => installations[agent]?.installed,
    );
  });
  protected readonly handoffSourceTerminalId = computed(() => {
    const active = this.state.activeTerminal();
    return active?.agentType !== 'shell'
      ? (active?.id ?? null)
      : (this.activeAgentTerminals()[0]?.id ?? null);
  });
  protected readonly mountedWorkspaces = computed(() => {
    // A very early workspace selection must not mount a saved command before it is rebuilt.
    if (!this.restoreReady()) return [];
    if (this.paneWindow) {
      const workspace = this.state.activeWorkspace();
      if (this.paneState() !== 'ready' || !workspace) return [];
      const terminals = workspace.terminals.filter(t => this.paneTerminalIds().has(t.id));
      return terminals.length ? [{ ...workspace, terminals }] : [];
    }
    const mountedIds = new Set(this.mountedWorkspaceIds());
    return this.state.workspaces().filter((workspace) => mountedIds.has(workspace.id));
  });
  protected readonly globalTerminalNotices = computed(() =>
    collectGlobalTerminalNotices(this.state.workspaces()).map(notice => ({
      ...notice,
      occurrence: this.state.statusOccurrence(notice.terminalId)?.sequence,
    })),
  );
  protected readonly noticeKey = globalNoticeKey;
  protected readonly noticeUnreadKeys = computed(() => {
    const terminals = new Set(this.globalTerminalNotices().map((notice) => notice.terminalId));
    return this.workCenter.unread()
      .filter(({ destination }) => destination.kind === 'terminal' && terminals.has(destination.id))
      .map((item) => item.key);
  });
  protected readonly globalNoticeOpen = linkedSignal({
    source: computed(() => (this.workCenterEnabled || this.globalTerminalNotices().length > 0) && !this.terminalFocusMode()),
    computation: () => false,
  });
  protected readonly showNoticeList = linkedSignal({
    source: computed(() => this.globalNoticeOpen() && this.globalTerminalNotices().length > 0),
    computation: () => false,
  });
  protected readonly markedRead = linkedSignal({
    source: () => this.globalNoticeOpen() ? (this.showNoticeList() ? 'bell' : 'center') : '',
    computation: () => 0,
  });
  protected readonly hasAttentionNotices = computed(() =>
    this.globalTerminalNotices().some(isAttentionNotice),
  );
  protected readonly attentionBanner = computed(() => {
    const dismissed = this.dismissedNoticeKeys();
    return createAttentionBanner(
      this.globalTerminalNotices().filter((notice) => !dismissed.has(globalNoticeKey(notice))),
      (key, params) => this.i18n.t(key, params),
    );
  });
  protected readonly globalNoticeSummary = computed(() => {
    const notices = this.globalTerminalNotices();
    return GLOBAL_NOTICE_SUMMARY_KEYS.map(({ category, key }) => ({
      key,
      count: notices.filter((notice) => globalNoticeCategory(notice) === category).length,
    }))
      .filter(({ count }) => count > 0)
      .map(({ key, count }) => this.i18n.t(key, { count }))
      .join(' · ');
  });
  protected readonly editingWorkspace = computed(
    () =>
      this.state.workspaces().find((workspace) => workspace.id === this.editingWorkspaceId()) ??
      null,
  );
  protected readonly gridColumns = computed(() => this.dock.layout().columns);
  protected readonly gridRows = computed(() => this.dock.layout().rows);
  protected readonly terminalStatusMeta = TERMINAL_STATUS_META;

  protected terminalStatusLabel(terminal: TerminalSession): string {
    return this.i18n.t(this.restore.statusMeta(terminal).labelKey);
  }

  protected readonly visibleTerminalIds = computed(() => this.dock.terminalIds());

  constructor() {
    effect((onCleanup) => {
      if (!this.markedRead()) return;
      const timer = window.setTimeout(() => this.markedRead.set(0), 3000);
      onCleanup(() => window.clearTimeout(timer));
    });
    effect((onCleanup) => {
      const main = this.workspaceMain()?.nativeElement;
      if (!main || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => {
        this.workspaceMainWidth.set(main.clientWidth);
        // The right dock replaces the inspector. Measure their combined space in both layouts.
        const shell = main.parentElement;
        this.workspaceWithInspectorWidth.set(shell
          ? shell.getBoundingClientRect().right - main.getBoundingClientRect().left : main.clientWidth);
      });
      observer.observe(main);
      if (main.parentElement) observer.observe(main.parentElement);
      onCleanup(() => observer.disconnect());
    });
    effect(() => {
      const color = this.state.activeWorkspace()?.themeColor;
      untracked(() => this.appearance.setWorkspaceColor(color));
    });
    effect((onCleanup) => {
      const trigger = this.tabMenuTrigger()?.nativeElement;
      if (!this.tabMenuOpen() || this.tabSwitcherStyle() !== 'stack' || !trigger || typeof ResizeObserver === 'undefined') {
        return;
      }
      const header = trigger.closest('.terminal-tabs');
      if (!header) return;
      const observer = new ResizeObserver(() => this.positionTabRecents(trigger));
      observer.observe(header);
      const windowTools = header.querySelector('.window-tools');
      if (windowTools) observer.observe(windowTools);
      onCleanup(() => observer.disconnect());
    });
    effect((onCleanup) => {
      const terminalId = this.recentsPreviewId();
      const workspaceId = terminalId ? this.recentsPreviewWorkspace() : null;
      if (!terminalId || !workspaceId) {
        this.recentsSnapshot.set(null);
        return;
      }

      let cancelled = false;
      let reading = false;
      let remoteTimer: number | undefined;
      const update = (screen: TerminalScreenSnapshot | null, loading = false) => {
        if (cancelled || this.recentsPreviewId() !== terminalId) return;
        const previous = this.recentsSnapshot();
        if (previous?.id === terminalId) {
          if (previous.screen && !screen) return;
          if (previous.screen?.fingerprint === screen?.fingerprint && previous.loading === loading) return;
        }
        this.recentsSnapshot.set({ id: terminalId, screen, loading });
      };
      const refresh = () => {
        const board = this.workbenches().find((item) => item.workspaceId() === workspaceId);
        const screen = board?.captureScreenSnapshot(terminalId, TERMINAL_PREVIEW_ROWS, TERMINAL_PREVIEW_COLUMNS);
        if (screen) {
          update(screen);
        } else if (hasBackend() && !reading) {
          reading = true;
          update(null, true);
          const themeColor = this.appearance.useWorkspaceAccent()
            ? this.state.workspaces().find(workspace => workspace.id === workspaceId)?.themeColor
            : undefined;
          const theme = createTerminalTheme(themeColor, this.appearance.theme());
          // Brief highlights still get a page, but only settled ones ask the host for output.
          remoteTimer = window.setTimeout(() => {
            void this.terminalGateway.readScreenPreview(terminalId)
              .then((ansi) => update(ansi ? parseAnsiScreenSnapshot(
                ansi, TERMINAL_PREVIEW_ROWS, TERMINAL_PREVIEW_COLUMNS, theme,
              ) : null))
              .catch(() => update(null))
              .finally(() => { reading = false; });
          }, 60);
        } else if (!reading) {
          update(null);
        }
      };

      // Give the list a frame to paint before reading a newly highlighted terminal.
      const frame = window.requestAnimationFrame(refresh);
      const timer = window.setInterval(refresh, 750);
      onCleanup(() => {
        cancelled = true;
        window.clearTimeout(remoteTimer);
        window.cancelAnimationFrame(frame);
        window.clearInterval(timer);
      });
    });
    effect((onCleanup) => {
      // Outside the current workspace only the highlighted terminal may fetch a snapshot.
      const open = this.tabMenuOpen() && this.tabSwitcherStyle() === 'split' && this.tabScope() === 'current';
      const workspaceId = this.workspaceTabScope();
      if (!open || !workspaceId) {
        return;
      }

      let cancelled = false;
      const remoteSnapshots: Record<string, TerminalScreenSnapshot> = {};
      const remoteInFlight = new Set<string>();
      const remoteFetchedAt = new Map<string, number>();

      const applySnapshots = (local: Record<string, TerminalScreenSnapshot>) => {
        const merged: Record<string, TerminalScreenSnapshot> = { ...remoteSnapshots, ...local };
        this.recentsSnapshots.update((prev) => {
          let changed = false;
          const next: Record<string, TerminalScreenSnapshot> = {};
          for (const [id, snap] of Object.entries(merged)) {
            if (prev[id]?.fingerprint === snap.fingerprint) {
              next[id] = prev[id];
            } else {
              next[id] = snap;
              changed = true;
            }
          }
          if (!changed && Object.keys(prev).length === Object.keys(next).length) {
            return prev;
          }
          return next;
        });
      };

      const refresh = () => {
        if (cancelled) return;
        const board = this.workbenches().find((item) => item.workspaceId() === workspaceId);
        const local = board
          ? board.captureScreenSnapshots(TERMINAL_PREVIEW_ROWS, TERMINAL_PREVIEW_COLUMNS)
          : {};
        applySnapshots(local);

        if (!hasBackend()) return;
        const now = performance.now();
        const themeColor = untracked(() =>
          this.appearance.useWorkspaceAccent() ? this.state.activeWorkspace()?.themeColor : undefined,
        );
        const terminalTheme = createTerminalTheme(themeColor, untracked(() => this.appearance.theme()));
        const items = untracked(() => this.tabPickerItems());
        const focusIdx = untracked(() => this.recentsFocusIndex());
        const ordered = items
          .map((tab, idx) => ({ tab, dist: Math.abs(idx - focusIdx) }))
          .sort((a, b) => a.dist - b.dist)
          .map(({ tab }) => tab);

        const missingIds = ordered
          .filter((tab): tab is Extract<WorkbenchTab, { view: 'terminal' }> => tab.view === 'terminal')
          .map((tab) => tab.terminal.id)
          .filter(
            (id) =>
              !local[id] &&
              !remoteInFlight.has(id) &&
              now - (remoteFetchedAt.get(id) ?? -Infinity) >= 1500,
          );

        for (const terminalId of missingIds) {
          remoteInFlight.add(terminalId);
          remoteFetchedAt.set(terminalId, now);
          void this.terminalGateway
            .readScreenPreview(terminalId)
            .then((ansi) => {
              if (cancelled || !ansi) return;
              const snap = parseAnsiScreenSnapshot(
                ansi,
                TERMINAL_PREVIEW_ROWS,
                TERMINAL_PREVIEW_COLUMNS,
                terminalTheme,
              );
              if (!snap || remoteSnapshots[terminalId]?.fingerprint === snap.fingerprint) return;
              remoteSnapshots[terminalId] = snap;
              const latestBoard = this.workbenches().find((item) => item.workspaceId() === workspaceId);
              applySnapshots(
                latestBoard
                  ? latestBoard.captureScreenSnapshots(TERMINAL_PREVIEW_ROWS, TERMINAL_PREVIEW_COLUMNS)
                  : {},
              );
            })
            .finally(() => {
              remoteInFlight.delete(terminalId);
            });
        }
      };

      // Capture immediately so the active terminal card matches the live terminal on frame 0.
      refresh();
      const timer = window.setInterval(refresh, 800);
      onCleanup(() => {
        cancelled = true;
        window.clearInterval(timer);
      });
    });
    effect(() => {
      const pending = this.returnToCommonActionReview();
      if (!pending) return;
      const review = this.commonActions.reviews()[pending.workspaceId];
      if (!review || review.requestId !== pending.requestId) {
        this.returnToCommonActionReview.set(null);
      } else if (!review.waiting) {
        this.returnToCommonActionReview.set(null);
        if (this.state.activeWorkspace()?.id === pending.workspaceId) this.openWorkspaceTool('common-actions');
      }
    });
    effect(() => {
      this.preview.activation();
      // Terminal state updates are not navigation requests. Only an explicit preview activation
      // may select this view; reading the workspace here used to steal focus on every status change.
      untracked(() => {
        if (this.preview.open()) this.workspaceView.set('preview');
      });
    });
    effect(() => {
      if (!this.preview.open() && untracked(() => this.workspaceView()) === 'preview') {
        this.workspaceView.set('terminal');
      }
    });
    // A remembered terminal can be hidden on this device, or gone after a host update.
    // Keep the actual view in sync with the visible tab without re-opening a hidden PTY,
    // stealing keyboard focus, or firing the preview's explicit navigation action.
    effect(() => {
      const selected = this.dockSource().selected;
      const focus = this.dock.layout().focus;
      if (!focus || focus === selected) return;
      untracked(() => {
        const tab = this.tabByKey().get(focus);
        if (!tab) return;
        if (tab.view === 'terminal') this.state.selectTerminal(tab.id);
        if (tab.view === 'preview') this.preview.activeTabId.set(tab.id);
        this.workspaceView.set(tab.view);
      });
    });
    this.adaptLayoutToViewport();
    void this.initialize().catch(error => {
      if (!this.paneWindow) throw error;
      this.paneState.set('unavailable');
    });
    effect(() => {
      if (this.paneWindow) return;
      const unhandled = this.agents
        .events()
        .filter((event) => !this.handledEventKeys.has(event.eventKey));
      // Applying reads terminal state, which must not make this effect rerun on every change.
      untracked(() => {
        for (const event of chronologicalAgentEvents(unhandled)) {
          this.handledEventKeys.add(event.eventKey);
          this.applyAgentEvent(event);
        }
      });
    });
    effect((onCleanup) => {
      if (this.paneWindow && !this.gitPaneVisible()) return;
      const targetChanged = this.git.selectTarget(this.gitTarget());
      const view = this.workspaceView();
      if (this.gitPaneVisible() && !targetChanged) {
        untracked(() => void this.git.refresh());
      }
      // Polling used to stop the moment the Git view was opened, so the one view that shows these
      // changes was the only one where they went stale until the user pressed refresh. Once the
      // backend watches the repository the poll is only a safety net, so it backs right off.
      const interval = this.git.watched()
        ? GIT_WATCHED_POLL_INTERVAL_MS
        : view === 'tasks'
          ? GIT_IDLE_POLL_INTERVAL_MS
          : GIT_POLL_INTERVAL_MS;
      const timer = window.setInterval(() => void this.git.refresh(), interval);
      onCleanup(() => window.clearInterval(timer));
    });
    if (this.paneWindow) {
      effect(() => {
        const tab = this.dockTabs().find(item => item.key === this.dock.layout().focus);
        if (tab) document.title = tab.label + ' · Termexo';
      });
      return;
    }
    effect(() => {
      if (!this.workspacesLoaded()) return;
      // The full list owns taskbar attention: opening the window or dismissing a banner does not
      // confirm a completion or answer an approval. Status changes and explicit clearing do.
      this.desktopNotifications.syncTaskbarAttention(this.globalTerminalNotices());
    });
    effect(() => {
      if (!this.workspacesLoaded()) {
        return;
      }
      const notices = this.globalTerminalNotices();
      const currentKeys = new Set(notices.map(globalNoticeKey));
      const newNotices = newGlobalNotices(notices, this.previousGlobalNoticeKeys);
      this.previousGlobalNoticeKeys = currentKeys;
      this.forgetResolvedDismissals(currentKeys);
      if (newNotices.length > 0) {
        void this.desktopNotifications.notify(newNotices);
      }

      // Terminals that need the user are surfaced by the persistent attention banner instead, so
      // the transient toast only reports completions.
      const completed = newNotices.filter((notice) => !isAttentionNotice(notice));
      if (completed.length === 1) {
        const notice = completed[0];
        this.showToast(
          this.i18n.t('notice.completedToast', {
            workspace: notice.workspaceName,
            terminal: notice.terminalName,
          }),
          'success',
          undefined,
          { skipFloatingFeed: true },
        );
      } else if (completed.length > 1) {
        this.showToast(
          this.i18n.t('notice.agentsCompleted', { count: completed.length }),
          'success',
          undefined,
          { skipFloatingFeed: true },
        );
      }
    });
    void this.terminalGateway.onExit((event) => this.handleTerminalExit(event));
    void this.loadAppVersion();
    void this.floatingWidget.initialize();
    void this.floatingWidget.onFocusTerminal(({ workspaceId, terminalId, action, noticeId }) => {
      if (noticeId && !noticeId.startsWith('terminal:')) {
        this.floatingToastNotices.update((items) => items.filter((item) => item.id !== noticeId));
      }
      if (terminalId) {
        this.openNotifiedTerminal(terminalId, workspaceId, noticeId);
        return;
      }
      if (workspaceId && workspaceId !== this.state.activeWorkspace()?.id) {
        this.selectWorkspace(workspaceId);
      }
      if (action === 'updates') {
        this.openUpdates();
      } else if (action === 'settings-models') {
        this.openSettings('models');
      } else if (action === 'settings') {
        this.openSettings();
      }
    });
    void this.floatingWidget.onDismissNotice(({ noticeId, terminalId, clearAll }) => {
      if (clearAll) {
        this.clearAllTerminalNotices();
        this.floatingToastNotices.set([]);
        const latestVer = this.updates.result()?.latestVersion;
        if (latestVer) this.dismissedUpdateNoticeVersion.set(latestVer);
        return;
      }
      if (terminalId) {
        const notice = this.liveTerminalNotice(terminalId, noticeId);
        if (notice) this.clearTerminalNotice(notice);
      }
      if (noticeId) {
        if (noticeId.startsWith('update:')) {
          this.dismissedUpdateNoticeVersion.set(noticeId.slice('update:'.length));
        }
        this.floatingToastNotices.update((items) => items.filter((item) => item.id !== noticeId));
      }
    });
    void this.floatingWidget.onQuotaRefreshRequested(() => {
      void this.refreshProviderQuotas(true);
    });
    // Streams live agent activity, statuses, live token telemetry, notifications, and quota readings to the 3D HUD.
    effect(() => {
      if (!this.floatingWidget.enabled()) return;
      const updateResult = this.updates.result();
      const extraNotices: FloatingNoticeItem[] = [...this.floatingToastNotices()];
      if (
        updateResult?.updateAvailable &&
        updateResult.latestVersion &&
        this.dismissedUpdateNoticeVersion() !== updateResult.latestVersion
      ) {
        extraNotices.unshift({
          id: `update:${updateResult.latestVersion}`,
          kind: 'update',
          tone: 'info',
          title: this.i18n.t('update.view'),
          detail: `v${updateResult.latestVersion}`,
          action: 'updates',
          createdAt: Date.now(),
        });
      }
      const snapshot = buildFloatingWidgetSnapshot(
        this.state.workspaces(),
        this.agents.events(),
        this.agents.providerQuotas(),
        this.i18n.activeLanguage(),
        this.floatingWidget.tokenTelemetry(),
        extraNotices,
        this.agents.modelProfiles(),
        this.agents.accountProfiles(),
        this.floatingWidget.tokenHistory(),
        this.globalTerminalNotices(),
      );
      untracked(() => void this.floatingWidget.publishSnapshot(snapshot));
    });
    // Samples real-time local token usage & burn rate every 2s while the floating HUD is active.
    effect((onCleanup) => {
      if (!this.floatingWidget.enabled()) return;
      untracked(() => void this.floatingWidget.refreshTokenUsage(this.state.workspaces()));
      const timer = window.setInterval(() => {
        if (document.hidden) return;
        void this.floatingWidget.refreshTokenUsage(this.state.workspaces());
      }, 2000);
      onCleanup(() => window.clearInterval(timer));
    });
    // Reads allowances when the panel opens or the floating HUD is active, then keeps them
    // current while agents are producing events. The non-forced refresh preserves the backend's
    // provider-specific cache windows; the refresh buttons remain the explicit way to bypass caches.
    effect((onCleanup) => {
      const showingStatus = this.filesDockedRight() ? this.rightTab() === 'status' : this.inspectorVisible();
      if (!showingStatus && !this.floatingWidget.enabled()) return;
      untracked(() => void this.refreshProviderQuotas());
      const timer = window.setInterval(() => {
        const activityCutoff = Date.now() - QUOTA_RECENT_ACTIVITY_WINDOW_MS;
        const recentlyActive = this.agents
          .events()
          .some((event) => event.createdAt >= activityCutoff);
        if (recentlyActive) {
          void this.refreshProviderQuotas();
        }
      }, QUOTA_ACTIVITY_CHECK_INTERVAL_MS);
      onCleanup(() => window.clearInterval(timer));
    });
    // Warns once per reading that crosses a profile's threshold. Every number here comes from the
    // provider, so a profile whose allowance cannot be read never raises an alert.
    effect(() => {
      const thresholds = new Map(
        this.agents
          .modelProfiles()
          .map((profile) => [profile.id, profile.planAlertThreshold ?? DEFAULT_ALERT_THRESHOLD]),
      );
      for (const quota of this.agents.providerQuotas()) {
        const threshold = thresholds.get(quota.profileId) ?? DEFAULT_ALERT_THRESHOLD;
        for (const entry of quota.entries) {
          if (entry.percent === undefined || entry.percent < threshold) continue;
          // The reset time distinguishes one billing window from the next, so the same window
          // warns once while the window after it can warn again.
          const key = `${quota.profileId}:${entry.label}:${entry.resetsAt ?? 0}:${threshold}`;
          if (this.handledPlanAlertKeys.has(key)) continue;
          this.handledPlanAlertKeys.add(key);
          this.showToast(
            this.i18n.t('quota.thresholdAlert', {
              name: quota.profileName,
              label: localizeQuotaLabel(entry.label, (key, params) => this.i18n.t(key, params)),
              percent: Math.round(entry.percent),
            }),
            'attention',
            undefined,
            { action: 'settings-models' },
          );
        }
      }
    });
  }

  /**
   * Reads the packaged version from the shell rather than from a duplicated constant — the
   * version already lives in several manifests and adding another copy would be one more thing
   * to forget on release. Browser preview has no package to ask, so the label stays hidden.
   */
  private async loadAppVersion(): Promise<void> {
    // The app plugin is not on the remote command allowlist, so a remote client reads the version
    // the server injected into the page instead of asking the shell for it.
    const remote = remoteRuntimeInfo();
    if (remote) {
      this.appVersion.set(remote.version);
      return;
    }
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      this.appVersion.set(await getVersion());
    } catch {
      // The label is informational; failing to read it must not disturb startup.
    }
  }

  /**
   * Moves a terminal, and the task running in it, to the status a hook reported — unless the
   * terminal has moved on since the hook fired.
   */
  private applyAgentEvent(event: AgentEvent): void {
    if (this.state.isSupersededAgentEvent(event)) {
      return;
    }
    this.state.applyAgentEvent(event);
    this.todos.applyAgentEvent(event);
  }

  /**
   * Marks a terminal whose process ended.
   *
   * An agent that never starts — a missing executable, a rejected credential, a CLI that exits
   * immediately — otherwise leaves a tile sitting at "running" with nothing behind it. A failed
   * exit raises the terminal's attention notice, which is what tells the user about it.
   */
  private handleTerminalExit(event: TerminalExitEvent): void {
    if (this.remoteConnection.readOnly()) return;
    const terminal = this.state
      .workspaces()
      .flatMap((workspace) => workspace.terminals)
      .find((item) => item.id === event.terminalId);
    if (!terminal) {
      return;
    }
    if (!terminalEventMatchesSession(event, terminal)) {
      return;
    }
    // This intentional exit belongs to the updater, not to the waiting task or session.
    if (event.intentional && this.codexUpdates.ownsIntentionalExit(terminal)) return;
    this.codexUpdates.forget(terminal.id);
    const loggingInProfileId = this.pendingAccountLogins.get(event.terminalId);
    if (loggingInProfileId !== undefined) {
      this.pendingAccountLogins.delete(event.terminalId);
      void this.refreshAccountAfterLogin(loggingInProfileId, event.terminalId, event.success && !event.intentional);
    }
    const status = event.intentional
      ? 'STOPPED'
      : event.success ? (terminal.commonActionId ? 'COMPLETED' : 'STOPPED') : 'FAILED';
    this.state.markTerminalExited(event.terminalId, status);
    this.todos.handleTerminalStatus(event.terminalId, status);
    this.agentStartup.cancel(event.terminalId);
  }

  /** `force` skips the backend's short-lived cache, for the panel's refresh button. */
  protected async refreshProviderQuotas(force = false): Promise<void> {
    await this.agents.refreshProviderQuotas(this.state.activeWorkspace()?.id, force);
  }

  /** Keep the picked Agent while the first project is being created. */
  protected launchFromOnboarding(agentType: AgentType): void {
    if (this.state.activeWorkspace()) {
      void this.launchAgent(agentType);
      return;
    }
    this.pendingOnboardingAgent.set(agentType);
    this.createWorkspaceOpen.set(true);
  }

  protected cancelWorkspaceCreation(): void {
    if (this.creatingWorkspace()) return;
    this.pendingOnboardingAgent.set(null);
    this.createWorkspaceError.set(null);
    this.createWorkspaceOpen.set(false);
  }

  /** The tab strip and onboarding both use the existing launch confirmation dialogs. */
  protected async launchAgent(agentType: AgentType): Promise<void> {
    switch (agentType) {
      case 'claude':
        await this.openClaudeLaunch();
        break;
      case 'codex':
        await this.openCodexLaunch();
        break;
      case 'opencode':
        await this.openOpenCodeLaunch();
        break;
      case 'pi':
        this.openPiLaunch();
        break;
      case 'grok':
        await this.openGrokLaunch();
        break;
      case 'antigravity':
        await this.openAntigravityLaunch();
        break;
      case 'kimi':
        this.openKimiLaunch();
        break;
      case 'amp':
        this.openAmpLaunch();
        break;
      case 'shell':
        await this.openPlainTerminal();
        break;
    }
  }

  protected async openProjectPreview(): Promise<void> {
    const workspace = this.state.activeWorkspace();
    this.agentMenuOpen.set(false);
    if (!workspace) return;
    await this.preview.browse(workspace.id);
  }

  protected selectRightTab(tab: RightDockTab): void {
    this.rightTab.set(tab);
    this.storePreference(RIGHT_DOCK_TAB_KEY, tab);
  }

  protected navigateRightTabs(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const tabs = this.rightTabs;
    const index = tabs.findIndex(tab => tab.id === this.rightTab());
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    const id = tabs[next].id;
    this.selectRightTab(id);
    (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`#right-tab-${id}`)
      ?.focus({ preventScroll: true });
  }

  protected showFilesPanel(focusTab = false): void {
    this.closeTabRecents(false);
    this.agentMenuOpen.set(false);
    if (this.phoneLayout()) this.closeOverlayPanels();
    this.filesHidden.set(false);
    if (!this.filesDocked()) this.filesFloating.set(true);
    if (focusTab && this.filesDockedRight()) {
      afterNextRender(() => {
        document.getElementById(`right-tab-${this.rightTab()}`)?.focus({ preventScroll: true });
      }, { injector: this.injector });
    }
  }

  private collapseFilesDock(): void {
    const hadFocus = document.activeElement?.closest('.project-dock');
    this.filesHidden.set(true);
    if (hadFocus) {
      const button = this.rightDockAvailable() ? this.rightSidebarButton() : this.filesButton();
      button?.nativeElement.focus({ preventScroll: true });
    }
  }

  protected toggleRightSidebar(): void {
    if (!this.rightSidebarAvailable()) return;
    if (this.rightDockAvailable()) this.toggleProjectFiles();
    else this.toggleInspector();
  }

  protected toggleProjectFiles(): void {
    if (this.filesDocked()) this.collapseFilesDock();
    else if (this.filesFloating()) this.filesFloating.set(false);
    else this.showFilesPanel();
  }

  protected pinProjectFiles(pinned: boolean, right = false): void {
    if (pinned && !(right ? this.canDockFilesRight() : this.canDockFiles())) return;
    this.filesHidden.set(false);
    this.filesRight.set(pinned && right);
    if (pinned && right) this.selectRightTab('files');
    this.storePreference(FILES_RIGHT_KEY, pinned && right);
    this.filesPinned.set(pinned);
    this.storePreference(FILES_PIN_KEY, pinned);
    this.filesFloating.set(!pinned);
  }

  protected revealProjectFile(tab: ProjectPreviewSession): void {
    const path = tab.file()?.path;
    if (!path || tab.workspaceId() !== this.state.activeWorkspace()?.id) return;
    this.showFilesPanel();
    if (this.filesDockedRight()) this.selectRightTab('files');
    this.preview.revealInTree.set({ workspaceId: tab.workspaceId(), path });
  }

  protected readonly sendGitTask = async (task: GitTask): Promise<void> => {
    this.checkGitWorkspace(task);
    if (task.agent) {
      await this.submitGitTask(task, task.agent.id, task.agent.revision);
      this.revealCreatedTerminal(task.agent.id);
    } else {
      // The ordinary launch dialog remains the final confirmation for a new session.
      await this.openCodexLaunch(task);
    }
  };

  private checkGitWorkspace(task: GitTask): void {
    if (this.remoteConnection.readOnly() || this.state.activeWorkspace()?.id !== task.workspaceId ||
        !task.root || !task.prompt.trim()) {
      throw new Error(this.i18n.t('git.ui.taskChanged'));
    }
  }

  private async submitGitTask(task: GitTask, terminalId: string, revision: number): Promise<void> {
    const checkTarget = () => {
      this.checkGitWorkspace(task);
      const located = this.findTerminal(terminalId);
      const terminal = located?.terminal;
      if (!terminal || located.workspace.id !== task.workspaceId ||
          (terminal.runtimeRevision ?? 0) !== revision || this.state.hasTerminalExited(terminalId) ||
          (task.agent
            ? !isGitAgent(terminal, task.root) || this.agentStartup.awaitingTerminalIds().includes(terminalId)
            : terminal.agentType !== 'codex' || !['IDLE', 'RUNNING'].includes(terminal.status) ||
              normalizedActionDirectory(terminal.workingDirectory) !== normalizedActionDirectory(task.root))) {
        throw new Error(this.i18n.t('git.ui.agentUnavailable'));
      }
      if (this.promptAssets.hasDraft(terminalId)) throw new Error(this.i18n.t('git.ui.agentDraft'));
      return terminal;
    };
    const terminal = checkTarget();
    const [repository, live] = await Promise.all([
      this.git.readOverview({ workspaceId: task.workspaceId, directory: task.root }),
      this.terminalGateway.liveTerminals(),
    ]);
    if (!matchesGitTask(task, repository)) throw new Error(this.i18n.t('git.ui.taskChanged'));
    if (live.get(terminalId) !== revision) throw new Error(this.i18n.t('git.ui.agentUnavailable'));
    await this.deliverTerminalPrompt(terminalId, task.prompt, true, () => { checkTarget(); });
    this.showToast(this.i18n.t('git.ui.taskSent', { name: terminal.name }));
  }

  protected openCommonActionTerminal(terminalId: string): void {
    this.revealCreatedTerminal(terminalId);
  }

  protected async controlCommonAction(request: CommonActionTerminalRequest): Promise<void> {
    if (this.remoteConnection.readOnly()) return;
    const located = this.findTerminal(request.terminalId);
    if (!located || this.commonActions.busy().has(located.workspace.id)) return;
    const action = terminalCommonAction(located.terminal, located.workspace.commonActions ?? []);
    if (!action) return;
    try {
      if (request.operation === 'stop') {
        await this.commonActions.stop(located.workspace.id, action.id);
      } else {
        const terminalId = await this.commonActions.run(
          located.workspace.id, action.id, request.operation === 'restart',
        );
        this.openCommonActionTerminal(terminalId);
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    }
  }

  protected async startCommonActionAgent(): Promise<void> {
    const workspace = this.state.activeWorkspace();
    if (!workspace || this.commonActions.reviews()[workspace.id]?.waiting) return;
    if (!hasBackend()) {
      this.reportFailure('请连接桌面应用后识别项目。');
      return;
    }
    this.pendingCommonActionLaunch = workspace.id;
    await this.openCodexLaunch();
    if (!this.codexLaunchOpen()) {
      this.pendingCommonActionLaunch = null;
    }
  }

  protected viewCommonActionAgent(terminalId: string): void {
    const workspace = this.state.activeWorkspace();
    const review = workspace && this.commonActions.reviews()[workspace.id];
    if (workspace && review?.waiting && review.terminalId === terminalId) {
      this.returnToCommonActionReview.set({ workspaceId: workspace.id, requestId: review.requestId });
    }
    this.revealCreatedTerminal(terminalId);
  }

  private async submitCommonActionRecognition(
    workspaceId: string, terminalId: string, requestId: string, revision: number,
  ): Promise<void> {
    const isWaiting = () => {
      const review = this.commonActions.reviews()[workspaceId];
      return !!review?.waiting && review.requestId === requestId && review.terminalId === terminalId;
    };
    if (!isWaiting()) return;
    const { recognitionPrompt } = await import('./core/models/common-action-recognition');
    if (!isWaiting()) return;
    const { workspace, terminal } = this.promptRecipient(terminalId, revision, workspaceId);
    this.commonActions.updateRecognition(workspaceId, requestId, { phase: 'reading' });
    const prompt = generatedAgentPrompt(
      terminal.agentType, recognitionPrompt(workspace.projectPath, workspaceId, requestId),
    );
    await this.deliverTerminalPrompt(terminalId, prompt, true, isWaiting);
  }

  protected async recognizeCommonActions(request: {
    workspaceId: string;
    terminalId: string;
  }): Promise<void> {
    if (this.commonActions.reviews()[request.workspaceId]?.waiting) return;
    let requestId: string | undefined;
    try {
      if (!hasBackend()) throw new Error('请在桌面应用中识别项目。');
      const located = this.findTerminal(request.terminalId);
      if (
        !located ||
        located.workspace.id !== request.workspaceId ||
        located.terminal.agentType === 'shell' ||
        !['IDLE', 'COMPLETED'].includes(located.terminal.status) ||
        located.terminal.accountLogin
      )
        throw new Error('请选择当前项目已就绪的空闲 Agent。');
      requestId = this.commonActions.beginRecognition(request.workspaceId, request.terminalId);
      const live = await this.terminalGateway.liveTerminals();
      const revision = located.terminal.runtimeRevision ?? 0;
      if (live.get(request.terminalId) !== revision) throw new Error('Agent 已断开，请先重新启动。');
      await this.submitCommonActionRecognition(request.workspaceId, request.terminalId, requestId, revision);
    } catch (error) {
      if (requestId) this.commonActions.updateRecognition(request.workspaceId, requestId, { waiting: false, error: this.errorMessage(error) });
      this.reportFailure(this.errorMessage(error));
    }
  }

  protected async openPlainTerminal(chooseDirectory = false): Promise<void> {
    this.agentMenuOpen.set(false);
    const workspace = this.state.activeWorkspace();
    if (!workspace) return;
    const workingDirectory = chooseDirectory
      ? await this.selectTerminalDirectory()
      : workspace.projectPath;
    if (!workingDirectory || this.state.activeWorkspace()?.id !== workspace.id) return;

    const terminal = this.state.createTerminal({ agentType: 'shell', workingDirectory });
    if (terminal) {
      this.revealCreatedTerminal(terminal.id);
      this.showToast(this.i18n.t('terminal.created', { name: terminal.name }));
    }
  }

  protected async openClaudeLaunch(): Promise<void> {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) {
      return;
    }

    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('claude');
    this.claudeLaunchOpen.set(true);
  }

  /**
   * Re-reads one agent's accounts in the background, without holding up the dialog.
   *
   * The launch dialog renders each account's signed-in state from the cached list, which only
   * changes when something asks the CLI. A sign-in finished after the app started — including
   * one done in Termexo's own login terminal — would otherwise still read as signed out here.
   */
  private refreshAccountsFor(agentType: AccountProfile['agentType']): void {
    for (const profile of this.agents.accountProfiles()) {
      if (profile.agentType === agentType) {
        void this.agents.refreshAccountProfile(profile.id).catch(() => undefined);
      }
    }
  }

  protected async openCodexLaunch(gitTask: GitTask | null = null): Promise<void> {
    this.agentMenuOpen.set(false);
    this.pendingGitLaunch.set(gitTask);
    if (gitTask) this.pendingCommonActionLaunch = null;
    const workingDirectory = gitTask?.root ?? this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) {
      return;
    }
    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('codex');
    this.codexLaunchOpen.set(true);
  }

  protected async openAntigravityLaunch(): Promise<void> {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) {
      return;
    }
    this.selectedTerminalDirectory.set(workingDirectory);
    this.antigravityLaunchOpen.set(true);
  }

  protected async launchAntigravity(value: AntigravityLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingAntigravity()) {
      return;
    }
    if (!this.agents.antigravityInstallation()) {
      await this.agents.detectAntigravity();
    }
    const installation = this.agents.antigravityInstallation();
    if (!installation?.healthy) {
      this.showToast(
        installation?.diagnostic ?? this.i18n.t('common.antigravityNotDetected'),
        'attention',
      );
      return;
    }

    const terminalId = createId();
    this.launchingAntigravity.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.prepareAntigravityLaunch({
        terminalId,
        workspaceId: workspace.id,
        workingDirectory,
        model: value.model,
        effort: value.effort,
        continueLast: value.continueLast,
        approvalLevel,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'antigravity',
        name: value.name || undefined,
        command: launch.command,
        model: value.model ?? ANTIGRAVITY_DEFAULT_MODEL,
        workingDirectory,
        effort: value.effort,
        approvalLevel,
      });
      this.antigravityLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.armStartupDialogs(terminal.id);
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingAntigravity.set(false);
    }
  }

  protected closeAntigravityLaunch(): void {
    this.antigravityLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected async openOpenCodeLaunch(): Promise<void> {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) {
      return;
    }
    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('opencode');
    this.openCodeLaunchOpen.set(true);
  }

  protected async launchOpenCode(value: OpenCodeLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingOpenCode()) {
      return;
    }
    if (!this.agents.openCodeInstallation()) {
      await this.agents.detectOpenCode();
    }
    const installation = this.agents.openCodeInstallation();
    if (!installation?.healthy) {
      this.showToast(
        installation?.diagnostic ?? this.i18n.t('common.openCodeNotDetected'),
        'attention',
      );
      return;
    }

    const terminalId = createId();
    this.launchingOpenCode.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.prepareOpenCodeLaunch({
        terminalId,
        workspaceId: workspace.id,
        model: value.model,
        accountProfileId: value.accountProfileId,
        approvalLevel,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'opencode',
        name: value.name || undefined,
        command: launch.command,
        model: value.model ?? OPENCODE_DEFAULT_MODEL,
        accountProfileId: value.accountProfileId,
        workingDirectory,
        approvalLevel,
      });
      this.openCodeLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.armStartupDialogs(terminal.id);
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingOpenCode.set(false);
    }
  }

  protected closeOpenCodeLaunch(): void {
    this.openCodeLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected openGrokLaunch(): void {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) return;
    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('grok');
    this.grokLaunchOpen.set(true);
  }

  protected async launchGrok(value: GrokLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingGrok()) return;
    if (!this.agents.grokInstallation()) await this.agents.detectGrok();
    const installation = this.agents.grokInstallation();
    if (!installation?.healthy) {
      this.showToast(
        installation?.diagnostic ?? this.i18n.t('common.grokNotDetected'),
        'attention',
      );
      return;
    }

    const terminalId = createId();
    this.launchingGrok.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const newSessionId = value.continueLast ? undefined : createId();
      const launch = await this.agents.prepareGrokLaunch({
        terminalId,
        workspaceId: workspace.id,
        model: value.model,
        accountProfileId: value.accountProfileId,
        newSessionId,
        continueLast: value.continueLast,
        approvalLevel,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'grok',
        name: value.name || undefined,
        command: launch.command,
        model: value.model || 'Grok Build',
        nativeSessionId: newSessionId,
        accountProfileId: value.accountProfileId,
        workingDirectory,
        approvalLevel,
      });
      this.grokLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingGrok.set(false);
    }
  }

  protected closeGrokLaunch(): void {
    this.grokLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected openAmpLaunch(): void {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) return;
    this.selectedTerminalDirectory.set(workingDirectory);
    this.ampLaunchOpen.set(true);
    if (!this.agents.ampInstallation()?.healthy) void this.agents.detectAmp();
  }

  protected async launchAmp(value: AmpLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingAmp()) return;

    const terminalId = createId();
    this.launchingAmp.set(true);
    try {
      await this.assertAgentAvailable('amp');
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const { name, ...options } = value;
      const launch = await this.agents.prepareAmpLaunch({
        ...options,
        approvalLevel,
        terminalId,
        workspaceId: workspace.id,
      });
      const terminal = this.state.createTerminal(
        {
          id: terminalId,
          agentType: 'amp',
          name: name || undefined,
          command: launch.command,
          model: value.model || AGENT_LABELS.amp,
          workingDirectory,
          approvalLevel,
        },
        workspace.id,
      );
      if (!terminal) throw new Error(this.i18n.t('taskFlow.error.workspaceClosed'));
      this.closeAmpLaunch();
      this.revealCreatedTerminal(terminal.id);
      this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingAmp.set(false);
    }
  }

  protected closeAmpLaunch(): void {
    this.ampLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected openKimiLaunch(): void {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) return;
    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('kimi');
    this.kimiLaunchOpen.set(true);
  }

  protected async launchKimi(value: KimiLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingKimi()) return;
    if (!this.agents.kimiInstallation()) await this.agents.detectKimi();
    const installation = this.agents.kimiInstallation();
    if (!installation?.healthy) {
      this.showToast(
        installation?.diagnostic ?? this.i18n.t('common.kimiNotDetected'),
        'attention',
      );
      return;
    }

    const terminalId = createId();
    this.launchingKimi.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.prepareKimiLaunch({
        terminalId,
        workspaceId: workspace.id,
        model: value.model,
        accountProfileId: value.accountProfileId,
        continueLast: value.continueLast,
        approvalLevel,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'kimi',
        name: value.name || undefined,
        command: launch.command,
        model: value.model || KIMI_DEFAULT_MODEL,
        accountProfileId: value.accountProfileId,
        workingDirectory,
        approvalLevel,
      });
      this.kimiLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingKimi.set(false);
    }
  }

  protected closeKimiLaunch(): void {
    this.kimiLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected openPiLaunch(): void {
    this.agentMenuOpen.set(false);
    const workingDirectory = this.state.activeWorkspace()?.projectPath;
    if (!workingDirectory) return;
    this.selectedTerminalDirectory.set(workingDirectory);
    this.refreshAccountsFor('pi');
    this.piLaunchOpen.set(true);
  }

  protected async launchPi(value: PiLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingPi()) return;
    if (!this.agents.piInstallation()) await this.agents.detectPi();
    const installation = this.agents.piInstallation();
    if (!installation?.healthy) {
      this.showToast(installation?.diagnostic ?? this.i18n.t('common.piNotDetected'), 'attention');
      return;
    }

    const terminalId = createId();
    this.launchingPi.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.preparePiLaunch({
        terminalId,
        workspaceId: workspace.id,
        model: value.model,
        accountProfileId: value.accountProfileId,
        continueLast: value.continueLast,
        approvalLevel,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'pi',
        name: value.name || undefined,
        command: launch.command,
        model: value.model || 'Pi Agent',
        accountProfileId: value.accountProfileId,
        workingDirectory,
        approvalLevel,
      });
      this.piLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.launchingPi.set(false);
    }
  }

  protected closePiLaunch(): void {
    this.piLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected async launchCodex(value: CodexLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingCodex()) {
      return;
    }
    const gitTask = this.pendingGitLaunch();
    if (gitTask && (gitTask.root !== workingDirectory || gitTask.workspaceId !== workspace.id ||
                    this.remoteConnection.readOnly())) {
      this.showToast(this.i18n.t('git.ui.taskChanged'), 'attention');
      return;
    }

    if (!this.agents.codexInstallation()) {
      await this.agents.detectCodex();
    }
    const installation = this.agents.codexInstallation();
    if (!installation?.healthy) {
      this.showToast(installation?.diagnostic ?? this.i18n.t('common.codexNotDetected'));
      return;
    }

    const terminalId = createId();
    this.launchingCodex.set(true);
    try {
      const profile = value.profileId
        ? this.agents.modelProfiles().find((item) => item.id === value.profileId)
        : undefined;
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.prepareCodexLaunch({
        terminalId,
        workspaceId: workspace.id,
        model: value.model,
        profileId: value.profileId,
        accountProfileId: value.accountProfileId,
        approvalLevel,
        reasoningEffort: value.reasoningEffort,
      });
      if (gitTask) {
        if (gitTask !== this.pendingGitLaunch() || !this.codexLaunchOpen()) return;
        this.checkGitWorkspace(gitTask);
      }
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'codex',
        name: value.name || undefined,
        command: launch.command,
        model:
          value.model ||
          (profile ? profileModel(profile, 'codex') : undefined) ||
          this.i18n.t('terminal.defaultCodexModel'),
        workingDirectory,
        profileId: value.profileId,
        accountProfileId: value.accountProfileId,
        effort: value.reasoningEffort,
        approvalLevel,
      });
      this.codexLaunchOpen.set(false);
      this.pendingGitLaunch.set(null);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.revealCreatedTerminal(terminal.id);
        this.armStartupDialogs(terminal.id, gitTask);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.launchingCodex.set(false);
    }
  }

  protected closeCodexLaunch(): void {
    this.codexLaunchOpen.set(false);
    this.pendingGitLaunch.set(null);
    this.selectedTerminalDirectory.set(null);
    this.pendingCommonActionLaunch = null;
  }

  protected async launchClaude(value: ClaudeLaunchDialogValue): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const workingDirectory = this.selectedTerminalDirectory();
    if (!workspace || !workingDirectory || this.launchingClaude()) {
      return;
    }

    const profile = this.agents.modelProfiles().find((item) => item.id === value.profileId);
    if (profile && needsCredential(profile, 'claude')) {
      this.openModelCredentialSettings(profile.id, profile.name);
      return;
    }

    const terminalId = createId();
    this.launchingClaude.set(true);
    try {
      const approvalLevel = value.approvalLevel ?? this.approvalSettings.defaultLevel();
      const launch = await this.agents.prepareLaunch({
        terminalId,
        workspaceId: workspace.id,
        name: value.name || undefined,
        model: value.model,
        profileId: value.profileId,
        mcpProfileId: value.mcpProfileId,
        accountProfileId: value.accountProfileId,
        approvalLevel,
        context1m: value.context1m,
        effort: value.effort,
      });
      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType: 'claude',
        name: value.name || undefined,
        command: launch.command,
        model: value.model || (profile ? profileModel(profile, 'claude') : this.i18n.t('terminal.defaultClaudeModel')),
        workingDirectory,
        profileId: value.profileId,
        mcpProfileId: value.mcpProfileId,
        accountProfileId: value.accountProfileId,
        effort: value.effort,
        context1m: value.context1m,
        approvalLevel,
      });
      this.claudeLaunchOpen.set(false);
      this.selectedTerminalDirectory.set(null);
      if (terminal) {
        this.armStartupDialogs(terminal.id);
        this.revealCreatedTerminal(terminal.id);
        this.showToast(this.i18n.t('terminal.started', { name: terminal.name }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.launchingClaude.set(false);
    }
  }

  protected closeClaudeLaunch(): void {
    this.claudeLaunchOpen.set(false);
    this.selectedTerminalDirectory.set(null);
  }

  protected async refreshSessions(projectPath?: string): Promise<void> {
    await this.agents.refreshSessions(projectPath);
  }

  protected openTerminalHandoff(terminalId: string): void {
    const terminal = this.activeAgentTerminals().find((item) => item.id === terminalId);
    if (!terminal || terminal.accountLogin) return;
    this.terminalHandoffError.set(null);
    this.terminalHandoff.set({
      session: {
        terminalId,
        agentType: terminal.agentType,
        title: terminal.name,
        projectPath: terminal.workingDirectory,
        modelName: terminal.model,
        accountProfileId: terminal.accountProfileId,
        branch: terminal.branch,
      },
      previousProfiles: terminal,
    });
  }

  protected async confirmTerminalHandoff(value: ResumeSessionValue): Promise<void> {
    if (this.terminalHandoffStarting()) return;
    this.terminalHandoffStarting.set(true);
    this.terminalHandoffError.set(null);
    try {
      if (await this.resumeAgent(value)) this.terminalHandoff.set(null);
      else this.terminalHandoffError.set('');
    } catch (error) {
      this.terminalHandoffError.set(this.errorMessage(error));
    } finally {
      this.terminalHandoffStarting.set(false);
    }
  }

  private launchingFor(agent: NativeAgentType) {
    return {
      claude: this.launchingClaude,
      codex: this.launchingCodex,
      opencode: this.launchingOpenCode,
      pi: this.launchingPi,
      grok: this.launchingGrok,
      antigravity: this.launchingAntigravity,
      kimi: this.launchingKimi,
      amp: this.launchingAmp,
    }[agent];
  }

  protected readonly resumeFromCenter = (value: ResumeSessionValue) => this.resumeAgent(value);

  protected async resumeAgent(value: ResumeSessionValue): Promise<boolean> {
    const workspace = this.state.activeWorkspace();
    const { session } = value;
    const sourceAgent = session.agentType;
    const targetAgent = value.targetAgentType ?? sourceAgent;
    const launching = this.launchingFor(targetAgent);
    if (!workspace || launching()) {
      return false;
    }

    const history = 'terminalId' in session ? null : session;
    const source =
      'terminalId' in session
        ? workspace.terminals.find((terminal) => terminal.id === session.terminalId)
        : undefined;
    if (!history && (!source || source.agentType !== sourceAgent || source.accountLogin)) {
      throw new Error(this.i18n.t('handoff.noAgent'));
    }

    const isProfileAgent = targetAgent === 'claude' || targetAgent === 'codex';
    const profile = isProfileAgent
      ? this.agents.modelProfiles().find((item) => item.id === value.profileId)
      : undefined;
    if (profile && needsCredential(profile, targetAgent === 'claude' ? 'claude' : 'codex')) {
      this.openModelCredentialSettings(profile.id, profile.name);
      return false;
    }

    const previous = source ?? (history ? this.state.findSessionLaunchProfiles(history.nativeSessionId, sourceAgent) : null);
    const sourceAccountId = isAccountAgentType(sourceAgent)
      ? (source?.accountProfileId ??
        session.accountProfileId ??
        previous?.accountProfileId ??
        resolveAccountProfileId(this.agents.accountProfiles(), sourceAgent))
      : undefined;
    const targetAccountId = isAccountAgentType(targetAgent)
      ? (value.accountProfileId ??
        (targetAgent === sourceAgent
          ? sourceAccountId
          : resolveAccountProfileId(this.agents.accountProfiles(), targetAgent)))
      : undefined;

    const isCrossAgent = targetAgent !== sourceAgent;
    const isCrossAccount =
      !isCrossAgent &&
      isAccountAgentType(targetAgent) &&
      Boolean(sourceAccountId && targetAccountId && sourceAccountId !== targetAccountId);
    const usesContextHandoff = Boolean(source) || isCrossAgent || isCrossAccount;
    const progress = source ? this.terminalHandoffProgress : this.centerHandoffProgress;
    const startedAt = Date.now();

    const terminalId = createId();
    const workingDirectory = source?.workingDirectory || session.projectPath || workspace.projectPath;
    launching.set(true);
    try {
      let handoff: SessionContextHandoff | null = null;
      if (usesContextHandoff) {
        progress.set({ stage: 'context', startedAt });
        handoff = await this.agents.prepareSessionContextHandoff({
          sourceAgentType: sourceAgent,
          targetAgentType: targetAgent,
          nativeSessionId: source
            ? this.latestNativeSessionIdForTerminal(source)
            : history?.nativeSessionId,
          transcriptPath: history?.transcriptPath,
          sourceAccountProfileId: sourceAccountId,
          ...(source ? { sourceTerminalId: source.id } : {}),
          title: source?.name ?? session.title,
          projectPath: workingDirectory,
          branch: source?.branch ?? session.branch,
          sourceModel: source?.model ?? session.modelName,
          reason: source ? 'terminal_handoff' : isCrossAgent ? 'cross_agent' : 'account_switch',
          language: this.i18n.activeLanguage(),
        });
        if (history && sourceAgent === 'amp' && !handoff.hasTranscript && !handoff.hasScrollback) {
          throw new Error(this.i18n.t('launch.ampExportFailed'));
        }
        progress.set({ stage: 'launch', startedAt, target: AGENT_LABELS[targetAgent] });
      }

      const nativeResumeSessionId = usesContextHandoff ? undefined : history?.nativeSessionId;
      const reclaim: BackgroundReclaim =
        targetAgent === 'claude' && nativeResumeSessionId
          ? await this.reclaimBackgroundSession(nativeResumeSessionId)
          : { proceed: true, forkSession: false };
      if (!reclaim.proceed) {
        return false;
      }

      // Attaching opens a live process. Only a fresh launch or fork can set permissions.
      const approvalLevel = reclaim.attachShortId
        ? undefined
        : (isApprovalFor(targetAgent, value.approvalLevel) ? value.approvalLevel :
          (value.autoConfirm !== undefined || value.claudePermissionMode
            ? resolveTerminalApprovalLevel({ ...value, agentType: targetAgent })
            : isApprovalFor(targetAgent, previous?.approvalLevel)
              ? previous.approvalLevel : this.approvalSettings.defaultLevel()));
      const explicitModel =
        isProfileAgent && value.profileId === CLI_NATIVE_PROFILE_ID
          ? value.model
          : !isProfileAgent
            ? value.model
            : undefined;
      const initialPrompt = handoff?.prompt;
      const launch =
        targetAgent === 'claude'
          ? await this.agents.prepareLaunch({
              terminalId,
              workspaceId: workspace.id,
              sessionId: nativeResumeSessionId,
              model: explicitModel,
              profileId: value.profileId,
              mcpProfileId: value.mcpProfileId,
              accountProfileId: targetAccountId,
              approvalLevel,
              forkSession: reclaim.forkSession,
              attachShortId: reclaim.attachShortId,
              initialPrompt,
            })
          : targetAgent === 'codex'
            ? await this.agents.prepareCodexLaunch({
                terminalId,
                workspaceId: workspace.id,
                sessionId: nativeResumeSessionId,
                model: value.model,
                profileId: value.profileId,
                accountProfileId: targetAccountId,
                approvalLevel,
                initialPrompt,
              })
            : targetAgent === 'pi'
              ? await this.agents.preparePiLaunch({
                  terminalId,
                  workspaceId: workspace.id,
                  sessionId: nativeResumeSessionId,
                  model: value.model,
                  accountProfileId: targetAccountId,
                  approvalLevel,
                })
              : targetAgent === 'grok'
                ? await this.agents.prepareGrokLaunch({
                    terminalId,
                    workspaceId: workspace.id,
                    sessionId: nativeResumeSessionId,
                    model: value.model,
                    accountProfileId: targetAccountId,
                    approvalLevel,
                  })
                : targetAgent === 'antigravity'
                  ? await this.agents.prepareAntigravityLaunch({
                      terminalId,
                      workspaceId: workspace.id,
                      workingDirectory,
                      sessionId: nativeResumeSessionId,
                      model: value.model,
                      approvalLevel,
                      initialPrompt,
                    })
                  : targetAgent === 'amp'
                    ? await this.agents.prepareAmpLaunch({
                        terminalId,
                        workspaceId: workspace.id,
                        sessionId: nativeResumeSessionId,
                        model: value.model,
                        approvalLevel,
                      })
                    : targetAgent === 'kimi'
                      ? await this.agents.prepareKimiLaunch({
                          terminalId,
                          workspaceId: workspace.id,
                          sessionId: nativeResumeSessionId,
                          model: value.model,
                          accountProfileId: targetAccountId,
                          approvalLevel,
                        })
                      : await this.agents.prepareOpenCodeLaunch({
                          terminalId,
                          workspaceId: workspace.id,
                          sessionId: nativeResumeSessionId,
                          model: value.model,
                          accountProfileId: targetAccountId,
                          approvalLevel,
                          initialPrompt,
                        });

      const resolvedModelLabel =
        value.model ||
        (profile
          ? profileModel(profile, targetAgent === 'claude' ? 'claude' : 'codex')
          : undefined) ||
        (!isCrossAgent ? value.session.modelName : undefined) ||
        (targetAgent === 'claude'
          ? 'Claude Sonnet'
          : defaultModelLabel(targetAgent, (key) => this.i18n.t(key)));

      const terminal = this.state.createTerminal(
        {
          id: terminalId,
          agentType: targetAgent,
          name: session.title,
          command: launch.baseCommand ?? launch.command,
          model: resolvedModelLabel,
          nativeSessionId: nativeResumeSessionId,
          workingDirectory,
          profileId: isProfileAgent ? value.profileId : undefined,
          mcpProfileId: targetAgent === 'claude' ? value.mcpProfileId : undefined,
          accountProfileId: targetAccountId,
          approvalLevel,
        },
        workspace.id,
      );
      if (terminal) {
        if (handoff) {
          this.wireHandoffAfterLaunch(terminal.id, targetAgent, handoff.prompt, launch, {
            sourceLabel: AGENT_LABELS[sourceAgent] ?? sourceAgent,
            targetLabel: AGENT_LABELS[targetAgent] ?? targetAgent,
            startedAt,
          });
        } else if (targetAgent !== 'grok' && targetAgent !== 'pi' && targetAgent !== 'amp') {
          this.armStartupDialogs(terminal.id);
        }
        this.revealCreatedTerminal(terminal.id);
        // The startup toast would cover the receiving terminal's progress on narrow layouts.
        if (handoff && this.agentStartup.handoffProgress(terminal.id)) return true;
        this.showToast(
          source
            ? this.i18n.t('sessionResume.resumingTerminalHandoff', {
                name: source.name,
                target: AGENT_LABELS[targetAgent],
              })
            : isCrossAgent
              ? this.i18n.t('sessionResume.resumingCrossAgent', {
                  name: session.title,
                  source: AGENT_LABELS[sourceAgent] ?? sourceAgent,
                  target: AGENT_LABELS[targetAgent] ?? targetAgent,
                })
              : isCrossAccount
                ? this.i18n.t('sessionResume.resumingCrossAccount', { name: session.title })
                : this.i18n.t('terminal.resuming', { name: session.title }),
        );
      }
      return Boolean(terminal);
    } catch (error) {
      this.agentStartup.cancel(terminalId);
      // Both callers keep their dialog open. A global toast would cover retry on small screens.
      throw new Error(redactSensitiveContent(this.errorMessage(error)).content);
    } finally {
      if (usesContextHandoff) progress.set(null);
      launching.set(false);
    }
  }

  /**
   * Closing a terminal that has work in progress (a running agent, a turn in flight, an approval
   * prompt or a rate limit reply) throws away that work and the user only knows it happened when
   * the process is gone. The view's × buttons, the tab × and the middle-click close all route
   * through `requestCloseTerminal` first, which closes settled terminals directly and asks before
   * interrupting a launch, an active turn, or a turn waiting for user input.
   */
  protected requestCloseTerminal(terminalId: string, event?: MouseEvent): void {
    const located = this.findTerminal(terminalId);
    if (!located) {
      if (!this.remoteMode) void this.closeTerminal(terminalId);
      return;
    }
    if (!this.remoteMode && this.isTerminalSettled(located.terminal.status)) {
      void this.closeTerminal(terminalId);
      return;
    }
    const trigger =
      event?.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : document.getElementById(`terminal-tab-${terminalId}`);
    const bounds = trigger?.getBoundingClientRect();
    this.terminalCloseAnchor.set(
      event && (event.clientX !== 0 || event.clientY !== 0)
        ? { x: event.clientX, y: event.clientY }
        : {
            x: bounds ? bounds.left + bounds.width / 2 : window.innerWidth / 2,
            y: bounds?.bottom ?? window.innerHeight / 2,
          },
    );
    this.pendingTerminalClose.set(terminalId);
  }

  protected cancelCloseTerminal(): void {
    this.pendingTerminalClose.set(null);
  }

  protected confirmCloseTerminal(terminalId: string): void {
    if (this.closingTerminal()) {
      return;
    }
    this.pendingTerminalClose.set(null);
    this.closingTerminal.set(true);
    void this.closeTerminal(terminalId);
    // Shutdown is serialized per terminal by the gateway. Release the popup guard so another
    // terminal can still be closed while this one is waiting for the backend.
    queueMicrotask(() => this.closingTerminal.set(false));
  }

  /**
   * A completed turn has no work left to interrupt, even if the CLI stays open at its prompt.
   */
  private isTerminalSettled(status: TerminalStatus): boolean {
    return (
      status === 'IDLE' ||
      status === 'COMPLETED' ||
      status === 'STOPPED' ||
      status === 'FAILED' ||
      status === 'DISCONNECTED'
    );
  }

  protected async closeTerminal(terminalId: string): Promise<boolean> {
    if (this.remoteConnection.readOnly()) return false;
    try {
      await this.terminalGateway.close(terminalId);
      this.removeClosedTerminal(terminalId);
      return true;
    } catch (error) {
      // Keep the console and its process handle available for a retry when shutdown failed.
      this.showToast(this.errorMessage(error), 'error');
      return false;
    }
  }

  private removeClosedTerminal(terminalId: string): void {
    this.codexUpdates.forget(terminalId);
    this.pendingAccountLogins.delete(terminalId);
    this.loginFeedback.forget(terminalId);
    const workspace = this.state.activeWorkspace();
    if (
      this.terminalFillsLayout() &&
      this.activeTerminalId() === terminalId &&
      workspace?.terminals.length === 1
    ) {
      this.terminalFillsLayout.set(false);
    }
    this.agentStartup.cancel(terminalId);
    this.todos.handleTerminalStatus(terminalId, 'STOPPED');
    this.state.removeTerminal(terminalId);
  }

  /**
   * Brings a terminal the user just asked for onto the screen.
   *
   * Creating one already makes it the active terminal, but the workspace may be showing the task
   * board or the Git view, where no terminal is drawn at all — the new one opened behind whichever
   * view was in front, and nothing said so.
   */
  private revealCreatedTerminal(terminalId: string): void {
    this.workspaceView.set('terminal');
    this.selectTerminal(terminalId);
  }

  protected selectTerminal(terminalId: string): void {
    const workspace = this.state.activeWorkspace();
    if (!workspace?.terminals.some(t => t.id === terminalId)) {
      return;
    }
    if (this.paneWindow && !this.paneTerminalIds().has(terminalId)) {
      this.paneTerminalIds.update(ids => new Set([...ids, terminalId]));
    }
    this.workspaceView.set('terminal');
    this.state.selectTerminal(terminalId);
    this.dock.focus(this.workbenchTabId('terminal', terminalId));
  }

  protected selectTerminalTab(terminalId: string): void {
    const alreadyActive = this.workspaceView() === 'terminal' && this.activeTerminalId() === terminalId;
    this.selectTerminal(terminalId);
    if (alreadyActive) this.focusSelectedTerminal();
  }

  private focusSelectedTerminal(): void {
    const workspaceId = this.workspaceTabScope();
    const terminalId = this.activeTerminalId();
    afterNextRender(() => {
      if (this.workspaceTabScope() === workspaceId && this.workspaceView() === 'terminal' &&
          this.activeTerminalId() === terminalId && !this.renamingTerminalId()) {
        this.workbenches().find((bench) => bench.workspaceId() === workspaceId)?.focusActiveTerminal();
      }
    }, { injector: this.injector });
  }

  protected handleTerminalInput(event: { terminalId: string; data: string }): void {
    this.pendingCodexPastes.get(event.terminalId)?.userInput(event.data);
    const located = this.findTerminal(event.terminalId);
    if (located) {
      this.promptAssets.captureInput(located.workspace, located.terminal, event.data);
    }
  }

  protected handleTerminalOutput(event: { terminalId: string; data: string }): void {
    this.pendingCodexPastes.get(event.terminalId)?.observe(event.data);
    if (!this.paneWindow) {
      this.handoffs.captureOutput(event.terminalId, event.data);
      this.todos.captureTerminalOutput(event.terminalId, event.data);
    }
    this.agentStartup.ingest(event.terminalId, event.data);
  }

  protected handleTerminalAttached(event: { terminalId: string; runtimeRevision: number }): void {
    this.state.adoptTerminalRuntime(event.terminalId, event.runtimeRevision);
    // A remote panel never writes a synthetic RUNNING status for an attachment.
    // An explicitly launched task still needs its local prompt delivery timer.
    if (this.remoteMode && this.agentStartup.awaitingTerminalIds().includes(event.terminalId)) {
      this.agentStartup.markRuntimeStarted(event.terminalId);
    }
  }

  protected handleTerminalStatus(event: { terminalId: string; status: TerminalStatus }): void {
    this.state.updateTerminalStatus(event.terminalId, event.status);
    this.todos.handleTerminalStatus(event.terminalId, event.status);
    if (['FAILED', 'STOPPED', 'DISCONNECTED'].includes(event.status)) {
      for (const [workspaceId, review] of Object.entries(this.commonActions.reviews())) {
        if (review.waiting && review.terminalId === event.terminalId) {
          this.commonActions.updateRecognition(workspaceId, review.requestId, { waiting: false, error: '识别使用的 Agent 已停止或断开，请重新识别。' });
        }
      }
      this.agentStartup.cancel(event.terminalId);
      return;
    }
    // Codex opens idle, while other processes use RUNNING after the PTY spawns.
    // Both must start the startup-dialog/prompt-delivery clocks.
    if (event.status === 'RUNNING' || event.status === 'IDLE') {
      this.agentStartup.markRuntimeStarted(event.terminalId);
    }
  }

  protected async executeTodoTask(taskId: string): Promise<void> {
    await this.loadTodoTranslations();
    const task = this.todos.task(taskId);
    if (!task || this.busyTodoTaskId()) return;
    const prompt = this.initialTodoPrompt(task);
    const reusableTerminalId =
      task.preferredTerminalId ?? (task.executionState === 'failed' ? task.terminalId : undefined);
    if (reusableTerminalId) {
      const located = this.findTerminal(reusableTerminalId);
      if (!located) {
        if (task.attempts === 0) {
          const message = this.i18n.t('taskFlow.error.selectedTerminalClosed');
          this.todos.setExecutionError(task.id, message);
          this.showToast(message, 'attention');
          return;
        }
      } else if (isReusableTodoTerminal(located.terminal)) {
        await this.runTodoInExistingTerminal(task, prompt, located, task.attempts > 0);
        return;
      } else if (task.attempts === 0) {
        await this.runTodoInExistingTerminal(task, prompt, located);
        return;
      }
    }
    const sessionId = compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events());
    await this.launchTodoTerminal(
      task,
      prompt,
      task.attempts > 0 ? sessionId : undefined,
      task.attempts > 0,
    );
  }

  protected async continueTodoTask(request: TodoContinuationRequest): Promise<void> {
    await this.loadTodoTranslations();
    if (this.busyTodoTaskId()) return;
    const rejected = this.todos.rejectValidation(request);
    if (!rejected) return;

    const prompt = this.continuationTodoPrompt(rejected, request.feedback);
    const located = rejected.terminalId ? this.findTerminal(rejected.terminalId) : null;
    const canReuseTerminal =
      located &&
      located.terminal.agentType === rejected.agentType &&
      !['STOPPED', 'FAILED', 'DISCONNECTED'].includes(located.terminal.status);
    if (located && canReuseTerminal) {
      this.busyTodoTaskId.set(rejected.id);
      try {
        this.todos.beginExecution(
          rejected.id,
          {
            terminalId: located.terminal.id,
            nativeSessionId: rejected.nativeSessionId ?? located.terminal.nativeSessionId,
            accountProfileId: located.terminal.accountProfileId,
          },
          true,
        );
        await this.submitTodoPrompt(rejected.id, located.terminal.id, prompt);
        this.state.updateTerminalStatus(located.terminal.id, 'THINKING');
        this.todos.handleTerminalStatus(located.terminal.id, 'THINKING');
        this.showToast(this.i18n.t('taskFlow.toast.feedbackSent', { name: located.terminal.name }));
      } catch (error) {
        const message = this.errorMessage(error);
        this.todos.setExecutionError(rejected.id, message, located.terminal.id);
        this.showToast(message, 'attention');
      } finally {
        this.busyTodoTaskId.set(null);
      }
      return;
    }

    const sessionId = compatibleTodoSessionId(
      rejected,
      this.agents.sessions(),
      this.agents.events(),
    );
    await this.launchTodoTerminal(rejected, prompt, sessionId, true);
  }

  /**
   * Stops a running task and interrupts the agent that was working on it.
   *
   * The board state is updated first and synchronously, so a caller that deletes the task right
   * afterwards — "Stop and delete" from the card — still hands this the terminal it has to
   * interrupt.
   */
  protected stopTodoTask(taskId: string): void {
    void this.interruptTodoTask(taskId).catch((error: unknown) =>
      this.showToast(this.errorMessage(error), 'attention'),
    );
  }

  private async interruptTodoTask(taskId: string): Promise<void> {
    const task = this.todos.task(taskId);
    const terminalId = task?.terminalId;
    if (!this.todos.stopExecution(taskId) || !task) return;
    if (terminalId) {
      this.agentStartup.cancel(terminalId);
      const interrupt =
        task.agentType === 'amp' ? AMP_INTERRUPT_SEQUENCE : AGENT_INTERRUPT_SEQUENCE;
      await this.writeToTerminal(terminalId, interrupt);
      this.recordInterruptStatus(terminalId, interrupt);
    }
    this.showToast(this.i18n.t('taskFlow.toast.stopped', { title: task.title }));
  }

  /**
   * Moves a terminal to the status an Esc written straight to its PTY leads to.
   *
   * Claude and Codex report an interrupt late or not at all, so the terminal panel reads the key
   * instead — but only for keys typed into it, which this one was not. The panel's own rule is
   * applied here, so both ways of interrupting end in the same status.
   */
  private recordInterruptStatus(terminalId: string, interrupt: string): void {
    const terminal = this.findTerminal(terminalId)?.terminal;
    if (!terminal) return;
    const status = new TerminalInputStatusTracker().statusAfterInput(interrupt, {
      agentType: terminal.agentType,
      status: terminal.status,
      // Esc is never read as an answer to a dialog, so the screen does not need reading.
      readApprovalOptions: () => [],
    });
    if (status) {
      this.handleTerminalStatus({ terminalId, status });
    }
  }

  /**
   * Picks a stopped run back up in the terminal that still holds its session.
   *
   * The agent is told to carry on rather than restart, because the work it already did is still in
   * front of it — that is the whole point of stopping without discarding the run.
   */
  protected async resumeTodoTask(taskId: string): Promise<void> {
    await this.loadTodoTranslations();
    const task = this.todos.task(taskId);
    if (!task || this.busyTodoTaskId()) return;
    const located = task.terminalId ? this.findTerminal(task.terminalId) : null;
    if (!located) {
      const message = this.i18n.t('taskFlow.error.originalTerminalClosed');
      this.todos.setExecutionError(task.id, message);
      this.showToast(message, 'attention');
      return;
    }
    await this.runTodoInExistingTerminal(task, this.resumeTodoPrompt(task), located, true);
  }

  protected returnTodoTaskToBacklog(taskId: string): void {
    const task = this.todos.task(taskId);
    if (!task || !this.todos.returnToBacklog(taskId)) return;
    this.showToast(this.i18n.t('taskFlow.toast.returnedToBacklog', { title: task.title }));
  }

  /**
   * Hands new instructions to the agent already working on the task.
   *
   * Editing a running task only ever changed the board; the agent kept working from what it was
   * told at the start. This sends the change through the same terminal, so both sides agree.
   */
  protected async amendTodoTask(request: TodoContinuationRequest): Promise<void> {
    await this.loadTodoTranslations();
    if (this.busyTodoTaskId()) return;
    const amended = this.todos.amendExecution(request);
    if (!amended) return;
    const located = amended.terminalId ? this.findTerminal(amended.terminalId) : null;
    if (!located) {
      const message = this.i18n.t('taskFlow.error.amendmentUndelivered');
      this.todos.setExecutionError(amended.id, message);
      this.showToast(message, 'attention');
      return;
    }
    this.busyTodoTaskId.set(amended.id);
    try {
      await this.submitTodoPrompt(
        amended.id,
        located.terminal.id,
        this.amendmentTodoPrompt(amended, request.feedback),
      );
      this.state.updateTerminalStatus(located.terminal.id, 'THINKING');
      this.todos.handleTerminalStatus(located.terminal.id, 'THINKING');
      this.showToast(this.i18n.t('taskFlow.toast.amendmentSent', { name: located.terminal.name }));
    } catch (error) {
      const message = this.errorMessage(error);
      this.todos.setExecutionError(amended.id, message, located.terminal.id);
      this.showToast(message, 'attention');
    } finally {
      this.busyTodoTaskId.set(null);
    }
  }

  protected openTodoTerminal(terminalId: string): void {
    const located = this.findTerminal(terminalId);
    if (!located) {
      this.showToast(this.i18n.t('taskFlow.toast.linkedTerminalClosed'), 'attention');
      return;
    }
    if (this.state.activeWorkspace()?.id !== located.workspace.id) {
      this.selectWorkspace(located.workspace.id);
    }
    this.workspaceView.set('terminal');
    window.requestAnimationFrame(() => this.selectTerminal(terminalId));
  }

  /**
   * Closes the terminal an accepted task was running in.
   *
   * The task keeps its native session id, so a routine task that runs again still resumes the same
   * agent session in a fresh terminal.
   */
  protected async closeTodoTerminal(terminalId: string): Promise<void> {
    const located = this.findTerminal(terminalId);
    if (!located) return;
    if (await this.closeTerminal(terminalId))
      this.showToast(this.i18n.t('taskFlow.toast.terminalClosed', { name: located.terminal.name }));
  }

  protected openPromptLibrary(): void {
    const workspace = this.state.activeWorkspace();
    if (!workspace || this.promptLibraryOpen() || this.remoteConnection.readOnly()) return;
    const terminal = this.state.activeTerminal();
    this.promptLibraryOpen.set({
      workspaceId: workspace.id,
      terminalId: terminal?.id,
      revision: terminal?.runtimeRevision ?? 0,
    });
  }

  protected closePromptLibrary(): void {
    this.promptLibraryOpen.set(null);
  }

  protected readonly saveLibraryFavorite = async (content: string): Promise<string> => {
    const workspace = this.state.activeWorkspace();
    if (!workspace || !this.canSavePrompt()) throw new Error(this.i18n.t('promptLibrary.saveUnavailable'));
    return this.promptAssets.saveFavorite(workspace, content);
  };

  protected readonly fillLibraryPrompt = async (content: string): Promise<void> => {
    const workspace = this.state.activeWorkspace();
    const terminal = this.promptTarget();
    if (!workspace || !terminal || !content.trim()) throw new Error(this.i18n.t('promptLibrary.unavailable'));
    if (new TextEncoder().encode(content).length > MAX_PROMPT_BYTES) {
      throw new Error(this.i18n.t('promptLibrary.tooLong'));
    }
    const source = this.promptLibraryOpen();
    const writes = terminalPromptWrites(content, false);
    // Ctrl+U clears only the text before the cursor in readline-style editors.
    if (this.promptAssets.hasDraft(terminal.id)) writes.unshift(quickKeySequence('end', false));
    await this.writeTerminalSequence(terminal.id, writes, () => {
      // The target may close, restart or become read-only between Ctrl+U and the paste.
      if (this.promptLibraryOpen() !== source || !this.promptTarget() ||
          this.state.hasTerminalExited(terminal.id)) {
        throw new Error(this.i18n.t('promptLibrary.unavailable'));
      }
    });
    this.rememberPromptDraft(workspace, terminal, content);
    if (this.promptLibraryOpen() !== source) return;
    this.closePromptLibrary();
    if (this.activeTerminalId() === terminal.id && this.state.activeWorkspace()?.id === workspace.id) {
      this.selectTerminal(terminal.id);
      this.focusSelectedTerminal();
    }
    this.showToast(this.i18n.t('prompt.restored', { name: terminal.name }));
  };

  protected async togglePromptFavorite(asset: PromptAsset): Promise<void> {
    try {
      await this.promptAssets.toggleFavorite(asset);
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async togglePromptPinned(asset: PromptAsset): Promise<void> {
    try {
      await this.promptAssets.togglePinned(asset);
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async deletePromptAsset(asset: PromptAsset): Promise<void> {
    try {
      await this.promptAssets.delete(asset.id);
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected openProjectPanel(request: ProjectOpen = { page: 'notes' }): void {
    if (!this.projectIdentity() || !this.workspacesLoaded()) return;
    this.globalNoticeOpen.set(false);
    this.projectPanel.set(request);
  }

  protected openQueueCommonActions(workspaceId: string): void {
    if (!workspaceId || this.remoteConnection.readOnly()) return;
    const workspace = this.state.workspaces().find(w => w.id === workspaceId);
    if (!workspace) return;
    if (this.state.activeWorkspace()?.id !== workspace.id) {
      this.selectWorkspace(workspace.id);
    }
    this.openWorkspaceTool('common-actions');
  }

  protected switchWorkProject(target: { id: string; name: string }): void {
    if (!this.projectIdentity() || !this.workspacesLoaded()) return;
    const workspace = this.state.workspaces().find(w => w.id === target.id && w.name === target.name);
    if (!workspace) {
      this.workItemChanged();
      return;
    }
    if (this.state.activeWorkspace()?.id !== workspace.id) {
      this.rememberWorkOrigin();
      this.selectWorkspace(workspace.id);
    }
    if (this.state.activeWorkspace()?.id === workspace.id) this.openProjectPanel();
    else this.workItemChanged();
  }

  protected openProjectTask(id: string): void {
    const workspace = this.state.activeWorkspace();
    if (!workspace || !this.projectIdentity() || !this.projectPanel()) return;
    const task = this.todos.tasksFor(workspace.id).find(t => t.id === id && t.workspaceId === workspace.id);
    if (!task || this.todos.unavailableBoards().has(workspace.id)) {
      this.workItemChanged();
      return;
    }
    this.projectPanel.set(null);
    this.rememberWorkOrigin();
    this.openWorkspaceTool('tasks');
    this.dock.focus(this.workbenchTabId('tasks', 'tasks'));
    this.workDetailRequest.set(taskItem(workspace, task));
  }

  protected readonly sendDecisions = async (request: MemoryTransfer): Promise<void> => {
    const { composeDecisions, isDecision, recipients, terminalIdentity } = await import('./project/project-memory');
    const panel = this.projectPanel();
    if (!panel || this.projectIdentity() !== JSON.stringify(request.scope)) throw new Error('project.scopeChanged');
    const notes = await this.projectRecords.read(request.scope, 'memory', isDecision);
    const prompt = composeDecisions(notes.items, request.ids, this.i18n.t('project.intro'));
    if (!prompt || prompt !== request.prompt || notes.revision !== request.revision) {
      throw new Error('project.documentChanged');
    }
    const check = () => {
      const current = this.state.activeWorkspace();
      const match = current && recipients(current).find(t => t.id === request.target);
      if (!current || !match || this.projectPanel() !== panel ||
          this.projectIdentity() !== JSON.stringify(request.scope) || terminalIdentity(match, this.state.statusOccurrence(match.id)?.sequence) !== request.identity) {
        throw new Error('project.targetChanged');
      }
      this.promptRecipient(match.id, match.runtimeRevision ?? 0, current.id);
    };
    check();
    // Explicit confirmation hands off a single previewed message. Never add it to saved drafts.
    await this.deliverTerminalPrompt(request.target, prompt, true, check);
    if (this.projectPanel() === panel && this.projectIdentity() === JSON.stringify(request.scope)) {
      this.projectPanel.set(null);
      this.selectSidebarTerminal({ workspaceId: request.scope.workspaceId, terminalId: request.target }, true);
      this.showToast(this.i18n.t('project.sent'));
    }
  };

  protected readonly restoreScene = async (scene: WorkScene): Promise<void> => {
    const panel = this.projectPanel();
    const identity = this.projectIdentity();
    const workspace = this.state.activeWorkspace();
    if (!panel || !identity || !workspace) throw new Error('project.scopeChanged');
    const valid = () => this.projectPanel() === panel && this.projectIdentity() === identity;
    const { isScene, remapScene, sceneTerminal, scenePath } = await import('./project/work-scene');
    if (!valid() || !isScene(scene)) throw new Error('project.scopeChanged');
    const keys = new Map<string, string>();
    const prepared: ProjectPreviewSession[] = [];
    const moves: (() => void)[] = [];
    // Only saved in-project files may be reopened. Never reload URLs, start commands or recreate PTYs.
    try {
      for (const entry of scene.tabs) {
        if (!valid()) throw new Error('project.scopeChanged');
        if (entry.kind !== 'file') continue;
        const open = this.preview.workspaceTabs().find(p => !p.file()?.outsideProject &&
          scenePath(p.file()?.path ?? '', workspace.projectPath) === entry.path &&
          ![...keys.values()].includes(this.workbenchTabId('preview', p.id)));
        const tab = open ?? this.preview.prepareTab(workspace.id);
        if (!open) {
          await tab.openFile(workspace.id, entry.path, workspace.projectPath, entry.line, entry.column);
          if (!tab.file() || tab.file()?.outsideProject || tab.error()) {
            tab.dispose();
            continue;
          }
          prepared.push(tab);
        } else {
          moves.push(() => tab.location.set({ line: entry.line, column: entry.column }));
        }
        keys.set(entry.key, this.workbenchTabId('preview', tab.id));
      }
      if (!valid()) throw new Error('project.scopeChanged');
      const tools = [...this.openedWorkspaceTools()];
      for (const entry of scene.tabs) {
        if (entry.kind === 'tool') {
          if (!tools.some(t => t.workspaceId === workspace.id && t.tool === entry.tool)) {
            tools.push({ workspaceId: workspace.id, tool: entry.tool });
          }
          keys.set(entry.key, this.workbenchTabId(entry.tool, entry.tool));
        } else if (entry.kind === 'terminal') {
          const term = sceneTerminal(entry, this.state.activeWorkspace()!.terminals);
          if (term) keys.set(entry.key, this.workbenchTabId('terminal', term.id));
        }
      }
      if (!keys.size) throw new Error('project.noSurvivors');
      const layout = remapScene(scene, keys);
      if (prepared.length) this.preview.tabs.update(tabs => [...tabs, ...prepared]);
      prepared.length = 0;
      moves.forEach(move => move());
      if (tools.length !== this.openedWorkspaceTools().length) this.setOpenWorkspaceTools(tools);
      const tab = this.tabByKey().get(layout.focus);
      if (tab) this.activateWorkbenchTab(tab);
      const source = this.dockSource();
      this.dock.layout.set(reconcile({ ...source, selected: layout.focus }, layout));
      this.dock.zoom.set(!!scene.zoom);
      this.projectPanel.set(null);
      this.requestTerminalRefit();
      if (tab?.view === 'terminal') this.focusSelectedTerminal();
      this.showToast(this.i18n.t('project.restored', { count: keys.size, skipped: scene.tabs.length - keys.size }),
        keys.size === scene.tabs.length ? 'success' : 'attention');
    } finally {
      prepared.forEach(tab => tab.dispose());
    }
  };

  protected openHandoffCenter(): void {
    const records = this.activeHandoffRecords();
    if (!records.some((record) => record.id === this.handoffPreview()?.id)) {
      this.handoffPreview.set(null);
      if (records[0]) void this.selectHandoffRecord(records[0]);
    }
    this.handoffOpen.set(true);
  }

  protected async generateHandoff(request: HandoffGenerateRequest): Promise<void> {
    if (this.handoffs.busy() || this.packageProgress()) return;
    const workspace = this.state.activeWorkspace();
    const sourceTerminalId = this.handoffSourceTerminalId() ?? undefined;
    if (!workspace || !sourceTerminalId) {
      this.showToast(this.i18n.t('handoff.noAgent'), 'attention');
      return;
    }
    try {
      this.packageProgress.set({ stage: 'generate', startedAt: Date.now() });
      const handoff = await this.handoffs.generate(
        workspace,
        request.scope,
        sourceTerminalId,
        request.tokenBudget,
        this.activePromptAssets(),
        this.agents.sessions(),
      );
      this.handoffPreview.set(handoff);
      this.showToast(this.i18n.t('handoff.generated'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.packageProgress.set(null);
    }
  }

  protected async selectHandoffRecord(record: HandoffRecord): Promise<void> {
    try {
      this.handoffPreview.set(await this.handoffs.packageFromRecord(record));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async deleteHandoffRecord(record: HandoffRecord): Promise<void> {
    try {
      await this.handoffs.delete(record.id);
      if (this.handoffPreview()?.id === record.id) {
        this.handoffPreview.set(null);
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async importHandoff(): Promise<void> {
    try {
      const handoff = await this.handoffs.importPackage(this.state.activeWorkspace()?.id);
      if (handoff) {
        this.handoffPreview.set(handoff);
        this.showToast(this.i18n.t('handoff.imported'));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async exportHandoff(event: {
    handoff: HandoffPackage;
    format: 'md' | 'json';
  }): Promise<void> {
    try {
      if (await this.handoffs.exportPackage(event.handoff, event.format)) {
        this.showToast(this.i18n.t('handoff.exported'));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  private async persistHandoff(handoff: HandoffPackage): Promise<HandoffPackage> {
    const saved = await this.handoffs.updatePackage(handoff);
    if (this.handoffPreview()?.id === saved.id) this.handoffPreview.set(saved);
    return saved;
  }

  protected async saveHandoffChanges(handoff: HandoffPackage): Promise<void> {
    if (this.handoffs.busy() || this.packageProgress()) return;
    try {
      this.packageProgress.set({ stage: 'save', startedAt: Date.now() });
      await this.persistHandoff(handoff);
      this.showToast(this.i18n.t('handoff.saved'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.packageProgress.set(null);
    }
  }

  protected async sendHandoff(request: HandoffSendRequest): Promise<void> {
    if (this.handoffs.busy() || this.packageProgress()) return;
    const workspace = this.state.activeWorkspace();
    if (!workspace) {
      this.showToast(this.i18n.t('handoff.targetMissing'), 'attention');
      return;
    }

    if (request.mode === 'new-agent') {
      await this.launchHandoffInNewAgent(workspace, request.agentType, request.handoff);
      return;
    }

    const terminal = workspace.terminals.find((candidate) => candidate.id === request.terminalId);
    if (
      !terminal ||
      terminal.agentType === 'shell' ||
      terminal.id === request.handoff.sourceTerminalId
    ) {
      this.showToast(this.i18n.t('handoff.targetMissing'), 'attention');
      return;
    }
    const startedAt = Date.now();
    try {
      this.packageProgress.set({ stage: 'save', startedAt });
      const saved = await this.persistHandoff(request.handoff);
      const { continuationPrompt } = await import('./core/models/handoff');
      const prompt = generatedAgentPrompt(terminal.agentType, continuationPrompt(saved));
      this.rememberPromptDraft(workspace, terminal, prompt);
      this.packageProgress.set({ stage: 'sending', startedAt });
      await this.deliverTerminalPrompt(terminal.id, prompt, true);
      this.promptAssets.captureInput(workspace, terminal, '\r');
      this.selectTerminal(terminal.id);
      this.handoffOpen.set(false);
      this.showToast(this.i18n.t('handoff.sent', { name: terminal.name }));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.packageProgress.set(null);
    }
  }

  private async launchHandoffInNewAgent(
    workspace: Workspace,
    agentType: NativeAgentType,
    handoff: HandoffPackage,
  ): Promise<void> {
    const startedAt = Date.now();
    const agentLabel = AGENT_LABELS[agentType] ?? agentType;
    try {
      this.packageProgress.set({ stage: 'save', startedAt });
      const saved = await this.persistHandoff(handoff);
      this.packageProgress.set({ stage: 'context', startedAt });
      const { handoffToMarkdown } = await import('./core/models/handoff');
      const markdown = handoffToMarkdown(saved, false);
      const doc = await this.agents.prepareManualHandoffDocument({
        title: saved.title,
        targetAgentType: agentType,
        markdown,
        language: this.i18n.activeLanguage(),
      });

      this.packageProgress.set({ stage: 'launch', startedAt, target: agentLabel });
      const terminalId = createId();
      const source = workspace.terminals.find((terminal) => terminal.id === saved.sourceTerminalId);
      const workingDirectory = source?.workingDirectory || workspace.projectPath;
      const accountProfileId = isAccountAgentType(agentType)
        ? this.agents.accountProfiles().find((p) => p.agentType === agentType && p.isDefault)?.id
        : undefined;
      const defaultProfile =
        agentType === 'claude' || agentType === 'codex'
          ? this.agents
              .modelProfiles()
              .find((p) => (agentType === 'claude' ? p.claudeEnabled : p.codexEnabled) && p.isDefault)
          : undefined;
      const approvalLevel = this.approvalSettings.defaultLevel();
      const launch =
        agentType === 'claude'
          ? await this.agents.prepareLaunch({
              terminalId,
              workspaceId: workspace.id,
              profileId: defaultProfile?.id,
              accountProfileId,
              approvalLevel,
              initialPrompt: doc.prompt,
            })
          : agentType === 'codex'
            ? await this.agents.prepareCodexLaunch({
                terminalId,
                workspaceId: workspace.id,
                profileId: defaultProfile?.id,
                accountProfileId,
                approvalLevel,
                initialPrompt: doc.prompt,
              })
            : agentType === 'opencode'
              ? await this.agents.prepareOpenCodeLaunch({
                  terminalId,
                  workspaceId: workspace.id,
                  accountProfileId,
                  approvalLevel,
                  initialPrompt: doc.prompt,
                })
              : agentType === 'antigravity'
                ? await this.agents.prepareAntigravityLaunch({
                    terminalId,
                    workspaceId: workspace.id,
                    workingDirectory,
                    approvalLevel,
                    initialPrompt: doc.prompt,
                  })
                : agentType === 'pi'
                  ? await this.agents.preparePiLaunch({
                      terminalId,
                      workspaceId: workspace.id,
                      accountProfileId,
                      approvalLevel,
                    })
                  : agentType === 'amp'
                    ? await this.agents.prepareAmpLaunch({ terminalId, workspaceId: workspace.id, approvalLevel })
                    : agentType === 'kimi'
                      ? await this.agents.prepareKimiLaunch({
                          terminalId,
                          workspaceId: workspace.id,
                          accountProfileId,
                          approvalLevel,
                        })
                      : await this.agents.prepareGrokLaunch({
                          terminalId,
                          workspaceId: workspace.id,
                          accountProfileId,
                          approvalLevel,
                        });

      const modelLabel =
        (defaultProfile
          ? profileModel(defaultProfile, agentType === 'claude' ? 'claude' : 'codex')
          : undefined) ||
        (agentType === 'claude'
          ? 'Claude Sonnet'
          : defaultModelLabel(agentType, (key) => this.i18n.t(key)));

      const terminal = this.state.createTerminal({
        id: terminalId,
        agentType,
        name: `${agentLabel} · Handoff`,
        command: launch.baseCommand ?? launch.command,
        model: modelLabel,
        workingDirectory,
        profileId: defaultProfile?.id,
        accountProfileId,
        approvalLevel,
      }, workspace.id);
      if (!terminal) throw new Error(this.i18n.t('handoff.targetMissing'));
      this.wireHandoffAfterLaunch(terminal.id, agentType, doc.prompt, launch, {
        sourceLabel: 'Termexo',
        targetLabel: agentLabel,
        startedAt,
      });
      this.revealCreatedTerminal(terminal.id);
      this.handoffOpen.set(false);
      if (!this.agentStartup.handoffProgress(terminal.id)) {
        this.showToast(this.i18n.t('handoff.launched', { agent: agentLabel }));
      }
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.packageProgress.set(null);
    }
  }

  protected endTabDrag(): void {
    this.draggedTerminalId.set(null);
  }

  protected async openProjectDirectory(path: string): Promise<void> {
    try {
      await this.terminalGateway.openDirectory(path);
    } catch (error) {
      this.reportFailure(
        this.i18n.t('terminal.openFailed', { target: path, error: String(error) }),
      );
    }
  }

  /** Everything a tab cannot show at its width: where it runs, and what it responds to. */
  protected terminalTabTitle(terminal: TerminalSession): string {
    const action = this.isTerminalVisible(terminal.id)
      ? this.i18n.t('terminal.activate')
      : this.i18n.t('terminal.showInLayout');
    return [
      `${terminal.name} · ${this.terminalStatusLabel(terminal)}`,
      ...(terminal.model ? [terminal.model] : []),
      terminal.workingDirectory,
      `${action} · ${this.i18n.t('terminal.tabHint')}`,
      this.i18n.t('dock.tabHint'),
    ].join('\n');
  }

  protected terminalTabPinned(terminalId: string): boolean {
    return this.dock.layout().pins.includes(this.workbenchTabId('terminal', terminalId));
  }

  protected toggleTerminalTabPin(terminalId: string): void {
    this.dock.pin(this.workbenchTabId('terminal', terminalId));
  }

  protected setTerminalMenu(terminalId: string, open: boolean): void {
    if (open && this.isTerminalVisible(terminalId)) this.terminalMenuId.set(terminalId);
    else if (this.terminalMenuId() === terminalId) this.terminalMenuId.set(null);
  }

  protected renameTerminalFromTab(terminalId: string): void {
    this.selectTerminal(terminalId);
    this.renamingTerminalId.set(terminalId);
  }

  protected finishTabRename(terminalId: string, value?: string, refocus = false): void {
    if (this.renamingTerminalId() !== terminalId) return;
    this.renamingTerminalId.set(null);
    if (value !== undefined) this.state.renameTerminal(terminalId, value);
    if (refocus) {
      afterNextRender(() => {
        document.getElementById(this.workbenchTabId('terminal', terminalId))?.focus({ preventScroll: true });
      }, { injector: this.injector });
    }
  }

  protected isTerminalVisible(terminalId: string): boolean {
    return this.visibleTerminalIds().includes(terminalId);
  }

  protected workbenchTabId(view: WorkspaceView, id: string): string {
    if (view === 'terminal') return 'terminal-tab-' + id;
    if (view === 'preview') return 'content-preview-tab-' + id;
    return 'workspace-tool-tab-' + id;
  }

  protected terminalTabTooltip(tab: Extract<WorkbenchTab, { view: 'terminal' }>): string {
    const { name, branch, workingDirectory } = tab.terminal;
    return [tab.workspaceName, name, branch, workingDirectory].filter(Boolean).join(' · ');
  }

  protected selectOverflowTab(tab: WorkbenchTab): void {
    if (tab.view === 'terminal') {
      const owner = this.state.workspaces().find(workspace => workspace.id === tab.workspaceId);
      if (!owner?.terminals.some(item => item.id === tab.id)) return;
      this.closeTabRecents(false);
      if (tab.workspaceId === this.workspaceTabScope()) this.selectTerminalTab(tab.id);
      else this.selectSidebarTerminal({ workspaceId: tab.workspaceId, terminalId: tab.id });
      return;
    }
    this.closeTabRecents(false);
    this.activateWorkbenchTab(tab);
    if (tab.view === 'preview') {
      window.requestAnimationFrame(() => {
        document.getElementById(this.workbenchTabId(tab.view, tab.id))?.focus({ preventScroll: true });
      });
    }
  }

  protected handleTabSearchKey(event: KeyboardEvent): void {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    const items = this.tabPickerItems();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeTabRecents();
      return;
    }
    if (event.key === 'ArrowDown') {
      if (items.length) {
        event.preventDefault();
        this.stepRecentsFocus(1);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (items.length) {
        event.preventDefault();
        this.stepRecentsFocus(-1);
      }
      return;
    }
    if (event.key !== 'Enter') return;
    const chosen = items[this.recentsFocusIndex()] ?? items[0];
    if (!chosen) return;
    event.preventDefault();
    this.selectOverflowTab(chosen);
  }

  protected closeTabRecents(restoreFocus = true): void {
    this.stopTabRecentsHover();
    if (!this.tabMenuOpen()) return;
    this.endRecentsDrag();
    this.recentsPeekMode.set(null);
    this.tabMenuOpen.set(false);
    this.recentsHoverOnly = false;
    const previousFocus = this.recentsReturnFocus;
    this.recentsReturnFocus = undefined;
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        if (this.tabMenuOpen()) return;
        const trigger = (previousFocus?.isConnected ? previousFocus : null) ??
          this.tabMenuTrigger()?.nativeElement;
        trigger?.focus({ preventScroll: true });
      });
    }
  }

  protected toggleTabRecents(): void {
    if (this.tabMenuOpen()) {
      if (this.recentsHoverOnly) {
        this.lockTabRecentsOpen();
        this.focusTabRecents();
      } else {
        this.closeTabRecents();
      }
      return;
    }
    this.openTabRecents(false);
  }

  private openTabRecents(hoverOnly: boolean): void {
    const trigger = this.tabMenuTrigger()?.nativeElement;
    if (!trigger || this.tabMenuOpen()) return;
    this.stopTabRecentsHover();
    this.positionTabRecents(trigger);
    const focused = document.activeElement;
    this.recentsReturnFocus = focused instanceof HTMLElement && focused !== document.body ? focused : trigger;
    this.recentsHoverOnly = hoverOnly;
    this.recentsPeekMode.set(null);
    this.recentsSnapshot.set(null);
    this.recentsPreviewDirection.set(0);
    this.tabMenuOpen.set(true);
    afterNextRender(() => {
      if (!this.tabMenuOpen()) return;
      this.scrollRecentsRow(this.recentsFocusIndex(), false);
      if (!this.recentsHoverOnly) this.focusTabRecents();
    }, { injector: this.injector });
  }

  private positionTabRecents(trigger: HTMLElement): void {
    const header = trigger.closest('.terminal-tabs')?.getBoundingClientRect();
    if (!header) return;
    const anchor = trigger.getBoundingClientRect();
    const menuWidth = Math.min(390, Math.max(0, header.width - 8));
    const maxInset = Math.max(4, header.width - menuWidth - 4);
    this.recentsInset.set(Math.max(4, Math.min(header.right - anchor.right, maxInset)));
  }

  protected toggleTabSwitcherStyle(): void {
    const next: TabSwitcherStyle = this.tabSwitcherStyle() === 'stack' ? 'split' : 'stack';
    this.tabSwitcherStyle.set(next);
    try {
      localStorage.setItem(TAB_SWITCHER_STYLE_STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
    const trigger = this.tabMenuTrigger()?.nativeElement;
    if (next === 'stack' && trigger) {
      this.positionTabRecents(trigger);
    }
    afterNextRender(() => {
      if (!this.tabMenuOpen()) return;
      this.scrollRecentsRow(this.recentsFocusIndex(), false);
      if (!this.recentsHoverOnly) this.focusTabRecents();
    }, { injector: this.injector });
  }

  private setRecentsFocus(index: number, mode?: 'pointer' | 'keyboard'): void {
    const prev = this.recentsFocusIndex();
    if (prev !== index) {
      this.recentsPreviewDirection.set(index > prev ? 1 : -1);
      this.recentsFocusIndex.set(index);
    }
    if (mode) {
      this.recentsPeekMode.set(mode);
    }
  }

  protected terminalScreenSnapshot(terminalId: string): TerminalScreenSnapshot | null {
    if (this.tabScope() !== 'current') {
      const snapshot = this.recentsSnapshot();
      return snapshot?.id === terminalId ? snapshot.screen : null;
    }
    return this.recentsSnapshots()[terminalId] ?? null;
  }

  private focusTabRecents(): void {
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const target = this.phoneLayout() || touch ? this.recentsDialog() : this.tabSearchInput();
    target?.nativeElement.focus({ preventScroll: true });
  }

  protected hoverTabRecents(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' || this.remoteConnection.readOnly() || this.filesFloating()) return;
    this.stopTabRecentsHover();
    if (this.tabMenuOpen()) return;
    this.recentsHoverTimer = window.setTimeout(() => this.openTabRecents(true), 120);
  }

  protected leaveTabRecents(event: PointerEvent): void {
    if (event.pointerType !== 'mouse') return;
    this.stopTabRecentsHover();
    if (this.tabMenuOpen() && this.recentsHoverOnly) {
      this.recentsHoverTimer = window.setTimeout(() => this.closeTabRecents(false), 220);
    }
  }

  protected stopTabRecentsHover(): void {
    window.clearTimeout(this.recentsHoverTimer);
    this.recentsHoverTimer = undefined;
  }

  protected lockTabRecentsOpen(): void {
    this.stopTabRecentsHover();
    this.recentsHoverOnly = false;
  }

  @HostListener('window:click', ['$event'])
  protected dismissRecentsOnOutsideClick(event: MouseEvent): void {
    if (!this.tabMenuOpen() || this.pendingTerminalClose()) return;
    const target = event.target;
    if (target instanceof Element &&
        !target.closest('.recents-stage, .tab-overflow-trigger, app-terminal-close-confirm')) {
      this.closeTabRecents(false);
    }
  }

  protected clearRecentsSearch(): void {
    this.searchRecents('');
    this.tabSearchInput()?.nativeElement.focus({ preventScroll: true });
  }

  protected keepRecentsFocus(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const dialog = this.recentsDialog()?.nativeElement;
    if (!dialog) return;
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('input, button:not(:disabled)'));
    const first = controls[0];
    const last = controls.at(-1);
    const active = document.activeElement;
    if (active !== dialog && active !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  protected stepRecentsFocus(delta: number, focusRow = false): void {
    const count = this.tabPickerItems().length;
    if (!count) return;
    const next = (this.recentsFocusIndex() + delta + count) % count;
    this.recentsPreviewDirection.set(delta > 0 ? 1 : -1);
    this.recentsPeekMode.set('keyboard');
    this.recentsFocusIndex.set(next);
    this.scrollRecentsRow(next, focusRow, true);
  }

  protected chooseTabScope(scope: TabScope): void {
    this.endRecentsDrag();
    this.chosenTabScope.set(scope);
    this.recentsPreviewDirection.set(0);
    this.recentsPeekMode.set('keyboard');
    afterNextRender(() => {
      if (!this.tabMenuOpen()) return;
      this.scrollRecentsRow(this.recentsFocusIndex(), false);
      this.focusTabRecents();
    }, { injector: this.injector });
  }

  protected searchRecents(value: string): void {
    this.endRecentsDrag();
    this.tabQuery.set(value);
    this.recentsPreviewDirection.set(0);
    this.recentsPeekMode.set(value.trim() ? 'keyboard' : null);
    const scroller = this.recentsScrollArea();
    if (scroller) scroller.scrollTop = 0;
  }

  protected previewRecentsRow(event: PointerEvent, index: number): void {
    if (event.pointerType !== 'mouse' || this.draggedTerminalId() || this.recentsDrag) return;
    if (this.recentsFocusIndex() === index && this.recentsPeekMode() === 'pointer') return;
    this.setRecentsFocus(index, 'pointer');
  }

  protected focusRecentsRow(event: FocusEvent, index: number): void {
    if (this.recentsDrag || this.draggedTerminalId()) return;
    const mode = event.target instanceof HTMLElement && event.target.matches(':focus-visible')
      ? 'keyboard'
      : undefined;
    this.setRecentsFocus(index, mode);
  }

  protected leaveRecentsRows(event: PointerEvent): void {
    if (this.tabSwitcherStyle() === 'stack' && event.pointerType === 'mouse' && this.recentsPeekMode() === 'pointer') {
      this.recentsPeekMode.set(null);
    }
  }

  private recentsScrollArea(): HTMLElement | undefined {
    const deck = this.recentsDeck()?.nativeElement;
    // With very little height the toolbar and rows scroll together in the enclosing panel.
    if (!deck || getComputedStyle(deck).overflowY !== 'visible') return deck;
    return deck.closest<HTMLElement>('.recents-rail, .recents-dialog') ?? deck;
  }

  private scrollRecentsRow(index: number, focusRow: boolean, smooth = false): void {
    window.requestAnimationFrame(() => {
      if (!this.tabMenuOpen() || this.recentsFocusIndex() !== index) return;
      const deck = this.recentsScrollArea();
      const row = deck?.querySelectorAll<HTMLElement>('.recents-row')[index];
      if (!deck || !row) return;
      if (focusRow) row.querySelector<HTMLButtonElement>('.recents-row-select')?.focus({ preventScroll: true });
      // Held arrows can outrun a smooth scroll. Catch up immediately on long jumps and wraps.
      const bounds = deck.getBoundingClientRect();
      const target = row.getBoundingClientRect();
      const nearby = Math.max(bounds.top - target.top, target.bottom - bounds.bottom) <= target.height * 1.5;
      row.scrollIntoView({
        block: 'nearest',
        behavior: smooth && nearby && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
      });
    });
  }

  protected startRecentsDrag(event: PointerEvent, terminalId: string): void {
    if (event.button !== 0 || !event.isPrimary || this.recentsDrag) return;
    const handle = event.currentTarget as HTMLElement;
    const row = handle.closest<HTMLElement>('.recents-row');
    const deck = this.recentsScrollArea();
    if (!row || !deck) return;
    handle.setPointerCapture(event.pointerId);
    this.recentsDrag = {
      pointerId: event.pointerId,
      terminalId,
      row,
      startY: event.clientY,
      startScroll: deck.scrollTop,
      x: event.clientX,
      y: event.clientY,
    };
  }

  protected moveRecentsDrag(event: PointerEvent): void {
    const drag = this.recentsDrag;
    if (drag?.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!this.draggedTerminalId() && Math.abs(drag.y - drag.startY) < 4) return;
    this.draggedTerminalId.set(drag.terminalId);
    if (this.recentsDragFrame === undefined) {
      this.recentsDragFrame = window.requestAnimationFrame(() => this.paintRecentsDrag());
    }
  }

  private updateRecentsDropTarget(): void {
    const drag = this.recentsDrag;
    const deck = this.recentsDeck()?.nativeElement;
    const row = drag && document.elementFromPoint(drag.x, drag.y)
      ?.closest<HTMLElement>('[data-recents-terminal]');
    const id = row?.dataset['recentsTerminal'];
    if (!drag || !row || !id || id === drag.terminalId || !deck?.contains(row)) {
      this.recentsDropTarget.set(null);
      return;
    }
    const bounds = row.getBoundingClientRect();
    const after = drag.y >= bounds.top + bounds.height / 2;
    const current = this.recentsDropTarget();
    if (current?.id !== id || current.after !== after) this.recentsDropTarget.set({ id, after });
  }

  private paintRecentsDrag(): void {
    this.recentsDragFrame = undefined;
    const drag = this.recentsDrag;
    const deck = this.recentsScrollArea();
    if (!drag || !deck?.isConnected) return;
    const { left, right, top, bottom } = deck.getBoundingClientRect();
    const before = deck.scrollTop;
    if (drag.x >= left && drag.x <= right && drag.y >= top && drag.y <= bottom) {
      const delta = Math.max(0, drag.y - (bottom - TAB_DRAG_EDGE_PX)) -
        Math.max(0, top + TAB_DRAG_EDGE_PX - drag.y);
      deck.scrollTop += delta / 3;
    }
    this.updateRecentsDropTarget();
    const offset = Math.min(bottom, Math.max(top, drag.y)) - drag.startY + deck.scrollTop - drag.startScroll;
    drag.row.style.translate = `0 ${offset}px`;
    if (deck.scrollTop !== before) {
      this.recentsDragFrame = window.requestAnimationFrame(() => this.paintRecentsDrag());
    }
  }

  protected finishRecentsDrag(event: PointerEvent, commit: boolean): void {
    const drag = this.recentsDrag;
    if (drag?.pointerId !== event.pointerId) return;
    if (commit && this.draggedTerminalId()) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      this.updateRecentsDropTarget();
      const target = this.recentsDropTarget();
      this.animateRecentsReorder(() => {
        if (target) this.dock.drop({
          from: this.workbenchTabId('terminal', drag.terminalId),
          to: this.workbenchTabId('terminal', target.id), after: target.after,
        });
      });
    } else if (this.draggedTerminalId()) {
      this.animateRecentsReorder(() => {});
    }
    this.endRecentsDrag();
  }

  private endRecentsDrag(): void {
    if (!this.recentsDrag) return;
    this.recentsDrag.row.style.translate = '';
    this.recentsDrag = undefined;
    if (this.recentsDragFrame !== undefined) {
      window.cancelAnimationFrame(this.recentsDragFrame);
      this.recentsDragFrame = undefined;
    }
    this.recentsDropTarget.set(null);
    this.endTabDrag();
  }

  protected moveRecentsTerminal(event: Event, terminalId: string, direction: -1 | 1): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.animateRecentsReorder(() => this.dock.shift(this.workbenchTabId('terminal', terminalId), direction))) return;
    const index = this.tabPickerItems().findIndex((tab) => tab.view === 'terminal' && tab.id === terminalId);
    if (index < 0) return;
    this.recentsFocusIndex.set(index);
    this.scrollRecentsRow(index, false);
    const control = event.target;
    if (control instanceof HTMLElement) {
      window.requestAnimationFrame(() => control.focus({ preventScroll: true }));
    }
  }

  private animateRecentsReorder<T>(change: () => T): T {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return change();
    }

    const rows = this.recentsDeck()?.nativeElement.querySelectorAll<HTMLElement>('[data-recents-terminal]');
    const positions = Array.from(rows ?? [], (row) => ({ row, top: row.getBoundingClientRect().top }));
    const result = change();
    afterNextRender(() => {
      const offsets = positions.flatMap(({ row, top }) => {
        if (!row.isConnected) return [];
        row.getAnimations().forEach((animation) => animation.cancel());
        const offset = top - row.getBoundingClientRect().top;
        return Math.abs(offset) > 0.5 ? [{ row, offset }] : [];
      });
      for (const { row, offset } of offsets) {
        row.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], {
          duration: 210,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        });
      }
    }, { injector: this.injector });
    return result;
  }

  protected shortPath(path: string | undefined): string {
    if (!path) return '';
    const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
    return parts.slice(-2).join('/') || path;
  }

  protected cycleWorkbenchTabOnWheel(event: WheelEvent): void {
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!delta) return;
    const tabs = this.orderedTabs();
    if (tabs.length < 2) return;
    event.preventDefault();
    const active = this.dock.keys().indexOf(this.dock.layout().focus);
    const current = active >= 0 ? active : 0;
    const next = (current + (delta > 0 ? 1 : -1) + tabs.length) % tabs.length;
    this.selectOverflowTab(tabs[next]);
  }

  protected handleDockAction({ key, action, event }: TabAction): void {
    const tab = this.tabByKey().get(key);
    if (!tab) return;
    this.closeTabRecents(false);
    switch (action) {
      case 'select':
        if (tab.view === 'terminal') this.selectTerminalTab(tab.id);
        else this.activateWorkbenchTab(tab);
        break;
      case 'rename':
        if (tab.view === 'terminal') this.renameTerminalFromTab(tab.id);
        break;
      case 'pin': this.dock.pin(key); break;
      case 'close':
        if (tab.view === 'terminal') this.requestCloseView(tab.id, event);
        else if (tab.view === 'preview') this.preview.close(tab.id);
        else this.closeWorkspaceTool(tab.view);
        break;
      case 'terminate':
        if (tab.view === 'terminal') this.requestCloseTerminal(tab.id, event);
        break;
      case 'merge':
        this.activateWorkbenchTab(tab);
        this.changeLayout('single');
        break;
      case 'maximize':
        this.activateWorkbenchTab(tab);
        if (this.dock.zoom() || this.dock.split()) this.dock.zoom.update(value => !value);
        else if (tab.view === 'terminal') this.toggleTerminalFocus(tab.id);
        this.requestTerminalRefit();
        break;
      case 'previous': case 'next':
        this.dock.shift(key, action === 'previous' ? -1 : 1);
        break;
      case 'popout': this.popoutTab(key); break;
    }
  }

  protected moveDockTab(event: TabDrop): void {
    const tab = this.tabByKey().get(event.from);
    if (!tab || !this.tabByKey().has(event.to)) return;
    this.dock.drop(event);
    if (event.side || event.join) {
      this.activateWorkbenchTab(tab);
      this.requestTerminalRefit();
    }
  }

  protected focusContent(view: WorkspaceTool | 'preview', id: string): void {
    const key = this.workbenchTabId(view, id);
    if (!this.dock.insets().has(key) || this.dock.layout().focus === key) return;
    if (view === 'preview') this.preview.activeTabId.set(id);
    this.workspaceView.set(view);
    this.dock.focus(key);
  }

  /** A remote tab belongs to this browser. Ending the PTY is a separate, confirmed command. */
  protected requestCloseView(terminalId: string, event?: MouseEvent): void {
    if (!this.remoteMode) {
      this.requestCloseTerminal(terminalId, event);
      return;
    }
    const key = this.workbenchTabId('terminal', terminalId);
    if (!this.dock.keys().includes(key)) return;
    const selected = this.dock.layout().focus === key;
    this.dock.hide(key);
    if (selected) {
      const next = this.tabByKey().get(this.dock.layout().focus);
      if (next) this.activateWorkbenchTab(next);
      else this.terminalFocusMode.set(false);
    }
    this.showToast(this.i18n.t('dock.hidden'));
  }

  protected reopenTerminals(): void {
    const hidden = this.dock.layout().hidden;
    if (!hidden.length) return;
    for (const key of hidden) this.dock.focus(key);
    const first = this.tabByKey().get(hidden[0]);
    if (first) this.activateWorkbenchTab(first);
  }

  protected async popoutTab(key: string): Promise<void> {
    const tab = this.tabByKey().get(key);
    if (!tab || this.paneWindow || this.remoteConnection.readOnly()) return;
    const workspaceId = this.workspaceTabScope();
    const target: PaneTarget = tab.view === 'terminal'
      ? { kind: 'terminal', workspaceId, terminalId: tab.id }
      : tab.view === 'preview'
        ? { kind: 'preview', workspaceId, url: tab.preview.url(),
            path: tab.preview.file()?.path || tab.preview.failedPath(),
            directory: tab.preview.directory()?.path,
            outsideProject: (tab.preview.file() ?? tab.preview.directory())?.outsideProject,
            ...tab.preview.location() }
        : { kind: 'tool', workspaceId, tool: tab.view };
    try {
      await openPaneWindow(target, () => {
        if (workspaceId && workspaceId !== this.workspaceTabScope()) this.selectWorkspace(workspaceId);
        const original = this.tabByKey().get(key);
        if (original && workspaceId === this.workspaceTabScope()) this.activateWorkbenchTab(original);
      });
    } catch {
      this.showToast(this.i18n.t('dock.blocked'), 'attention');
    }
  }

  private activateWorkbenchTab(tab: WorkbenchTab): void {
    if (tab.view === 'terminal') this.selectTerminal(tab.id);
    else if (tab.view === 'preview') {
      this.preview.activate(tab.id);
      this.workspaceView.set('preview');
    }
    else this.selectWorkspaceTool(tab.view);
  }

  protected visibleTerminalLimit(): number {
    return this.showOnlyActiveTerminal() ? 1 : layoutCapacity(this.dock.layout());
  }

  protected toggleTerminalLayoutFill(terminalId: string): void {
    if (this.paneLayoutAction() === 'split') {
      this.changeLayout('columns');
      this.focusSelectedTerminal();
      return;
    }
    const shouldRestore = this.terminalFillsLayout() && this.activeTerminalId() === terminalId;
    this.selectTerminal(terminalId);
    this.terminalFillsLayout.set(!shouldRestore);
    this.requestTerminalRefit();
    this.focusSelectedTerminal();
  }

  protected toggleTerminalFocus(terminalId: string): void {
    if (this.terminalFocusMode()) {
      this.restoreTerminalFocusMode();
      return;
    }
    this.selectTerminal(terminalId);
    this.terminalFocusMode.set(true);
    this.requestTerminalRefit();
    this.focusSelectedTerminal();
  }

  private restoreTerminalFocusMode(): void {
    this.terminalFocusMode.set(false);
    this.requestTerminalRefit();
    this.focusSelectedTerminal();
  }

  protected async minimizeWindow(): Promise<void> {
    await this.runWindowControl(() => this.windowControls.minimize());
  }

  protected async toggleWindowMaximize(): Promise<void> {
    await this.runWindowControl(() => this.windowControls.toggleMaximize());
    this.requestTerminalRefit();
  }

  protected async closeWindow(): Promise<void> {
    await this.runWindowControl(() => this.windowControls.close());
  }

  /**
   * The window buttons replace the native title bar, so a failure would otherwise look like a
   * dead button — the toast is the only place the user can find out why nothing happened.
   */
  private async runWindowControl(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    }
  }

  protected toggleWorkspaceSidebar(): void {
    this.workspaceSidebarOpen.update((open) => {
      const next = !open;
      this.storePreference('termexo.workspaceSidebarOpen', next);
      return next;
    });
  }

  protected toggleInspector(): void {
    // The combined dock can be collapsed without changing the standalone inspector preference.
    if (this.rightDockAvailable()) {
      if (this.filesDockedRight() && this.rightTab() === 'status') this.collapseFilesDock();
      else {
        this.showFilesPanel();
        this.selectRightTab('status');
      }
      return;
    }
    if (this.tightSplit()) {
      if (this.inspectorOpen()) {
        this.revealTightInspector.update(value => !value);
        return;
      }
      this.revealTightInspector.set(true);
    }
    this.inspectorOpen.update((open) => {
      const next = !open;
      if (next && this.phoneLayout()) this.workspaceSidebarOpen.set(false);
      this.storePreference('termexo.inspectorOpen', next);
      return next;
    });
  }

  /**
   * Switches to the Git view and, when the inspector hands us a specific change, jumps the
   * diff to that file. A change-less click still flips the view without a selection.
   */
  protected openGitView(change: { path: string } | null | undefined | void): void {
    const workspace = this.state.activeWorkspace();
    if (!workspace) return;
    this.git.showSessionChanges(workspace.id, change?.path);
    this.openWorkspaceTool('git');
  }

  protected saveFilesWidth(reset = false): void {
    if (reset) this.preferredFilesWidth.set(0);
    this.storePreference(FILES_WIDTH_KEY, this.preferredFilesWidth());
  }

  protected saveRightDockWidth(reset = false): void {
    if (reset) this.inspectorWidth.set(INSPECTOR_DEFAULT_WIDTH);
    this.storePreference('termexo.inspectorWidth', this.inspectorWidth());
  }

  protected startSidebarResize(target: SidebarResizeTarget, event: PointerEvent): void {
    if (event.button !== 0 || this.terminalFocusMode()) {
      return;
    }
    event.preventDefault();
    this.resizeStartX = event.clientX;
    const handle = event.currentTarget as HTMLElement | null;
    this.resizeStartWidth = target === 'workspace'
      ? this.workspaceSidebarWidth()
      : this.inspectorWidth();
    handle?.setPointerCapture?.(event.pointerId);
    this.resizingSidebar.set(target);
  }

  @HostListener('window:pointermove', ['$event'])
  protected resizeSidebar(event: PointerEvent): void {
    const target = this.resizingSidebar();
    if (!target) {
      return;
    }
    const delta = event.clientX - this.resizeStartX;
    if (target === 'workspace') {
      this.workspaceSidebarWidth.set(
        Math.min(
          WORKSPACE_SIDEBAR_MAX_WIDTH,
          Math.max(WORKSPACE_SIDEBAR_MIN_WIDTH, this.resizeStartWidth + delta),
        ),
      );
    } else {
      this.inspectorWidth.set(
        Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, this.resizeStartWidth - delta)),
      );
    }
  }

  @HostListener('window:pointerup')
  @HostListener('window:pointercancel')
  protected stopSidebarResize(): void {
    const target = this.resizingSidebar();
    if (!target) {
      return;
    }
    this.storePreference(
      target === 'workspace' ? 'termexo.workspaceSidebarWidth' : 'termexo.inspectorWidth',
      target === 'workspace' ? this.workspaceSidebarWidth() : this.inspectorWidth(),
    );
    this.resizingSidebar.set(null);
  }

  @HostListener('window:resize')
  protected adaptLayoutToViewport(): void {
    const width = window.innerWidth;
    const widthChanged = width !== this.previousViewportWidth;
    if (
      this.previousViewportWidth >= INSPECTOR_AUTO_COLLAPSE_WIDTH &&
      width < INSPECTOR_AUTO_COLLAPSE_WIDTH
    ) {
      this.inspectorOpen.set(false);
    }
    if (
      this.previousViewportWidth >= WORKSPACE_SIDEBAR_AUTO_COLLAPSE_WIDTH &&
      width < WORKSPACE_SIDEBAR_AUTO_COLLAPSE_WIDTH
    ) {
      this.workspaceSidebarOpen.set(false);
    }
    const isPhone = width <= PHONE_LAYOUT_MAX_WIDTH;
    this.phoneLayout.set(isPhone);
    this.previousViewportWidth = width;
    // Mobile browser address bars and soft keyboards fire window:resize on height-only changes.
    // Skip global refit churn while ResizeObserver handles local mobile scroll anchoring.
    if (!isPhone || widthChanged) {
      this.requestTerminalRefit();
    }
  }

  private requestTerminalRefit(): void {
    this.layoutRevision.update((revision) => revision + 1);
  }

  protected isWorkspaceToolOpen(tool: WorkspaceTool): boolean {
    return this.workspaceTools().some((tab) => tab.tool === tool);
  }

  protected toggleWorkspaceTool(tool: WorkspaceTool): void {
    this.agentMenuOpen.set(false);
    if (this.isWorkspaceToolOpen(tool)) {
      this.closeWorkspaceTool(tool);
    } else {
      this.openWorkspaceTool(tool);
    }
  }

  protected openWorkspaceTool(tool: WorkspaceTool): void {
    const workspaceId = this.workspaceTabScope();
    if (workspaceId === null && tool !== 'sessions') return;
    if (!this.isWorkspaceToolOpen(tool)) {
      this.setOpenWorkspaceTools([...this.openedWorkspaceTools(), { workspaceId, tool }]);
    }
    this.selectWorkspaceTool(tool);
  }

  private setOpenWorkspaceTools(tabs: OpenWorkspaceTool[]): void {
    this.openedWorkspaceTools.set(tabs);
    if (this.paneWindow) return;
    this.storePreference(workbenchStorageKey(WORKSPACE_TOOL_TABS_STORAGE_KEY), JSON.stringify(tabs));
  }

  protected selectWorkspaceTool(tool: WorkspaceTool): void {
    this.workspaceView.set(tool);
    if (tool === 'sessions' && !this.phoneLayout()) {
      // On first open the deferred component focuses its search field once it has rendered.
      this.sessionCenter()?.focusSearch();
      return;
    }
    window.requestAnimationFrame(() => {
      if (this.workspaceView() !== tool) return;
      document.getElementById(this.workbenchTabId(tool, tool))?.focus({ preventScroll: true });
    });
  }

  protected closeWorkspaceTool(tool: WorkspaceTool): void {
    const tabs = this.workspaceTools();
    const index = tabs.findIndex((tab) => tab.tool === tool);
    if (index < 0) return;
    const closed = tabs[index];
    this.setOpenWorkspaceTools(this.openedWorkspaceTools().filter((tab) => tab !== closed));
    if (tool === 'common-actions') this.returnToCommonActionReview.set(null);
    if (this.workspaceView() !== tool) return;

    const previous = tabs[index - 1];
    const preview = this.preview.workspaceTabs().at(-1);
    const terminal = this.state.activeTerminal();
    if (previous) this.selectWorkspaceTool(previous.tool);
    else if (preview) this.preview.activate(preview.id);
    else if (terminal && this.dock.keys().includes(this.workbenchTabId('terminal', terminal.id))) {
      this.selectTerminal(terminal.id);
    }
    else if (tabs[index + 1]) this.selectWorkspaceTool(tabs[index + 1].tool);
    else this.workspaceView.set('terminal');
  }

  /**
   * The single entry point for window-level keys.
   *
   * Bound to the window because the focused terminal is where these keys land; the panel declines
   * the tab shortcuts so they arrive here instead of being written to the PTY. Angular runs one
   * handler per host event, so a second `window:keydown` binding on this component would never
   * fire — every window shortcut has to be dispatched from here.
   */
  @HostListener('window:keydown', ['$event'])
  protected handleWindowKeydown(event: KeyboardEvent): void {
    if (this.remoteConnection.readOnly()) return;
    if (this.tabMenuOpen() && !this.recentsHoverOnly) {
      if (event.isComposing || this.pendingTerminalClose()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this.draggedTerminalId()) {
          this.animateRecentsReorder(() => this.endRecentsDrag());
        } else {
          this.closeTabRecents();
        }
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (this.tabScopesVisible() && event.altKey && !event.metaKey && !event.shiftKey && !event.ctrlKey) {
        const scope = this.tabScopes.find((_, index) => event.code === 'Digit' + (index + 1));
        if (scope) {
          event.preventDefault();
          if (!event.repeat) this.chooseTabScope(scope);
          return;
        }
      }
      const highlighted = this.recentsPreviewTab();
      const terminalId = target?.closest<HTMLElement>('[data-recents-terminal]')?.dataset['recentsTerminal'] ??
        (highlighted?.view === 'terminal' ? highlighted.id : undefined);
      if (terminalId && this.tabScope() === 'current' && !event.metaKey && !event.shiftKey) {
        if (event.altKey && !event.ctrlKey && event.key.toLowerCase() === 'p') {
          event.preventDefault();
          if (!event.repeat) this.toggleTerminalTabPin(terminalId);
          return;
        }
        if (event.ctrlKey && !event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          this.moveRecentsTerminal(event, terminalId, event.key === 'ArrowUp' ? -1 : 1);
          return;
        }
      }
      if (!(target instanceof HTMLInputElement)) {
        const rowFocused = target?.classList.contains('recents-row-select') ?? false;
        const navigate = rowFocused || !target?.closest('button');
        if (navigate && (event.key === 'ArrowRight' || event.key === 'ArrowDown')) {
          event.preventDefault();
          this.stepRecentsFocus(1, rowFocused);
          return;
        }
        if (navigate && (event.key === 'ArrowLeft' || event.key === 'ArrowUp')) {
          event.preventDefault();
          this.stepRecentsFocus(-1, rowFocused);
          return;
        }
        if (event.key === 'Enter' && !target?.closest('button')) {
          const chosen = this.tabPickerItems()[this.recentsFocusIndex()] ?? this.tabPickerItems()[0];
          if (chosen) {
            event.preventDefault();
            this.selectOverflowTab(chosen);
          }
          return;
        }
      }
    }
    if (event.key === 'Escape') {
      this.restoreMaximizedView(event);
      return;
    }
    this.runTabShortcut(event);
  }

  private runTabShortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented || this.pendingTerminalClose()) return;
    const shortcut = workbenchShortcut(event, this.shortcuts.bindings());
    if (!shortcut) return;
    const target = event.target;
    if (target instanceof Element &&
        target.closest('dialog[open], [role="dialog"]:not(.recents-dialog), [role="alertdialog"], [role="menu"], .tab-rename-input')) return;

    if (shortcut.action === 'openTabSwitcher') {
      if (!this.tabMenuTrigger()) return;
      event.preventDefault();
      if (!event.repeat) this.toggleTabRecents();
      return;
    }
    if (this.tabMenuOpen() && !this.recentsHoverOnly) return;

    if (shortcut.action === 'toggleLeft' || shortcut.action === 'toggleRight') {
      if (this.paneWindow || this.terminalFocusMode() || this.phoneLayout()) return;
      if (shortcut.action === 'toggleRight' && !this.rightSidebarAvailable()) return;
      event.preventDefault();
      if (!event.repeat) {
        if (shortcut.action === 'toggleLeft') this.toggleWorkspaceSidebar();
        else this.toggleRightSidebar();
      }
      return;
    }
    if (shortcut.action === 'closeTab') {
      const key = this.dock.layout().focus;
      if (!key || !this.tabByKey().has(key)) return;
      event.preventDefault();
      if (!event.repeat) this.handleDockAction({ action: 'close', key });
      return;
    }

    if (shortcut.action === 'openWorkCenter') {
      if (!this.workCenterEnabled || this.terminalFocusMode()) return;
      event.preventDefault();
      if (event.repeat) return;
      this.toggleWorkCenter();
      return;
    }

    if (shortcut.action === 'openSessionCenter' || shortcut.action === 'openPromptLibrary') {
      if (this.promptLibraryOpen() || (shortcut.action === 'openPromptLibrary' && !this.state.activeWorkspace())) return;
      event.preventDefault();
      if (event.repeat) return;
      this.closeTabRecents(false);
      if (shortcut.action === 'openSessionCenter') this.openWorkspaceTool('sessions');
      else this.openPromptLibrary();
      return;
    }
    if (shortcut.action === 'moveTab') {
      if (this.dock.shift(this.dock.layout().focus, shortcut.delta)) event.preventDefault();
      return;
    }

    const tabs = this.orderedTabs();
    if (!tabs.length) return;
    const activeIndex = this.dock.keys().indexOf(this.dock.layout().focus);
    const selected = shortcut.action === 'selectTab'
      ? tabs[shortcut.index]
      : activeIndex < 0
        ? (shortcut.delta < 0 ? tabs.at(-1) : tabs[0])
        : tabs[(activeIndex + shortcut.delta + tabs.length) % tabs.length];
    if (!selected) return;
    event.preventDefault();
    this.activateWorkbenchTab(selected);
  }

  private restoreMaximizedView(event: KeyboardEvent): void {
    if (!event.shiftKey) {
      return;
    }
    if (this.terminalFocusMode()) {
      event.preventDefault();
      this.restoreTerminalFocusMode();
    } else if (this.terminalFillsLayout()) {
      event.preventDefault();
      this.terminalFillsLayout.set(false);
      this.requestTerminalRefit();
    }
  }

  /** Whether a panel is currently floating over the workspace, which only happens on a phone. */
  protected readonly overlayPanelOpen = computed(
    () =>
      !this.terminalFocusMode() &&
      (this.workspaceSidebarOpen() ||
        (this.inspectorOpen() && this.workspaceView() === 'terminal')),
  );

  /** Dismisses whichever floating panel is open; on a phone they cover the workspace. */
  protected closeOverlayPanels(): void {
    this.workspaceSidebarOpen.set(false);
    this.inspectorOpen.set(false);
  }

  /**
   * The layout a workspace is drawn with, which is its own everywhere but on a phone.
   *
   * The stored layout is left untouched: it is the choice the user made on the desktop, and the
   * window widening again has to bring it back.
   */
  protected renderedLayout(): LayoutMode {
    if (this.phoneLayout() || this.terminalFillsLayout()) return 'single';
    if (!this.dock.layout().custom) return this.dock.layout().mode;
    const panes = this.dock.scene().panes;
    if (panes.length < 2) return 'single';
    if (panes.every(pane => pane.height === 100)) return 'columns';
    if (panes.every(pane => pane.width === 100)) return 'rows';
    return 'grid';
  }

  private companionKey(): string | undefined {
    const terminal = this.activeTerminalId();
    return terminal ? this.workbenchTabId('terminal', terminal) : undefined;
  }

  protected changeLayout(layout: LayoutMode): void {
    this.dock.arrange(layout, this.companionKey());
    this.requestTerminalRefit();
  }

  protected adjustGridDimension(axis: 'columns' | 'rows', delta: -1 | 1): void {
    const value = (axis === 'columns' ? this.gridColumns() : this.gridRows()) + delta;
    this.dock.arrange('grid', this.companionKey(),
      axis === 'columns' ? value : this.gridColumns(),
      axis === 'rows' ? value : this.gridRows(),
    );
  }

  protected swapGridDimensions(): void {
    this.dock.arrange('grid', this.companionKey(), this.gridRows(), this.gridColumns());
  }

  protected adjustTerminalFontSize(delta: -1 | 1): void {
    const next = normalizeTerminalFontSize(this.terminalFontSize() + delta);
    this.terminalFontSize.set(next);
    this.storePreference('termexo.terminalFontSize', next);
  }

  /**
   * Applies a family chosen from the picker.
   *
   * The picker only lists installed families, so the availability check is a guard against a
   * font uninstalled since the list was cached rather than against a typo.
   */
  protected selectTerminalFont(name: string): void {
    const next = normalizeTerminalFontName(name);
    if (!isTerminalFontAvailable(next)) {
      this.showToast(this.i18n.t('terminal.fontUnavailable', { name: next }), 'attention');
      return;
    }
    this.terminalFontName.set(next);
    this.storePreference(TERMINAL_FONT_NAME_STORAGE_KEY, next);
  }

  private availableTerminalFontName(value: string): string {
    const normalized = normalizeTerminalFontName(value);
    return isTerminalFontAvailable(normalized) ? normalized : DEFAULT_TERMINAL_FONT_NAME;
  }

  protected async createWorkspace(value: { name: string; projectPath: string }): Promise<void> {
    if (this.creatingWorkspace() || !value.name.trim() || !value.projectPath.trim()) return;
    this.creatingWorkspace.set(true);
    this.createWorkspaceError.set(null);
    let workspace: Workspace | null;
    try {
      workspace = await this.state.createWorkspace(value.name, value.projectPath);
    } catch (error) {
      this.createWorkspaceError.set(this.errorMessage(error));
      return;
    } finally {
      this.creatingWorkspace.set(false);
    }
    if (!workspace) return;
    if (!this.sourceError()) this.todos.ensureWorkspace(workspace);
    this.mountWorkspace(workspace.id);
    this.createWorkspaceOpen.set(false);
    this.showToast(this.i18n.t('workspace.created', { name: workspace.name }));
    const agentType = this.pendingOnboardingAgent();
    this.pendingOnboardingAgent.set(null);
    if (agentType) void this.launchAgent(agentType);
  }

  protected openWorkspaceDelete(workspaceId: string): void {
    const workspace = this.state.workspaces().find((item) => item.id === workspaceId);
    if (workspace) {
      this.workspacePendingDeletion.set(workspace);
    }
  }

  protected closeWorkspaceDelete(): void {
    if (!this.deletingWorkspace()) {
      this.workspacePendingDeletion.set(null);
    }
  }

  protected async confirmWorkspaceDelete(): Promise<void> {
    const workspace = this.workspacePendingDeletion();
    if (!workspace || this.deletingWorkspace()) {
      return;
    }
    if (this.preview.unsaved().some(tab => tab.workspaceId() === workspace.id)) {
      this.workspacePendingDeletion.set(null);
      this.showToast(this.i18n.t('preview.unsavedWorkspace'), 'attention');
      return;
    }

    this.deletingWorkspace.set(true);
    try {
      const removed = await this.state.deleteWorkspace(workspace.id);
      if (!removed) {
        throw new Error(this.i18n.t('workspace.notFound'));
      }
      // Persist removal before killing PTYs: their exit events update terminal status and used to
      // race the delete by saving the just-removed workspace back into SQLite.
      void Promise.all(
        workspace.terminals.map((terminal) =>
          this.terminalGateway.close(terminal.id).catch(() => undefined),
        ),
      );
      this.mountedWorkspaceIds.update((workspaceIds) =>
        workspaceIds.filter((workspaceId) => workspaceId !== workspace.id),
      );
      this.setOpenWorkspaceTools(
        this.openedWorkspaceTools().filter((tab) => tab.workspaceId !== workspace.id),
      );
      this.todos.deleteWorkspace(workspace.id);
      this.projectRecords.forgetPreview(workspace);
      this.mountWorkspace(this.state.activeWorkspace()?.id);
      this.dock.forget(workspace.id);
      this.terminalFillsLayout.set(false);
      this.workspacePendingDeletion.set(null);
      this.showToast(this.i18n.t('workspace.deleted', { name: workspace.name }));
    } catch (error) {
      this.showToast(
        this.i18n.t('workspace.deleteFailed', { error: this.errorMessage(error) }),
        'attention',
      );
    } finally {
      this.deletingWorkspace.set(false);
    }
  }

  protected openWorkspaceMerge(workspaceId: string): void {
    const workspace = this.state.workspaces().find((item) => item.id === workspaceId);
    if (workspace && this.state.workspaces().length > 1) {
      this.workspacePendingMerge.set(workspace);
    }
  }

  protected closeWorkspaceMerge(): void {
    if (!this.mergingWorkspace()) {
      this.workspacePendingMerge.set(null);
    }
  }

  protected async confirmWorkspaceMerge(targetWorkspaceId: string): Promise<void> {
    const sourceWorkspace = this.workspacePendingMerge();
    if (!sourceWorkspace || this.mergingWorkspace()) {
      return;
    }
    if (this.preview.unsaved().some(tab => tab.workspaceId() === sourceWorkspace.id)) {
      this.workspacePendingMerge.set(null);
      this.showToast(this.i18n.t('preview.unsavedWorkspace'), 'attention');
      return;
    }

    const targetWorkspace = this.state
      .workspaces()
      .find((workspace) => workspace.id === targetWorkspaceId);
    if (!targetWorkspace) {
      this.showToast(this.i18n.t('workspace.mergeTargetNotFound'), 'attention');
      return;
    }

    // The workspace merge removes its source from storage. Check both boards
    // before that first write, while a failed read is still recoverable.
    const unavailable = this.todos.unavailableBoards();
    if (this.sourceError() || !this.workspacesLoaded() ||
        unavailable.has(sourceWorkspace.id) || unavailable.has(targetWorkspaceId)) {
      this.showToast(this.i18n.t('workCenter.unavailable'), 'attention');
      return;
    }
    this.mergingWorkspace.set(true);
    try {
      const mergedWorkspace = await this.state.mergeWorkspaces(
        sourceWorkspace.id,
        targetWorkspaceId,
      );
      if (!mergedWorkspace) {
        throw new Error(this.i18n.t('workspace.mergeEndpointsNotFound'));
      }

      this.setOpenWorkspaceTools(
        this.openedWorkspaceTools().filter((tab) => tab.workspaceId !== sourceWorkspace.id),
      );
      this.todos.mergeWorkspaces(sourceWorkspace.id, mergedWorkspace);
      this.projectRecords.forgetPreview(sourceWorkspace);

      this.mountedWorkspaceIds.update((workspaceIds) =>
        workspaceIds.filter((workspaceId) => workspaceId !== sourceWorkspace.id),
      );
      this.mountWorkspace(mergedWorkspace.id);
      this.dock.forget(sourceWorkspace.id);
      this.terminalFillsLayout.set(false);
      this.workspacePendingMerge.set(null);
      this.showToast(
        this.i18n.t('workspace.merged', {
          source: sourceWorkspace.name,
          target: targetWorkspace.name,
        }),
      );
    } catch (error) {
      this.showToast(
        this.i18n.t('workspace.mergeFailed', { error: this.errorMessage(error) }),
        'attention',
      );
    } finally {
      this.mergingWorkspace.set(false);
    }
  }

  protected openWorkspaceEditor(workspaceId: string): void {
    this.editingWorkspaceId.set(workspaceId);
  }

  protected selectWorkspace(workspaceId: string): void {
    this.globalNoticeOpen.set(false);
    this.agentMenuOpen.set(false);
    this.mountWorkspace(workspaceId);
    this.state.selectWorkspace(workspaceId);
    const workspace = this.state.activeWorkspace();
    if (workspace && this.workspacesLoaded() && !this.sourceError() && !this.remoteConnection.readOnly() &&
        !this.todos.unavailableBoards().has(workspace.id)) {
      this.todos.ensureWorkspace(workspace);
    }
  }

  protected selectSidebarWorkspace(workspaceId: string): void {
    this.selectWorkspace(workspaceId);
    const id = this.activeTerminalId();
    if (id && this.workspaceView() === 'terminal') this.readSidebarTerminal(workspaceId, id);
  }

  protected markWorkRead(keys: readonly string[]): void {
    this.markedRead.set(this.workCenter.markRead(keys));
  }

  private readSidebarTerminal(workspaceId: string, terminalId: string): void {
    if (!this.workCenterEnabled || this.state.activeWorkspace()?.id !== workspaceId) return;
    const item = this.workCenter.unread().find(row =>
      row.workspaceId === workspaceId && row.destination.kind === 'terminal' && row.destination.id === terminalId);
    if (item) this.workCenter.markRead([item.key]);
  }

  protected selectSidebarTerminal(
    target: { workspaceId: string; terminalId: string },
    fromNotice = false,
  ): void {
    const { workspaceId, terminalId } = target;
    const alreadyActive =
      this.state.activeWorkspace()?.id === workspaceId && this.activeTerminalId() === terminalId;
    if (this.state.activeWorkspace()?.id !== workspaceId) this.selectWorkspace(workspaceId);
    this.selectTerminal(terminalId);
    if (!fromNotice) this.readSidebarTerminal(workspaceId, terminalId);
    if (this.phoneLayout()) this.closeOverlayPanels();

    // A disappearing popover otherwise leaves keyboard input on the document
    // until the panel's next animation frame. Focus after the correct pane renders.
    if (alreadyActive || (fromNotice && document.hasFocus())) this.focusSelectedTerminal();
  }

  private rememberWorkOrigin(): void {
    const source = this.activeWorkbenchTab();
    const workspace = this.state.activeWorkspace();
    if (!source || !workspace) return;
    const key = this.tabKey(source);
    const label = this.dockTabs().find(tab => tab.key === key)?.label;
    this.workOrigin.set({
      workspaceId: workspace.id, key, zoom: this.dock.zoom(),
      name: label ? workspace.name + ' · ' + label : workspace.name,
      terminal: source.view === 'terminal' ? {
        id: source.id, revision: source.terminal.runtimeRevision ?? 0,
        sessionId: source.terminal.nativeSessionId,
      } : undefined,
    });
  }

  protected returnFromWorkCenter(): void {
    const source = this.workOrigin();
    if (!source || !this.workCenterEnabled) return;
    this.workOrigin.set(null);
    this.globalNoticeOpen.set(false);
    const workspace = this.state.workspaces().find(w => w.id === source.workspaceId);
    const terminal = workspace?.terminals.find(t => t.id === source.terminal?.id);
    if (!workspace || (source.terminal && (!terminal ||
        (terminal.runtimeRevision ?? 0) !== source.terminal.revision ||
        (source.terminal.sessionId && source.terminal.sessionId !== terminal.nativeSessionId)))) {
      this.workItemChanged();
      return;
    }
    if (this.workspaceTabScope() !== workspace.id) this.selectWorkspace(workspace.id);
    const tab = this.tabByKey().get(source.key);
    if (!tab) {
      this.workItemChanged();
      return;
    }
    if (tab.view === 'terminal') this.selectSidebarTerminal({ workspaceId: workspace.id, terminalId: tab.id }, true);
    else this.activateWorkbenchTab(tab);
    this.dock.focus(source.key);
    this.dock.zoom.set(source.zoom);
  }

  protected toggleWorkCenter(): void {
    this.closeTabRecents(false);
    // Reopen on the overview even when the last selection came from the bell.
    this.showNoticeList.set(false);
    this.globalNoticeOpen.update((open) => !open);
  }

  protected openWorkItem(item: WorkItem): void {
    if (!this.workCenterEnabled) return;
    const current = this.workCenter.resolve(item);
    if (!current) {
      this.workItemChanged();
      return;
    }
    const { workspaceId, destination } = current;
    const targetKey = destination.kind === 'task'
      ? this.workbenchTabId('tasks', 'tasks')
      : this.workbenchTabId('terminal', destination.id);
    if (workspaceId !== this.workspaceTabScope() || targetKey !== this.dock.layout().focus) {
      this.rememberWorkOrigin();
    }
    this.globalNoticeOpen.set(false);
    if (destination.kind === 'terminal') {
      this.selectSidebarTerminal({ workspaceId, terminalId: destination.id }, true);
    } else {
      if (workspaceId !== this.workspaceTabScope()) this.selectWorkspace(workspaceId);
      this.openWorkspaceTool('tasks');
      this.dock.focus(targetKey);
      this.workDetailRequest.set(current);
    }
  }

  protected workItemChanged(): void {
    this.showToast(this.i18n.t('workCenter.stale'), 'attention');
  }

  private liveTerminalNotice(terminalId: string, noticeId?: string | null): GlobalTerminalNotice | undefined {
    return this.globalTerminalNotices().find(item => item.terminalId === terminalId &&
      (!noticeId || noticeId === 'terminal:' + globalNoticeKey(item)));
  }

  private openNotifiedTerminal(terminalId: string, workspaceId?: string | null, noticeId?: string | null): void {
    const workspace = this.state.workspaces().find(item =>
      (!workspaceId || workspaceId === item.id) && item.terminals.some(t => t.id === terminalId));
    if (!workspace || (noticeId?.startsWith('terminal:') && !this.liveTerminalNotice(terminalId, noticeId))) {
      this.workItemChanged();
      return;
    }
    this.globalNoticeOpen.set(false);
    if (this.workCenterEnabled) {
      const item = this.workCenter.overview().items.find(row => row.workspaceId === workspace.id &&
        row.destination.kind === 'terminal' && row.destination.id === terminalId);
      if (item) {
        this.openWorkItem(item);
        return;
      }
    }
    this.selectSidebarTerminal({ workspaceId: workspace.id, terminalId }, true);
  }

  protected openGlobalTerminalNotice(notice: GlobalTerminalNotice): void {
    this.openNotifiedTerminal(notice.terminalId, notice.workspaceId, 'terminal:' + globalNoticeKey(notice));
  }

  protected openAttentionBanner(target: GlobalTerminalNotice): void {
    this.dismissNoticeKeys([globalNoticeKey(target)]);
    this.openGlobalTerminalNotice(target);
  }

  /**
   * Clears one terminal's notice by returning it to a status that no longer asks for attention.
   *
   * Each agent event is applied once, so a cleared status stays cleared until the agent reports
   * something new — which is what makes this useful for a notice the user has already handled in
   * the terminal itself.
   */
  protected clearTerminalNotice(notice: GlobalTerminalNotice): void {
    if (!this.liveTerminalNotice(notice.terminalId, 'terminal:' + globalNoticeKey(notice))) return;
    // A terminal whose process exited has no prompt to sit at; calling it idle would offer it to
    // the task board as a terminal that can take work.
    this.state.updateTerminalStatus(
      notice.terminalId,
      this.state.hasTerminalExited(notice.terminalId)
        ? 'STOPPED'
        : clearedNoticeStatus(notice.status),
    );
  }

  protected confirmTerminalCompletion(terminalId: string): void {
    const notice = this.globalTerminalNotices().find(
      (item) => item.terminalId === terminalId && item.status === 'COMPLETED',
    );
    if (notice) this.clearTerminalNotice(notice);
    this.selectTerminalTab(terminalId);
  }

  /** Clears every notice at once, for a batch that has already been dealt with. */
  protected clearAllTerminalNotices(): void {
    for (const notice of this.globalTerminalNotices()) {
      this.clearTerminalNotice(notice);
    }
    this.globalNoticeOpen.set(false);
  }

  protected dismissAttentionBanner(): void {
    this.dismissNoticeKeys(
      this.globalTerminalNotices().filter(isAttentionNotice).map(globalNoticeKey),
    );
  }

  private dismissNoticeKeys(keys: readonly string[]): void {
    this.dismissedNoticeKeys.update((dismissed) => new Set([...dismissed, ...keys]));
  }

  /**
   * Drops dismissals whose terminal already left the waiting state, so the same terminal
   * blocking again raises a fresh banner instead of staying silently hidden.
   */
  private forgetResolvedDismissals(currentKeys: ReadonlySet<string>): void {
    const dismissed = untracked(this.dismissedNoticeKeys);
    const retained = [...dismissed].filter((key) => currentKeys.has(key));
    if (retained.length !== dismissed.size) {
      this.dismissedNoticeKeys.set(new Set(retained));
    }
  }

  protected openUpdates(): void {
    this.openSettings('updates');
  }

  protected saveWorkspaceAppearance(value: WorkspaceAppearanceValue): void {
    if (
      this.state.updateWorkspaceAppearance(
        value.workspaceId,
        value.name,
        value.themeColor,
        value.tags,
        value.icon,
      )
    ) {
      this.editingWorkspaceId.set(null);
      this.showToast(this.i18n.t('workspace.updated', { name: value.name }));
    }
  }

  /** Opens the switcher scoped to one terminal, preselecting its agent type. */
  protected openSingleModelSwitch(terminalId: string): void {
    const terminal = this.state.activeWorkspace()?.terminals.find((item) => item.id === terminalId);
    if (!terminal || (terminal.agentType !== 'claude' && terminal.agentType !== 'codex')) {
      return;
    }
    this.modelSwitchTerminalId.set(terminalId);
    this.modelSwitchAgentType.set(terminal.agentType);
    this.modelSwitchOpen.set(true);
  }

  /** Opens the account switcher for any Agent that supports isolated account directories. */
  protected openAccountSwitch(terminalId: string): void {
    const terminal = this.state.activeWorkspace()?.terminals.find((item) => item.id === terminalId);
    if (!terminal || !isAccountAgentType(terminal.agentType)) {
      return;
    }
    this.refreshAccountsFor(terminal.agentType);
    this.accountSwitchTerminalId.set(terminalId);
    this.accountSwitchAgentType.set(terminal.agentType);
    this.accountSwitchOpen.set(true);
  }

  protected closeAccountSwitch(): void {
    this.accountSwitchOpen.set(false);
    this.accountSwitchTerminalId.set(null);
    this.accountSwitchAgentType.set(null);
  }

  /**
   * Switches one terminal's approval level, remembers it on that session, and restarts the
   * agent CLI in place while resuming its native session when available.
   */
  protected async switchTerminalApprovalLevel(request: {
    terminalId: string;
    level: ApprovalLevel;
  }): Promise<void> {
    if (this.remoteConnection.readOnly() || this.switchingApprovalTerminalId()) {
      return;
    }
    const located = this.findTerminal(request.terminalId);
    if (!located) return;
    const { workspace, terminal } = located;
    if (terminal.agentType === 'shell' || terminal.accountLogin || terminal.commonActionId ||
        (terminal.agentType === 'claude' && /\sattach\s+/.test(terminal.command ?? ''))) return;
    if (!isApprovalFor(terminal.agentType, request.level) ||
        this.agentPermissions.alreadyApplied(terminal, request.level)) return;

    const original = { ...terminal };
    const agentType = original.agentType;
    const sourceSessionId = this.latestNativeSessionIdForTerminal(original);
    const queued = this.restore.inactive(original);
    const target = { workspaceId: workspace.id, workspaceName: workspace.name, terminal: original };
    const canRestart = (current: TerminalSession) =>
      !this.switchingAccount() && !this.batchProgress() &&
      this.restore.state(current) !== 'preparing' &&
      !this.agentStartup.awaitingTerminalIds().includes(current.id) &&
      (queued || !['RUNNING', 'THINKING', 'WAITING_INPUT', 'WAITING_APPROVAL'].includes(current.status));
    if (!queued && !sourceSessionId) {
      this.showToast(this.i18n.t('approval.noSession'), 'attention');
      return;
    }
    if (!canRestart(terminal)) {
      this.showToast(this.i18n.t('approval.busy'), 'attention');
      return;
    }
    const valid = (afterClose = false) => {
      const live = this.findTerminal(original.id);
      return live && !this.remoteConnection.readOnly() &&
        (afterClose || (canRestart(live.terminal) && this.restore.inactive(live.terminal) === queued &&
          this.latestNativeSessionIdForTerminal(live.terminal) === sourceSessionId)) &&
        sameBatchTarget(target, {
          ...target,
          workspaceId: live.workspace.id,
          terminal: afterClose ? { ...live.terminal, status: original.status } : live.terminal,
        });
    };
    const overrides = launchOverrides(original);
    const explicitNonProfileModel = (model: string, placeholder: string): string | undefined =>
      model && model !== placeholder ? model : undefined;

    this.switchingApprovalTerminalId.set(original.id);
    try {
      const prepareLaunch = async (level: ApprovalLevel) => {
        switch (agentType) {
          case 'claude': {
            const profile =
              original.profileId === CLI_NATIVE_PROFILE_ID
                ? undefined
                : this.agents.modelProfiles().find((item) => item.id === original.profileId);
            if (profile && needsCredential(profile, 'claude')) {
              this.openModelCredentialSettings(profile.id, profile.name);
              return null;
            }
            return this.agents.prepareLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              ...overrides,
              model: explicitCliModel(original.model),
              profileId: original.profileId,
              mcpProfileId: original.mcpProfileId,
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          }
          case 'codex':
            return this.agents.prepareCodexLaunch({
              requireSession: !!sourceSessionId,
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              ...overrides,
              model: explicitCliModel(original.model),
              profileId: original.profileId,
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          case 'antigravity':
            return this.agents.prepareAntigravityLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              workingDirectory: original.workingDirectory,
              ...overrides,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, ANTIGRAVITY_DEFAULT_MODEL),
              approvalLevel: level,
            });
          case 'opencode':
            return this.agents.prepareOpenCodeLaunch({
              ...overrides,
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, OPENCODE_DEFAULT_MODEL),
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          case 'grok':
            return this.agents.prepareGrokLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, 'Grok Build'),
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          case 'kimi':
            return this.agents.prepareKimiLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, KIMI_DEFAULT_MODEL),
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          case 'pi':
            return this.agents.preparePiLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, 'Pi Agent'),
              accountProfileId: original.accountProfileId,
              approvalLevel: level,
            });
          case 'amp':
            return this.agents.prepareAmpLaunch({
              terminalId: original.id,
              workspaceId: workspace.id,
              sessionId: sourceSessionId,
              model: explicitNonProfileModel(original.model, AGENT_LABELS.amp),
              approvalLevel: level,
            });
          default:
            return null;
        }
      };

      const launch = await prepareLaunch(request.level);
      if (!launch) return;
      if (!valid()) throw new Error(this.i18n.t('approval.changed'));

      // If this terminal is queued for on-demand restore and has no live process yet, persist
      // the chosen level and rebuilt command, leaving startup to the restore queue.
      if (queued) {
        this.state.updateTerminalApprovalLevel(
          original.id,
          request.level,
          launch.baseCommand ?? launch.command,
          workspace.id,
        );
        this.showToast(
          this.i18n.t('approval.queued', {
            name: original.name,
            level: this.i18n.t(`approval.short.${request.level}`),
          }),
          'success',
        );
        return;
      }

      try {
        await this.terminalGateway.close(original.id, true);
      } catch (error) {
        if (this.errorMessage(error) !== `terminal ${original.id} was not found`) {
          throw error;
        }
      }

      if (!valid(true)) throw new Error(this.i18n.t('approval.changed'));
      this.agentStartup.cancel(original.id);
      if (
        !this.state.restartTerminalWithProfile(
          original.id,
          launch.baseCommand ?? launch.command,
          {
            model: original.model,
            profileId: original.profileId,
            mcpProfileId: original.agentType === 'claude' ? original.mcpProfileId : undefined,
            accountProfileId: original.accountProfileId,
            approvalLevel: request.level,
            preserveNativeSessionId: sourceSessionId,
          },
          workspace.id,
        )
      ) {
        throw new Error(
          this.i18n.t('restore.terminalMissing', {
            agent: AGENT_LABELS[agentType] ?? agentType,
            name: original.name,
          }),
        );
      }
      const replacement = this.findTerminal(original.id)!.terminal;
      try {
        const started = await this.terminalGateway.start(replacement, 120, 30, workspace.id);
        if (started.runtimeRevision !== replacement.runtimeRevision ||
            !this.finishBatchStart(replacement, workspace.id)) {
          throw new Error(this.i18n.t('approval.changed'));
        }
      } catch (error) {
        if (this.findTerminal(original.id)?.terminal.runtimeRevision === replacement.runtimeRevision) {
          this.state.markTerminalExited(original.id, 'FAILED');
        }
        throw error;
      }
      if (agentType !== 'grok' && agentType !== 'pi' && agentType !== 'amp') {
        this.armStartupDialogs(original.id);
      }
      this.showToast(
        this.i18n.t('approval.switched', {
          name: original.name,
          level: this.i18n.t(`approval.short.${request.level}`),
        }),
        'success',
      );
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.switchingApprovalTerminalId.set(null);
    }
  }

  /**
   * Restarts one terminal on a different login account.
   *
   * The account reaches the CLI as an environment variable naming its configuration directory,
   * which a live PTY cannot be told about, so the terminal has to be closed and started again.
   * The launch command is built first, so a failure there leaves the running session untouched.
   * Its native session lives in the previous account's directory and cannot be resumed under the
   * new one, which is why the restart deliberately begins a new session.
   */
  protected async switchAccount(accountProfileId: string): Promise<void> {
    const terminal = this.accountSwitchTerminal();
    if (!terminal || !isAccountAgentType(terminal.agentType)) {
      this.closeAccountSwitch();
      return;
    }
    if (this.switchingAccount()) {
      return;
    }
    const agentType = terminal.agentType;
    const agentLaunching = this.launchingFor(agentType);
    if (agentLaunching()) {
      return;
    }
    // The dialog disables the current account; this also stops a stale event from restarting a
    // terminal onto the account it is already running.
    if (accountProfileId === this.accountSwitchCurrentId()) {
      this.closeAccountSwitch();
      return;
    }

    const workspaceId = this.state.activeWorkspace()?.id;
    const original = { ...terminal };
    const previousAccountId = original.accountProfileId || this.accountSwitchCurrentId() || undefined;
    const sourceSessionId = this.latestNativeSessionIdForTerminal(original);
    this.switchingAccount.set(true);
    agentLaunching.set(true);
    try {
      // Export the previous account's session transcript (plus live PTY scrollback fallback)
      // BEFORE closing the PTY so the newly selected account can pick up the conversation.
      let handoff: SessionContextHandoff | null = null;
      try {
        handoff = await this.agents.prepareSessionContextHandoff({
          sourceAgentType: agentType,
          targetAgentType: agentType,
          nativeSessionId: sourceSessionId,
          sourceAccountProfileId: previousAccountId,
          sourceTerminalId: original.id,
          title: original.name,
          projectPath: original.workingDirectory,
          branch: original.branch,
          sourceModel: original.model,
          reason: 'account_switch',
          language: this.i18n.activeLanguage(),
        });
      } catch {
        handoff = null;
      }

      const restoringContext = Boolean(handoff && (handoff.hasTranscript || handoff.hasScrollback));
      const initialPrompt = restoringContext && handoff ? handoff.prompt : undefined;
      const explicitNonProfileModel = (model: string, placeholder: string): string | undefined =>
        model && model !== placeholder ? model : undefined;
      const approvalLevel = original.approvalLevel;
      const launch =
        agentType === 'claude'
          ? await this.agents.prepareLaunch({
              terminalId: original.id,
              ...launchOverrides(original),
              workspaceId,
              model:
                original.profileId === CLI_NATIVE_PROFILE_ID
                  ? explicitCliModel(original.model)
                  : undefined,
              profileId: original.profileId,
              mcpProfileId: original.mcpProfileId,
              accountProfileId,
              ...(approvalLevel
                ? { approvalLevel }
                : {
                    autoConfirm: original.autoConfirm,
                    ...(original.claudePermissionMode && { claudePermissionMode: original.claudePermissionMode }),
                  }),
              initialPrompt,
            })
          : agentType === 'codex'
            ? await this.agents.prepareCodexLaunch({
                terminalId: original.id,
                ...launchOverrides(original),
                workspaceId,
                model:
                  original.profileId === CLI_NATIVE_PROFILE_ID
                    ? explicitCliModel(original.model)
                    : undefined,
                profileId: original.profileId,
                accountProfileId,
                ...(approvalLevel ? { approvalLevel } : { autoConfirm: original.autoConfirm }),
                initialPrompt,
              })
            : agentType === 'opencode'
              ? await this.agents.prepareOpenCodeLaunch({
                  terminalId: original.id,
                  ...launchOverrides(original),
                  workspaceId,
                  model: explicitNonProfileModel(original.model, OPENCODE_DEFAULT_MODEL),
                  accountProfileId,
                  ...(approvalLevel ? { approvalLevel } : { autoConfirm: original.autoConfirm }),
                  initialPrompt,
                })
              : agentType === 'pi'
                ? await this.agents.preparePiLaunch({
                    terminalId: original.id,
                    ...launchOverrides(original),
                    workspaceId,
                    model: explicitNonProfileModel(original.model, 'Pi Agent'),
                    accountProfileId,
                    approvalLevel,
                  })
                : agentType === 'kimi'
                  ? await this.agents.prepareKimiLaunch({
                      terminalId: original.id,
                      ...launchOverrides(original),
                      workspaceId,
                      model: explicitNonProfileModel(original.model, KIMI_DEFAULT_MODEL),
                      accountProfileId,
                      ...(approvalLevel ? { approvalLevel } : { autoConfirm: original.autoConfirm }),
                    })
                  : await this.agents.prepareGrokLaunch({
                    terminalId: original.id,
                    ...launchOverrides(original),
                    workspaceId,
                    model: explicitNonProfileModel(original.model, 'Grok Build'),
                    accountProfileId,
                    ...(approvalLevel ? { approvalLevel } : { autoConfirm: original.autoConfirm }),
                  });
      try {
        await this.terminalGateway.close(original.id, true);
      } catch (error) {
        // An exited or crashed terminal has no live PTY left, yet switching it to another
        // account should still start fresh under the newly chosen account.
        if (this.errorMessage(error) !== `terminal ${original.id} was not found`) {
          throw error;
        }
      }
      if (
        !this.state.restartTerminalWithProfile(original.id, launch.baseCommand ?? launch.command, {
          model: original.model,
          profileId: original.profileId,
          mcpProfileId: original.mcpProfileId,
          accountProfileId,
        })
      ) {
        const agentName =
          agentType === 'claude'
            ? 'Claude'
            : agentType === 'codex'
              ? 'Codex'
              : agentType === 'opencode'
                ? 'OpenCode'
                : agentType === 'pi'
                  ? 'Pi'
                  : agentType === 'kimi'
                    ? 'Kimi Code'
                    : 'Grok';
        throw new Error(
          this.i18n.t('restore.terminalMissing', {
            agent: agentName,
            name: original.name,
          }),
        );
      }
      if (restoringContext && handoff) {
        const label = AGENT_LABELS[agentType] ?? agentType;
        this.wireHandoffAfterLaunch(original.id, agentType, handoff.prompt, launch, {
          sourceLabel: label,
          targetLabel: label,
        });
      } else if (agentType !== 'grok' && agentType !== 'pi') {
        this.armStartupDialogs(original.id);
      }
      const account = this.agents.accountProfiles().find((item) => item.id === accountProfileId);
      this.closeAccountSwitch();
      this.showToast(
        this.i18n.t(
          restoringContext ? 'sessionResume.switchedAccountWithContext' : 'accountSwitch.done',
          { name: account?.name ?? accountProfileId },
        ),
      );
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      agentLaunching.set(false);
      this.switchingAccount.set(false);
    }
  }

  /** Closes the switcher and clears its scope, so the next open starts as a batch switch. */
  protected openBatchModelSwitch(preferred?: NativeAgentType): void {
    if (!this.canBatchSwitchModels()) return;
    const targets = this.batchModelTargets();
    const active = preferred ?? this.state.activeTerminal()?.agentType;
    const agent =
      targets.find((t) => t.terminal.agentType === active)?.terminal.agentType ??
      targets[0]?.terminal.agentType;
    if (!agent || agent === 'shell') return;
    this.closeModelSwitch();
    this.resetBatchResult();
    this.batchModelAgent.set(agent);
  }

  protected closeBatchModelSwitch(): void {
    if (this.batchProgress()) return;
    this.batchModelAgent.set(null);
    this.resetBatchResult();
  }

  protected resetBatchResult(): void {
    this.batchNotice.set('');
    this.batchFailures.set(new Map());
  }

  /** A failed provider or an expired selection must not tear down the other PTYs. */
  protected async switchBatchModels(request: BatchRequest): Promise<void> {
    if (!this.batchModelAgent() || this.batchProgress() || this.remoteConnection.readOnly()) return;
    const { agent, model, profileId } = request;
    const launching = this.launchingFor(agent);
    if (!launching || launching()) return;
    const profile =
      profileId && profileId !== CLI_NATIVE_PROFILE_ID
        ? this.agents.modelProfiles().find((p) => p.id === profileId)
        : undefined;
    if (agent === 'claude' || agent === 'codex') {
      if (
        profileId !== CLI_NATIVE_PROFILE_ID &&
        (!profile ||
          !profileServes(profile, agent) ||
          needsCredential(profile, agent) ||
          (profileModel(profile, agent) || undefined) !== model)
      ) {
        this.batchNotice.set(this.i18n.t('profile.notFound'));
        return;
      }
    } else if (profileId) return;
    const targets = [...new Map(request.targets.map((t) => [t.terminal.id, t])).values()];
    if (!targets.length) return;
    const failures = new Map<string, string>();
    let done = 0;
    let skipped = 0;
    let processed = 0;
    launching.set(true);
    this.resetBatchResult();
    this.batchSnapshot.set(this.batchModelTargets());
    this.batchProgress.set({ done: 0, total: targets.length });
    try {
      // Prepare and start one terminal at a time. Launch environments are single-use,
      // keyed by terminal ID, so never pre-stage an entire batch or share credentials.
      for (const target of targets) {
        try {
          if (await this.restartBatchTarget(target, request, profile)) {
            done++;
          } else {
            skipped++;
            if (!matchesBatchChoice(target.terminal, request, this.agents.modelProfiles())) {
              failures.set(target.terminal.id, this.i18n.t('batchModel.changed'));
            }
          }
        } catch (error) {
          failures.set(
            target.terminal.id,
            this.errorMessage(error) || this.i18n.t('batchModel.failed'),
          );
        }
        this.batchProgress.set({ done: ++processed, total: targets.length });
      }
    } finally {
      launching.set(false);
      this.batchProgress.set(null);
      this.batchSnapshot.set(null);
    }
    const summary = this.i18n.t('batchModel.finished', {
      done,
      skipped,
      failed: targets.length - done - skipped,
    });
    if (failures.size) {
      this.batchFailures.set(failures);
      this.batchNotice.set(summary);
    } else {
      this.closeBatchModelSwitch();
      this.showToast(summary, 'success');
    }
  }

  private async restartBatchTarget(
    target: BatchTarget,
    choice: BatchChoice,
    profile: ModelProfile | undefined,
  ): Promise<boolean> {
    const { workspaceId, terminal } = target;
    const { agent } = choice;
    const id = terminal.id;
    const valid = () => {
      const current = this.findTerminal(id);
      return (
        current &&
        !this.remoteConnection.readOnly() &&
        sameBatchTarget(target, {
          ...target,
          workspaceId: current.workspace.id,
          terminal: current.terminal,
        })
      );
    };
    const profiles = this.agents.modelProfiles();
    if (terminal.agentType !== agent || matchesBatchChoice(terminal, choice, profiles) || !valid())
      return false;
    const sourceSession = this.latestNativeSessionIdForTerminal(terminal);
    const oldProfile = runningProfile(terminal, profiles);
    const missingProfile =
      terminal.profileId && terminal.profileId !== CLI_NATIVE_PROFILE_ID && !oldProfile;
    // Amp's --model argument is only supported when starting a new thread.
    const resume =
      agent === 'amp' ||
      ((agent === 'claude' || agent === 'codex') &&
        (missingProfile || !this.sameModelBackend(agent, oldProfile, profile)))
        ? undefined
        : sourceSession;
    let prompt: string | undefined;
    if (!resume) {
      const context = await this.prepareModelHandoff(terminal, agent, sourceSession);
      if (context.hasTranscript || context.hasScrollback) prompt = context.prompt;
      if (!valid()) return false;
    }

    const launch = await prepareModelLaunch(this.agents, target, choice, resume, prompt);
    const previous: BatchChoice = {
      agent,
      profileId: terminal.profileId,
      model: explicitCliModel(terminal.model),
    };
    const restoreLaunch = () => prepareModelLaunch(this.agents, target, previous, sourceSession);
    if (!valid()) {
      // Replace the pending one-shot launch only if this is still the same runtime.
      const current = this.findTerminal(id);
      if (
        current &&
        current.workspace.id === workspaceId &&
        current.terminal.runtimeRevision === terminal.runtimeRevision &&
        !this.remoteConnection.readOnly()
      ) {
        await restoreLaunch();
      }
      return false;
    }
    try {
      await this.terminalGateway.close(id, true);
    } catch (error) {
      await restoreLaunch().catch(() => undefined);
      throw error;
    }

    const model = choice.model || defaultModelLabel(agent, (key) => this.i18n.t(key));
    const current = this.findTerminal(id);
    if (
      !current ||
      !sameBatchTarget(target, {
        ...target,
        workspaceId: current.workspace.id,
        // A deliberate close can deliver an exit event before the IPC reply.
        terminal: { ...current.terminal, status: terminal.status },
      })
    )
      return false;
    this.agentStartup.cancel(id);
    if (
      !this.state.restartTerminalWithProfile(
        id,
        launch.baseCommand ?? launch.command,
        {
          model,
          profileId: choice.profileId,
          mcpProfileId: terminal.mcpProfileId,
          accountProfileId: terminal.accountProfileId,
          preserveNativeSessionId: resume,
        },
        workspaceId,
      )
    )
      return false;

    const replacement = this.findTerminal(id)!.terminal;
    let startedRevision: number;
    try {
      // Inactive projects may have no panel. Start only this PTY; the gateway
      // coalesces a simultaneous panel attach and keeps the workspace focus unchanged.
      const started = await this.terminalGateway.start(replacement, 120, 30, workspaceId);
      startedRevision = started.runtimeRevision;
    } catch (error) {
      const latest = this.findTerminal(id);
      if (
        latest?.workspace.id === workspaceId &&
        latest.terminal.runtimeRevision === replacement.runtimeRevision
      ) {
        try {
          const original = await restoreLaunch();
          const live = this.findTerminal(id);
          if (
            live?.workspace.id === workspaceId &&
            live.terminal.runtimeRevision === replacement.runtimeRevision &&
            this.state.restartTerminalWithProfile(
              id,
              original.baseCommand ?? original.command,
              {
                model: terminal.model,
                profileId: terminal.profileId,
                mcpProfileId: terminal.mcpProfileId,
                accountProfileId: terminal.accountProfileId,
                preserveNativeSessionId: sourceSession,
              },
              workspaceId,
            )
          ) {
            const restored = this.findTerminal(id)!.terminal;
            const result = await this.terminalGateway.start(restored, 120, 30, workspaceId);
            if (result.runtimeRevision === restored.runtimeRevision) {
              this.finishBatchStart(restored, workspaceId);
            }
          }
        } catch (rollback) {
          this.state.markTerminalExited(id, 'FAILED');
          throw new Error(`${this.errorMessage(error)} · ${this.errorMessage(rollback)}`);
        }
      }
      throw error;
    }
    // Another client can create a different PTY first. Do not inject the prompt
    // into it, close it, or report its successful attachment as our switch.
    if (startedRevision !== replacement.runtimeRevision) return false;
    if (!this.finishBatchStart(replacement, workspaceId)) return false;
    if (prompt) {
      this.wireHandoffAfterLaunch(id, agent, prompt, launch, {
        sourceLabel: AGENT_LABELS[agent],
        targetLabel: AGENT_LABELS[agent],
      });
    } else if (agent !== 'grok' && agent !== 'pi' && agent !== 'amp') {
      this.armStartupDialogs(id);
    }
    return true;
  }

  private finishBatchStart(session: TerminalSession, workspaceId: string): boolean {
    const current = this.findTerminal(session.id);
    if (
      current?.workspace.id !== workspaceId ||
      current.terminal.runtimeRevision !== session.runtimeRevision
    )
      return false;
    if (this.state.hasTerminalExited(session.id)) throw new Error(this.i18n.t('batchModel.failed'));
    const status = terminalStatusAfterStart(current.terminal);
    if (status) this.state.updateTerminalStatus(session.id, status);
    return true;
  }

  private prepareModelHandoff(
    terminal: TerminalSession,
    agent: NativeAgentType,
    sessionId?: string,
  ) {
    return this.agents.prepareSessionContextHandoff({
      sourceAgentType: agent,
      targetAgentType: agent,
      nativeSessionId: sessionId,
      sourceAccountProfileId: terminal.accountProfileId,
      sourceTerminalId: terminal.id,
      title: terminal.name,
      projectPath: terminal.workingDirectory,
      branch: terminal.branch,
      sourceModel: terminal.model,
      reason: 'model_switch',
      language: this.i18n.activeLanguage(),
    });
  }

  protected closeModelSwitch(): void {
    this.switchSettingsProfile.set('');
    this.modelSwitchOpen.set(false);
    this.modelSwitchTerminalId.set(null);
    this.modelSwitchAgentType.set(null);
  }

  protected openSwitchSettings(profileId: string, choice: string): void {
    this.switchSettingsProfile.set(choice);
    this.openSettings('models', profileId);
  }

  protected async switchModels(value: ModelSwitchValue): Promise<void> {
    const isClaude = value.agent === 'claude';
    if (this.remoteConnection.readOnly() || this.launchingClaude() || this.launchingCodex()) {
      return;
    }

    const workspace = this.state.activeWorkspace();
    const profile = this.agents.modelProfiles().find((item) => item.id === value.profileId);
    const native = value.profileId === CLI_NATIVE_PROFILE_ID;
    const targetId = this.modelSwitchTerminalId();
    if (!targetId || this.modelSwitchAgentType() !== value.agent) return;
    const terminals = (workspace?.terminals ?? []).filter(
      (terminal) =>
        terminal.agentType === value.agent && terminal.id === targetId,
    );
    if (!workspace || (!native && (!profile || !profileServes(profile, value.agent))) || terminals.length === 0) {
      this.closeModelSwitch();
      this.showToast(
        this.i18n.t(
          terminals.length === 0
            ? isClaude
              ? 'profile.noClaudeTerminals'
              : 'profile.noCodexTerminals'
            : 'profile.notFound',
        ),
      );
      return;
    }
    if (profile && needsCredential(profile, value.agent)) {
      this.openSwitchSettings(profile.id, profile.id);
      return;
    }
    const requestedModel = profile ? profileModel(profile, value.agent) : value.model;
    const model = requestedModel || this.i18n.t(isClaude ? 'terminal.defaultClaudeModel' : 'terminal.defaultCodexModel');
    const targets = terminals.filter(terminal =>
      !matchesRunningModel(terminal.profileId, terminal.model, value.profileId, requestedModel),
    );
    if (!targets.length) {
      this.closeModelSwitch();
      return;
    }

    (isClaude ? this.launchingClaude : this.launchingCodex).set(true);
    try {
      // Build every launch command and context handoff BEFORE touching a PTY. A missing credential
      // or incompatible profile aborts the whole plan with every existing session still running.
      const plans = await Promise.all(
        targets.map(async (terminal) => {
          const sourceSessionId = this.latestNativeSessionIdForTerminal(terminal);
          const oldProfile = runningProfile(terminal, this.agents.modelProfiles());
          const nativeResumeSessionId =
            sourceSessionId &&
            this.sameModelBackend(value.agent, oldProfile, profile)
              ? sourceSessionId
              : undefined;

          let handoff: SessionContextHandoff | null = null;
          if (!nativeResumeSessionId) {
            try {
              handoff = await this.prepareModelHandoff(terminal, value.agent, sourceSessionId);
            } catch {
              handoff = null;
            }
          }

          const usesHandoff = Boolean(handoff && (handoff.hasTranscript || handoff.hasScrollback));
          const initialPrompt = usesHandoff && handoff ? handoff.prompt : undefined;
          const launch = await prepareModelLaunch(
            this.agents,
            { workspaceId: workspace.id, workspaceName: workspace.name, terminal },
            value,
            nativeResumeSessionId,
            initialPrompt,
          );

          return {
            original: { ...terminal },
            nativeResumeSessionId,
            handoff,
            launch,
          };
        }),
      );
      const closed: typeof plans = [];
      let failure: unknown = null;
      let contextPreservedCount = 0;
      for (const plan of plans) {
        try {
          try {
            await this.terminalGateway.close(plan.original.id, true);
          } catch (error) {
            if (this.errorMessage(error) !== `terminal ${plan.original.id} was not found`) {
              throw error;
            }
          }
          closed.push(plan);
          if (
            !this.state.restartTerminalWithProfile(
              plan.original.id,
              plan.launch.baseCommand ?? plan.launch.command,
              {
                model,
                profileId: value.profileId,
                mcpProfileId: isClaude ? plan.original.mcpProfileId : undefined,
                preserveNativeSessionId: plan.nativeResumeSessionId,
              },
            )
          ) {
            throw new Error(
              this.i18n.t('restore.terminalMissing', {
                agent: isClaude ? 'Claude' : 'Codex',
                name: plan.original.name,
              }),
            );
          }
          const usesHandoff = Boolean(
            plan.handoff && (plan.handoff.hasTranscript || plan.handoff.hasScrollback),
          );
          if (usesHandoff && plan.handoff) {
            const label = AGENT_LABELS[value.agent] ?? value.agent;
            this.wireHandoffAfterLaunch(
              plan.original.id,
              value.agent,
              plan.handoff.prompt,
              plan.launch,
              {
                sourceLabel: label,
                targetLabel: label,
              },
            );
            contextPreservedCount += 1;
          } else {
            this.armStartupDialogs(plan.original.id);
            if (plan.nativeResumeSessionId) {
              contextPreservedCount += 1;
            }
          }
        } catch (error) {
          failure = error;
          break;
        }
      }

      let rollbackFailures = 0;
      if (failure) {
        for (const plan of closed.reverse()) {
          try {
            await this.terminalGateway.close(plan.original.id, true).catch(() => undefined);
            if (
              !plan.original.command ||
              !this.state.restartTerminalWithProfile(plan.original.id, plan.original.command, {
                model: plan.original.model,
                profileId: plan.original.profileId,
                mcpProfileId: plan.original.mcpProfileId,
                accountProfileId: plan.original.accountProfileId,
                preserveNativeSessionId: plan.original.nativeSessionId,
              })
            ) {
              rollbackFailures += 1;
            }
          } catch {
            rollbackFailures += 1;
          }
        }
      }
      this.closeModelSwitch();
      this.showToast(
        failure
          ? this.i18n.t('profile.switchPartial', {
              switched: 0,
              failed: targets.length,
              error: `${this.errorMessage(failure)} · ${
                rollbackFailures === 0
                  ? this.i18n.t('profile.rollbackComplete')
                  : this.i18n.t('profile.rollbackPartial', { count: rollbackFailures })
              }`,
            })
          : contextPreservedCount > 0
            ? this.i18n.t('sessionResume.switchedModelWithContext', {
                count: closed.length,
                name: profile?.name || model,
              })
            : this.i18n.t(isClaude ? 'profile.switched' : 'profile.switchedCodex', {
                count: closed.length,
                name: profile?.name || model,
              }),
        failure ? 'attention' : 'success',
      );
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      (isClaude ? this.launchingClaude : this.launchingCodex).set(false);
    }
  }

  private async persistSettingsProfile(
    kind: SettingsProfileKind,
    id: string,
    save: () => Promise<void>,
    message: string,
  ): Promise<void> {
    if (this.profileSaving()) return;
    this.profileSaving.set(true);
    try {
      await save();
      this.profileSaveCompleted.set({ kind, id });
      this.showToast(this.i18n.t(message));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    } finally {
      this.profileSaving.set(false);
    }
  }

  protected async saveModelProfile(input: ModelProfileInput): Promise<void> {
    await this.persistSettingsProfile(
      'models',
      input.id,
      async () => {
        await this.agents.saveModelProfile(input);
        if (this.modelSwitchOpen()) this.switchSettingsProfile.set(input.id);
      },
      'profile.saved',
    );
  }

  /**
   * Takes the user from a launch dialog that found nothing installed to the installer for it.
   *
   * The dialog closes first: it is modal, and leaving it stacked under the settings window would
   * put two dialogs on screen over one decision.
   */
  protected installAgent(agentType: ManagedAgentType): void {
    this.pendingCommonActionLaunch = null;
    this.closeClaudeLaunch();
    this.closeCodexLaunch();
    this.closeOpenCodeLaunch();
    this.closeGrokLaunch();
    this.closePiLaunch();
    this.closeAntigravityLaunch();
    this.closeAmpLaunch();
    this.settingsInitialCliAgent.set(agentType);
    this.openSettings('cli');
  }

  protected openSettings(tab: SettingsTab = 'models', modelProfileId = ''): void {
    this.settingsInitialTab.set(tab);
    this.settingsInitialModelProfileId.set(modelProfileId);
    // Settings is where sign-in states are read and where login is started from, so the list is
    // brought up to date on the way in rather than showing whatever was cached at startup.
    for (const agentType of ACCOUNT_AGENT_TYPES) {
      this.refreshAccountsFor(agentType);
    }
    this.settingsOpen.set(true);
  }

  protected async saveAccountProfile(input: AccountProfileInput): Promise<void> {
    await this.persistSettingsProfile(
      'accounts',
      input.id,
      async () => {
        await this.agents.saveAccountProfile(input);
      },
      'account.saved',
    );
  }

  protected async deleteAccountProfile(profileId: string): Promise<void> {
    if (this.profileDeleting()) return;
    this.profileDeleting.set(true);
    try {
      await this.agents.deleteAccountProfile(profileId);
      this.showToast(this.i18n.t('account.removed'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileDeleting.set(false);
    }
  }

  protected async refreshAccountProfile(profileId: string): Promise<void> {
    try {
      await this.agents.refreshAccountProfile(profileId);
      const profile = this.agents.accountProfiles().find((item) => item.id === profileId);
      this.showToast(profile?.diagnostic ?? this.i18n.t('account.refreshed'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    }
  }

  protected async loginAccount(input: AccountProfileInput): Promise<void> {
    if (this.profileSaving()) return;
    const workspace = this.state.activeWorkspace();
    if (!workspace) {
      this.showToast(this.i18n.t('account.loginWorkspaceRequired'), 'attention');
      return;
    }
    this.profileSaving.set(true);
    const profileId = input.id;
    const terminalId = createId();
    try {
      await this.agents.saveAccountProfile(input);
      this.profileSaveCompleted.set({ kind: 'accounts', id: profileId });
      const profile = this.agents.accountProfiles().find((item) => item.id === profileId);
      if (!profile) throw new Error(this.i18n.t('account.notFound'));
      await this.openAccountLogin(profile, workspace, terminalId);
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileSaving.set(false);
    }
  }

  protected async retryAccountLogin(terminalId: string): Promise<void> {
    if (this.profileSaving() || this.remoteConnection.readOnly()) return;
    const workspace = this.state.workspaces().find((item) => item.terminals.some((terminal) => terminal.id === terminalId));
    const terminal = workspace?.terminals.find((item) => item.id === terminalId);
    if (!workspace || !terminal?.accountLogin || !terminal.accountProfileId) return;
    const profile = this.agents.accountProfiles().find((item) => item.id === terminal.accountProfileId);
    if (!profile) { this.showToast(this.i18n.t('account.notFound'), 'error'); return; }
    this.profileSaving.set(true);
    this.loginFeedback.setPhase(terminalId, 'restarting');
    try {
      await this.openAccountLogin(profile, workspace, createId(), terminalId);
    } catch (error) {
      this.loginFeedback.setPhase(terminalId, 'closed');
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileSaving.set(false);
    }
  }

  private async openAccountLogin(profile: AccountProfile, workspace: Workspace, terminalId: string, previousId?: string): Promise<void> {
    const launch = await this.agents.prepareAccountLogin({ terminalId, workspaceId: workspace.id, accountProfileId: profile.id });
    // Only one live attempt per profile. Other accounts retain their own terminal and feedback.
    const replaced = new Set(this.state.workspaces().flatMap((item) => item.terminals)
      .filter((item) => item.accountLogin && item.accountProfileId === profile.id).map((item) => item.id));
    if (previousId) replaced.add(previousId);
    for (const id of replaced) {
      this.pendingAccountLogins.delete(id);
      try {
        await this.terminalGateway.close(id);
      } catch (error) {
        // A restored login tab may outlive its PTY. It can still start a fresh attempt.
        if (this.errorMessage(error) !== `terminal ${id} was not found`) throw error;
      }
      this.loginFeedback.setPhase(id, 'closed');
    }
    const terminal = this.state.createTerminal({
      id: terminalId, agentType: profile.agentType,
      name: this.i18n.t('account.loginName', { name: profile.name }),
      command: launch.command, accountLogin: true, accountProfileId: profile.id,
      model: this.i18n.t('account.loginModel'), workingDirectory: workspace.projectPath,
    }, workspace.id);
    if (!terminal) throw new Error(this.i18n.t('account.loginWorkspaceRequired'));
    this.loginFeedback.begin(terminalId, this.agents.accountProfiles().find((item) => item.id === profile.id) ?? profile);
    this.settingsOpen.set(false);
    for (const id of replaced) this.removeClosedTerminal(id);
    this.revealCreatedTerminal(terminal.id);
    this.showToast(this.i18n.t('account.loginOpened', { name: profile.name }));
    void this.watchAccountLogin(profile.id, terminalId);
  }

  private async refreshAccountAfterLogin(profileId: string, terminalId: string, successfulExit: boolean): Promise<void> {
    try {
      await this.agents.refreshAccountProfile(profileId);
      // A replaced/closed terminal must never update its successor's feedback.
      const feedback = this.loginFeedback.get(terminalId);
      if (!feedback) return;
      if (feedback.phase === 'success') return;
      const profile = this.agents.accountProfiles().find((item) => item.id === profileId);
      if (successfulExit && this.loginFeedback.confirm(terminalId, !!profile?.authenticated, true)) {
        this.showToast(this.i18n.t('account.loginSucceeded', { name: profile!.name }), 'success');
      } else if (feedback.phase !== 'rejected') {
        this.loginFeedback.setPhase(terminalId, 'closed');
      }
    } catch {
      const phase = this.loginFeedback.get(terminalId)?.phase;
      if (phase && phase !== 'rejected' && phase !== 'success') {
        this.loginFeedback.setPhase(terminalId, 'closed');
      }
    }
  }

  private async watchAccountLogin(profileId: string, terminalId: string): Promise<void> {
    this.pendingAccountLogins.set(terminalId, profileId);
    const deadline = Date.now() + ACCOUNT_LOGIN_POLL_TIMEOUT_MS;
    try {
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, ACCOUNT_LOGIN_POLL_INTERVAL_MS));
        if (this.pendingAccountLogins.get(terminalId) !== profileId) return;
        try { await this.agents.refreshAccountProfile(profileId); } catch { continue; }
        if (this.pendingAccountLogins.get(terminalId) !== profileId) return;
        const profile = this.agents.accountProfiles().find((item) => item.id === profileId);
        if (this.loginFeedback.confirm(terminalId, !!profile?.authenticated)) {
          this.showToast(this.i18n.t('account.loginSucceeded', { name: profile!.name }), 'success');
          return;
        }
      }
      if (this.pendingAccountLogins.get(terminalId) === profileId && this.loginFeedback.get(terminalId)?.phase !== 'rejected') {
        this.loginFeedback.setPhase(terminalId, 'timeout');
      }
    } finally {
      if (this.pendingAccountLogins.get(terminalId) === profileId) this.pendingAccountLogins.delete(terminalId);
    }
  }

  protected async copyAccountConfiguration(request: {
    sourceId: string;
    targetId: string;
  }): Promise<void> {
    try {
      const copied = await this.agents.copyAccountConfiguration(request.sourceId, request.targetId);
      this.showToast(
        copied.length
          ? this.i18n.t('settings.copyConfigDone', { items: copied.join('、') })
          : this.i18n.t('settings.copyConfigEmpty'),
        copied.length ? 'success' : 'attention',
      );
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  protected async deleteModelProfile(profileId: string): Promise<void> {
    if (this.profileDeleting()) return;
    this.profileDeleting.set(true);
    try {
      await this.agents.deleteModelProfile(profileId);
      this.showToast(this.i18n.t('profile.deleted'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileDeleting.set(false);
    }
  }

  protected async saveMcpProfile(input: McpProfileInput): Promise<void> {
    await this.persistSettingsProfile(
      'mcp',
      input.id,
      async () => {
        await this.agents.saveMcpProfile(input);
      },
      'mcp.saved',
    );
  }

  protected async deleteMcpProfile(profileId: string): Promise<void> {
    if (this.profileDeleting()) return;
    this.profileDeleting.set(true);
    try {
      await this.agents.deleteMcpProfile(profileId);
      this.showToast(this.i18n.t('mcp.deleted'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileDeleting.set(false);
    }
  }

  protected async saveNetworkProfile(input: NetworkProfileInput): Promise<void> {
    await this.persistSettingsProfile(
      'network',
      input.id,
      async () => {
        await this.agents.saveNetworkProfile(input);
        this.networkTestResult.set(null);
      },
      'network.saved',
    );
  }

  protected async deleteNetworkProfile(profileId: string): Promise<void> {
    if (this.profileDeleting()) return;
    this.profileDeleting.set(true);
    try {
      await this.agents.deleteNetworkProfile(profileId);
      this.networkTestResult.set(null);
      this.showToast(this.i18n.t('network.deleted'));
    } catch (error) {
      this.showToast(this.errorMessage(error), 'error');
    } finally {
      this.profileDeleting.set(false);
    }
  }

  protected async testNetworkProfile(profileId: string): Promise<void> {
    this.networkTestResult.set(null);
    try {
      const result = await this.agents.testNetworkProfile(profileId);
      this.networkTestResult.set(result);
      this.showToast(result.message);
    } catch (error) {
      const message = this.errorMessage(error);
      this.networkTestResult.set({
        profileId,
        healthy: false,
        target: 'connection',
        message,
        latencyMs: 0,
      });
      this.showToast(message);
    }
  }

  protected async importSystemProxy(): Promise<void> {
    try {
      const discovered = await this.agents.discoverSystemProxy();
      await this.agents.saveNetworkProfile({
        id: createId(),
        name: this.i18n.t('settings.importedSystemProxy'),
        scope: 'global',
        enabled: true,
        isDefault: false,
        httpProxy: discovered.httpProxy,
        httpsProxy: discovered.httpsProxy,
        allProxy: discovered.allProxy,
        noProxy: discovered.noProxy,
        npmStrictSsl: true,
      });
      this.showToast(discovered.diagnostic);
    } catch (error) {
      this.showToast(this.errorMessage(error), 'attention');
    }
  }

  /** Exports every proxy profile to a file the user picks. Passwords are never written. */
  protected async exportNetworkProfiles(): Promise<void> {
    try {
      const result = await this.agents.exportNetworkProfiles();
      if (!result) {
        return;
      }
      this.showToast(this.i18n.t('settings.exportProxyDone', result));
    } catch (error) {
      this.showToast(
        `${this.i18n.t('settings.exportProxyFailed')}: ${this.errorMessage(error)}`,
        'attention',
      );
    }
  }

  /**
   * Imports proxy profiles from an exported file.
   *
   * The toast names how many arrived and which ones still need a password, because the file
   * never carries credentials and those profiles will not authenticate until one is entered.
   */
  protected async importNetworkProfiles(): Promise<void> {
    try {
      const summary = await this.agents.importNetworkProfiles();
      if (!summary) {
        return;
      }
      const parts = [this.i18n.t('settings.importProxyDone', { count: summary.imported })];
      if (summary.needsPassword.length > 0) {
        parts.push(
          this.i18n.t('settings.importProxyNeedsPassword', {
            names: summary.needsPassword.join('、'),
          }),
        );
      }
      if (summary.skipped.length > 0) {
        parts.push(this.i18n.t('settings.importProxySkipped', { count: summary.skipped.length }));
      }
      this.showToast(parts.join(' '), summary.skipped.length > 0 ? 'attention' : 'success');
    } catch (error) {
      this.showToast(
        `${this.i18n.t('settings.importProxyFailed')}: ${this.errorMessage(error)}`,
        'attention',
      );
    }
  }

  protected async detectAgentInstallations(): Promise<void> {
    await Promise.all([
      this.agents.detectClaude(),
      this.agents.detectCodex(),
      this.agents.detectOpenCode(),
      this.agents.detectGrok(),
      this.agents.detectPi(),
      this.agents.detectAntigravity(),
      this.agents.detectKimi(),
      this.agents.detectAmp(),
    ]);
    this.showToast(this.i18n.t('agent.detectionComplete'));
  }

  /**
   * Shows a failure a child has already put into words, such as a terminal link that would not
   * open or full screen the browser refused, where it cannot disturb what an agent draws.
   */
  protected reportFailure(message: string): void {
    this.showToast(message, 'attention');
  }

  /**
   * Surfaces a short message in the bottom-right toast region.
   *
   * Defaults to `success` for the explicit `showToast(...)` call sites and the legacy single-arg
   * usage, which were every one an "operation completed" notice; failures must opt into `error`
   * (or `attention` when the failure is recoverable and the user has something else to do). The
   * tone also drives how long the message stays on screen — errors do not auto-dismiss so the user
   * can read the diagnosis before the action retries.
   */
  protected showToast(
    message: string,
    tone: ToastTone = 'success',
    action?: { label: string; run: () => void },
    floatingMeta?: {
      workspaceId?: string;
      terminalId?: string;
      action?: FloatingNoticeAction;
      skipFloatingFeed?: boolean;
    },
  ): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastTone.set(tone);
    this.toastMessage.set(message);
    this.toastAction.set(action ?? null);
    if (!floatingMeta?.skipFloatingFeed && message.trim()) {
      const now = Date.now();
      const mappedTone =
        tone === 'error' ? 'danger' : tone === 'attention' ? 'attention' : tone === 'info' ? 'info' : 'success';
      this.floatingToastNotices.update((items) => {
        const recentDuplicate = items.find(
          (item) => item.title === message && now - item.createdAt < 2500,
        );
        if (recentDuplicate) return items;
        const entry: FloatingNoticeItem = {
          id: `toast:${now}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'toast',
          tone: mappedTone,
          title: message,
          workspaceId: floatingMeta?.workspaceId,
          terminalId: floatingMeta?.terminalId,
          action: floatingMeta?.action,
          createdAt: now,
        };
        return [entry, ...items].slice(0, 8);
      });
    }
    if (tone === 'error') {
      // Errors wait for explicit dismissal. The `CloseToastRequested` output on the region clears
      // the message; nothing else auto-fires.
      return;
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastMessage.set(null);
      this.toastAction.set(null);
      this.toastTimer = null;
    }, action ? 9_000 : 2_400);
  }

  protected closeToast(): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastMessage.set(null);
    this.toastAction.set(null);
  }

  protected runToastAction(): void {
    const action = this.toastAction();
    this.closeToast();
    action?.run();
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private findTerminal(
    terminalId: string,
  ): { workspace: Workspace; terminal: TerminalSession } | null {
    for (const workspace of this.state.workspaces()) {
      const terminal = workspace.terminals.find((candidate) => candidate.id === terminalId);
      if (terminal) {
        return { workspace, terminal };
      }
    }
    return null;
  }

  private async launchTodoTerminal(
    task: TodoTask,
    prompt: string,
    sessionId?: string,
    continuation = false,
  ): Promise<void> {
    const workspace = this.state.activeWorkspace();
    const project = this.todos.project(task.projectId);
    const workingDirectory = todoWorkingDirectory(task, project);
    // OpenCode, Grok Build, Pi and Antigravity resolve their own models and credentials.
    const isOpenCode = task.agentType === 'opencode';
    const isGrok = task.agentType === 'grok';
    const isPi = task.agentType === 'pi';
    const isAntigravity = task.agentType === 'antigravity';
    const isKimi = task.agentType === 'kimi';
    const usesOwnModel = task.agentType !== 'claude' && task.agentType !== 'codex';
    const profile = this.agents.modelProfiles().find((item) => item.id === task.profileId);
    if (!workspace || workspace.id !== task.workspaceId || !workingDirectory) {
      const message = this.i18n.t('taskFlow.error.workingDirectoryMissing');
      this.todos.setExecutionError(task.id, message);
      this.showToast(message, 'attention');
      return;
    }
    if (!usesOwnModel && !profile) {
      const message = this.i18n.t('taskFlow.error.modelProfileMissing');
      this.todos.setExecutionError(task.id, message);
      this.showToast(message, 'attention');
      return;
    }
    if (profile && !usesOwnModel && needsCredential(profile, task.agentType as AgentProtocol)) {
      this.openModelCredentialSettings(profile.id, profile.name);
      this.todos.setExecutionError(
        task.id,
        this.i18n.t('taskFlow.error.credentialMissing', { name: profile.name }),
      );
      return;
    }

    const accountProfileId = isAccountAgentType(task.agentType)
      ? resolveAccountProfileId(this.agents.accountProfiles(), task.agentType, task.accountProfileId)
      : undefined;

    this.busyTodoTaskId.set(task.id);
    const terminalId = createId();
    const nativeSessionId = isGrok ? (sessionId ?? createId()) : sessionId;
    try {
      await this.assertAgentAvailable(task.agentType);
      const reclaim: BackgroundReclaim =
        task.agentType === 'claude'
          ? await this.reclaimBackgroundSession(sessionId)
          : { proceed: true, forkSession: false };
      if (!reclaim.proceed) {
        return;
      }
      const approvalLevel = reclaim.attachShortId ? undefined :
        (sessionId && this.state.findSessionLaunchProfiles(sessionId, task.agentType)?.approvalLevel)
          || this.approvalSettings.defaultLevel();
      const launch = isOpenCode
        ? await this.agents.prepareOpenCodeLaunch({
            terminalId,
            workspaceId: workspace.id,
            sessionId,
            model: task.modelName || undefined,
            accountProfileId,
            mcpProfileIds: task.mcpProfileIds,
            approvalLevel,
          })
        : isPi
          ? await this.agents.preparePiLaunch({
              terminalId,
              workspaceId: workspace.id,
              sessionId,
              model: task.modelName || undefined,
              accountProfileId,
              approvalLevel,
            })
          : isGrok
            ? await this.agents.prepareGrokLaunch({
                terminalId,
                workspaceId: workspace.id,
                sessionId,
                newSessionId: sessionId ? undefined : nativeSessionId,
                model: task.modelName || undefined,
                accountProfileId,
                approvalLevel,
              })
            : isAntigravity
              ? await this.agents.prepareAntigravityLaunch({
                  terminalId,
                  workspaceId: workspace.id,
                  workingDirectory,
                  sessionId,
                  model:
                    task.modelName === ANTIGRAVITY_DEFAULT_MODEL
                      ? undefined
                      : task.modelName || undefined,
                  approvalLevel,
                })
              : task.agentType === 'amp'
                ? await this.agents.prepareAmpLaunch({
                    terminalId,
                    workspaceId: workspace.id,
                    sessionId,
                    model:
                      task.modelName === AGENT_LABELS.amp ? undefined : task.modelName || undefined,
                    approvalLevel,
                  })
                : isKimi
                  ? await this.agents.prepareKimiLaunch({
                      terminalId,
                      workspaceId: workspace.id,
                      sessionId,
                      model: task.modelName || undefined,
                      accountProfileId,
                      approvalLevel,
                    })
                  : task.agentType === 'codex'
                    ? await this.agents.prepareCodexLaunch({
                        terminalId,
                        workspaceId: workspace.id,
                        sessionId,
                        model: task.modelName || profileModel(profile!, 'codex'),
                        profileId: profile!.id,
                        accountProfileId,
                        mcpProfileIds: task.mcpProfileIds,
                        approvalLevel,
                      })
                    : await this.agents.prepareLaunch({
                        terminalId,
                        workspaceId: workspace.id,
                        sessionId,
                        model: task.modelName || undefined,
                        profileId: profile!.id,
                        accountProfileId,
                        mcpProfileIds: task.mcpProfileIds,
                        approvalLevel,
                        forkSession: reclaim.forkSession,
                        attachShortId: reclaim.attachShortId,
                      });
      const terminal = this.state.createTerminal(
        {
          id: terminalId,
          agentType: task.agentType,
          name: this.i18n.t('taskFlow.terminalName', { title: task.title }),
          command: launch.command,
          model: usesOwnModel
            ? task.modelName || defaultModelLabel(task.agentType, (key) => this.i18n.t(key))
            : task.modelName || profileModel(profile!, task.agentType as AgentProtocol),
          nativeSessionId,
          workingDirectory,
          profileId: profile?.id,
          accountProfileId,
          mcpProfileIds: task.mcpProfileIds,
          approvalLevel,
        },
        workspace.id,
      );
      if (!terminal) {
        throw new Error(this.i18n.t('taskFlow.error.workspaceClosed'));
      }
      const started = this.todos.beginExecution(
        task.id,
        { terminalId, nativeSessionId, accountProfileId },
        continuation,
      );
      if (!started) {
        throw new Error(this.i18n.t('taskFlow.error.taskMissing'));
      }
      this.armTodoPrompt(terminalId, task.id, prompt);
      this.mountWorkspace(workspace.id);
      // Remote panels attach on visibility, and a secondary window mounts only
      // the terminals it has opened. A hidden launcher cannot submit the task.
      if (this.remoteMode || this.paneWindow) this.revealCreatedTerminal(terminalId);
      this.showToast(
        sessionId
          ? this.i18n.t('taskFlow.toast.terminalCreatedResuming', { title: task.title })
          : this.i18n.t('taskFlow.toast.terminalCreated', { name: terminal.name }),
      );
    } catch (error) {
      this.agentStartup.cancel(terminalId);
      const message = this.errorMessage(error);
      this.todos.setExecutionError(task.id, message);
      this.showToast(message, 'attention');
    } finally {
      this.busyTodoTaskId.set(null);
    }
  }

  private async runTodoInExistingTerminal(
    task: TodoTask,
    prompt: string,
    located: { workspace: Workspace; terminal: TerminalSession },
    continuation = false,
  ): Promise<void> {
    const terminal = located.terminal;
    const terminalIsOccupied = this.todos
      .tasksFor(located.workspace.id)
      .some(
        (candidate) =>
          candidate.id !== task.id &&
          candidate.stage === 'executing' &&
          candidate.terminalId === terminal.id,
      );
    let unavailableReasonKey = '';
    if (located.workspace.id !== task.workspaceId) {
      unavailableReasonKey = 'taskFlow.error.terminalOutsideWorkspace';
    } else if (!isReusableTodoTerminal(terminal)) {
      unavailableReasonKey = 'taskFlow.error.terminalUnavailable';
    } else if (this.agentStartup.awaitingTerminalIds().includes(terminal.id)) {
      unavailableReasonKey = 'taskFlow.error.terminalStarting';
    } else if (terminal.agentType !== task.agentType) {
      unavailableReasonKey = 'taskFlow.error.agentTypeMismatch';
    } else if (terminalIsOccupied) {
      unavailableReasonKey = 'taskFlow.error.terminalBusy';
    }
    if (unavailableReasonKey) {
      const message = this.i18n.t(unavailableReasonKey);
      this.todos.setExecutionError(task.id, message);
      this.showToast(message, 'attention');
      return;
    }

    this.busyTodoTaskId.set(task.id);
    try {
      this.todos.beginExecution(
        task.id,
        {
          terminalId: terminal.id,
          nativeSessionId: terminal.nativeSessionId,
          accountProfileId: terminal.accountProfileId,
        },
        continuation,
      );
      await this.submitTodoPrompt(task.id, terminal.id, prompt);
      this.state.updateTerminalStatus(terminal.id, 'THINKING');
      this.todos.handleTerminalStatus(terminal.id, 'THINKING');
      this.showToast(this.i18n.t('taskFlow.toast.taskSent', { name: terminal.name }));
    } catch (error) {
      const message = this.errorMessage(error);
      this.todos.setExecutionError(task.id, message, terminal.id);
      this.showToast(message, 'attention');
    } finally {
      this.busyTodoTaskId.set(null);
    }
  }

  private async assertAgentAvailable(agentType: TodoTask['agentType']): Promise<void> {
    if (!hasBackend()) return;
    if (agentType === 'claude') {
      if (!this.agents.installation()) await this.agents.detectClaude();
      const installation = this.agents.installation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.claudeNotDetected'));
      }
      return;
    }
    if (agentType === 'opencode') {
      if (!this.agents.openCodeInstallation()) await this.agents.detectOpenCode();
      const installation = this.agents.openCodeInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.openCodeNotDetected'));
      }
      return;
    }
    if (agentType === 'pi') {
      if (!this.agents.piInstallation()) await this.agents.detectPi();
      const installation = this.agents.piInstallation();
      if (!installation?.healthy)
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.piNotDetected'));
      return;
    }
    if (agentType === 'grok') {
      if (!this.agents.grokInstallation()) await this.agents.detectGrok();
      const installation = this.agents.grokInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.grokNotDetected'));
      }
      return;
    }
    if (agentType === 'antigravity') {
      if (!this.agents.antigravityInstallation()) await this.agents.detectAntigravity();
      const installation = this.agents.antigravityInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.antigravityNotDetected'));
      }
      return;
    }
    if (agentType === 'amp') {
      if (!this.agents.ampInstallation()) await this.agents.detectAmp();
      const installation = this.agents.ampInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.ampNotDetected'));
      }
      return;
    }
    if (agentType === 'kimi') {
      if (!this.agents.kimiInstallation()) await this.agents.detectKimi();
      const installation = this.agents.kimiInstallation();
      if (!installation?.healthy) {
        throw new Error(installation?.diagnostic ?? this.i18n.t('common.kimiNotDetected'));
      }
      return;
    }
    if (!this.agents.codexInstallation()) await this.agents.detectCodex();
    const installation = this.agents.codexInstallation();
    if (!installation?.healthy) {
      throw new Error(installation?.diagnostic ?? this.i18n.t('common.codexNotDetected'));
    }
  }

  /**
   * Claude Code and Codex CLI both open on a folder-trust dialog, so the prompt has to wait until
   * the startup dialogs are answered and the agent's input is actually listening. Claude's screen
   * preselects "No, exit", so answering it means moving the highlight onto the option that grants
   * trust rather than accepting whatever is highlighted.
   */
  /**
   * Answers the dialogs an agent opens on, for a terminal that carries no prompt to send.
   *
   * Claude and Codex both start on a folder-trust screen, and Claude's preselects "No, exit".
   * That decision is recorded per config directory, so a workspace already trusted under one
   * account is asked about again under another — which looks like the agent refusing to start
   * with the account that was picked. Task dispatch has always answered these; a plain launch
   * needs the same, only without a prompt to submit afterwards.
   */
  private armStartupDialogs(
    terminalId: string,
    gitTask: GitTask | null = null,
    initialPrompt?: string,
    handoff?: { startedAt: number; target: string },
  ): void {
    const located = this.findTerminal(terminalId);
    if (!located) return;
    let revision = located.terminal.runtimeRevision ?? 0;
    let pendingInitialPrompt = false;
    const resumeRecognition = !gitTask && this.pendingCommonActionLaunch === located.workspace.id;
    const requestId = resumeRecognition
      ? this.commonActions.beginRecognition(located.workspace.id, terminalId, 'starting')
      : undefined;
    if (resumeRecognition) {
      this.pendingCommonActionLaunch = null;
      this.openWorkspaceTool('common-actions');
    }
    const isOpenCode = located.terminal.agentType === 'opencode';
    const isCurrent = this.agentStartup.arm(terminalId, {
      handoff: handoff && { ...handoff, embedded: true },
      initialPrompt,
      afterCodexUpdate: (next, handled) => {
        revision = next;
        pendingInitialPrompt = !!initialPrompt && !handled;
      },
      confirm: (writes) => this.writeTerminalSequence(terminalId, writes, isCurrent),
      submit: gitTask
        ? () => this.submitGitTask(gitTask, terminalId, revision)
        : requestId
          ? () => this.submitCommonActionRecognition(located.workspace.id, terminalId, requestId, revision)
          : async () => {
              if (!pendingInitialPrompt || !initialPrompt || !isCurrent()) return;
              this.promptRecipient(terminalId, revision, located.workspace.id);
              await this.deliverTerminalPrompt(
                terminalId,
                generatedAgentPrompt('codex', initialPrompt),
                true,
                isCurrent,
              );
            },
      shouldRetryAfterSubmit:
        requestId && isOpenCode
          ? (frame) => this.shouldRetryOpenCodePrompt(terminalId, frame)
          : undefined,
      onFailed: (message) => {
        if (gitTask || initialPrompt) this.showToast(message, 'attention');
        if (requestId) this.commonActions.updateRecognition(located.workspace.id, requestId, { waiting: false, error: message });
      },
    });
    if (['RUNNING', 'IDLE'].includes(this.findTerminal(terminalId)?.terminal.status ?? '')) {
      this.agentStartup.markRuntimeStarted(terminalId);
    }
  }

  /**
   * Resolves the terminal's current native session ID, falling back to the latest hook event for
   * that terminal when hooks arrived just before state persisted it.
   */
  private latestNativeSessionIdForTerminal(terminal: TerminalSession): string | undefined {
    const direct = terminal.nativeSessionId?.trim();
    if (direct) return direct;
    return this.agents
      .events()
      .find(
        (event) =>
          event.terminalId === terminal.id &&
          event.agentType === terminal.agentType &&
          matchesAgentRuntime(event, terminal.runtimeRevision) &&
          Boolean(event.nativeSessionId?.trim()),
      )
      ?.nativeSessionId?.trim();
  }

  /**
   * Same API endpoint (both native official or same custom base URL) means the CLI can safely
   * `--resume` its native transcript with a different model; across different providers we export
   * and hand off clean Markdown history instead to avoid foreign thinking-signature rejections.
   */
  private sameModelBackend(
    agent: AgentProtocol,
    oldProfile: ModelProfile | undefined,
    newProfile: ModelProfile | undefined,
  ): boolean {
    const normalize = (url?: string) => (url ?? '').trim().replace(/\/+$/, '').toLowerCase();
    const oldUrl = normalize(agent === 'claude' ? oldProfile?.claudeBaseUrl : oldProfile?.codexBaseUrl);
    const newUrl = normalize(agent === 'claude' ? newProfile?.claudeBaseUrl : newProfile?.codexBaseUrl);
    return oldUrl === newUrl;
  }

  /** Falls back to PTY input when the backend could not prepare a native initial prompt. */
  private wireHandoffAfterLaunch(
    terminalId: string,
    targetAgent: string,
    prompt: string,
    launch: { initialPromptHandled?: boolean },
    labels: { sourceLabel: string; targetLabel: string; startedAt?: number },
  ): void {
    if (launch.initialPromptHandled) {
      const located = this.findTerminal(terminalId);
      if (located) {
        this.rememberPromptDraft(located.workspace, located.terminal, prompt);
      }
      if (targetAgent !== 'grok' && targetAgent !== 'pi' && targetAgent !== 'amp') {
        this.armStartupDialogs(terminalId, null, targetAgent === 'codex' ? prompt : undefined, {
          startedAt: labels.startedAt ?? Date.now(), target: labels.targetLabel,
        });
      }
      return;
    }
    this.armContextHandoffPrompt(terminalId, prompt, labels);
  }

  /**
   * Waits for a freshly launched or restarted Agent CLI to finish startup dialogs and become
   * input-ready, then delivers the exported session context handoff prompt automatically.
   */
  private armContextHandoffPrompt(
    terminalId: string,
    prompt: string,
    labels: { sourceLabel: string; targetLabel: string; startedAt?: number },
  ): void {
    const target = this.findTerminal(terminalId);
    if (!target) return;
    const agent = target.terminal.agentType;
    let runtimeRevision = target.terminal.runtimeRevision ?? 0;
    const message = generatedAgentPrompt(agent, prompt);
    const checkTarget = (): boolean => {
      if (!isCurrent()) return false;
      this.promptRecipient(terminalId, runtimeRevision, target.workspace.id);
      return true;
    };
    const isOpenCode = agent === 'opencode';
    const isCurrent = this.agentStartup.arm(terminalId, {
      handoff: { startedAt: labels.startedAt ?? Date.now(), target: labels.targetLabel, embedded: false },
      afterCodexUpdate: (next) => { runtimeRevision = next; },
      startupError: agent === 'amp' ? (frame) => this.ampStartupMessage(frame) : undefined,
      confirm: (writes) => this.writeTerminalSequence(terminalId, writes, checkTarget),
      submit: async () => {
        if (!checkTarget()) return;
        this.rememberPromptDraft(target.workspace, target.terminal, message);
        await this.deliverTerminalPrompt(terminalId, message, true, isCurrent);
        if (!checkTarget()) return;
        this.promptAssets.captureInput(target.workspace, target.terminal, '\r');
        this.state.updateTerminalStatus(terminalId, 'THINKING');
        this.showToast(
          this.i18n.t('sessionResume.handoffSent', {
            source: labels.sourceLabel,
            target: labels.targetLabel,
          }),
        );
      },
      shouldRetryAfterSubmit: isOpenCode
        ? (frame) => this.shouldRetryOpenCodePrompt(terminalId, frame)
        : undefined,
      onFailed: (message) => {
        this.showToast(
          this.i18n.t('sessionResume.handoffFailed', {
            target: labels.targetLabel,
            error: message,
          }),
          'attention',
        );
      },
    });
    if (['RUNNING', 'IDLE'].includes(this.findTerminal(terminalId)?.terminal.status ?? '')) {
      this.agentStartup.markRuntimeStarted(terminalId);
    }
  }

  private armTodoPrompt(terminalId: string, taskId: string, prompt: string): void {
    const agent = this.findTerminal(terminalId)?.terminal.agentType;
    const isOpenCode = agent === 'opencode';
    this.agentStartup.arm(terminalId, {
      startupError: agent === 'amp' ? (frame) => this.ampStartupMessage(frame) : undefined,
      confirm: (writes) => this.writeTerminalSequence(terminalId, writes),
      submit: () => this.submitTodoPrompt(taskId, terminalId, prompt),
      shouldRetryAfterSubmit: isOpenCode
        ? (frame) => this.shouldRetryOpenCodePrompt(terminalId, frame)
        : undefined,
      onFailed: (message) => {
        this.todos.setExecutionError(taskId, message, terminalId);
        this.showToast(this.i18n.t('taskFlow.toast.sendFailed', { error: message }), 'attention');
      },
    });
    // An already-started process may have emitted RUNNING or Codex's IDLE before this was armed.
    if (['RUNNING', 'IDLE'].includes(this.findTerminal(terminalId)?.terminal.status ?? '')) {
      this.agentStartup.markRuntimeStarted(terminalId);
    }
  }

  private shouldRetryOpenCodePrompt(terminalId: string, frame: string): boolean {
    const located = this.findTerminal(terminalId);
    if (!located || located.terminal.agentType !== 'opencode') return false;
    if (!['STARTING', 'RUNNING', 'IDLE'].includes(located.terminal.status)) return false;
    return isOpenCodeComposerIdle(frame);
  }

  private async submitTodoPrompt(
    taskId: string,
    terminalId: string,
    prompt: string,
  ): Promise<void> {
    if (!this.todos.markPromptSending(taskId, terminalId)) {
      throw new Error(this.i18n.t('taskFlow.error.taskReassigned'));
    }
    const located = this.findTerminal(terminalId);
    if (!located) {
      throw new Error(this.i18n.t('taskFlow.error.terminalClosedBeforeSend'));
    }
    this.rememberPromptDraft(located.workspace, located.terminal, prompt);
    await this.deliverTerminalPrompt(terminalId, prompt, true);
    this.promptAssets.captureInput(located.workspace, located.terminal, '\r');
    if (!this.todos.markPromptDelivered(taskId, terminalId)) {
      throw new Error(this.i18n.t('taskFlow.error.deliveryUnconfirmed'));
    }
  }

  /**
   * The draft is only a crash-recovery copy of what was handed to the agent, so failing to store
   * it must never cancel the delivery it exists to back up.
   */
  private rememberPromptDraft(
    workspace: Workspace,
    terminal: TerminalSession,
    content: string,
  ): void {
    void this.promptAssets.setDraft(workspace, terminal, content).catch(() => undefined);
  }

  private ampStartupMessage(frame: string): string | undefined {
    const key = ampStartupError(frame);
    return key && this.i18n.t(key);
  }

  /** A delayed Enter must never land in a restarted terminal, login prompt or shell. */
  private promptRecipient(terminalId: string, revision: number, workspaceId: string) {
    const target = this.findTerminal(terminalId);
    if (!target || target.workspace.id !== workspaceId || this.remoteConnection.readOnly() ||
        (target.terminal.runtimeRevision ?? 0) !== revision || this.state.hasTerminalExited(terminalId) ||
        target.terminal.accountLogin || target.terminal.agentType === 'shell' || this.codexUpdates.current(target.terminal) ||
        ['STOPPED', 'FAILED', 'DISCONNECTED', 'WAITING_APPROVAL'].includes(target.terminal.status)) {
      throw new Error(this.i18n.t('terminalPrompt.unavailable'));
    }
    return target;
  }

  private async deliverTerminalPrompt(
    terminalId: string,
    content: string,
    submit: boolean,
    beforeWrite?: () => boolean | void,
  ): Promise<void> {
    // Reused terminals can already be waiting for login before a task is assigned.
    const target = this.findTerminal(terminalId);
    if (!target) throw new Error(this.i18n.t('terminalPrompt.unavailable'));
    const { terminal, workspace } = target;
    if (terminal.agentType === 'amp' && !terminal.nativeSessionId) {
      const output = await this.terminalGateway.readScreenPreview(terminalId);
      const message = this.ampStartupMessage(normalizeStartupFrame('', output ?? ''));
      if (message) throw new Error(message);
    }
    const paste = terminal.agentType === 'codex' && submit && content.length >= CODEX_LONG_PROMPT_CHARS
      ? new CodexPromptPaste(content) : undefined;
    const checkTarget = () => {
      if (beforeWrite?.() === false) return false;
      if (submit) this.promptRecipient(terminalId, terminal.runtimeRevision ?? 0, workspace.id);
      return true;
    };
    return this.writeTerminalSequence(terminalId, terminalPromptWrites(content, submit), checkTarget, paste);
  }

  /** @see terminalPromptWrites for why the keys cannot travel in a single write. */
  private async writeTerminalSequence(
    terminalId: string,
    writes: readonly string[],
    beforeWrite?: () => boolean | void,
    paste?: CodexPromptPaste,
  ): Promise<void> {
    if (paste) this.pendingCodexPastes.set(terminalId, paste);
    try {
      for (const [index, data] of writes.entries()) {
        if (beforeWrite?.() === false || paste?.state === 'submitted') return;
        if (paste && (paste.state === 'interrupted' || this.pendingCodexPastes.get(terminalId) !== paste)) {
          throw new Error(this.i18n.t('terminalPrompt.inputChanged'));
        }
        const pasting = data.startsWith(BRACKETED_PASTE_START);
        // A live PTY can echo before the IPC call resolves.
        if (pasting) paste?.beginPaste();
        await this.writeToTerminal(terminalId, data);
        if (index + 1 === writes.length) return;
        const delay = this.settleTerminalInput(pasting ? TERMINAL_PASTE_SETTLE_MS : TERMINAL_INPUT_SETTLE_MS);
        if (pasting && paste) await Promise.all([delay, paste.settle()]);
        else await delay;
      }
    } finally {
      if (paste && this.pendingCodexPastes.get(terminalId) === paste) this.pendingCodexPastes.delete(terminalId);
    }
  }

  private settleTerminalInput(delay = TERMINAL_INPUT_SETTLE_MS): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, delay));
  }

  private async writeToTerminal(terminalId: string, data: string): Promise<void> {
    const located = this.findTerminal(terminalId);
    if (!located) {
      throw new Error(this.i18n.t('taskFlow.error.terminalClosedBeforeSend'));
    }
    await this.terminalGateway.write(located.terminal, data);
  }

  private initialTodoPrompt(task: TodoTask): string {
    const project = this.todos.project(task.projectId);
    return [
      this.i18n.t('taskFlow.prompt.initialIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.project', {
        name: project?.name ?? this.i18n.t('taskFlow.prompt.currentProject'),
      }),
      this.i18n.t('taskFlow.prompt.workingDirectory', {
        path: todoWorkingDirectory(task, project),
      }),
      task.description
        ? this.i18n.t('taskFlow.prompt.description', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.acceptanceCriteria', { criteria: task.acceptanceCriteria })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.initialClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  /** What a run that was stopped by hand is told when the user picks it back up. */
  private resumeTodoPrompt(task: TodoTask): string {
    return [
      this.i18n.t('taskFlow.prompt.resumeIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      task.description
        ? this.i18n.t('taskFlow.prompt.description', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.acceptanceCriteria', { criteria: task.acceptanceCriteria })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.resumeClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  /** What the agent hears when the task it is working on gains new requirements. */
  private amendmentTodoPrompt(task: TodoTask, instruction: string): string {
    return [
      this.i18n.t('taskFlow.prompt.amendmentIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.instruction', { instruction: instruction.trim() }),
      task.description
        ? this.i18n.t('taskFlow.prompt.updatedDescription', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.updatedAcceptanceCriteria', {
            criteria: task.acceptanceCriteria,
          })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.amendmentClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  private continuationTodoPrompt(task: TodoTask, feedback: string): string {
    return [
      this.i18n.t('taskFlow.prompt.rejectionIntro'),
      '',
      this.i18n.t('taskFlow.prompt.task', { title: task.title }),
      this.i18n.t('taskFlow.prompt.feedback', { feedback: feedback.trim() }),
      task.description
        ? this.i18n.t('taskFlow.prompt.updatedDescription', { description: task.description })
        : '',
      task.acceptanceCriteria
        ? this.i18n.t('taskFlow.prompt.updatedAcceptanceCriteria', {
            criteria: task.acceptanceCriteria,
          })
        : '',
      '',
      this.i18n.t('taskFlow.prompt.rejectionClosing'),
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  private storePreference(key: string, value: boolean | number | string): void {
    try {
      window.localStorage.setItem(key, String(value));
    } catch {
      // Persistence is optional in restricted webviews and test environments.
    }
  }

  protected async changeLaunchDirectory(): Promise<void> {
    const selected = await this.selectTerminalDirectory();
    if (selected) this.selectedTerminalDirectory.set(selected);
  }

  private async selectTerminalDirectory(): Promise<string | null> {
    const workspace = this.state.activeWorkspace();
    if (!workspace) {
      return null;
    }

    try {
      return await this.directoryPicker.select(workspace.projectPath);
    } catch (error) {
      this.showToast(
        this.i18n.t('terminal.selectDirectoryFailed', { error: this.errorMessage(error) }),
      );
      return null;
    }
  }

  private openModelCredentialSettings(profileId: string, profileName: string): void {
    this.claudeLaunchOpen.set(false);
    this.closeCodexLaunch();
    this.openCodeLaunchOpen.set(false);
    this.closeModelSwitch();
    this.selectedTerminalDirectory.set(null);
    this.openSettings('models', profileId);
    this.showToast(this.i18n.t('profile.credentialRequired', { name: profileName }), 'attention');
  }

  /**
   * Registers the task-flow wording, loading it on demand to keep it out of the initial bundle.
   *
   * The load is shared by every caller. A failed load is forgotten so the next task action retries
   * it instead of failing forever on a chunk that could not be fetched once.
   */
  private loadTodoTranslations(): Promise<void> {
    this.todoTranslations ??= import('./core/i18n/todo.i18n').then(
      ({ registerTodoTranslations }) => registerTodoTranslations(),
      (error: unknown) => {
        this.todoTranslations = undefined;
        throw error;
      },
    );
    return this.todoTranslations;
  }

  private async initializePane(target: PaneTarget): Promise<void> {
    await this.state.initialize();
    const id = target.workspaceId;
    if (id) this.state.selectWorkspace(id);
    const workspace = this.state.activeWorkspace();
    if (workspace?.id !== id && !(target.kind === 'tool' && target.tool === 'sessions' && !id)) {
      this.paneState.set('unavailable');
      return;
    }
    if (target.kind === 'terminal') {
      if (!workspace?.terminals.some(t => t.id === target.terminalId)) {
        this.paneState.set('unavailable');
        return;
      }
      this.selectTerminal(target.terminalId);
    } else if (target.kind === 'preview' && id) {
      if (target.url) this.preview.openUrl(target.url, id);
      else if (target.outsideProject && (target.path || target.directory)) {
        await this.preview
          .openUserPath(id, target.path || target.directory!, {
            line: target.line,
            column: target.column,
          })
          .catch(() => {});
      } else if (target.path) {
        await this.preview.openFile(id, target.path, undefined, target.line, target.column).catch(() => {});
      } else await this.preview.browse(id, target.directory);
      this.workspaceView.set('preview');
    } else if (target.kind === 'tool') {
      await Promise.all([
        this.agents.initialize({ secondary: true }),
        this.promptAssets.initialize(),
        target.tool === 'tasks' && this.todos.initialize(this.state.workspaces(), { secondary: true }),
        target.tool === 'sessions' && this.handoffs.initialize(),
      ]);
      this.openWorkspaceTool(target.tool);
    }
    this.restoreReady.set(true);
    this.paneState.set('ready');
  }

  /** A task-store outage must not block PTY restoration. Retrying the board
   * never launches the terminals or installs the app's listeners again. */
  private async loadTaskBoards(): Promise<void> {
    try {
      await this.todos.initialize(this.state.workspaces());
      this.todos.reconcileTerminals(this.state.workspaces());
      this.sourceError.set(null);
    } catch (error) {
      if (!this.workCenterEnabled) throw error;
      this.sourceError.set('tasks');
    }
  }

  protected async retryWorkCenter(): Promise<void> {
    if (!this.workCenterEnabled || this.workRetrying()) return;
    this.workRetrying.set(true);
    try {
      if (this.sourceError() === 'workspaces') await this.startWorkbench();
      else if (this.sourceError() === 'tasks') await this.loadTaskBoards();
      else await this.todos.retryWorkCenterSources(this.state.workspaces);
    } catch {
      this.showToast(this.i18n.t('workCenter.unavailable'), 'attention');
    } finally {
      this.workRetrying.set(false);
    }
  }

  private async initialize(): Promise<void> {
    // Remote views render the desktop's terminal grid, which their own window may be too narrow
    // for, so styling needs to know which kind of client this is.
    document.documentElement.dataset['runtime'] = runtimeMode();
    if (runtimeMode() !== 'desktop') {
      // Loaded on demand to keep it out of the desktop bundle. It tracks for the life of the page,
      // which is the life of this root component, so there is nothing to stop.
      void import('./core/services/visual-viewport').then(({ trackVisualViewport }) =>
        trackVisualViewport(document.documentElement),
      );
    }
    // Started now so the task-flow wording is in place before anyone opens the board; the task
    // actions still await it, because a prompt must never reach an agent as raw keys.
    void this.loadTodoTranslations();
    // On a fresh browser there is no credential yet. A rejected first call
    // would leave the workspace empty even after the user enters a valid token.
    if (this.remoteMode) await this.remoteConnection.whenReady();
    await this.approvalSettings.initialSync;
    if (this.paneWindow) {
      const target = await this.paneWindow.target;
      if (!target || this.remoteConnection.readOnly()) {
        this.paneState.set('unavailable');
        return;
      }
      await this.initializePane(target);
      return;
    }
    if (hasBackend()) this.modelCatalog.initialize();
    await this.startWorkbench();
  }

  private async startWorkbench(): Promise<void> {
    try {
      await this.state.initialize();
    } catch (error) {
      if (!this.workCenterEnabled) throw error;
      this.sourceError.set('workspaces');
      return;
    }
    this.sourceError.set(null);
    if (this.remoteConnection.readOnly()) {
      this.workspacesLoaded.set(true);
      return;
    }
    if (runtimeMode() === 'desktop') {
      // Expose queued tabs before Work Center loads. Admission still waits for agent initialization.
      const restored = this.state.workspaces().flatMap(w => w.terminals).filter(t =>
        t.status === 'STARTING' && !t.commonActionId && !this.state.isAdoptedTerminal(t.id),
      );
      this.restore.begin(restored, terminal => this.prepareRestoredTerminal(terminal));
    }
    await this.loadTaskBoards();
    this.workspacesLoaded.set(true);
    await Promise.all([
      this.agents.initialize(),
      this.promptAssets.initialize(),
      this.handoffs.initialize(),
    ]);
    if (runtimeMode() === 'desktop') {
      effect(() => {
        const workspaces = this.state.workspaces();
        const workspace = this.state.activeWorkspace();
        const terminalView = this.workspaceView() === 'terminal';
        const visible = this.visibleTerminalIds();
        const active = terminalView ? this.activeTerminalId() : null;
        untracked(() => this.restore.update(workspaces, workspace, visible, active));
      }, { injector: this.injector });
      this.restoreReady.set(true);
    } else {
      await this.refreshRestoredClaudeLaunches();
      await this.refreshRestoredCodexLaunches();
      await this.refreshRestoredOpenCodeLaunches();
      await this.refreshRestoredNativeModelLaunches('grok');
      await this.refreshRestoredNativeModelLaunches('pi');
      await this.refreshRestoredNativeModelLaunches('antigravity');
      await this.refreshRestoredNativeModelLaunches('kimi');
      await this.refreshRestoredNativeModelLaunches('amp');
    }
    this.mountWorkspace(this.state.activeWorkspace()?.id);
    const recoveredDraft = this.state.activeTerminal()
      ? this.promptAssets.draftForTerminal(this.state.activeTerminal()!.id)
      : undefined;
    if (recoveredDraft) {
      this.showToast(this.i18n.t('prompt.recovered'));
    }
    void this.notifyWhenUpdateAvailable();
    if (runtimeMode() === 'desktop') {
      const { ThirdPartyNotificationsService } =
        await import('./core/services/third-party-notifications.service');
      try {
        await this.injector.get(ThirdPartyNotificationsService).initialize();
      } catch (error) {
        this.showToast('第三方通知总开关读取失败：' + String(error), 'attention');
      }
      const { WechatNotificationsService } =
        await import('./core/services/wechat-notifications.service');
      const wechat = this.injector.get(WechatNotificationsService);
      try {
        await wechat.initialize();
      } catch (error) {
        wechat.error.set(String(error));
      }
      effect(
        () => {
          wechat.observe(this.state.workspaces(), this.todos.snapshots(), this.agents.events());
        },
        { injector: this.injector },
      );
      let previousWechatError = '';
      effect(
        () => {
          const error = wechat.error();
          if (error && error !== previousWechatError)
            this.showToast('微信通知未确认发送：' + error, 'attention');
          previousWechatError = error;
        },
        { injector: this.injector },
      );
      const { McpDesktopService, mcpPreferenceActions } =
        await import('./core/services/mcp-desktop.service');
      await this.injector.get(McpDesktopService).start({
        terminalCreated: (workspaceId, terminalId) => {
          this.selectWorkspace(workspaceId);
          this.revealCreatedTerminal(terminalId);
        },
        terminalClosed: (terminalId) => this.removeClosedTerminal(terminalId),
        selectTaskWorkspace: (workspaceId) => this.selectWorkspace(workspaceId),
        taskLaunchBusy: () => !!this.busyTodoTaskId(),
        executeTask: (taskId) => this.executeTodoTask(taskId),
        resumeTask: (taskId) => this.resumeTodoTask(taskId),
        stopTask: (taskId) => this.interruptTodoTask(taskId),
        ...mcpPreferenceActions({
          i18n: this.i18n,
          terminalFontSize: this.terminalFontSize,
          terminalFontName: this.terminalFontName,
          inspectorOpen: this.inspectorOpen,
          workspaceSidebarOpen: this.workspaceSidebarOpen,
        }),
      });
    }
  }

  /**
   * Surfaces a published update once per version, then keeps checking periodically so a window
   * left open for days still learns about a release.
   *
   * The checks stay silent on failure: a machine that cannot reach GitHub never sees an error
   * it did not ask for.
   */
  private async notifyWhenUpdateAvailable(): Promise<void> {
    await this.updates.checkOnStartup();
    if (this.updates.shouldNotify()) {
      const result = this.updates.result();
      if (result) {
        this.announceUpdate(result);
      }
    }
    this.updates.startPeriodicChecks((result) => this.announceUpdate(result));
  }

  /**
   * Announces a release through both an in-app toast and a desktop notification, because a
   * periodic check usually fires while the user is working in another window.
   */
  private announceUpdate(result: UpdateCheck): void {
    const title = this.i18n.t('update.available', { version: result.latestVersion });
    this.showToast(title, 'attention', {
      label: this.i18n.t('update.view'),
      run: () => this.openUpdates(),
    });
    void this.desktopNotifications
      .notifyMessage(
        title,
        this.i18n.t('update.availableBody', {
          current: result.currentVersion,
          latest: result.latestVersion,
        }),
      )
      .catch(() => undefined);
    // Announcing once per version keeps a long session from repeating the same prompt.
    this.updates.dismissCurrentResult();
  }

  private async prepareRestoredTerminal(terminal: TerminalSession): Promise<boolean> {
    // A second client may have started the saved session while this tab was waiting.
    const revision = (await this.terminalGateway.liveTerminals()).get(terminal.id);
    const current = this.findTerminal(terminal.id)?.terminal;
    if (!current || current.runtimeRevision !== terminal.runtimeRevision) return false;
    if (revision !== undefined) {
      this.state.adoptTerminalRuntime(terminal.id, revision);
      return true;
    }
    if (current.accountLogin || current.agentType === 'shell') return true;
    switch (current.agentType) {
      case 'claude': return this.refreshRestoredClaudeLaunches(current);
      case 'codex': return this.refreshRestoredCodexLaunches(current);
      case 'opencode': return this.refreshRestoredOpenCodeLaunches(current);
      default: return this.refreshRestoredNativeModelLaunches(current.agentType, current);
    }
  }

  private reportRestoreFailures(results: PromiseSettledResult<unknown>[], key: string, agent = ''): number {
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) {
      const summary = this.i18n.t(key, { agent, count: failed.length });
      const reason = this.errorMessage(failed[0].reason);
      this.showToast([summary, reason].filter(Boolean).join(' '), 'attention');
    }
    return failed.length;
  }

  private restoredTerminals(agentType: AgentType, requested?: TerminalSession) {
    return this.state.workspaces().flatMap(workspace => workspace.terminals
      .filter(t => t.agentType === agentType && (!requested || t.id === requested.id))
      .filter(t => !this.state.isAdoptedTerminal(t.id))
      .map(terminal => ({ workspaceId: workspace.id, terminal })));
  }

  private restoredClaudeSessionId(workspaceId: string, terminal: TerminalSession) {
    const task = this.todos.tasksFor(workspaceId).find(item => item.terminalId === terminal.id);
    return task
      ? compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events())
      : compatibleNativeSessionId(
          'claude', terminal.nativeSessionId, undefined, this.agents.sessions(), this.agents.events(),
        );
  }

  /** A batch shares a single CLI listing and one decision about busy sessions. Never stop an
   * idle session from an earlier listing: it may have become busy while its tab was waiting. */
  private async restoredClaudePlan(
    workspaceId: string, terminal: TerminalSession, sessionId?: string,
  ): Promise<BackgroundPlan> {
    if (!sessionId) return { blocking: new Map(), resolution: 'skip' };
    let batch = this.claudeRestoreBatch;
    if (!batch || batch.workspaceId !== workspaceId || batch.sessions.get(terminal.id) !== sessionId) {
      const sessions = new Map([[terminal.id, sessionId]]);
      for (const item of this.restoredTerminals('claude')) {
        if (item.workspaceId !== workspaceId || item.terminal.accountLogin ||
            item.terminal.id === terminal.id || !this.restore.inBatch(item.terminal)) continue;
        const id = this.restoredClaudeSessionId(workspaceId, item.terminal);
        if (id) sessions.set(item.terminal.id, id);
      }
      if (sessions.size === 1) return this.planBackgroundReclaim([sessionId]);
      const ids = [...new Set(sessions.values())];
      const plan = this.agents.inspectClaudeBackgroundSessions(ids).then(async running => {
        const idle = new Set(running.filter(s => !s.busy).map(s => s.sessionId));
        const busy = running.filter(s => s.busy);
        const blocking = new Map(busy.map(s => [s.sessionId, s]));
        const resolution: BackgroundSessionResolution = busy.length
          ? await this.askBackgroundResolution(busy) : 'skip';
        return { blocking, resolution, idle };
      });
      batch = this.claudeRestoreBatch = { workspaceId, sessions, plan };
    }
    batch.sessions.delete(terminal.id);
    if (!batch.sessions.size) this.claudeRestoreBatch = undefined;
    const { blocking, idle, resolution } = await batch.plan;
    if (idle.has(sessionId)) return this.planBackgroundReclaim([sessionId]);
    return { blocking: blocking.has(sessionId) ? blocking : new Map(), resolution };
  }

  private async refreshRestoredClaudeLaunches(requested?: TerminalSession): Promise<boolean> {
    const profiles = this.agents.modelProfiles();
    const defaultProfile = profiles.find((profile) => profile.isDefault) ?? profiles[0];
    const restoredClaudeTerminals = this.restoredTerminals('claude', requested);
    if (restoredClaudeTerminals.length === 0) return false;

    // Session ids are resolved up front because reclaiming them asks the user one question about
    // the whole set, rather than one dialog per terminal as the launches run.
    const planned = restoredClaudeTerminals.map(({ workspaceId, terminal }) => ({
      workspaceId,
      terminal,
      profile: terminal.profileId === CLI_NATIVE_PROFILE_ID ? undefined :
        profiles.find((candidate) => candidate.id === terminal.profileId) ?? defaultProfile,
      sessionId: this.restoredClaudeSessionId(workspaceId, terminal),
    }));
    const reclaim = requested
      ? await this.restoredClaudePlan(planned[0].workspaceId, requested, planned[0].sessionId)
      : await this.planBackgroundReclaim(planned.map(item => item.sessionId));

    let skipped = 0;
    const results = await Promise.allSettled(
      planned.map(async ({ workspaceId, terminal, profile, sessionId }) => {
        if (!profile && terminal.profileId !== CLI_NATIVE_PROFILE_ID) {
          throw new Error(this.i18n.t('restore.noModelProfile', { name: terminal.name }));
        }
        if (profile && needsCredential(profile, 'claude')) {
          throw new Error(this.i18n.t('restore.invalidCredential', { name: profile.name }));
        }

        // Present only for a session the CLI would still refuse to hand over.
        const blocked = sessionId ? reclaim.blocking.get(sessionId) : undefined;
        if (blocked && reclaim.resolution === 'skip') {
          skipped += 1;
          return;
        }

        const attachShortId = blocked && reclaim.resolution === 'attach' ? blocked.shortId : undefined;
        const launch = await this.agents.prepareLaunch({
          terminalId: terminal.id,
          workspaceId,
          ...launchOverrides(terminal),
          sessionId,
          profileId: terminal.profileId === CLI_NATIVE_PROFILE_ID ? CLI_NATIVE_PROFILE_ID : profile!.id,
          model: terminal.profileId === CLI_NATIVE_PROFILE_ID ? explicitCliModel(terminal.model) : undefined,
          mcpProfileId: terminal.mcpProfileId,
          accountProfileId: terminal.accountProfileId,
          ...(!attachShortId &&
            (terminal.approvalLevel
              ? { approvalLevel: terminal.approvalLevel }
              : {
                  autoConfirm: terminal.autoConfirm,
                  ...(terminal.claudePermissionMode && { claudePermissionMode: terminal.claudePermissionMode }),
                })),
          forkSession: Boolean(blocked) && reclaim.resolution === 'fork',
          attachShortId,
        });
        if (
          !this.state.updateRestoredTerminalLaunch(terminal.id, launch.command, {
            profileId: terminal.profileId === CLI_NATIVE_PROFILE_ID ? CLI_NATIVE_PROFILE_ID : profile!.id,
            model: terminal.profileId === CLI_NATIVE_PROFILE_ID ? terminal.model : profileModel(profile!, 'claude'),
            nativeSessionId: sessionId,
          }, requested?.runtimeRevision)
        ) {
          throw new Error(
            this.i18n.t('restore.terminalMissing', { agent: 'Claude', name: terminal.name }),
          );
        }
      }),
    );
    if (skipped > 0) {
      this.showToast(this.i18n.t('session.backgroundSkipped', { count: skipped }), 'attention');
    } else if (reclaim.blocking.size > 0 && reclaim.resolution === 'attach') {
      this.showToast(this.i18n.t('session.backgroundAttached'), 'attention');
    }
    const failed = this.reportRestoreFailures(results, 'restore.claudeFailed');
    return failed === 0 && skipped === 0;
  }

  /**
   * Clears the CLI's hold on the sessions about to be resumed.
   *
   * Claude Code keeps a session alive when its terminal goes away and then refuses to resume it in
   * place. An idle one is stopped so its id is free again; a busy one is left running and handed to
   * the user, because stopping it would discard the turn it is in the middle of.
   */
  private async planBackgroundReclaim(sessionIds: readonly (string | undefined)[]): Promise<BackgroundPlan> {
    const unique = [...new Set(sessionIds.filter((id): id is string => Boolean(id)))];
    const running = await Promise.all(
      unique.map((id) => this.agents.inspectClaudeBackgroundSession(id).catch(() => null)),
    );

    const blocking = new Map<string, ClaudeBackgroundSession>();
    let reclaimed = 0;
    for (const session of running) {
      if (!session) {
        continue;
      }
      if (session.busy) {
        blocking.set(session.sessionId, session);
        continue;
      }
      try {
        await this.agents.stopClaudeBackgroundSession(session.shortId);
        reclaimed += 1;
      } catch (error) {
        // A session that would not stop still owns its id, so it needs the same choice as a busy one.
        this.showToast(
          this.i18n.t('session.backgroundStopFailed', { error: this.errorMessage(error) }),
          'attention',
        );
        blocking.set(session.sessionId, session);
      }
    }
    if (reclaimed > 0) {
      this.showToast(this.i18n.t('session.backgroundReclaimed', { count: reclaimed }));
    }

    // With nothing blocking, no launch consults the resolution.
    if (blocking.size === 0) {
      return { blocking, resolution: 'skip' };
    }
    return { blocking, resolution: await this.askBackgroundResolution([...blocking.values()]) };
  }

  /**
   * Frees a single session id before it is resumed.
   *
   * Same rules as a restore: an idle session is stopped silently, a busy one is put to the user.
   */
  private async reclaimBackgroundSession(
    sessionId: string | undefined,
  ): Promise<BackgroundReclaim> {
    const reclaim = await this.planBackgroundReclaim([sessionId]);
    const blocked = sessionId ? reclaim.blocking.get(sessionId) : undefined;
    if (!blocked) {
      return { proceed: true, forkSession: false };
    }
    if (reclaim.resolution === 'skip') {
      return { proceed: false, forkSession: false };
    }
    return {
      proceed: true,
      forkSession: reclaim.resolution === 'fork',
      attachShortId: reclaim.resolution === 'attach' ? blocked.shortId : undefined,
    };
  }

  private askBackgroundResolution(
    sessions: readonly ClaudeBackgroundSession[],
  ): Promise<BackgroundSessionResolution> {
    return new Promise((resolve) => {
      this.backgroundQuestions.push({ sessions, resolve });
      if (this.backgroundQuestions.length === 1) this.backgroundSessions.set(sessions);
    });
  }

  protected resolveBackgroundSessions(resolution: BackgroundSessionResolution): void {
    const current = this.backgroundQuestions.shift();
    this.backgroundSessions.set(this.backgroundQuestions[0]?.sessions ?? []);
    current?.resolve(resolution);
  }

  private async refreshRestoredCodexLaunches(requested?: TerminalSession): Promise<boolean> {
    const restoredCodexTerminals = this.restoredTerminals('codex', requested);
    if (restoredCodexTerminals.length === 0) return false;

    const profiles = this.agents.modelProfiles();
    const results = await Promise.allSettled(
      restoredCodexTerminals.map(async ({ workspaceId, terminal }) => {
        const profile = terminal.profileId
          ? profiles.find((candidate) => candidate.id === terminal.profileId)
          : undefined;
        const task = this.todos
          .tasksFor(workspaceId)
          .find((candidate) => candidate.terminalId === terminal.id);
        const sessionId = task
          ? compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events())
          : compatibleNativeSessionId(
              'codex',
              terminal.nativeSessionId,
              undefined,
              this.agents.sessions(),
              this.agents.events(),
            );
        const launch = await this.agents.prepareCodexLaunch({
          terminalId: terminal.id,
          workspaceId,
          ...launchOverrides(terminal),
          sessionId,
          profileId: terminal.profileId === CLI_NATIVE_PROFILE_ID ? CLI_NATIVE_PROFILE_ID : profile?.id,
          model:
            terminal.model &&
            !terminal.model.includes('默认模型') &&
            !terminal.model.toLowerCase().includes('default model')
              ? terminal.model
              : undefined,
          accountProfileId: terminal.accountProfileId,
          ...(terminal.approvalLevel
            ? { approvalLevel: terminal.approvalLevel }
            : { autoConfirm: terminal.autoConfirm }),
        });
        if (
          !this.state.updateRestoredTerminalLaunch(terminal.id, launch.command, {
            profileId: terminal.profileId === CLI_NATIVE_PROFILE_ID ? CLI_NATIVE_PROFILE_ID : profile?.id,
            model: terminal.model || (profile ? profileModel(profile, 'codex') : undefined) || this.i18n.t('terminal.defaultCodexModel'),
            nativeSessionId: sessionId,
          }, requested?.runtimeRevision)
        ) {
          throw new Error(
            this.i18n.t('restore.terminalMissing', { agent: 'Codex', name: terminal.name }),
          );
        }
      }),
    );
    const failed = this.reportRestoreFailures(results, 'restore.codexFailed');
    return failed === 0;
  }

  private async refreshRestoredOpenCodeLaunches(requested?: TerminalSession): Promise<boolean> {
    const restored = this.restoredTerminals('opencode', requested);
    if (restored.length === 0) return false;

    const results = await Promise.allSettled(
      restored.map(async ({ workspaceId, terminal }) => {
        const model = terminal.model === OPENCODE_DEFAULT_MODEL ? undefined : terminal.model;
        const task = this.todos
          .tasksFor(workspaceId)
          .find((candidate) => candidate.terminalId === terminal.id);
        const sessionId = task
          ? compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events())
          : compatibleNativeSessionId(
              'opencode',
              terminal.nativeSessionId,
              undefined,
              this.agents.sessions(),
              this.agents.events(),
            );
        const launch = await this.agents.prepareOpenCodeLaunch({
          terminalId: terminal.id,
          workspaceId,
          ...launchOverrides(terminal),
          sessionId,
          model,
          continueLast: !sessionId,
          ...(terminal.approvalLevel
            ? { approvalLevel: terminal.approvalLevel }
            : { autoConfirm: terminal.autoConfirm }),
        });
        if (
          !this.state.updateRestoredTerminalLaunch(terminal.id, launch.command, {
            model: terminal.model,
            nativeSessionId: sessionId,
          }, requested?.runtimeRevision)
        ) {
          throw new Error(
            this.i18n.t('restore.terminalMissing', { agent: 'OpenCode', name: terminal.name }),
          );
        }
      }),
    );
    const failed = this.reportRestoreFailures(results, 'restore.openCodeFailed');
    return failed === 0;
  }

  private async refreshRestoredNativeModelLaunches(
    agentType: 'grok' | 'pi' | 'antigravity' | 'kimi' | 'amp',
    requested?: TerminalSession,
  ): Promise<boolean> {
    const agentName = AGENT_LABELS[agentType];
    const restored = this.restoredTerminals(agentType, requested);
    if (restored.length === 0) return false;
    const results = await Promise.allSettled(
      restored.map(async ({ workspaceId, terminal }) => {
        const task = this.todos
          .tasksFor(workspaceId)
          .find((item) => item.terminalId === terminal.id);
        // Restarting a persisted terminal increments its revision before the launch is rebuilt.
        const previousRevision = Math.max(0, (terminal.runtimeRevision ?? 0) - 1);
        const latestEventSessionId =
          agentType === 'antigravity' || agentType === 'amp'
            ? this.agents
                .events()
                .find(
                  (event) =>
                    event.terminalId === terminal.id &&
                    event.agentType === agentType &&
                    matchesAgentRuntime(event, previousRevision) &&
                    event.nativeSessionId?.trim(),
                )?.nativeSessionId
            : undefined;
        const sessionId = task
          ? compatibleTodoSessionId(task, this.agents.sessions(), this.agents.events())
          : compatibleNativeSessionId(
              agentType,
              latestEventSessionId ?? terminal.nativeSessionId,
              undefined,
              this.agents.sessions(),
              this.agents.events(),
            );
        const explicitModel =
          !terminal.model ||
          terminal.model === agentName ||
          (agentType === 'antigravity' && terminal.model === ANTIGRAVITY_DEFAULT_MODEL) ||
          (agentType === 'kimi' && terminal.model === KIMI_DEFAULT_MODEL)
            ? undefined
            : terminal.model;
        const request = {
          terminalId: terminal.id,
          workspaceId,
          sessionId,
          continueLast: !sessionId,
          model: explicitModel,
        };
        const approval = terminal.approvalLevel
          ? { approvalLevel: terminal.approvalLevel }
          : { autoConfirm: terminal.autoConfirm };
        const launch =
          agentType === 'pi'
            ? await this.agents.preparePiLaunch({
                ...request,
                ...(terminal.approvalLevel && { approvalLevel: terminal.approvalLevel }),
              })
            : agentType === 'antigravity'
              ? await this.agents.prepareAntigravityLaunch({
                  ...request,
                  ...launchOverrides(terminal),
                  workingDirectory: terminal.workingDirectory,
                  ...approval,
                })
              : agentType === 'amp'
                ? await this.agents.prepareAmpLaunch({
                    ...request,
                    continueLast: false,
                    ...(terminal.approvalLevel && { approvalLevel: terminal.approvalLevel }),
                  })
                : agentType === 'kimi'
                  ? await this.agents.prepareKimiLaunch({
                      ...request,
                      accountProfileId: terminal.accountProfileId,
                      ...approval,
                    })
                  : await this.agents.prepareGrokLaunch({
                      ...request,
                      ...approval,
                    });
        if (
          !this.state.updateRestoredTerminalLaunch(terminal.id, launch.command, {
            model: terminal.model,
            nativeSessionId: sessionId,
          }, requested?.runtimeRevision)
        ) {
          throw new Error(
            this.i18n.t('restore.terminalMissing', { agent: agentName, name: terminal.name }),
          );
        }
      }),
    );
    const failed = this.reportRestoreFailures(results, 'restore.agentFailed', agentName);
    return failed === 0;
  }

  private mountWorkspace(workspaceId: string | undefined): void {
    if (!workspaceId || this.mountedWorkspaceIds().includes(workspaceId)) {
      return;
    }
    this.mountedWorkspaceIds.update((workspaceIds) => [...workspaceIds, workspaceId]);
  }
}
