import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DailyBriefingService } from './daily-briefing.service';

const ARCHIVE_HTML = `<ul class="archive">
<li><time datetime="2027-01-01">2027-01-01</time><a href="2027-01-01.html">首期</a></li></ul>`;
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
    expect(service.archive()).toEqual([{ date: '2027-01-01', headline: '首期' }]);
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
    expect(localStorage.getItem('termexo.dailyBriefing.cache.v1')).toContain('2027-01-01');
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
});
