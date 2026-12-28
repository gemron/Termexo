import { launchOverrides } from '../models/approval.models';
import { Injectable, inject, signal } from '@angular/core';

import { I18nService } from '../i18n/i18n.service';
import type { CodexUpdatePhase } from '../models/codex-update';
import { explicitCliModel } from '../models/launch-model-choice';
import type { TerminalSession } from '../models/workspace.models';
import { AgentStartupService } from './agent-startup.service';
import { AgentService } from './agent.service';
import { AppStateService } from './app-state.service';
import { RemoteConnectionService } from './remote-connection.service';
import { TerminalGatewayService } from './terminal-gateway.service';
import { terminalStatusAfterStart } from '../../terminal/terminal-startup-status';

const FINISH_RETRY_DELAYS_MS = [100, 150, 250, 500, 1_000, 2_000] as const;

interface Update {
  revision: number;
  phase: CodexUpdatePhase;
  message: string;
}

/** Coordinates an in-place self-update with the tab and the startup task that own it. */
@Injectable({ providedIn: 'root' })
export class CodexUpdateService {
  private readonly state = inject(AppStateService);
  private readonly agents = inject(AgentService);
  private readonly startup = inject(AgentStartupService);
  private readonly gateway = inject(TerminalGatewayService);
  private readonly remote = inject(RemoteConnectionService);
  private readonly i18n = inject(I18nService);
  private readonly updates = signal<ReadonlyMap<string, Update>>(new Map());
  private readonly restarted = new Map<string, number>();
  private readonly reclaimed = new Map<string, number>();

  current(terminal: TerminalSession): Update | undefined {
    const update = this.updates().get(terminal.id);
    return update?.revision === (terminal.runtimeRevision ?? 0) ? update : undefined;
  }

  /** True when the updater reclaimed this revision's PTY, even if relaunch later failed. */
  ownsIntentionalExit(terminal: TerminalSession): boolean {
    const revision = terminal.runtimeRevision ?? 0;
    return this.current(terminal)?.phase === 'restarting' || this.reclaimed.get(terminal.id) === revision;
  }

  forget(id: string): void {
    this.restarted.delete(id);
    this.reclaimed.delete(id);
    this.clear(id);
  }

  clear(id: string): void {
    if (!this.updates().has(id)) return;
    this.updates.update((previous) => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  private show(id: string, revision: number, phase: CodexUpdatePhase, key: string): Update {
    const update = { revision, phase, message: this.i18n.t(key) };
    this.updates.update((previous) => new Map(previous).set(id, update));
    return update;
  }

  private fail(id: string, revision: number, key: string): void {
    const update = this.show(id, revision, 'failed', key);
    this.startup.failCodexUpdate(id, update.message);
  }

  async handle(
    terminal: TerminalSession, workspaceId: string, phase: CodexUpdatePhase, cols: number, rows: number,
  ): Promise<void> {
    if (terminal.agentType !== 'codex' || terminal.accountLogin || this.remote.readOnly()) return;
    const { id, runtimeRevision: revision = 0 } = terminal;
    const find = () => this.state.workspaces().find((w) => w.id === workspaceId)?.terminals.find((t) => t.id === id);
    const matches = (t?: TerminalSession) => t && t.agentType === 'codex' && !t.accountLogin &&
      (t.runtimeRevision ?? 0) === revision && t.accountProfileId === terminal.accountProfileId &&
      t.profileId === terminal.profileId && !this.remote.readOnly();
    if (!matches(find()) || this.current(terminal)?.phase === 'restarting' || this.state.hasTerminalExited(id)) return;
    const cancelPausedStartup = this.startup.pauseForCodexUpdate(id);
    if (this.restarted.get(id) === revision) {
      // The replacement must not enter a self-update/relaunch loop.
      this.fail(id, revision, 'codexUpdate.repeated');
      return;
    }
    if (phase === 'failed') {
      this.fail(id, revision, 'codexUpdate.failed');
      return;
    }
    if (phase === 'installing') {
      this.show(id, revision, phase, 'codexUpdate.installing');
      return;
    }

    const update = this.show(id, revision, phase, 'codexUpdate.restarting');
    let finished = false;
    let targetRevision = revision;
    try {
      // The success line precedes the npm shim's exit. Never type a command or an Enter
      // into PowerShell, and never replace an unverified process or a newer launch.
      for (const delay of FINISH_RETRY_DELAYS_MS) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
        if (this.updates().get(id) !== update || !matches(find())) return;
        if (await this.gateway.finishCodexUpdate(id, revision)) {
          finished = true;
          this.reclaimed.set(id, revision);
          break;
        }
      }
      const source = find();
      if (!source || !matches(source) || this.updates().get(id) !== update) return;
      if (!finished) {
        this.fail(id, revision, 'codexUpdate.unconfirmed');
        return;
      }
      // A terminal's own session is authoritative. "resume --last" can pick a different tab.
      const sessionId = source.nativeSessionId?.trim() || undefined;
      const initialPrompt = this.startup.pendingCodexPrompt(id);
      const launch = await this.agents.prepareCodexLaunch({
        terminalId: id, workspaceId, sessionId, requireSession: !!sessionId,
        ...launchOverrides(source),
        model: explicitCliModel(source.model), profileId: source.profileId,
        accountProfileId: source.accountProfileId,
        ...(source.approvalLevel ? { approvalLevel: source.approvalLevel } : { autoConfirm: source.autoConfirm }),
        initialPrompt,
      });
      if (this.updates().get(id) !== update || !matches(find())) return;
      if (!this.state.restartTerminalWithProfile(id, launch.baseCommand ?? launch.command, {
        model: source.model, profileId: source.profileId,
        accountProfileId: source.accountProfileId, preserveNativeSessionId: sessionId,
      }, workspaceId)) return;
      const next = find();
      targetRevision = revision + 1;
      if (!next || next.runtimeRevision !== targetRevision) return;
      this.restarted.set(id, targetRevision);
      this.startup.resumeAfterCodexUpdate(id, targetRevision, this.i18n.t('codexUpdate.notReady'), !!launch.initialPromptHandled);
      // Also start an inactive tab. The gateway coalesces a simultaneous panel attachment.
      const started = await this.gateway.start(next, cols, rows, workspaceId);
      const active = find();
      if (!active || active.runtimeRevision !== targetRevision || started.runtimeRevision !== targetRevision) return;
      const status = terminalStatusAfterStart(active);
      if (status) this.state.updateTerminalStatus(id, status);
      this.startup.markRuntimeStarted(id);
      void this.agents.detectCodex().catch(() => undefined);
    } catch {
      if (this.updates().get(id) !== update || (find()?.runtimeRevision ?? 0) !== targetRevision) return;
      if (finished) this.state.markTerminalExited(id, 'FAILED');
      this.fail(id, targetRevision, finished ? 'codexUpdate.restartFailed' : 'codexUpdate.unconfirmed');
    } finally {
      if (this.updates().get(id) === update) {
        cancelPausedStartup?.();
        this.clear(id);
      }
    }
  }
}
