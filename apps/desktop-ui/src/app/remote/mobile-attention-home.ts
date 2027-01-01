import {
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import '../core/i18n/mobile-attention.i18n';
import '../core/i18n/delivery.i18n';
import { registerTranslations } from '../core/i18n/i18n.service';
import { WORK_CENTER_TRANSLATIONS } from '../core/i18n/work-center.i18n';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { AGENT_ICONS, AGENT_LABELS } from '../core/models/workspace.models';
import type { WorkItem, WorkOverview } from '../core/models/work-center';
import { AppStateService } from '../core/services/app-state.service';
import { TodoService } from '../core/services/todo.service';
import { WorkbenchPreferencesService } from '../core/services/workbench-preferences.service';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { IconComponent } from '../shared/icon/icon';
import { AttentionCardComponent } from '../work-center/attention-card';
import { CrossWorkspacePeekComponent } from '../work-center/cross-workspace-peek';
import { peekTarget, workStatusLabel, workTerminal } from '../work-center/work-terminal';
import { RemoteConnectionBadgeComponent } from './remote-connection-badge';

registerTranslations(WORK_CENTER_TRANSLATIONS);

@Component({
  selector: 'app-mobile-attention-home',
  imports: [
    DatePipe,
    TranslatePipe,
    IconComponent,
    RemoteConnectionBadgeComponent,
    AttentionCardComponent,
    CrossWorkspacePeekComponent,
  ],
  templateUrl: './mobile-attention-home.html',
  styleUrl: './mobile-attention-home.scss',
})
export class MobileAttentionHomeComponent {
  readonly overview = input.required<WorkOverview>();
  readonly loading = input(false);
  readonly problem = input(false);
  readonly retry = output<void>();
  readonly browse = output<void>();
  readonly enter = output<{ id: string; workspaceId: string; runtimeRevision: number }>();
  protected readonly remote = inject(RemoteConnectionService);
  protected readonly preferences = inject(WorkbenchPreferencesService);
  private readonly state = inject(AppStateService);
  private readonly todos = inject(TodoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroll');
  private lastOffset = 0;
  protected readonly hostName = window.location.host;
  protected readonly labels = AGENT_LABELS;
  protected readonly icons = AGENT_ICONS;
  protected readonly status = workStatusLabel;
  protected readonly items = computed(() =>
    this.overview().items.filter((item) => item.group === 'attention' || item.group === 'review'),
  );
  protected readonly groups = computed(() =>
    (['attention', 'review'] as const)
      .map((group) => ({
        group,
        rows: this.items().filter((row) => row.group === group),
      }))
      .filter((group) => group.rows.length),
  );
  protected readonly key = signal<string | null>(null);
  protected readonly selected = computed(() =>
    this.items().find((item) => item.key === this.key()),
  );
  protected readonly terminal = computed(() => {
    const selected = this.selected();
    return selected && workTerminal(selected, this.state.workspaces(), this.todos.snapshots());
  });
  protected readonly preview = computed(() => {
    const item = this.selected();
    const terminal = this.terminal();
    if (item && terminal)
      return peekTarget({ id: item.workspaceId, name: item.workspaceName }, terminal);
    return undefined;
  });
  protected readonly screen = signal(false);
  protected readonly task = computed(() => {
    const selected = this.selected();
    if (!selected || selected.destination.kind !== 'task') return null;
    return this.todos.findTaskAcrossWorkspaces({
      workspaceId: selected.workspaceId,
      taskId: selected.destination.id,
    });
  });

  protected show(item: WorkItem): void {
    this.lastOffset = this.scroller()?.nativeElement.scrollTop ?? 0;
    this.key.set(item.key);
    this.screen.set(false);
    requestAnimationFrame(() =>
      this.host.nativeElement.querySelector<HTMLElement>('.back')?.focus(),
    );
  }

  @HostListener('keydown.escape')
  protected back(): void {
    const key = this.key();
    if (!key) return;
    this.key.set(null);
    this.screen.set(false);
    requestAnimationFrame(() => {
      const list = this.scroller()?.nativeElement;
      if (!list) return;
      list.scrollTop = this.lastOffset;
      Array.from(list.querySelectorAll<HTMLButtonElement>('[data-key]'))
        .find((row) => row.dataset['key'] === key)
        ?.focus({ preventScroll: true });
    });
  }

  protected enterTerminal(): void {
    const target = this.preview();
    if (!target || this.remote.readOnly() || this.remote.disconnected()) return;
    this.enter.emit({
      id: target.terminalId,
      workspaceId: target.workspaceId,
      runtimeRevision: target.runtimeRevision,
    });
  }
}
