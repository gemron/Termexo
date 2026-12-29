import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';
import type { DockTab, TabAction, TabDrop, WorkbenchDock } from './workbench-dock';
import { groupList, paneDropAt, type DropSide } from './dock-layout';
import './workbench.i18n';

export interface TabRename {
  key: string;
  name?: string;
  refocus: boolean;
}

interface TabMenu {
  tab: DockTab;
  anchor: HTMLElement;
  point?: { x: number; y: number };
}

@Component({
  selector: 'app-dock-tabs',
  imports: [IconComponent, TranslatePipe, AnchoredMenuDirective],
  templateUrl: './dock-tabs.html',
  styleUrl: './dock-tabs.scss',
  host: { '[class.pane-tabs]': 'local()', '[class.phone]': 'phone()' },
})
export class DockTabsComponent {
  protected readonly shortcuts = inject(WorkbenchShortcutsService);
  readonly dock = input.required<WorkbenchDock>();
  readonly tabs = input.required<DockTab[]>();
  readonly active = input.required<string>();
  readonly local = input(false);
  readonly phone = input(false);
  readonly remote = input(false);
  readonly allowPopout = input(true);
  readonly renaming = input('');
  readonly action = output<TabAction>();
  readonly moved = output<TabDrop>();
  readonly renamed = output<TabRename>();
  readonly draggedOutside = output<string>();
  private readonly strip = viewChild<ElementRef<HTMLElement>>('strip');
  private readonly editor = viewChild<ElementRef<HTMLInputElement>>('editor');
  // Updating a background terminal's status must not scroll a tab out from under the pointer.
  private readonly order = computed(() =>
    this.tabs()
      .map((tab) => tab.key)
      .join('\0'),
  );
  protected readonly menu = signal<TabMenu | null>(null);
  private readonly count = computed(() => this.tabs().length);
  protected readonly moreBefore = signal(false);
  protected readonly moreAfter = signal(false);
  protected readonly hover = computed(() => {
    const target = this.dock().dropTarget();
    return target?.strip && target.strip === this.strip()?.nativeElement
      ? { key: target.to, after: target.after }
      : null;
  });
  protected readonly directions = [
    { side: 'left', icon: 'arrow-left' },
    { side: 'right', icon: 'arrow-right' },
    { side: 'top', icon: 'arrow-up' },
    { side: 'bottom', icon: 'arrow-down' },
  ] as const;

  constructor() {
    effect(() => {
      const field = this.editor()?.nativeElement;
      if (field) {
        field.focus({ preventScroll: true });
        field.select();
      }
    });
    let lastActive = '';
    let lastCount = 0;
    effect((onCleanup) => {
      const active = this.active();
      const strip = this.strip()?.nativeElement;
      if (!strip) return;
      this.order();
      const count = this.count();
      const closedBackground = active === lastActive && count < lastCount;
      lastActive = active;
      lastCount = count;
      const reveal = () => {
        if (!strip.isConnected || !active || !strip.clientWidth || this.dock().drag()) return;
        const slot = Array.from(strip.children).find(
          (el) => el.getAttribute('data-key') === active,
        ) as HTMLElement;
        if (!slot) return;
        const left = slot.offsetLeft - strip.scrollLeft;
        const right = left + slot.offsetWidth - strip.clientWidth;
        if (left < 0) strip.scrollLeft += left;
        else if (right > 0) strip.scrollLeft += right;
        this.updateEdges(strip);
      };
      // A background close should leave the next close button under the pointer.
      queueMicrotask(() => (closedBackground ? this.updateEdges(strip) : reveal()));
      if (typeof ResizeObserver !== 'undefined') {
        let width = strip.clientWidth;
        const observer = new ResizeObserver(() => {
          if (width !== strip.clientWidth) reveal();
          width = strip.clientWidth;
        });
        observer.observe(strip);
        onCleanup(() => observer.disconnect());
      }
    });
    effect(() => {
      const menu = this.menu();
      if (menu && !this.tabs().some((tab) => tab.key === menu.tab.key)) this.menu.set(null);
    });
  }

  protected showMenu(event: MouseEvent | KeyboardEvent, tab: DockTab) {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget as HTMLElement;
    if (this.menu()?.anchor === anchor && event.type === 'click') {
      this.menu.set(null);
      return;
    }
    const point =
      event instanceof MouseEvent &&
      event.type === 'contextmenu' &&
      (event.clientX || event.clientY)
        ? { x: event.clientX, y: event.clientY }
        : undefined;
    this.menu.set({ tab, anchor, point });
  }

  protected run(tab: DockTab, action: TabAction['action'], event?: MouseEvent) {
    this.menu.set(null);
    this.action.emit({ key: tab.key, action, event });
  }

  protected split(tab: DockTab, side: DropSide, target = this.dock().layout().focus) {
    this.menu.set(null);
    // A single-tab pane cannot split against itself. Place it beside its closest neighbour.
    if (target === tab.key && side !== 'center') {
      const groups = groupList(this.dock().layout().root);
      const index = groups.findIndex((group) => group.active === target);
      if (groups[index]?.tabs.length === 1) {
        target = (groups[index + 1] ?? groups[index - 1])?.active ?? target;
      }
    }
    this.moved.emit({ from: tab.key, to: target, side });
  }

