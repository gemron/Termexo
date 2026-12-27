import { Injectable } from '@angular/core';
import { invoke } from './backend-bridge';
import { runtimeMode } from './tauri-runtime';
import type { Workspace } from '../models/workspace.models';

export interface ProjectScope {
  workspaceId: string;
  projectPath: string;
}
export type ProjectSection = 'memory' | 'scenes' | 'delivery';
export interface ProjectRecords<T> {
  revision: number;
  items: T[];
}
export interface SessionHits {
  scanned: number;
  partial: boolean;
  unavailable: number;
  hits: { sessionId: string; role: 'user' | 'assistant'; text: string }[];
}

export function projectScope(workspace: Workspace): ProjectScope {
  return { workspaceId: workspace.id, projectPath: workspace.projectPath };
}
const localKey = (scope: ProjectScope, kind: ProjectSection) =>
  'termexo.local-project.1.' + JSON.stringify([scope.workspaceId, scope.projectPath, kind]);
function localMode() {
  const mode = runtimeMode();
  if (mode === 'remote') throw new Error('project.scopeChanged');
  return mode;
}

export function projectError(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  return /^project\.[A-Za-z]+$/.test(value) ? value : 'project.storageFailed';
}

/** Only the desktop has IPC for these records. The offline demo uses its own origin. */
@Injectable({ providedIn: 'root' })
export class ProjectRecordsService {
  async read<T>(
    scope: ProjectScope,
    kind: ProjectSection,
    validate: (value: unknown) => value is T,
  ): Promise<ProjectRecords<T>> {
    const raw =
      localMode() === 'desktop'
        ? await invoke<{ revision: number; body: { version: number; items: unknown[] } | null }>(
            'read_project_document',
            { scope, kind },
          )
        : JSON.parse(localStorage.getItem(localKey(scope, kind)) ?? '{"revision":0,"body":null}');
    if (raw?.revision === 0 && raw.body === null) return { revision: 0, items: [] };
    if (
      !Number.isSafeInteger(raw?.revision) ||
      raw.revision < 1 ||
      raw.body?.version !== 1 ||
      !Array.isArray(raw.body.items) ||
      !raw.body.items.every(validate) ||
      new Set(raw.body.items.map((v: { id: string }) => v.id)).size !== raw.body.items.length
    )
      throw new Error('project.invalidDocument');
    return { revision: raw.revision, items: raw.body.items };
  }

  async save<T>(
    scope: ProjectScope,
    kind: ProjectSection,
    expected: number,
    items: T[],
  ): Promise<ProjectRecords<T>> {
    const body = { version: 1, items };
    if (new TextEncoder().encode(JSON.stringify(body)).length > 2 * 1024 * 1024)
      throw new Error('project.invalidDocument');
    if (localMode() === 'desktop') {
      const revision = await invoke<number>('save_project_document', {
        scope,
        kind,
        expected,
        body,
      });
      return { revision, items };
    }
    const key = localKey(scope, kind);
    const current = JSON.parse(localStorage.getItem(key) ?? '{"revision":0}');
    if (current.revision !== expected) throw new Error('project.documentChanged');
    localStorage.setItem(key, JSON.stringify({ revision: expected + 1, body }));
    return { revision: expected + 1, items };
  }

  async search(scope: ProjectScope, sessionIds: string[], query: string): Promise<SessionHits> {
    if (localMode() !== 'desktop')
      return {
        hits: [],
        scanned: sessionIds.length,
        unavailable: sessionIds.length,
        partial: false,
      };
    return invoke<SessionHits>('search_project_sessions', {
      scope,
      request: { sessionIds, query },
    });
  }

  forgetPreview(workspace: Workspace): void {
    if (runtimeMode() !== 'preview') return;
    for (const kind of ['memory', 'scenes', 'delivery'] as const) {
      try {
        localStorage.removeItem(localKey(projectScope(workspace), kind));
      } catch {
        /* Storage blocked in preview. */
      }
    }
  }
}
