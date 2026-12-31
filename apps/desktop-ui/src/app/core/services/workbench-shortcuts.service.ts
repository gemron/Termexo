import { DestroyRef, Injectable, signal } from '@angular/core';
import { DEFAULT_BINDINGS, EDITOR_SHORTCUTS, SHORTCUTS, editingShortcut, validShortcut, type ShortcutBindings } from '../models/workbench-shortcuts';

const STORAGE_KEY = 'termexo.workbenchShortcuts.v1';

function reservedInEditor(id: string, keys: string): boolean {
  return EDITOR_SHORTCUTS.some(def => def.id === id) && editingShortcut(keys);
}

function loadBindings(): ShortcutBindings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    const bindings = { ...DEFAULT_BINDINGS };
    for (const { id } of SHORTCUTS) {
      const keys = saved?.[id];
      if (typeof keys === 'string' && (!keys || validShortcut(keys)) && !reservedInEditor(id, keys))
        bindings[id] = keys;
    }
    // Existing shortcuts take priority over newly introduced editor defaults.
    for (const { id } of EDITOR_SHORTCUTS) {
      if (bindings[id] === DEFAULT_BINDINGS[id] &&
          SHORTCUTS.some(def => def.id !== id && bindings[def.id] === bindings[id])) bindings[id] = '';
    }
    const active = Object.values(bindings).filter(Boolean);
    return active.length === new Set(active).size ? bindings : DEFAULT_BINDINGS;
  } catch {
    return DEFAULT_BINDINGS;
  }
}

@Injectable({ providedIn: 'root' })
export class WorkbenchShortcutsService {
  private readonly current = signal(loadBindings());
  readonly bindings = this.current.asReadonly();
  readonly storageFailed = signal(false);

  constructor(destroy: DestroyRef) {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === STORAGE_KEY) this.current.set(loadBindings());
    };
    window.addEventListener('storage', sync);
    destroy.onDestroy(() => window.removeEventListener('storage', sync));
  }

  hint(id: string): string {
    const keys = this.bindings()[id];
    return keys ? ' · ' + keys : '';
  }

  aria(id: string): string | null {
    return this.bindings()[id]?.replace(/^Ctrl\+/, 'Control+') || null;
  }

  assign(id: string, keys: string): string | null {
    if (!Object.hasOwn(DEFAULT_BINDINGS, id) || (keys && !validShortcut(keys))) return 'invalid';
    if (reservedInEditor(id, keys)) return 'editorReserved';
    const conflict = keys && SHORTCUTS.find(def => def.id !== id && this.bindings()[def.id] === keys);
    if (conflict) return conflict.id;
    this.save({ ...this.bindings(), [id]: keys });
    return null;
  }

  reset(): void {
    this.save(DEFAULT_BINDINGS);
  }

  private save(bindings: ShortcutBindings): void {
    this.current.set(bindings);
    const overrides = Object.entries(bindings).filter(([id, keys]) => keys !== DEFAULT_BINDINGS[id]);
    try {
      if (overrides.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(overrides)));
      else localStorage.removeItem(STORAGE_KEY);
      this.storageFailed.set(false);
    } catch {
      this.storageFailed.set(true);
    }
  }
}
