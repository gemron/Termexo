import { Injectable, signal } from '@angular/core';

import {
  updateTokenHistoryMap,
  type FloatingWidgetSettings,
  type FloatingWidgetSnapshot,
  type LiveTokenTelemetry,
} from '../models/floating-widget.models';
import type { Workspace } from '../models/workspace.models';
import { invoke, listen, type UnlistenFn } from './backend-bridge';
import { runtimeMode } from './tauri-runtime';

export interface FocusTerminalPayload {
  workspaceId?: string | null;
  terminalId?: string | null;
  action?: string | null;
  noticeId?: string | null;
}

export interface DismissNoticePayload {
  noticeId?: string | null;
  terminalId?: string | null;
  clearAll: boolean;
}

/**
 * Coordinates the OS-level transparent floating HUD window from the main Termexo window:
 * loads/persists enabled state (default on), samples real-time token telemetry across all six
 * agents, publishes deduped live snapshots, and forwards focus/refresh actions from the HUD.
 */
@Injectable({ providedIn: 'root' })
export class FloatingWidgetService {
  readonly enabled = signal(runtimeMode() === 'desktop');
  readonly initialized = signal(false);
  readonly saving = signal(false);
  readonly tokenTelemetry = signal<LiveTokenTelemetry | null>(null);
  readonly tokenHistory = signal<ReadonlyMap<string, readonly number[]>>(new Map());
  private loading?: Promise<void>;
  private tokenSampling = false;
  private lastPublishedSignature = '';
  private unlistenSettings?: UnlistenFn;

  initialize(): Promise<void> {
    if (this.initialized() || runtimeMode() !== 'desktop') return Promise.resolve();
    return (this.loading ??= this.load().catch((error) => {
      this.loading = undefined;
      throw error;
    }));
  }

  private async load(): Promise<void> {
    const settings = await invoke<FloatingWidgetSettings>('read_floating_widget_settings');
    this.enabled.set(settings.enabled);
    this.initialized.set(true);
    if (!this.unlistenSettings) {
      this.unlistenSettings = await listen<FloatingWidgetSettings>(
        'floating-widget:settings',
        (event) => {
          this.enabled.set(event.payload.enabled);
          if (event.payload.enabled) {
            this.lastPublishedSignature = '';
          }
        },
      );
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (runtimeMode() !== 'desktop' || this.saving()) return;
    this.saving.set(true);
    try {
      await this.initialize();
      const saved = await invoke<FloatingWidgetSettings>('set_floating_widget_enabled', {
        enabled,
      });
      this.enabled.set(saved.enabled);
      if (saved.enabled) {
        this.lastPublishedSignature = '';
      }
    } finally {
      this.saving.set(false);
    }
  }

  async refreshTokenUsage(workspaces: readonly Workspace[]): Promise<void> {
    if (runtimeMode() !== 'desktop' || this.tokenSampling) return;
    const terminals = workspaces.flatMap((ws) =>
      ws.terminals
        .filter((t) => t.agentType !== 'shell' && !t.commonActionId)
        .map((t) => ({
          terminalId: t.id,
          agentType: t.agentType,
          nativeSessionId: t.nativeSessionId ?? null,
          workingDirectory: t.workingDirectory || ws.projectPath,
          status: t.status,
          accountProfileId: t.accountProfileId ?? null,
        })),
    );
    if (terminals.length === 0) {
      this.tokenTelemetry.set({
        updatedAt: Date.now(),
        totalTokens: 0,
        totalTokensPerSec: 0,
        terminals: [],
      });
      if (this.tokenHistory().size > 0) {
        this.tokenHistory.set(new Map());
      }
      return;
    }
    this.tokenSampling = true;
    try {
      const telemetry = await invoke<LiveTokenTelemetry>('read_live_token_usage', { terminals });
      this.tokenTelemetry.set(telemetry);
      const openIds = new Set(terminals.map((item) => item.terminalId));
      this.tokenHistory.set(updateTokenHistoryMap(this.tokenHistory(), telemetry, openIds));
    } catch {
      // Transient file read errors during concurrent CLI writes are retried on the next tick.
    } finally {
      this.tokenSampling = false;
    }
  }

  async publishSnapshot(snapshot: FloatingWidgetSnapshot): Promise<void> {
    if (runtimeMode() !== 'desktop') return;
    const signature = JSON.stringify({
      language: snapshot.language,
      mood: snapshot.mood,
      activeCount: snapshot.activeCount,
      waitingCount: snapshot.waitingCount,
      failedCount: snapshot.failedCount,
      totalAgents: snapshot.totalAgents,
      totalTokens: snapshot.totalTokens,
      tokensPerSec: snapshot.tokensPerSec,
      tokenTelemetryAvailable: snapshot.tokenTelemetryAvailable,
      agents: snapshot.agents,
      quotas: snapshot.quotas,
      quotaDiagnostics: snapshot.quotaDiagnostics ?? [],
      notices: snapshot.notices.map((n) => ({
        id: n.id,
        kind: n.kind,
        tone: n.tone,
        title: n.title,
        detail: n.detail,
        workspaceId: n.workspaceId,
        terminalId: n.terminalId,
        terminalStatus: n.terminalStatus,
        action: n.action,
      })),
    });
    if (signature === this.lastPublishedSignature) return;
    this.lastPublishedSignature = signature;
    try {
      await invoke('publish_floating_widget_snapshot', { snapshot });
    } catch {
      // Transient IPC failures while the floating window is closing should not disturb the workbench.
    }
  }

  async onFocusTerminal(handler: (payload: FocusTerminalPayload) => void): Promise<UnlistenFn> {
    if (runtimeMode() !== 'desktop') return () => {};
    return listen<FocusTerminalPayload>('floating-widget:focus-terminal', (event) => {
      handler(event.payload ?? {});
    });
  }

  async onDismissNotice(handler: (payload: DismissNoticePayload) => void): Promise<UnlistenFn> {
    if (runtimeMode() !== 'desktop') return () => {};
    return listen<DismissNoticePayload>('floating-widget:dismiss-notice', (event) => {
      handler(event.payload ?? { clearAll: false });
    });
  }

  async onQuotaRefreshRequested(handler: () => void): Promise<UnlistenFn> {
    if (runtimeMode() !== 'desktop') return () => {};
    return listen<void>('floating-widget:refresh-quota', () => {
      handler();
    });
  }
}
