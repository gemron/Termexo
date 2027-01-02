import { Injectable, signal } from '@angular/core';
import type { Terminal } from '@xterm/xterm';
import { matchesAgentRuntime, type AgentEvent } from '../models/agent.models';
import {
  readTerminalModel,
  reportedSettings,
  type TerminalModelReport,
} from '../models/terminal-model-report';
import type { TerminalSession } from '../models/workspace.models';

interface Report {
  agent: TerminalSession['agentType'];
  revision: number;
  session?: string;
  at: number;
  settings: TerminalModelReport;
}

/** Live CLI observations never edit the saved command, profile or account. */
@Injectable({ providedIn: 'root' })
export class TerminalModelService {
  private readonly reports = signal(new Map<string, Report>());

  private current(session: TerminalSession): Report | undefined {
    if (session.accountLogin || session.commonActionId) return undefined;
    const report = this.reports().get(session.id);
    return report &&
      report.agent === session.agentType &&
      report.revision === (session.runtimeRevision ?? 0) &&
      (!report.session || !session.nativeSessionId || report.session === session.nativeSessionId)
      ? report
      : undefined;
  }

  model(session?: TerminalSession | null): string {
    return session ? (this.current(session)?.settings.model ?? session.model) : '';
  }

  view(session: TerminalSession): TerminalSession {
    const report = this.current(session);
    return report ? { ...session, ...report.settings } : session;
  }

  observeScreen(session: TerminalSession, terminal: Pick<Terminal, 'rows' | 'buffer'>): void {
    if (session.accountLogin || session.commonActionId) return;
    const report = readTerminalModel(session.agentType, terminal);
    if (report) this.record(session, report, Date.now());
  }

  observeHook(session: TerminalSession, event: AgentEvent): void {
    if (
      session.id !== event.terminalId ||
      session.agentType !== event.agentType ||
      session.accountLogin ||
      session.commonActionId ||
      !event.detail ||
      !matchesAgentRuntime(event, session.runtimeRevision)
    )
      return;
    const revision = event.detail['runtime_revision'];
    if (
      revision !== undefined
        ? revision !== (session.runtimeRevision ?? 0)
        : !event.nativeSessionId || event.nativeSessionId !== session.nativeSessionId
    )
      return;
    if (
      event.nativeSessionId &&
      session.nativeSessionId &&
      event.nativeSessionId !== session.nativeSessionId
    )
      return;
    const report = reportedSettings(session.agentType, event.detail);
    if (report) this.record(session, report, event.createdAt);
  }

  private record(session: TerminalSession, patch: TerminalModelReport, at: number): void {
    const reports = this.reports();
    const revision = session.runtimeRevision ?? 0;
    const current = this.current(session);
    if ((reports.get(session.id)?.revision ?? 0) > revision || (current && current.at > at)) return;
    const last = current?.settings;
    const settings = { ...last, ...patch };
    if (
      last &&
      last.model === settings.model &&
      last.effort === settings.effort &&
      last.fastMode === settings.fastMode &&
      current.session === session.nativeSessionId
    ) {
      // Advance the ordering watermark without invalidating every toolbar on every redraw.
      current.at = at;
      return;
    }
    const next = new Map(reports);
    next.delete(session.id);
    next.set(session.id, {
      agent: session.agentType,
      revision,
      session: session.nativeSessionId,
      at,
      settings,
    });
    if (next.size > 256) next.delete(next.keys().next().value!);
    this.reports.set(next);
  }
}
