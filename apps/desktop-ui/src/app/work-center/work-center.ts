import {
  afterEveryRender,
  afterNextRender,
  Injector,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  linkedSignal,
  OnDestroy,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { WORK_CENTER_TRANSLATIONS } from '../core/i18n/work-center.i18n';
import {
  AGENT_ICONS,
  AGENT_LABELS,
  TERMINAL_STATUS_META,
  type AgentType,
} from '../core/models/workspace.models';
import {
  isUnreadWorkItem,
  WORK_GROUPS,
  type WorkGroup,
  type WorkItem,
  type WorkOverview,
  type WorkStatus,
} from '../core/models/work-center';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { IconComponent } from '../shared/icon/icon';

registerTranslations(WORK_CENTER_TRANSLATIONS);

const COLLAPSED_GROUPS_KEY = 'termexo.workCenter.collapsedGroups';

function readCollapsedGroups(): Set<WorkGroup> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? 'null');
    if (Array.isArray(saved) && saved.every((group) => WORK_GROUPS.includes(group))) {
      return new Set<WorkGroup>(saved);
    }
  } catch {
    // Storage may be unavailable or contain invalid JSON.
  }
  return new Set<WorkGroup>(['running', 'other']);
}

@Component({
  selector: 'app-work-center',
  imports: [AnchoredMenuDirective, IconComponent, TranslatePipe],
  templateUrl: './work-center.html',
  styleUrl: './work-center.scss',
})
export class WorkCenterComponent implements OnDestroy {
  readonly anchor = input.required<HTMLElement>();
  readonly overview = input.required<WorkOverview>();
  readonly viewed = input.required<ReadonlySet<string>>();
  readonly markedCount = input(0);
  readonly noticeCount = input(0);
  readonly server = input(false);
  readonly currentProject = input<{ id: string; name: string } | null>(null);
  readonly projectRequested = output<void>();
  readonly switchRequested = output<{ id: string; name: string }>();
  readonly returnName = input('');
  readonly loading = input(false);
  readonly problem = input<'workspaces' | 'tasks' | 'save' | null>(null);
  readonly dismissed = output<void>();
  readonly selected = output<WorkItem>();
  readonly markRead = output<readonly string[]>();
  readonly returned = output<void>();
  readonly noticesRequested = output<void>();
  readonly retry = output<void>();

