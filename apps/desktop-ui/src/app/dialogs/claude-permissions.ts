import { Component, ElementRef, inject, input, output } from '@angular/core';

import type { ClaudePermissionMode } from '../core/models/workspace.models';
import { TranslatePipe } from '../core/i18n/translate.pipe';

/** Only the dialog can enter review or confirm a bypass. Neither is a saved preference. */
export type ClaudePermissionChoice = 'default' | 'auto' | ClaudePermissionMode | 'review' | 'skip';

export function savedClaudeChoice(choice?: ClaudePermissionChoice): ClaudePermissionChoice {
  return choice === 'auto' || choice === 'acceptEdits' || choice === 'dontAsk' ? choice : 'default';
}

export function claudeLaunchPermissions(choice: ClaudePermissionChoice) {
  return {
    autoConfirm: choice === 'auto' || undefined,
    ...((choice === 'acceptEdits' || choice === 'dontAsk') && { claudePermissionMode: choice }),
    ...(choice === 'skip' && { skipPermissions: true }),
  };
}

@Component({
  selector: 'app-claude-permissions',
  imports: [TranslatePipe],
  template: `
    <label>
      <span>{{ 'launch.permissions' | t }}</span>
      <select
        data-testid="claude-permission-mode"
        [disabled]="busy()"
        [value]="choice() === 'skip' ? 'review' : choice()"
        (change)="choose($event)"
      >
        <option value="default">{{ 'launch.permissionDefault' | t }}</option>
        <option value="auto">{{ 'launch.claudeAuto' | t }}</option>
        <option value="acceptEdits">{{ 'launch.claudeEdits' | t }}</option>
        <option value="dontAsk">{{ 'launch.claudeDontAsk' | t }}</option>
        <option value="review">{{ 'launch.permissionSkip' | t }}</option>
      </select>
    </label>
    @if (choice() === 'auto' || choice() === 'default') {
      <small role="status">
        @if (choice() === 'default') { {{ 'launch.claudeDefaultHelp' | t }} }
        @if (customEndpoint()) { {{ 'launch.claudeGatewayHelp' | t }} }
        @else if (choice() === 'auto') { {{ 'launch.claudeAutoHelp' | t }} }
      </small>
    } @else if (choice() === 'acceptEdits') {
      <small role="status">{{ 'launch.claudeEditsHelp' | t }}</small>
    } @else if (choice() === 'dontAsk') {
      <small role="status">{{ 'launch.claudeDontAskHelp' | t }}</small>
    } @else if (choice() === 'review' || choice() === 'skip') {
      <div class="warning" role="alert">
        <small>{{ 'launch.skipWarning' | t }}</small>
        <label>
          <input
            #ack
            type="checkbox"
            data-testid="claude-skip-ack"
            [disabled]="busy()"
            [checked]="choice() === 'skip'"
            (change)="changed.emit(ack.checked ? 'skip' : 'review')"
          />
          {{ 'launch.skipAcknowledge' | t }}
        </label>
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-column: 1 / -1;
      min-width: 0;
      gap: 6px;
    }
    label {
      display: flex;
      gap: 8px;
      align-items: center;
      color: var(--text-secondary);
      font-size: var(--ui-text-11);
      font-weight: 600;
      flex-wrap: wrap;
    }
    select {
      flex: 1 1 190px;
      min-width: 0;
      height: 32px;
      padding: 0 8px;
      color: var(--text);
      background: var(--surface-inset);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-field);
      font-size: var(--ui-text-12);
    }
    small {
      font-size: var(--ui-text-11);
      line-height: 1.5;
      color: var(--text-secondary);
    }
    .warning {
      display: grid;
      gap: 6px;
      border-radius: var(--radius-field);
      padding: 8px 10px;
      border: 1px solid color-mix(in oklab, var(--color-error) 40%, transparent);
      background: color-mix(in oklab, var(--color-error) 7%, transparent);
    }
    .warning label {
      flex-wrap: nowrap;
      cursor: pointer;
      color: var(--text);
    }
    input {
      accent-color: var(--color-error);
      flex: none;
    }
  `,
})
export class ClaudePermissionsComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly choice = input.required<ClaudePermissionChoice>();
  readonly busy = input(false);
  readonly customEndpoint = input(false);
  readonly changed = output<ClaudePermissionChoice>();

  protected choose(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value !== 'default' && value !== 'auto' && value !== 'acceptEdits' &&
        value !== 'dontAsk' && value !== 'review') return;
    this.changed.emit(value);
    // On a phone the new warning can otherwise sit below the sticky launch footer.
    if (value !== 'default') {
      requestAnimationFrame(() => this.host.nativeElement.scrollIntoView?.({ block: 'nearest' }));
    }
  }
}
