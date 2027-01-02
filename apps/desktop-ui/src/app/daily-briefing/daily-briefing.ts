/**
 * The daily briefing as published on the project website.
 *
 * The app reads the public pages under https://www.termexo.com/daily/ — the same pages a
 * browser visitor sees — and parses them into the structured model below. Remote markup is
 * never injected into the app: only text, emphasis and http(s) links survive parsing, and the
 * panel renders them with ordinary Angular bindings.
 */

/** Where the briefing is published; the drawer reads nothing outside this directory. */
export const DAILY_BRIEFING_BASE_URL = 'https://www.termexo.com/daily/';

/** One archive row: an issue date plus the headline the archive page gives it. */
export interface BriefingArchiveEntry {
  /** Issue date, `YYYY-MM-DD`; also the page name under the base URL. */
  readonly date: string;
  readonly headline: string;
  /** English headline from the archive's English link, '' when the archive gives none. */
  readonly headlineEn: string;
}

/** The briefing is published in Chinese and English; the app picks by interface language. */
export type BriefingLanguage = 'zh' | 'en';

/** Chinese interfaces read the Chinese issue; every other language reads the English one. */
export function briefingLanguageFor(appLanguage: string): BriefingLanguage {
  return appLanguage === 'zh-CN' ? 'zh' : 'en';
}

/** A run of briefing text. `href` is set only for links the parser accepted. */
export interface BriefingSegment {
  readonly text: string;
  readonly strong: boolean;
  /** Secondary lines on the website (why-it-matters and source rows). */
  readonly muted: boolean;
  readonly href: string | null;
  /** Line break before this segment, mirroring the website's `<br>` rows. */
  readonly breakBefore: boolean;
}

export interface BriefingSection {
  readonly title: string;
  /** The inference section, highlighted on the website with the `predict` class. */
  readonly prediction: boolean;
  /** One entry per list item; each item is its inline segments in reading order. */
  readonly items: readonly (readonly BriefingSegment[])[];
}

export interface BriefingIssue {
  readonly date: string;
  readonly lead: string;
  readonly sections: readonly BriefingSection[];
}

const ISSUE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE_HREF_PATTERN = /^(\d{4}-\d{2}-\d{2})\.html$/;

/** The page URL for one issue date in the given briefing language. */
export function briefingIssueUrl(date: string, language: BriefingLanguage = 'zh'): string {
  return `${DAILY_BRIEFING_BASE_URL}${date}${language === 'en' ? '.en' : ''}.html`;
}

function parseDocument(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function cleanText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Reads the archive index (`daily/`) into issue entries, newest first.
 *
 * The index repeats the latest issue in a "latest" block above the archive list, so entries
 * are deduplicated by date and the first headline seen for a date wins.
 */
export function parseBriefingArchive(html: string): BriefingArchiveEntry[] {
  const document = parseDocument(html);
  const entries: BriefingArchiveEntry[] = [];
  const seen = new Set<string>();
  for (const item of document.querySelectorAll('.archive li')) {
    const time = item.querySelector('time[datetime]');
    const link = item.querySelector('a[href]');
    const date = time?.getAttribute('datetime') ?? '';
    const href = link?.getAttribute('href') ?? '';
    if (!ISSUE_DATE_PATTERN.test(date) || seen.has(date)) continue;
    if (ISSUE_HREF_PATTERN.exec(href)?.[1] !== date) continue;
    seen.add(date);
    const englishLink = item.querySelector(`a[href="${date}.en.html"]`);
    entries.push({
      date,
      headline: cleanText(link?.textContent),
      headlineEn: cleanText(englishLink?.getAttribute('data-headline')),
    });
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date));
}

/** Only absolute http(s) links leave the panel; anything else renders as plain text. */
function acceptedHref(anchor: HTMLAnchorElement): string | null {
  try {
    const url = new URL(anchor.getAttribute('href') ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

interface SegmentStyle {
  readonly strong: boolean;
  readonly muted: boolean;
}

function collectSegments(
  node: Node,
  style: SegmentStyle,
  segments: BriefingSegment[],
  state: { breakPending: boolean },
): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    // Formatting whitespace after a <br> must not eat the pending break.
    if (!text || (!text.trim() && (state.breakPending || !segments.length))) return;
    segments.push({
      text,
      strong: style.strong,
      muted: style.muted,
      href: null,
      breakBefore: state.breakPending && segments.length > 0,
    });
    state.breakPending = false;
    return;
  }
  if (!(node instanceof Element)) return;
  if (node.tagName === 'BR') {
    state.breakPending = true;
    return;
  }
  if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') return;
  const nextStyle: SegmentStyle = {
    strong: style.strong || node.tagName === 'STRONG' || node.tagName === 'B',
    muted: style.muted || node.classList.contains('why') || node.classList.contains('src'),
  };
  if (node instanceof HTMLAnchorElement) {
    const href = acceptedHref(node);
    const text = node.textContent ?? '';
    if (text) {
      segments.push({
        text,
        strong: nextStyle.strong,
        muted: nextStyle.muted,
        href,
        breakBefore: state.breakPending && segments.length > 0,
      });
      state.breakPending = false;
    }
    return;
  }
  for (const child of node.childNodes) collectSegments(child, nextStyle, segments, state);
}

function parseItem(item: Element): BriefingSegment[] {
  const segments: BriefingSegment[] = [];
  collectSegments(item, { strong: false, muted: false }, segments, { breakPending: false });
  // Trim the whitespace the website's line breaks leave at both ends of an item.
  while (segments.length && !segments[0].text.trim()) segments.shift();
  while (segments.length && !segments[segments.length - 1].text.trim()) segments.pop();
  return segments;
}

/**
 * Reads one issue page (`daily/YYYY-MM-DD.html`) into its lead and five sections.
 *
 * Returns null when the page does not look like a briefing issue, so the caller can fall back
 * to the cached copy instead of rendering an error page's text.
 */
export function parseBriefingIssue(html: string, date: string): BriefingIssue | null {
  const document = parseDocument(html);
  const sections: BriefingSection[] = [];
  for (const section of document.querySelectorAll('section.brief-section')) {
    const title = cleanText(section.querySelector('h2')?.textContent);
    if (!title) continue;
    const items = [...section.querySelectorAll('li')].map(parseItem).filter((item) => item.length);
    sections.push({ title, prediction: section.classList.contains('predict'), items });
  }
  if (!sections.some((section) => section.items.length)) return null;
  return { date, lead: cleanText(document.querySelector('main .lead')?.textContent), sections };
}
