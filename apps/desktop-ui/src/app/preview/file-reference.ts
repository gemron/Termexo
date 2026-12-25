import { codePosition } from '../core/services/project-preview.service';
import { relativeFilePath } from './preview-navigation';

export interface FileReference {
  path: string;
  directory?: boolean;
  lines?: string;
}

export interface ReferenceTarget {
  id: string;
  workspaceId: string;
  revision: number;
  name: string;
  workingDirectory: string;
}

export interface FileInsertion {
  file: FileReference;
  target: ReferenceTarget;
}

export function selectionLines(content: string, start: number, end: number): string | undefined {
  if (end <= start) return undefined;
  const first = codePosition(content, start).line;
  // A selection ending at the start of the next line excludes that next line.
  const last = codePosition(content, end - 1).line;
  return first === last ? `L${first}` : `L${first}-${last}`;
}

/** Paths for the agent are relative to its working directory, which can be a subfolder. */
export function agentReference(file: FileReference, directory: string): string | null {
  if (!file.path || !directory || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(file.path)) return null;
  if (file.lines && !/^L\d+(?:-\d+)?$/.test(file.lines)) return null;
  let value = relativeFilePath(file.path, directory).replaceAll('\\', '/');
  if (file.directory && !value.endsWith('/')) value += '/';
  if (/[\s"]/.test(value)) value = JSON.stringify(value);
  return '@' + value + (file.lines && !file.directory ? '#' + file.lines : '');
}
