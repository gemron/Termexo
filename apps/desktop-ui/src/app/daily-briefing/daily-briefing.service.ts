import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';

import {
  briefingIssueUrl,
  briefingLanguageFor,
  type BriefingLanguage,
  DAILY_BRIEFING_BASE_URL,
  parseBriefingArchive,
  parseBriefingIssue,
  type BriefingArchiveEntry,
  type BriefingIssue,
} from './daily-briefing';

const CACHE_KEY = 'termexo.dailyBriefing.cache.v2';
const LAST_READ_KEY = 'termexo.dailyBriefing.lastReadDate';
const FETCH_TIMEOUT_MS = 15_000;

interface BriefingCache {
  readonly language: BriefingLanguage;
  readonly archive: readonly BriefingArchiveEntry[];
  readonly issue: BriefingIssue;
  /** When the cached copy was fetched, epoch milliseconds. */
  readonly fetchedAt: number;
}

/** Only restore a complete, renderable issue from local storage. A bad copy can be fetched again. */
function isBriefingCache(
  cache: Partial<BriefingCache>,
  language: BriefingLanguage,
): cache is BriefingCache {
  const { archive, issue, fetchedAt } = cache;
  if (
    cache.language !== language ||
    typeof fetchedAt !== 'number' ||
    !Number.isFinite(new Date(fetchedAt).getTime()) ||
    !Array.isArray(archive) ||
    !archive.length ||
    !archive.every(
      (entry) =>
        /^\d{4}-\d{2}-\d{2}$/.test(entry?.date) &&
        typeof entry.headline === 'string' &&
        typeof entry.headlineEn === 'string',
    ) ||
    !issue ||
    issue.date !== archive[0].date ||
    typeof issue.lead !== 'string' ||
    !Array.isArray(issue.sections) ||
    !issue.sections.length
  )
    return false;
  for (const section of issue.sections) {
    if (typeof section?.title !== 'string' || !Array.isArray(section.items)) return false;
    for (const item of section.items) {
      if (!Array.isArray(item) || !item.length) return false;
      for (const segment of item) {
        if (typeof segment?.text !== 'string') return false;
        if (
          segment.href !== null &&
          (typeof segment.href !== 'string' || !/^https?:\/\//i.test(segment.href))
        )
          return false;
      }
    }
  }
  return true;
}

function readCache(language: BriefingLanguage): BriefingCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const cache = parsed as Partial<BriefingCache>;
    return isBriefingCache(cache, language) ? cache : null;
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

async function fetchText(url: string, request?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(url, {
    signal:
      request && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([request, timeout])
        : timeout,
  });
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
  private readonly i18n = inject(I18nService);
  /** Chinese interfaces read the Chinese issue; every other language reads the English one. */
  readonly language = computed<BriefingLanguage>(() =>
    briefingLanguageFor(this.i18n.activeLanguage()),
  );
  readonly archive = signal<readonly BriefingArchiveEntry[]>([]);
  readonly issue = signal<BriefingIssue | null>(null);
  readonly loading = signal(false);
  /** An explicit selection stays available for retry even when the previous issue is still visible. */
  readonly requestedDate = signal<string | undefined>(undefined);
  /** True when the shown issue is the cached copy because loading the latest failed. */
  readonly showingCache = signal(false);
  readonly loadFailed = signal(false);
  /** When the shown copy was fetched from the website, epoch milliseconds. */
  readonly fetchedAt = signal<number | null>(null);
  readonly unread = signal(false);

  private cache: BriefingCache | null = null;
  private archiveCheck: Promise<void> | null = null;
  private pendingArchive: Promise<void> | null = null;
  private request?: AbortController;

  constructor() {
    this.cache = readCache(this.language());
    if (this.cache) {
      this.archive.set(this.cache.archive);
      this.issue.set(this.cache.issue);
      this.fetchedAt.set(this.cache.fetchedAt);
    }
    void this.checkForNewIssue();
    // Switching the interface language swaps the briefing edition with it.
    let first = true;
    effect(() => {
      const language = this.language();
      if (first) {
        first = false;
        return;
      }
      untracked(() => {
        this.cache = readCache(language);
        this.archiveCheck = null;
        const date = this.issue()?.date;
        this.issue.set(this.cache?.issue ?? null);
        this.fetchedAt.set(this.cache?.fetchedAt ?? null);
        if (this.cache) this.archive.set(this.cache.archive);
        void this.checkForNewIssue();
        if (date) void this.openIssue(date === this.archive()[0]?.date ? undefined : date);
      });
    });
  }

  /** Refreshes the archive list once and lights the unread dot for an unread latest issue. */
  checkForNewIssue(): Promise<void> {
    this.archiveCheck ??= this.refreshArchive().catch(() => {
      // A background check must not interrupt the workbench when offline.
    });
    return this.archiveCheck;
  }

  /** A quick open can share the topbar's in-flight check. A later open checks again. */
  private refreshArchive(): Promise<void> {
    this.pendingArchive ??= fetchText(DAILY_BRIEFING_BASE_URL)
      .then((html) => {
        const archive = parseBriefingArchive(html);
        if (!archive.length) throw new Error('Empty briefing archive');
        this.archive.set(archive);
        this.unread.set(archive[0].date > readLastReadDate());
      })
      .finally(() => {
        this.pendingArchive = null;
      });
    return this.pendingArchive;
  }

  cancelLoad(): void {
    this.request?.abort();
    this.request = undefined;
    this.loading.set(false);
  }

  /** Only the active drawer selection can replace the article or mark it as read. */
  async openIssue(date?: string): Promise<void> {
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.requestedDate.set(date);
    this.loading.set(true);
    this.loadFailed.set(false);
    this.showingCache.set(false);
    // Reopening after reading an older issue should immediately show the cached latest copy.
    if (!date && this.cache) {
      this.issue.set(this.cache.issue);
      this.fetchedAt.set(this.cache.fetchedAt);
    }
    try {
      if (!date || !this.archive().length) await this.refreshArchive();
      if (request.signal.aborted) return;
      const target = date ?? this.archive()[0]?.date;
      if (!this.archive().some((entry) => entry.date === target)) throw new Error('Unknown issue');
      const html = await fetchText(briefingIssueUrl(target, this.language()), request.signal);
      if (request.signal.aborted) return;
      const issue = parseBriefingIssue(html, target);
      if (!issue) throw new Error('Unrecognized briefing page');
      const fetchedAt = Date.now();
      this.issue.set(issue);
      this.fetchedAt.set(fetchedAt);
      if (target === this.archive()[0]?.date) {
        this.cache = { language: this.language(), archive: this.archive(), issue, fetchedAt };
        this.persistCache();
        this.markRead(target);
      }
    } catch {
      if (request.signal.aborted) return;
      if (!date && this.cache) {
        this.showingCache.set(true);
      } else {
        this.loadFailed.set(true);
      }
    } finally {
      if (!request.signal.aborted) {
        this.request = undefined;
        this.loading.set(false);
      }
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
