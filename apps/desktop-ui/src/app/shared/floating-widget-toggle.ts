import { Component, computed, inject, input, output, signal } from '@angular/core';
import '../core/i18n/floating-widget.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { FloatingWidgetService } from '../core/services/floating-widget.service';
import { runtimeMode } from '../core/services/tauri-runtime';

@Component({
  selector: 'app-floating-widget-toggle',
  imports: [TranslatePipe],
  host: {
    '[class.compact]': 'compact()',
  },
  template: `
    <button
      type="button"
      role="switch"
      data-tauri-drag-region="false"
      [attr.aria-label]="'floatingWidget.label' | t"
      [attr.data-testid]="testId()"
      [attr.aria-checked]="widget.initialized() && widget.enabled()"
      [attr.aria-busy]="loading() || widget.saving()"
      [class.compact]="compact()"
      [class.enabled]="widget.initialized() && widget.enabled()"
      [disabled]="!available || loading() || widget.saving()"
      [title]="hint()"
      (click)="toggle()"
    >
      <svg class="heli-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path
          d="M4 6h16M12 6v5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
        />
        <circle cx="4.5" cy="6" r="1.4" fill="currentColor" />
        <circle cx="12" cy="6" r="1.4" fill="currentColor" />
        <circle cx="19.5" cy="6" r="1.4" fill="currentColor" />
        <rect
          x="6.5"
          y="11"
          width="11"
          height="9"
          rx="2.6"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        />
        <path
          d="M9.6 14.2 11.4 15.6 9.6 17M12.8 17h2"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span class="toggle-label">{{ (compact() ? 'floatingWidget.shortLabel' : 'floatingWidget.label') | t }}</span>
      <span class="switch-track" aria-hidden="true"><i></i></span>
      @if (compact()) {
        <span class="compact-dot" aria-hidden="true"></span>
      }
    </button>
  `,
  styles: `
    :host { display: block; }
    :host.compact { display: inline-flex; flex: none; }
    button { display: flex; width: 100%; align-items: center; gap: 8px; min-height: 36px;
      padding: 0 8px; border: 0; border-radius: 3px; color: var(--text-secondary);
      background: transparent; font-size: var(--ui-text-12); white-space: nowrap; cursor: pointer; }
    button:hover:not(:disabled), button:focus-visible { color: var(--text); background: var(--surface-2); }
    button:disabled { opacity: .5; cursor: not-allowed; }
    .heli-icon { flex: none; opacity: 0.9; }
    .enabled .heli-icon { color: var(--color-primary); }
    .switch-track { display: inline-flex; align-items: center; width: 24px; height: 14px;
      margin-inline-start: auto; padding: 2px; border-radius: 999px; background: var(--text-muted);
      transition: background-color .15s ease; }
    i { width: 10px; height: 10px; border-radius: 50%; background: var(--surface-0);
      transition: transform .15s ease; }
    .enabled .switch-track { background: var(--color-success); }
    .enabled i { transform: translateX(10px); }
    button.compact {
      width: auto;
      min-height: 24px;
      height: 24px;
      gap: 5px;
      padding: var(--floating-toggle-padding, 0 7px);
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--surface-2);
      font-size: var(--ui-text-11);
      font-weight: 550;
      line-height: 1;
      transition:
        color 140ms ease,
        background-color 140ms ease,
        border-color 140ms ease;
    }
    button.compact:hover:not(:disabled),
    button.compact:focus-visible {
      color: var(--text);
      border-color: color-mix(in srgb, var(--text-muted) 42%, var(--border));
      background: color-mix(in srgb, var(--surface-2) 91%, var(--text));
    }
    button.compact.enabled {
      color: var(--text);
      border-color: color-mix(in srgb, var(--color-success) 42%, var(--border));
      background: color-mix(in srgb, var(--color-success) 10%, var(--surface-2));
    }
    button.compact.enabled:hover:not(:disabled),
    button.compact.enabled:focus-visible {
      border-color: color-mix(in srgb, var(--color-success) 58%, var(--border));
      background: color-mix(in srgb, var(--color-success) 16%, var(--surface-2));
    }
    button.compact .heli-icon { width: 13px; height: 13px; }
    button.compact.enabled .heli-icon { color: var(--color-success); }
    button.compact .toggle-label { display: var(--floating-toggle-label-display, inline); }
    button.compact .switch-track {
      display: var(--floating-toggle-track-display, inline-flex);
      margin-inline-start: 0;
      width: 22px;
      height: 13px;
      padding: 2px;
    }
    button.compact .switch-track i { width: 9px; height: 9px; }
    button.compact.enabled .switch-track i { transform: translateX(9px); }
    button.compact .compact-dot {
      display: var(--floating-toggle-dot-display, none);
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--text-muted);
      opacity: 0.6;
    }
    button.compact.enabled .compact-dot {
      background: var(--color-success);
      opacity: 1;
      box-shadow: 0 0 6px color-mix(in srgb, var(--color-success) 75%, transparent);
    }
    @media (prefers-reduced-motion: reduce) {
      i, .switch-track, button.compact { transition: none; }
    }
  `,
})
export class FloatingWidgetToggleComponent {
  private readonly i18n = inject(I18nService);
  protected readonly widget = inject(FloatingWidgetService);
  readonly compact = input(false);
  readonly testId = input('floating-widget-toggle');
  protected readonly available = runtimeMode() === 'desktop';
  protected readonly loading = signal(false);
  private readonly error = signal('');
  readonly failed = output<string>();

  protected readonly hint = computed(() => {
    if (!this.available) return this.i18n.t('floatingWidget.desktopOnly');
    if (this.loading()) return this.i18n.t('floatingWidget.loading');
    if (this.widget.saving()) return this.i18n.t('floatingWidget.saving');
    if (this.error()) return this.i18n.t('floatingWidget.retry', { error: this.error() });
    return this.i18n.t(
      this.widget.enabled() ? 'floatingWidget.enabled' : 'floatingWidget.disabled',
    );
  });

  constructor() {
    if (this.available) void this.load();
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    try {
      await this.widget.initialize();
      this.error.set('');
    } catch (error) {
      this.report(error);
    } finally {
      this.loading.set(false);
    }
  }

  protected async toggle(): Promise<void> {
    if (!this.available || this.loading() || this.widget.saving()) return;
    if (!this.widget.initialized()) {
      await this.load();
      return;
    }
    try {
      await this.widget.setEnabled(!this.widget.enabled());
      this.error.set('');
    } catch (error) {
      this.report(error);
    }
  }

  private report(error: unknown): void {
    const message = this.i18n.t('floatingWidget.failed', { error: String(error) });
    this.error.set(message);
    this.failed.emit(message);
  }
}
