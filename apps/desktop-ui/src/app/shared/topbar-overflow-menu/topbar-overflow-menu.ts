import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';

import { registerDailyBriefingTranslations } from '../../core/i18n/daily-briefing.i18n';
import { registerFullscreenTranslations } from '../../core/i18n/fullscreen.i18n';
import { I18nService } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import {
  isPageFullscreen,
  pageFullscreenSupported,
  togglePageFullscreen,
  watchPageFullscreen,
} from '../../core/services/page-fullscreen';
import { runtimeMode } from '../../core/services/tauri-runtime';
import { AnchoredMenuDirective } from '../anchored-menu.directive';
import { FloatingWidgetToggleComponent } from '../floating-widget-toggle';
import { IconComponent } from '../icon/icon';
import { LanguageSelectorComponent } from '../language-selector/language-selector';
import { RemoteAccessButtonComponent } from '../remote-access-button';
import { RemoteHostsButtonComponent } from '../remote-hosts-button';
import { ThirdPartyNotificationsToggleComponent } from '../third-party-notifications-toggle';

registerDailyBriefingTranslations();
registerFullscreenTranslations();

@Component({
  selector: 'app-topbar-overflow-menu',
  imports: [
    AnchoredMenuDirective,
    FloatingWidgetToggleComponent,
    IconComponent,
    LanguageSelectorComponent,
    RemoteAccessButtonComponent,
    RemoteHostsButtonComponent,
    ThirdPartyNotificationsToggleComponent,
    TranslatePipe,
  ],
  template: `
    <div class="overflow-anchor" (focusout)="closeOnFocusOut($event)">
      <button
        #trigger
        type="button"
        class="overflow-trigger"
        data-testid="overflow-menu"
        [class.active]="open()"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="open() ? 'app-tools-panel' : null"
        aria-haspopup="dialog"
        [class.update-available]="appUpdateAvailable()"
        [title]="(appUpdateAvailable() ? 'update.view' : 'workspace.moreTools') | t"
        [attr.aria-label]="(appUpdateAvailable() ? 'update.menuAvailable' : 'workspace.moreTools') | t"
        (click)="open.set(!open())"
      >
        <app-icon name="more" [size]="16" />
      </button>

      @if (open()) {
        <div
          id="app-tools-panel"
          class="overflow-menu"
          role="dialog"
          [attr.aria-label]="'workspace.moreTools' | t"
          data-tauri-drag-region="false"
          [appAnchoredMenu]="trigger"
          (dismissed)="open.set(false)"
        >
          <button type="button" data-testid="settings-open" (click)="close(trigger); settingsOpened.emit()">
            <app-icon name="settings" [size]="15" />
            {{ 'workspace.settings' | t }}
          </button>
          @if (phoneLayout()) {
            <button type="button" data-testid="daily-briefing-open" (click)="close(trigger); dailyBriefingOpened.emit()">
              <app-icon name="newspaper" [size]="15" />
              {{ 'dailyBriefing.open' | t }}
            </button>
          }
          @if (appUpdateAvailable()) {
            <button type="button" class="app-update-link" data-testid="app-update-open" (click)="close(trigger); appUpdateOpened.emit()">
              <app-icon name="download" [size]="15" />
              {{ 'update.view' | t }}
            </button>
          }
          @if (previewMode) {
            <a href="https://www.termexo.com/#demo-highlights" target="_blank" rel="noopener" (click)="close(trigger)">
              <app-icon name="external" [size]="15" />
              {{ 'preview.tours' | t }}
            </a>
          }
          @if (localApp) {
            <app-remote-hosts-button (opened)="close(trigger); remoteHostsOpened.emit()" />
          }
          <app-remote-access-button (opened)="close(trigger); remoteAccessOpened.emit()" />
          <app-floating-widget-toggle (failed)="operationFailed.emit($event)" />
          <app-third-party-notifications-toggle (failed)="operationFailed.emit($event)" />
          @if (!previewMode) {
            <button type="button" data-testid="email-notifications-open" (click)="close(trigger); emailNotificationsOpened.emit()">
              <app-icon name="mail" [size]="15" />
              {{ 'email.tab' | t }}
            </button>
          }
          <div class="language-row">
            <span>{{ 'language.label' | t }}</span>
            <app-language-selector />
          </div>

          <div class="view-actions">
            @if (upgradeCount() > 0) {
              <button type="button" data-testid="model-updates-open" (click)="close(trigger); modelUpdatesOpened.emit()">
                <app-icon name="refresh" [size]="15" />
                {{ 'settings.newModels' | t: { count: upgradeCount() } }}
              </button>
            }
            @if (showInspector()) {
              <button type="button" (click)="close(trigger); inspectorToggled.emit()">
                <app-icon [name]="inspectorOpen() ? 'panel-close' : 'panel-right-open'" [size]="15" />
                {{ (inspectorOpen() ? 'inspector.collapse' : 'inspector.expand') | t }}
              </button>
            }
            @if (phoneLayout() && fullscreenAvailable) {
              <button type="button" data-testid="fullscreen-toggle" (click)="close(trigger); toggleFullscreen()">
                <app-icon [name]="fullscreen() ? 'minimize' : 'maximize'" [size]="15" />
                {{ (fullscreen() ? 'fullscreen.exit' : 'fullscreen.enter') | t }}
              </button>
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
    }

    .overflow-trigger {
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

    .overflow-trigger:is(:hover, :focus-visible) {
      border-color: color-mix(in oklab, var(--border-strong) 72%, transparent);
      color: var(--text);
      background: color-mix(in oklab, var(--surface-raised) 90%, transparent);
    }

    .overflow-trigger.active {
      border-color: color-mix(in oklab, var(--accent) 36%, var(--border-strong));
      color: var(--text);
      background: color-mix(in oklab, var(--accent) 14%, var(--surface-raised));
    }

    .overflow-menu {
      position: fixed;
      inset: auto;
      z-index: var(--z-popover);
      display: flex;
      width: 244px;
      flex-direction: column;
      gap: 2px;
      padding: 6px;
      margin: 0;
      overflow: auto;
      border: 1px solid color-mix(in oklab, var(--border-strong) 84%, transparent);
      border-radius: 11px;
      color: var(--text-secondary);
      background: color-mix(in oklab, var(--surface-raised) 95%, var(--surface-1));
      box-shadow:
        0 18px 42px rgb(0 0 0 / 48%),
        inset 0 1px 0 color-mix(in srgb, white 7%, transparent);
      backdrop-filter: blur(16px);
    }

    .overflow-trigger.update-available {
      position: relative;
    }

    .overflow-trigger.update-available::after {
      position: absolute;
      inset-block-start: 4px;
      inset-inline-end: 4px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--accent);
      content: '';
    }

    .overflow-menu button.app-update-link {
      color: var(--accent);
    }

    .overflow-menu button,
    .overflow-menu a,
    .language-row {
      display: flex;
      width: 100%;
      min-height: 36px;
      align-items: center;
      gap: 8px;
      padding: 0 8px;
      border-radius: var(--radius-field);
      font-size: var(--ui-text-12);
      text-align: start;
    }

    .overflow-menu :is(button, a):is(:hover, :focus-visible) {
      color: var(--text);
      background: var(--surface-2);
    }

    .language-row {
      justify-content: space-between;
    }

    .view-actions:not(:empty) {
      padding-top: 4px;
      border-top: 1px solid var(--border);
    }
  `,
})
export class TopbarOverflowMenuComponent {
  /** The inspector belongs to the terminal view; the other two fill the window on their own. */
  readonly showInspector = input(false);
  readonly inspectorOpen = input(false);
  readonly phoneLayout = input(false);
  readonly upgradeCount = input(0);
  readonly appUpdateAvailable = input(false);
  readonly dailyBriefingOpened = output<void>();
  readonly appUpdateOpened = output<void>();
  readonly inspectorToggled = output<void>();
  readonly settingsOpened = output<void>();
  readonly remoteAccessOpened = output<void>();
  readonly remoteHostsOpened = output<void>();
  readonly emailNotificationsOpened = output<void>();
  readonly modelUpdatesOpened = output<void>();
  readonly operationFailed = output<string>();

