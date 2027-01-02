import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { I18nService } from '../core/i18n/i18n.service';
import { registerProjectLinkTranslations } from '../core/i18n/project-links.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { ExternalLinkDirective } from '../shared/external-link.directive';
import { IconComponent } from '../shared/icon/icon';
import { ModalFocusDirective } from '../shared/modal-focus.directive';
import { briefingIssueUrl, type BriefingSegment } from './daily-briefing';
import { DailyBriefingService } from './daily-briefing.service';

registerProjectLinkTranslations();

/** Keep the published line breaks and inline emphasis, including in existing v1 caches. */
function articleLines(item: readonly BriefingSegment[]) {
  const lines: BriefingSegment[][] = [];
  for (const segment of item) {
    if (!lines.length || segment.breakBefore) lines.push([]);
    lines[lines.length - 1].push(segment);
  }
  return lines.map((segments) => ({
    segments,
    secondary: segments[0].muted,
    sources: segments[0].muted && segments.some((segment) => segment.href),
  }));
}

/** Renders only parsed text and external links, without resizing the underlying workbench. */
@Component({
  selector: 'app-daily-briefing-panel',
  imports: [ExternalLinkDirective, IconComponent, ModalFocusDirective, TranslatePipe],
  templateUrl: './daily-briefing-panel.html',
  styleUrl: './daily-briefing-panel.scss',
})
export class DailyBriefingPanelComponent implements OnInit, OnDestroy {
  protected readonly briefing = inject(DailyBriefingService);
  protected readonly i18n = inject(I18nService);
  readonly closed = output<void>();

  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
  private readonly issueDate = computed(() => this.briefing.issue()?.date);
  protected readonly linkFailed = signal(false);
  protected readonly selectedDate = computed(() => {
    const requested = this.briefing.requestedDate();
    if (this.briefing.loading() && requested) return requested;
    return this.issueDate() ?? requested ?? this.briefing.archive()[0]?.date;
  });
  protected readonly entries = computed(() => {
    const archive = this.briefing.archive();
    const date = this.issueDate();
    // A cached issue may have rolled off the remote archive.
    return date && !archive.some((entry) => entry.date === date)
      ? [...archive, { date, headline: '', headlineEn: '' }]
      : archive;
  });

  protected readonly article = computed(() => {
    const issue = this.briefing.issue();
    if (!issue) return null;
    const entry = this.briefing.archive().find((candidate) => candidate.date === issue.date);
    const headline =
      this.briefing.language() === 'en' ? entry?.headlineEn || undefined : entry?.headline;
    // The archive often uses the first clause of the lead as its headline.
    const rest =
      headline && issue.lead.startsWith(headline) ? issue.lead.slice(headline.length) : null;
    const lead =
      rest !== null && (!rest || /^[，。；：、,.:\s]/u.test(rest))
        ? rest.replace(/^[，。；：、,.:\s]+/u, '')
        : issue.lead;
    return {
      headline,
      lead,
      url: briefingIssueUrl(issue.date, this.briefing.language()),
      sections: issue.sections.map((section) => ({
        ...section,
        items: section.items.map(articleLines),
      })),
    };
  });

  protected readonly fetchedAtLabel = computed(() => {
    const fetchedAt = this.briefing.fetchedAt();
    return fetchedAt ? this.i18n.formatDateTime(fetchedAt) : '—';
  });

  constructor() {
    // Keep the reader's place on refresh or failed switches. Only a new date starts at the top.
    afterRenderEffect(() => {
      this.issueDate();
      this.body().nativeElement.scrollTop = 0;
      this.linkFailed.set(false);
    });
  }

  ngOnInit(): void {
    void this.briefing.openIssue();
  }

  ngOnDestroy(): void {
    this.briefing.cancelLoad();
  }

  protected refresh(): void {
    if (this.briefing.loading()) return;
    const date = this.issueDate();
    const latest = this.briefing.showingCache() || date === this.briefing.archive()[0]?.date;
    void this.briefing.openIssue(latest ? undefined : date);
  }

  protected async chooseDate(picker: HTMLSelectElement): Promise<void> {
    await this.briefing.openIssue(picker.value);
    // A fast failure can finish before a render, leaving the browser's selection out of sync.
    picker.value = this.selectedDate() ?? '';
  }

  protected retry(): void {
    // The retry button disappears while loading. Keep keyboard focus in the reading pane.
    this.body().nativeElement.focus({ preventScroll: true });
    void this.briefing.openIssue(this.briefing.requestedDate());
  }
}
