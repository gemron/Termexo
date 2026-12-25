import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';
import type { Divider } from './dock-layout';
import { DockTabsComponent, type TabRename } from './dock-tabs';
import type { DockTab, TabAction, TabDrop, WorkbenchDock } from './workbench-dock';

@Component({
  selector: 'app-dock-surface',
  imports: [DockTabsComponent, TranslatePipe, IconComponent],
  templateUrl: './dock-surface.html',
  styleUrl: './dock-surface.scss',
})
export class DockSurfaceComponent {
  readonly dock = input.required<WorkbenchDock>();
  readonly tabs = input.required<DockTab[]>();
  readonly remote = input(false);
  readonly allowPopout = input(true);
  readonly renaming = input('');
  readonly renamed = output<TabRename>();
  readonly action = output<TabAction>();
  readonly moved = output<TabDrop>();
  readonly draggedOutside = output<string>();
  protected readonly resizing = signal<number | null>(null);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly panes = computed(() =>
    this.dock()
      .scene()
      .panes.map((p) => ({
        ...p,
        items: this.tabs().filter((tab) => p.tabs.includes(tab.key)),
      })),
  );

  constructor() {
    effect((cleanup) => {
      const dock = this.dock();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        dock.viewport.set({ width, height });
      });
      observer.observe(this.host.nativeElement);
      cleanup(() => observer.disconnect());
    });
    effect(() => {
      const active = this.dock().layout().focus;
      const pane = this.dock()
        .scene()
        .panes.find((p) => p.active === active);
      if (!pane || this.resizing() !== null) return;
      queueMicrotask(() => {
        const canvas = this.host.nativeElement;
        const view = canvas.closest<HTMLElement>('.dock-viewport');
        if (!view || !view.isConnected) return;
        const x = (canvas.clientWidth * pane.x) / 100;
        const y = (canvas.clientHeight * pane.y) / 100;
        const w = Math.min(view.clientWidth, (canvas.clientWidth * pane.width) / 100);
        const h = Math.min(view.clientHeight, (canvas.clientHeight * pane.height) / 100);
        view.scrollLeft = Math.min(x, Math.max(view.scrollLeft, x + w - view.clientWidth));
        view.scrollTop = Math.min(y, Math.max(view.scrollTop, y + h - view.clientHeight));
      });
    });
  }

  protected grab(event: PointerEvent) {
    if (event.button !== 0 || this.resizing() !== null) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.resizing.set(event.pointerId);
  }

  protected release(event: PointerEvent) {
    if (this.resizing() === event.pointerId) this.resizing.set(null);
  }

  protected resize(event: PointerEvent, divider: Divider) {
    if (this.resizing() !== event.pointerId) return;
    const rect = this.host.nativeElement.getBoundingClientRect();
    const horizontal = divider.axis === 'x';
    const start = horizontal
      ? rect.x + (rect.width * divider.x) / 100
      : rect.y + (rect.height * divider.y) / 100;
    const length = horizontal
      ? (rect.width * divider.width) / 100
      : (rect.height * divider.height) / 100;
    const min = Math.min(0.45, (horizontal ? 190 : 125) / length);
    const raw = ((horizontal ? event.clientX : event.clientY) - start) / length;
    this.dock().resize({ path: divider.path, ratio: Math.max(min, Math.min(1 - min, raw)) });
  }

  protected keyboard(event: KeyboardEvent, divider: Divider) {
    const [back, forward] =
      divider.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (![back, forward, 'Home', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === back ? -0.05 : event.key === forward ? 0.05 : 0;
    this.dock().resize({ path: divider.path, ratio: delta ? divider.ratio + delta : 0.5 });
  }
}
