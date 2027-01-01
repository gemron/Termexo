import '../core/i18n/mobile-attention.i18n';
import { Component, inject, signal } from '@angular/core';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { MAX_REFRESH_SECONDS, WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-workbench-preferences-panel',
  imports: [TranslatePipe, IconComponent],
  template: `
    @let prefs = preferences.settings();
    <section class="settings-list">
      <label>
        <span>{{ 'mobile.start' | t }}</span>
        <select class="select select-sm" data-testid="phone-home" [value]="prefs.phoneHome"
          (change)="preferences.update({phoneHome:$any($event.target).value})">
          <option value="attention">{{ 'mobile.title' | t }}</option>
          <option value="terminal">{{ 'mobile.terminal' | t }}</option>
        </select>
      </label>
    </section>
    <section aria-labelledby="preview-settings-title">
      <h3 id="preview-settings-title"><app-icon name="file-text" [size]="16" />{{ 'workPrefs.files' | t }}</h3>
      <p>{{ 'workPrefs.explain' | t }}</p>
      <div class="settings-list">
        <label>
          <span>{{ 'workPrefs.focus' | t }}</span>
          <input type="checkbox" role="switch" class="refresh-switch" [checked]="prefs.refreshOnFocus"
            data-testid="refresh-focus" (change)="preferences.update({ refreshOnFocus: $any($event.target).checked })" />
        </label>
        <label>
          <span>{{ 'workPrefs.workspace' | t }}</span>
          <input type="checkbox" role="switch" class="refresh-switch" [checked]="prefs.refreshOnWorkspace"
            data-testid="refresh-workspace" (change)="preferences.update({ refreshOnWorkspace: $any($event.target).checked })" />
        </label>
        <label>
          <span>{{ 'workPrefs.interval' | t }}<small id="interval-hint">{{ 'workPrefs.zero' | t }}</small></span>
          <span class="interval">
            <input #seconds class="input input-sm" type="number" min="0" step="1" [max]="maximum" required
              data-testid="refresh-seconds" [value]="prefs.refreshSeconds" aria-describedby="interval-hint"
              [attr.aria-label]="'workPrefs.interval' | t" [attr.aria-invalid]="invalid()"
              (change)="setIntervalValue(seconds)" (input)="invalid.set(false)"
              (keydown.enter)="seconds.blur()" />
            {{ 'workPrefs.seconds' | t }}
          </span>
        </label>
        @if (invalid()) { <p role="alert">{{ 'workPrefs.integer' | t: { max: maximum } }}</p> }
        <label>
          <span>{{ 'workPrefs.autoSave' | t }}<small id="auto-save-hint">{{ 'workPrefs.autoSaveHint' | t }}</small></span>
          <span class="interval">
            <input #delay class="input input-sm" type="number" min="0" step="1" [max]="maximum" required
              data-testid="auto-save-seconds" [value]="prefs.autoSaveSeconds" aria-describedby="auto-save-hint"
              [attr.aria-label]="'workPrefs.autoSave' | t" [attr.aria-invalid]="invalidSave()"
              (change)="setIntervalValue(delay, 'autoSaveSeconds')" (input)="invalidSave.set(false)"
              (keydown.enter)="delay.blur()" />
            {{ 'workPrefs.seconds' | t }}
          </span>
        </label>
        @if (invalidSave()) { <p role="alert">{{ 'workPrefs.integer' | t: { max: maximum } }}</p> }
      </div>
    </section>
    <section aria-labelledby="claude-renderer-title">
      <h3 id="claude-renderer-title"><app-icon name="brand-claude" [size]="16" />Claude Code</h3>
      <p>{{ 'workPrefs.rendererHelp' | t }}</p>
      <div class="settings-list">
        <label>
          {{ 'workPrefs.renderer' | t }}
          <select class="select select-sm" [value]="prefs.claudeRenderer" data-testid="claude-renderer"
            (change)="preferences.update({ claudeRenderer: $any($event.target).value })">
            <option value="default">{{ 'workPrefs.default' | t }}</option>
            <option value="fullscreen">{{ 'workPrefs.fullscreen' | t }}</option>
            <option value="classic">{{ 'workPrefs.classic' | t }}</option>
          </select>
        </label>
      </div>
    </section>
    @if (preferences.storageFailed()) { <p role="alert">{{ 'workPrefs.storage' | t }}</p> }
  `,
  styles: `
    :host { display: grid; gap: 24px; grid-template-columns: minmax(0,1fr); color: var(--text); }
    h3, p { margin: 0; }
    h3 { display: flex; gap: 8px; align-items: center; font-size: var(--ui-text-15); }
    app-icon { color: var(--accent); }
    p, small { display: block; margin-top: 5px; font-size: var(--ui-text-12); line-height: 1.6; color: var(--text-secondary); }
    .settings-list { margin-top: 12px; background: var(--surface-inset); border: 1px solid var(--border);
      border-radius: var(--radius-field); }
    label { display: flex; align-items: center; justify-content: space-between; gap: 8px 14px;
      flex-wrap: wrap; padding: 13px 14px; font-size: var(--ui-text-13); cursor: pointer; }
    label + label { border-top: 1px solid var(--border); }
    label:has(.refresh-switch) { flex-wrap: nowrap; }
    .refresh-switch {
      appearance: none; display: flex; align-items: center; width: 36px; height: 20px;
      border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface-2);
      flex: none; cursor: pointer; padding: 2px; margin: 0; color: var(--text-secondary);
    }
    .refresh-switch::before {
      content: ''; width: 14px; height: 14px; border-radius: 50%; background: currentColor;
      transition: transform 120ms ease;
    }
    .refresh-switch:checked { background: var(--accent); border-color: transparent; color: var(--surface-inset); }
    .refresh-switch:checked::before { transform: translateX(16px); }
    .refresh-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    @media (prefers-reduced-motion: reduce) { .refresh-switch::before { transition: none; } }
    @media (forced-colors: active) { .refresh-switch { appearance: auto; } }
    [role=alert] { margin: 0 14px 10px; color: var(--color-warning); }
    .interval { display: flex; align-items: center; gap: 8px; }
    .input { width: 98px; }
    .select { width: auto; min-width: min(185px, 100%); max-width: 100%; padding-inline-end: 32px; }
  `,
})
export class WorkbenchPreferencesPanelComponent {
  protected readonly preferences = inject(WorkbenchPreferencesService);
  protected readonly maximum = MAX_REFRESH_SECONDS;
  protected readonly invalid = signal(false);
  protected readonly invalidSave = signal(false);

  protected setIntervalValue(input: HTMLInputElement, key: 'refreshSeconds' | 'autoSaveSeconds' = 'refreshSeconds'): void {
    const invalid = key === 'refreshSeconds' ? this.invalid : this.invalidSave;
    invalid.set(!input.validity.valid);
    if (invalid()) {
      input.value = String(this.preferences.settings()[key]);
      return;
    }
    this.preferences.update({ [key]: input.valueAsNumber });
  }
}
