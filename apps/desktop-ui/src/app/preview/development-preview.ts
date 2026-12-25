import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';
import { developmentDocument } from './development-document';
import './development-preview.i18n';

@Component({
  selector: 'app-development-preview',
  imports: [IconComponent, TranslatePipe],
  template: `
    @if (error()) {
      <section role="alert">
        <app-icon name="triangle-alert" [size]="24" />
        <p>{{ error() }}</p>
        <button type="button" (click)="reload()">{{ 'common.retry' | t }}</button>
      </section>
    } @else if (loading()) {
      <section role="status">
        <span class="loading loading-spinner loading-sm"></span>{{ 'devPreview.loading' | t }}
      </section>
    } @else if (needsScript()) {
      <section role="status">
        <p>{{ 'devPreview.scripts' | t }}</p>
      </section>
    } @else if (page(); as source) {
      <small [title]="address()" role="status">
        <app-icon name="link" [size]="13" />
        <span>
          {{ 'devPreview.snapshot' | t }}
          @if (partial()) {
            {{ 'devPreview.partial' | t }}
          }
        </span>
      </small>
      <iframe
        sandbox=""
        referrerpolicy="no-referrer"
        [title]="'devPreview.title' | t"
        [srcdoc]="source"
      ></iframe>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      min-width: 0;
    }
    section {
      display: flex;
      flex: 1;
      overflow: auto;
      min-height: 0;
      flex-direction: column;
      gap: 12px;
      align-items: center;
      justify-content: safe center;
      text-align: center;
      padding: 16px;
      color: var(--text-secondary);
      font-size: var(--ui-text-13);
    }
    section p {
      max-width: 38ch;
      overflow-wrap: anywhere;
    }
    small {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 6px 10px;
      color: var(--text-secondary);
      font-size: var(--ui-text-11);
    }
    iframe {
      flex: 1;
      min-height: 0;
      width: 100%;
      border: 0;
      background: white;
    }
    button {
      display: inline-flex;
      justify-content: center;
      align-items: center;
      min-height: 28px;
      padding: 4px 9px;
      border-radius: 6px;
      background: var(--surface-raised);
      border: 1px solid var(--border);
    }
    button:hover {
      color: var(--accent);
      border-color: var(--accent);
    }
  `,
})
export class DevelopmentPreviewComponent {
  readonly address = input.required<string>();
  private readonly i18n = inject(I18nService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly revision = signal(0);
  protected readonly page = signal<SafeHtml | null>(null);
  protected readonly partial = signal(false);
  protected readonly needsScript = signal(false);
  readonly loading = signal(true);
  private readonly failure = signal('');
  protected readonly error = computed(() => {
    const code = this.failure();
    if (!code) return '';
    const http = code.match(/preview\.http\.(\d{3})/);
    if (http) return this.i18n.t('devPreview.http', { code: http[1] });
    const key =
      code.match(/preview\.(denied|redirect|large|unsupported|busy|invalidAddress)/)?.[1] ??
      'offline';
    if (key === 'invalidAddress') return this.i18n.t('devPreview.invalidAddress');
    return this.i18n.t('devPreview.' + key, { port: new URL(this.address()).port });
  });

  constructor() {
    effect((onCleanup) => {
      const controller = new AbortController();
      const url = this.address();
      this.revision();
      this.loading.set(true);
      this.page.set(null);
      this.failure.set('');
      let active = true;
      const timer = window.setTimeout(() => controller.abort(), 15000);
      onCleanup(() => {
        active = false;
        window.clearTimeout(timer);
        controller.abort();
      });
      void developmentDocument(url, controller.signal)
        .then((result) => {
          if (!active) return;
          this.partial.set(result.partial);
          this.needsScript.set(result.needsScript);
          // Only ever bound to this opaque, scriptless sandbox, never to application HTML.
          this.page.set(this.sanitizer.bypassSecurityTrustHtml(result.html));
        })
        .catch((error) => {
          if (active) this.failure.set(String(error) || 'preview.offline');
        })
        .finally(() => {
          window.clearTimeout(timer);
          if (active) this.loading.set(false);
        });
    });
  }

  reload() {
    this.revision.update((value) => value + 1);
  }
}
