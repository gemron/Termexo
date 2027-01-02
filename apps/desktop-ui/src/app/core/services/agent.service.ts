import { requestedClaudeMode } from '../models/approval.models';
import { computed, DestroyRef, effect, inject, Injectable, signal, untracked, type WritableSignal } from '@angular/core';
import { open as openDialog, save } from '@tauri-apps/plugin-dialog';

import { AgentPermissionsService } from './agent-permissions.service';
import { I18nService } from '../i18n/i18n.service';
import { accountLoginOption } from '../models/account-login';
import { nameSystemAccountQuotas } from '../models/system-account-quota';
import {
  AccountAgentType,
  AccountLoginRequest,
  AccountProfile,
  AccountProfileInput,
  AgentEvent,
  AgentInstallation,
  AgentLaunchSpec,
  AgentSession,
  AntigravityLaunchRequest,
  AntigravityModel,
  ClaudeBackgroundSession,
  ClaudeLaunchRequest,
  CliOperationPlan,
  CliOperationRequest,
  CliOperationResult,
  CodexLaunchRequest,
  FetchProviderModelsRequest,
  GrokLaunchRequest,
  KimiLaunchRequest,
  AmpLaunchRequest,
  PiLaunchRequest,
  ImportSummary,
  ManagedAgentType,
  ManualHandoffDocumentRequest,
  ManualHandoffDocumentResult,
  McpProfile,
  McpProfileInput,
  ModelProfile,
  ModelProfileInput,
  NetworkProfile,
  NetworkProfileInput,
  NetworkTestResult,
  OpenCodeLaunchRequest,
  ProviderApiModel,
  ProviderQuota,
  SessionContextHandoff,
  SessionContextHandoffRequest,
  SystemProxyDiscovery,
} from '../models/agent.models';
import { AGENT_LABELS } from '../models/workspace.models';
import { invoke, listen } from './backend-bridge';
import { hasBackend, isTauriRuntime, remoteRuntimeInfo, runtimeMode } from './tauri-runtime';
import { previewShellSyntax, quoteShellArgument as shellQuote } from '../models/shell-command';

/**
 * What the browser preview reports for each managed CLI.
 *
 * The preview has no npm and no installer script to ask, so it describes the operation from this
 * table instead: the npm package it would install, and the vendor script it would run.
 */
const CLI_PREVIEWS: Record<
  ManagedAgentType,
  { displayName: string; package?: string; script?: string }
> = {
  claude: {
    displayName: 'Claude Code',
    package: '@anthropic-ai/claude-code',
    script: 'https://claude.ai/install.ps1',
  },
  codex: {
    displayName: 'Codex CLI',
    package: '@openai/codex',
    script: 'https://chatgpt.com/codex/install.ps1',
  },
  opencode: { displayName: 'OpenCode', package: '@opencode/cli' },
  grok: { displayName: 'Grok Build', package: '@xai-official/grok' },
  pi: { displayName: 'Pi Agent', package: '@earendil-works/pi-coding-agent' },
  antigravity: {
    displayName: 'Antigravity',
    script: 'https://antigravity.google/cli/install.ps1',
  },
  kimi: {
    displayName: 'Kimi Code',
    package: '@moonshot-ai/kimi-code',
    script: 'https://code.kimi.com/kimi-code/install.ps1',
  },
  amp: { displayName: 'Amp CLI', package: '@ampcode/cli' },
};

const EVENT_POLL_INTERVAL_MS = 1_000;
/** Headless remote hosts have no desktop poller, so the active remote tab drives spool sync. */
const REMOTE_HEADLESS_EVENT_POLL_INTERVAL_MS = 1_500;
/** Desktop hosts already drain and broadcast hook events every second; remote only keeps a light safety poll. */
const REMOTE_DESKTOP_HOST_EVENT_POLL_INTERVAL_MS = 4_000;
const MAX_RECENT_EVENTS = 250;

export type AgentDetectionState =
  { status: 'checking' | 'complete' } | { status: 'error'; message: string };

export function agentReadiness(installation: AgentInstallation | null, detection?: AgentDetectionState) {
  if (detection?.status === 'error') return 'error';
  if (detection?.status === 'checking' || !installation) return 'checking';
  if (installation.healthy) return 'ready';
  return installation.installed ? 'unhealthy' : 'missing';
}

const DETECTION_COMMANDS: Record<ManagedAgentType, string> = {
  claude: 'detect_claude',
  codex: 'detect_codex',
  opencode: 'detect_opencode',
  grok: 'detect_grok',
  pi: 'detect_pi',
  antigravity: 'detect_antigravity',
  kimi: 'detect_kimi',
  amp: 'detect_amp',
};

