import { Component, inject, input, signal } from '@angular/core';

import { TranslatePipe } from '../core/i18n/translate.pipe';
import { WindowControlsService, type WindowCloseChoice } from '../core/services/window-controls.service';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';

@Component({
  selector: 'app-window-close-dialog',
  imports: [IconComponent, ModalFocusDirective, TranslatePipe],
  template: `
    <div class="close-backdrop">
      <section
        class="close-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="window-close-title"
        aria-describedby="window-close-subtitle"
        [attr.aria-busy]="windowControls.closePromptBusy()"
        appModal
        (dismissModal)="choose('cancel')"
      >
        <header>
          <span class="heading-icon" aria-hidden="true"><app-icon name="layout" [size]="22" /></span>
          <div>
            <h2 id="window-close-title">{{ 'windowClose.title' | t }}</h2>
            <p id="window-close-subtitle">{{ 'windowClose.subtitle' | t }}</p>
          </div>
        </header>
        <div class="actions">
          <button type="button" class="choice background" [disabled]="windowControls.closePromptBusy()" (click)="choose('background')">
            <app-icon name="minimize" [size]="18" aria-hidden="true" />
            <span>
              <strong>{{ 'windowClose.background' | t }}</strong>
              <small>{{ 'windowClose.backgroundHint' | t }}</small>
            </span>
            <app-icon name="arrow-right" [size]="16" aria-hidden="true" />
          </button>
          <button type="button" class="choice exit" [disabled]="saving() || windowControls.closePromptBusy()" (click)="choose('exit')">
            <app-icon name="x" [size]="18" aria-hidden="true" />
            <span>
              <strong>{{ 'windowClose.exit' | t }}</strong>
              <small>{{ 'windowClose.exitHint' | t }}</small>
              @if (hasUnsaved()) {
                <small class="draft-warning" role="status">{{ (saving() ? 'preview.saving' : 'preview.exitWarning') | t }}</small>
              }
            </span>
            <app-icon name="arrow-right" [size]="16" aria-hidden="true" />
          </button>
        </div>
        @if (windowControls.closePromptError()) {
          <p class="close-error" role="alert">{{ 'windowClose.error' | t }}</p>
        }
        <footer>
          <label class="remember">
            <input type="checkbox" [checked]="remember()" [disabled]="windowControls.closePromptBusy()" (change)="remember.set($any($event.target).checked)" />
            <span>
              <strong>{{ 'windowClose.remember' | t }}</strong>
              <small>{{ 'windowClose.rememberHint' | t }}</small>
            </span>
          </label>
          <button type="button" class="btn btn-ghost btn-sm" autofocus [disabled]="windowControls.closePromptBusy()" (click)="choose('cancel')">
            {{ 'common.cancel' | t }}
          </button>
        </footer>
      </section>
    </div>
  `,
  styleUrl: './window-close-dialog.scss',
})
export class WindowCloseDialogComponent {
  readonly hasUnsaved = input(false);
  readonly saving = input(false);
  protected readonly windowControls = inject(WindowControlsService);
  protected readonly remember = signal(false);

  protected choose(choice: WindowCloseChoice): void {
    void this.windowControls.resolveClosePrompt(choice, this.remember());
  }
}
