import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { ILink, Terminal } from '@xterm/xterm';
import { vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import type { TerminalSession } from '../core/models/workspace.models';
import { ProjectPreviewService } from '../core/services/project-preview.service';
import { PtyBackendService } from '../core/services/pty-backend.service';
import {
  supportsDesktopImagePaste,
  TerminalGatewayService,
} from '../core/services/terminal-gateway.service';
import { TerminalPanelComponent } from './terminal-panel';
import type { TerminalPastedImages } from './terminal-pasted-images';
import type { TerminalLineText } from './terminal-links';
import type { TerminalReplayGate } from './terminal-replay-gate';

const readText = vi.fn();
const readPaths = vi.fn();
const writeText = vi.fn();

interface ClipboardHandlers {
  terminal: Terminal;
  pastedImages: TerminalPastedImages;
  terminalLine(row: number): TerminalLineText;
  replayGate: TerminalReplayGate;
  initializeRuntime(): Promise<void>;
  runtimeReady: boolean;
  attachedRevision: number | null;
  imageUpload(): { phase: string; percent: number | null } | null;
  pasteTerminalImage(image: Blob): Promise<void>;
  handleCustomKey(event: KeyboardEvent): boolean;
  handleBrowserPaste(event: ClipboardEvent): void;
  handleContextMenu(event: MouseEvent): void;
  pasteFromClipboard(): Promise<void>;
  copyForProgram(payload: string): boolean;
  activateOscLink(event: MouseEvent, uri: string): void;
  openLink(link: { kind: 'url' | 'path'; text: string; line?: number; column?: number }): Promise<void>;
}

describe('terminal clipboard interactions', () => {
  let fixture: ComponentFixture<TerminalPanelComponent>;
  let handlers: ClipboardHandlers;
  const write = vi.fn();
  const pasteImage = vi.fn();
  const pasteWindowsClipboardImage = vi.fn();
  const openUrl = vi.fn();
  const openPath = vi.fn();
  const previewOpenUrl = vi.fn();
  const previewOpenUserPath = vi.fn();
  const session: TerminalSession = {
    id: 'paste-terminal',
    name: 'PowerShell',
    agentType: 'shell',
    runtimeRevision: 5,
    status: 'IDLE',
    shell: 'powershell.exe',
    workingDirectory: 'C:\\',
    model: '',
    branch: '',
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {
      invoke: (command: string, args?: { text: string }) => {
        if (command === 'read_clipboard_file_paths') return readPaths();
        if (command === 'plugin:clipboard-manager|read_text') return readText();
        if (command === 'plugin:clipboard-manager|write_text') return writeText(args?.text);
        throw new Error(`Unexpected native command: ${command}`);
      },
    };
    write.mockResolvedValue(undefined);
    pasteImage.mockResolvedValue('image-web.png');
    pasteWindowsClipboardImage.mockResolvedValue({ name: 'image-native.png', png: btoa('native') });
    openUrl.mockResolvedValue(undefined);
    previewOpenUserPath.mockResolvedValue(undefined);
    readPaths.mockResolvedValue(null);
    vi.mocked(readText).mockResolvedValue('  中文\r\nsecond line\t ');
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TerminalGatewayService,
          useValue: { write, pasteImage, pasteWindowsClipboardImage, openUrl, openPath, setPalette: vi.fn(), setVisible: vi.fn(), onReconnected: () => () => undefined },
        },
        {
          provide: ProjectPreviewService,
          useValue: { openUrl: previewOpenUrl, openUserPath: previewOpenUserPath },
        },
        { provide: PtyBackendService, useValue: { backend: signal(null) } },
      ],
    });
    // Open xterm so the capture listener competes with its real textarea paste handler.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    TestBed.overrideComponent(TerminalPanelComponent, {
      set: { template: '<div #terminal></div>' },
    });
    await TestBed.compileComponents();
    TestBed.inject(I18nService).setPreference('en');
    openPanel(session);
  });

  afterEach(() => {
    fixture?.destroy();
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    document.querySelectorAll('meta[name="termexo-remote"]').forEach((element) => element.remove());
    vi.restoreAllMocks();
  });

  function openPanel(input: TerminalSession, reveal = true) {
    fixture?.destroy();
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', input);
    fixture.componentRef.setInput('visible', false);
    handlers = fixture.componentInstance as unknown as ClipboardHandlers;
    vi.spyOn(handlers, 'initializeRuntime').mockResolvedValue(undefined);
    fixture.detectChanges();
    if (!reveal) return;
    // Keyboard and clipboard events target the textarea after revealing a background tab.
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    handlers.attachedRevision = input.runtimeRevision ?? 0;
    handlers.runtimeReady = true;
  }

  it('answers live cursor queries in a hidden desktop tab before attaching the renderer once', async () => {
    openPanel(session, false);
    const terminal = handlers.terminal;
    expect(terminal.element).toBeUndefined();
    const open = vi.spyOn(terminal, 'open');
    await new Promise<void>(done => terminal.write('abc\x1b[6n', done));
    expect(write).toHaveBeenCalledExactlyOnceWith(session, '\x1b[1;4R');
    for (const visible of [true, false, true]) {
      fixture.componentRef.setInput('visible', visible);
      fixture.detectChanges();
    }
    expect(open).toHaveBeenCalledTimes(1);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('abc');
    expect(handlers.initializeRuntime).toHaveBeenCalledTimes(1);
  });

  function openRemoteTerminal() {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.21.3', secure: false });
    document.head.append(marker);
    openPanel(session);
  }

  function browserPaste(text: string, files: File[] = []): ClipboardEvent {
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { files, items: [], getData: () => text },
    });
    return event;
  }

  const codex: TerminalSession = { ...session, agentType: 'codex', runtimeRevision: 3 };

  function windowsPasteKey(overrides: KeyboardEventInit = {}): boolean {
    return handlers.terminal.textarea!.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true, cancelable: true, ...overrides,
    }));
  }

  function openWindowsCodex() {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    openPanel(codex);
  }

  async function drawOutput(data: string) {
    await new Promise<void>((done) => handlers.terminal.write(data, done));
    handlers.pastedImages.bindLabels();
  }

  function imageLinks(row: number): ILink[] {
    return handlers.pastedImages.links(handlers.terminalLine(row), row);
  }

  it('follows agy from a media chip to a combined image row, without linking earlier messages', async () => {
    openPanel({ ...session, agentType: 'antigravity', runtimeRevision: 7 });
    const images = handlers.pastedImages;
    const sent = ' ▸ 📎 2 image(s) (50 KB)  (ctrl+o to expand)';
    await drawOutput(sent + '\r\n');
    await handlers.pasteTerminalImage(new Blob(['one']));
    await drawOutput(' ▸ 📎 1 Media(s) attached');
    const first = imageLinks(2)[0];
    expect(first?.text).toBe('📎 1 Media(s) attached');
    await handlers.pasteTerminalImage(new Blob(['two']));
    await drawOutput('\r\x1b[2K ▸ 📎 2 Media(s) attached');
    expect(imageLinks(2)).toHaveLength(1);
    first.activate(new MouseEvent('mouseup'), first.text);
    expect(images.selected()).toBeNull();

    images.submit();
    await drawOutput('\r\x1b[2K\r\n' + sent);
    expect(imageLinks(1)).toEqual([]);
    const [link] = imageLinks(3);
    expect(link.text).toBe('📎 2 image(s) (50 KB)');
    link.hover!(new MouseEvent('mousemove'), link.text);
    expect(images.hover()?.image).toBe(images.items()[0]);
    expect(images.hover()?.group).toEqual(images.items());
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBe(images.items()[0]);
    images.dismiss();
    await handlers.pasteTerminalImage(new Blob(['three']));
    await drawOutput('\r\n ▸ 📎 1 image(s) (45 KB)  (ctrl+o to expand)');
    const [next] = imageLinks(4);
    next.activate(new MouseEvent('mouseup'), next.text);
    expect(images.selected()).toBe(images.items()[2]);
    expect(images.viewerItems()).toEqual([images.items()[2]]);
    images.dismiss();
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBe(images.items()[0]);
    expect(images.viewerItems()).toEqual(images.items().slice(0, 2));
    images.dismiss();
    expect(images.viewerItems()).toHaveLength(3);
    expect(write).not.toHaveBeenCalled();
    expect(previewOpenUserPath).not.toHaveBeenCalled();
  });

  it('links an agy attachment split over wide characters and wrapped terminal rows', async () => {
    openPanel({ ...session, agentType: 'antigravity', runtimeRevision: 7 });
    handlers.terminal.resize(19, 8);
    const images = handlers.pastedImages;
    await handlers.pasteTerminalImage(new Blob(['one']));
    await drawOutput('图片 ▸ 📎 1 media attached (image/png, 56 KB, 800x600)  (ctrl+o to expand)');
    const [link] = imageLinks(2);
    expect(link.text).toBe('📎 1 media attached (image/png, 56 KB, 800x600)');
    expect(link.range.start).toEqual({ x: 8, y: 1 });
    expect(imageLinks(3)).toHaveLength(1);
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBe(images.items()[0]);
    images.dismiss();
    await drawOutput('\r\nplain 1 image(s) (56 KB)\r\n📎 3 media attached');
    expect(imageLinks(5)).toEqual([]);
    expect(imageLinks(7)).toEqual([]);
  });

  it('ignores a quoted attachment count when an agent has individual image labels', async () => {
    openWindowsCodex();
    await handlers.pasteTerminalImage(new Blob(['one']));
    await drawOutput('> [Image #1]');
    handlers.pastedImages.submit();
    await drawOutput('\r\nExample: 📎 1 image(s) (45 KB)');
    expect(imageLinks(1).map((link) => link.text)).toEqual(['[Image #1]']);
    expect(imageLinks(2)).toEqual([]);
  });

  it('prefers the posted agy row over a leftover draft and ignores quoted repeats', async () => {
    openPanel({ ...session, agentType: 'antigravity', runtimeRevision: 7 });
    await handlers.pasteTerminalImage(new Blob(['one']));
    await drawOutput('📎 1 imagery\r\n📎 1 media attached');
    expect(imageLinks(1)).toEqual([]);
    expect(imageLinks(2)).toHaveLength(1);
    handlers.pastedImages.submit();
    await drawOutput('\r\n▸ 📎 1 image(s) (45 KB)\r\nExample: 📎 1 image(s) (45 KB)');
    expect(imageLinks(2)).toEqual([]);
    expect(imageLinks(3)).toHaveLength(1);
    expect(imageLinks(4)).toEqual([]);
  });

  it('retires an incomplete group after eviction without losing the remaining image in the gallery', async () => {
    openPanel({ ...session, agentType: 'antigravity', runtimeRevision: 7 });
    const images = handlers.pastedImages;
    for (const name of ['first', 'second']) images.remember(name + '.png', btoa(name), new Map());
    await drawOutput('▸ 📎 2 image(s) (50 KB)');
    images.submit();
    const [link] = imageLinks(1);
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.viewerItems()).toHaveLength(2);
    for (let i = 0; i < 15; ++i) images.remember('image-' + i + '.png', btoa(String(i)), images.beforePaste());
    expect(images.selected()).toBeNull();
    expect(imageLinks(1)).toEqual([]);
    expect(images.viewerItems()[0].name).toBe('second.png');
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBeNull();
  });

  it('links each repeated number to its own paste and leaves earlier history alone', async () => {
    openWindowsCodex();
    const images = handlers.pastedImages;
    await drawOutput('> [Image #1] old\r\n');
    await handlers.pasteTerminalImage(new Blob(['first']));
    await drawOutput('> [Image #1] ');
    await handlers.pasteTerminalImage(new Blob(['second']));
    await drawOutput('[Image #2]');
    images.submit();
    await drawOutput('\r\nanswer mentions [Image #1]\r\n');
    await handlers.pasteTerminalImage(new Blob(['third']));
    await drawOutput('> [Image #1]');
    expect(imageLinks(1)).toHaveLength(0);
    expect(imageLinks(3)).toHaveLength(0);
    const links = [...imageLinks(2), ...imageLinks(4)];
    expect(links.map((link) => link.text)).toEqual(['[Image #1]', '[Image #2]', '[Image #1]']);
    links.forEach((link, i) => {
      link.activate(new MouseEvent('mouseup'), link.text);
      expect(images.selected()?.src).toBe('data:image/png;base64,' + btoa(['first', 'second', 'third'][i]));
      images.dismiss();
    });
    expect(write).not.toHaveBeenCalled();
    expect(previewOpenUserPath).not.toHaveBeenCalled();
  });

  it('previews the full staged path across wraps and keeps the active hover on a repaint', async () => {
    openPanel({ ...session, agentType: 'pi', runtimeRevision: 3 });
    handlers.terminal.resize(22, 8);
    const images = handlers.pastedImages;
    await handlers.pasteTerminalImage(new Blob(['test']));
    const staged = 'C:\\Users\\Test User\\AppData\\Local\\Temp\\termexo-clipboard-abc\\image-web.png';
    await drawOutput('> "' + staged + '"');
    const [link] = imageLinks(1);
    expect(link.text).toBe(staged);
    expect(link.range.start).toEqual({ x: 3, y: 1 });
    const [fresh] = imageLinks(4);
    expect(fresh.range).toEqual(link.range);
    const mouse = new MouseEvent('mousemove');
    link.hover!(mouse, link.text);
    fresh.hover!(mouse, fresh.text);
    link.dispose!();
    expect(images.hover()?.image).toBe(images.items()[0]);
    fresh.leave!(mouse, fresh.text);
    expect(images.hover()).toBeNull();
    fresh.activate(new MouseEvent('mouseup'), fresh.text);
    expect(images.selected()).toBe(images.items()[0]);
    expect(previewOpenUserPath).not.toHaveBeenCalled();
  });

  it.each([true, false])('forgets a cleared prompt before a new image reuses its row and number (sent: %s)', async (sent) => {
    openWindowsCodex();
    const images = handlers.pastedImages;
    await handlers.pasteTerminalImage(new Blob(['first']));
    await drawOutput('> [Image #1]');
    const oldLink = imageLinks(1)[0];
    if (sent) images.submit();
    await drawOutput('\r\x1b[2K> ');
    await handlers.pasteTerminalImage(new Blob(['second']));
    await drawOutput('[Image #1]');
    const [current] = imageLinks(1);
    current.activate(new MouseEvent('mouseup'), current.text);
    expect(images.selected()).toBe(images.items()[1]);
    images.dismiss();
    oldLink.activate(new MouseEvent('mouseup'), oldLink.text);
    expect(images.selected()).toBeNull();
    expect(images.items()).toHaveLength(2);
  });

  it('follows wrapped markers, wide glyphs, composer redraws and scrollback', async () => {
    openWindowsCodex();
    handlers.terminal.resize(16, 6);
    await handlers.pasteTerminalImage(new Blob(['first']));
    await drawOutput('中文标题 [Image #1]');
    expect(imageLinks(1)[0].range).toEqual({ start: { x: 10, y: 1 }, end: { x: 3, y: 2 } });
    expect(imageLinks(2)[0].text).toBe('[Image #1]');
    handlers.pastedImages.submit();
    await drawOutput('\x1b[2J\x1b[4;1H> [Image #1]');
    expect(imageLinks(4)).toHaveLength(1);
    await drawOutput('\r\n'.repeat(12));
    expect(imageLinks(4)).toHaveLength(1);
  });

  it('keeps the normal screen intact while an alternate-screen agent reuses image numbers', async () => {
    openWindowsCodex();
    const images = handlers.pastedImages;
    await handlers.pasteTerminalImage(new Blob(['normal']));
    await drawOutput('[Image 1]');
    images.submit();
    await drawOutput('\x1b[?1049h\x1b[H');
    for (const label of ['[Image 1]', '[Pasted image #1]', '[图片 1]']) {
      await drawOutput('\r\x1b[2K');
      await handlers.pasteTerminalImage(new Blob([label]));
      await drawOutput(label);
      const [link] = imageLinks(1);
      link.activate(new MouseEvent('mouseup'), link.text);
      expect(images.selected()).toBe(images.items().at(-1));
      images.dismiss();
      images.submit();
    }
    await drawOutput('\x1b[?1049l');
    const [normal] = imageLinks(1);
    normal.activate(new MouseEvent('mouseup'), normal.text);
    expect(images.selected()).toBe(images.items()[0]);
  });

  it('never previews fabricated paths, keeps only recent images and releases old links on restart', async () => {
    openWindowsCodex();
    const images = handlers.pastedImages;
    await handlers.pasteTerminalImage(new Blob(['first']));
    await drawOutput('C:\\tmp\\image-web.png C:\\tmp\\image-unknown.png');
    const links = imageLinks(1);
    expect(links.map((link) => link.text)).toEqual(['image-web.png']);
    handlers.activateOscLink(new MouseEvent('mouseup'), 'file:///C:/Temp/termexo-clipboard-123/image-web.png');
    expect(images.selected()).toBe(images.items()[0]);
    expect(previewOpenUserPath).not.toHaveBeenCalled();
    images.dismiss();
    const link = links[0];
    link.activate(new MouseEvent('mouseup', { button: 2 }), link.text);
    expect(images.selected()).toBeNull();
    const selection = vi.spyOn(handlers.terminal, 'hasSelection').mockReturnValue(true);
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBeNull();
    selection.mockRestore();
    for (let i = 0; i < 17; ++i) images.remember('image-' + i + '.jpg', btoa(String(i)), new Map());
    expect(images.items().length).toBe(16);
    link.activate(new MouseEvent('mouseup'), link.text);
    expect(images.selected()).toBeNull();
    expect(images.items()[0].src).toBe('data:image/jpeg;base64,' + btoa('1'));
    images.open(images.items()[0]);
    fixture.componentRef.setInput('session', { ...codex, runtimeRevision: 4 });
    fixture.detectChanges();
    expect(images.items()).toEqual([]);
    expect(images.selected()).toBeNull();
  });

  it('does not attach a delayed preview to a replacement terminal', async () => {
    openWindowsCodex();
    let finish!: (name: string) => void;
    pasteImage.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    const done = handlers.pasteTerminalImage(new Blob(['old']));
    await vi.waitFor(() => expect(pasteImage).toHaveBeenCalledOnce());
    fixture.componentRef.setInput('session', { ...codex, runtimeRevision: 4 });
    fixture.detectChanges();
    finish('image-old.png');
    await done;
    expect(handlers.pastedImages.items()).toEqual([]);
  });

  it('consumes Windows Ctrl+V even when a bitmap has no WebView paste event', async () => {
    openWindowsCodex();
    expect(windowsPasteKey()).toBe(false);
    expect(windowsPasteKey({ repeat: true })).toBe(false);
    expect(handlers.terminal.textarea!.dispatchEvent(browserPaste('second representation'))).toBe(false);
    await vi.waitFor(() => expect(pasteWindowsClipboardImage).toHaveBeenCalledExactlyOnceWith(codex, 3));
    await Promise.resolve();
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(pasteImage).not.toHaveBeenCalled();
    expect(handlers.imageUpload()).toBeNull();
  });

  it('inserts Windows Ctrl+V text as a single Codex paste without a submit key', async () => {
    openWindowsCodex();
    pasteWindowsClipboardImage.mockResolvedValueOnce(null);
    expect(windowsPasteKey({ key: '\x16' })).toBe(false);
    await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(codex, '\x1b[200~  中文\nsecond line\t \x1b[201~'));
    expect(pasteWindowsClipboardImage).toHaveBeenCalledOnce();
    expect(readText).toHaveBeenCalledOnce();
    expect(handlers.imageUpload()).toBeNull();
  });

  it('reports a Windows image failure once, without pasting text, and lets the user retry', async () => {
    openWindowsCodex();
    const notice = vi.fn();
    fixture.componentInstance.interactionFailed.subscribe(notice);
    pasteWindowsClipboardImage.mockRejectedValueOnce(new Error('Invalid clipboard bitmap'));
    expect(windowsPasteKey({ key: 'Unidentified' })).toBe(false);
    await vi.waitFor(() => expect(notice).toHaveBeenCalledExactlyOnceWith('Could not paste from the clipboard: Invalid clipboard bitmap'));
    expect(handlers.imageUpload()).toBeNull();
    expect(windowsPasteKey()).toBe(false);
    await vi.waitFor(() => expect(pasteWindowsClipboardImage).toHaveBeenCalledTimes(2));
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['codex', 'claude', 'antigravity', 'opencode', 'grok', 'pi', 'amp', 'kimi'] as const)(
    'inserts copied Explorer paths once in %s without submitting or staging images', async agentType => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
      const agent = { ...codex, agentType };
      openPanel(agent);
      const paths = 'C:\\资料\\设计.png "D:\\project files\\draft.md"';
      readPaths.mockResolvedValueOnce(paths);
      expect(windowsPasteKey()).toBe(false);
      expect(windowsPasteKey({ repeat: true })).toBe(false);
      expect(handlers.terminal.textarea!.dispatchEvent(browserPaste('fallback'))).toBe(false);
      await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(agent, '\x1b[200~' + paths + '\x1b[201~'));
      expect(readPaths).toHaveBeenCalledOnce();
      expect(readText).not.toHaveBeenCalled();
      expect(pasteWindowsClipboardImage).not.toHaveBeenCalled();
      expect(pasteImage).not.toHaveBeenCalled();
    },
  );

  it.each(['right click', 'Ctrl+Shift+V', 'Shift+Insert', 'native file paste'])(
    'uses the original path for %s', async gesture => {
      openWindowsCodex();
      readPaths.mockResolvedValueOnce('C:\\demo.png');
      if (gesture === 'right click') handlers.handleContextMenu(new MouseEvent('contextmenu'));
      if (gesture === 'Ctrl+Shift+V') windowsPasteKey({ shiftKey: true });
      if (gesture === 'Shift+Insert') windowsPasteKey({ ctrlKey: false, shiftKey: true, key: 'Insert', code: 'Insert' });
      if (gesture === 'native file paste') {
        const file = new File(['preview'], 'demo.png', { type: 'image/png' });
        handlers.terminal.textarea!.dispatchEvent(browserPaste('fallback', [file]));
      }
      await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(codex, '\x1b[200~C:\\demo.png\x1b[201~'));
      expect(readText).not.toHaveBeenCalled();
      expect(pasteImage).not.toHaveBeenCalled();
    },
  );

  it('discards file paths when the attached terminal restarts during the read', async () => {
    openWindowsCodex();
    let finish!: (value: string) => void;
    readPaths.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    const paste = handlers.pasteFromClipboard();
    handlers.attachedRevision = 4;
    finish('C:\\old.md');
    await paste;
    expect(write).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });

  it('allows another paste after a failed file read without writing an unrelated fallback', async () => {
    openWindowsCodex();
    const notice = vi.fn();
    fixture.componentInstance.interactionFailed.subscribe(notice);
    readPaths.mockRejectedValueOnce(new Error('Clipboard is busy')).mockResolvedValueOnce('C:\\retry.txt');
    await handlers.pasteFromClipboard();
    expect(notice).toHaveBeenCalledExactlyOnceWith('Could not paste from the clipboard: Clipboard is busy');
    expect(write).not.toHaveBeenCalled();
    await handlers.pasteFromClipboard();
    expect(write).toHaveBeenCalledExactlyOnceWith(codex, '\x1b[200~C:\\retry.txt\x1b[201~');
    expect(readText).not.toHaveBeenCalled();
  });

  it('never queries desktop file paths for shell, account login or remote agent input', async () => {
    await handlers.pasteFromClipboard();
    openPanel({ ...codex, accountLogin: true });
    await handlers.pasteFromClipboard();
    openRemoteTerminal();
    openPanel(codex);
    handlers.terminal.textarea!.dispatchEvent(browserPaste('remote'));
    expect(readPaths).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('does not write a deferred Windows text paste into a restarted terminal', async () => {
    openWindowsCodex();
    pasteWindowsClipboardImage.mockResolvedValueOnce(null);
    let complete!: (text: string) => void;
    readText.mockImplementationOnce(() => new Promise<string>((resolve) => { complete = resolve; }));
    expect(windowsPasteKey()).toBe(false);
    await vi.waitFor(() => expect(readText).toHaveBeenCalledOnce());
    handlers.attachedRevision = 4;
    complete('old session');
    await Promise.resolve();
    await Promise.resolve();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps Windows Ctrl+Shift+V and account login on the existing text route', async () => {
    openWindowsCodex();
    expect(windowsPasteKey({ shiftKey: true })).toBe(false);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    openPanel({ ...codex, accountLogin: true });
    expect(windowsPasteKey()).toBe(false);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(pasteWindowsClipboardImage).not.toHaveBeenCalled();
  });

  it('pastes the desktop Codex image once without also sending its text or Enter', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Linux');
    openPanel(codex);
    const textarea = handlers.terminal.textarea!;
    const key = { key: 'v', ctrlKey: true, bubbles: true, cancelable: true };
    expect(textarea.dispatchEvent(new KeyboardEvent('keydown', key))).toBe(true);
    expect(textarea.dispatchEvent(new KeyboardEvent('keydown', { ...key, repeat: true }))).toBe(false);
    const image = new File(['fixture'], 'image.png', { type: 'image/png' });
    expect(textarea.dispatchEvent(browserPaste('fallback text', [image]))).toBe(false);
    await vi.waitFor(() => expect(pasteImage).toHaveBeenCalledExactlyOnceWith(codex, 3, btoa('fixture')));
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps desktop Codex text paste intact and consumes it before xterm', () => {
    openPanel(codex);
    const text = '  first\r\nsecond\t ';
    expect(handlers.terminal.textarea!.dispatchEvent(browserPaste(text))).toBe(false);
    expect(write).toHaveBeenCalledExactlyOnceWith(codex, '\x1b[200~  first\nsecond\t \x1b[201~');
    expect(pasteImage).not.toHaveBeenCalled();
  });

  it.each(['claude', 'antigravity', 'opencode', 'grok', 'pi', 'amp', 'kimi'] as const)(
    'preserves blank lines and trailing line endings for %s without submitting', async (agentType) => {
      const agent = { ...session, agentType };
      openPanel(agent);
      readText.mockResolvedValueOnce('  first\r\n\r\n中🙂\rfinal\n');
      const status = vi.fn();
      fixture.componentInstance.statusChanged.subscribe(status);
      await handlers.pasteFromClipboard();
      expect(write).toHaveBeenCalledExactlyOnceWith(agent, '\x1b[200~  first\n\n中🙂\nfinal\n\x1b[201~');
      expect(status).not.toHaveBeenCalled();
    },
  );

  it('captures a large native paste once, preserves the entire payload and contains embedded escape sequences', () => {
    openPanel(codex);
    const block = '中文🙂\tline\r\n'.repeat(65_536);
    const status = vi.fn();
    const captured = vi.fn();
    fixture.componentInstance.statusChanged.subscribe(status);
    fixture.componentInstance.inputCaptured.subscribe(captured);
    handlers.terminal.textarea!.dispatchEvent(browserPaste(block + '\x1b[201~\r'));
    expect(write).toHaveBeenCalledOnce();
    const data = write.mock.calls[0][1];
    expect(data).toBe('\x1b[200~' + '中文🙂\tline\n'.repeat(65_536) + '[201~\n\x1b[201~');
    expect(captured).toHaveBeenCalledExactlyOnceWith({ terminalId: codex.id, data });
    expect(status).not.toHaveBeenCalled();
  });

  it('uses one bracketed insertion for remote Agent text even if the mode flag was missed', () => {
    openRemoteTerminal();
    openPanel(codex);
    handlers.terminal.textarea!.dispatchEvent(browserPaste('first\r\nsecond\n'));
    expect(write).toHaveBeenCalledExactlyOnceWith(codex, '\x1b[200~first\nsecond\n\x1b[201~');
  });

  it('drops a late right-click clipboard read after a restart', async () => {
    openPanel(codex);
    let finish!: (text: string) => void;
    readText.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    const operation = handlers.pasteFromClipboard();
    fixture.componentRef.setInput('session', { ...codex, runtimeRevision: 4 });
    finish('must not reach a replacement');
    await operation;
    expect(write).not.toHaveBeenCalled();
  });

  it('reads the Codex image explicitly when Ctrl+V is not the system paste shortcut', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
    const image = new Blob(['fixture'], { type: 'image/png' });
    const read = vi.fn().mockResolvedValue([{ types: [image.type], getType: async () => image }]);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { read } } }));
    openPanel(codex);
    const key = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, cancelable: true });
    expect(handlers.terminal.textarea!.dispatchEvent(key)).toBe(false);
    await vi.waitFor(() => expect(pasteImage).toHaveBeenCalledExactlyOnceWith(codex, 3, btoa('fixture')));
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps the native text shortcut for desktop Codex account login', async () => {
    const login = { ...codex, accountLogin: true };
    openPanel(login);
    const key = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, cancelable: true });
    expect(handlers.terminal.textarea!.dispatchEvent(key)).toBe(false);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(readText).toHaveBeenCalledOnce();
    expect(pasteImage).not.toHaveBeenCalled();
  });

  it('lets the browser supply a remote Ctrl+V or Cmd+V paste and sends only the image', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
    openRemoteTerminal();
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      const key = new KeyboardEvent('keydown', { key: 'v', ...modifiers, cancelable: true });
      expect(handlers.handleCustomKey(key)).toBe(false);
      expect(key.defaultPrevented).toBe(false);
    }
    const image = new File(['fixture'], 'image.png', { type: 'image/png' });
    const event = browserPaste('text representation', [image]);
    let acknowledge!: () => void;
    pasteImage.mockImplementationOnce(() => new Promise<void>((resolve) => { acknowledge = resolve; }));
    handlers.handleBrowserPaste(event);
    expect(handlers.imageUpload()).toEqual({ phase: 'reading', percent: null });
    await vi.waitFor(() => expect(pasteImage).toHaveBeenCalledExactlyOnceWith(session, 5, btoa('fixture')));
    expect(handlers.imageUpload()).toEqual({ phase: 'sending', percent: null });
    expect(event.defaultPrevented).toBe(true);
    expect(pasteWindowsClipboardImage).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    acknowledge();
    await vi.waitFor(() => expect(handlers.imageUpload()).toBeNull());
  });

  it('clears the image upload progress when the host rejects the image', async () => {
    openRemoteTerminal();
    pasteImage.mockRejectedValueOnce(new Error('connection closed'));
    await expect(handlers.pasteTerminalImage(new Blob(['fixture']))).rejects.toThrow('connection closed');
    expect(handlers.pastedImages.items()).toEqual([]);
    expect(handlers.imageUpload()).toBeNull();
  });

  it('keeps a remote clipboard paste containing only text unchanged', async () => {
    openRemoteTerminal();
    const event = browserPaste('  中文\r\nsecond line\t ');
    handlers.handleBrowserPaste(event);
    expect(event.defaultPrevented).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(session, '  中文\r\nsecond line\t ');
    expect(pasteImage).not.toHaveBeenCalled();
  });

  for (const combination of [
    { key: 'v', ctrlKey: true },
    { key: 'V', ctrlKey: true, shiftKey: true },
    { key: 'Insert', shiftKey: true },
  ]) {
    it(`pastes ${JSON.stringify(combination)} exactly once with no extra Enter`, async () => {
      const event = new KeyboardEvent('keydown', { ...combination, cancelable: true });
      expect(handlers.handleCustomKey(event)).toBe(false);
      expect(event.defaultPrevented).toBe(true);
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledExactlyOnceWith(session, '  中文\r\nsecond line\t '),
      );
      expect(readText).toHaveBeenCalledOnce();
    });
  }

  it('pastes on right-click with no selection', async () => {
    const event = new MouseEvent('contextmenu', { cancelable: true });
    handlers.handleContextMenu(event);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  });

  const copyKey = (options: KeyboardEventInit = {}) =>
    handlers.terminal.textarea!.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'c', code: 'KeyC', keyCode: 67, ctrlKey: true, bubbles: true, cancelable: true, ...options,
    }));

  async function selectOutput() {
    await new Promise<void>(done => handlers.terminal.write('before text after', done));
    handlers.terminal.select(7, 0, 4);
    expect(handlers.terminal.getSelection()).toBe('text');
  }

  it.each([
    { agentType: 'claude', key: {} },
    { agentType: 'codex', key: { key: 'C', shiftKey: true } },
    { agentType: 'shell', key: { key: '\x03' } },
    { agentType: 'opencode', key: { metaKey: true, ctrlKey: false } },
  ] as const)('copies the xterm selection once without interrupting $agentType', async ({agentType, key}) => {
    openPanel({ ...session, agentType });
    await selectOutput();
    expect(copyKey(key)).toBe(false);
    await vi.waitFor(() => expect(handlers.terminal.hasSelection()).toBe(false));
    expect(copyKey({ ...key, repeat: true })).toBe(false);
    expect(writeText).toHaveBeenCalledExactlyOnceWith('text');
    expect(write).not.toHaveBeenCalled();
    copyKey();
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentType }), '\x03');
  });

  it('leaves Ctrl+C to the running program when xterm has no selection', () => {
    copyKey();
    expect(writeText).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith(session, '\x03');
  });

  it('keeps the selection on a clipboard error and never sends an interrupt', async () => {
    const notice = vi.fn();
    fixture.componentInstance.interactionFailed.subscribe(notice);
    writeText.mockRejectedValueOnce(new Error('busy'));
    await selectOutput();
    copyKey();
    await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
    expect(handlers.terminal.getSelection()).toBe('text');
    expect(write).not.toHaveBeenCalled();
  });

  it('does not clear a newer selection while the clipboard write is pending', async () => {
    let done!: () => void;
    writeText.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
    await selectOutput();
    copyKey();
    handlers.terminal.select(0, 0, 6);
    done();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('text');
    expect(handlers.terminal.getSelection()).toBe('before');
    expect(write).not.toHaveBeenCalled();
  });

  it('uses the viewer clipboard on a remote connection', async () => {
    openRemoteTerminal();
    const localCopy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'Test', clipboard: { writeText: localCopy } });
    await selectOutput();
    copyKey();
    await vi.waitFor(() => expect(localCopy).toHaveBeenCalledExactlyOnceWith('text'));
    expect(writeText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('ignores key repeats, keyup and empty clipboard contents', async () => {
    handlers.handleCustomKey(
      new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, repeat: true }),
    );
    handlers.handleCustomKey(new KeyboardEvent('keyup', { key: 'v', ctrlKey: true }));
    expect(readText).not.toHaveBeenCalled();
    vi.mocked(readText).mockResolvedValue('');
    await handlers.pasteFromClipboard();
    expect(write).not.toHaveBeenCalled();
  });

  it('reports a paste failure through the toast output without marking the agent failed', async () => {
    const notice = vi.fn();
    const status = vi.fn();
    fixture.componentInstance.interactionFailed.subscribe(notice);
    fixture.componentInstance.statusChanged.subscribe(status);
    vi.mocked(readText).mockRejectedValue('Clipboard is busy');
    await handlers.pasteFromClipboard();
    expect(notice).toHaveBeenCalledWith('Could not paste from the clipboard: Clipboard is busy');
    expect(write).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it('keeps a completed operation console read-only for paste and special keys', async () => {
    fixture.componentRef.setInput('session', { ...session, commonActionId: 'test', status: 'COMPLETED' });
    await handlers.pasteFromClipboard();
    handlers.handleCustomKey(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true }));
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('preserves a right-click selection when copying fails instead of pasting', async () => {
    const notice = vi.fn();
    fixture.componentInstance.interactionFailed.subscribe(notice);
    vi.spyOn(handlers.terminal, 'getSelection').mockReturnValue('selected text');
    const clear = vi.spyOn(handlers.terminal, 'clearSelection');
    vi.mocked(writeText).mockRejectedValue('Clipboard is busy');
    handlers.handleContextMenu(new MouseEvent('contextmenu'));
    await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
    expect(clear).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });

  it('refuses background and replayed OSC 52 writes even with native clipboard access', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    handlers.copyForProgram('c;' + btoa('program text'));
    focus.mockReturnValue(true);
    handlers.replayGate.begin();
    handlers.copyForProgram('c;' + btoa('program text'));
    expect(writeText).not.toHaveBeenCalled();
    handlers.replayGate.end();
    handlers.copyForProgram('c;' + btoa('program text'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('program text');
  });

  it.each([
    ['codex', '[Image #1]'],
    ['claude', '[Image #1]'],
    ['antigravity', '📎 1 media attached'],
    ['opencode', '[Image 1]'],
    ['grok', '[Image #1: 12 KB]'],
    ['pi', '/tmp/termexo-clipboard-abc/image-native.png'],
    ['amp', 'image-native.png'],
    ['kimi', '[image:K4mCVab12xYZ.png,1200x800]'],
  ] as const)(
    'supports desktop Ctrl+V image paste in %s on Windows and non-Windows desktop', async (agentType, marker) => {
      expect(supportsDesktopImagePaste(agentType)).toBe(true);
      expect(supportsDesktopImagePaste('shell')).toBe(false);

      const agent: TerminalSession = { ...session, id: `${agentType}-1`, agentType, runtimeRevision: 7 };
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
      openPanel(agent);
      expect(windowsPasteKey()).toBe(false);
      await vi.waitFor(() => expect(pasteWindowsClipboardImage).toHaveBeenCalledExactlyOnceWith(agent, 7));
      const images = handlers.pastedImages;
      expect(images.items()[0].src).toBe('data:image/png;base64,' + btoa('native'));
      await drawOutput('> ' + marker);
      const link = imageLinks(1)[0];
      expect(link.text).toBe(marker);
      const mouse = new MouseEvent('mousemove', { clientX: 120, clientY: 80 });
      link.hover!(mouse, link.text);
      expect(images.hover()).toEqual({ image: images.items()[0], x: 120, y: 80 });
      link.leave!(mouse, link.text);
      expect(images.hover()).toBeNull();
      link.activate(new MouseEvent('mouseup'), link.text);
      expect(images.selected()).toBe(images.items()[0]);
      images.dismiss();
      expect(readText).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();

      // Falls back cleanly to bracketed text when Windows clipboard has no bitmap.
      pasteWindowsClipboardImage.mockResolvedValueOnce(null);
      expect(windowsPasteKey()).toBe(false);
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledExactlyOnceWith(agent, '\x1b[200~  中文\nsecond line\t \x1b[201~'),
      );

      // Non-Windows desktop agent accepts browser paste images via pasteImage.
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Linux');
      openPanel(agent);
      const image = new File(['agent-img'], 'clip.png', { type: 'image/png' });
      expect(handlers.terminal.textarea!.dispatchEvent(browserPaste('fallback', [image]))).toBe(false);
      await vi.waitFor(() => expect(pasteImage).toHaveBeenCalledExactlyOnceWith(agent, 7, btoa('agent-img')));
      expect(handlers.pastedImages.items()[0].src).toBe('data:image/png;base64,' + btoa('agent-img'));
      await drawOutput('/tmp/termexo-clipboard-123/image-web.png');
      expect(imageLinks(1).map((link) => link.text)).toEqual(['/tmp/termexo-clipboard-123/image-web.png']);
    },
  );

  it('opens only the path under Ctrl+right click, without preview or clipboard side effects', async () => {
    const terminal = handlers.terminal;
    const screen = terminal.element!.querySelector('.xterm-screen')!;
    vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, terminal.cols * 10, terminal.rows * 20));
    await drawOutput('文 file:///D:/docs/a%20b.html  src/test.rs:17:5');
    const click = (x: number) => screen.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, ctrlKey: true, clientX: x * 10 + 5, clientY: 20,
    }));
    expect(click(5)).toBe(false);
    expect(openPath).toHaveBeenCalledExactlyOnceWith('D:/docs/a b.html', session.workingDirectory);
    click(35);
    expect(openPath).toHaveBeenLastCalledWith('src/test.rs', session.workingDirectory);
    terminal.options.linkHandler!.hover!(new MouseEvent('mousemove'), 'file:///D:/example.md',
      { start: { x: 1, y: 1 }, end: { x: 2, y: 1 } });
    click(1);
    expect(openPath).toHaveBeenLastCalledWith('D:/example.md', session.workingDirectory);
    click(64);
    expect(openPath).toHaveBeenCalledTimes(3);
    expect(previewOpenUserPath).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('opens external OSC 8 and plain terminal URLs in the system browser while keeping localhost in preview', async () => {
    const agy: TerminalSession = {
      ...session,
      id: 'agy-links',
      agentType: 'antigravity',
      workingDirectory: 'D:/devlop/Termexo',
    };
    openPanel(agy);
    fixture.componentRef.setInput('workspaceId', 'ws-termexo');

    // Direct left-click on an OSC 8 external URL (as printed by agy) pops open the system browser.
    handlers.terminal.options.linkHandler!.activate(
      new MouseEvent('mouseup', { button: 0 }),
      'https://www.termexo.com/',
      { start: { x: 1, y: 1 }, end: { x: 24, y: 1 } },
    );
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledExactlyOnceWith('https://www.termexo.com/'));
    expect(previewOpenUrl).not.toHaveBeenCalled();

    // Direct left-click on an OSC 8 local file URI opens the file preview at the target line.
    handlers.terminal.options.linkHandler!.activate(
      new MouseEvent('mouseup', { button: 0 }),
      'file:///D:/devlop/Termexo/README.md#L12-L20',
      { start: { x: 1, y: 2 }, end: { x: 10, y: 2 } },
    );
    await vi.waitFor(() =>
      expect(previewOpenUserPath).toHaveBeenCalledExactlyOnceWith('ws-termexo', 'D:/devlop/Termexo/README.md', {
        workingDirectory: 'D:/devlop/Termexo',
        line: 12,
        column: 1,
        continuation: undefined,
      }),
    );

    // Localhost development URLs stay in the in-app web preview tab.
    await handlers.openLink({ kind: 'url', text: 'http://localhost:5173/orders' });
    expect(previewOpenUrl).toHaveBeenCalledExactlyOnceWith('http://localhost:5173/orders', 'ws-termexo');
    expect(openUrl).toHaveBeenCalledTimes(1);

    // Non-primary clicks, active text selections, and unsafe schemes are ignored.
    handlers.activateOscLink(new MouseEvent('mouseup', { button: 2 }), 'https://example.com/');
    handlers.activateOscLink(new MouseEvent('mouseup', { button: 0 }), 'javascript:alert(1)');
    vi.spyOn(handlers.terminal, 'hasSelection').mockReturnValue(true);
    handlers.activateOscLink(new MouseEvent('mouseup', { button: 0 }), 'https://example.com/');
    expect(openUrl).toHaveBeenCalledTimes(1);
  });
});
