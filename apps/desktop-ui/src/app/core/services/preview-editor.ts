import { computed, signal, type Signal, type WritableSignal } from '@angular/core';
import { invoke } from './backend-bridge';
import { isTauriRuntime, workbenchWindowId } from './tauri-runtime';
import type { ProjectPreview } from './project-preview.service';

type SaveOutcome = { status: 'saved'; revision: string } | { status: 'conflict' };

/** Drafts belong to the tab, never to a component, workspace snapshot or MCP response. */
export class PreviewEditor {
  readonly autoSaveSeconds = signal(0);
  private timer?: number;
  private composing = false;
  readonly draft = signal<string | null>(null);
  readonly editing = computed(() => this.draft() !== null);
  readonly dirty = computed(() => this.editing() && this.draft() !== this.file()?.content);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly conflict = signal(false);
  readonly error = signal('');
  readonly pending = signal<(() => void) | null>(null);
  readonly available = computed(() => {
    const file = this.file();
    return isTauriRuntime() && !workbenchWindowId() &&
      !!file?.revision && (file.kind === 'text' || file.kind === 'markdown');
  });

  constructor(
    private readonly file: WritableSignal<ProjectPreview | null>,
    private readonly workspaceId: Signal<string>,
  ) {}

  begin(): void {
    if (this.available() && !this.editing()) this.draft.set(this.file()!.content);
  }

  setAutoSave(seconds: number): void {
    if (this.autoSaveSeconds() === seconds) return;
    this.autoSaveSeconds.set(seconds);
    this.saved.set(false);
    this.schedule();
  }

  composition(active: boolean): void {
    this.composing = active;
    this.schedule();
  }

  private canAutoSave(): boolean {
    return this.autoSaveSeconds() > 0 && !this.composing && this.dirty() && !this.pending() &&
      !this.saving() && !this.error() && !this.conflict();
  }

  private schedule(): void {
    window.clearTimeout(this.timer);
    if (this.canAutoSave()) {
      this.timer = window.setTimeout(() => {
        if (this.canAutoSave()) void this.save();
      }, this.autoSaveSeconds() * 1000);
    }
  }

  change(text: string): void {
    if (!this.editing()) return;
    this.draft.set(text);
    this.saved.set(false);
    this.error.set('');
    this.schedule();
  }

  async save(): Promise<boolean> {
    const file = this.file();
    const content = this.draft();
    if (!this.available() || !isTauriRuntime() || !file?.revision || content === null || this.saving() || this.conflict()) {
      return false;
    }
    if (!this.dirty()) return true;
    window.clearTimeout(this.timer);
    this.saving.set(true);
    this.error.set('');
    try {
      const result = await invoke<SaveOutcome>('save_local_preview', {
        workspaceId: this.workspaceId(), path: file.path, expectedRevision: file.revision, content,
      });
      if (result.status === 'conflict') {
        this.conflict.set(true);
        return false;
      }
      // More keystrokes may have arrived while the host was writing. Only advance
      // the saved snapshot. Never replace a newer draft with the bytes just saved.
      this.file.set({ ...file, content, revision: result.revision, stamp: undefined });
      this.conflict.set(false);
      this.saved.set(!this.dirty());
      return !this.dirty();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.saving.set(false);
      this.schedule();
    }
  }

  /** Only UI gestures may ask to leave. Background opens must never discard a draft. */
  leave(action: () => void): void {
    if (this.saving() || this.pending()) return;
    if (this.dirty()) this.pending.set(action);
    else {
      this.reset();
      action();
    }
  }

  async resolve(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
    const action = this.pending();
    if (!action || this.saving()) return;
    if (choice === 'cancel') {
      this.pending.set(null);
      this.schedule();
      return;
    }
    if (choice === 'save' && !(await this.save())) {
      this.pending.set(null);
      return;
    }
    this.clear();
    action();
  }

  reset(): void {
    if (this.dirty() || this.pending() || this.saving()) {
      throw new Error('此标签有未保存的修改，请先保存或放弃修改。');
    }
    this.clear();
  }

  private clear(): void {
    window.clearTimeout(this.timer);
    this.composing = false;
    this.pending.set(null);
    this.draft.set(null);
    this.error.set('');
    this.saved.set(false);
    this.conflict.set(false);
  }
}
