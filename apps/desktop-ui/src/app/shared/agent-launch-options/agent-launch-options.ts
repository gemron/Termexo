import { Component, computed, inject, input, output } from '@angular/core';

import { I18nService } from '../../core/i18n/i18n.service';
import { AgentInstallation, ManagedAgentType } from '../../core/models/agent.models';
import { AGENT_ICONS, AGENT_LABELS, AgentType } from '../../core/models/workspace.models';
import { agentReadiness, AgentService } from '../../core/services/agent.service';
import { hasBackend } from '../../core/services/tauri-runtime';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import { IconComponent } from '../icon/icon';

/**
 * `menu` sits inside the tab strip's dropdown; `panel` stands on its own in the empty workspace
 * and therefore brings its own frame.
 */
export type AgentLaunchOptionsVariant = 'menu' | 'panel';

interface AgentLaunchOption {
  readonly type: AgentType;
  readonly title: string;
  readonly hint: string;
  readonly icon: string;
  readonly iconSize: number;
  readonly tone: string;
  readonly status?: string;
}

interface AgentLaunchGroup {
  readonly kind: 'agents' | 'terminal';
  readonly title: string;
  readonly options: AgentLaunchOption[];
}

@Component({
  selector: 'app-agent-launch-options',
  imports: [IconComponent, TranslatePipe],
  template: `
    <div
      class="launch-options"
      [class.compact]="compact()"
      [class.has-preview]="includePreview()"
      [attr.data-variant]="variant()"
    >
      @for (group of groups(); track group.kind) {
        <p class="menu-group">{{ group.title }}</p>
        @for (option of group.options; track option.type) {
          <button
            type="button"
            [attr.role]="variant() === 'menu' ? 'menuitem' : null"
            [attr.data-agent]="option.type"
            [attr.data-status]="option.status ?? null"
            [title]="option.hint ? option.title + ' · ' + option.hint : option.title"
            (click)="optionSelected.emit(option.type)"
          >
            <span class="brand-badge" [attr.data-brand]="option.type" [attr.data-tone]="option.tone"
              ><app-icon [name]="option.icon" [size]="option.iconSize" [colored]="option.type !== 'shell'"
            /></span>
            <div class="option-copy">
              <strong>{{ option.title }}</strong>
              @if (option.hint) {
                <small>{{ option.hint }}</small>
              }
            </div>
          </button>
          @if (option.type === 'shell') {
            <button
              type="button"
              [attr.role]="variant() === 'menu' ? 'menuitem' : null"
              data-action="shell-directory"
              [attr.aria-label]="'terminal.shellElsewhere' | t"
              [title]="'terminal.shellElsewhere' | t"
              (click)="shellDirectoryRequested.emit()"
            >
              <app-icon name="tree-folder-open" [size]="16" />
            </button>
          }
        }
        @if (group.kind === 'terminal' && includePreview()) {
          <button
            type="button"
            [attr.role]="variant() === 'menu' ? 'menuitem' : null"
            data-action="preview"
            [title]="('terminal.openPreview' | t) + ' · ' + ('terminal.previewHint' | t)"
            (click)="previewRequested.emit()"
          >
            <span class="brand-badge" data-brand="preview" data-tone="slate"
              ><app-icon name="folder" [size]="18"
            /></span>
            <div class="option-copy">
              <strong>{{ 'terminal.openPreview' | t }}</strong
              ><small>{{ 'terminal.previewHint' | t }}</small>
            </div>
          </button>
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    .launch-options {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 36px minmax(0, 1fr) 36px;
      gap: 6px;
    }

    .launch-options[data-variant='panel'] {
      width: 440px;
      max-width: calc(100vw - 24px);
      padding: 8px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-box);
      background: var(--surface-raised);
      text-align: left;
    }

    .menu-group {
      grid-column: 1 / -1;
      padding: 4px 6px 2px;
      margin: 0;
      color: var(--text-muted);
      font-size: var(--ui-text-10);
      font-weight: 650;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }

    button + .menu-group {
      padding-top: 10px;
      border-top: 1px solid var(--border);
      margin-top: 4px;
    }

    button {
      display: grid;
      width: 100%;
      min-width: 0;
      grid-template-columns: 38px minmax(0, 1fr);
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid color-mix(in oklab, var(--border) 72%, transparent);
      border-radius: 10px;
      color: var(--text-secondary);
      text-align: left;
      background: color-mix(in oklab, var(--surface-1) 82%, transparent);
      transition:
        background-color 140ms ease,
        border-color 140ms ease,
        color 140ms ease,
        transform 140ms ease;
    }

    button:hover,
    button:focus-visible {
      color: var(--text);
      border-color: color-mix(in srgb, var(--accent) 44%, var(--border-strong));
      background: color-mix(in srgb, var(--accent) 12%, var(--surface-2));
    }

    .launch-options > button[data-agent]:not([data-agent='shell']) {
      grid-column: span 2;
    }

    .launch-options > [data-agent='shell'] {
      grid-column: 1 / 2;
      grid-template-columns: 34px minmax(0, 1fr);
      padding: 7px 9px;
      gap: 9px;
    }

    .launch-options > [data-action='shell-directory'] {
      grid-column: 2 / 3;
      align-self: stretch;
      grid-template-columns: 1fr;
      justify-items: center;
      min-height: 44px;
      padding: 0;
      color: var(--text-secondary);
      border: 1px solid var(--border);
      background: color-mix(in oklab, var(--surface-1) 72%, transparent);
    }

    .launch-options > [data-action='preview'] {
      grid-column: 3 / 5;
      grid-template-columns: 34px minmax(0, 1fr);
      padding: 7px 9px;
      gap: 9px;
    }

    .launch-options:not(.has-preview) > [data-agent='shell'] {
      grid-column: 1 / 4;
    }

    .launch-options:not(.has-preview) > [data-action='shell-directory'] {
      grid-column: 4 / 5;
    }

    .brand-badge {
      display: grid;
      width: 38px;
      height: 38px;
      place-items: center;
      border-radius: 10px;
      border: 1px solid rgb(255 255 255 / 12%);
      box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 14%),
        0 2px 6px rgb(0 0 0 / 22%);
    }

    :is([data-agent='shell'], [data-action='preview']) .brand-badge {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      box-shadow: none;
    }

    /* Official brand tiles matching each AI coding agent's published visual identity. */
    .brand-badge[data-brand='claude'] {
      color: #ffffff;
      background: linear-gradient(180deg, #e28263 0%, #d97757 100%);
      border-color: rgb(255 255 255 / 20%);
    }

    .brand-badge[data-brand='codex'] {
      color: #ffffff;
      background: linear-gradient(180deg, #b1a7ff 0%, #7a9dff 50%, #3941ff 100%);
      border-color: rgb(255 255 255 / 24%);
    }

    .brand-badge[data-brand='opencode'] {
      color: #f1ecec;
      background: #201d1d;
      border-color: rgb(241 236 236 / 18%);
    }

    .brand-badge[data-brand='pi'] {
      color: #e6e8ff;
      background: linear-gradient(180deg, #272b47 0%, #171a2d 100%);
      border-color: rgb(139 141 200 / 38%);
    }

    .brand-badge[data-brand='grok'] {
      color: #ffffff;
      background: #0a0b0d;
      border-color: rgb(255 255 255 / 18%);
    }

    .brand-badge[data-brand='antigravity'] {
      color: #4285f4;
      background: #ffffff;
      border-color: rgb(15 23 42 / 14%);
      box-shadow: 0 2px 6px rgb(0 0 0 / 18%);
    }

    .brand-badge[data-brand='kimi'] {
      color: #ffffff;
      background: #0c0e12;
      border-color: rgb(255 255 255 / 18%);
    }

    .brand-badge[data-brand='amp'] {
      color: #f34e3f;
      background: #101210;
      border-color: rgb(243 78 63 / 34%);
    }

    .brand-badge[data-tone='slate'] {
      color: var(--text-secondary);
      background: var(--surface-2);
      border-color: var(--border);
    }

    .option-copy {
      min-width: 0;
    }

    strong,
    small {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    strong {
      color: var(--text);
      font-size: var(--ui-text-13);
      font-weight: 640;
      line-height: 1.25;
    }

    small {
      margin-top: 3px;
      color: var(--text-muted);
      font: var(--ui-text-11)/1.3 var(--sans);
    }

    button[data-status='ready'] small {
      color: color-mix(in srgb, var(--color-primary) 78%, var(--text-secondary));
    }

    button[data-status='error'] small,
    button[data-status='unhealthy'] small {
      color: var(--color-warning);
    }

    .compact {
      grid-template-columns: minmax(0, 1fr) 44px minmax(0, 1fr);
      gap: 6px;
    }

    .compact > button[data-agent]:not([data-agent='shell']) {
      grid-column: 1 / -1;
      min-height: 52px;
    }

    .compact > [data-agent='shell'] {
      grid-column: 1 / 2;
      min-height: 48px;
      gap: 8px;
      padding: 7px 8px;
    }

    .compact > [data-action='shell-directory'] {
      grid-column: 2 / 3;
      min-height: 48px;
    }

    .compact > [data-action='preview'] {
      grid-column: 3 / 4;
      min-height: 48px;
      gap: 8px;
      padding: 7px 8px;
    }

    .compact:not(.has-preview) > [data-agent='shell'] {
      grid-column: 1 / 3;
    }

    .compact:not(.has-preview) > [data-action='shell-directory'] {
      grid-column: 3 / 4;
    }
  `,
})
export class AgentLaunchOptionsComponent {
  private readonly agents = inject(AgentService);
  private readonly i18n = inject(I18nService);
  private readonly preview = !hasBackend();

