import { Injectable, signal } from '@angular/core';

import {
  briefingIssueUrl,
  DAILY_BRIEFING_BASE_URL,
  parseBriefingArchive,
  parseBriefingIssue,
  type BriefingArchiveEntry,
  type BriefingIssue,
} from './daily-briefing';

const CACHE_KEY = 'termexo.dailyBriefing.cache.v1';
const LAST_READ_KEY = 'termexo.dailyBriefing.lastReadDate';
const FETCH_TIMEOUT_MS = 15_000;

interface BriefingCache {
  readonly archive: readonly BriefingArchiveEntry[];
  readonly issue: BriefingIssue;
  /** When the cached copy was fetched, epoch milliseconds. */
  readonly fetchedAt: number;
}

function readCache(): BriefingCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const cache = parsed as Partial<BriefingCache>;
    if (!Array.isArray(cache.archive) || !cache.issue || typeof cache.fetchedAt !== 'number') {
      return null;
    }
    return cache as BriefingCache;
  } catch {
    return null;
  }
}

function readLastReadDate(): string {
  try {
    return localStorage.getItem(LAST_READ_KEY) ?? '';
  } catch {
    return '';
  }
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/**
 * Owns the daily briefing's data: the archive list, the issue being read, the offline cache
 * and whether a newer issue than the last one read is waiting.
 *
 * Everything comes from the public pages under termexo.com/daily/ — the same pages the
 * website shows — so the app needs no account and sends nothing but the page request itself.
 * The archive is checked once when the topbar button first renders, which is what lights the
 * unread dot; the full issue is only fetched when the drawer opens or the date changes.
 */
@Injectable({ providedIn: 'root' })
export class DailyBriefingService {
  readonly archive = signal<readonly BriefingArchiveEntry[]>([]);
  readonly issue = signal<BriefingIssue | null>(null);
  readonly loading = signal(false);
  /** True when the shown issue is the cached copy because loading the latest failed. */
  readonly showingCache = signal(false);
  readonly loadFailed = signal(false);
  /** When the shown copy was fetched from the website, epoch milliseconds. */
  readonly fetchedAt = signal<number | null>(null);
  readonly unread = signal(false);

  private cache: BriefingCache | null = readCache();
  private archiveCheck: Promise<void> | null = null;

  constructor() {
    if (this.cache) {
      this.archive.set(this.cache.archive);
      this.issue.set(this.cache.issue);
      this.fetchedAt.set(this.cache.fetchedAt);
    }
    void this.checkForNewIssue();
  }

  /** Refreshes the archive list once and lights the unread dot for an unread latest issue. */
  checkForNewIssue(): Promise<void> {
    this.archiveCheck ??= (async () => {
      try {
        const archive = parseBriefingArchive(await fetchText(DAILY_BRIEFING_BASE_URL));
        if (archive.length) {
          this.archive.set(archive);
          this.unread.set(archive[0].date > readLastReadDate());
        }
      } catch {
        // Offline or the site is unreachable: the dot simply stays as it was.
      }
    })();
    return this.archiveCheck;
  }

  /**
   * Loads one issue (the latest when no date is given) for the drawer.
   *
   * A failed load keeps whatever is already shown — the cached latest issue — and flags it,
   * so the drawer can say it is showing an older copy instead of going blank offline.
   */
  async openIssue(date?: string): Promise<void> {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const archive = parseBriefingArchive(await fetchText(DAILY_BRIEFING_BASE_URL));
      if (archive.length) this.archive.set(archive);
      const target = date ?? this.archive()[0]?.date;
      if (!target) throw new Error('Empty briefing archive');
      const issue = parseBriefingIssue(await fetchText(briefingIssueUrl(target)), target);
      if (!issue) throw new Error('Unrecognized briefing page');
      this.issue.set(issue);
      this.showingCache.set(false);
      this.fetchedAt.set(Date.now());
      if (target === this.archive()[0]?.date) {
        this.cache = { archive: this.archive(), issue, fetchedAt: this.fetchedAt()! };
        this.persistCache();
        this.markRead(target);
      }
    } catch {
      if (this.issue()) {
        this.showingCache.set(true);
      } else {
        this.loadFailed.set(true);
      }
    } finally {
      this.loading.set(false);
    }
  }

  private markRead(date: string): void {
    this.unread.set(false);
    try {
      localStorage.setItem(LAST_READ_KEY, date);
    } catch {
      /* optional persistence */
    }
  }

  private persistCache(): void {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(this.cache));
    } catch {
      /* optional cache */
    }
  }
}
