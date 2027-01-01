import { Injectable, signal } from '@angular/core';
import type {
  MemoryAttachment,
  MemoryDocument,
  MemoryLocation,
  MemoryReading,
  MemorySave,
} from '../models/personal-memory.models';
import { invoke } from './backend-bridge';
import { hasBackend, runtimeMode } from './tauri-runtime';

const emptyDocument = (): MemoryDocument => ({
  content: '',
  warnings: [],
  reviewOn: null,
  mtimeMs: null,
  sha256: null,
});

@Injectable({ providedIn: 'root' })
export class PersonalMemoryService {
  readonly mode = runtimeMode();
  readonly changed = signal(0);
  private readonly preview = new Map<string, MemoryDocument>();
  // Deliberately scoped to this window. A board snapshot, export or resume is never consent.
  private readonly selected = new Map<string, MemoryAttachment>();

  async read(projectId?: string, listProjects = false): Promise<MemoryReading> {
    if (!hasBackend()) {
      return {
        ...(await this.inspect()),
        me: this.preview.get('') ?? emptyDocument(),
        project: projectId ? (this.preview.get(projectId) ?? emptyDocument()) : null,
      };
    }
    return invoke('read_personal_memory', { projectId, listProjects });
  }

  async save(
    projectId: string | undefined,
    content: string,
    expectedHash: string | null,
    expectedDir: string,
  ): Promise<MemorySave> {
    let result: MemorySave;
    if (hasBackend()) {
      result = await invoke<MemorySave>('save_personal_memory', {
        target: projectId ? { projectId } : 'me',
        content,
        expectedHash,
        expectedDir,
      });
    } else {
      const doc = this.preview.get(projectId ?? '') ?? emptyDocument();
      if (expectedHash !== doc.sha256) {
        return {
          kind: 'conflict',
          diskContent: doc.content,
          diskHash: doc.sha256,
          diskMtimeMs: doc.mtimeMs,
        };
      }
      const document = {
        ...emptyDocument(),
        content,
        sha256: String(this.changed() + 1),
        mtimeMs: Date.now(),
      };
      this.preview.set(projectId ?? '', document);
      result = { kind: 'saved', document };
    }
    if (result.kind === 'saved') this.changed.update((version) => version + 1);
    return result;
  }

  async inspect(targetDir?: string): Promise<MemoryLocation> {
    if (hasBackend()) return invoke('inspect_personal_memory_dir', { targetDir });
    return {
      directory: '~/TermexoMemory',
      defaultDirectory: '~/TermexoMemory',
      insideGitRepo: false,
      exists: false,
      cleanupPending: false,
    };
  }

  async change(
    targetDir: string,
    mode: 'move' | 'switch',
    expectedDir: string,
  ): Promise<MemoryLocation> {
    const location = await invoke<MemoryLocation>('set_personal_memory_dir', {
      targetDir,
      mode,
      expectedDir,
    });
    this.selected.clear();
    this.changed.update((value) => value + 1);
    return location;
  }

  open(): Promise<void> {
    return invoke('open_personal_memory_dir');
  }

  select(taskId: string, attachment?: MemoryAttachment | null): void {
    if (attachment?.text) this.selected.set(taskId, attachment);
    else this.selected.delete(taskId);
  }

  selection(taskId: string, projectId: string): MemoryAttachment | undefined {
    const attachment = this.selected.get(taskId);
    return attachment?.projectId === projectId ? attachment : undefined;
  }

  consume(taskId: string, projectId: string): MemoryAttachment | undefined {
    const result = this.selection(taskId, projectId);
    this.selected.delete(taskId);
    return result;
  }
}
