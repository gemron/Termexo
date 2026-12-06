import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Terminal } from '@xterm/xterm';
import { vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import type { TerminalSession } from '../core/models/workspace.models';
import { PtyBackendService } from '../core/services/pty-backend.service';
import { TerminalGatewayService } from '../core/services/terminal-gateway.service';
import { TerminalPanelComponent } from './terminal-panel';
import type { TerminalReplayGate } from './terminal-replay-gate';

const readText = vi.fn();
const writeText = vi.fn();

interface ClipboardHandlers {
  terminal: Terminal;
  replayGate: TerminalReplayGate;
  runtimeReady: boolean;
  attachedRevision: number | null;
  imageUpload(): { phase: string; percent: number | null } | null;
  pasteRemoteImage(image: Blob): Promise<void>;
  handleCustomKey(event: KeyboardEvent): boolean;
  handleBrowserPaste(event: ClipboardEvent): void;
  handleContextMenu(event: MouseEvent): void;
  pasteFromClipboard(): Promise<void>;
  copyForProgram(payload: string): boolean;
}

describe('terminal clipboard interactions', () => {
  let fixture: ComponentFixture<TerminalPanelComponent>;
  let handlers: ClipboardHandlers;
  const write = vi.fn();
  const pasteImage = vi.fn();
  const session: TerminalSession = {
    id: 'paste-terminal',
    name: 'PowerShell',
    agentType: 'shell',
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
        if (command === 'plugin:clipboard-manager|read_text') return readText();
        if (command === 'plugin:clipboard-manager|write_text') return writeText(args?.text);
        throw new Error(`Unexpected native command: ${command}`);
      },
    };
    write.mockResolvedValue(undefined);
    pasteImage.mockResolvedValue(undefined);
    vi.mocked(readText).mockResolvedValue('  中文\r\nsecond line\t ');
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TerminalGatewayService,
          useValue: { write, pasteImage, setPalette: vi.fn(), onReconnected: () => () => undefined },
        },
        { provide: PtyBackendService, useValue: { backend: signal(null) } },
      ],
    });
    // Exercise the actual handlers without opening a GPU-backed terminal or starting a PTY.
    TestBed.overrideComponent(TerminalPanelComponent, { set: { template: '' } });
    vi.spyOn(TerminalPanelComponent.prototype, 'ngAfterViewInit').mockImplementation(
      () => undefined,
    );
    await TestBed.compileComponents();
    TestBed.inject(I18nService).setPreference('en');
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', session);
    handlers = fixture.componentInstance as unknown as ClipboardHandlers;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
    handlers?.terminal.dispose();
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    document.querySelectorAll('meta[name="termexo-remote"]').forEach((element) => element.remove());
    vi.restoreAllMocks();
  });

  function openRemoteTerminal() {
    fixture.destroy();
    handlers.terminal.dispose();
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.21.3', secure: false });
    document.head.append(marker);
    fixture = TestBed.createComponent(TerminalPanelComponent);
    fixture.componentRef.setInput('session', session);
    handlers = fixture.componentInstance as unknown as ClipboardHandlers;
    fixture.detectChanges();
    handlers.attachedRevision = 5;
    handlers.runtimeReady = true;
  }

  function browserPaste(text: string, files: File[] = []): ClipboardEvent {
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { files, items: [], getData: () => text },
    });
    return event;
  }

  it('lets the browser supply a remote Ctrl+V or Cmd+V paste and sends only the image', async () => {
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
    expect(write).not.toHaveBeenCalled();
    acknowledge();
    await vi.waitFor(() => expect(handlers.imageUpload()).toBeNull());
  });

  it('clears the image upload progress when the host rejects the image', async () => {
    openRemoteTerminal();
    pasteImage.mockRejectedValueOnce(new Error('connection closed'));
    await expect(handlers.pasteRemoteImage(new Blob(['fixture']))).rejects.toThrow('connection closed');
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
});
