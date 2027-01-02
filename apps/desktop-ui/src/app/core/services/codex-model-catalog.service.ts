import { Injectable } from '@angular/core';
import { invoke } from './backend-bridge';
import { hasBackend } from './tauri-runtime';

export interface CodexModelCatalog {
  source: string;
  configuredDefault: string | null;
  configuredEffort?: string | null;
  configuredTier?: string | null;
  models: {
    id: string;
    displayName: string;
    isDefault: boolean;
    supportedReasoningEfforts: string[];
    defaultReasoningEffort?: string;
    supportsFast?: boolean;
  }[];
}

@Injectable({ providedIn: 'root' })
export class CodexModelCatalogService {
  private readonly pending = new Map<string, Promise<CodexModelCatalog>>();
  // Tab switches should not spawn a Codex app-server for each render.
  private readonly recent = new Map<string, { at: number; catalog: CodexModelCatalog }>();

  cached(account: string, directory: string): CodexModelCatalog | undefined {
    const cached = this.recent.get(JSON.stringify([account, directory]));
    return cached && Date.now() - cached.at < 60_000 ? cached.catalog : undefined;
  }

  async forToolbar(account: string, directory: string): Promise<CodexModelCatalog> {
    return this.cached(account, directory) ?? this.load(account, directory);
  }

  load(
    accountProfileId: string,
    workingDirectory: string,
    refresh = false,
  ): Promise<CodexModelCatalog> {
    if (!hasBackend())
      return Promise.resolve({ source: 'unavailable', configuredDefault: null, models: [] });
    const key = JSON.stringify([accountProfileId, workingDirectory]);
    if (refresh) this.pending.delete(key);
    let request = this.pending.get(key);
    if (!request) {
      request = invoke<CodexModelCatalog>('list_codex_models', {
        accountProfileId: accountProfileId || null,
        workingDirectory: workingDirectory || null,
      });
      this.pending.set(key, request);
      void request
        .then((catalog) => {
          if (this.pending.get(key) !== request) return;
          this.recent.delete(key);
          this.recent.set(key, { at: Date.now(), catalog });
          if (this.recent.size > 16) this.recent.delete(this.recent.keys().next().value!);
        })
        .catch(() => {});
      // Deduplicate concurrent callers; do not keep stale catalogs across future dialog opens.
      void request
        .finally(() => {
          if (this.pending.get(key) === request) this.pending.delete(key);
        })
        .catch(() => {});
    }
    return request;
  }
}
