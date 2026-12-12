import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { TerminalToolbarComponent } from './terminal-toolbar';

describe('batch model switching from terminal tools', () => {
  it.each([false, true])('opens once and restores focus with compact mode %s', (compact) => {
    const fixture = TestBed.createComponent(TerminalToolbarComponent);
    const inputs = {
      visibleCount: 1,
      visibleLimit: 4,
      terminalCount: 2,
      layout: 'single',
      gridColumns: 2,
      gridRows: 2,
      fontSize: 14,
      compact,
    };
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();

    const requested = vi.fn();
    fixture.componentInstance.batchModelSwitchRequested.subscribe(requested);
    const root: HTMLElement = fixture.nativeElement;
    const trigger = root.querySelector<HTMLButtonElement>('[data-testid="terminal-tools-toggle"]')!;
    trigger.click();
    fixture.detectChanges();

    const action = root.querySelector<HTMLButtonElement>(
      '[data-testid="terminal-batch-model-switch"]',
    )!;
    expect(action.disabled).toBe(true);
    action.click();
    expect(requested).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    fixture.componentRef.setInput('canBatchSwitchModels', true);
    fixture.detectChanges();
    expect(action.disabled).toBe(false);
    action.focus();
    action.click();
    fixture.detectChanges();

    expect(requested).toHaveBeenCalledTimes(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
});
