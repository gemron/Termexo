import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectPreviewPanelComponent } from './project-preview-panel';
import { I18nService } from '../core/i18n/i18n.service';
import { remoteBridgeClient } from '../core/services/remote-bridge-client';
import {
  codePosition,
  codeReference,
  previewUrl,
  type ProjectDirectory,
  ProjectPreviewService,
} from '../core/services/project-preview.service';
import { renderMarkdown } from './markdown-preview';

const content = 'first line\n第二行 😀 text\nthird';
const path = 'D:/代码 project/src/main.ts';

describe('read-only project preview and code references', () => {
  const preview = {
    file: signal({ path, content, kind: 'text', mime: 'text/plain' }),
    location: signal({ line: 2, column: 1 }),
    url: signal(''),
    error: signal(''),
    failedPath: signal(''),
    loading: signal(false),
    directory: signal<ProjectDirectory | null>(null),
    listing: signal(false),
    workspaceId: signal('w'),
    root: () => 'D:/代码 project',
    close: vi.fn(),
    browse: vi.fn(),
    listPathOptions: vi.fn(),
    openUserPath: vi.fn(),
    openFile: vi.fn(),
    openUrl: vi.fn(),
    external: vi.fn(),
  };
  const clipboardWrite = vi.fn().mockResolvedValue(undefined);
  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.querySelector('meta[name="termexo-remote"]')?.remove();
  });
  beforeEach(() => {
    clipboardWrite.mockClear();
    preview.file.set({ path, content, kind: 'text', mime: 'text/plain' });
    preview.location.set({ line: 2, column: 1 });
    preview.error.set('');
    preview.failedPath.set('');
    preview.directory.set(null);
    preview.url.set('');
    preview.loading.set(false);
    preview.listing.set(false);
    preview.browse.mockReset();
    preview.listPathOptions.mockReset();
    preview.openUserPath.mockReset();
    preview.openFile.mockReset();
    preview.openUrl.mockReset();
    vi.stubGlobal('navigator', {
      userAgent: 'Test browser',
      language: 'zh-CN',
      clipboard: { writeText: clipboardWrite },
    });
    TestBed.configureTestingModule({
      providers: [{ provide: ProjectPreviewService, useValue: preview }],
    });
  });

  it('shows read-only selectable source and copies true path, selected range, and code without gutter text', async () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const code = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    expect(code.readOnly).toBe(true);
    expect(code.value).toBe(content);
    const buttons = () =>
      Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    const click = async (label: string) => {
      buttons()
        .find((button) => button.textContent?.trim() === label)!
        .click();
      await fixture.whenStable();
    };
    await click('复制路径');
    expect(clipboardWrite).toHaveBeenLastCalledWith(path);
    code.setSelectionRange(11, content.length);
    code.dispatchEvent(new Event('select'));
    fixture.detectChanges();
    await click('复制位置');
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:2:1-3:6`);
    await click('复制代码及位置');
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:2:1-3:6\n第二行 😀 text\nthird`);
    await click('复制全部代码');
    expect(clipboardWrite).toHaveBeenLastCalledWith(content);
    code.setSelectionRange(13, 13);
    code.dispatchEvent(new Event('select'));
    fixture.detectChanges();
    await click('复制位置');
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:2:3`);
    await click('复制代码及位置');
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:2:1-2:11\n第二行 😀 text`);
  });

  it('inserts the selected lines from the toolbar and the source context menu', () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    const target = {
      id: 't',
      name: 'Claude',
      workspaceId: 'w',
      revision: 1,
      workingDirectory: preview.root(),
    };
    fixture.componentRef.setInput('target', target);
    const insert = vi.fn();
    fixture.componentInstance.insertRequested.subscribe(insert);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const code = root.querySelector('textarea')!;
    code.setSelectionRange(0, 11);
    code.dispatchEvent(new Event('select'));
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="preview-insert-reference"]')!.click();
    expect(insert).toHaveBeenCalledExactlyOnceWith({ target, file: { path, lines: 'L1' } });
    code.setSelectionRange(11, content.length);
    code.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(root.querySelector('.file-actions')?.textContent).toContain('@src/main.ts#L2-3');
    root.querySelector<HTMLButtonElement>('.file-actions .insert')!.click();
    expect(insert).toHaveBeenLastCalledWith({ target, file: { path, lines: 'L2-3' } });
  });

  it('keeps path and selection copy available without a running agent', async () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const code = root.querySelector('textarea')!;
    code.setSelectionRange(11, content.length);
    for (const [index, value] of [
      '第二行 😀 text\nthird',
      'src/main.ts',
      path,
      '@src/main.ts#L2-3',
    ].entries()) {
      code.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(root.querySelector('.file-actions .insert:disabled')).toBeTruthy();
      root.querySelectorAll<HTMLButtonElement>('.file-actions button')[index + 1].click();
      await fixture.whenStable();
      expect(clipboardWrite).toHaveBeenLastCalledWith(value);
    }
  });

  it('distinguishes local files outside the project and never tries to reveal them in the tree', () => {
    const external = { ...preview.file(), path: 'C:/user/CLAUDE.md', outsideProject: true };
    preview.file.set(external);
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="preview-outside"]')).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="preview-reveal-in-tree"]'),
    ).toBeNull();
    expect(fixture.nativeElement.querySelector('textarea').readOnly).toBe(true);
  });

  it('reveals the current file without reopening it or leaving two directory panes open', () => {
    preview.directory.set({ path: 'D:/代码 project/src', entries: [], truncated: false });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    const reveal = vi.fn();
    fixture.componentInstance.revealRequested.subscribe(reveal);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.file-browser')).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="preview-file-browser-toggle"]'),
    ).toBeNull();
    fixture.nativeElement.querySelector('[data-testid="preview-reveal-in-tree"]').click();
    fixture.detectChanges();
    expect(reveal).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('.file-browser')).toBeNull();
    expect(fixture.nativeElement.querySelector('textarea').value).toBe(content);
    expect(preview.openFile).not.toHaveBeenCalled();
  });

  it('opens a sibling in a fresh preview without changing the source tab', async () => {
    const sibling = 'D:/代码 project/src/说明.md';
    preview.listPathOptions.mockResolvedValueOnce({
      entries: [{ name: '说明.md', path: sibling, directory: false }],
      path: 'D:/代码 project/src',
    });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const panel = fixture.nativeElement as HTMLElement;
    const source = panel.querySelector('textarea')!;
    source.setSelectionRange(2, 6);
    panel.querySelector<HTMLButtonElement>('.filename')!.click();
    await fixture.whenStable();
    expect(preview.listPathOptions).toHaveBeenCalledWith('w', 'D:/代码 project/src');
    panel.querySelector<HTMLButtonElement>('.path-option')!.click();
    await fixture.whenStable();
    expect(preview.openUserPath).toHaveBeenCalledWith('w', sibling);
    expect(preview.openFile).not.toHaveBeenCalled();
    expect(preview.file().path).toBe(path);
    expect(source.selectionStart).toBe(2);
    expect(source.selectionEnd).toBe(6);
    expect(panel.querySelector('.path-picker')).toBeNull();
  });

  it('quotes the first empty line at its real location without a selection', async () => {
    preview.file.set({ path, content: '\nnext', kind: 'text', mime: 'text/plain' });
    preview.location.set({ line: 1, column: 1 });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ) as HTMLButtonElement[];
    buttons.find((button) => button.textContent?.trim() === '复制代码及位置')!.click();
    await fixture.whenStable();
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:1:1\n`);
  });

  function selectedMarkdown() {
    preview.file.set({ path, content: '# Title\n\nCopy **these** words', kind: 'markdown', mime: 'text/markdown' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const paragraph = root.querySelector<HTMLElement>('.markdown p')!;
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    selection.removeAllRanges();
    selection.addRange(range);
    const rightClick = () => paragraph.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
    );
    return { fixture, root, paragraph, selection, range, rightClick };
  }

  it('copies only the rendered Markdown selection on right-click and briefly confirms it', async () => {
    const { fixture, root, rightClick, selection } = selectedMarkdown();
    vi.useFakeTimers();
    expect(rightClick()).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    fixture.detectChanges();
    expect(clipboardWrite).toHaveBeenCalledExactlyOnceWith('Copy these words');
    expect(selection.toString()).toBe('Copy these words');
    expect(root.querySelector('.content-status [role=status]')?.textContent).toContain('已复制');
    vi.advanceTimersByTime(2000);
    fixture.detectChanges();
    expect(root.querySelector('.content-status [role=status]')).toBeNull();
  });

  it('leaves empty, cross-panel and touch selections alone', () => {
    const { root, paragraph, selection, range, rightClick } = selectedMarkdown();
    const touch = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    Object.defineProperty(touch, 'pointerType', { value: 'touch' });
    expect(paragraph.dispatchEvent(touch)).toBe(true);
    expect(paragraph.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))).toBe(true);
    range.setStart(root.querySelector('.file-heading')!, 0);
    expect(rightClick()).toBe(true);
    selection.collapse(paragraph, 0);
    expect(rightClick()).toBe(true);
    selection.removeAllRanges();
    expect(rightClick()).toBe(true);
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it('shows a clipboard error without losing the selection and allows retry', async () => {
    const { fixture, root, rightClick, selection } = selectedMarkdown();
    clipboardWrite.mockRejectedValueOnce(new Error('Clipboard denied'));
    rightClick();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.notice')?.textContent).toContain('Clipboard denied');
    expect(root.querySelector('.content-status [role=status]')).toBeNull();
    expect(selection.toString()).toBe('Copy these words');
    rightClick();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(clipboardWrite).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.querySelector('.content-status [role=status]')?.textContent).toContain('已复制');
  });

  it('offers source references only after switching Markdown to selectable source', async () => {
    preview.file.set({ path, content: '# 文档\n正文', kind: 'markdown', mime: 'text/markdown' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const buttons = () =>
      [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    expect(buttons().some((b) => b.textContent?.trim() === '复制位置')).toBe(false);
    expect(buttons().some((b) => b.textContent?.trim() === '复制全部源文')).toBe(true);
    buttons()
      .find((b) => b.textContent?.trim() === '查看源文')!
      .click();
    fixture.detectChanges();
    expect(buttons().some((b) => b.textContent?.trim() === '复制位置')).toBe(true);
    expect(fixture.nativeElement.querySelector('textarea').readOnly).toBe(true);
  });

  it('shows a failed file open once rather than duplicating the service error as status text', async () => {
    preview.openFile.mockImplementationOnce(async () => {
      preview.error.set('文件不存在。');
      throw '文件不存在。';
    });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('.address input') as HTMLInputElement;
    input.value = 'missing.ts';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(fixture.nativeElement.textContent.match(/文件不存在。/g)?.length).toBe(1);
  });

  it('keeps the directory available in a detached preview with no shared project tree', async () => {
    const directory = 'D:/project/src';
    const first = `${directory}/first.ts`;
    const second = `${directory}/second.ts`;
    preview.directory.set({
      path: directory,
      entries: [
        { name: 'first.ts', path: first, directory: false },
        { name: 'second.ts', path: second, directory: false },
      ],
      truncated: false,
    });
    preview.openFile.mockImplementation(async (_workspaceId: string, nextPath: string) => {
      preview.file.set({ path: nextPath, content: nextPath, kind: 'text', mime: 'text/plain' });
    });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.componentRef.setInput('projectTreeAvailable', false);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="preview-reveal-in-tree"]'),
    ).toBeNull();
    await fixture.whenStable();
    const entries = () =>
      [...fixture.nativeElement.querySelectorAll('.file-entry')] as HTMLButtonElement[];

    expect(entries()).toHaveLength(2);
    entries()[0].click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(preview.file().path).toBe(first);
    expect(entries()).toHaveLength(2);
    entries()[1].click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(preview.file().path).toBe(second);
    expect(entries()).toHaveLength(2);

    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="preview-file-browser-toggle"]',
    ) as HTMLButtonElement;
    toggle.click();
    fixture.detectChanges();
    expect(entries()).toHaveLength(0);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(preview.browse).toHaveBeenLastCalledWith('w', directory);
    expect(entries()).toHaveLength(2);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('counts unicode columns and clamps positions to real source', () => {
    expect(codePosition('a\n😀b', 4)).toEqual({ line: 2, column: 2 });
    expect(codePosition('a', 999)).toEqual({ line: 1, column: 2 });
    expect(codeReference(path, content, 0, 0)).toBe(`${path}:1:1`);
  });

  it('highlights code while keeping indentation, blank lines, trailing spaces and copy text unchanged', async () => {
    const original =
      'const message = "<img src=x onerror=alert(1)>";  \n\n\tif (true) {\n    console.log(message);\n}\n';
    preview.file.set({ path, content: original, kind: 'text', mime: 'text/plain' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const tokens = fixture.nativeElement.querySelector('.syntax-layer code') as HTMLElement;
    const code = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    expect(tokens.querySelector('.hljs-keyword')?.textContent).toBe('const');
    expect(tokens.querySelector('.hljs-string')).not.toBeNull();
    expect(tokens.textContent).toBe(original);
    expect(tokens.querySelector('img')).toBeNull();
    expect(code.value).toBe(original);
    const copy = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === '复制全部代码',
    ) as HTMLButtonElement;
    copy.click();
    await fixture.whenStable();
    expect(clipboardWrite).toHaveBeenLastCalledWith(original);

    const body = fixture.nativeElement.querySelector('.code-body') as HTMLElement;
    code.setSelectionRange(original.indexOf('if ('), original.indexOf('if ('));
    code.dispatchEvent(new Event('select'));
    fixture.detectChanges();
    expect(body.style.getPropertyValue('--active-line')).toBe('2');
    expect(body.style.getPropertyValue('--code-line-height')).toBe('20px');
    // A Windows horizontal scrollbar can add a partial line to the vertical range.
    code.scrollTop = 55;
    code.scrollLeft = 65;
    code.dispatchEvent(new Event('scroll'));
    expect(body.style.getPropertyValue('--code-scroll-x')).toBe('-65px');
    expect(body.style.getPropertyValue('--code-scroll-y')).toBe('-55px');
    expect(body.querySelector('.gutter > span')?.textContent?.trim()).toBe('1\n2\n3\n4\n5\n6');
    expect(body.querySelector('.gutter')?.scrollTop).toBe(0);
  });

  it('only embeds HTTP(S), rejecting executable schemes and embedded credentials', () => {
    expect(previewUrl('http://localhost:4200')).toBe('http://localhost:4200/');
    for (const value of [
      'javascript:alert(1)',
      'file:///D:/x',
      'data:text/html,x',
      'https://user:pass@example.com',
    ])
      expect(() => previewUrl(value)).toThrow();
  });

  it('renders Markdown without raw HTML or executable links', () => {
    const html = renderMarkdown(
      '# Heading\n**bold** and `code`\n<script>alert(1)</script>\n[x](javascript:alert)\n```js\n<tag>\n```',
    );
    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<code>code</code>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;tag&gt;');
  });

  it('filters directory entries while keeping the currently open source and highlights its row', async () => {
    preview.directory.set({
      path: 'D:/代码 project/src',
      entries: [
        { name: 'main.ts', path, directory: false },
        { name: 'other.ts', path: 'D:/代码 project/src/other.ts', directory: false },
      ],
      truncated: false,
    });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.componentRef.setInput('projectTreeAvailable', false);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector(
      '[aria-label="筛选当前目录文件"]',
    ) as HTMLInputElement;
    input.value = 'MAIN';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.file-entry')).toHaveLength(1);
    expect(
      fixture.nativeElement
        .querySelector('.entry-row.active .file-entry')
        ?.getAttribute('aria-current'),
    ).toBe('page');
    expect((fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
      content,
    );
    expect(preview.openFile).not.toHaveBeenCalled();
  });

  it('keeps development URLs out of direct iframes when the demo has no host', () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    preview.file.set(null!);
    preview.url.set('http://localhost:5173/');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('iframe')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-development-preview')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Termexo');
  });

  it('keeps one host address and refresh button, cancels edits and reloads the same URL', async () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.29.0', secure: true });
    document.head.append(marker);
    const read = vi.spyOn(remoteBridgeClient(), 'invoke').mockResolvedValue({
      base64: btoa('<h1>Orders</h1>'),
      mime: 'text/html',
    });
    preview.file.set(null!);
    preview.url.set('http://localhost:5173/');
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await vi.waitFor(() => expect(root.querySelector('iframe')).toBeTruthy());
    expect(root.querySelectorAll('header')).toHaveLength(1);
    expect(root.querySelectorAll('.address')).toHaveLength(1);
    const input = root.querySelector<HTMLInputElement>('.address input')!;
    input.value = 'localhost:1234';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    await fixture.whenStable();
    expect(input.value).toBe(preview.url());
    expect(read).toHaveBeenCalledTimes(1);
    input.value = 'localhost:5173';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    root.querySelector('.address')!.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(preview.openUrl).not.toHaveBeenCalled();
    const reload = root.querySelector<HTMLButtonElement>('.header-actions button')!;
    await vi.waitFor(() => expect(reload.disabled).toBe(false));
    reload.click();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  });

  it('opens localhost with a bare port as a URL and preserves its path and query', async () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('.address input') as HTMLInputElement;
    input.value = 'localhost:5173/orders?limit=37';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('.address').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(preview.openUrl).toHaveBeenCalledWith('http://localhost:5173/orders?limit=37', 'w');
    expect(preview.openFile).not.toHaveBeenCalled();
  });

  it('opens pasted code references and keeps the address synchronized with the displayed file', async () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('.address input') as HTMLInputElement;
    expect(input.value).toBe(path);
    input.value = 'src/main.ts:3:2';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('.address').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(preview.openFile).toHaveBeenLastCalledWith('w', 'src/main.ts', undefined, 3, 2);
  });

  it('finds literal text using keyboard shortcuts, wraps matches and copies the matched location', async () => {
    preview.file.set({ path, content: 'a.b\nA.B\naXb', kind: 'text', mime: 'text/plain' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const code = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const shortcut = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    code.dispatchEvent(shortcut);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(shortcut.defaultPrevented).toBe(true);
    const find = fixture.nativeElement.querySelector('[aria-label="查找文本"]') as HTMLInputElement;
    find.value = 'a.b';
    find.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
    const next = fixture.nativeElement.querySelector(
      '[aria-label="下一个匹配"]',
    ) as HTMLButtonElement;
    next.click();
    fixture.detectChanges();
    expect(code.selectionStart).toBe(0);
    expect(code.selectionEnd).toBe(3);
    expect(fixture.nativeElement.querySelector('.search-layer mark')?.textContent).toBe('a.b');
    next.click();
    fixture.detectChanges();
    expect(code.selectionStart).toBe(4);
    expect(code.selectionEnd).toBe(7);
    const copy = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === '复制位置',
    ) as HTMLButtonElement;
    copy.click();
    await fixture.whenStable();
    expect(clipboardWrite).toHaveBeenLastCalledWith(`${path}:2:1-2:4`);
    next.click();
    fixture.detectChanges();
    expect(code.selectionStart).toBe(0);
  });

  it('places a referenced column in view with two full context lines even with a wide character', () => {
    const original = 'one\ntwo\nthree\nfour\nconst name = "订单";';
    preview.file.set({ path, content: original, kind: 'text', mime: 'text/plain' });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const code = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    Object.defineProperty(code, 'clientWidth', { value: 180 });
    Object.defineProperty(code, 'scrollWidth', { value: 420 });
    const getRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = getRange();
      range.getBoundingClientRect = () => ({ left: 270 }) as DOMRect;
      return range;
    });
    preview.location.set({ line: 5, column: 16 });
    fixture.detectChanges();
    expect(code.scrollTop).toBe(52);
    expect(code.scrollLeft).toBe(210);
    expect(code.value.slice(code.selectionStart, code.selectionStart + 1)).toBe('单');
    preview.location.set({ line: 1, column: 1 });
    fixture.detectChanges();
    expect(code.scrollLeft).toBe(0);
    expect(code.scrollTop).toBe(0);
  });

  it('jumps to a valid line without modifying text and validates out-of-range input', async () => {
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const code = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    code.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    const line = fixture.nativeElement.querySelector('[aria-label="目标行号"]') as HTMLInputElement;
    line.value = '99';
    line.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('.line-bar').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('1 至 3');
    line.value = '3';
    line.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('.line-bar').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(code.selectionStart).toBe(content.lastIndexOf('\n') + 1);
    expect(code.value).toBe(content);
    expect(code.readOnly).toBe(true);
  });

  it('navigates a Markdown heading anchor within the document without reading another file', () => {
    preview.file.set({
      path: 'D:/代码 project/README.md',
      content: '# 使用说明\n# 使用说明\n[跳转](#使用说明-1)',
      kind: 'markdown',
      mime: 'text/markdown',
    });
    const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
    fixture.detectChanges();
    const heading = fixture.nativeElement.querySelectorAll('.markdown h1')[1] as HTMLElement;
    heading.scrollIntoView = vi.fn();
    (fixture.nativeElement.querySelector('.markdown a') as HTMLAnchorElement).click();
    expect(heading.scrollIntoView).toHaveBeenCalledOnce();
    expect(preview.openFile).not.toHaveBeenCalled();
  });

  it('renders localized preview controls in English for both text and image files', () => {
    const i18n = TestBed.inject(I18nService);
    const previous = i18n.preference();
    i18n.setPreference('en');
    try {
      const fixture = TestBed.createComponent(ProjectPreviewPanelComponent);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Copy path');
      expect(fixture.nativeElement.textContent).not.toContain('复制路径');

      preview.file.set({
        path: 'D:/project/photo.png',
        content: 'iVBORw0KGgo=',
        kind: 'image',
        mime: 'image/png',
      });
      fixture.detectChanges();
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Fit window');
      expect(text).toContain('Actual size');
      expect(text).not.toContain('适应窗口');
      expect(text).not.toContain('原始尺寸');
    } finally {
      i18n.setPreference(previous);
    }
  });
});