@Injectable({ providedIn: 'root' })
export class AgentService {
  private readonly i18n = inject(I18nService);
  private readonly permissions = inject(AgentPermissionsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly installationState = signal<AgentInstallation | null>(null);
  private readonly codexInstallationState = signal<AgentInstallation | null>(null);
  private readonly openCodeInstallationState = signal<AgentInstallation | null>(null);
  private readonly grokInstallationState = signal<AgentInstallation | null>(null);
  private readonly piInstallationState = signal<AgentInstallation | null>(null);
  private readonly antigravityInstallationState = signal<AgentInstallation | null>(null);
  private readonly kimiInstallationState = signal<AgentInstallation | null>(null);
  private readonly ampInstallationState = signal<AgentInstallation | null>(null);
  private readonly sessionItems = signal<AgentSession[]>([]);
  private sessionScanGeneration = 0;
  private sessionScanPath: string | undefined;
  private readonly eventItems = signal<AgentEvent[]>([]);
  private readonly modelProfileItems = signal<ModelProfile[]>([]);
  private readonly mcpProfileItems = signal<McpProfile[]>([]);
  private readonly networkProfileItems = signal<NetworkProfile[]>([]);
  private readonly accountProfileItems = signal<AccountProfile[]>([]);
  private quotaRequest = 0;
  private readonly providerQuotaItems = signal<ProviderQuota[]>([]);
  private readonly quotaLoadingState = signal(false);
  private readonly busyState = signal(false);
  private readonly errorState = signal<string | null>(null);
  private readonly detectionState = signal<Partial<Record<ManagedAgentType, AgentDetectionState>>>(
    {},
  );
  private readonly pendingDetections = new Map<ManagedAgentType, Promise<void>>();
  private initialized = false;
  private pendingOperations = 0;
  private pollingHandle: number | null = null;
  private syncEventsInFlight = false;

  readonly installation = this.installationState.asReadonly();
  readonly codexInstallation = this.codexInstallationState.asReadonly();
  readonly openCodeInstallation = this.openCodeInstallationState.asReadonly();
  readonly grokInstallation = this.grokInstallationState.asReadonly();
  readonly piInstallation = this.piInstallationState.asReadonly();
  readonly antigravityInstallation = this.antigravityInstallationState.asReadonly();
  readonly kimiInstallation = this.kimiInstallationState.asReadonly();
  readonly ampInstallation = this.ampInstallationState.asReadonly();
  readonly sessions = this.sessionItems.asReadonly();
  readonly events = this.eventItems.asReadonly();
  readonly modelProfiles = this.modelProfileItems.asReadonly();
  readonly mcpProfiles = this.mcpProfileItems.asReadonly();
  readonly networkProfiles = this.networkProfileItems.asReadonly();
  /**
   * The backend seeds its two system accounts with Chinese names, so they are named here, in the
   * language the interface is showing, from the agent they belong to.
   */
  readonly accountProfiles = computed(() => {
    const systemNames: Record<AccountAgentType, string> = {
      claude: 'Claude',
      codex: 'ChatGPT',
      opencode: 'OpenCode',
      pi: 'Pi',
      grok: 'Grok',
      kimi: 'Kimi Code',
    };
    return this.accountProfileItems().map((profile) =>
      profile.isSystem
        ? {
            ...profile,
            name: this.i18n.t('agent.systemAccount', {
              name: systemNames[profile.agentType] ?? profile.agentType,
            }),
          }
        : profile,
    );
  });
  readonly providerQuotas = computed(() =>
    nameSystemAccountQuotas(this.providerQuotaItems(), this.accountProfiles()),
  );
  readonly quotaLoading = this.quotaLoadingState.asReadonly();
  readonly busy = this.busyState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly detectionStates = this.detectionState.asReadonly();

  constructor() {
    effect(() => {
      this.i18n.activeLanguage();
      if (this.initialized && !hasBackend()) {
        // Preview initialization reads and replaces the account list. Only language changes
        // should trigger this effect, never the new array it just wrote.
        untracked(() => this.initializeBrowserPreview());
      }
    });
  }

  async initialize(options: { secondary?: boolean } = {}): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    if (!hasBackend()) {
      this.initializeBrowserPreview();
      return;
    }

    await Promise.all([
      this.detectClaude(),
      this.detectCodex(),
      this.detectOpenCode(),
      this.detectGrok(),
      this.detectPi(),
      this.detectAntigravity(),
      this.detectKimi(),
      this.detectAmp(),
      this.loadProfiles(),
      this.loadSessions(),
    ]);
    // Secondary tool windows can launch agents, but only the main workbench
    // owns account refreshes and the event stream that updates shared tasks.
    if (options.secondary) return;
    void this.refreshAccountStatuses();
    await this.watchEvents();
    await this.syncEvents();
    await this.loadEvents();
    const isRemote = runtimeMode() === 'remote';
    const pollInterval = !isRemote
      ? EVENT_POLL_INTERVAL_MS
      : remoteRuntimeInfo()?.headless
        ? REMOTE_HEADLESS_EVENT_POLL_INTERVAL_MS
        : REMOTE_DESKTOP_HOST_EVENT_POLL_INTERVAL_MS;
    this.pollingHandle = window.setInterval(() => {
      if (isRemote && document.hidden) return;
      void this.syncEvents();
    }, pollInterval);
    if (isRemote) {
      const onVisibilityChange = () => {
        if (!document.hidden) void this.syncEvents();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      this.destroyRef.onDestroy(() =>
        document.removeEventListener('visibilitychange', onVisibilityChange),
      );
    }
    this.destroyRef.onDestroy(() => {
      if (this.pollingHandle !== null) {
        window.clearInterval(this.pollingHandle);
        this.pollingHandle = null;
      }
    });
  }

  detectClaude(): Promise<void> {
    return this.detectAgent('claude');
  }

  detectCodex(): Promise<void> {
    return this.detectAgent('codex');
  }

  detectOpenCode(): Promise<void> {
    return this.detectAgent('opencode');
  }

  detectPi(): Promise<void> {
    return this.detectAgent('pi');
  }

  detectGrok(): Promise<void> {
    return this.detectAgent('grok');
  }

  detectAntigravity(): Promise<void> {
    return this.detectAgent('antigravity');
  }

  detectKimi(): Promise<void> {
    return this.detectAgent('kimi');
  }

  detectAmp(): Promise<void> {
    return this.detectAgent('amp');
  }

  /** Independent results keep one failed CLI probe from hiding the agents that are ready. */
  async checkInstallation(agentType: ManagedAgentType): Promise<AgentInstallation> {
    return hasBackend() ? invoke<AgentInstallation>(DETECTION_COMMANDS[agentType]) : this.browserInstallation(agentType);
  }

  detectAgent(agentType: ManagedAgentType): Promise<void> {
    const pending = this.pendingDetections.get(agentType);
    if (pending) return pending;
    this.installationStates()[agentType].set(null);
    this.detectionState.update((states) => ({ ...states, [agentType]: { status: 'checking' } }));
    const operation = this.run(async () => {
      try {
        const installation = await this.checkInstallation(agentType);
        this.setInstallation(installation);
      } catch (error) {
        this.detectionState.update((states) => ({
          ...states,
          [agentType]: { status: 'error', message: this.errorMessage(error) },
        }));
        throw error;
      }
    }).finally(() => this.pendingDetections.delete(agentType));
    this.pendingDetections.set(agentType, operation);
    return operation;
  }

  async refreshInstallations(): Promise<void> {
    await Promise.all(
      (Object.keys(DETECTION_COMMANDS) as ManagedAgentType[]).map((type) => this.detectAgent(type)),
    );
  }

  /**
   * The models this installation offers, which the CLI reports rather than Termexo knowing them.
   *
   * Antigravity does not use Termexo's model profiles: it reaches its own service, so the list
   * comes from `agy models` and is only meaningful while it is installed and signed in.
   */
  async listAntigravityModels(): Promise<AntigravityModel[]> {
    if (!hasBackend()) {
      return [];
    }
    return invoke<AntigravityModel[]>('list_antigravity_models');
  }

  async refreshSessions(projectPath?: string): Promise<void> {
    const generation = ++this.sessionScanGeneration;
    if (this.sessionScanPath !== projectPath) {
      this.sessionScanPath = projectPath;
      this.sessionItems.set([]);
    }
    if (!hasBackend()) {
      this.sessionItems.set([]);
      return;
    }
    await this.run(async () => {
      const results = await Promise.allSettled([
        invoke<AgentSession[]>('scan_claude_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_codex_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_opencode_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_pi_sessions', { projectPath: projectPath || null }),
        invoke<AgentSession[]>('scan_grok_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_antigravity_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_kimi_sessions', {
          projectPath: projectPath || null,
        }),
        invoke<AgentSession[]>('scan_amp_sessions', { projectPath: projectPath || null }),
      ]);

      if (generation !== this.sessionScanGeneration) return;
      const sessions = results.flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
      const failures = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failures.length === results.length) {
        throw new Error(
          this.i18n.t('agent.sessionScanFailed', {
            error: failures.map((failure) => this.errorMessage(failure.reason)).join('; '),
          }),
        );
      }

      this.sessionItems.set(sessions.sort((left, right) => right.lastUsedAt - left.lastUsedAt));
      if (failures.length > 0) {
        this.errorState.set(
          this.i18n.t('agent.sessionScanPartial', {
            error: failures.map((failure) => this.errorMessage(failure.reason)).join('; '),
          }),
        );
      }
    });
  }

