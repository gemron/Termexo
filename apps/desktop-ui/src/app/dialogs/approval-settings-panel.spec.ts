import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { ApprovalSettingsService } from '../core/services/approval-settings.service';
import { ApprovalSettingsPanelComponent } from './approval-settings-panel';

describe('ApprovalSettingsPanelComponent', () => {
  beforeEach(() => {
    localStorage.removeItem('termexo.defaultApprovalLevel');
  });

  it('defaults to full auto, switches global default, and lists all 8 agents', async () => {
    await TestBed.configureTestingModule({
      imports: [ApprovalSettingsPanelComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(ApprovalSettingsPanelComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;

    const fullCard = root.querySelector<HTMLButtonElement>('[data-testid="global-approval-full"]')!;
    const autoCard = root.querySelector<HTMLButtonElement>('[data-testid="global-approval-auto"]')!;
    expect(fullCard.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelectorAll('.approval-matrix tbody tr')).toHaveLength(8);
    const flags = root.querySelectorAll('.endpoint-modes code');
    expect(Array.from(flags, flag => flag.textContent?.trim())).toEqual([
      '--permission-mode auto', '--permission-mode acceptEdits',
    ]);
    expect(root.querySelector('.endpoint-modes')?.textContent).toContain('GLM');
    const levels = root.querySelectorAll('.compact-level');
    expect(levels).toHaveLength(24);
    expect(new Set(Array.from(levels, label => label.textContent?.trim())).size).toBe(3);

    autoCard.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(TestBed.inject(ApprovalSettingsService).defaultLevel()).toBe('auto');
    expect(autoCard.getAttribute('aria-checked')).toBe('true');
    expect(fullCard.getAttribute('aria-checked')).toBe('false');
  });
});
