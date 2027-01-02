import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DailyBriefingService } from './daily-briefing.service';

const ARCHIVE_HTML = `<ul class="archive">
<li><time datetime="2027-01-01">2027-01-01</time><a href="2027-01-01.html">首期</a></li></ul>`;
const TWO_ISSUES = ARCHIVE_HTML.replace(
  '</ul>',
  '<li><time datetime="2026-12-31"></time><a href="2026-12-31.html">往期</a></li></ul>',
);
const ISSUE_HTML = `<main><p class="lead">头条。</p>
<section class="brief-section"><h2>一、负责人动向</h2><ul><li>动态。</li></ul></section></main>`;

function stubFetch(impl: (url: string) => Promise<Response>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) => impl(String(input))),
  );
}

describe('DailyBriefingService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lights the unread dot when the latest issue is newer than the last one read', async () => {
    stubFetch(async () => new Response(ARCHIVE_HTML, { status: 200 }));
    const service = TestBed.inject(DailyBriefingService);
    await service.checkForNewIssue();
    expect(service.archive()).toEqual([{ date: '2027-01-01', headline: '首期', headlineEn: '' }]);
    expect(service.unread()).toBe(true);
  });

  it('loads the latest issue, caches it and marks it read', async () => {
    stubFetch(async (url) =>
      url.endsWith('.html')
        ? new Response(ISSUE_HTML, { status: 200 })
        : new Response(ARCHIVE_HTML, { status: 200 }),
    );
    const service = TestBed.inject(DailyBriefingService);
    await service.openIssue();
    expect(service.issue()?.date).toBe('2027-01-01');
    expect(service.unread()).toBe(false);
    expect(service.showingCache()).toBe(false);
    expect(localStorage.getItem('termexo.dailyBriefing.lastReadDate')).toBe('2027-01-01');
    expect(localStorage.getItem('termexo.dailyBriefing.cache.v2')).toContain('2027-01-01');
  });

  it('keeps showing the cached issue when the website cannot be reached', async () => {
    stubFetch(async (url) =>
      url.endsWith('.html')
        ? new Response(ISSUE_HTML, { status: 200 })
        : new Response(ARCHIVE_HTML, { status: 200 }),
    );
    const service = TestBed.inject(DailyBriefingService);
    await service.openIssue();
    stubFetch(async () => {
      throw new Error('offline');
    });
    await service.openIssue();
    expect(service.issue()?.date).toBe('2027-01-01');
    expect(service.showingCache()).toBe(true);
    expect(service.loadFailed()).toBe(false);
  });

  it('reports failure when nothing is cached and the website cannot be reached', async () => {
    stubFetch(async () => {
      throw new Error('offline');
    });
    const service = TestBed.inject(DailyBriefingService);
    await service.openIssue();
    expect(service.issue()).toBeNull();
    expect(service.loadFailed()).toBe(true);
  });

  it('shares the launch check and keeps an older issue distinct from the offline cache', async () => {
    stubFetch(async (url) => new Response(url.endsWith('.html') ? ISSUE_HTML : TWO_ISSUES));
    const service = TestBed.inject(DailyBriefingService);
    await service.openIssue();
    expect(fetch).toHaveBeenCalledTimes(2);
    await service.openIssue('2026-12-31');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(service.issue()?.date).toBe('2026-12-31');
    expect(localStorage.getItem('termexo.dailyBriefing.lastReadDate')).toBe('2027-01-01');

    stubFetch(async () => new Response('', { status: 503 }));
    await service.openIssue();
    expect(service.issue()?.date).toBe('2027-01-01');
    expect(service.showingCache()).toBe(true);
    expect(service.requestedDate()).toBeUndefined();
  });

  it('keeps the displayed article and the failed selection separately for retry', async () => {
    stubFetch(async (url) => new Response(url.endsWith('.html') ? ISSUE_HTML : TWO_ISSUES));
    const service = TestBed.inject(DailyBriefingService);
    await service.openIssue();
    const previous = service.issue();
    const fetchedAt = service.fetchedAt();
    stubFetch(async () => new Response('', { status: 404 }));
    await service.openIssue('2026-12-31');
    expect(service.issue()).toBe(previous);
    expect(service.fetchedAt()).toBe(fetchedAt);
    expect(service.requestedDate()).toBe('2026-12-31');
    expect(service.loadFailed()).toBe(true);
    expect(service.showingCache()).toBe(false);

    stubFetch(async () => new Response(ISSUE_HTML));
    await service.openIssue(service.requestedDate());
    expect(service.issue()?.date).toBe('2026-12-31');
    expect(service.loadFailed()).toBe(false);
  });

  it('ignores late results and keeps the latest issue unread when opening a past issue', async () => {
    let finish!: (response: Response) => void;
    stubFetch(async (url) => {
      if (url.includes('2027-01-01'))
        return new Promise<Response>((resolve) => (finish = resolve));
      return new Response(url.endsWith('.html') ? ISSUE_HTML : TWO_ISSUES);
    });
    const service = TestBed.inject(DailyBriefingService);
    await service.checkForNewIssue();
    const pending = service.openIssue('2027-01-01');
    await service.openIssue('2026-12-31');
    expect(service.loading()).toBe(false);
    finish(new Response(ISSUE_HTML));
    await pending;
    expect(service.issue()?.date).toBe('2026-12-31');
    expect(service.unread()).toBe(true);
    expect(localStorage.getItem('termexo.dailyBriefing.cache.v2')).toBeNull();
  });

  it('does not fetch or mark the issue read if closed during the archive check', async () => {
    stubFetch(async () => new Response(TWO_ISSUES));
    const service = TestBed.inject(DailyBriefingService);
    const pending = service.openIssue();
    service.cancelLoad();
    await pending;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(service.unread()).toBe(true);
    expect(service.issue()).toBeNull();
    expect(service.loading()).toBe(false);
    expect(service.loadFailed()).toBe(false);
  });

  it('discards an incomplete cache and replaces it with the next successful response', async () => {
    localStorage.setItem(
      'termexo.dailyBriefing.cache.v2',
      JSON.stringify({
        archive: [{ date: '2027-01-01', headline: '损坏的简报', headlineEn: '' }],
        issue: { date: '2027-01-01', sections: [{}] },
        fetchedAt: 1,
      }),
    );
    stubFetch(async (url) => new Response(url.endsWith('.html') ? ISSUE_HTML : ARCHIVE_HTML));
    const service = TestBed.inject(DailyBriefingService);
    expect(service.issue()).toBeNull();
    await service.openIssue();
    expect(service.issue()?.lead).toBe('头条。');
    expect(localStorage.getItem('termexo.dailyBriefing.cache.v2')).toContain('头条。');
  });

  it('restores an existing v1 cache on a fresh offline launch', async () => {
    stubFetch(async (url) => new Response(url.endsWith('.html') ? ISSUE_HTML : ARCHIVE_HTML));
    await TestBed.inject(DailyBriefingService).openIssue();
    TestBed.resetTestingModule();
    stubFetch(async () => new Response('', { status: 503 }));
    const offline = TestBed.inject(DailyBriefingService);
    expect(offline.issue()?.lead).toBe('头条。');
    await offline.openIssue();
    expect(offline.showingCache()).toBe(true);
    expect(offline.loadFailed()).toBe(false);
  });
});
