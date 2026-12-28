import { Component, computed, inject, input, OnDestroy, signal } from '@angular/core';

import '../core/i18n/session-resume.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import type { HandoffProgress } from '../core/models/handoff-progress';

@Component({
  selector: 'app-handoff-progress',
  template: `
    <div class="line" [attr.data-stage]="progress().stage">
      <span class="stage-label" role="status" [title]="label()">{{ label() }}</span>
      <span class="elapsed" aria-hidden="true">{{ elapsed() }}</span>
    </div>
    <div class="track" aria-hidden="true"></div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 7px;
      min-width: 0;
      color: var(--text);
      font: 500 var(--ui-text-12)/1.45 var(--font-ui);
    }

    .line {
      display: flex;
      min-width: 0;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .stage-label { overflow-wrap: anywhere; }

    .elapsed {
      flex: none;
      color: var(--text-muted);
      font: 500 var(--ui-text-11)/1 var(--mono);
      font-variant-numeric: tabular-nums;
    }

    .track {
      overflow: hidden;
      height: 3px;
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-radius: 99px;
    }

    .track::before {
      content: '';
      display: block;
      width: 40%;
      height: 100%;
      border-radius: inherit;
      background: var(--accent);
      animation: handoff-sweep 1.35s ease-in-out infinite alternate;
    }

    @keyframes handoff-sweep { to { transform: translateX(150%); } }

    :host(.compact) {
      gap: 2px;
      color: var(--accent);
      font-size: var(--ui-text-11);
      line-height: 1.2;
    }

    :host(.compact) .stage-label {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    :host(.compact) .track { height: 2px; }

    @media (prefers-reduced-motion: reduce) {
      .track::before { width: 100%; animation: none; }
    }
  `,
})
export class HandoffProgressComponent implements OnDestroy {
  readonly progress = input.required<HandoffProgress>();
  private readonly i18n = inject(I18nService);
  private readonly now = signal(Date.now());
  private readonly timer = window.setInterval(() => this.now.set(Date.now()), 1000);

  protected readonly label = computed(() => {
    const { stage, target } = this.progress();
    return this.i18n.t('handoffProgress.' + stage, { agent: target ?? '' });
  });

  protected readonly elapsed = computed(() => {
    const seconds = Math.max(0, Math.floor((this.now() - this.progress().startedAt) / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  });

  ngOnDestroy(): void {
    window.clearInterval(this.timer);
  }
}