  private readonly i18n = inject(I18nService);
  private readonly injector = inject(Injector);
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('queryInput');
  private readonly searchButton = viewChild<ElementRef<HTMLButtonElement>>('searchButton');
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  protected lastFocused: EventTarget | null = null;
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly now = signal(Date.now());
  // The timer lives only while the flyout exists. No per-terminal timers or data polling.
  private readonly timer = window.setInterval(() => this.now.set(Date.now()), 15_000);
  private readonly units = computed(() => {
    const formatter = (unit: string) =>
      new Intl.NumberFormat(this.i18n.locale(), {
        style: 'unit',
        unit,
        unitDisplay: 'short',
        maximumFractionDigits: 0,
      });
    return [formatter('minute'), formatter('hour'), formatter('day')];
  });
  protected readonly icons = AGENT_ICONS;
  protected readonly agents = AGENT_LABELS;
  protected readonly groups = WORK_GROUPS;
  // Keep a filter selected when its last match goes away. Silently widening it
  // on a live update would move a different workspace under the pointer.
  protected readonly project = signal({ id: '', name: '' });
  protected readonly workspace = computed(() => this.project().id);
  protected readonly alternate = computed(() => {
    const current = this.currentProject();
    const id = this.workspace();
    if (!id || !current || current.id === id) return null;
    const row = this.overview().items.find((item) => item.workspaceId === id);
    return row ? { id, name: row.workspaceName } : null;
  });
  protected readonly workspaceOptions = computed(() => {
    const options = new Map(
      this.overview().items.map((item) => [item.workspaceId, item.workspaceName]),
    );
    const { id, name } = this.project();
    if (id && !options.has(id)) options.set(id, name);
    return Array.from(options).sort((a, b) => a[1].localeCompare(b[1]));
  });
  protected readonly agentOptions = Object.keys(AGENT_LABELS) as AgentType[];
  protected readonly statusOptions: WorkStatus[] = [
    'WAITING_INPUT',
    'WAITING_APPROVAL',
    'FAILED',
    'RESTORE_FAILED',
    'RATE_LIMITED',
    'TIMEOUT',
    'REVIEW',
    'STARTING',
    'RUNNING',
    'THINKING',
    'COMPLETED',
    'IDLE',
    'WAITING_RESTORE',
    'STOPPED',
    'DISCONNECTED',
  ];
  protected readonly agent = signal('');
  protected readonly status = signal('');
  protected readonly guide = signal(false);
  protected readonly views = [
    { id: '', label: 'workCenter.allView' },
    { id: 'unread', label: 'workCenter.unread' },
    { id: 'todo', label: 'workCenter.todoView' },
    { id: 'active', label: 'workCenter.running' },
  ] as const;
  protected readonly searching = signal(false);
  protected readonly query = signal('');
  private readonly terms = computed(() =>
    this.query().trim().toLowerCase().split(/\s+/).filter(Boolean),
  );
  protected readonly filtered = computed(
    () => !!(this.workspace() || this.agent() || this.status() || this.terms().length),
  );
  private readonly scopedItems = computed(() => {
    const terms = this.terms();
    return this.overview().items.filter(
      (item) =>
        (!this.workspace() || this.workspace() === item.workspaceId) &&
        (!this.agent() || this.agent() === item.agentType) &&
        (!terms.length || this.matchesName(item, terms)),
    );
  });
  // Quick views and individual statuses share one filter. Counts respect the other filters.
  protected readonly viewItems = computed(() => {
    const items = this.scopedItems();
    return {
      '': items,
      unread: items.filter((item) => this.isUnread(item)),
      todo: items.filter((i) => i.group === 'attention' || i.group === 'review'),
      active: items.filter((i) => i.group === 'running'),
    };
  });
  private readonly matchingItems = computed(() => {
    const status = this.status();
    return status === '' || status === 'unread' || status === 'todo' || status === 'active'
      ? this.viewItems()[status]
      : this.scopedItems().filter((item) => item.status === status);
  });
  protected readonly matchingUnreadKeys = computed(() =>
    this.matchingItems().filter((item) => this.isUnread(item)).map((item) => item.key),
  );
  protected readonly readLabel = computed(() => {
    const status = this.status();
    const scoped = this.workspace() || this.agent() || this.terms().length || (status && status !== 'unread');
    return scoped ? 'workCenter.markResultsRead' : 'workCenter.markAllRead';
  });
  protected readonly matches = computed(() => {
    const items = this.matchingItems();
    return new Map(
      this.groups.map((group) => [group, items.filter((item) => item.group === group)]),
    );
  });
  protected isUnread(item: WorkItem): boolean {
    return isUnreadWorkItem(item, this.viewed());
  }
  protected readonly groupUnread = computed(() => {
    const counts = new Map<WorkGroup, number>();
    for (const [group, rows] of this.matches()) {
      counts.set(group, rows.filter((row) => this.isUnread(row)).length);
    }
    return counts;
  });
  protected readonly count = computed(() => this.matchingItems().length);
  // Each filter starts with all matches visible. Only the unfiltered view is saved.
  private savedCollapsed = readCollapsedGroups();
  protected readonly collapsed = linkedSignal(() => {
    this.workspace();
    this.agent();
    this.status();
    this.terms();
    return this.filtered() ? new Set<WorkGroup>() : this.savedCollapsed;
  });

  constructor() {
    // Live updates can remove a focused row or retry button. Keep navigation
    // inside the dialog without arming a different action for the Enter key.
    afterEveryRender(() => {
      if (!(this.lastFocused instanceof HTMLElement) || this.lastFocused.isConnected) return;
      this.lastFocused = null;
      const dialog = this.dialog()?.nativeElement;
      if (dialog?.isConnected && dialog.ownerDocument.activeElement === dialog.ownerDocument.body) {
        dialog.focus({ preventScroll: true });
      }
    });
  }

  ngOnDestroy(): void {
    window.clearInterval(this.timer);
  }

  protected label(status: WorkStatus): string {
    if (status === 'WAITING_RESTORE') return 'restore.waiting';
    if (status === 'RESTORE_FAILED') return 'workCenter.restoreFailed';
    if (status === 'TIMEOUT') return 'workCenter.timeout';
    return status === 'REVIEW' ? 'workCenter.review' : TERMINAL_STATUS_META[status].labelKey;
  }

