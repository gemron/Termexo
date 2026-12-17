import { AfterViewInit, Component, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { IconComponent } from '../shared/icon/icon';

/** A frozen text view keeps scroll position and copy selection stable during live output. */
@Component({
  selector: 'app-terminal-history',
  imports: [IconComponent, TranslatePipe],
  host: {
    '(keydown.escape)': '$event.stopPropagation(); closed.emit()',
    '(mousedown)': '$event.stopPropagation()',
  },
  template: `
    <header>
      <app-icon name="history" [size]="14" />
      <strong>{{ 'terminal.historySnapshot' | t }}</strong>
      <button #back type="button" class="btn btn-ghost btn-sm" (click)="closed.emit()">
        <app-icon name="arrow-down" [size]="14" />
        {{ 'terminal.backToLive' | t }}
      </button>
    </header>
    @if (phase() === 'ready' && text()) {
      <pre #content tabindex="0" [attr.aria-label]="'terminal.historySnapshot' | t">{{ text() }}</pre>
    } @else {
      <div role="status">
        @switch (phase()) {
          @case ('loading') {
            <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
            {{ 'common.loading' | t }}
          }
          @case ('failed') {
            {{ 'terminal.historyFailed' | t }}
            <button type="button" class="btn btn-ghost btn-sm" (click)="load()">
              <app-icon name="refresh" [size]="14" />
              {{ 'common.retry' | t }}
            </button>
          }
          @default { {{ 'terminal.historyEmpty' | t }} }
        }
      </div>
    }
  `,
  styles: `
    :host {
      position: absolute;
      inset: 0;
      z-index: 7;
      display: grid;
      grid-template-rows: auto minmax(0, 1fr);
      background: var(--surface-inset);
      color: var(--text);
      font-size: var(--ui-text-12);
    }
    header, [role='status'] {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px;
    }
    header {
      background: var(--surface-raised);
      border-bottom: 1px solid var(--border);
    }
    strong {
      flex: 1;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    button { color: var(--accent); min-height: 34px; }
    [role='status'] {
      justify-content: center;
      color: var(--text-muted);
      flex-wrap: wrap;
    }
    pre {
      margin: 0;
      min-width: 0;
      overflow: auto;
      overscroll-behavior: contain;
      touch-action: pan-y pinch-zoom;
      user-select: text;
      -webkit-user-select: text;
      padding: 10px 12px 18px;
      font: var(--ui-text-12)/1.55 var(--mono);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      outline-offset: -2px;
    }
  `,
})
export class TerminalHistoryComponent implements AfterViewInit {
  readonly terminalId = input.required<string>();
  readonly closed = output<void>();
  private readonly gateway = inject(TerminalGatewayService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly back = viewChild.required<ElementRef<HTMLButtonElement>>('back');
  private readonly content = viewChild<ElementRef<HTMLPreElement>>('content');
  protected readonly phase = signal<'loading' | 'ready' | 'failed'>('loading');
  protected readonly text = signal('');
  private controller?: AbortController;
  private frame?: number;

  ngAfterViewInit(): void {
    this.destroyRef.onDestroy(() => {
      this.controller?.abort();
      if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    });
    void this.load();
  }

  protected async load(): Promise<void> {
    this.back().nativeElement.focus({ preventScroll: true });
    this.phase.set('loading');
    const controller = new AbortController();
    this.controller = controller;
    try {
      const text = await this.gateway.readHistory(this.terminalId(), controller);
      if (this.destroyRef.destroyed) return;
      this.text.set(text);
      this.phase.set('ready');
      this.frame = requestAnimationFrame(() => {
        const content = this.content()?.nativeElement;
        if (!content) return;
        // Show some earlier output with enough overlap to recognise the current screen.
        content.scrollTop = Math.max(0, content.scrollHeight - content.clientHeight * 1.6);
        if (document.activeElement === this.back().nativeElement) content.focus({ preventScroll: true });
      });
    } catch {
      if (!this.destroyRef.destroyed) this.phase.set('failed');
    }
  }
}
