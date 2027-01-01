import { DestroyRef, Injectable, signal } from '@angular/core';
import type { TerminalSession } from '../models/workspace.models';

export interface WorkbenchPreferences {
  phoneHome: 'attention' | 'terminal';
  refreshOnFocus: boolean;
  refreshOnWorkspace: boolean;
  refreshSeconds: number;
  autoSaveSeconds: number;
  claudeRenderer: 'default' | 'fullscreen' | 'classic';
}

const STORAGE_KEY = 'termexo.workbenchPreferences.v1';
export const MAX_REFRESH_SECONDS = Math.floor(0x7fffffff / 1000);

function normalize(input: Partial<WorkbenchPreferences>): WorkbenchPreferences {
  const seconds = input.refreshSeconds ?? 0;
  const delay = input.autoSaveSeconds ?? 3;
  const renderer = input.claudeRenderer;
  return {
    phoneHome: input.phoneHome === 'terminal' ? 'terminal' : 'attention',
    refreshOnFocus: input.refreshOnFocus !== false,
    refreshOnWorkspace: input.refreshOnWorkspace !== false,
    refreshSeconds: Number.isInteger(seconds) && seconds >= 0 && seconds <= MAX_REFRESH_SECONDS ? seconds : 0,
    autoSaveSeconds: Number.isInteger(delay) && delay >= 0 && delay <= MAX_REFRESH_SECONDS ? delay : 3,
    claudeRenderer: renderer === 'fullscreen' || renderer === 'classic' ? renderer : 'default',
  };
}

function readPreferences(): WorkbenchPreferences {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
  } catch {
    return normalize({});
  }
}

@Injectable({ providedIn: 'root' })
export class WorkbenchPreferencesService {
  private readonly current = signal(readPreferences());
  readonly settings = this.current.asReadonly();
  readonly storageFailed = signal(false);

  constructor(destroy: DestroyRef) {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === STORAGE_KEY) this.current.set(readPreferences());
    };
    window.addEventListener('storage', sync);
    destroy.onDestroy(() => window.removeEventListener('storage', sync));
  }

  update(patch: Partial<WorkbenchPreferences>): void {
    const next = normalize({ ...this.settings(), ...patch });
    this.current.set(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      this.storageFailed.set(false);
    } catch {
      this.storageFailed.set(true);
    }
  }

  /** Only decorate the PTY launch. Keep profiles, saved session data and login shells intact. */
  launchEnvironment(session: TerminalSession): TerminalSession['environment'] {
    const renderer = this.settings().claudeRenderer;
    if (renderer === 'default' || session.agentType !== 'claude' || session.accountLogin || session.commonActionId) {
      return session.environment;
    }
    // The alternate-screen opt-out wins over NO_FLICKER. Replace both, including
    // differently cased Windows variables, without altering the source environment.
    const environment = Object.fromEntries(Object.entries(session.environment ?? {}).filter(([name]) =>
      !/^CLAUDE_CODE_(NO_FLICKER|DISABLE_ALTERNATE_SCREEN)$/i.test(name)));
    environment['CLAUDE_CODE_NO_FLICKER'] = renderer === 'fullscreen' ? '1' : '0';
    environment['CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN'] = renderer === 'fullscreen' ? '0' : '1';
    return environment;
  }
}
