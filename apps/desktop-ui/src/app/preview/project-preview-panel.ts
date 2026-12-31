import {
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
  readonly target = input<ReferenceTarget | null>(null);
  readonly insertRequested = output<FileInsertion>();
  protected readonly menu = signal<FileMenu | null>(null);
  private readonly previewService = inject(ProjectPreviewService);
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
  protected readonly language = computed(() => codeLanguage(this.preview.file()?.path ?? ''));
  protected readonly highlighted = computed(() => {
    const file = this.preview.file();
    return highlightCode(file?.path ?? '', this.source());
  });
  protected readonly lineNumbers = computed(() =>
    Array.from(
      { length: this.lineCount() },
      (_, i) => i + 1,
    ).join('\n'),
  );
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
  protected readonly lineCount = computed(
    () => this.source().split('\n').length,
  );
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
  protected readonly searchMarkup = computed(() =>
    previewMatchMarkup(
      this.source(),
      this.menu()?.selection ? this.selection() : this.searchResults().matches[this.matchIndex()],
    ),
  );
  private objectUrl = '';

  constructor() {
    installPreviewRefresh(this.session, this.inWorkspace, this.focused);
    // A clean preview can follow disk changes again. An unsaved preview is still
    // the user's draft, even if they hide the source pane or save from there.
    effect(() => {
      if (this.documentMode() !== 'preview' || this.preview.file()?.kind !== 'markdown') return;
      const editor = this.editor();
      if (editor?.editing() && !editor.dirty() && !editor.pending() && !editor.saving()) editor.reset();
    });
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
      this.searchInput()?.nativeElement.focus();
    });
    effect(() => {
      this.lineInput()?.nativeElement.focus();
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
        if (!untracked(() => this.editor()?.editing())) {
          if (untracked(this.documentMode) === 'split') this.documentMode.set('preview');
          untracked(() => this.restoreReadingPosition(file.content.length));
        }
        return;
      }
      if (file && file.path !== previousFile) {
        previousFile = file.path;
        this.documentMode.set('preview');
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
    else if (!this.confirmNavigation(() => void this.open(path))) {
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

  protected toggleFind(): void {
    this.showSource();
    this.findOpen.set(!this.findOpen());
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
    const offset = previewOffset(element.value, value);
    this.selectOffset(offset, offset);
    this.lineOpen.set(false);
    this.message.set('');
    element.focus();
  }

  private selectOffset(start: number, end: number, source?: string): void {
    const element = this.code()?.nativeElement;
    if (!element) return;
    const content = source ?? element.value;
    element.setSelectionRange(start, end);
    const line = codePosition(content, start).line;
    // Include the top padding when placing two full context lines above a jump.
    element.scrollTop = line <= 3 ? 0 : (line - 3) * CODE_LINE_HEIGHT + this.codePaddingTop;
    element.scrollLeft =
      start && content[start - 1] !== '\n' ? this.columnScroll(element, start) : 0;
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
    const editor = this.editor();
    if (editor?.editing() && (event.ctrlKey || event.metaKey) &&
        !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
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
      this.showSource();
      if (event.key.toLowerCase() === 'f') {
        this.findOpen.set(true);
        this.searchInput()?.nativeElement.focus();
      } else {
        this.lineOpen.set(true);
        this.lineInput()?.nativeElement.focus();
      }
    } else if (event.key === 'Escape' && (this.findOpen() || this.lineOpen())) {
      event.preventDefault();
      event.stopPropagation();
      this.findOpen.set(false);
      this.lineOpen.set(false);
      this.code()?.nativeElement.focus();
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
    this.selection.set({ start, end });
    requestAnimationFrame(() => {
      if (this.code()?.nativeElement !== code || this.editor()?.editing()) return;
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

  protected editText(element: HTMLTextAreaElement): void {
    this.editor()?.change(element.value);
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
    this.selection.set({ start: element.selectionStart, end: element.selectionEnd });
  }

  protected showActions(event: MouseEvent, code?: HTMLTextAreaElement): void {
    if (code) this.updateSelection(code);
    const file = this.fileReference();
    if (!file) return;
    const menu = fileMenu(event, file, this.target());
    const source = code ?? this.code()?.nativeElement;
    if (source && file.lines)
      menu.selection = source.value.slice(source.selectionStart, source.selectionEnd);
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
    style?.setProperty('--code-scroll-x', -element.scrollLeft + 'px');
    style?.setProperty('--code-scroll-y', -element.scrollTop + 'px');
  }

  protected async copy(kind: 'path' | 'all' | 'location' | 'quote'): Promise<void> {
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
