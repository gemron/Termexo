import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import '../core/i18n/floating-widget.i18n';
import { I18nService } from '../core/i18n/i18n.service';
import {
  createPreviewFloatingSnapshot,
  type FloatingWidgetSnapshot,
} from '../core/models/floating-widget.models';
import { FloatingFlightDeckComponent } from './floating-flight-deck';
import { buildTokenSparkline } from './floating-widget-format';

describe('FloatingFlightDeckComponent', () => {
  let fixture: ComponentFixture<FloatingFlightDeckComponent>;
  let root: HTMLElement;
  let snapshot: FloatingWidgetSnapshot;

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await TestBed.configureTestingModule({
      imports: [FloatingFlightDeckComponent],
    }).compileComponents();

    TestBed.inject(I18nService).setPreference('zh-CN');
    snapshot = createPreviewFloatingSnapshot('zh-CN', false);

    fixture = TestBed.createComponent(FloatingFlightDeckComponent);
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('snapshot', snapshot);
    fixture.componentRef.setInput('now', snapshot.updatedAt);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('defaults to the Active tab showing only live agents and their corresponding provider quotas', () => {
    const activeTab = root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-active"]');
    expect(activeTab?.getAttribute('aria-selected')).toBe('true');

    const agentRows = [...root.querySelectorAll<HTMLElement>('[data-testid="floating-active-agent-row"]')];
    expect(agentRows).toHaveLength(3);
    const agentText = agentRows.map((el) => el.textContent).join(' ');
    expect(agentText).toContain('Claude Core');
    expect(agentText).toContain('Antigravity UI');
    expect(agentText).toContain('Codex Tests');
    expect(agentText).not.toContain('OpenCode Audit');
    expect(agentText).not.toContain('DeepSeek Docs');
    expect(agentText).not.toContain('Pi Sandbox');
    // Inline remaining quota pill surfaces tightest remainder right on the agent row.
    expect(agentText).toContain('剩 28%');
    expect(agentText).toContain('剩 36%');

    const quotaCards = [
      ...root.querySelectorAll<HTMLElement>('[data-testid="floating-active-quota-group"]'),
    ];
    expect(quotaCards).toHaveLength(3);
    const quotaText = quotaCards.map((el) => el.textContent).join(' ');
    expect(quotaText).toContain('Claude Pro');
    expect(quotaText).toContain('Antigravity');
    expect(quotaText).toContain('ChatGPT Plus');
    // Inactive providers are excluded from the Active tab.
    expect(quotaText).not.toContain('DeepSeek API');
    expect(quotaText).not.toContain('OpenCode Go');
  });

  it('switches to the All tab to display all agents and all provider quotas', () => {
    root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')!.click();
    fixture.detectChanges();

    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')?.getAttribute('aria-selected'),
    ).toBe('true');

    const allAgents = [...root.querySelectorAll<HTMLElement>('[data-testid="floating-all-agent-row"]')];
    expect(allAgents).toHaveLength(6);
    expect(root.textContent).toContain('DeepSeek Docs');
    expect(root.textContent).toContain('Pi Sandbox');

    const allQuotas = [
      ...root.querySelectorAll<HTMLElement>('[data-testid="floating-all-quota-group"]'),
    ];
    expect(allQuotas).toHaveLength(5);
    const quotaText = allQuotas.map((el) => el.textContent).join(' ');
    expect(quotaText).toContain('DeepSeek API');
    expect(quotaText).toContain('OpenCode Go');
    expect(quotaText).toContain('Claude Pro');
  });

  it('cross-highlights matching provider quota cards when hovering an active agent', () => {
    const firstAgent = root.querySelector<HTMLButtonElement>('[data-testid="floating-active-agent-row"]')!;
    firstAgent.dispatchEvent(new PointerEvent('pointerenter'));
    fixture.detectChanges();

    const linkedCards = root.querySelectorAll<HTMLElement>(
      '[data-testid="floating-active-quota-group"].is-linked',
    );
    expect(linkedCards).toHaveLength(1);
    expect(linkedCards[0].textContent).toContain('Claude Pro');

    firstAgent.dispatchEvent(new PointerEvent('pointerleave'));
    fixture.detectChanges();
    expect(
      root.querySelectorAll('[data-testid="floating-active-quota-group"].is-linked'),
    ).toHaveLength(0);
  });

  it('switches to the Notices tab and returns to Active automatically when notices become empty', () => {
    const cleared = vi.fn();
    fixture.componentInstance.clearAllNotices.subscribe(cleared);

    const noticesTab = root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-notices"]')!;
    noticesTab.click();
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="floating-notices-pane"]')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('[data-testid="floating-notices-clear-all"]')!.click();
    expect(cleared).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('snapshot', { ...snapshot, notices: [] });
    fixture.detectChanges();

    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-active"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    expect(root.querySelector('[data-testid="floating-tab-notices"]')).toBeNull();
  });

  it('does not snap back to the initial tab when live snapshots refresh after switching tabs', () => {
    fixture.componentRef.setInput('initialTab', 'notices');
    fixture.detectChanges();
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-notices"]')?.getAttribute('aria-selected'),
    ).toBe('true');

    root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')!.click();
    fixture.detectChanges();

    fixture.componentRef.setInput('snapshot', { ...snapshot, totalTokens: snapshot.totalTokens + 500 });
    fixture.detectChanges();

    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')?.getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('shows configured provider quotas and a quick All link when no agents are active', () => {
    const idleSnap = createPreviewFloatingSnapshot('zh-CN', true);
    fixture.componentRef.setInput('snapshot', idleSnap);
    fixture.detectChanges();

    expect(root.querySelectorAll('[data-testid="floating-active-agent-row"]')).toHaveLength(0);
    expect(root.textContent).toContain('当前暂无活动中的 Agent');

    const quotaCards = [
      ...root.querySelectorAll<HTMLElement>('[data-testid="floating-active-quota-group"]'),
    ];
    expect(quotaCards).toHaveLength(2);
    expect(root.textContent).toContain('Claude Pro');
    expect(root.textContent).toContain('Antigravity');

    root.querySelector<HTMLButtonElement>('[data-testid="floating-active-to-all-agents"]')!.click();
    fixture.detectChanges();
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')?.getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('renders a mini token consumption sparkline for every terminal with telemetry and omits it when unavailable', () => {
    const activeSparklines = [
      ...root.querySelectorAll<HTMLElement>('[data-testid="floating-agent-sparkline"]'),
    ];
    expect(activeSparklines).toHaveLength(3);
    expect(activeSparklines[0].querySelector('.spark-line')?.getAttribute('d')).toContain('Q ');
    expect(activeSparklines[0].textContent).toContain('98.4k');
    expect(activeSparklines[0].textContent).toContain('94 tok/s');

    // In the All tab, 5 of 6 terminals have telemetry; Pi Sandbox (STARTING, no telemetry) has none.
    root.querySelector<HTMLButtonElement>('[data-testid="floating-tab-all"]')!.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="floating-agent-sparkline"]')).toHaveLength(5);

    const flat = buildTokenSparkline([0, 0], 0);
    expect(flat?.active).toBe(false);
    expect(flat?.peak).toBe(0);
    expect(flat?.linePath).toMatch(/^M .+ L .+$/);
    expect(buildTokenSparkline(undefined, 0)).toBeNull();
  });
});
