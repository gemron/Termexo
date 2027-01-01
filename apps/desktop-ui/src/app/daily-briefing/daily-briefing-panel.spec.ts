import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDailyBriefingTranslations } from '../core/i18n/daily-briefing.i18n';
import { DailyBriefingPanelComponent } from './daily-briefing-panel';
import { DailyBriefingService } from './daily-briefing.service';

const ARCHIVE = `<ul class="archive">
  <li><time datetime="2027-01-01"></time><a href="2027-01-01.html">新年重置</a></li>
</ul>`;
const PAST = '<li><time datetime="2026-12-31"></time><a href="2026-12-31.html">昨日简报</a></li>';
const ISSUE = `<main><p class="lead">新年重置，今日导语。</p>
  <section class="brief-section"><h2>一、动态</h2><ul><li>
  <strong>正文</strong>消息。<br />
  <span class="why">为什么重要：有新消息。</span><br />
  <span class="src">来源：<a href="https://example.org/">原帖</a></span>
  </li></ul></section>
  <section class="brief-section predict"><h2>五、预判</h2><ul><li>预测。</li></ul></section>
</main>`;

describe('DailyBriefingPanelComponent', () => {
  let fixture: ComponentFixture<DailyBriefingPanelComponent>;
  let service: DailyBriefingService;
  let root: HTMLElement;
  let archive: string;
  let offline: boolean;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('termexo.language', 'zh-CN');
    registerDailyBriefingTranslations();
    archive = ARCHIVE;
    offline = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (offline) return new Response('', { status: 503 });
        return new Response(url.endsWith('.html') ? ISSUE : archive);
      }),
    );
    TestBed.configureTestingModule({ imports: [DailyBriefingPanelComponent] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function open(): void {
    fixture = TestBed.createComponent(DailyBriefingPanelComponent);
    service = TestBed.inject(DailyBriefingService);
    root = fixture.nativeElement;
    fixture.detectChanges();
  }

  async function settle(): Promise<void> {
    await vi.waitFor(() => expect(service.loading()).toBe(false));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('shows the date and headline once, preserves source links and distinguishes predictions', async () => {
    open();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('正在加载');
    await settle();
    expect(root.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
    expect(root.querySelector('select')).toBeNull();
    expect(root.textContent?.match(/2027-01-01/g)).toHaveLength(1);
    expect(root.textContent?.match(/新年重置/g)).toHaveLength(1);
    expect(root.querySelector('.briefing-lead')?.textContent).toBe('今日导语。');
    expect(root.querySelector('strong')?.textContent).toBe('正文');
    expect(root.querySelector('p.secondary')?.textContent).toContain('为什么重要');
    expect(root.querySelector('.sources a')?.getAttribute('href')).toBe('https://example.org/');
    expect(root.querySelector('.prediction h3')?.textContent).toContain('预判');
    expect(root.querySelector('footer a')?.getAttribute('href')).toBe(
      'https://www.termexo.com/daily/2027-01-01.html',
    );
  });

  it('keeps the article and scroll position on failure, and retries the selected date', async () => {
    archive = ARCHIVE.replace('</ul>', PAST + '</ul>');
    open();
    await settle();
    const select = root.querySelector('select')!;
    const body = root.querySelector<HTMLElement>('.briefing-body')!;
    body.scrollTop = 250;
    offline = true;
    select.value = '2026-12-31';
    select.dispatchEvent(new Event('change'));
    // No intermediate change detection if the server rejects immediately.
    await settle();
    expect(select.value).toBe('2027-01-01');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('2026-12-31');
    expect(body.scrollTop).toBe(250);

    offline = false;
    root.querySelector<HTMLButtonElement>('.briefing-retry')!.click();
    await settle();
    expect(select.value).toBe('2026-12-31');
    expect(body.scrollTop).toBe(0);
    expect(document.activeElement).toBe(body);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('footer a')?.getAttribute('href')).toContain('2026-12-31.html');

    body.scrollTop = 150;
    root.querySelector<HTMLButtonElement>('.briefing-refresh')!.click();
    await settle();
    expect(select.value).toBe('2026-12-31');
    expect(body.scrollTop).toBe(150);
  });

  it('recovers from an unavailable archive without a cache and dismisses with Escape', async () => {
    offline = true;
    open();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法从');
    expect(root.querySelector('article')).toBeNull();
    offline = false;
    root.querySelector<HTMLButtonElement>('.briefing-retry')!.click();
    await settle();
    expect(root.querySelector('article')).not.toBeNull();
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));
    expect(closed).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