  protected nextStep(item: WorkItem): string {
    switch (item.status) {
      case 'WAITING_INPUT':
        return 'workCenter.question';
      case 'WAITING_APPROVAL':
        return 'workCenter.approval';
      case 'REVIEW':
        return 'workCenter.verify';
      case 'RESTORE_FAILED':
        return 'workCenter.openToRetry';
      default:
        return 'workCenter.inspect';
    }
  }

  protected show(status: string): void {
    this.status.set(status);
    this.list()?.nativeElement.scrollTo?.(0, 0);
  }

  protected toggleGuide(): void {
    this.guide.update((open) => !open);
    this.list()?.nativeElement.scrollTo?.(0, 0);
  }

  protected duration(since: number): string {
    const minutes = Math.floor(Math.max(0, this.now() - since) / 60_000);
    const [minute, hour, day] = this.units();
    if (!minutes) return '<' + minute.format(1);
    if (minutes < 60) return minute.format(minutes);
    if (minutes < 1440) return hour.format(Math.floor(minutes / 60));
    return day.format(Math.floor(minutes / 1440));
  }

  protected toggle(group: WorkGroup): void {
    const next = new Set(this.collapsed());
    if (next.has(group)) next.delete(group);
    else next.add(group);
    this.collapsed.set(next);
    if (this.filtered()) return;
    this.savedCollapsed = next;
    try {
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...next]));
    } catch {
      // Keep the current choice when storage is disabled or full.
    }
  }

  private matchesName(item: WorkItem, terms: string[]): boolean {
    const text = [item.workspaceName, item.title, item.terminalName, this.agents[item.agentType]]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  }
  protected search(value: string) {
    this.query.set(value);
    this.list()?.nativeElement.scrollTo?.(0, 0);
  }
  protected toggleSearch(open = !this.searching()) {
    this.searching.set(open);
    if (!open) {
      this.search('');
      this.searchButton()?.nativeElement.focus({ preventScroll: true });
      return;
    }
    afterNextRender(() => this.searchBox()?.nativeElement.focus(), { injector: this.injector });
  }
  protected reset(): void {
    this.project.set({ id: '', name: '' });
    this.agent.set('');
    this.status.set('');
    this.search('');
    if (this.searching()) this.searchBox()?.nativeElement.focus();
  }

  protected openProject(): void {
    if (!this.currentProject()) return;
    // The flyout is destroyed as the project dialog mounts. Keep a live return target.
    this.anchor().focus({ preventScroll: true });
    this.projectRequested.emit();
  }

  protected switchProject(): void {
    const target = this.alternate();
    if (!target) return;
    this.anchor().focus({ preventScroll: true });
    this.switchRequested.emit(target);
  }

  protected close(): void {
    this.anchor().focus({ preventScroll: true });
    this.dismissed.emit();
  }

  protected navigate(event: KeyboardEvent): void {
    if (
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.target instanceof HTMLSelectElement
    )
      return;
    const editing = event.target instanceof HTMLInputElement;
    if (!editing && event.key === '/') {
      event.preventDefault();
      event.stopPropagation();
      this.toggleSearch(true);
      return;
    }
    if (event.key === 'Escape' && this.searching()) {
      event.preventDefault();
      event.stopPropagation();
      this.toggleSearch(false);
      return;
    }
    if (event.key === 'Escape' && this.guide()) {
      event.preventDefault();
      event.stopPropagation();
      this.toggleGuide();
      return;
    }
    if (editing && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const list = this.list()?.nativeElement;
    if (!list) return;
    // When nothing is expanded, move to a group instead of changing a project filter.
    const items = list.querySelectorAll<HTMLButtonElement>('.work-item');
    const rows = Array.from(
      items.length ? items : list.querySelectorAll<HTMLButtonElement>('.group-label'),
    );
    if (!rows.length) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target as HTMLElement;
    if (target.matches('.group-label[aria-expanded=true]') && event.key === 'ArrowDown') {
      const first = target.parentElement?.querySelector<HTMLButtonElement>('.work-item');
      if (first) {
        first.focus({ preventScroll: true });
        first.scrollIntoView?.({ block: 'nearest' });
        return;
      }
    }
    const current = rows.indexOf(target as HTMLButtonElement);
    const last = rows.length - 1;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowUp'
            ? current <= 0
              ? last
              : current - 1
            : (current + 1) % rows.length;
    rows[next].focus({ preventScroll: true });
    rows[next].scrollIntoView?.({ block: 'nearest' });
  }
}
