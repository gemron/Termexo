import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  isAccountAgentType,
  resolveAccountProfileId,
  type AccountProfile,
  type NetworkTestResult,
} from '../models/agent.models';
import type { CheckKind, DiagnosticContext } from '../models/diagnostic-context';
import { ACCOUNT_QUOTA_PREFIX } from '../models/terminal-quota';
import { AGENT_LABELS } from '../models/workspace.models';
import { AgentService } from './agent.service';
import { invoke } from './backend-bridge';
import { RemoteConnectionService } from './remote-connection.service';
import { hasBackend } from './tauri-runtime';

export type FixTab = 'cli' | 'models' | 'accounts' | 'network' | 'remote';
interface Result {
  state: 'passed' | 'failed' | 'unknown';
  detail: string;
  tab: FixTab;
  profileId?: string;
}

export interface DiagnosticRow extends Omit<Result, 'state' | 'tab'> {
  kind: CheckKind;
  state: Result['state'] | 'checking' | 'cancelled';
  tab?: FixTab;
}

/** Scoped to one settings dialog so changing tabs preserves the focused results. */
@Injectable()
export class DiagnosticChecks {
  private readonly agents = inject(AgentService);
  private readonly remote = inject(RemoteConnectionService);
  private generation = 0;
  private context?: DiagnosticContext;
  private workspaceId = '';
  readonly rows = signal<DiagnosticRow[]>([]);
  readonly checking = computed(() => this.rows().some((row) => row.state === 'checking'));
  readonly ready = computed(
    () => this.rows().length > 0 && this.rows().every((row) => row.state === 'passed'),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  start(context: DiagnosticContext, workspaceId: string): Promise<void> {
    this.context = context;
    this.workspaceId = context.returnTo?.workspaceId ?? workspaceId;
    this.rows.set(
      [...new Set(context.focusChecks)].map((kind) => ({ kind, state: 'checking', detail: '' })),
    );
    return this.run();
  }

  cancel(): void {
    this.generation++;
    this.rows.update((rows) =>
      rows.map((row) => (row.state === 'checking' ? { ...row, state: 'cancelled' } : row)),
    );
  }

  async run(): Promise<void> {
    const context = this.context;
    if (!context) return;
    const generation = ++this.generation;
    const pending = this.rows().filter((row) => row.state !== 'passed');
    this.rows.update((rows) =>
      rows.map((row) => (row.state === 'passed' ? row : { ...row, state: 'checking', detail: '' })),
    );
    // Issue one probe at a time. Cancellation discards the in-flight result and
    // prevents all remaining probes, without changing any user configuration.
    for (const { kind } of pending) {
      if (generation !== this.generation) return;
      let result: Result;
      try {
        result = await this.probe(kind, context);
      } catch (error) {
        result = {
          state: 'failed',
          detail: error instanceof Error ? error.message : String(error),
          tab: kind === 'account' ? 'accounts' : kind,
        };
      }
      if (generation !== this.generation) return;
      this.rows.update((rows) =>
        rows.map((row) => (row.kind === kind ? { kind, ...result } : row)),
      );
    }
  }

  private async probe(kind: CheckKind, context: DiagnosticContext): Promise<Result> {
    if (this.remote.disconnected())
      return { state: 'failed', detail: 'workbench.offline', tab: 'remote' };
    const profileId = context.quotaProfileId;
    const accountId = profileId?.startsWith(ACCOUNT_QUOTA_PREFIX)
      ? profileId.slice(ACCOUNT_QUOTA_PREFIX.length)
      : context.accountProfileId;
    const accounts = this.agents.accountProfiles();
    const agent = accounts.find((a) => a.id === accountId)?.agentType ?? context.agentType;
    if (kind === 'remote') {
      if (this.remote.mode === 'remote') await invoke('list_live_terminals');
      return { state: 'passed', detail: 'common.connected', tab: 'remote' };
    }
    if (kind === 'cli') {
      if (!agent || agent === 'shell')
        return { state: 'unknown', detail: 'common.notDetected', tab: 'cli' };
      const cli = await this.agents.checkInstallation(agent);
      return {
        state: cli.healthy ? 'passed' : 'failed',
        tab: 'cli',
        detail: [
          AGENT_LABELS[agent],
          cli.version,
          cli.executablePath,
          !cli.healthy && cli.diagnostic,
        ]
          .filter(Boolean)
          .join(' · '),
      };
    }
    if (kind === 'account') {
      const model = this.agents.modelProfiles().find((profile) => profile.id === profileId);
      if (model)
        return {
          state: model.hasCredential ? 'passed' : 'failed',
          tab: 'models',
          profileId: model.id,
          detail: model.hasCredential ? 'checks.credential' : 'checks.noCredential',
        };
      const usable =
        context.accountProfileId ??
        (agent && isAccountAgentType(agent) ? resolveAccountProfileId(accounts, agent) : undefined);
      const profile = accounts.find((a) => a.id === (accountId ?? usable));
      if (!profile) return { state: 'unknown', detail: 'checks.noAccount', tab: 'accounts' };
      const status = hasBackend()
        ? await invoke<AccountProfile>('check_account_login', { profileId: profile.id })
        : profile;
      return {
        state: status.authenticated ? 'passed' : 'failed',
        tab: 'accounts',
        profileId: profile.id,
        detail: [profile.name, status.diagnostic].filter(Boolean).join(' · '),
      };
    }
    const profiles = this.agents.networkProfiles();
    const defaults = profiles.filter((p) => p.enabled && p.isDefault);
    const selected =
      context.networkProfileId ??
      (
        defaults.find((p) => p.scope === 'workspace' && p.workspaceId === this.workspaceId) ??
        defaults.find((p) => p.scope === 'global')
      )?.id;
    if (!hasBackend() && !selected)
      return { state: 'unknown', tab: 'network', detail: 'agent.browserNetworkTest' };
    const status = selected
      ? await this.agents.testNetworkProfile(selected)
      : await invoke<NetworkTestResult>('check_direct_network', { agentType: agent });
    return {
      state: status.healthy ? 'passed' : 'failed',
      tab: 'network',
      profileId: selected,
      detail: [status.target, status.latencyMs + ' ms', !status.healthy && status.message]
        .filter(Boolean)
        .join(' · '),
    };
  }
}
