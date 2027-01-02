import { Component, computed, input, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import '../core/i18n/agent-tuning.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import type { AgentTuning, TuningOptions } from '../core/models/agent-tuning';
import { IconComponent } from './icon/icon';

@Component({
  selector: 'app-agent-tuning-fields',
  imports: [FormsModule, IconComponent, TranslatePipe],
  template: `
    @let opts = options();
    @if (opts.levels.length) {
      <label class="effort-field">
        <span>{{ (binary() ? 'tuning.thinking' : 'tuning.effort') | t }}</span>
        <select
          class="select select-bordered select-sm"
          [ngModel]="effort()"
          (ngModelChange)="effort.set($event)"
          [disabled]="disabled()"
        >
          <option value="">
            {{ 'tuning.auto' | t }}{{ opts.defaultEffort ? ' · ' + opts.defaultEffort : '' }}
          </option>
          @for (level of opts.levels; track level) {
            <option [value]="level">
              {{ level === 'on' || level === 'off' ? ('tuning.' + level | t) : level }}
            </option>
          }
        </select>
      </label>
    }
    @if (opts.fast) {
      <div class="fast-field" role="group" [attr.aria-label]="'tuning.speed' | t">
        <span
          >{{ 'tuning.speed' | t }}
          @if (opts.defaultFast !== undefined) {
            · {{ 'tuning.auto' | t }} {{ opts.defaultFast ? 'Fast' : ('tuning.standard' | t) }}
          }
        </span>
        <div class="speeds">
          @for (speed of speeds(); track speed.key) {
            <button
              type="button"
              [attr.aria-pressed]="speed.value === fast()"
              [attr.data-speed]="speed.key"
              [disabled]="disabled()"
              (click)="fast.set(speed.value)"
            >
              @if (speed.value === true) {
                <app-icon name="zap" [size]="12" />Fast
              } @else {
                {{ 'tuning.' + speed.key | t }}
              }
            </button>
          }
        </div>
      </div>
      @if (fast() === true || (fast() === undefined && opts.defaultFast)) {
        <small role="status">{{ 'tuning.hint' | t }}</small>
      }
    }
  `,
  styleUrl: './agent-tuning-fields.scss',
})
export class AgentTuningFieldsComponent {
  readonly options = input.required<TuningOptions>();
  readonly initial = input<AgentTuning>({});
  readonly disabled = input(false);
  readonly newThread = input(false);
  protected readonly binary = computed(() => this.options().levels.includes('on'));
  protected readonly speeds = computed(() => [
    { key: 'auto', value: undefined },
    ...(this.newThread() ? [] : [{ key: 'standard', value: false }]),
    { key: 'fast', value: true },
  ]);
  protected readonly effort = linkedSignal({
    source: () => ({ opts: this.options(), initial: this.initial() }),
    computation: ({ opts, initial }, prev): string => {
      const choice = prev && prev.source.initial === initial ? prev.value : initial.effort;
      return choice && opts.levels.includes(choice) ? choice : '';
    },
  });
  protected readonly fast = linkedSignal({
    source: () => ({ opts: this.options(), initial: this.initial() }),
    computation: ({ opts, initial }, prev): boolean | undefined => {
      const choice = prev && prev.source.initial === initial ? prev.value : initial.fastMode;
      return opts.fast ? choice : undefined;
    },
  });
  readonly value = computed<AgentTuning>(() => ({
    effort: this.effort() || undefined,
    fastMode: this.fast(),
  }));
}
