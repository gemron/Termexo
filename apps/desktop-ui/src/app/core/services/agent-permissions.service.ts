import { inject, Injectable, signal } from '@angular/core';
import { I18nService } from '../i18n/i18n.service';
import type { AgentEvent } from '../models/agent.models';
import { agentApprovalOption } from '../models/approval.models';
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
  server?: 'enabled' | 'disabled' | 'noResult';
}
const unavailableText = 'automodecantcheckactionsinthissession';
const serverLabels = {
  noResult: 'automodeserver:disablednoresultcameback',
  disabled: 'automodeserver:disabled',
  enabled: 'automodeserver:enabled',
} as const;
const serverStates = Object.keys(serverLabels) as (keyof typeof serverLabels)[];
const messages = [unavailableText, ...Object.values(serverLabels)];
const longest = Math.max(...messages.map(message => message.length));
const prefixes = new Map<string, number>([['', 0]]);
for (const message of messages) {
  for (let i = 1; i < message.length; i++) {
    // A ConPTY read can end in the middle of a color or cursor control. Its
    // parameters do not matter here, only whether ESC or ESC [ is still open.
    for (const control of ['', '\x1b', '\x1b[']) {
      const prefix = message.slice(0, i) + control;
      if (!prefixes.has(prefix)) prefixes.set(prefix, prefixes.size);
    }
  }
}
const prefixText = [...prefixes.keys()];

function usesAcceptEdits(session: TerminalSession): boolean {
  return /(?:^|\s)--permission-mode acceptEdits(?:\s|$)/.test(session.command ?? '');
}

function attached(session: TerminalSession): boolean {
  return /\sattach\s+['"]?[\w-]+['"]?$/.test(session.command ?? '');
}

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
        server: last?.revision === revision && (last.mode ?? 'auto') === mode ? last.server : undefined,
        unavailable: mode === 'auto' && last?.revision === revision && last.unavailable,
      });
    }
  }

  // Only a prefix ID crosses PTY chunks, never a command, raw output or credential.
  // The server row is informational. Only the Claude hook above reports the permission mode.
  observeOutput(session: TerminalSession, data: string, prefix: number): number {
    if (session.agentType !== 'claude' || session.accountLogin || attached(session)) return 0;
    const revision = session.runtimeRevision ?? 0;
    const last = this.reports().get(session.id);
    if (last && last.revision > revision) return 0;
    if (!prefix && !/[aA]/.test(data)) return 0;
    const current = last?.revision === revision ? last : undefined;
    const raw = (prefixText[prefix] ?? '') + data;
    const partial = raw.match(/\x1b(?:\[[0-?]*[ -/]*)?$/)?.[0] ?? '';
    const complete = partial ? raw.slice(0, -partial.length) : raw;
    const text = stripTerminalControl(complete).toLowerCase().replace(/[^a-z:]/g, '');
    // Claude can enter Auto through permissions.defaultMode even without a launch flag.
    const canUseAuto = current?.mode
      ? current.mode === 'auto'
      : !usesAcceptEdits(session) && (session.approvalLevel
        ? session.approvalLevel === 'auto'
        : !session.claudePermissionMode);
    const warning = canUseAuto && text.includes(unavailableText);
    let server: ClaudeReport['server'];
    let latest = -1;
    for (const state of serverStates) {
      const position = text.lastIndexOf(serverLabels[state]);
      if (position > latest) {
        latest = position;
        server = state;
      }
    }
    if (warning || server) {
      this.record(session.id, {
        revision, at: 0, ...current,
        unavailable: warning || current?.unavailable,
        server: server ?? current?.server,
      });
    }
    for (let i = Math.max(0, text.length - longest + 1); i < text.length; i++) {
      if (text[i] !== 'a') continue;
      const id = prefixes.get(text.slice(i) + partial.slice(0, 2));
      if (id) return id;
    }
    return 0;
  }

  claudeDetails(session: TerminalSession) {
    if (session.agentType !== 'claude' || session.accountLogin || attached(session)) return null;
    const last = this.reports().get(session.id);
    const report = last?.revision === (session.runtimeRevision ?? 0) ? last : undefined;
    const autoMode = usesAcceptEdits(session) ? 'acceptEdits' as const : 'auto' as const;
    const requested = session.approvalLevel
      ? session.approvalLevel === 'full'
        ? ('bypassPermissions' as const)
        : session.approvalLevel === 'manual'
          ? ('default' as const)
          : autoMode
      : session.autoConfirm
        ? autoMode
        : session.claudePermissionMode;
    return {
      requested,
      mode: report?.mode,
      server: report?.server,
      unavailable: report?.unavailable,
    };
  }

  private record(id: string, report: ClaudeReport): void {
    const reports = this.reports();
    const last = reports.get(id);
    if (
      last?.revision === report.revision &&
      last.mode === report.mode &&
      last.server === report.server &&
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
      if (session.approvalLevel && session.agentType !== 'shell') {
        const option = agentApprovalOption(session.agentType, session.approvalLevel);
        const badge =
          session.approvalLevel === 'full'
            ? 'ALL'
            : session.approvalLevel === 'auto'
              ? 'AUTO'
              : 'MANUAL';
        return {
          badge,
          title: this.i18n.t(option.detailKey),
        };
      }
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
    const current = this.claudeDetails(session);
    if (!current) {
      return { badge: 'LIVE', title: this.i18n.t('terminal.permissionAttached') };
    }
    const { requested } = current;
    if (current.unavailable)
      return { badge: 'AUTO!', title: this.i18n.t('terminal.autoUnavailable') };
    const mode = current.mode;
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
          (mode === 'auto' ? ' ' + this.i18n.t(current.server
            ? 'terminal.serverHelp.' + current.server : 'launch.claudeAutoHelp') : '') +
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