  async prepareLaunch(request: ClaudeLaunchRequest): Promise<AgentLaunchSpec> {
    // Keep the shared host protocol at three levels. Claude's native choice omits
    // every permission override, including flags left over from legacy sessions.
    const choice = request.approvalLevel;
    if (choice === 'native' || choice === 'acceptEdits') {
      const { approvalLevel, autoConfirm, skipPermissions, claudePermissionMode, ...base } = request;
      request = choice === 'native' || request.attachShortId
        ? base : { ...base, claudePermissionMode: 'acceptEdits' };
    }
    if (!hasBackend()) {
      const mode = request.approvalLevel === 'auto' || request.autoConfirm ? 'auto'
        : request.approvalLevel === 'manual' ? 'manual' : request.claudePermissionMode;
      const flag = request.attachShortId ? ''
        : request.approvalLevel === 'full' || request.skipPermissions
          ? ' --dangerously-skip-permissions'
          : mode ? ' --permission-mode ' + mode : '';
      const baseCommand = `claude${flag}${
        request.sessionId ? ` --resume ${shellQuote(request.sessionId)}` : ''
      }${!request.attachShortId && request.effort ? ' --effort ' + shellQuote(request.effort) : ''}${
        !request.attachShortId && request.fastMode !== undefined ? ' --settings ' + shellQuote(JSON.stringify({fastMode: request.fastMode})) : ''
      }`;
      const prompt = request.initialPrompt?.trim().replace(/\s+/g, ' ');
      return {
        command: prompt ? `${baseCommand} -- ${shellQuote(prompt)}` : baseCommand,
        executablePath: 'claude',
        ...(prompt ? { baseCommand, initialPromptHandled: true } : { initialPromptHandled: false }),
      };
    }
    const launch = await invoke<AgentLaunchSpec>('prepare_claude_launch', { request });
    // A remote host may still rewrite Auto to acceptEdits. Never silently launch
    // with a different policy. Ignore flags in model names and initial prompts.
    if (!request.attachShortId) {
      const command = launch.baseCommand ?? launch.command;
      const actual = requestedClaudeMode({ agentType: 'claude', command });
      const expected = choice === 'full' ? 'bypassPermissions'
        : choice === 'native' ? undefined
        : choice === 'auto' || request.autoConfirm ? 'auto' : request.claudePermissionMode;
      if ((choice === 'native' || expected) && actual !== expected) {
        throw new Error(this.i18n.t('launch.permissionUnsupported', { choice: choice ?? expected ?? '' }));
      }
    }
    return launch;
  }

  /**
   * The Claude session the CLI still has running under this id, if any.
   *
   * Checked before resuming: Claude Code keeps a session alive when its terminal goes away, and
   * `--resume` then prints "is running as a background session" and exits, leaving a dead terminal.
   */
  async inspectClaudeBackgroundSession(sessionId: string): Promise<ClaudeBackgroundSession | null> {
    if (!hasBackend()) {
      return null;
    }
    return invoke<ClaudeBackgroundSession | null>('inspect_claude_background_session', {
      sessionId,
    });
  }

  async inspectClaudeBackgroundSessions(sessionIds: string[]): Promise<ClaudeBackgroundSession[]> {
    if (!hasBackend() || !sessionIds.length) return [];
    return invoke<ClaudeBackgroundSession[]>('inspect_claude_background_sessions', { sessionIds });
  }

