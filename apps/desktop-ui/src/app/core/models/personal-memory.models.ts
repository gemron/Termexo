import { cleanExcerpt } from '../../project/project-memory';
import type { TodoTask } from './todo.models';
import { approvedTask } from '../../project/task-acceptance';

export interface MemoryLocation {
  directory: string;
  defaultDirectory: string;
  insideGitRepo: boolean;
  exists: boolean;
  cleanupPending: boolean;
}

export interface MemoryDocument {
  content: string;
  sha256: string | null;
  mtimeMs: number | null;
  reviewOn: string | null;
  warnings: { line: number; message: string }[];
}

export interface MemoryReading extends MemoryLocation {
  me: MemoryDocument;
  project: MemoryDocument | null;
  projectIds?: string[];
}

export type MemorySave =
  | { kind: 'saved'; document: MemoryDocument }
  | { kind: 'conflict'; diskContent: string; diskHash: string | null; diskMtimeMs: number | null };

export interface MemoryAttachment {
  projectId?: string;
  text: string;
}

export type MemoryMethod = 'instructions' | 'prompt' | 'unavailable';

export function memoryMethod(
  agent: string | undefined,
  hasTask: boolean,
  reuse = false,
): MemoryMethod {
  if (!reuse && ['claude', 'codex', 'pi', 'grok'].includes(agent ?? '')) return 'instructions';
  return hasTask ? 'prompt' : 'unavailable';
}

export function localDay(time = Date.now()): string {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function memoryBody(content: string): string {
  // Keep malformed headers visible and never truncate the body or rewrite whitespace.
  return content.replace(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\n)?---[ \t]*(?:\r?\n|$)/, '');
}

export function composeMemoryPreface(
  me: MemoryDocument,
  project?: MemoryDocument | null,
  today = localDay(),
) {
  const personalText = memoryBody(me.content);
  const projectText = memoryBody(project?.content ?? '');
  const personal = !!personalText.trim();
  const currentProject = !!projectText.trim();
  const text = [personal ? personalText : '', currentProject ? projectText : '']
    .filter(Boolean)
    .join('\n\n');
  const length = Array.from(text).length;
  return {
    text,
    length,
    personal,
    currentProject,
    overLimit: length > 6000,
    sensitive: cleanExcerpt(text.replace(/\r\n/g, '\n')) !== text.trim().replace(/\r\n/g, '\n'),
    overdue: [me, project].some((doc) => doc?.reviewOn && doc.reviewOn <= today),
  };
}

export function lessonFor(task: TodoTask, t: (key: string) => string, content: string) {
  if (!approvedTask(task)) return null;
  const note = task.validations.at(-1)?.note?.trim() ?? '';
  const title = task.title.replace(/[\r\n]+/g, ' ');
  const origin =
    '<!-- ' +
    t('memory.source') +
    ' ' +
    task.id.replaceAll('--', '–') +
    ' · ' +
    localDay(task.verifiedAt!) +
    ' -->';
  const start =
    content +
    (content.length ? '\n\n' : '') +
    '## ' +
    title +
    '\n' +
    origin +
    '\n- ' +
    t('memory.conclusion') +
    ' ';
  const text =
    start + '\n- ' + t('memory.exception') + ' \n- ' + t('memory.check') + ' ' + note + '\n';
  return { text, caret: start.length };
}
