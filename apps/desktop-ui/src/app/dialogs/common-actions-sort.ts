import { Directive, ElementRef, effect, inject, input, output } from '@angular/core';

export interface ActionMove {
  id: string;
  targetId: string;
  handle: HTMLButtonElement;
}

interface Drag {
  pointerId: number;
  ids: readonly string[];
  handle: HTMLButtonElement;
  row: HTMLElement;
  deck: HTMLElement;
  startX: number;
  startY: number;
  startScroll: number;
  x: number;
  y: number;
  moving: boolean;
  target?: HTMLElement;
}

/** The saved list and the detail grid share a handle. Other buttons never initiate a move. */
@Directive({
  selector: '[appActionOrder]',
  host: {
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'drop($event)',
    '(lostpointercapture)': 'cancel($event)',
    '(pointercancel)': 'cancel($event)',
    '(window:blur)': 'cancel()',
    '(keydown)': 'keyDown($event)',
  },
})
export class CommonActionsSortDirective {
  readonly appActionOrder = input.required<readonly string[]>();
  readonly actionMoved = output<ActionMove>();
  private readonly grid = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private drag?: Drag;
  private frame?: number;

  constructor() {
    effect(() => {
      const ids = this.appActionOrder();
      const previous = this.drag?.ids;
      if (previous && (ids.length !== previous.length || ids.some((id, i) => id !== previous[i]))) {
        this.cancel();
      }
    });
  }

  ngOnDestroy(): void {
    this.cancel();
  }

  private handle(event: Event): HTMLButtonElement | null {
    return (event.target as Element).closest<HTMLButtonElement>('button.sort-handle:enabled');
  }

  protected keyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.drag) {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
      return;
    }
    const handle = this.handle(event);
    if (!handle || this.drag || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const ids = this.appActionOrder();
    const index = ids.indexOf(handle.value);
    if (index < 0) return;
    let to: number;
    switch (event.key) {
      case 'ArrowUp': case 'ArrowLeft': to = index - 1; break;
      case 'ArrowDown': case 'ArrowRight': to = index + 1; break;
      case 'Home': to = 0; break;
      case 'End': to = ids.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (ids[to] && to !== index) this.actionMoved.emit({ id: handle.value, targetId: ids[to], handle });
  }

  protected start(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || this.drag) return;
    const handle = this.handle(event);
    const row = handle?.closest<HTMLElement>('[data-action-id]');
    const deck = this.grid.parentElement;
    const ids = this.appActionOrder();
    if (!row || !handle || !deck || !ids.includes(handle.value)) return;
    handle.setPointerCapture(event.pointerId);
    this.drag = {
      handle, row, deck, ids, pointerId: event.pointerId, moving: false,
      startX: event.clientX, startY: event.clientY, startScroll: deck.scrollTop,
      x: event.clientX, y: event.clientY,
    };
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moving && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
    drag.moving = true;
    drag.row.classList.add('is-dragging');
    if (this.frame === undefined) this.frame = requestAnimationFrame(() => this.paint());
  }

  private targetAt(x: number, y: number): HTMLElement | undefined {
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-action-id]');
    return target && this.grid.contains(target) && target !== this.drag?.row ? target : undefined;
  }

  private paint(): void {
    this.frame = undefined;
    const drag = this.drag;
    if (!drag) return;
    const { deck, x, y } = drag;
    const { left, right, top, bottom } = deck.getBoundingClientRect();
    const before = deck.scrollTop;
    if (x >= left && x <= right && y >= top && y <= bottom) {
      const edge = Math.min(40, deck.clientHeight / 4);
      deck.scrollTop += (Math.max(0, y - bottom + edge) - Math.max(0, top + edge - y)) / 3;
    }
    const target = this.targetAt(x, y);
    if (target !== drag.target) {
      drag.target?.classList.remove('drop-before', 'drop-after');
      drag.target = target;
      if (target) {
        const after = drag.ids.indexOf(target.dataset['actionId']!) > drag.ids.indexOf(drag.handle.value);
        target.classList.add(after ? 'drop-after' : 'drop-before');
      }
    }
    const dx = this.grid.classList.contains('compact') ? 0 : x - drag.startX;
    const dy = Math.min(bottom, Math.max(top, y)) - drag.startY + deck.scrollTop - drag.startScroll;
    drag.row.style.translate = `${dx}px ${dy}px`;
    if (deck.scrollTop !== before) this.frame = requestAnimationFrame(() => this.paint());
  }

  protected drop(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const targetId = drag.moving ? this.targetAt(event.clientX, event.clientY)?.dataset['actionId'] : undefined;
    this.cancel();
    if (targetId) this.actionMoved.emit({ id: drag.handle.value, targetId, handle: drag.handle });
  }

  protected cancel(event?: PointerEvent): void {
    const drag = this.drag;
    if (!drag || (event && drag.pointerId !== event.pointerId)) return;
    this.drag = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    drag.target?.classList.remove('drop-before', 'drop-after');
    drag.row.classList.remove('is-dragging');
    drag.row.style.translate = '';
    if (drag.handle.hasPointerCapture?.(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
  }
}
