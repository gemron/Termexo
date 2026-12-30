import { DestroyRef, inject, Injectable, signal } from '@angular/core';

import '../i18n/approval.i18n';
import {
  DEFAULT_APPROVAL_LEVEL,
  isApprovalLevel,
  parseApprovalLevel,
  type SharedApprovalLevel as ApprovalLevel,
} from '../models/approval.models';
import { invoke, listen } from './backend-bridge';
import { RemoteConnectionService } from './remote-connection.service';
import { hasBackend } from './tauri-runtime';

const STORAGE_KEY = 'termexo.defaultApprovalLevel';

function readStoredDefault(): ApprovalLevel {
  try {
    return parseApprovalLevel(localStorage.getItem(STORAGE_KEY)) ?? DEFAULT_APPROVAL_LEVEL;
  } catch {
    return DEFAULT_APPROVAL_LEVEL;
  }
}

function writeStoredDefault(level: ApprovalLevel): void {
  try {
    localStorage.setItem(STORAGE_KEY, level);
  } catch {
    // Ignore storage quota or private browsing failures.
  }
}

/**
 * Owns the global default approval level, persisted in SQLite `app_settings` on the host
 * and mirrored in localStorage for instant startup and browser previews.
 */
@Injectable({ providedIn: 'root' })
export class ApprovalSettingsService {
  private readonly connection = inject(RemoteConnectionService);
  // A host may already require manual review. Never use a different client's cache while connecting.
  private readonly levelState = signal<ApprovalLevel>(hasBackend() ? 'manual' : readStoredDefault());
  private revision = 0;
  private readonly savingState = signal(false);
  private readonly errorState = signal(false);
  readonly loadError = signal(false);

  readonly defaultLevel = this.levelState.asReadonly();
  readonly saving = this.savingState.asReadonly();
  readonly saveError = this.errorState.asReadonly();

  readonly initialSync = this.syncFromHost();

  constructor() {
    if (!hasBackend()) return;
    const destroy = inject(DestroyRef);
    const stop = listen<string>('default-approval-changed', ({ payload }) => {
      const level = parseApprovalLevel(payload);
      if (!level) return;
      this.revision++;
      this.levelState.set(level);
      this.loadError.set(false);
      this.errorState.set(false);
      writeStoredDefault(level);
    }).catch(() => undefined);
    destroy.onDestroy(() => void stop.then(unlisten => unlisten?.()));
    if (this.connection.mode === 'remote') {
      const unsubscribe = this.connection.onReconnected(() => void this.syncFromHost());
      destroy.onDestroy(unsubscribe);
    }
  }

  async syncFromHost(): Promise<void> {
    if (!hasBackend() || this.savingState()) return;
    const revision = ++this.revision;
    try {
      if (this.connection.mode === 'remote') await this.connection.whenReady();
      const value = await invoke<string>('get_default_approval_level');
      if (this.revision !== revision) return;
      const parsed = parseApprovalLevel(value);
      if (!parsed) throw new Error('Invalid approval level');
      this.levelState.set(parsed);
      this.loadError.set(false);
      writeStoredDefault(parsed);
    } catch {
      if (this.revision !== revision) return;
      this.levelState.set('manual');
      this.loadError.set(true);
    }
  }

  async setDefaultLevel(level: ApprovalLevel): Promise<boolean> {
    if (!isApprovalLevel(level) || this.savingState() || this.connection.readOnly?.()) return false;
    const revision = ++this.revision;
    this.savingState.set(true);
    this.errorState.set(false);
    try {
      let persisted = level;
      if (hasBackend()) {
        const result = await invoke<string>('set_default_approval_level', { level });
        persisted = parseApprovalLevel(result) ?? level;
      }
      if (revision !== this.revision) return this.levelState() === persisted;
      this.levelState.set(persisted);
      this.loadError.set(false);
      writeStoredDefault(persisted);
      return true;
    } catch {
      this.errorState.set(true);
      return false;
    } finally {
      this.savingState.set(false);
    }
  }
}
