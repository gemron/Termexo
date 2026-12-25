import { inject, Injectable, signal } from '@angular/core';
import { I18nService } from '../i18n/i18n.service';
import type { AgentEvent } from '../models/agent.models';
import type { TerminalSession } from '../models/workspace.models';
import { stripTerminalControl } from '../models/terminal-output';

const modes = {
  default: 'MANUAL',
  auto: 'AUTO',
  acceptEdits: 'EDIT',
  dontAsk: 'NO ASK',
  plan: 'PLAN',
  bypassPermissions: 'BYPASS',
} as const;
type Mode = keyof typeof modes;
interface ClaudeReport {
  revision: number;
  at: number;
  mode?: Mode;
  unavailable?: boolean;
}
const unavailableText = 'automodecantcheckactionsinthissession';

/** Keep a live report separate from the saved launch choice. Never infer a grant from output. */
@Injectable({ providedIn: 'root' })
export class AgentPermissionsService {
  private readonly i18n = inject(I18nService);
  private readonly reports = signal(new Map<string, ClaudeReport>());

  observe(events: readonly AgentEvent[]): void {
    for (const event of events) {
      if (event.agentType !== 'claude') continue;
      const revision = event.detail?.['runtime_revision'];
      const mode = event.detail?.['permission_mode'];
      if (typeof revision !== 'number' || typeof mode !== 'string' || !Object.hasOwn(modes, mode))
        continue;
      const last = this.reports().get(event.terminalId);
      if (
        last &&
        (last.revision > revision || (last.revision === revision && last.at > event.createdAt))
      )
        continue;
      this.record(event.terminalId, {
        revision,
        at: event.createdAt,
        mode: mode as Mode,
        unavailable: mode === 'auto' && last?.revision === revision && last.unavailable,
      });
    }
  }

  // Only keep the length of a matching prefix across PTY chunks, never the user's text.
  observeOutput(session: TerminalSession, data: string, prefix: number): number {
    if (session.agentType !== 'claude') return 0;
    const revision = session.runtimeRevision ?? 0;
    const last = this.reports().get(session.id);
    const current = last?.revision === revision ? last : undefined;
    if (current?.unavailable || (current?.mode ? current.mode !== 'auto' : !session.autoConfirm))
      return 0;
    const text =
      unavailableText.slice(0, prefix) +
      stripTerminalControl(data)
        .toLowerCase()
        .replace(/[^a-z]/g, '');
    if (text.includes(unavailableText)) {
      this.record(session.id, { revision, at: 0, ...current, unavailable: true });
      return 0;
    }
    for (let n = Math.min(text.length, unavailableText.length - 1); n > 0; n--) {
      if (text.endsWith(unavailableText.slice(0, n))) return n;
    }
    return 0;
  }

  private record(id: string, report: ClaudeReport): void {
    const reports = this.reports();
    const last = reports.get(id);
    if (
      last?.revision === report.revision &&
      last.mode === report.mode &&
      last.unavailable === report.unavailable
    ) {
      last.at = report.at;
      return;
    }
    const next = new Map(reports);
    next.delete(id);
    next.set(id, report);
    if (next.size > 512) next.delete(next.keys().next().value!);
    this.reports.set(next);
  }

  status(session: TerminalSession): { badge: string; title: string } | null {
    if (session.accountLogin) return null;
    if (session.agentType !== 'claude') {
      if (!session.autoConfirm) return null;
      const agent = session.agentType;
      if (agent === 'pi' || agent === 'amp' || agent === 'shell') return null;
      return {
        badge: agent === 'antigravity' || agent === 'grok' || agent === 'kimi' ? 'ALL' : 'AUTO',
        title:
          this.i18n.t('terminal.permissionRequested') +
          ' ' +
          this.i18n.t('launch.' + agent + 'AutoConfirmHelp'),
      };
    }
    if (/\sattach\s+['"]?[\w-]+['"]?$/.test(session.command ?? '')) {
      return { badge: 'LIVE', title: this.i18n.t('terminal.permissionAttached') };
    }
    const last = this.reports().get(session.id);
    const current = last?.revision === (session.runtimeRevision ?? 0) ? last : undefined;
    const requested = session.autoConfirm ? 'auto' : session.claudePermissionMode;
    if (current?.unavailable)
      return { badge: 'AUTO!', title: this.i18n.t('terminal.autoUnavailable') };
    const mode = current?.mode;
    if (mode) {
      if (mode === 'default' && !requested) return null;
      const title = this.i18n.t('terminal.permissionReported', { mode });
      return {
        badge: modes[mode],
        title:
          title +
          (requested && requested !== mode
            ? ' ' + this.i18n.t('terminal.permissionMismatch', { requested })
            : '') +
          (mode === 'auto' ? ' ' + this.i18n.t('launch.claudeAutoHelp') : '') +
          (mode === 'dontAsk' ? ' ' + this.i18n.t('launch.claudeDontAskHelp') : ''),
      };
    }
    return requested && Object.hasOwn(modes, requested)
      ? {
          badge: modes[requested] + '?',
          title: this.i18n.t('terminal.permissionPending', { requested }),
        }
      : null;
  }
}