  /** Ends a background session so a Termexo terminal can resume its id again. */
  async stopClaudeBackgroundSession(shortId: string): Promise<void> {
    if (!hasBackend()) {
      return;
    }
    await invoke('stop_claude_background_session', { shortId });
  }

  async prepareCodexLaunch(request: CodexLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const approvalFlag =
        request.approvalLevel === 'full'
          ? ' --dangerously-bypass-approvals-and-sandbox'
          : request.approvalLevel === 'auto'
            ? ' --approve-for-me'
            : request.approvalLevel === 'manual'
              ? ' --ask-for-approval on-request'
              : request.autoConfirm
                ? ' --approve-for-me'
                : '';
      const config = [
        ...(request.reasoningEffort ? ['model_reasoning_effort=' + JSON.stringify(request.reasoningEffort)] : []),
        ...(request.fastMode !== undefined ? ['service_tier=' + JSON.stringify(request.fastMode ? 'priority' : 'default')] : []),
      ].map(item => ' -c ' + shellQuote(item)).join('');
      const baseCommand = `codex${config}${approvalFlag}${
        request.sessionId ? ` resume ${shellQuote(request.sessionId)}` : ''
      }${request.model ? ` --model ${shellQuote(request.model)}` : ''}`;
      const prompt = request.initialPrompt?.trim().replace(/\s+/g, ' ');
      return {
        command: prompt ? `${baseCommand} -- ${shellQuote(prompt)}` : baseCommand,
        executablePath: 'codex',
        ...(prompt ? { baseCommand, initialPromptHandled: true } : { initialPromptHandled: false }),
      };
    }
    return invoke<AgentLaunchSpec>('prepare_codex_launch', { request });
  }

  async prepareAntigravityLaunch(request: AntigravityLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const approvalFlag =
        request.approvalLevel === 'full'
          ? ' --dangerously-skip-permissions'
          : request.approvalLevel === 'auto'
            ? ' --mode accept-edits'
            : request.approvalLevel === 'manual'
              ? ''
              : request.autoConfirm
                ? ' --dangerously-skip-permissions'
                : '';
      const baseCommand = `agy${request.sessionId ? ` --conversation ${shellQuote(request.sessionId)}` : ''}${
        request.continueLast && !request.sessionId ? ' --continue' : ''
      }${request.model ? ` --model ${shellQuote(request.model)}` : ''}${
        request.effort ? ` --effort ${shellQuote(request.effort)}` : ''
      }${approvalFlag}`;
      const prompt = request.initialPrompt?.trim().replace(/\s+/g, ' ');
      return {
        command: prompt ? `${baseCommand} -i ${shellQuote(prompt)}` : baseCommand,
        executablePath: 'agy',
        ...(prompt ? { baseCommand, initialPromptHandled: true } : { initialPromptHandled: false }),
      };
    }
    return invoke<AgentLaunchSpec>('prepare_antigravity_launch', { request });
  }

  async prepareOpenCodeLaunch(request: OpenCodeLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const passAuto =
        request.approvalLevel === 'full' || (!request.approvalLevel && request.autoConfirm);
      const baseCommand = `opencode${request.sessionId ? ` --session ${shellQuote(request.sessionId)}` : ''}${
        request.continueLast && !request.sessionId ? ' --continue' : ''
      }${request.model ? ` --model ${shellQuote(request.model)}` : ''}${
        passAuto ? ' --auto' : ''
      }`;
      const prompt = request.initialPrompt?.trim().replace(/\s+/g, ' ');
      return {
        command: prompt ? `${baseCommand} --prompt ${shellQuote(prompt)}` : baseCommand,
        executablePath: 'opencode',
        ...(prompt ? { baseCommand, initialPromptHandled: true } : { initialPromptHandled: false }),
      };
    }
    return invoke<AgentLaunchSpec>('prepare_opencode_launch', { request });
  }

  async preparePiLaunch(request: PiLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      return {
        command: `pi${request.sessionId ? ` --session ${shellQuote(request.sessionId)}` : request.continueLast ? ' --continue' : ''}${request.model ? ` --model ${shellQuote(request.model)}` : ''}${request.effort ? ' --thinking ' + shellQuote(request.effort) : ''}`,
        executablePath: 'pi',
      };
    }
    return invoke<AgentLaunchSpec>('prepare_pi_launch', { request });
  }

  async prepareGrokLaunch(request: GrokLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const approvalFlag =
        request.approvalLevel === 'full'
          ? ' --always-approve'
          : request.approvalLevel === 'auto'
            ? ' --permission-mode auto'
            : request.approvalLevel === 'manual'
              ? ' --permission-mode default'
              : request.autoConfirm
                ? ' --always-approve'
                : '';
      return {
        command: `grok${request.sessionId ? ` --resume ${shellQuote(request.sessionId)}` : request.continueLast ? ' --continue' : request.newSessionId ? ` --session-id ${shellQuote(request.newSessionId)}` : ''}${request.model ? ` --model ${shellQuote(request.model)}` : ''}${approvalFlag}${request.effort ? ' --reasoning-effort ' + shellQuote(request.effort) : ''}`,
        executablePath: 'grok',
      };
    }
    return invoke<AgentLaunchSpec>('prepare_grok_launch', { request });
  }

  async prepareKimiLaunch(request: KimiLaunchRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const approvalFlag =
        request.approvalLevel === 'full'
          ? ' --auto'
          : request.approvalLevel === 'auto'
            ? ' --yolo'
            : request.approvalLevel === 'manual'
              ? ''
              : request.autoConfirm
                ? ' --auto'
                : '';
      return {
        command: `kimi${request.sessionId ? ` --session ${shellQuote(request.sessionId)}` : request.continueLast ? ' --continue' : ''}${request.model ? ` --model ${shellQuote(request.model)}` : ''}${approvalFlag}${request.effort === 'on' ? ' --thinking' : request.effort === 'off' ? ' --no-thinking' : ''}`,
        executablePath: 'kimi',
      };
    }
    return invoke<AgentLaunchSpec>('prepare_kimi_launch', { request });
  }

  async prepareAmpLaunch(request: AmpLaunchRequest): Promise<AgentLaunchSpec> {
    if (hasBackend()) return invoke<AgentLaunchSpec>('prepare_amp_launch', { request });
    const id = request.sessionId?.trim();
    const model = request.model?.trim();
    let command = 'amp';
    if (id) command += ' threads continue ' + shellQuote(id);
    else if (request.continueLast) command += ' threads continue --last';
    else if (request.pickThread) command += ' threads continue';
    else if (model) {
      command += (model.includes('/') ? ' --model ' : ' --mode ') + shellQuote(model);
    }
    if (!id && !request.continueLast && !request.pickThread) {
      if (model?.includes('/') && request.effort) command += ' --effort ' + shellQuote(request.effort);
      if (request.fastMode) command += ' --fast';
    }
    return { command, executablePath: 'amp' };
  }

  /**
   * Exports a source Agent's local conversation transcript (plus optional live PTY scrollback)
   * into a clean Markdown handoff document and returns a concise prompt for the target Agent.
   */
  async prepareSessionContextHandoff(
    request: SessionContextHandoffRequest,
  ): Promise<SessionContextHandoff> {
    if (!hasBackend()) {
      const title = request.title || 'session';
      return {
        documentPath: `.termexo-preview/handoff-${request.sourceAgentType}.md`,
        messageCount: 0,
        hasTranscript: false,
        hasScrollback: false,
        prompt: `Please continue the previous ${request.sourceAgentType} session "${title}".`,
      };
    }
    return invoke<SessionContextHandoff>('prepare_session_context_handoff', { request });
  }

  async prepareManualHandoffDocument(
    request: ManualHandoffDocumentRequest,
  ): Promise<ManualHandoffDocumentResult> {
    if (!hasBackend()) {
      const title = request.title || 'Termexo handoff';
      const documentPath = `.termexo-preview/handoff-manual-${request.targetAgentType}.md`;
      return {
        documentPath,
        prompt: `Please read the Termexo handoff document at ${documentPath} (title: "${title}") first and continue with the Next action.`,
      };
    }
    return invoke<ManualHandoffDocumentResult>('prepare_manual_handoff_document', { request });
  }

  async prepareAccountLogin(request: AccountLoginRequest): Promise<AgentLaunchSpec> {
    if (!hasBackend()) {
      const profile = this.accountProfileItems().find(
        (candidate) => candidate.id === request.accountProfileId,
      );
      if (!profile) throw new Error(this.i18n.t('account.notFound'));
      return {
        command: accountLoginOption(profile.agentType, profile.loginMethod).command,
        executablePath: profile.agentType,
      };
    }
    return invoke<AgentLaunchSpec>('prepare_account_login', { request });
  }

  /** Queries a provider's `/v1/models` endpoint using an inline or saved API key. */
  async fetchProviderModels(request: FetchProviderModelsRequest): Promise<ProviderApiModel[]> {
    if (!hasBackend()) {
      return [];
    }
    return invoke<ProviderApiModel[]>('fetch_provider_models', { request });
  }

  async previewCliOperation(request: CliOperationRequest): Promise<CliOperationPlan> {
    if (!hasBackend()) {
      const installation = this.installationFor(request.agentType);
      const preview = CLI_PREVIEWS[request.agentType];
      const windows = previewShellSyntax() === 'powershell';
      const script = preview.package ? request.installer === 'script' : true;
      const source = (script && !windows ? preview.script?.replace(/\.ps1$/, '.sh')
        : script ? preview.script : preview.package) ?? '';
      const targetVersion = script ? 'latest' : request.targetVersion?.trim() || 'latest';
      const nativeUpdate = request.agentType === 'antigravity' && installation?.installed;
      const updatePath = installation?.executablePath ?? 'agy';
      return {
        agentType: request.agentType,
        displayName: preview.displayName,
        packageName: script ? '' : source,
        targetVersion,
        installer: script ? 'script' : 'npm',
        supportsVersion: !script,
        packageSpec: nativeUpdate ? updatePath : script ? source : `${source}@${targetVersion}`,
        action: installation?.installed ? 'upgrade' : 'install',
        currentVersion: installation?.version,
        // Browser preview cannot reach the registry, so no version is resolved and the plan
        // never claims to be current.
        upToDate: false,
        npmPath: script ? undefined : 'browser-preview/npm',
        npmVersion: script ? undefined : 'preview',
        commandPreview: nativeUpdate
          ? windows
            ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "& ${shellQuote(updatePath)} update; exit $LASTEXITCODE"`
            : `${shellQuote(updatePath)} update`
          : script
            ? windows
              ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${source} | iex"`
              : `bash -o pipefail -c ${shellQuote(`curl -fsSL ${shellQuote(source)} | bash`)}`
            : `npm install --global ${shellQuote(`${source}@${targetVersion}`)} --no-fund --no-audit`,
        networkProfileId: this.networkProfileItems().find(
          (profile) =>
            profile.enabled &&
            profile.isDefault &&
            (profile.workspaceId === request.workspaceId || profile.scope === 'global'),
        )?.id,
        ready: true,
        diagnostic: this.i18n.t('agent.browserPlan'),
      };
    }
    return this.runValue(() => invoke<CliOperationPlan>('preview_cli_operation', { request }));
  }

  async executeCliOperation(request: CliOperationRequest): Promise<CliOperationResult> {
    if (!hasBackend()) {
      const plan = await this.previewCliOperation(request);
      const installation: AgentInstallation = {
        agentType: request.agentType,
        installed: false,
        healthy: false,
        diagnostic: this.i18n.t('agent.browserNoMutation'),
      };
      return {
        success: false,
        plan,
        installation,
        stdout: '',
        stderr: '',
        durationMs: 0,
        diagnostic: installation.diagnostic,
        rollbackAttempted: false,
      };
    }
    const result = await this.runValue(() =>
      invoke<CliOperationResult>('execute_cli_operation', {
        request: { ...request, confirmed: true },
      }),
    );
    this.setInstallation(result.installation);
    return result;
  }

  async cancelCliOperation(): Promise<boolean> {
    if (!hasBackend()) return false;
    return invoke<boolean>('cancel_cli_operation');
  }

  async saveModelProfile(input: ModelProfileInput): Promise<void> {
    if (!hasBackend()) {
      const { apiKey, clearCredential, ...profile } = input;
      this.upsertModelProfile({
        ...profile,
        hasCredential: clearCredential
          ? false
          : Boolean(apiKey) ||
            (this.modelProfileItems().find((item) => item.id === input.id)?.hasCredential ?? false),
      });
      return;
    }
    const profile = await invoke<ModelProfile>('save_model_profile', { input });
    this.upsertModelProfile(profile);
  }

  async deleteModelProfile(profileId: string): Promise<void> {
    if (hasBackend()) {
      await invoke('delete_model_profile', { profileId });
    }
    this.modelProfileItems.update((items) => items.filter((item) => item.id !== profileId));
  }

  async saveMcpProfile(input: McpProfileInput): Promise<void> {
    if (!hasBackend()) {
      this.upsertMcpProfile(input);
      return;
    }
    const profile = await invoke<McpProfile>('save_mcp_profile', { input });
    this.upsertMcpProfile(profile);
  }

  async deleteMcpProfile(profileId: string): Promise<void> {
    if (hasBackend()) {
      await invoke('delete_mcp_profile', { profileId });
    }
    this.mcpProfileItems.update((items) => items.filter((item) => item.id !== profileId));
  }

  async saveNetworkProfile(input: NetworkProfileInput): Promise<void> {
    if (!hasBackend()) {
      const existing = this.networkProfileItems().find((profile) => profile.id === input.id);
      const { proxyPassword, clearCredential, ...profile } = input;
      this.upsertNetworkProfile({
        ...profile,
        hasCredential:
          !profile.proxyUsername || clearCredential
            ? false
            : Boolean(proxyPassword) || Boolean(existing?.hasCredential),
      });
      return;
    }
    const profile = await invoke<NetworkProfile>('save_network_profile', { input });
    this.upsertNetworkProfile(profile);
  }

  async deleteNetworkProfile(profileId: string): Promise<void> {
    if (hasBackend()) {
      await invoke('delete_network_profile', { profileId });
    }
    this.networkProfileItems.update((items) => items.filter((item) => item.id !== profileId));
  }

  async testNetworkProfile(profileId: string): Promise<NetworkTestResult> {
    if (!hasBackend()) {
      return {
        profileId,
        healthy: true,
        target: 'browser-preview',
        message: this.i18n.t('agent.browserNetworkTest'),
        latencyMs: 0,
      };
    }
    return invoke<NetworkTestResult>('test_network_profile', { profileId });
  }

  async discoverSystemProxy(): Promise<SystemProxyDiscovery> {
    if (!hasBackend()) {
      return {
        source: 'environment',
        httpProxy: 'http://127.0.0.1:7890',
        httpsProxy: 'http://127.0.0.1:7890',
        noProxy: 'localhost,127.0.0.1,::1',
        diagnostic: this.i18n.t('settings.systemProxyPreview'),
      };
    }
    return invoke<SystemProxyDiscovery>('discover_system_proxy');
  }

  /**
   * Asks for a destination and writes every proxy profile there as JSON.
   *
   * Returns null when the user cancels the dialog. Passwords stay in Credential Manager: the
   * backend builds the document without them, so an exported file is safe to share.
   */
  async exportNetworkProfiles(): Promise<{ count: number; path: string } | null> {
    if (!isTauriRuntime()) {
      // Neither the browser preview nor a remote client can open a native save dialog.
      return null;
    }
    const path = await save({
      defaultPath: 'termexo-proxy-profiles.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!path) {
      return null;
    }
    const contents = await invoke<string>('export_network_profiles', { profileId: null });
    await invoke('write_network_profile_export', { path, contents });
    return { count: this.networkProfileItems().length, path };
  }

  /**
   * Reads an exported file and adds the profiles it describes.
   *
   * Imported profiles arrive as new records without a password — the file never carries one —
   * so `needsPassword` lists the ones still waiting for credentials.
   */
  async importNetworkProfiles(): Promise<ImportSummary | null> {
    if (!isTauriRuntime()) {
      // The file to import lives on the machine running Termexo, not on the browsing device.
      return null;
    }
    const selected = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (!path) {
      return null;
    }
    const summary = await invoke<ImportSummary>('import_network_profiles', { path });
    // Imported rows come straight from the database, so the list is refetched rather than patched.
    await this.refreshNetworkProfiles();
    return summary;
  }

  private async refreshNetworkProfiles(): Promise<void> {
    this.networkProfileItems.set(await invoke<NetworkProfile[]>('list_network_profiles'));
  }

  async saveAccountProfile(input: AccountProfileInput): Promise<void> {
    if (!hasBackend()) {
      const existing = this.accountProfileItems().find((profile) => profile.id === input.id);
      this.upsertAccountProfile({
        ...input,
        isSystem: existing?.isSystem ?? false,
        authenticated: existing?.authenticated ?? false,
        diagnostic: existing?.diagnostic ?? this.i18n.t('agent.notSignedIn'),
      });
      return;
    }
    const profile = await invoke<AccountProfile>('save_account_profile', { input });
    if (profile.isDefault) {
      this.accountProfileItems.update((items) =>
        items.map((item) =>
          item.agentType === profile.agentType ? { ...item, isDefault: false } : item,
        ),
      );
    }
    this.upsertAccountProfile(profile);
  }

  async refreshAccountProfile(profileId: string): Promise<void> {
    if (!hasBackend()) {
      return;
    }
    const profile = await invoke<AccountProfile>('refresh_account_profile', { profileId });
    this.accountProfileItems.update((items) =>
      items.some((item) => item.id === profile.id)
        ? items.map((item) => (item.id === profile.id ? profile : item))
        : items,
    );
  }

  /**
   * Copies one account's user configuration onto another and returns what was copied.
   *
   * The backend decides what is portable; credentials and identity never are. The target is
   * re-read afterwards because a copied `settings.json` can change what its CLI reports.
   */
  async copyAccountConfiguration(sourceId: string, targetId: string): Promise<string[]> {
    if (!hasBackend()) {
      return [];
    }
    const copied = await invoke<string[]>('copy_account_configuration', {
      sourceProfileId: sourceId,
      targetProfileId: targetId,
    });
    await this.refreshAccountProfile(targetId);
    return copied;
  }

  async deleteAccountProfile(profileId: string): Promise<void> {
    const existing = this.accountProfileItems().find((item) => item.id === profileId);
    if (hasBackend()) {
      await invoke('delete_account_profile', { profileId });
    }
    this.accountProfileItems.update((items) => {
      const remaining = items.filter((item) => item.id !== profileId);
      if (!existing?.isDefault) {
        return remaining;
      }
      return remaining.map((item) =>
        item.agentType === existing.agentType && item.isSystem
          ? { ...item, isDefault: true }
          : item,
      );
    });
  }

  private installationFor(agentType: ManagedAgentType): AgentInstallation | null {
    return this.installationStates()[agentType]();
  }

  /** Records a freshly detected installation against the agent it belongs to. */
  private setInstallation(installation: AgentInstallation): void {
    const agentType = installation.agentType as ManagedAgentType;
    const state = this.installationStates()[agentType];
    if (!state) return;
    state.set(installation);
    this.detectionState.update((states) => ({ ...states, [agentType]: { status: 'complete' } }));
  }

  /** The signal holding each managed agent's installation, so neither lookup has to branch. */
  private installationStates(): Record<ManagedAgentType, WritableSignal<AgentInstallation | null>> {
    return {
      claude: this.installationState,
      codex: this.codexInstallationState,
      opencode: this.openCodeInstallationState,
      grok: this.grokInstallationState,
      pi: this.piInstallationState,
      antigravity: this.antigravityInstallationState,
      kimi: this.kimiInstallationState,
      amp: this.ampInstallationState,
    };
  }

  private browserInstallation(
    agentType: ManagedAgentType,
  ): AgentInstallation {
    const name = AGENT_LABELS[agentType];
    return {
      agentType,
      installed: false,
      healthy: false,
      diagnostic: this.i18n.t('agent.browserInstallation', { name }),
    };
  }

  private initializeBrowserPreview(): void {
    for (const type of Object.keys(DETECTION_COMMANDS) as ManagedAgentType[]) {
      this.setInstallation(this.browserInstallation(type));
    }
    if (this.modelProfileItems().length === 0) {
      this.modelProfileItems.set([
        {
          id: 'claude-default',
          name: 'Claude Sonnet',
          provider: 'Anthropic',
          isDefault: true,
          hasCredential: false,
          claudeEnabled: true,
          claudeModel: 'sonnet',
          codexEnabled: false,
          codexModel: '',
          planAlertThreshold: 80,
        },
        {
          id: 'codex-default',
          name: 'Codex configured default',
          provider: 'OpenAI',
          isDefault: false,
          hasCredential: false,
          claudeEnabled: false,
          claudeModel: '',
          codexEnabled: true,
          codexModel: '',
          planAlertThreshold: 80,
        },
      ]);
    }
    const managedAccounts = this.accountProfileItems().filter((profile) => !profile.isSystem);
    this.accountProfileItems.set([
      {
        id: 'claude-system',
        name: this.i18n.t('agent.systemAccount', { name: 'Claude' }),
        agentType: 'claude',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      {
        id: 'codex-system',
        name: this.i18n.t('agent.systemAccount', { name: 'ChatGPT' }),
        agentType: 'codex',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      {
        id: 'opencode-system',
        name: this.i18n.t('agent.systemAccount', { name: 'OpenCode' }),
        agentType: 'opencode',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      {
        id: 'pi-system',
        name: this.i18n.t('agent.systemAccount', { name: 'Pi' }),
        agentType: 'pi',
        loginMethod: 'interactive',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      {
        id: 'grok-system',
        name: this.i18n.t('agent.systemAccount', { name: 'Grok' }),
        agentType: 'grok',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      {
        id: 'kimi-system',
        name: this.i18n.t('agent.systemAccount', { name: 'Kimi Code' }),
        agentType: 'kimi',
        isDefault: true,
        isSystem: true,
        authenticated: true,
        diagnostic: this.i18n.t('agent.browserAccount'),
      },
      ...managedAccounts,
    ]);
  }

  private async loadProfiles(): Promise<void> {
    if (!hasBackend()) {
      return;
    }
    await this.run(async () => {
      const [modelProfiles, mcpProfiles, networkProfiles, accountProfiles] = await Promise.all([
        invoke<ModelProfile[]>('list_model_profiles'),
        invoke<McpProfile[]>('list_mcp_profiles'),
        invoke<NetworkProfile[]>('list_network_profiles'),
        invoke<AccountProfile[]>('list_account_profiles'),
      ]);
      this.modelProfileItems.set(modelProfiles);
      this.mcpProfileItems.set(mcpProfiles);
      this.networkProfileItems.set(networkProfiles);
      this.accountProfileItems.set(accountProfiles);
    });
  }

  private async loadSessions(): Promise<void> {
    await this.run(async () => {
      this.sessionItems.set(await invoke<AgentSession[]>('list_agent_sessions'));
    });
  }

  private async loadEvents(): Promise<void> {
    try {
      const events = await invoke<AgentEvent[]>('list_agent_events', { terminalId: null });
      this.permissions.observe(events.slice(0, MAX_RECENT_EVENTS).reverse());
      this.eventItems.set(events.slice(0, MAX_RECENT_EVENTS));
    } catch (error) {
      console.warn('Unable to load agent event history.', error);
    }
  }

  private async refreshAccountStatuses(): Promise<void> {
    const profileIds = this.accountProfileItems().map((profile) => profile.id);
    await Promise.allSettled(profileIds.map((profileId) => this.refreshAccountProfile(profileId)));
  }

  /**
   * Applies hook events as the backend broadcasts them.
   *
   * `sync_agent_events` moves a one-way cursor through the spool file, so whichever client polled
   * last would be the only one to see a batch. Every client instead learns about new events from
   * this broadcast, which makes the desktop window and a remote browser agree on terminal state.
   */
  private async watchEvents(): Promise<void> {
    await listen<AgentEvent[]>('agent-events', (event) => this.applyEvents(event.payload));
    await listen<string>('agent-installed', async ({ payload }) => {
      if (payload !== 'codex' && payload !== 'claude') return;
      // A probe that began before the package was replaced may still report the old version.
      await this.pendingDetections.get(payload)?.catch(() => undefined);
      await this.detectAgent(payload).catch(() => undefined);
    });
  }

  private applyEvents(events: AgentEvent[]): void {
    if (events.length === 0) {
      return;
    }
    this.permissions.observe(events);
    this.eventItems.update((items) =>
      [...[...events].reverse(), ...items].slice(0, MAX_RECENT_EVENTS),
    );
  }

  /** Drives the backend to drain the hook spool; the batch it produces arrives as an event. */
  private async syncEvents(): Promise<void> {
    if (!hasBackend() || this.syncEventsInFlight) {
      return;
    }
    this.syncEventsInFlight = true;
    try {
      await invoke('sync_agent_events');
    } catch (error) {
      console.warn('Agent event synchronization failed', error);
    } finally {
      this.syncEventsInFlight = false;
    }
  }

  /**
   * Reads the remaining allowance each provider reports.
   *
   * Deliberately not wired directly to the one-second event poll: these are third-party endpoints.
   * The inspector may request an activity refresh, while backend cache windows still control how
   * often each provider is contacted; a manual forced refresh is the only cache bypass.
   */
  async refreshProviderQuotas(workspaceId?: string, force = false): Promise<void> {
    if (!hasBackend()) {
      // Browser preview has no backend to reach the providers through, so every profile reports
      // the same reason rather than the panel appearing broken.
      this.providerQuotaItems.set(
        this.modelProfileItems().map((profile) => ({
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          official: true,
          entries: [],
          checkedAt: Date.now(),
          diagnostic: this.i18n.t('quota.browserUnavailable'),
          status: 'unknown' as const,
          failure: 'unsupported' as const,
        })),
      );
      return;
    }
    const request = ++this.quotaRequest;
    this.quotaLoadingState.set(true);
    try {
      const quotas = await invoke<ProviderQuota[]>('get_provider_quotas', { workspaceId, force });
      if (request === this.quotaRequest) this.providerQuotaItems.set(quotas);
    } catch (error) {
      if (request !== this.quotaRequest) return;
      const checkedAt = Date.now();
      const failure = /timeout|timed out|超时/i.test(String(error)) ? 'timeout' : 'network';
      this.providerQuotaItems.update(previous => {
        const rows = previous.length ? previous : this.modelProfileItems().map<ProviderQuota>(profile => ({
          profileId: profile.id, profileName: profile.name, provider: profile.provider, official: true, entries: [], checkedAt,
        }));
        return rows.map(row => ({
          ...row, failure, checkedAt, diagnostic: undefined,
          status: row.entries.length ? 'stale' : 'unknown',
          lastSuccessAt: row.entries.length ? row.lastSuccessAt ?? row.checkedAt : undefined,
        }));
      });
      console.warn('Unable to read provider quotas.', error);
    } finally {
      if (request === this.quotaRequest) this.quotaLoadingState.set(false);
    }
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.pendingOperations += 1;
    this.busyState.set(true);
    this.errorState.set(null);
    try {
      await action();
    } catch (error) {
      this.errorState.set(this.errorMessage(error));
    } finally {
      this.pendingOperations = Math.max(0, this.pendingOperations - 1);
      this.busyState.set(this.pendingOperations > 0);
    }
  }

  private async runValue<T>(action: () => Promise<T>): Promise<T> {
    this.pendingOperations += 1;
    this.busyState.set(true);
    this.errorState.set(null);
    try {
      return await action();
    } catch (error) {
      this.errorState.set(this.errorMessage(error));
      throw error;
    } finally {
      this.pendingOperations = Math.max(0, this.pendingOperations - 1);
      this.busyState.set(this.pendingOperations > 0);
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private upsertModelProfile(profile: ModelProfile): void {
    this.modelProfileItems.update((items) => {
      const normalized = items.map((item) =>
        profile.isDefault && item.id !== profile.id ? { ...item, isDefault: false } : item,
      );
      return normalized.some((item) => item.id === profile.id)
        ? normalized.map((item) => (item.id === profile.id ? profile : item))
        : [...normalized, profile];
    });
  }

  private upsertMcpProfile(profile: McpProfile): void {
    this.mcpProfileItems.update((items) =>
      items.some((item) => item.id === profile.id)
        ? items.map((item) => (item.id === profile.id ? profile : item))
        : [...items, profile],
    );
  }

  private upsertNetworkProfile(profile: NetworkProfile): void {
    this.networkProfileItems.update((items) =>
      items.some((item) => item.id === profile.id)
        ? items.map((item) => (item.id === profile.id ? profile : item))
        : [...items, profile],
    );
  }

  private upsertAccountProfile(profile: AccountProfile): void {
    this.accountProfileItems.update((items) =>
      items.some((item) => item.id === profile.id)
        ? items.map((item) => (item.id === profile.id ? profile : item))
        : [...items, profile],
    );
  }
}
