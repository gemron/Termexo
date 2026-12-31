import { Component, input, output, signal } from '@angular/core';

/** Outer edges size the parent in pixels. Interior dividers use a percentage of it. */
@Component({
  selector: 'app-pane-resizer',
  template: '',
  host: {
    role: 'separator',
    tabindex: '0',
    '[attr.aria-label]': 'label()',
    '[title]': 'label()',
    '[attr.aria-valuemin]': 'min()',
    '[attr.aria-valuemax]': 'max()',
    '[attr.aria-valuenow]': 'value()',
    '[attr.aria-orientation]': "edge() === 'rows' ? 'horizontal' : 'vertical'",
    '[attr.data-edge]': 'edge()',
    '[class.dragging]': 'dragging()',
    '[style.left.%]': "edge() === 'columns' ? value() : null",
    '[style.top.%]': "edge() === 'rows' ? value() : null",
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(lostpointercapture)': 'stop($event)',
    '(pointerup)': 'stop($event)',
    '(pointercancel)': 'stop($event)',
    '(keydown)': 'key($event)',
    '(dblclick)': 'reset.emit()',
  },
  styles: `
    :host {
      position: absolute;
      z-index: 4;
      inset: 0 -4px 0 auto;
      width: 9px;
      cursor: col-resize;
      touch-action: none;
      user-select: none;
      outline: none;
    }
    :host([data-edge='left']) { inset: 0 auto 0 -4px; }
    :host([data-edge='columns']) { right: auto; transform: translateX(-50%); }
    :host([data-edge='rows']) {
      inset: auto 0 auto 0;
      height: 9px;
      width: auto;
      transform: translateY(-50%);
      cursor: row-resize;
    }
    :host::after {
      content: '';
      position: absolute;
      inset: 0 calc(50% - 1px);
      transition: background 120ms;
    }
    :host([data-edge='rows'])::after { inset: calc(50% - 1px) 0; }
    :host(:hover)::after, :host(:focus-visible)::after, :host(.dragging)::after {
      background: var(--accent);
    }
    @media (pointer: coarse) {
      :host::before { content: ''; position: absolute; inset: -4px; }
    }
  `,
})
export class PaneResizerComponent {
  readonly edge = input.required<'left' | 'right' | 'columns' | 'rows'>();
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly min = input(25);
  readonly max = input(75);
  readonly resized = output<number>();
  readonly committed = output<void>();
  readonly reset = output<void>();
  protected readonly dragging = signal(false);
  private drag?: { id: number; start: number; value: number; scale: number };

  protected start(event: PointerEvent): void {
    if (event.button !== 0 || this.drag) return;
    const handle = event.currentTarget as HTMLElement;
    const rect = handle.parentElement!.getBoundingClientRect();
    const rows = this.edge() === 'rows';
    const split = rows || this.edge() === 'columns';
    const size = rows ? rect.height : rect.width;
    if (!size) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    this.drag = {
      id: event.pointerId,
      start: rows ? event.clientY : event.clientX,
      value: split ? this.value() : size,
      scale: split ? 100 / size : this.edge() === 'left' ? -1 : 1,
    };
    this.dragging.set(true);
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    const position = this.edge() === 'rows' ? event.clientY : event.clientX;
    this.setSize(drag.value + (position - drag.start) * drag.scale);
  }

  protected stop(event: PointerEvent): void {
    if (this.drag?.id !== event.pointerId) return;
    this.drag = undefined;
    this.dragging.set(false);
    this.committed.emit();
  }

  protected key(event: KeyboardEvent): void {
    const rows = this.edge() === 'rows';
    const step = rows || this.edge() === 'columns' ? 5 : this.edge() === 'left' ? -16 : 16;
    const direction = event.key === (rows ? 'ArrowUp' : 'ArrowLeft') ? -1
      : event.key === (rows ? 'ArrowDown' : 'ArrowRight') ? 1 : 0;
    if (!direction && event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    if (!direction) return this.reset.emit();
    this.setSize(this.value() + direction * step);
    this.committed.emit();
  }

  private setSize(size: number): void {
    this.resized.emit(Math.max(this.min(), Math.min(this.max(), Math.round(size))));
  }
}
