import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../core/i18n/i18n.service';
import { FloatingWidgetApp } from './floating-widget-app';

describe('FloatingWidgetApp docking and display modes', () => {
  let fixture: ComponentFixture<FloatingWidgetApp>;
  let root: HTMLElement;

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    window.history.replaceState({}, '', '/?window=floating-widget');

    await TestBed.configureTestingModule({
      imports: [FloatingWidgetApp],
    }).compileComponents();

    TestBed.inject(I18nService).setPreference('zh-CN');
    fixture = TestBed.createComponent(FloatingWidgetApp);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('shrinks to a docked edge pill from the compact pod and restores on click', () => {
    expect(root.querySelector('.compact-pod')).toBeTruthy();
    expect(root.querySelector('[data-testid="floating-docked-pill"]')).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-testid="floating-dock"]')!.click();
    fixture.detectChanges();

    const pill = root.querySelector<HTMLElement>('[data-testid="floating-docked-pill"]')!;
    expect(pill).toBeTruthy();
    expect(pill.getAttribute('data-edge')).toBe('right');
    expect(root.querySelector('.hud-viewport')?.classList.contains('is-docked')).toBe(true);

    // Click without dragging restores back to the compact pod.
    pill.dispatchEvent(new PointerEvent('pointerdown', { button: 0, isPrimary: true, clientX: 20, clientY: 40 }));
    window.dispatchEvent(new PointerEvent('pointerup', { button: 0, isPrimary: true, clientX: 20, clientY: 40 }));
    fixture.detectChanges();

    expect(root.querySelector('.compact-pod')).toBeTruthy();
    expect(root.querySelector('[data-testid="floating-docked-pill"]')).toBeNull();
  });

  it('expands straight from the docked edge pill to the flight deck and collapses back to docked', () => {
    root.querySelector<HTMLButtonElement>('[data-testid="floating-dock"]')!.click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="floating-dock-expand"]')!.click();
    fixture.detectChanges();

    expect(root.querySelector('app-floating-flight-deck')).toBeTruthy();

    // Collapsing returns to the mode we expanded from (docked pill).
    root.querySelector<HTMLButtonElement>('[data-testid="floating-collapse"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="floating-docked-pill"]')).toBeTruthy();
  });

  it('supports shrinking directly to the edge from the expanded flight deck', () => {
    root.querySelector<HTMLButtonElement>('[data-testid="floating-expand"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('app-floating-flight-deck')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('[data-testid="floating-dock-expanded"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="floating-docked-pill"]')).toBeTruthy();
  });
});
