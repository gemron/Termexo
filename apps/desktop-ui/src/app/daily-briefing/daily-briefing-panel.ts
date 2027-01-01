import { Component, computed, HostListener, inject, OnInit, output } from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { ExternalLinkDirective } from '../shared/external-link.directive';
import { IconComponent } from '../shared/icon/icon';
import { DailyBriefingService } from './daily-briefing.service';

/**
 * Right-hand drawer reading the daily briefing as published on termexo.com.
 *
 * It floats over the workbench instead of taking a layout column, so opening it never
 * resizes a terminal. The body is the service's parsed model — text, emphasis and links —
 * rendered with bindings; source links go through the external-link directive, which hands
 * them to the system browser on desktop.
 */
@Component({
  selector: 'app-daily-briefing-panel',
  imports: [ExternalLinkDirective, IconComponent, TranslatePipe],
  template: `
    <button
      type="button"
      class="briefing-scrim"
      [attr.aria-label]="'dailyBriefing.close' | t"
      (click)="closed.emit()"
    ></button>
    <aside class="briefing-drawer" role="dialog" [attr.aria-label]="'dailyBriefing.title' | t">
      <header class="briefing-header">
        <h2><app-icon name="newspaper" [size]="16" /> {{ 'dailyBriefing.title' | t }}</h2>
        <button
          type="button"
          class="briefing-close"
          data-testid="daily-briefing-close"
          [title]="'dailyBriefing.close' | t"
          [attr.aria-label]="'dailyBriefing.close' | t"
          (click)="closed.emit()"
        >
          <app-icon name="x" [size]="15" />
        </button>
      </header>

      @if (briefing.archive().length) {
        <label class="briefing-date">
          <span>{{ 'dailyBriefing.archive' | t }}</span>
          <select
            data-testid="daily-briefing-date"
            [value]="briefing.issue()?.date ?? ''"
            (change)="chooseDate($event)"
          >
            @for (entry of briefing.archive(); track entry.date; let first = $first) {
              <option [value]="entry.date">
                {{ entry.date }}{{ first ? ' · ' + ('dailyBriefing.latest' | t) : '' }}
                {{ entry.headline ? ' — ' + entry.headline : '' }}
              </option>
            }
          </select>
        </label>
      }

      <div class="briefing-body">
        @if (briefing.loading() && !briefing.issue()) {
          <p class="briefing-note" role="status">{{ 'dailyBriefing.loading' | t }}</p>
        } @else if (briefing.loadFailed()) {
          <p class="briefing-note" role="alert">{{ 'dailyBriefing.loadFailed' | t }}</p>
          <button type="button" class="briefing-retry" (click)="retry()">
            {{ 'dailyBriefing.retry' | t }}
          </button>
        } @else if (briefing.issue(); as issue) {
          @if (briefing.showingCache()) {
            <p class="briefing-note" role="status">
              {{ 'dailyBriefing.cached' | t: { time: fetchedAtLabel() } }}
            </p>
          }
          <p class="briefing-issue-date">{{ issue.date }}</p>
          @if (issue.lead) {
            <p class="briefing-lead">{{ issue.lead }}</p>
          }
          @for (section of issue.sections; track section.title) {
            <section class="briefing-section" [class.prediction]="section.prediction">
              <h3>{{ section.title }}</h3>
              <ul>
                @for (item of section.items; track $index) {
                  <li>
                    @for (segment of item; track $index) {
                      @if (segment.breakBefore) {
                        <br />
                      }
                      @if (segment.href) {
                        <a
                          appExternalLink
                          [href]="segment.href"
                          target="_blank"
                          rel="noopener"
                          [class.muted]="segment.muted"
                          >{{ segment.text }}</a
                        >
                      } @else if (segment.strong) {
                        <strong [class.muted]="segment.muted">{{ segment.text }}</strong>
                      } @else {
                        <span [class.muted]="segment.muted">{{ segment.text }}</span>
                      }
                    }
                  </li>
                }
              </ul>
            </section>
          }
        }
      </div>

      <footer class="briefing-footer">
        @if (i18n.activeLanguage() !== 'zh-CN') {
          <span>{{ 'dailyBriefing.publishedInChinese' | t }}</span>
        }
        <span>{{ 'dailyBriefing.source' | t: { time: fetchedAtLabel() } }}</span>
      </footer>
    </aside>
  `,
  styles: `
    :host {
      position: fixed;
      inset: 0;
      z-index: calc(var(--z-panel) + 10);
    }

    .briefing-scrim {
      position: absolute;
      inset: 0;
      border: 0;
      background: rgb(0 0 0 / 36%);
      cursor: default;
    }

    .briefing-drawer {
      position: absolute;
      inset-block: 0;
      inset-inline-end: 0;
      display: flex;
      width: min(460px, 92vw);
      flex-direction: column;
      border-inline-start: 1px solid var(--border-strong);
      color: var(--text);
      background: var(--surface-raised);
      box-shadow: var(--shadow-dialog);
      animation: briefing-slide-in 180ms ease-out;
    }

    @keyframes briefing-slide-in {
      from {
        transform: translateX(24px);
        opacity: 0;
      }
    }

    .briefing-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
    }

    .briefing-header h2 {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      font-size: var(--ui-text-14, 14px);
      font-weight: 650;
    }

    .briefing-close {
      display: grid;
      width: 26px;
      height: 26px;
      place-items: center;
      border: 1px solid transparent;
      border-radius: 6px;
      color: var(--text-muted);
      background: transparent;
    }

    .briefing-close:is(:hover, :focus-visible) {
      border-color: var(--border-strong);
      color: var(--text);
      background: var(--surface-2);
    }

    .briefing-date {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 16px;
      border-bottom: 1px solid var(--border);
      color: var(--text-muted);
      font-size: var(--ui-text-12, 12px);
    }

    .briefing-date select {
      min-width: 0;
      flex: 1;
      padding: 5px 8px;
      border: 1px solid var(--border);
      border-radius: var(--radius-field, 6px);
      color: var(--text);
      background: var(--surface-1);
      font: inherit;
    }

    .briefing-body {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
    }

    .briefing-note {
      margin: 0 0 12px;
      color: var(--text-muted);
      font-size: var(--ui-text-12, 12px);
      line-height: 1.6;
    }

    .briefing-retry {
      padding: 6px 14px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-field, 6px);
      color: var(--text);
      background: var(--surface-2);
      font-size: var(--ui-text-12, 12px);
    }

    .briefing-issue-date {
      margin: 0 0 6px;
      color: var(--accent);
      font-size: var(--ui-text-12, 12px);
      font-weight: 650;
      letter-spacing: 0.04em;
    }

    .briefing-lead {
      margin: 0 0 8px;
      color: var(--text-secondary);
      font-size: var(--ui-text-14, 14px);
      line-height: 1.7;
    }

    .briefing-section {
      padding-block: 14px;
      border-top: 1px solid var(--border);
    }

    .briefing-section h3 {
      margin: 0 0 10px;
      font-size: var(--ui-text-14, 14px);
      font-weight: 650;
    }

    .briefing-section ul {
      margin: 0;
      padding-inline-start: 18px;
    }

    .briefing-section li {
      margin-bottom: 12px;
      font-size: var(--ui-text-13, 13px);
      line-height: 1.75;
    }

    .briefing-section li:last-child {
      margin-bottom: 0;
    }

    .briefing-section .muted {
      color: var(--text-muted);
    }

    .briefing-section a {
      color: var(--accent);
      text-decoration: none;
    }

    .briefing-section a:hover {
      text-decoration: underline;
    }

    .briefing-section.prediction {
      padding: 14px;
      margin-block: 14px;
      border: 1px solid color-mix(in oklab, var(--accent) 42%, var(--border));
      border-radius: var(--radius-lg, 8px);
      background: color-mix(in oklab, var(--accent) 10%, var(--surface-1));
    }

    .briefing-section.prediction h3 {
      color: var(--accent);
    }

    .briefing-footer {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      padding: 10px 16px;
      border-top: 1px solid var(--border);
      color: var(--text-muted);
      font-size: var(--ui-text-12, 12px);
    }
  `,
})
export class DailyBriefingPanelComponent implements OnInit {
  protected readonly briefing = inject(DailyBriefingService);
  protected readonly i18n = inject(I18nService);
  readonly closed = output<void>();

  protected readonly fetchedAtLabel = computed(() => {
    const fetchedAt = this.briefing.fetchedAt();
    return fetchedAt ? this.i18n.formatDateTime(fetchedAt) : '—';
  });

  ngOnInit(): void {
    void this.briefing.openIssue();
  }

  @HostListener('document:keydown.escape')
  protected closeOnEscape(): void {
    this.closed.emit();
  }

  protected chooseDate(event: Event): void {
    const date = (event.target as HTMLSelectElement).value;
    if (date && date !== this.briefing.issue()?.date) void this.briefing.openIssue(date);
  }

  protected retry(): void {
    void this.briefing.openIssue();
  }
}