  readonly variant = input<AgentLaunchOptionsVariant>('menu');
  readonly includePreview = input(false);
  readonly compact = input(false);
  readonly previewRequested = output<void>();
  readonly shellDirectoryRequested = output<void>();
  readonly optionSelected = output<AgentType>();

  protected readonly groups = computed<AgentLaunchGroup[]>(() => {
    const installations: Record<ManagedAgentType, AgentInstallation | null> = {
      claude: this.agents.installation(),
      codex: this.agents.codexInstallation(),
      opencode: this.agents.openCodeInstallation(),
      pi: this.agents.piInstallation(),
      grok: this.agents.grokInstallation(),
      antigravity: this.agents.antigravityInstallation(),
      kimi: this.agents.kimiInstallation(),
      amp: this.agents.ampInstallation(),
    };
    const tones: Record<ManagedAgentType, string> = {
      claude: 'brand',
      codex: 'brand',
      opencode: 'brand',
      pi: 'brand',
      grok: 'brand',
      antigravity: 'brand',
      kimi: 'brand',
      amp: 'brand',
    };
    const agents = (Object.keys(installations) as ManagedAgentType[])
      .map((type) => {
        const installation = installations[type];
        const detection = this.agents.detectionStates()[type];
        const status = agentReadiness(installation, detection);
        const hint = this.preview ? '' : this.i18n.t('launcher.' + status);
        return {
          type,
          title: AGENT_LABELS[type],
          icon: AGENT_ICONS[type],
          iconSize: type === 'amp' ? 28 : 23,
          tone: tones[type],
          status,
          ready: status === 'ready',
          hint:
            hint && status === 'ready' && installation?.version
              ? hint + ' · ' + installation.version
              : hint,
        };
      })
      .sort((a, b) => Number(b.ready) - Number(a.ready));

    const groups: AgentLaunchGroup[] = [
      {
        kind: 'agents',
        title: this.i18n.t(this.preview ? 'launcher.previewGroup' : 'terminal.groupAgent'),
        options: agents,
      },
      {
        kind: 'terminal',
        title: this.i18n.t('terminal.groupTerminal'),
        options: [
          {
            type: 'shell',
            title: this.i18n.t('terminal.plainShell'),
            hint: this.i18n.t('terminal.shellHint'),
            icon: AGENT_ICONS.shell,
            iconSize: 18,
            tone: 'slate',
          },
        ],
      },
    ];
    return this.compact() ? groups.reverse() : groups;
  });
}
