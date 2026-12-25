import { computed, effect, linkedSignal, signal, type Signal } from '@angular/core';
import { type LayoutMode, normalizeTerminalGridDimension } from '../core/models/workspace.models';
import {
  arrange,
  type Divider,
  type DockLayout,
  type DockSource,
  type DropSide,
  focusTab,
  hideTab,
  measureLayout,
  placeTab,
  reconcile,
  reorderTab,
  resizeSplit,
  togglePin,
  visibleOrder,
} from './dock-layout';

export interface DockTab {
  key: string;
  label: string;
  title: string;
  icon: string;
  paneId: string;
  kind: 'terminal' | 'preview' | 'tool';
  tone?: string;
  pinned: boolean;
}

export interface TabDrop {
  from: string;
  to: string;
  side?: DropSide;
  after?: boolean;
  join?: boolean;
}

export type TabAction = {
  key: string;
  action:
    | 'select'
    | 'close'
    | 'terminate'
    | 'pin'
    | 'rename'
    | 'maximize'
    | 'popout'
    | 'merge'
    | 'previous'
    | 'next';
  event?: MouseEvent;
};

/** Relay connections to different hosts can share an origin, even for cloned workspaces. */
export function workbenchStorageKey(key: string): string {
  const path = new URL(document.baseURI).pathname;
  return path === '/' ? key : key + ':' + path;
}

const storageKey = (workspace: string) =>
  workbenchStorageKey('termexo.dock.v1.' + encodeURIComponent(workspace));
function read(workspace: string | null): DockLayout | undefined {
  if (!workspace) return;
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(workspace)) ?? 'null');
    return value && Array.isArray(value.order) ? value : undefined;
  } catch {
    return;
  }
}

/** This state belongs to this client. No layout gesture writes a workspace row on the host. */
export class WorkbenchDock {
  readonly drag = signal('');
  readonly popoutHover = signal(false);
  readonly dropTarget = signal<(TabDrop & { strip?: HTMLElement }) | null>(null);
  readonly zoom;
  readonly viewport = signal({ width: 0, height: 0 });
  readonly layout;
  readonly keys;
  readonly scene;
  readonly split;
  readonly insets;
  readonly terminalInsets;
  readonly terminalIds;

  constructor(source: Signal<DockSource>, compact: () => boolean, persist: () => boolean) {
    const scope = computed(() => source().workspace);
    this.zoom = linkedSignal(() => {
      scope();
      return false;
    });
    this.layout = linkedSignal<DockSource, DockLayout>({
      source,
      computation: (input, previous) => {
        const current = previous?.source.workspace === input.workspace ? previous : undefined;
        const saved = current?.value ?? read(input.workspace);
        if (current && current.source.mode !== input.mode && !saved?.custom) {
          return arrange(reconcile(input, saved), input.mode);
        }
        return reconcile(input, saved);
      },
    });
    this.keys = computed(() => visibleOrder(this.layout()));
    this.scene = computed(() => {
      const { focus, root } = this.layout();
      const single = compact() || this.zoom();
      return measureLayout(
        single && focus ? { active: focus, tabs: this.keys() } : root,
        this.viewport(),
      );
    });
    this.split = computed(() => this.scene().panes.length > 1);
    this.insets = computed(() => {
      const map = new Map<string, string>();
      for (const p of this.scene().panes) {
        const bottom = 100 - p.y - p.height;
        const right = 100 - p.x - p.width;
        map.set(
          p.active,
          this.split()
            ? 'calc(' +
                p.y +
                '% + var(--pane-head) + 3px) calc(' +
                right +
                '% + 3px) calc(' +
                bottom +
                '% + 3px) calc(' +
                p.x +
                '% + 3px)'
            : '0',
        );
      }
      return map;
    });
    this.terminalInsets = computed(() => {
      const map = new Map<string, string>();
      for (const [key, inset] of this.insets()) {
        if (key.startsWith('terminal-tab-')) map.set(key.slice('terminal-tab-'.length), inset);
      }
      return map;
    });
    this.terminalIds = computed(() => [...this.terminalInsets().keys()]);
    effect(() => {
      const from = this.drag();
      if (from && !this.keys().includes(from)) this.clearDrag();
    });
    let last = '';
    effect(() => {
      const workspace = source().workspace;
      if (!workspace || !persist()) return;
      const serialized = JSON.stringify(this.layout());
      if (last === workspace + serialized) return;
      try {
        localStorage.setItem(storageKey(workspace), serialized);
        last = workspace + serialized;
      } catch {
        /* Private browsing and full storage still support in-memory layouts. */
      }
    });
  }

  focus(key: string) {
    this.layout.update((layout) => focusTab(layout, key));
  }
  forget(workspace: string) {
    try {
      localStorage.removeItem(storageKey(workspace));
    } catch {
      /* Best effort. */
    }
  }
  hide(key: string) {
    this.layout.update((layout) => hideTab(layout, key));
  }
  pin(key: string) {
    this.layout.update((layout) => togglePin(layout, key));
  }

  arrange(mode: LayoutMode, companion?: string, columns?: number, rows?: number) {
    this.zoom.set(false);
    this.layout.update((layout) =>
      arrange(
        {
          ...layout,
          columns: normalizeTerminalGridDimension(columns ?? layout.columns),
          rows: normalizeTerminalGridDimension(rows ?? layout.rows),
        },
        mode,
        companion,
      ),
    );
  }

  resize(event: Pick<Divider, 'path' | 'ratio'>) {
    this.layout.update((layout) => resizeSplit(layout, event.path, event.ratio));
  }

  drop({ from, to, side, join, after }: TabDrop) {
    this.clearDrag();
    this.layout.update((layout) => {
      if (side) return placeTab(layout, from, to, side);
      const moved = join ? placeTab(layout, from, to, 'center') : layout;
      return reorderTab(moved, from, to, !!after);
    });
    if (side || join) this.zoom.set(false);
  }

  clearDrag() {
    this.drag.set('');
    this.popoutHover.set(false);
    this.dropTarget.set(null);
  }

  neighbour(key: string, delta: -1 | 1) {
    const tabs = this.keys().filter(
      (id) => this.layout().pins.includes(id) === this.layout().pins.includes(key),
    );
    return tabs[tabs.indexOf(key) + delta];
  }

  shift(key: string, delta: -1 | 1) {
    const target = this.neighbour(key, delta);
    if (!target) return false;
    this.drop({ from: key, to: target, after: delta > 0 });
    return true;
  }
}
