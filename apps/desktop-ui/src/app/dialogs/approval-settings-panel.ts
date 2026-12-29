import { Component, inject } from '@angular/core';

import '../core/i18n/approval.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import {
  APPROVAL_AGENT_ORDER,
  APPROVAL_LEVELS,
  agentApprovalOption,
  type ApprovalLevel,
} from '../core/models/approval.models';
import { AGENT_ICONS, AGENT_LABELS } from '../core/models/workspace.models';
import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-approval-settings-panel',
  imports: [IconComponent, TranslatePipe],
  template: `
    <section class="profile-editor approval-settings" aria-labelledby="approval-settings-title">
      <h3 id="approval-settings-title">{{ 'approval.globalTitle' | t }}</h3>
      <p class="field-hint">{{ 'approval.globalDescription' | t }}</p>

      <div class="approval-level-cards" role="radiogroup" [attr.aria-label]="'approval.globalTitle' | t">
        @for (level of levels; track level) {
          <button
            type="button"
            role="radio"
            class="approval-card"
            [attr.data-testid]="'global-approval-' + level"
            [attr.data-level]="level"
            [attr.aria-checked]="approvalSettings.defaultLevel() === level"
            [class.active]="approvalSettings.defaultLevel() === level"
            [disabled]="approvalSettings.saving()"
            (click)="selectDefault(level)"
          >
            <span class="approval-card-title">
              <app-icon [name]="approvalSettings.defaultLevel() === level ? 'check' : 'shield'" [size]="14" />
              <strong>{{ ('approval.level.' + level) | t }}</strong>
            </span>
            <small>{{ ('approval.summary.' + level) | t }}</small>
          </button>
        }
      </div>

      @if (approvalSettings.loadError()) {
        <p class="field-error" role="alert">
          {{ 'approval.globalLoadError' | t }}
          <button type="button" class="btn btn-xs" (click)="approvalSettings.syncFromHost()">{{ 'common.retry' | t }}</button>
        </p>
      }
      @if (approvalSettings.saveError()) {
        <p class="field-error" role="alert">{{ 'approval.globalSaveError' | t }}</p>
      }

      <div class="approval-matrix-section">
        <h4>{{ 'approval.matrixTitle' | t }}</h4>
        <p class="field-hint">{{ 'approval.matrixHint' | t }}</p>
        <div class="approval-matrix-wrap">
          <table class="approval-matrix">
            <thead>
              <tr>
                <th>{{ 'approval.agentColumn' | t }}</th>
                @for (level of levels; track level) {
                  <th [class.active-col]="approvalSettings.defaultLevel() === level">
                    {{ ('approval.short.' + level) | t }}
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (agent of agents; track agent) {
                <tr>
                  <th scope="row" class="agent-cell">
                    <span>
                      <app-icon [name]="agentIcons[agent]" [size]="14" />
                      {{ agentLabels[agent] }}
                    </span>
                  </th>
                  @for (level of levels; track level) {
                    @let opt = optionFor(agent, level);
                    @let claudeAuto = agent === 'claude' && level === 'auto';
                    <td [class.active-col]="approvalSettings.defaultLevel() === level"
                      [title]="claudeAuto ? (opt.detailKey | t) + ' ' + (customAuto.detailKey | t) : (opt.detailKey | t)">
                      <span class="compact-level" aria-hidden="true">{{ opt.shortLabelKey | t }}</span>
                      @if (claudeAuto) {
                        <div class="endpoint-modes">
                          <span>Anthropic</span><code>{{ opt.flagHint }}</code>
                          <span>{{ 'approval.otherEndpoint' | t }}</span><code>{{ customAuto.flagHint }}</code>
                        </div>
                      } @else {
                        <code>{{ opt.flagHint }}</code>
                      }
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      container-type: inline-size;
    }
    .approval-settings {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
    }
    .approval-level-cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
      gap: 8px;
    }
    .approval-card {
      display: grid;
      gap: 6px;
      align-content: start;
      padding: 10px 12px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-field);
      background: var(--surface-inset);
      color: var(--text);
      text-align: start;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;

      &:is(:hover, :focus-visible) {
        background: var(--surface-2);
      }
      &:focus-visible {
        outline: 1px solid var(--accent);
        outline-offset: -1px;
      }
      &.active {
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 11%, var(--surface-inset));
      }
      &.active[data-level='full'] {
        border-color: color-mix(in srgb, var(--color-warning) 60%, transparent);
        background: color-mix(in srgb, var(--color-warning) 10%, var(--surface-inset));
        .approval-card-title app-icon {
          color: var(--color-warning);
        }
      }
      small {
        color: var(--text-secondary);
        font-size: var(--ui-text-11);
        line-height: 1.45;
      }
    }
    .approval-card-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: var(--ui-text-12);
      app-icon {
        color: var(--accent);
        flex: none;
      }
    }
    .approval-matrix-section {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      margin-top: 4px;

      h4 {
        margin: 0;
        font-size: var(--ui-text-12);
        font-weight: 620;
        color: var(--text);
      }
    }
    .approval-matrix-wrap {
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: var(--radius-field);
      background: var(--surface-inset);
    }
    .compact-level { display: none; }
    .endpoint-modes {
      display: grid;
      gap: 2px;
      min-width: 0;
      line-height: 1.35;
      span {
        font-weight: 600;
        color: var(--text);
      }
      code + span { margin-top: 4px; }
    }
    .approval-matrix {
      width: 100%;
      border-collapse: collapse;
      font-size: var(--ui-text-11);

      th, td {
        padding: 7px 9px;
        border-bottom: 1px solid var(--border);
        text-align: start;
        vertical-align: middle;
      }
      tbody tr:last-child :is(th, td) {
        border-bottom: 0;
      }
      thead th {
        color: var(--text-secondary);
        font-weight: 600;
        white-space: nowrap;
        background: color-mix(in srgb, var(--surface-2) 55%, transparent);
      }
      .active-col {
        background: color-mix(in srgb, var(--accent) 7%, transparent);
      }
      .agent-cell {
        white-space: nowrap;
        font-weight: 580;
        color: var(--text);
        > span {
          display: flex;
          align-items: center;
          gap: 6px;
        }
      }
      code {
        font-family: var(--mono);
        font-size: 10px;
        color: var(--text-secondary);
        overflow-wrap: anywhere;
      }
    }

    @container (max-width: 620px) {
      .approval-settings { padding-inline: 10px; }
      .approval-matrix {
        display: block;
        thead {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
        }
        tbody, tr { display: block; }
        tr + tr { border-top: 1px solid var(--border-strong); }
        td {
          display: grid;
          grid-template-columns: minmax(0, 28%) minmax(0, 1fr);
          align-items: center;
          gap: 8px;
          border: 0;
        }
        .agent-cell {
          display: block;
          background: var(--surface-2);
          font-size: var(--ui-text-12);
        }
        .compact-level {
          display: block;
          color: var(--text-secondary);
          overflow-wrap: anywhere;
        }
        .active-col .compact-level {
          color: var(--accent);
          font-weight: 650;
        }
      }
    }
  `,
})
export class ApprovalSettingsPanelComponent {
  protected readonly approvalSettings = inject(ApprovalSettingsService);
  protected readonly levels = APPROVAL_LEVELS;
  protected readonly agents = APPROVAL_AGENT_ORDER;
  protected readonly agentIcons = AGENT_ICONS;
  protected readonly agentLabels = AGENT_LABELS;
  protected readonly customAuto = agentApprovalOption('claude', 'auto', true);

  protected optionFor(agent: (typeof APPROVAL_AGENT_ORDER)[number], level: ApprovalLevel) {
    return agentApprovalOption(agent, level);
  }

  protected async selectDefault(level: ApprovalLevel): Promise<void> {
    if (!this.approvalSettings.loadError() && level === this.approvalSettings.defaultLevel()) return;
    await this.approvalSettings.setDefaultLevel(level);
  }
}
