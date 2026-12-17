import {
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import { createId } from '../core/models/identifiers';
import {
  COMMON_ACTION_CATEGORIES,
  COMMON_ACTION_STATUS_LABELS,
  MAX_ACTION_ENVIRONMENT_VARIABLES,
  MAX_ACTION_ENVIRONMENT_VALUE_LENGTH,
  commonActionCategory,
  commonActionSignature,
  commonActionState,
  commonActionTerminal,
  relativeActionDirectory,
  type CommonActionState,
} from '../core/models/common-action';
import type {
  CommonAction,
  CommonActionCategory,
  Workspace,
} from '../core/models/workspace.models';
import {
  CommonActionsService,
  validateCommonAction,
} from '../core/services/common-actions.service';
import { writeClipboardText } from '../core/services/clipboard-text';
import { hasBackend, isTauriRuntime } from '../core/services/tauri-runtime';
import { DirectoryPickerService } from '../core/services/directory-picker.service';
import { IconComponent } from '../shared/icon/icon';
import { CommonActionsSortDirective, type ActionMove } from './common-actions-sort';

const LAYOUT_KEY = 'termexo.common-actions.layout.v1';

function compactLayout(): boolean {
  try {
    return localStorage.getItem(LAYOUT_KEY) !== 'details';
  } catch {
    return true;
  }
}

@Component({
  selector: 'app-common-actions-dialog',
  imports: [FormsModule, IconComponent, CommonActionsSortDirective],
  templateUrl: './common-actions-dialog.html',
  styleUrl: './common-actions-dialog.scss',
})
export class CommonActionsDialogComponent {
  readonly workspace = input.required<Workspace>();
  readonly readOnly = input(false);
  readonly recognitionRequested = output<{ workspaceId: string; terminalId: string }>();
  readonly terminalRequested = output<string>();
  readonly agentRequested = output<void>();
  readonly recognitionAgentRequested = output<string>();
  protected readonly actions = inject(CommonActionsService);
  protected readonly available = hasBackend();
  protected readonly canPickDirectory = isTauriRuntime();
  private readonly directoryPicker = inject(DirectoryPickerService);
  protected readonly selectingDirectory = signal(false);
  protected readonly environmentRows = signal<{ name: string; value: string }[]>([]);
  protected readonly maxEnvironmentVariables = MAX_ACTION_ENVIRONMENT_VARIABLES;
  protected readonly maxEnvironmentValueLength = MAX_ACTION_ENVIRONMENT_VALUE_LENGTH;
  protected readonly categories = COMMON_ACTION_CATEGORIES;
  protected readonly statusLabels = COMMON_ACTION_STATUS_LABELS;
  protected readonly statusOptions = Object.entries(COMMON_ACTION_STATUS_LABELS) as [
    CommonActionState,
    string,
  ][];
  protected readonly search = signal('');
  protected readonly compact = signal(compactLayout());
  protected readonly moreId = signal('');
  protected readonly sortFeedback = signal<{ id: string; message: string } | null>(null);
  protected readonly category = signal<CommonActionCategory | 'all'>('all');
  protected readonly status = signal<CommonActionState | 'active' | 'all'>('all');
  protected readonly filtersActive = computed(() =>
    this.search().trim() !== '' || this.category() !== 'all' || this.status() !== 'all',
  );
  protected readonly removeId = signal('');
  protected readonly discarding = signal(false);
  protected readonly editorChanged = signal(false);
  protected readonly saving = signal(false);
  protected readonly invalidSave = signal(false);
  protected readonly categoryIcons: Record<CommonActionCategory, string> = {
    develop: 'server', test: 'check', build: 'package', quality: 'shield', tools: 'wrench', custom: 'command',
  };
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private editorOpener: HTMLElement | null = null;
  private lastField: HTMLElement | null = null;
  private readonly resumeEditing = viewChild<ElementRef<HTMLButtonElement>>('resumeEditing');
  protected readonly pending = signal<{ id: string; label: string } | null>(null);
  protected readonly error = signal('');
  protected readonly editor = signal<CommonAction | null>(null);
  protected readonly editingSuggestionId = signal<string | null>(null);
  protected readonly activeTab = signal<'saved' | 'suggestions'>('saved');
  protected readonly message = signal('');
  protected readonly importJson = signal('');
  protected readonly agentId = signal('');
  protected readonly review = computed(() => this.actions.reviews()[this.workspace().id]);
  protected readonly savedRows = computed(() =>
    (this.workspace().commonActions ?? []).map((action) => {
      const terminal = commonActionTerminal(action, this.workspace().terminals);
      const state = commonActionState(terminal);
      return {
        action,
        category: commonActionCategory(action),
        state,
        hasConsole: !!terminal,
        active: state === 'starting' || state === 'running',
      };
    }),
  );
  protected readonly runningCount = computed(
    () => this.savedRows().filter((row) => row.active).length,
  );
  protected readonly failedCount = computed(
    () => this.savedRows().filter((row) => row.state === 'failed').length,
  );
  protected readonly filteredRows = computed(() => {
    const words = this.search().trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return this.savedRows().filter(({ action, state, active, category }) => {
      const text = [
        action.name,
        action.command,
        action.workingDirectory,
        action.description,
        this.categoryLabel(action),
        ...this.environmentNames(action),
      ]
        .join(' ')
        .toLocaleLowerCase();
      return (
        (this.category() === 'all' || this.category() === category) &&
        (this.status() === 'all' || this.status() === state || (this.status() === 'active' && active)) &&
        words.every((word) => text.includes(word))
      );
    });
  });
  private readonly checkedEditor = computed(() => {
    const draft = this.editor();
    if (!draft) return null;
    try {
      const value = validateCommonAction({ ...draft, environment: this.editorEnvironment() });
      return { value, error: '' };
    } catch (error) {
      return { value: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
  protected readonly editorError = computed(() => this.checkedEditor()?.error ?? '');
  protected readonly mergeTarget = computed(() => {
    const value = this.checkedEditor()?.value;
    if (!value || this.editingSuggestionId()) return undefined;
    const key = commonActionSignature(value);
    return this.workspace().commonActions?.find(
      (item) => item.id !== this.editor()?.id && commonActionSignature(item) === key,
    );
  });
  private readonly editorName = viewChild<ElementRef<HTMLInputElement>>('editorName');
  protected readonly selectedCount = computed(
    () => this.review()?.suggestions.filter((item) => item.selected).length ?? 0,
  );
  protected readonly busy = computed(() =>
    this.readOnly() || this.saving() || !!this.pending() || this.actions.busy().has(this.workspace().id),
  );
  protected readonly sortOrder = computed(() =>
    this.busy() || this.editor() || this.removeId() ? [] : this.filteredRows().map(({ action }) => action.id),
  );
  protected readonly agents = computed(() =>
    this.workspace().terminals.filter(
      (item) =>
        item.agentType !== 'shell' &&
        item.agentType !== 'antigravity' &&
        !item.commonActionId && !item.accountLogin &&
        ['IDLE', 'COMPLETED'].includes(item.status),
    ),
  );

  protected readonly selectedAgent = computed(() =>
    this.agents().find((agent) => agent.id === this.agentId()) ?? this.agents()[0],
  );

  constructor() {
    effect((onCleanup) => {
      if (!this.sortFeedback()) return;
      const timeout = setTimeout(() => this.sortFeedback.set(null), 1800);
      onCleanup(() => clearTimeout(timeout));
    });
    effect((onCleanup) => {
      if (!this.message()) return;
      const timeout = setTimeout(() => this.message.set(''), 3600);
      onCleanup(() => clearTimeout(timeout));
    });
    let displayedStage = '';
    effect(() => {
      const review = this.review();
      const stage = review && `${review.requestId}:${review.waiting}`;
      if (review && stage !== displayedStage) {
        displayedStage = stage!;
        this.activeTab.set('suggestions');
      }
    });
    effect(() => {
      const input = this.editorName()?.nativeElement;
      if (input) input.focus();
    });
    effect(() => this.resumeEditing()?.nativeElement.focus());
    let previousWorkspaceId = '';
    effect(() => {
      const workspaceId = this.workspace().id;
      if (workspaceId === previousWorkspaceId) return;
      previousWorkspaceId = workspaceId;
      this.editor.set(null);
      this.removeId.set('');
      this.discarding.set(false);
      this.error.set('');
      this.agentId.set('');
      this.importJson.set('');
      this.editingSuggestionId.set(null);
      this.activeTab.set(this.review() ? 'suggestions' : 'saved');
      this.message.set('');
      this.sortFeedback.set(null);
      this.clearFilters();
      this.pending.set(null);
    });
  }

  protected async perform(operation: () => Promise<unknown>): Promise<boolean> {
    const workspaceId = this.workspace().id;
    this.error.set('');
    this.message.set('');
    try {
      await operation();
      return this.workspace().id === workspaceId;
    } catch (error) {
      if (this.workspace().id === workspaceId)
        this.error.set(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  protected recognize(): void {
    if (this.review()?.waiting || this.busy()) return;
    this.error.set('');
    this.message.set('');
    const terminalId = this.selectedAgent()?.id;
    if (!terminalId) return;
    this.importJson.set('');
    this.activeTab.set('suggestions');
    this.recognitionRequested.emit({ workspaceId: this.workspace().id, terminalId });
  }

  protected add(ide = false): void {
    this.error.set('');
    this.editingSuggestionId.set(null);
    this.showEditor({
      id: createId(),
      name: ide ? '打开 IDE' : '',
      command: ide ? 'code .' : '',
      workingDirectory: this.workspace().projectPath,
      description: ide
        ? '使用 VS Code 打开项目；可将 code 替换为 cursor、idea 等已安装的 IDE 命令。'
        : '',
      category: ide ? 'tools' : 'custom',
    });
  }

  protected patchEditor(patch: Partial<CommonAction>): void {
    this.editorChanged.set(true);
    this.editor.update((item) => (item ? { ...item, ...patch } : null));
  }

  private showEditor(action: CommonAction): void {
    if (this.busy()) return;
    this.lastField = null;
    this.editorOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.message.set('');
    this.error.set('');
    this.removeId.set('');
    this.discarding.set(false);
    this.invalidSave.set(false);
    this.editorChanged.set(false);
    this.environmentRows.set(Object.entries(action.environment ?? {}).map(([name, value]) => ({ name, value })));
    this.editor.set({ ...action });
  }

  protected rememberField(event: FocusEvent): void {
    if (event.target instanceof HTMLElement && event.target.matches('input,select,textarea')) {
      this.lastField = event.target;
    }
  }

  protected continueEditing(): void {
    this.discarding.set(false);
    requestAnimationFrame(() => {
      if (this.lastField?.isConnected) this.lastField.focus();
      else this.editorName()?.nativeElement.focus();
    });
  }

  protected closeEditor(force = false): void {
    if (this.saving()) return;
    if (!force && this.editorChanged()) {
      this.discarding.set(true);
      return;
    }
    this.finishEditing();
    this.error.set('');
  }

  private finishEditing(): void {
    this.editor.set(null);
    this.editingSuggestionId.set(null);
    this.discarding.set(false);
    this.environmentRows.set([]);
    const opener = this.editorOpener;
    this.editorOpener = null;
    this.lastField = null;
    requestAnimationFrame(() => {
      if (!this.editor() && opener?.isConnected) opener.focus({ preventScroll: true });
    });
  }

  protected switchTab(tab: 'saved' | 'suggestions'): void {
    this.moreId.set('');
    this.removeId.set('');
    this.activeTab.set(tab);
  }

  protected setCompact(value: boolean): void {
    this.compact.set(value);
    this.removeId.set('');
    this.moreId.set('');
    try {
      localStorage.setItem(LAYOUT_KEY, value ? 'compact' : 'details');
    } catch {
      // A client without local storage can still switch layouts for this window.
    }
  }

  protected async moveAction({ id, targetId, handle }: ActionMove): Promise<void> {
    const ids = this.sortOrder();
    if (id === targetId || !ids.includes(id) || !ids.includes(targetId)) return;
    const workspaceId = this.workspace().id;
    const name = this.actionName(id);
    const scope = this.filtersActive() ? '筛选结果的' : '';
    this.moreId.set('');
    this.sortFeedback.set(null);
    if (await this.perform(() => this.actions.reorder(workspaceId, ids, id, targetId))) {
      this.sortFeedback.set({ id, message: `“${name}”已移至${scope}第 ${ids.indexOf(targetId) + 1} 位。` });
    }
    requestAnimationFrame(() => {
      if (!handle.isConnected || this.workspace().id !== workspaceId) return;
      if (document.activeElement === document.body || document.activeElement === handle) {
        handle.focus({ preventScroll: true });
        handle.closest<HTMLElement>('[data-action-id]')?.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  protected toggleStatus(status: 'active' | 'failed'): void {
    this.removeId.set('');
    this.status.set(this.status() === status ? 'all' : status);
  }

  @HostListener('keydown', ['$event'])
  protected onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.defaultPrevented) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (this.editor()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (this.discarding()) this.continueEditing();
        else this.closeEditor();
      } else if (modifier && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!this.discarding()) void this.save();
      }
      return;
    }
    if (event.key === 'Escape' && this.removeId()) {
      event.preventDefault();
      this.removeId.set('');
    } else if (event.key === 'Escape' && this.moreId()) {
      event.preventDefault();
      this.moreId.set('');
    } else if (modifier && event.key.toLowerCase() === 'f' && this.searchInput()) {
      event.preventDefault();
      this.searchInput()?.nativeElement.select();
    }
  }

  protected addEnvironment(): void {
    if (this.environmentRows().length < MAX_ACTION_ENVIRONMENT_VARIABLES)
      this.environmentRows.update((rows) => [...rows, { name: '', value: '' }]);
  }

  protected patchEnvironment(index: number, patch: { name?: string; value?: string }): void {
    this.editorChanged.set(true);
    this.environmentRows.update((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }

  protected removeEnvironment(index: number): void {
    this.editorChanged.set(true);
    this.environmentRows.update((rows) => rows.filter((_, i) => i !== index));
  }

  protected environmentNames(action: CommonAction): string[] {
    return Object.keys(action.environment ?? {});
  }

  protected environmentEntries(action: CommonAction): { name: string; value: string }[] {
    return Object.entries(action.environment ?? {}).map(([name, value]) => ({ name, value }));
  }

  private editorEnvironment(): Record<string, string> {
    const entries = this.environmentRows().filter((row) => row.name || row.value)
      .map((row) => [row.name.trim(), row.value] as const);
    if (new Set(entries.map(([name]) => name)).size !== entries.length)
      throw new Error('环境变量名不能重复。');
    return Object.fromEntries(entries);
  }

  protected async selectWorkingDirectory(): Promise<void> {
    const draft = this.editor();
    if (!draft || this.selectingDirectory()) return;
    const workspaceId = this.workspace().id;
    this.selectingDirectory.set(true);
    this.error.set('');
    try {
      const path = await this.directoryPicker.select(draft.workingDirectory, '选择命令工作目录');
      if (path && this.workspace().id === workspaceId && this.editor()?.id === draft.id)
        this.patchEditor({ workingDirectory: path });
    } catch (error) {
      if (this.workspace().id === workspaceId && this.editor()?.id === draft.id)
        this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.selectingDirectory.set(false);
    }
  }

  protected async save(): Promise<void> {
    const current = this.editor();
    if (!current || this.busy() || this.selectingDirectory()) return;
    this.invalidSave.set(true);
    const value = this.checkedEditor()?.value;
    if (!value) return;
    this.saving.set(true);
    try {
      await this.saveEditor({ ...value, id: current.id });
    } finally {
      this.saving.set(false);
    }
  }

  private async saveEditor(draft: CommonAction): Promise<void> {
    if (this.editingSuggestionId()) {
      if (
        await this.perform(async () => {
          this.actions.editSuggestion(this.workspace().id, this.editingSuggestionId()!, {
            ...draft, environment: draft.environment ?? {},
          });
        })
      ) {
        this.finishEditing();
        this.message.set('建议已更新，确认添加后才会保存。');
      }
      return;
    }
    let retained: string | undefined;
    const editing = this.isEditing();
    if (await this.perform(async () => {
      retained = await this.actions.save(this.workspace().id, draft);
    })) {
      this.finishEditing();
      this.activeTab.set('saved');
      this.clearFilters();
      this.message.set(retained
        ? (editing ? `已合并重复操作，保留“${retained}”。` : `“${retained}”已存在，未重复添加。`)
        : `已保存“${draft.name}”。`);
    }
  }

  protected async confirm(): Promise<void> {
    if (this.busy() || this.editor() || !this.selectedCount()) return;
    const selected = this.selectedCount();
    let count = 0;
    if (
      await this.perform(async () => {
        count = await this.actions.confirm(this.workspace().id);
      })
    ) {
      this.activeTab.set('saved');
      this.clearFilters();
      if (!count) this.message.set('所选操作已存在，未重复添加。');
      else if (selected > count) this.message.set(`已添加 ${count} 项操作，跳过 ${selected - count} 项重复操作。`);
      else this.message.set(`已添加 ${count} 项操作，可在列表中启动。`);
    }
  }

  protected importSuggestions(): void {
    this.error.set('');
    try {
      this.actions.propose(this.workspace().id, this.review()!.requestId, this.importJson());
      this.importJson.set('');
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
  }

  protected async run(id: string, restart = false): Promise<void> {
    const name = this.actionName(id);
    await this.execute(
      id,
      restart ? '重启中…' : '启动中…',
      () => this.actions.run(this.workspace().id, id, restart),
      `“${name}”${restart ? '已重启' : '已启动'}，可打开控制台查看输出。`,
    );
  }

  protected async togglePin(action: CommonAction): Promise<void> {
    if (this.readOnly() || this.busy()) return;
    const pinned = !action.pinned;
    await this.execute(
      action.id, '保存中…',
      () => this.actions.setPinned(this.workspace().id, action.id, pinned),
      pinned ? `已将“${action.name}”固定到工作台底部。` : `已取消固定“${action.name}”。`,
    );
  }

  protected async stop(id: string): Promise<void> {
    await this.execute(
      id,
      '停止中…',
      () => this.actions.stop(this.workspace().id, id),
      `“${this.actionName(id)}”已停止。`,
    );
  }

  protected async remove(id: string): Promise<void> {
    if (this.busy() || this.removeId() !== id) return;
    this.removeId.set('');
    const name = this.actionName(id);
    if (await this.perform(() => this.actions.remove(this.workspace().id, id)))
      this.message.set(`已移除“${name}”的入口，已有终端仍保留。`);
  }

  protected edit(action: CommonAction): void {
    this.error.set('');
    this.editingSuggestionId.set(null);
    this.showEditor(action);
  }

  protected editSuggestion(action: CommonAction): void {
    this.editingSuggestionId.set(action.id);
    this.showEditor(action);
  }

  protected selectAll(selected: boolean): void {
    for (const item of this.review()?.suggestions ?? []) {
      this.actions.editSuggestion(this.workspace().id, item.id, { selected });
    }
  }

  protected relativeDirectory(path: string): string {
    return relativeActionDirectory(path, this.workspace().projectPath);
  }

  protected categoryLabel(action: CommonAction): string {
    return this.categories.find((item) => item.value === commonActionCategory(action))!.label;
  }

  protected clearFilters(): void {
    this.removeId.set('');
    this.moreId.set('');
    this.search.set('');
    this.category.set('all');
    this.status.set('all');
  }

  protected duplicate(action: CommonAction): void {
    this.error.set('');
    this.editingSuggestionId.set(null);
    this.showEditor({
      ...action,
      id: createId(),
      name: `${action.name.slice(0, 95)} 副本`,
      terminalId: undefined,
    });
  }

  protected async copyCommand(action: CommonAction): Promise<void> {
    if (await this.perform(() => writeClipboardText(action.command)))
      this.message.set(`已复制“${action.name}”的命令。`);
  }

  private actionName(id: string): string {
    return this.workspace().commonActions?.find((item) => item.id === id)?.name ?? '操作';
  }

  private async execute(
    id: string,
    label: string,
    operation: () => Promise<unknown>,
    message: string,
  ): Promise<void> {
    if (this.pending() || this.busy()) return;
    const pending = { id, label };
    this.pending.set(pending);
    try {
      if (await this.perform(operation)) this.message.set(message);
    } finally {
      if (this.pending() === pending) this.pending.set(null);
    }
  }

  protected isEditing(): boolean {
    return !!this.workspace().commonActions?.some((item) => item.id === this.editor()?.id);
  }

  protected console(action: CommonAction): void {
    const terminal = commonActionTerminal(action, this.workspace().terminals);
    if (terminal) {
      this.terminalRequested.emit(terminal.id);
    }
  }
}
