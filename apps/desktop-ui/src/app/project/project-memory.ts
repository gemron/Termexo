import type { AgentSession, NativeAgentType } from '../core/models/agent.models';
import type { HandoffRecord } from '../core/models/handoff';
import { parseHandoffDocument } from '../core/models/handoff';
import { redactSensitiveContent } from '../core/models/prompt-assets';
import { stripTerminalControl } from '../core/models/terminal-output';
import {
  AGENT_LABELS,
  type TerminalSession,
  type Workspace,
} from '../core/models/workspace.models';
import type { ProjectScope, SessionHits } from '../core/services/project-records.service';

export type ProjectPage = 'personal' | 'notes' | 'sources' | 'scenes' | 'delivery' | 'workflows';
export interface ProjectOpen {
  page: ProjectPage;
  lesson?: import('../core/models/todo.models').TodoTask;
  sessionId?: string;
  handoffId?: string;
  query?: string;
}
export interface Evidence {
  kind: 'session' | 'handoff';
  id: string;
  title: string;
  excerpt: string;
  at: number;
  agent?: NativeAgentType;
  role?: 'user' | 'assistant' | 'summary';
}
export interface Decision {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  source?: Evidence;
}
export interface MemoryTransfer {
  scope: ProjectScope;
  revision: number;
  ids: string[];
  target: string;
  identity: string;
  prompt: string;
}

export function cleanExcerpt(value: string): string {
  return redactSensitiveContent(
    stripTerminalControl(value)
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(
        /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi,
        '[REDACTED]',
      )
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
      .replace(
        /\b(password|passwd|passphrase|[\w-]*(?:secret|token|api[_-]?key))["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
        '$1=[REDACTED]',
      )
      .trim(),
  ).content;
}

export function isDecision(value: unknown): value is Decision {
  const d = value as Decision;
  const s = d?.source;
  return (
    typeof d?.id === 'string' &&
    !!d.id &&
    typeof d.text === 'string' &&
    !!d.text.trim() &&
    d.text.length <= 1200 &&
    Number.isFinite(d.createdAt) &&
    Number.isFinite(d.updatedAt) &&
    (!s ||
      (['session', 'handoff'].includes(s.kind) &&
        typeof s.id === 'string' &&
        typeof s.title === 'string' &&
        typeof s.excerpt === 'string' &&
        Number.isFinite(s.at)))
  );
}

export function projectPathKey(path: string): string {
  const value = path.trim();
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(value)
    ? value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
    : value.replace(/\/+$/, '') || '/';
}

export function matchesTerms(query: string, ...fields: (string | undefined)[]): boolean {
  const target = fields.join(' ').toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((part) => target.includes(part));
}

export function sessionEvidence(
  session: AgentSession,
  text: string,
  role: NonNullable<Evidence['role']>,
): Evidence {
  return {
    kind: 'session',
    id: session.id,
    title: cleanExcerpt(session.title).slice(0, 200),
    agent: session.agentType,
    at: session.lastUsedAt,
    role,
    excerpt: cleanExcerpt(text).slice(0, 760),
  };
}

export function handoffEvidence(
  records: HandoffRecord[],
  scope: ProjectScope,
  onlyId?: string,
): { items: Evidence[]; unavailable: number } {
  const items: Evidence[] = [];
  let unavailable = 0;
  for (const row of records) {
    if (row.workspaceId !== scope.workspaceId || (onlyId && row.id !== onlyId)) continue;
    try {
      const handoff = parseHandoffDocument(row.packageJson);
      const texts = new Set(
        [...handoff.decisions, ...(onlyId ? [handoff.task, handoff.nextAction] : [])]
          .map((t) => cleanExcerpt(t).slice(0, 760))
          .filter(Boolean),
      );
      for (const excerpt of texts) {
        items.push({
          kind: 'handoff',
          id: row.id,
          title: cleanExcerpt(row.title).slice(0, 200),
          excerpt,
          at: row.updatedAt,
        });
      }
    } catch {
      unavailable++;
    }
  }
  return { items, unavailable };
}

export function sourceKey(e: Evidence): string {
  return JSON.stringify([e.kind, e.id, e.role, e.excerpt]);
}

export function terminalIdentity(t: TerminalSession, occurrence?: number): string {
  return JSON.stringify([
    t.id,
    t.agentType,
    occurrence,
    t.runtimeRevision ?? 0,
    t.nativeSessionId,
    t.accountProfileId,
    t.model,
    t.workingDirectory,
  ]);
}

/** No aliases, shell, waiting prompts or terminals moved here from another checkout. */
export function recipients(workspace: Workspace): TerminalSession[] {
  return workspace.terminals.filter(
    (t) =>
      t.agentType !== 'shell' &&
      !t.accountLogin &&
      !t.commonActionId &&
      ['IDLE', 'COMPLETED'].includes(t.status) &&
      projectPathKey(t.workingDirectory || workspace.projectPath) ===
        projectPathKey(workspace.projectPath),
  );
}

export function agentCaption(t: TerminalSession): string {
  return t.name + ' · ' + AGENT_LABELS[t.agentType];
}

/** Only explicitly selected conclusions, never the source quotations or a saved prompt. */
export function composeDecisions(
  notes: readonly Decision[],
  ids: readonly string[],
  intro: string,
): string {
  const chosen = ids.map((id) => notes.find((n) => n.id === id));
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    chosen.some((n) => !n || cleanExcerpt(n.text) !== n.text)
  )
    return '';
  return [intro, ...chosen.map((n, i) => i + 1 + '. ' + n!.text.replace(/\s+/g, ' '))].join('\n');
}

export async function searchEvidence(
  sessions: AgentSession[],
  query: string,
  fetch: (ids: string[], query: string) => Promise<SessionHits>,
  active: () => boolean,
  report: (items: Evidence[], checked: number, partial: boolean, unavailable: number) => void,
): Promise<void> {
  const hits: Evidence[] = [];
  let index = 0,
    partial = false,
    unavailable = 0;
  const seen = new Set<string>();
  while (index < sessions.length && active()) {
    const page = sessions.slice(index, index + 20);
    const result = await fetch(
      page.map((s) => s.id),
      query,
    );
    if (!active()) return;
    if (
      !Number.isSafeInteger(result.scanned) ||
      result.scanned <= 0 ||
      result.scanned > page.length
    )
      throw new Error('project.invalidSearch');
    for (const hit of result.hits) {
      const session = page.find((s) => s.id === hit.sessionId);
      if (!session) continue;
      const e = sessionEvidence(session, hit.text, hit.role);
      const key = sourceKey(e);
      if (seen.has(key) || !e.excerpt) continue;
      seen.add(key);
      hits.push(e);
    }
    index += result.scanned;
    unavailable += result.unavailable;
    partial ||= result.partial;
    const capped = hits.length >= 160;
    report(hits.slice(0, 160), index, partial || capped, unavailable);
    if (capped) return;
    if (index < sessions.length) await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