  protected keydown(event: KeyboardEvent, tab: DockTab) {
    if (event.isComposing) return;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      this.showMenu(event, tab);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'F2' && tab.kind === 'terminal') {
      event.preventDefault();
      this.run(tab, 'rename');
      return;
    }
    const items = this.tabs();
    const index = items.findIndex((item) => item.key === tab.key);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowLeft'
            ? (index + items.length - 1) % items.length
            : event.key === 'ArrowRight'
              ? (index + 1) % items.length
              : -1;
    if (next < 0) return;
    event.preventDefault();
    this.strip()!.nativeElement.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
    this.run(items[next], 'select');
  }

  protected updateEdges(strip: HTMLElement) {
    this.moreBefore.set(strip.scrollLeft > 1);
    this.moreAfter.set(strip.scrollLeft + strip.clientWidth + 1 < strip.scrollWidth);
  }

  protected wheel(event: WheelEvent) {
    const strip = this.strip()!.nativeElement;
    if (
      event.ctrlKey ||
      event.shiftKey ||
      Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
      strip.scrollWidth <= strip.clientWidth
    )
      return;
    event.preventDefault();
    strip.scrollLeft += event.deltaY;
  }

  // Use pointer capture across native WebViews and browser iframes. OS drag-and-drop
  // can swallow the drop in WebView2 and would leak the drag outside the workbench.
  private gesture?: { pointer: number; key: string; x: number; y: number; button: HTMLElement };
  private ignoreClick = false;

  protected select(event: MouseEvent, tab: DockTab) {
    if (this.ignoreClick && event.detail) {
      event.preventDefault();
      return;
    }
    this.run(tab, 'select');
  }

  protected begin(event: PointerEvent, tab: DockTab) {
    this.ignoreClick = false;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      event.pointerType === 'touch' ||
      this.phone() ||
      this.renaming() ||
      this.gesture
    )
      return;
    const button = event.currentTarget as HTMLElement;
    button.setPointerCapture(event.pointerId);
    this.gesture = {
      pointer: event.pointerId,
      key: tab.key,
      x: event.clientX,
      y: event.clientY,
      button,
    };
    window.addEventListener('keydown', this.escape, true);
    window.addEventListener('blur', this.abort);
  }

  private readonly escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !this.gesture) return;
    event.preventDefault();
    event.stopPropagation();
    this.abort();
  };

  private readonly abort = () => {
    const gesture = this.gesture;
    if (!gesture) return;
    this.ignoreClick = !!this.dock().drag();
    this.gesture = undefined;
    this.dock().clearDrag();
    window.removeEventListener('keydown', this.escape, true);
    window.removeEventListener('blur', this.abort);
    if (gesture.button.hasPointerCapture(gesture.pointer)) {
      gesture.button.releasePointerCapture(gesture.pointer);
    }
  };

  protected cancel(event: PointerEvent) {
    if (this.gesture?.pointer === event.pointerId) this.abort();
  }

  ngOnDestroy() {
    this.abort();
  }

  private target(from: string, x: number, y: number, scroll: boolean) {
    const element = document.elementFromPoint(x, y);
    if (scroll) this.dock().popoutHover.set(!!element?.closest('[data-dock-popout]'));
    const strip = element?.closest<HTMLElement>('[data-dock-strip]');
    if (strip) {
      const slot =
        element?.closest<HTMLElement>('.tab-slot[data-key]') ??
        strip.querySelector<HTMLElement>('.tab-slot:last-child');
      const to = slot?.dataset['key'];
      if (!slot || !to || to === from) return null;
      const rect = slot.getBoundingClientRect();
      if (scroll) {
        const bounds = strip.getBoundingClientRect();
        if (x < bounds.left + 28) strip.scrollLeft -= 18;
        if (x > bounds.right - 28) strip.scrollLeft += 18;
      }
      return {
        from,
        to,
        strip,
        after: x > rect.left + rect.width / 2,
        join: strip.dataset['dockStrip'] === 'pane',
      };
    }
    const canvas = element?.closest<HTMLElement>('.dock-canvas');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const hit = paneDropAt(
      this.dock().scene().panes,
      (100 * (x - rect.left)) / rect.width,
      (100 * (y - rect.top)) / rect.height,
    );
    return hit ? { from, ...hit } : null;
  }

  protected move(event: PointerEvent) {
    const start = this.gesture;
    if (!start || start.pointer !== event.pointerId) return;
    if (!this.dock().drag()) {
      if (Math.hypot(start.x - event.clientX, start.y - event.clientY) < 5) return;
      this.menu.set(null);
      this.dock().drag.set(start.key);
    }
    event.preventDefault();
    this.dock().dropTarget.set(this.target(start.key, event.clientX, event.clientY, true));
  }

  protected end(event: PointerEvent) {
    if (this.gesture?.pointer !== event.pointerId) return;
    const key = this.dock().drag();
    const { clientX: x, clientY: y } = event;
    const floating = key && document.elementFromPoint(x, y)?.closest('[data-dock-popout]');
    this.abort();
    if (!key) return;
    event.preventDefault();
    if (floating || x < -8 || y < -8 || x > window.innerWidth + 8 || y > window.innerHeight + 8) {
      if (this.allowPopout() && !this.phone()) this.draggedOutside.emit(key);
      return;
    }
    const target = this.target(key, x, y, false);
    if (target) this.moved.emit(target);
  }
}