  private readonly i18n = inject(I18nService);
  protected readonly open = signal(false);
  protected readonly localApp = runtimeMode() !== 'remote';
  protected readonly previewMode = runtimeMode() === 'preview';
  /**
   * A phone browser loses a strip of its height to the address bar and toolbar, which the terminal
   * needs. The desktop app is already a window of its own, and Safari on iPhone cannot take a page
   * full screen, so neither is offered the switch.
   */
  protected readonly fullscreenAvailable = runtimeMode() !== 'desktop' && pageFullscreenSupported();
  protected readonly fullscreen = signal(isPageFullscreen());

  constructor() {
    // Also catches leaving full screen by the system back gesture, which never passes through here.
    inject(DestroyRef).onDestroy(
      watchPageFullscreen(() => this.fullscreen.set(isPageFullscreen())),
    );
  }

  protected async toggleFullscreen(): Promise<void> {
    try {
      await togglePageFullscreen();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.operationFailed.emit(this.i18n.t('fullscreen.failed', { error: reason }));
    }
  }

  protected close(trigger: HTMLButtonElement): void {
    trigger.focus({ preventScroll: true });
    this.open.set(false);
  }

  protected closeOnFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && !(event.currentTarget as HTMLElement).contains(next)) {
      this.open.set(false);
    }
  }
}
