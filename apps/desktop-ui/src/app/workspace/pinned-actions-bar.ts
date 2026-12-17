import {
  Component, DestroyRef, ElementRef, HostListener, Injector, afterNextRender, computed, inject, input, linkedSignal,
  output, signal, viewChild,
} from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { commonActionState, commonActionTerminal } from '../core/models/common-action';
import type { Workspace } from '../core/models/workspace.models';
import { CommonActionsService } from '../core/services/common-actions.service';
import { hasBackend } from '../core/services/tauri-runtime';
import { IconComponent } from '../shared/icon/icon';

interface ActionMenu {
  workspaceId: string;
  id: string;
  trigger: HTMLButtonElement;
  left: number;
}

@Component({
  selector: 'app-pinned-actions-bar',
  imports: [IconComponent, TranslatePipe],
  templateUrl: './pinned-actions-bar.html',
  styleUrl: './pinned-actions-bar.scss',
})
export class PinnedActionsBarComponent {
  readonly workspace = input.required<Workspace>();
  readonly activeTerminalId = input<string | null>(null);
  readonly manageRequested = output<void>();
  readonly terminalRequested = output<string>();
  readonly failed = output<string>();
  readonly recovered = output<string>();
  private lastFailure?: { workspaceId: string; id: string; operation: string; message: string };
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly actions = inject(CommonActionsService);
  protected readonly available = hasBackend();
  private readonly rail = viewChild.required<ElementRef<HTMLElement>>('rail');
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');
  private readonly paging = viewChild<ElementRef<HTMLElement>>('paging');
  protected readonly overflow = signal(false);
  protected readonly canScrollBack = signal(false);
  protected readonly canScrollForward = signal(false);
  protected readonly busy = computed(() => this.actions.busy().has(this.workspace().id));
  protected readonly rows = computed(() => {
    const workspace = this.workspace();
    return (workspace.commonActions ?? []).filter(action => action.pinned).map(action => {
      const terminal = commonActionTerminal(action, workspace.terminals);
      const state = commonActionState(terminal);
      return { action, terminal, state, active: state === 'running' || state === 'starting' };
    });
  });
  private readonly menu = linkedSignal({
    source: computed(() => this.workspace().id),
    computation: (): ActionMenu | null => null,
  });
  protected readonly opened = computed(() => {
    const menu = this.menu();
    if (!menu || this.workspace().id !== menu.workspaceId) return null;
    const row = this.rows().find(item => item.action.id === menu.id);
    return row ? { ...menu, ...row } : null;
  });

  constructor() {
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => this.updateScrollState());
      observer.observe(this.rail().nativeElement);
      observer.observe(this.track().nativeElement);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected updateScrollState(): void {
    const rail = this.rail().nativeElement;
    const max = rail.scrollWidth - rail.clientWidth;
    // Measure against the full available width, including space occupied by the arrows.
    this.overflow.set(max > (this.paging()?.nativeElement.offsetWidth ?? 0) + 1);
    this.canScrollBack.set(rail.scrollLeft > 1);
    this.canScrollForward.set(max - rail.scrollLeft > 1);
  }

  protected page(direction: number): void {
    const rail = this.rail().nativeElement;
    rail.scrollBy({ left: direction * Math.max(80, rail.clientWidth - 56) });
  }

  protected async perform(id: string, operation: 'primary' | 'console' | 'restart' | 'stop' | 'unpin'): Promise<void> {
    const row = this.rows().find(item => item.action.id === id);
    this.closeMenu(operation !== 'primary');
    if (!row) return;
    if (operation === 'console' || (operation === 'primary' && row.active)) {
      if (row.terminal) this.terminalRequested.emit(row.terminal.id);
      return;
    }
    if (this.busy() || (operation !== 'unpin' && !this.available)) return;
    const workspaceId = this.workspace().id;
    try {
      if (operation === 'unpin') await this.actions.setPinned(workspaceId, id, false);
      else if (operation === 'stop') await this.actions.stop(workspaceId, id);
      else await this.actions.run(workspaceId, id, operation === 'restart');
      const previous = this.lastFailure;
      if (!this.destroyRef.destroyed && previous?.workspaceId === workspaceId &&
          previous.id === id && previous.operation === operation) {
        this.lastFailure = undefined;
        this.recovered.emit(previous.message);
      }
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      const message = error instanceof Error ? error.message : String(error);
      this.lastFailure = { workspaceId, id, operation, message };
      this.failed.emit(message);
    }
  }

  protected toggleMenu(id: string, trigger: HTMLButtonElement): void {
    if (this.opened()?.id === id) {
      this.closeMenu(true);
      return;
    }
    const rail = this.host.nativeElement.getBoundingClientRect();
    const left = trigger.getBoundingClientRect().right - rail.left;
    this.menu.set({ id, workspaceId: this.workspace().id, trigger, left });
    afterNextRender(() => {
      if (this.opened()?.trigger === trigger) this.menuButtons()[0]?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  private menuButtons(): HTMLButtonElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLButtonElement>('.action-menu button:enabled'));
  }

  protected menuKey(event: KeyboardEvent): void {
    const buttons = this.menuButtons();
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (!buttons.length || current < 0) return;
    const index = event.key === 'ArrowDown' ? current + 1 :
      event.key === 'ArrowUp' ? current - 1 :
      event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
    if (index === null) return;
    event.preventDefault();
    event.stopPropagation();
    buttons[(index + buttons.length) % buttons.length].focus();
  }

  @HostListener('keydown.escape', ['$event'])
  protected escape(event: Event): void {
    if (!this.opened()) return;
    event.stopPropagation();
    this.closeMenu(true);
  }

  @HostListener('document:pointerdown', ['$event.target'])
  @HostListener('document:focusin', ['$event.target'])
  protected dismissOutside(target: EventTarget | null): void {
    if (!this.menu() || !(target instanceof Element)) return;
    if (!this.host.nativeElement.contains(target) || !target.closest('.action-menu, .more')) this.closeMenu();
  }

  protected closeMenu(focus = false): void {
    const menu = this.menu();
    this.menu.set(null);
    if (focus) menu?.trigger.focus({ preventScroll: true });
  }

  protected scrollRail(event: WheelEvent): void {
    const rail = event.currentTarget as HTMLElement;
    if (event.ctrlKey || event.shiftKey || event.deltaX || rail.scrollWidth <= rail.clientWidth) return;
    event.preventDefault();
    rail.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
  }
}
