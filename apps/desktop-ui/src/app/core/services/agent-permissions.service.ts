import { inject, Injectable, signal } from '@angular/core';
import '../i18n/approval.i18n';
import { I18nService } from '../i18n/i18n.service';
import type { AgentEvent } from '../models/agent.models';
import {
  agentApprovalOption,
  claudeApprovalLevel,
  isApprovalLevel,
  requestedClaudeMode,
  savedTerminalApprovalLevel,
  type ApprovalLevel,
  type NativePermissionMode,
} from '../models/approval.models';
import type { TerminalSession } from '../models/workspace.models';
import { stripTerminalControl } from '../models/terminal-output';

const modes = {
  default: 'MANUAL',
  auto: 'AUTO',
  acceptEdits: 'EDIT',
  dontAsk: 'NO ASK',
  plan: 'PLAN',
  bypassPermissions: 'BYPASS',
  ask: 'ASK',
  'always-approve': 'ALWAYS',
} as const satisfies Record<NativePermissionMode, string>;
type Mode = NativePermissionMode;
interface ModeSwitch {
  previous?: Mode;
  until: number;
}
interface PermissionReport {
  agentType: 'claude' | 'codex' | 'grok';
  revision: number;
  at: number;
  reportedAt?: number;
  mode?: Mode;
  /** A screen hint is never treated as a hook report or persisted as a policy. */
  screenMode?: Mode;
  switching?: ModeSwitch;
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

function attached(session: TerminalSession): boolean {
  return /\sattach\s+['"]?[\w-]+['"]?$/.test(session.command ?? '');
}

/** Keep a live report separate from the saved launch choice. Never infer a grant from output. */
@Injectable({ providedIn: 'root' })
export class AgentPermissionsService {
  private readonly i18n = inject(I18nService);
  private readonly reports = signal(new Map<string, PermissionReport>());

  private reportFor(session: TerminalSession) {
    const last = this.reports().get(session.id);
    return last?.agentType === session.agentType && last.revision === (session.runtimeRevision ?? 0)
      ? last : undefined;
  }

  observe(events: readonly AgentEvent[]): void {
    for (const event of events) {
      const { agentType } = event;
      if (agentType !== 'claude' && agentType !== 'codex' && agentType !== 'grok') continue;
      const revision = event.detail?.['runtime_revision'];
      const mode = event.detail?.['permission_mode'];
      if (
        typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
        typeof mode !== 'string' || !Object.hasOwn(modes, mode) || event.detail['agent_id'] != null ||
        (agentType !== 'grok' && (mode === 'ask' || mode === 'always-approve')) ||
        (agentType === 'grok' && (event.detail['subagentType'] || event.detail['subagent_type']))
      ) {
        continue;
      }
      const last = this.reports().get(event.terminalId);
      if (last && last.revision > revision) continue;
      const current = last?.revision === revision && last.agentType === agentType ? last : undefined;
      if (current && (current.at > event.createdAt ||
          (current.at === event.createdAt && (current.switching || current.screenMode)))) continue;
      const claude = agentType === 'claude' ? current : undefined;
      this.record(event.terminalId, {
        agentType,
        revision,
        at: event.createdAt,
        mode: mode as Mode,
        server: (claude?.mode ?? 'auto') === mode ? claude?.server : undefined,
        unavailable: mode === 'auto' && claude?.unavailable,
      });
    }
  }

  /** A local shortcut can change the running mode before the next hook. */
  beginModeSwitch(session: TerminalSession): (() => void) | undefined {
    const { agentType } = session;
    if ((agentType !== 'claude' && agentType !== 'grok') || session.accountLogin ||
        session.commonActionId || (agentType === 'claude' && attached(session))) return;
    const revision = session.runtimeRevision ?? 0;
    const last = this.reports().get(session.id);
    if (last && last.revision > revision) return;
    const current = this.reportFor(session);
    const switching = { previous: current?.mode ?? current?.screenMode, until: Date.now() + 3000 };
    this.record(session.id, {
      agentType, revision, at: current?.at ?? 0,
      switching,
    });
    // Failed writes must not leave a mode change pending. A newer shortcut or hook wins.
    return () => {
      if (this.reportFor(session)?.switching !== switching) return;
      this.record(session.id, current ?? { agentType, revision, at: 0 });
    };
  }

  pendingModeSwitch(session: TerminalSession) {
    const pending = this.reportFor(session)?.switching;
    return pending && Date.now() <= pending.until ? pending : undefined;
  }

  observeModeFooter(session: TerminalSession, pending: ModeSwitch, mode: Mode): void {
    // Delayed xterm callbacks from a previous key, tab or process cannot override a newer report.
    if (session.agentType !== 'claude' || this.pendingModeSwitch(session) !== pending || mode === pending.previous) return;
    const current = this.reportFor(session)!;
    this.record(session.id, { ...current, switching: undefined, screenMode: mode });
  }

  approvalState(session: TerminalSession) {
    const saved = savedTerminalApprovalLevel(session);
    const report = this.reportFor(session);
    const mode = report?.mode ?? report?.screenMode;
    const source = report?.mode ? 'reported' : report?.screenMode ? 'screen'
      : report?.switching ? 'pending' : 'launch';
    // Keep Grok and Codex mode names as reported. They do not describe every approval rule.
    const level = source === 'launch' ? saved
      : mode && session.agentType === 'claude' ? claudeApprovalLevel(mode) : undefined;
    return { saved, level, mode, source, reportedAt: report?.reportedAt } as const;
  }

  /** Only skip a restart when the saved level and the actual Claude mode both match. */
  alreadyApplied(session: TerminalSession, level: ApprovalLevel): boolean {
    if (session.status === 'FAILED' || session.agentType !== 'claude' ||
        savedTerminalApprovalLevel(session) !== level) return false;
    const details = this.claudeDetails(session);
    if (level === 'native') return true;
    // An older saved Auto launch on a gateway could actually be acceptEdits.
    if (level === 'auto' && details?.requested !== 'auto') return false;
    return !!details?.mode && !details.unavailable && details.mode === details.requested;
  }

  // Only a prefix ID crosses PTY chunks, never a command, raw output or credential.
  // The server row is informational. Only the Claude hook above reports the permission mode.
  observeOutput(session: TerminalSession, data: string, prefix: number): number {
    if (session.agentType !== 'claude' || session.accountLogin || attached(session)) return 0;
    const revision = session.runtimeRevision ?? 0;
    const last = this.reports().get(session.id);
    if (last && last.revision > revision) return 0;
    if (!prefix && !/[aA]/.test(data)) return 0;
    const current = this.reportFor(session);
    const raw = (prefixText[prefix] ?? '') + data;
    const partial = raw.match(/\x1b(?:\[[0-?]*[ -/]*)?$/)?.[0] ?? '';
    const complete = partial ? raw.slice(0, -partial.length) : raw;
    const text = stripTerminalControl(complete).toLowerCase().replace(/[^a-z:]/g, '');
    // Claude can enter Auto through permissions.defaultMode even without a launch flag.
    const warning = text.includes(unavailableText) &&
      (current?.mode ?? current?.screenMode ?? requestedClaudeMode(session) ?? 'auto') === 'auto';
    let server: PermissionReport['server'];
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
        agentType: 'claude', revision, at: 0, ...current,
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
    const report = this.reportFor(session);
    return {
      requested: requestedClaudeMode(session),
      mode: report?.mode,
      server: report?.server,
      unavailable: report?.unavailable,
    };
  }

  private record(id: string, report: PermissionReport): void {
    const reports = this.reports();
    const last = reports.get(id);
    if (report.mode || report.screenMode) {
      report.reportedAt = report.mode ? report.at : report.screenMode === last?.screenMode ? last?.reportedAt : Date.now();
    }
    if (
      last?.revision === report.revision &&
      last.agentType === report.agentType &&
      last.switching === report.switching &&
      last.screenMode === report.screenMode &&
      last.mode === report.mode &&
      last.server === report.server &&
      last.unavailable === report.unavailable
    ) {
      last.at = report.at;
      last.reportedAt = report.reportedAt;
      return;
    }
    const next = new Map(reports);
    next.delete(id);
    next.set(id, report);
    if (next.size > 512) next.delete(next.keys().next().value!);
    this.reports.set(next);
  }

  status(session: TerminalSession): { badge: string; title: string } | null {
    if (session.accountLogin || session.commonActionId || session.agentType === 'shell') return null;
    const report = this.reportFor(session);
    if (report?.switching) return { badge: '…', title: this.i18n.t('approval.pending') };
    if (session.agentType !== 'claude') {
      if (report?.mode) {
        const badge = report.mode === 'default' ? 'DEFAULT' : modes[report.mode];
        return { badge, title: this.i18n.t('approval.reported', { mode: report.mode }) };
      }
      const level = savedTerminalApprovalLevel(session);
      if (!isApprovalLevel(level)) return null;
      const option = agentApprovalOption(session.agentType, level);
      return {
        badge: { full: 'ALL?', auto: 'AUTO?', manual: 'MANUAL?' }[level],
        title: [this.i18n.t('terminal.permissionRequested'), this.i18n.t(option.detailKey), option.flagHint].join(' '),
      };
    }
    const current = this.claudeDetails(session);
    if (!current) {
      return { badge: 'LIVE', title: this.i18n.t('terminal.permissionAttached') };
    }
    if (report?.screenMode) {
      return { badge: modes[report.screenMode] + '?', title: this.i18n.t('approval.screen', { mode: report.screenMode }) };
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
