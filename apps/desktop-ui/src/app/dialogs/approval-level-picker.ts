import { Component, computed, input, output } from '@angular/core';

import '../core/i18n/approval.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  agentApprovalOption,
  agentApprovalOptions,
  isApprovalFor,
  type ApprovalLevel,
} from '../core/models/approval.models';
import type { AgentType } from '../core/models/workspace.models';

@Component({
  selector: 'app-approval-level-picker',
  imports: [TranslatePipe],
  template: `
    <label class="approval-field">
      <span>{{ 'approval.levelLabel' | t }}</span>
      <select
        class="select select-bordered select-sm"
        data-testid="approval-level-select"
        [disabled]="busy()"
        [value]="level()"
        (change)="onSelect($event)"
      >
        @for (option of options(); track option.level) {
          <option [value]="option.level" [selected]="option.level === level()">
            {{ option.labelKey | t }}
          </option>
        }
      </select>
    </label>
    <small class="approval-help" role="status" [attr.data-level]="level()">
      {{ activeOption().detailKey | t }}
      @if (activeOption().flagHint.startsWith('--')) {
        <code>{{ activeOption().flagHint }}</code>
      }
    </small>
  `,
  styles: `
    :host {
      display: grid;
      grid-column: 1 / -1;
      min-width: 0;
      gap: 6px;
    }
    .approval-field {
      display: flex;
      gap: 8px;
      align-items: center;
      color: var(--text-secondary);
      font-size: var(--ui-text-11);
      font-weight: 600;
      flex-wrap: wrap;
    }
    select {
      flex: 1 1 200px;
      min-width: 0;
      height: 32px;
      padding: 0 8px;
      color: var(--text);
      background: var(--surface-inset);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-field);
      font-size: var(--ui-text-12);
    }
    .approval-help {
      overflow-wrap: anywhere;
      font-size: var(--ui-text-11);
      line-height: 1.5;
      color: var(--text-secondary);
    }
    @media (max-width: 640px) {
      select {
        min-height: 44px;
      }
    }
    .approval-help[data-level='full'] {
      color: var(--color-warning);
    }
  `,
})
export class ApprovalLevelPickerComponent {
  readonly agent = input.required<AgentType>();
  readonly level = input.required<ApprovalLevel>();
  readonly customClaudeEndpoint = input(false);
  readonly busy = input(false);
  readonly changed = output<ApprovalLevel>();

  protected readonly options = computed(() =>
    agentApprovalOptions(this.agent(), this.customClaudeEndpoint()),
  );
  protected readonly activeOption = computed(() =>
    agentApprovalOption(this.agent(), this.level(), this.customClaudeEndpoint()),
  );

  protected onSelect(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (!isApprovalFor(this.agent(), value)) return;
    this.changed.emit(value);
  }
}
