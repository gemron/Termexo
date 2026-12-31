import { DestroyRef, Injectable, inject, signal } from '@angular/core';

import { TERMINAL_STATUS_META, type TerminalSession, type Workspace } from '../models/workspace.models';

export type TerminalRestoreMode = 'batch' | 'on-demand';
const MODE_KEY = 'termexo.terminalRestoreMode';
const MAX_STARTS = 2;
const WAITING_META = { tone: 'neutral', labelKey: 'restore.waiting', pulse: false } as const;
// Creating a PTY only starts the shell. Leave time for its CLI and tools to start as well.
export const RESTORE_INTERVAL_MS = 2_000;

type RestoreItem = {
  revision: number;
  state: 'waiting' | 'preparing' | 'failed';
};
type PrepareTerminal = (terminal: TerminalSession) => Promise<boolean>;

function readMode(): TerminalRestoreMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'on-demand' ? 'on-demand' : 'batch';
  } catch {
    return 'batch';
  }
}

/**
 * Admission to the desktop workbench, shared across workspaces. A slot covers preparation,
 * the creation of the panel, PTY startup and its first replay. New tabs and explicit restarts
 * never enter this queue. The panel remains the sole owner of its normal launch lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class TerminalRestoreService {
  readonly mode = signal<TerminalRestoreMode>(readMode());
  readonly saveFailed = signal(false);
  private readonly pending = signal<ReadonlyMap<string, RestoreItem>>(new Map());
  private readonly starting = new Map<string, RestoreItem>();
  private readonly destroyRef = inject(DestroyRef);
  private prepare?: PrepareTerminal;
  private activeId: string | null = null;
  private visible = new Set<string>();
  private candidates: TerminalSession[] = [];
  private nextAutomaticStart = 0;
  private timer?: number;
  private lastGrid?: { cols: number; rows: number };

  // A hidden desktop tab intentionally has no renderer. Give a newly started
  // CLI the last measured pane size before it formats its scrollback at 80x24.
  rememberGrid({ cols, rows }: { cols: number; rows: number }): void {
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols >= 20 && rows >= 5)
      this.lastGrid = { cols, rows };
  }

  startupGrid(): { cols: number; rows: number } | undefined {
    return this.lastGrid;
  }

  constructor() {
    this.destroyRef.onDestroy(() => {
      window.clearTimeout(this.timer);
      this.starting.clear();
    });
  }

  setMode(value: string): void {
    if (value !== 'on-demand' && value !== 'batch') return;
    try {
      localStorage.setItem(MODE_KEY, value);
      this.mode.set(value);
      this.saveFailed.set(false);
      this.pump();
    } catch {
      this.saveFailed.set(true);
    }
  }

  begin(terminals: TerminalSession[], prepare: PrepareTerminal): void {
    this.prepare = prepare;
    this.pending.set(new Map(terminals.map(t => [
      t.id, { revision: t.runtimeRevision ?? 0, state: 'waiting' },
    ])));
  }

  state(terminal: TerminalSession): RestoreItem['state'] | undefined {
    const item = this.pending().get(terminal.id);
    return item?.revision === (terminal.runtimeRevision ?? 0) ? item.state : undefined;
  }

  /** Queued and failed restores have no process yet. Keep this client-only state out of storage. */
  inactive(terminal: TerminalSession): boolean {
    const state = this.state(terminal);
    return state === 'waiting' || state === 'failed';
  }

  /** Limit shared lookups to the current batch. On-demand tabs may never be opened. */
  inBatch(terminal: TerminalSession): boolean {
    const state = this.state(terminal);
    return (state === 'waiting' || state === 'preparing') &&
      (this.mode() === 'batch' || this.visible.has(terminal.id));
  }

  statusMeta(terminal: TerminalSession) {
    switch (this.state(terminal)) {
      case 'waiting': return WAITING_META;
      case 'failed': return TERMINAL_STATUS_META.FAILED;
      default: return TERMINAL_STATUS_META[terminal.status];
    }
  }

  /** Re-evaluate the current tabs before each admission, including during a workspace switch. */
  update(workspaces: Workspace[], activeWorkspace: Workspace | null, visible: string[], activeId: string | null): void {
    if (!this.pending().size && !this.starting.size) return;
    const current = new Map(workspaces.flatMap(w => w.terminals.map(t => [t.id, t.runtimeRevision ?? 0] as const)));
    for (const [id, item] of this.starting) {
      if (current.get(id) !== item.revision) this.starting.delete(id);
    }
    const pending = this.pending();
    const retained = new Map([...pending].filter(([id, item]) => current.get(id) === item.revision));
    if (retained.size !== pending.size) this.pending.set(retained);
    this.activeId = activeId;
    this.visible = new Set(visible);
    this.candidates = activeWorkspace?.terminals ?? [];
    this.pump();
  }

  retry(terminal: TerminalSession): void {
    if (this.state(terminal) !== 'failed') return;
    this.pending.set(new Map(this.pending()).set(terminal.id, {
      revision: terminal.runtimeRevision ?? 0, state: 'waiting',
    }));
    this.pump();
  }

  settled(id: string, revision: number): void {
    if (this.starting.get(id)?.revision !== revision) return;
    this.starting.delete(id);
    this.pump();
  }

  private pump(): void {
    window.clearTimeout(this.timer);
    if (!this.pending().size) {
      this.candidates = [];
      this.visible.clear();
      this.prepare = undefined;
      return;
    }
    if (!this.prepare || this.destroyRef.destroyed || this.starting.size >= MAX_STARTS) return;
    const waiting = this.candidates.filter(t => this.state(t) === 'waiting');
    const selected = waiting.find(t => t.id === this.activeId);
    const next = selected ?? waiting.find(t => this.visible.has(t.id)) ??
      (this.mode() === 'batch' ? waiting[0] : undefined);
    if (!next) return;

    // The selected tab jumps the timer. Other visible panes precede hidden tabs, even when
    // a large grid is restored. Never catch up missed intervals in a burst after suspension.
    const delay = this.nextAutomaticStart - performance.now();
    if (!selected && delay > 0) {
      this.timer = window.setTimeout(() => this.pump(), Math.ceil(delay));
      return;
    }
    this.nextAutomaticStart = performance.now() + RESTORE_INTERVAL_MS;
    const item: RestoreItem = { revision: next.runtimeRevision ?? 0, state: 'preparing' };
    this.starting.set(next.id, item);
    this.pending.set(new Map(this.pending()).set(next.id, item));
    void this.admit(next, item, this.prepare);
    this.pump();
  }

  private async admit(terminal: TerminalSession, item: RestoreItem, prepare: PrepareTerminal): Promise<void> {
    let ok = false;
    try {
      ok = await prepare(terminal);
    } catch {
      // A failed live-session lookup must not start an unverified command or block the queue.
    }
    if (this.starting.get(terminal.id) !== item) return;
    const pending = new Map(this.pending());
    if (ok) pending.delete(terminal.id);
    else pending.set(terminal.id, { ...item, state: 'failed' });
    this.pending.set(pending);
    if (!ok) this.settled(terminal.id, item.revision);
  }
}
