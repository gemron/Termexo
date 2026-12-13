import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../core/i18n/i18n.service';
import { FloatingWidgetApp } from './floating-widget-app';

describe('FloatingWidgetApp docking and display modes', () => {
  let fixture: ComponentFixture<FloatingWidgetApp>;
  let root: HTMLElement;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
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

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function twoWorkspaceAgents() {
    const snapshot = fixture.componentInstance['snapshot'];
    const [first, , second] = snapshot().agents;
    snapshot.update((s) => ({ ...s, activeCount: 2, agents: [first, second], notices: [] }));
    fixture.detectChanges();
    return { first, second, snapshot };
  }

  function tick() {
    vi.advanceTimersByTime(3400);
    fixture.detectChanges();
  }

  function agentButton() {
    return root.querySelector<HTMLButtonElement>('button.ticker-agent')!;
  }

  function mouse(target: EventTarget, type: string, clientX = 10) {
    target.dispatchEvent(new PointerEvent(type, {
      pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, clientX, clientY: 8,
      bubbles: type !== 'pointerenter' && type !== 'pointerleave',
    }));
  }

  it('holds the hovered agent through a tick and a snapshot reorder, then focuses its exact terminal', () => {
    const { first, second, snapshot } = twoWorkspaceAgents();
    tick();
    const button = agentButton();
    const slot = root.querySelector('.ticker-slot')!;
    expect(button.getAttribute('aria-label')).toContain(second.name);
    mouse(slot, 'pointerenter');
    snapshot.update((s) => ({ ...s, agents: [second, first] }));
    tick();
    expect(button.getAttribute('aria-label')).toContain(second.name);
    expect(button.querySelector('.ticker-workspace')?.textContent).toBe(second.workspaceName);

    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    mouse(button, 'pointerdown');
    mouse(window, 'pointerup');
    button.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith('focus_main_terminal', {
      workspaceId: second.workspaceId, terminalId: second.terminalId, action: null, noticeId: null,
    }, undefined);
    mouse(slot, 'pointerleave');
    fixture.detectChanges();
    expect(agentButton().querySelector('.ticker-workspace')).toBeNull();
    expect(agentButton().getAttribute('aria-label')).toContain(first.name);
  });

  it('keeps a focused native button stable after the pointer leaves and resumes on blur', () => {
    const { first, second } = twoWorkspaceAgents();
    const slot = root.querySelector('.ticker-slot')!;
    const button = agentButton();
    mouse(slot, 'pointerenter');
    button.focus();
    mouse(slot, 'pointerleave');
    tick();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-label')).toContain(first.name);
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    // Native button activation from Enter, Space or assistive technology has click detail 0.
    button.click();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('focus_main_terminal', {
      workspaceId: first.workspaceId, terminalId: first.terminalId, action: null, noticeId: null,
    }, undefined);
    button.blur();
    tick();
    expect(agentButton().getAttribute('aria-label')).toContain(second.name);
  });

  it('drags the pod from an agent row without activating it and ignores cancelled gestures', () => {
    twoWorkspaceAgents();
    const button = agentButton();
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke, metadata: { currentWindow: { label: 'hud' } } });
    mouse(button, 'pointerdown');
    mouse(window, 'pointermove', 28);
    mouse(window, 'pointerup', 28);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    mouse(button, 'pointerdown');
    mouse(window, 'pointercancel');
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith('plugin:window|start_dragging', { label: 'hud' }, undefined);
  });

  it('never redirects a click to another terminal when a held agent disappears', () => {
    const { first, snapshot } = twoWorkspaceAgents();
    const button = agentButton();
    button.focus();
    snapshot.update((s) => ({ ...s, activeCount: 0, agents: [] }));
    fixture.detectChanges();
    expect(button.getAttribute('aria-label')).toContain(first.name);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    button.click();
    expect(invoke).not.toHaveBeenCalled();
    button.blur();
    fixture.detectChanges();
    expect(agentButton()).toBeNull();
    expect(root.querySelector('.ticker-idle')).toBeTruthy();
  });

  it('cycles through both agents when interleaved with notifications', () => {
    const snapshot = fixture.componentInstance['snapshot'];
    const [first, second] = snapshot().agents;
    snapshot.update((s) => ({ ...s, agents: [first, second] }));
    const notice = root.querySelector<HTMLButtonElement>('button.ticker-notice')!;
    notice.focus();
    tick();
    expect(root.querySelector('.ticker-notice')).toBe(notice);
    notice.blur();
    tick();
    expect(agentButton().getAttribute('aria-label')).toContain(first.name);
    tick();
    expect(root.querySelector('button.ticker-notice')).toBeTruthy();
    tick();
    expect(agentButton().getAttribute('aria-label')).toContain(second.name);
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
