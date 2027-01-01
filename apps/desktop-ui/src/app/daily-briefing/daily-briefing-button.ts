import { Component, inject, output } from '@angular/core';

import { registerDailyBriefingTranslations } from '../core/i18n/daily-briefing.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { IconComponent } from '../shared/icon/icon';
import { DailyBriefingService } from './daily-briefing.service';

registerDailyBriefingTranslations();

/**
 * Topbar entry for the daily briefing, beside the overflow menu.
 *
 * The dot mirrors the overflow menu's update dot: a newer issue than the last one read is
 * waiting on the website. Injecting the service here is what starts the once-per-launch
 * archive check behind that dot.
 */
@Component({
  selector: 'app-daily-briefing-button',
  imports: [IconComponent, TranslatePipe],
  template: `
    <button
      type="button"
      class="briefing-trigger"
      data-testid="daily-briefing-open"
      aria-haspopup="dialog"
      [class.unread]="briefing.unread()"
      [title]="(briefing.unread() ? 'dailyBriefing.openUnread' : 'dailyBriefing.open') | t"
      [attr.aria-label]="
        (briefing.unread() ? 'dailyBriefing.openUnread' : 'dailyBriefing.open') | t
      "
      (click)="opened.emit()"
    >
      <app-icon name="newspaper" [size]="16" />
    </button>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
    }

    .briefing-trigger {
      position: relative;
      display: grid;
      width: var(--overflow-trigger-size, 26px);
      height: var(--overflow-trigger-size, 26px);
      place-items: center;
      border: 1px solid transparent;
      border-radius: 6px;
      color: var(--text-muted);
      background: transparent;
      transition:
        color 140ms ease,
        background-color 140ms ease,
        border-color 140ms ease;
    }

    .briefing-trigger:is(:hover, :focus-visible) {
      border-color: color-mix(in oklab, var(--border-strong) 72%, transparent);
      color: var(--text);
      background: color-mix(in oklab, var(--surface-raised) 90%, transparent);
    }

    .briefing-trigger.unread::after {
      position: absolute;
      inset-block-start: 4px;
      inset-inline-end: 4px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--accent);
      content: '';
    }
  `,
})
export class DailyBriefingButtonComponent {
  protected readonly briefing = inject(DailyBriefingService);
  readonly opened = output<void>();
}
