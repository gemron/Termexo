import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AppLanguage, I18nService } from '../core/i18n/i18n.service';
import { NewYearGreetingComponent } from './new-year-greeting';

describe('New Year greeting', () => {
  const mouse = { pointerType: 'mouse', buttons: 0 } as PointerEvent;

  function setup() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 22));
    const activeLanguage = signal<AppLanguage>('zh-CN');
    TestBed.configureTestingModule({
      providers: [{ provide: I18nService, useValue: { activeLanguage } }],
    });
    const fixture = TestBed.createComponent(NewYearGreetingComponent);
    fixture.detectChanges();
    return { fixture, greeting: fixture.componentInstance, activeLanguage };
  }

  afterEach(() => { vi.useRealTimers(); });

  it('ignores a pass over the logo, pointer drags and touch hover', () => {
    const { greeting } = setup();
    greeting.hover(mouse);
    vi.advanceTimersByTime(100);
    greeting.leave(mouse);
    vi.advanceTimersByTime(400);
    expect(greeting.visible()).toBe(false);
    greeting.hover({ ...mouse, buttons: 1 });
    vi.advanceTimersByTime(400);
    expect(greeting.visible()).toBe(false);
    greeting.hover({ ...mouse, pointerType: 'touch' });
    vi.advanceTimersByTime(400);
    expect(greeting.visible()).toBe(false);
  });

  it('plays once, removes the artwork, and lets the next hover replay it', () => {
    const { fixture, greeting, activeLanguage } = setup();
    const message = () => fixture.nativeElement.querySelector('[role=status]')?.textContent;
    greeting.hover(mouse);
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    expect(message()).toContain('2027');
    expect(message()).toContain('新年快乐');
    vi.advanceTimersByTime(4500);
    fixture.detectChanges();
    expect(message()).toBeUndefined();
    activeLanguage.set('en');
    vi.setSystemTime(new Date(2027, 0, 1));
    greeting.hover(mouse);
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    expect(message()).toContain('Happy New Year!');
    expect(message()).toContain('2027');
    greeting.leave(mouse);
    expect(greeting.visible()).toBe(false);
  });

  it('supports tapping, cancels on window blur and cleans up pending work', () => {
    const { greeting, fixture } = setup();
    greeting.play();
    greeting.leave({ ...mouse, pointerType: 'touch' });
    expect(greeting.visible()).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(greeting.visible()).toBe(false);
    greeting.hover(mouse);
    fixture.destroy();
    vi.advanceTimersByTime(500);
    expect(greeting.visible()).toBe(false);
  });
});
