import {
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';

import { writeClipboardText } from '../core/services/clipboard-text';
import { I18nService, registerTranslations } from '../core/i18n/i18n.service';
import { TranslatePipe } from '../core/i18n/translate.pipe';
import { PROJECT_PREVIEW_TRANSLATIONS } from './project-preview.i18n';
import {
  codePosition,
  codeReference,
  previewUrl,
  ProjectPreviewService,
  type ProjectPreviewSession,
} from '../core/services/project-preview.service';
import { markdownAnchor, renderMarkdown } from './markdown-preview';
import { installPreviewRefresh } from './preview-auto-refresh';
import { codeLanguage, highlightCode } from './code-highlight';
import { codeFolds, foldedView, type CodeFold } from './code-folding';
import { sourceEdit, SourceHistory, type SourceEdit } from './source-history';
import { shortcutKeys } from '../core/models/workbench-shortcuts';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import '../core/i18n/workbench-preferences.i18n';
import { runtimeMode } from '../core/services/tauri-runtime';
import { isDevelopmentAddress, previewWebAddress } from '../core/models/preview-address';
import { DevelopmentPreviewComponent } from './development-preview';
import { PreviewPathComponent } from './preview-path';
import { FileActionsComponent, fileMenu, type FileMenu } from './file-actions';
import {
  agentReference,
  selectionLines,
  type FileInsertion,
  type ReferenceTarget,
} from './file-reference';
import { IconComponent } from '../shared/icon/icon';
import { AnchoredMenuDirective } from '../shared/anchored-menu.directive';
import { PaneResizerComponent } from '../shared/pane-resizer';
import {
  CODE_LINE_HEIGHT,
  findPreviewMatches,
  parsePreviewAddress,
  previewBreadcrumbs,
  previewFilename,
  previewParentPath,
  previewMatchMarkup,
  previewOffset,
  relativePreviewPath,
} from './preview-navigation';

registerTranslations(PROJECT_PREVIEW_TRANSLATIONS);

@Component({
  selector: 'app-project-preview-panel',
  imports: [
    FormsModule,
    IconComponent,
    AnchoredMenuDirective,
    TranslatePipe,
    FileActionsComponent,
    DevelopmentPreviewComponent,
    PreviewPathComponent,
    PaneResizerComponent,
  ],
  templateUrl: './project-preview-panel.html',
  styleUrl: './project-preview-panel.scss',
  host: {
    '(keydown)': 'handleKeydown($event)',
    '(window:beforeunload)': 'beforeUnload($event)',
  },
})
export class ProjectPreviewPanelComponent {
  readonly session = input<ProjectPreviewSession | null>(null);
  readonly inWorkspace = input(true);
  readonly focused = input(true);
  readonly projectTreeAvailable = input(true);
  readonly revealRequested = output<void>();
  readonly preferencesRequested = output<void>();
  readonly target = input<ReferenceTarget | null>(null);
  readonly insertRequested = output<FileInsertion>();
  protected readonly menu = signal<FileMenu | null>(null);
  protected readonly copyOpen = signal(false);
  protected readonly copyActions = computed(() => {
    const markdown = this.preview.file()?.kind === 'markdown';
    const all = { kind: 'all', label: markdown ? 'preview.copyAllSource' : 'preview.copyAllCode', icon: 'file-code' } as const;
    return markdown && !this.sourceMode() ? [all] : [
      all,
      { kind: 'location', label: 'preview.copyLocation', icon: 'locate' },
      { kind: 'quote', label: 'preview.copyQuote', icon: 'link' },
    ] as const;
  });
  private readonly previewService = inject(ProjectPreviewService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly i18n = inject(I18nService);
  protected get preview() {
    return this.session() ?? this.previewService;
  }
  protected readonly editor = computed(() =>
    (this.session() ?? this.previewService.activeTab?.())?.editor,
  );
  protected readonly source = computed(() =>
    this.editor()?.draft() ?? this.preview.file()?.content ?? '',
  );
  private readonly confirmation = viewChild<ElementRef<HTMLDialogElement>>('confirmation');
  protected readonly browserId = computed(
    () => `preview-file-browser-${this.session()?.id ?? 'active'}`,
  );
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly development = viewChild(DevelopmentPreviewComponent);
  protected readonly browserDemo = runtimeMode() === 'preview';
  protected readonly developmentUrl = computed(() =>
    runtimeMode() !== 'desktop' && isDevelopmentAddress(this.preview.url())
      ? this.preview.url()
      : '',
  );
  private readonly code = viewChild<ElementRef<HTMLTextAreaElement>>('codeText');
  private readonly codeBody = viewChild<ElementRef<HTMLElement>>('codeBody');
  protected readonly codeLineHeight = CODE_LINE_HEIGHT;
  protected readonly codePaddingTop = 12;
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private readonly lineInput = viewChild<ElementRef<HTMLInputElement>>('lineInput');
  private readonly webFrame = viewChild<ElementRef<HTMLIFrameElement>>('webFrame');
  private readonly markdownDocument = viewChild<ElementRef<HTMLElement>>('markdownDocument');
  protected readonly address = signal('');
  protected readonly currentAddress = computed(
    () =>
      this.preview.url() ||
      this.preview.file()?.path ||
      this.preview.failedPath() ||
      this.preview.directory()?.path ||
      '',
  );
  protected readonly fileFilter = signal('');
  protected readonly findOpen = signal(false);
  protected readonly findQuery = signal('');
  protected readonly matchCase = signal(false);
  protected readonly matchIndex = signal(-1);
  protected readonly lineOpen = signal(false);
  protected readonly lineValue = signal('');
  protected readonly imageActualSize = signal(false);
  protected readonly browserOpen = signal(true);
  protected readonly documentMode = signal<'preview' | 'source' | 'split'>('preview');
  protected readonly sourcePercent = signal(50);
  protected readonly splitAxes = ['columns', 'rows'] as const;
  protected readonly sourceMode = computed(() => this.documentMode() !== 'preview');
  protected readonly message = signal('');
  protected readonly selectionCopied = signal(false);
  private copyTimer?: number;
  protected readonly frameStateKey = signal<'webLoading' | 'webReloading' | 'webLoaded' | 'webError'>('webLoading');
  protected readonly frameState = computed(() => this.i18n.t(`preview.${this.frameStateKey()}`));
  protected readonly media = signal('');
  protected readonly mediaFrame = signal<SafeResourceUrl | null>(null);
  protected readonly frame = computed(() =>
    this.preview.url() && !this.developmentUrl()
      ? this.sanitizer.bypassSecurityTrustResourceUrl(this.preview.url())
      : null,
  );
  protected readonly markdown = computed(() => renderMarkdown(this.source()));
  protected readonly shortcuts = inject(WorkbenchShortcutsService);
  private readonly lines = computed(() => this.source().split('\n'));
  private readonly blocks = computed(() => codeFolds(this.lines()));
  private readonly folded = signal<CodeFold[]>([]);
  private history = new SourceHistory();
  private historySource = '';
  protected readonly view = computed(() => foldedView(this.source(), this.lines(), this.folded()));
  private readonly firstRow = signal(0);
  private readonly colorPage = computed(() => Math.floor(this.firstRow() / 128) * 128);
  protected readonly foldButtons = computed(() => {
    const start = this.firstRow();
    const blocks = this.blocks();
    const folded = new Set(this.folded().map(fold => fold.start));
    return this.view().visible.slice(start, start + 192).flatMap((line, index) =>
      blocks.has(line) ? [{ line, row: start + index, collapsed: folded.has(line) }] : []);
  });
  protected readonly foldLabels = computed(() => this.foldButtons().filter(block => block.collapsed)
    .map(block => ({
      ...block,
      header: this.lines()[block.line - 1],
      count: this.blocks().get(block.line)! - block.line,
    })));
  protected readonly activeRow = computed(() =>
    codePosition(this.view().text, this.view().displayed(this.selection().start)).line - 1);
  protected readonly language = computed(() => codeLanguage(this.preview.file()?.path ?? ''));
  protected readonly highlighted = computed(() => {
    const file = this.preview.file();
    const text = this.view().text;
    return highlightCode(file?.path ?? '', text, text.length > 200_000 ? this.colorPage() : 0);
  });
  protected readonly lineNumbers = computed(() => this.view().visible.join('\n'));
  protected readonly selection = signal({ start: 0, end: 0 });
  protected readonly fileReference = computed(() => {
    const file = this.preview.file();
    if (!file) return null;
    const { start, end } = this.selection();
    const lines =
      file.kind === 'text' || (file.kind === 'markdown' && this.sourceMode())
        ? selectionLines(this.source(), start, end)
        : undefined;
    return { path: file.path, lines };
  });
  protected readonly mention = computed(() => {
    const file = this.fileReference();
    return file && agentReference(file, this.target()?.workingDirectory || this.preview.root());
  });
  protected readonly reference = computed(() =>
    codeReference(
      this.preview.file()?.path ?? '',
      this.source(),
      this.selection().start,
      this.selection().end,
    ),
  );
  protected readonly textFile = computed(() =>
    ['text', 'markdown'].includes(this.preview.file()?.kind ?? ''),
  );
  protected readonly filename = computed(() =>
    previewFilename(this.preview.file()?.path ?? this.preview.url()),
  );
  protected readonly useProjectTree = computed(
    () =>
      this.projectTreeAvailable() && !!this.preview.file() && !this.preview.file()?.outsideProject,
  );
  protected readonly lineCount = computed(() => this.lines().length);
  protected readonly cursor = computed(() =>
    codePosition(this.source(), this.selection().start),
  );
  protected readonly filteredEntries = computed(() => {
    const query = this.fileFilter().trim().toLocaleLowerCase();
    return (this.preview.directory()?.entries ?? []).filter((entry) =>
      entry.name.toLocaleLowerCase().includes(query),
    );
  });
  protected readonly outsideProject = computed(
    () =>
      !!(this.preview.file() ?? this.preview.directory())?.outsideProject && !this.preview.url(),
  );
  protected readonly breadcrumbs = computed(() => {
    const directory = this.preview.directory();
    return previewBreadcrumbs(
      directory?.path ?? this.preview.root(),
      this.preview.root(),
      directory?.outsideProject,
    );
  });
  protected readonly searchResults = computed(() =>
    findPreviewMatches(this.source(), this.findQuery(), this.matchCase()),
  );
  protected readonly searchMarkup = computed(() => {
    const match = this.menu()?.selection ? this.selection() : this.searchResults().matches[this.matchIndex()];
    const view = this.view();
    return previewMatchMarkup(view.text, match && { start: view.displayed(match.start), end: view.displayed(match.end) });
  });
  private objectUrl = '';

  constructor() {
    installPreviewRefresh(this.session, this.inWorkspace, this.focused);
    effect(() => {
      const dialog = this.confirmation()?.nativeElement;
      if (dialog && !dialog.open) dialog.showModal?.();
    });
    let previousDirectory = '';
    effect(() => {
      const path = this.preview.directory()?.path ?? '';
      if (path !== previousDirectory) {
        previousDirectory = path;
        this.fileFilter.set('');
        if (path && !this.preview.url() && !this.preview.file()) this.browserOpen.set(true);
      }
    });
    effect(() => this.address.set(this.currentAddress()));
    effect(() => {
      this.searchResults();
      this.matchIndex.set(-1);
    });
    effect(() => {
      if (this.preview.url()) {
        this.browserOpen.set(false);
        this.frameStateKey.set('webLoading');
      }
    });
    let previousFile = '';
    effect(() => {
      const file = this.preview.file();
      // Saves and background reads update the snapshot without resetting the view.
      if (file && file.path === previousFile && (file.kind === 'text' || file.kind === 'markdown')) {
        untracked(() => {
          if (this.historySource !== this.source()) this.history = new SourceHistory();
          if (this.folded().length && this.source() !== this.foldSource) {
            this.folded.set([]);
            this.foldSource = '';
          }
          if (this.code()?.nativeElement.value !== this.view().text)
            this.restoreReadingPosition(this.view().text.length);
        });
        return;
      }
      this.folded.set([]);
      this.history = new SourceHistory();
      this.historySource = '';
      this.firstRow.set(0);
      this.foldSource = '';
      if (!file) previousFile = '';
      if (file && file.path !== previousFile) {
        previousFile = file.path;
        this.documentMode.set(file.kind === 'markdown' && untracked(() => this.editor()?.editing()) ? 'split' : 'preview');
        this.findOpen.set(false);
        this.findQuery.set('');
        this.lineOpen.set(false);
        this.imageActualSize.set(false);
        if (this.useProjectTree() || !untracked(() => this.preview.directory())) {
          this.browserOpen.set(false);
        }
      }
      this.frameStateKey.set('webLoading');
      this.selection.set({ start: 0, end: 0 });
      this.menu.set(null);
      this.copyOpen.set(false);
      this.message.set('');
      this.clearCopyFeedback();
      this.media.set('');
      this.mediaFrame.set(null);
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = '';
      if (file?.kind === 'image' || file?.kind === 'pdf') {
        const binary = atob(file.content);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        this.objectUrl = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
        this.media.set(this.objectUrl);
        this.mediaFrame.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.objectUrl));
      }
    });
    // Only leave the Markdown editor when the reader has explicitly hidden
    // the source and any draft has reached disk.
    effect(() => {
      if (this.documentMode() !== 'preview' || this.preview.file()?.kind !== 'markdown') return;
      const editor = this.editor();
      if (editor?.editing() && !editor.dirty() && !editor.pending() && !editor.saving()) editor.reset();
    });
    effect(() => {
      const path = this.currentAddress();
      const element = this.code()?.nativeElement;
      const location = this.preview.location();
      if (!path || !element) return;
      const source = untracked(this.source);
      const offset = previewOffset(source, location.line, location.column);
      untracked(() => this.selectOffset(offset, offset, source));
    });
    inject(DestroyRef).onDestroy(() => {
      window.clearTimeout(this.copyTimer);
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    });
  }

  protected setNotice(key: string): void {
    this.message.set(this.i18n.t(key));
  }

  protected async perform(operation: () => Promise<unknown>): Promise<void> {
    this.message.set('');
    try {
      await operation();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (this.preview.error() !== detail) this.message.set(detail);
    }
  }

  protected resetAddress(event: Event): void {
    event.stopPropagation();
    event.preventDefault();
    this.address.set(this.currentAddress());
    this.message.set('');
  }

  protected async navigate(): Promise<void> {
    const value = this.address().trim();
    if (!value) return;
    if (this.confirmNavigation(() => void this.navigate())) return;
    await this.perform(async () => {
      const url = previewWebAddress(value);
      if (url) {
        if (previewUrl(url) === this.preview.url()) {
          this.address.set(this.preview.url());
          await this.refresh();
        } else {
          this.preview.openUrl(url, this.preview.workspaceId());
        }
        this.browserOpen.set(false);
      } else {
        const target = parsePreviewAddress(value);
        await this.openPath(target.path, target.line, target.column);
      }
    });
  }

  protected async browse(path?: string): Promise<void> {
    this.browserOpen.set(true);
    if (path && (this.preview.directory()?.outsideProject || this.preview.file()?.outsideProject)) {
      await this.preview.browse(this.preview.workspaceId(), path, 'user');
    } else await this.preview.browse(this.preview.workspaceId(), path);
  }

  protected atRoot(): boolean {
    const directory = this.preview.directory();
    if (!directory) return true;
    if (directory.outsideProject) return /^(?:[a-z]:)?[\\/]$/i.test(directory.path);
    return relativePreviewPath(directory.path, this.preview.root()) === '项目根目录';
  }

  protected parent(): string {
    return previewParentPath(this.preview.directory()?.path ?? this.preview.root());
  }

  private async openPath(path: string, line = 1, column = 1): Promise<void> {
    if (runtimeMode() === 'desktop') {
      await this.previewService.openUserPath(this.preview.workspaceId(), path, {
        tab: this.session() ?? this.previewService.activeTab() ?? undefined,
        line,
        column,
      });
    } else {
      await this.preview.openFile(this.preview.workspaceId(), path, undefined, line, column);
    }
    if (this.preview.directory() && !this.preview.file()) this.browserOpen.set(true);
  }

  protected async open(path: string, directory = false): Promise<void> {
    if (directory) await this.browse(path);
    else if (this.preview.file() && runtimeMode() === 'desktop') {
      await this.perform(() => this.previewService.openFromDirectory(this.preview.workspaceId(), path));
    } else if (!this.confirmNavigation(() => void this.open(path))) {
      await this.perform(() => this.openPath(path));
    }
  }

  protected toggleBrowser(): void {
    if (this.browserOpen()) this.browserOpen.set(false);
    else {
      const file = this.preview.file();
      void this.browse(
        this.preview.directory()?.path || (file ? previewParentPath(file.path) : undefined),
      );
    }
  }

  protected async refresh(): Promise<void> {
    if (this.confirmNavigation(() => void this.refresh())) return;
    this.address.set(this.currentAddress());
    if (this.developmentUrl()) {
      this.development()?.reload();
      return;
    }
    if (this.preview.url()) {
      this.frameStateKey.set('webReloading');
      const frame = this.webFrame()?.nativeElement;
      if (frame) frame.src = this.preview.url();
      return;
    }
    const file = this.preview.file();
    const path = file?.path || this.preview.failedPath();
    if (path) {
      const location = this.cursor();
      await this.perform(() => this.openPath(path, location.line, location.column));
    } else await this.browse(this.preview.directory()?.path);
  }

  protected async openInNewTab(path?: string): Promise<void> {
    const file = path || this.preview.file()?.path;
    await this.perform(async () => {
      if (file) await this.previewService.openUserPath(this.preview.workspaceId(), file);
      else if (this.preview.url())
        this.previewService.openUrl(this.preview.url(), this.preview.workspaceId());
    });
  }

  protected showNavigation(mode: 'find' | 'line' | null): void {
    this.showSource();
    this.findOpen.set(mode === 'find');
    this.lineOpen.set(mode === 'line');
    if (!mode) {
      this.code()?.nativeElement.focus({ preventScroll: true });
      return;
    }
    // Mount and focus the input before the next keystroke. Waiting for the
    // next render could insert the first search character into a writable file.
    this.changeDetector.detectChanges();
    const field = (mode === 'find' ? this.searchInput() : this.lineInput())?.nativeElement;
    field?.focus();
    field?.select();
  }

  protected findNext(direction = 1): void {
    const matches = this.searchResults().matches;
    if (!matches.length) return;
    const previous = this.matchIndex();
    const index =
      previous < 0
        ? direction > 0
          ? 0
          : matches.length - 1
        : (previous + direction + matches.length) % matches.length;
    this.matchIndex.set(index);
    const match = matches[index];
    this.selectOffset(match.start, match.end);
  }

  protected handleFindKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    this.findNext(event.shiftKey ? -1 : 1);
  }

  protected goToLine(): void {
    const value = Number(this.lineValue());
    if (!Number.isInteger(value) || value < 1 || value > this.lineCount()) {
      this.message.set(this.i18n.t('preview.invalidLineRange', { max: this.lineCount() }));
      return;
    }
    const element = this.code()?.nativeElement;
    if (!element) return;
    const offset = previewOffset(this.source(), value);
    this.selectOffset(offset, offset);
    this.lineOpen.set(false);
    this.message.set('');
    element.focus();
  }

  private selectOffset(start: number, end: number, source?: string): void {
    const element = this.code()?.nativeElement;
    if (!element) return;
    const content = source ?? this.source();
    if (this.folded().length) {
      const first = codePosition(content, start).line;
      const last = codePosition(content, end).line;
      const remaining = this.folded().filter(fold => fold.start >= last || fold.end < first);
      if (remaining.length !== this.folded().length) this.setFolds(remaining);
    }
    const view = this.view();
    if (element.value !== view.text) element.value = view.text;
    const at = view.displayed(start);
    element.setSelectionRange(at, view.displayed(end));
    const line = codePosition(view.text, at).line;
    // Include the top padding when placing two full context lines above a jump.
    element.scrollTop = line <= 3 ? 0 : (line - 3) * CODE_LINE_HEIGHT + this.codePaddingTop;
    element.scrollLeft =
      at && view.text[at - 1] !== '\n' ? this.columnScroll(element, at) : 0;
    this.selection.set({ start, end });
    this.scrollCode(element);
  }

  private columnScroll(element: HTMLTextAreaElement, offset: number): number {
    const width = element.clientWidth;
    if (!width || element.scrollWidth <= width) return 0;
    const code = this.codeBody()?.nativeElement.querySelector('.syntax-layer code');
    if (!code) return 0;
    // Read the rendered column once on navigation. A character count would drift
    // for tabs, wide glyphs and emoji, especially in narrow split panes.
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const length = node.textContent?.length ?? 0;
      if (offset <= length) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        const left = range.getBoundingClientRect().left - code.getBoundingClientRect().left;
        return left > width - 40 ? Math.max(0, left - width / 3) : 0;
      }
      offset -= length;
    }
    return 0;
  }

  protected handleKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    const code = this.code()?.nativeElement;
    if (code && event.target === code) {
      const keys = shortcutKeys(event);
      if (keys && this.history.detached && !code.readOnly && /^(Ctrl|Meta)\+(Z|Y|Shift\+Z)$/.test(keys)) {
        event.preventDefault();
        event.stopPropagation();
        this.restoreEdit(code, !keys.endsWith('+Z') || event.shiftKey);
        return;
      }
      const binding = this.shortcuts.bindings();
      if (keys && (keys === binding['foldCode'] || keys === binding['unfoldCode'])) {
        event.preventDefault();
        event.stopPropagation();
        this.updateSelection(code);
        const line = this.cursor().line;
        const opening = keys === binding['unfoldCode'];
        const target = opening
          ? this.folded().find(fold => fold.start === line)?.start
          : this.enclosingBlock(line);
        if (target) this.toggleFold(target);
        return;
      }
    }
    const editor = this.editor();
    if (editor?.editing() && (event.ctrlKey || event.metaKey) &&
        !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      if (editor.conflict()) return;
      if (editor.pending()) void editor.resolve('save');
      else void editor.save();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
      this.textFile() &&
      ['f', 'g'].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.showNavigation(event.key.toLowerCase() === 'f' ? 'find' : 'line');
    } else if (event.key === 'Escape' && (this.findOpen() || this.lineOpen())) {
      event.preventDefault();
      event.stopPropagation();
      this.showNavigation(null);
    }
  }

  protected beforeUnload(event: BeforeUnloadEvent): void {
    const editor = this.editor();
    if (editor?.dirty() || editor?.saving()) {
      event.preventDefault();
      event.returnValue = true;
    }
  }

  private restoreReadingPosition(length: number): void {
    const code = this.code()?.nativeElement;
    if (!code) return;
    const { scrollTop, scrollLeft } = code;
    const start = Math.min(code.selectionStart, length);
    const end = Math.min(code.selectionEnd, length);
    const view = this.view();
    this.selection.set({ start: view.original(start), end: view.original(end) });
    requestAnimationFrame(() => {
      if (this.code()?.nativeElement !== code || this.editor()?.dirty() || this.view() !== view) return;
      code.setSelectionRange(start, end);
      code.scrollTop = scrollTop;
      code.scrollLeft = scrollLeft;
      this.scrollCode(code);
    });
  }

  protected showSource(): void {
    if (!this.sourceMode()) this.documentMode.set('source');
  }

  protected showDocument(): void {
    this.documentMode.set('preview');
    this.findOpen.set(false);
    this.lineOpen.set(false);
    this.menu.set(null);
  }

  protected beginEdit(split = false): void {
    const editor = this.editor();
    if (!editor?.available()) return;
    editor.begin();
    this.documentMode.set(split ? 'split' : 'source');
    this.message.set('');
    requestAnimationFrame(() => this.code()?.nativeElement.focus({ preventScroll: true }));
  }

  protected finishEdit(): void {
    this.editor()?.leave(() => this.showDocument());
  }

  private foldSource = '';

  private setFolds(next: CodeFold[]): void {
    this.foldSource = next.length ? this.source() : '';
    this.folded.set(next);
  }

  private enclosingBlock(line: number): number | undefined {
    const blocks = this.blocks();
    for (let start = line; start > 0; start--) {
      if ((blocks.get(start) ?? 0) >= line && !this.folded().some(fold => fold.start === start))
        return start;
    }
    return undefined;
  }

  protected toggleFold(line: number): void {
    const code = this.code()?.nativeElement;
    const end = this.blocks().get(line);
    if (!code || !end) return;
    const next = this.folded().filter(fold => fold.start !== line);
    if (next.length === this.folded().length) next.push({ start: line, end });
    const previous = this.view();
    const start = previous.original(code.selectionStart);
    const finish = previous.original(code.selectionEnd);
    const { scrollTop, scrollLeft, selectionDirection } = code;
    this.history.project();
    this.setFolds(next);
    const view = this.view();
    code.value = view.text;
    code.setSelectionRange(view.displayed(start), view.displayed(finish), selectionDirection);
    this.updateSelection(code);
    const header = view.visible.indexOf(line);
    code.scrollTop = Math.min(scrollTop, this.codePaddingTop + header * CODE_LINE_HEIGHT);
    code.scrollLeft = scrollLeft;
    this.scrollCode(code);
    code.focus({ preventScroll: true });
  }

  private sourceSelection(code: HTMLTextAreaElement) {
    const view = this.view();
    // Select-all includes a folded tail. A partial selection ending at the
    // last visible character should not silently include the rest of the file.
    const all = !code.selectionStart && code.selectionEnd > 0 && code.selectionEnd === view.text.length;
    return {
      start: view.original(code.selectionStart),
      end: all ? this.source().length : view.original(code.selectionEnd),
    };
  }

  protected copyFolded(event: ClipboardEvent, code: HTMLTextAreaElement): void {
    if (!this.folded().length || code.selectionStart === code.selectionEnd) return;
    const { start, end } = this.sourceSelection(code);
    if (end - start === code.selectionEnd - code.selectionStart) return;
    // Native cut copies only the projected text, then deletes the expanded
    // selection. Handle both halves here so the clipboard and undo agree.
    event.preventDefault();
    if (!event.clipboardData) return;
    const removed = this.source().slice(start, end);
    event.clipboardData.setData('text/plain', removed);
    if (event.type === 'cut' && !code.readOnly) {
      const edit = { at: start, removed, inserted: '' };
      this.history.record(edit, 'deleteByCut');
      this.applyEdit(code, edit);
    }
  }

  protected prepareFoldedEdit(event: Event, code: HTMLTextAreaElement): void {
    const type = (event as InputEvent).inputType;
    if (this.history.detached && !code.readOnly && event.cancelable &&
        (type === 'historyUndo' || type === 'historyRedo')) {
      event.preventDefault();
      this.restoreEdit(code, type === 'historyRedo');
      return;
    }
    if (!this.folded().length || code.selectionStart === code.selectionEnd) return;
    const { start, end } = this.sourceSelection(code);
    if (end - start !== code.selectionEnd - code.selectionStart) this.selectOffset(start, end);
  }

  protected editText(event: Event, element: HTMLTextAreaElement): void {
    const view = this.view();
    const edit = sourceEdit(view.text, element.value, element.selectionStart);
    const start = view.original(edit.at);
    const end = view.original(edit.at + edit.removed.length);
    if (end - start !== edit.removed.length) {
      // Deleting a newline beside a fold should reveal the hidden lines first.
      const line = codePosition(this.source(), start).line;
      this.setFolds(this.folded().filter(fold => fold.start !== line));
      this.selectOffset(start, start);
      return;
    }
    edit.at = start;
    this.history.record(edit, (event as InputEvent).inputType);
    this.applyEdit(element, edit);
  }

  private restoreEdit(element: HTMLTextAreaElement, redo: boolean): void {
    const step = this.history.take(redo);
    if (!step) return;
    this.applyEdit(element, step);
    const at = step.at + step.inserted.length;
    this.selectOffset(at, at);
  }

  private applyEdit(element: HTMLTextAreaElement, edit: SourceEdit): void {
    const { at, removed, inserted } = edit;
    const before = this.source();
    const source = before.slice(0, at) + inserted + before.slice(at + removed.length);
    const folds = this.folded();
    const oldCount = this.lineCount();
    this.historySource = source;
    this.editor()?.change(source);
    if (folds.length) {
      // Folded rows never enter the textarea. Shift unrelated blocks and
      // reveal any block whose contents or boundaries were changed by undo.
      const first = codePosition(before, at).line;
      const last = codePosition(before, at + removed.length).line;
      const shift = this.lineCount() - oldCount;
      const blocks = this.blocks();
      this.setFolds(folds.flatMap(fold => {
        if (fold.start < last && fold.end >= first) return [];
        const start = fold.start > first ? fold.start + shift : fold.start;
        const end = fold.end >= first ? fold.end + shift : fold.end;
        return blocks.get(start) === end ? [{ start, end }] : [];
      }));
    }
    const updated = this.view();
    if (updated.text !== element.value) {
      element.value = updated.text;
      const caret = updated.displayed(at + inserted.length);
      element.setSelectionRange(caret, caret);
    }
    this.updateSelection(element);
    this.message.set('');
  }

  private confirmNavigation(proceed: () => void): boolean {
    const editor = this.editor();
    if (!editor?.dirty() && !editor?.saving()) return false;
    editor.leave(proceed);
    return true;
  }

  protected updateSelection(element: HTMLTextAreaElement): void {
    this.selection.set(this.sourceSelection(element));
  }

  protected showActions(event: MouseEvent, code?: HTMLTextAreaElement): void {
    if (code) this.updateSelection(code);
    const file = this.fileReference();
    if (!file) return;
    const menu = fileMenu(event, file, this.target());
    const source = code ?? this.code()?.nativeElement;
    if (source && file.lines)
      menu.selection = this.source().slice(this.selection().start, this.selection().end);
    this.menu.set(menu);
  }

  protected insertReference(): void {
    const file = this.fileReference();
    const target = this.target();
    if (file && target && this.mention()) this.insertRequested.emit({ file, target });
  }

  protected async copyText(value: string): Promise<void> {
    await this.perform(async () => {
      await writeClipboardText(value);
      this.message.set(this.i18n.t('preview.copied'));
    });
  }

  protected scrollCode(element: HTMLTextAreaElement): void {
    // Only the textarea owns scrollbars. A separate scrolling gutter would clamp
    // earlier at the bottom when the textarea has a horizontal scrollbar.
    const style = this.codeBody()?.nativeElement.style;
    this.firstRow.set(Math.max(0, Math.floor(element.scrollTop / CODE_LINE_HEIGHT) - 8));
    style?.setProperty('--code-scroll-x', -element.scrollLeft + 'px');
    style?.setProperty('--code-scroll-y', -element.scrollTop + 'px');
  }

  protected async copy(kind: 'path' | 'all' | 'location' | 'quote'): Promise<void> {
    this.copyOpen.set(false);
    const file = this.preview.file();
    if (!file) return;
    const content = this.source();
    await this.perform(async () => {
      let text = file.path;
      const { start, end } = this.selection();
      if (kind === 'all') text = content;
      if (kind === 'location') text = this.reference();
      if (kind === 'quote') {
        let body = content.slice(start, end);
        if (start === end) {
          const position = codePosition(content, start);
          body = content.split('\n')[position.line - 1] ?? '';
          const lineStart = start === 0 ? 0 : content.lastIndexOf('\n', start - 1) + 1;
          text = codeReference(file.path, content, lineStart, lineStart + body.length);
        } else text = this.reference();
        text += `\n${body}`;
      }
      await writeClipboardText(text);
      this.message.set(this.i18n.t('preview.copied'));
    });
  }

  protected async copyMarkdownSelection(event: MouseEvent, article: HTMLElement): Promise<void> {
    // Keep long-press and keyboard context menus available in remote browsers.
    if (event.button !== 2 || ('pointerType' in event && event.pointerType === 'touch')) return;
    const selection = article.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1 ||
        !article.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    const text = selection.toString();
    if (!text) return;

    event.preventDefault();
    this.clearCopyFeedback();
    await this.perform(async () => {
      await writeClipboardText(text);
      if (this.markdownDocument()?.nativeElement !== article) return;
      this.selectionCopied.set(true);
      this.copyTimer = window.setTimeout(() => this.selectionCopied.set(false), 1800);
    });
  }

  private clearCopyFeedback(): void {
    window.clearTimeout(this.copyTimer);
    this.selectionCopied.set(false);
  }

  protected markdownLink(event: MouseEvent): void {
    const link = (event.target as HTMLElement).closest('a');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (!href) return;
    if (href.startsWith('#')) {
      let id: string;
      try {
        id = decodeURIComponent(href.slice(1));
      } catch {
        this.message.set(this.i18n.t('preview.invalidAnchor'));
        return;
      }
      // Angular strips user-controlled IDs from innerHTML. Resolve anchors within this document's headings.
      const counts = new Map<string, number>();
      const heading = Array.from(
        this.markdownDocument()?.nativeElement.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ??
          [],
      ).find((item) => {
        const slug = markdownAnchor(item.textContent ?? '');
        const count = counts.get(slug) ?? 0;
        counts.set(slug, count + 1);
        return slug + (count ? '-' + count : '') === id;
      });
      if (heading) heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
      else this.message.set(this.i18n.t('preview.missingAnchor'));
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      void this.perform(async () => {
        const target = this.editor()?.editing() ? this.previewService : this.preview;
        target.openUrl(href, this.preview.workspaceId());
      });
    } else {
      const path = this.preview.file()?.path;
      const directory = path?.replace(/[\\/][^\\/]+$/, '');
      void this.perform(async () => {
        const target = parsePreviewAddress(decodeURIComponent(href));
        const destination = this.editor()?.editing() ? this.previewService : this.preview;
        await destination.openFile(
          this.preview.workspaceId(),
          target.path.split('#')[0],
          directory,
          target.line,
          target.column,
        );
      });
    }
  }

  protected async external(): Promise<void> {
    await this.perform(() => this.preview.external());
  }
}
