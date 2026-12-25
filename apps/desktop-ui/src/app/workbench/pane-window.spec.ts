import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPaneWindow, PaneWindow, type PaneTarget } from './pane-window';

class Channel {
  static channels = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    Channel.channels.add(this);
  }
  postMessage(data: unknown) {
    for (const peer of Channel.channels) {
      if (peer !== this && peer.name === this.name) peer.onmessage?.({ data });
    }
  }
  close() {
    Channel.channels.delete(this);
  }
}

const target: PaneTarget = {
  kind: 'preview',
  workspaceId: 'workspace',
  path: 'private/orders.md',
  line: 37,
  column: 4,
};

describe('independent workbench windows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('BroadcastChannel', Channel);
    vi.spyOn(document, 'baseURI', 'get').mockReturnValue(
      'https://example.test/d/host/?state=extra#hash',
    );
  });
  afterEach(() => {
    Channel.channels.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps the relay path and hands off a file location without URL parameters or opener access', async () => {
    const popup = { opener: window };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as Window);
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const source = vi.fn();
    await openPaneWindow(target, source);
    const url = new URL(String(open.mock.calls[0][0]));
    expect(url.pathname).toBe('/d/host/');
    expect(url.search).toBe('');
    expect(url.hash).toMatch(/^#pane=[0-9a-f]{32}$/);
    expect(url.href).not.toContain('orders');
    expect(popup.opener).toBeNull();
    const listener = vi.spyOn(window, 'addEventListener');
    const child = new PaneWindow(url.hash.slice(6));
    await expect(child.target).resolves.toEqual(target);
    child.focusSource();
    expect(source).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    const close = listener.mock.calls.find(([name]) => name === 'pagehide')![1] as EventListener;
    window.removeEventListener('pagehide', close);
    close(new PageTransitionEvent('pagehide'));
    expect(Channel.channels.size).toBe(1);
    vi.advanceTimersByTime(16000);
    expect(Channel.channels.size).toBe(0);
  });

  it('releases failed popups and stale requests without starting another terminal', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await expect(openPaneWindow(target, vi.fn())).rejects.toThrow('Popup blocked');
    expect(Channel.channels.size).toBe(0);
    open.mockReturnValue({ opener: null } as Window);
    await openPaneWindow({ kind: 'terminal', terminalId: 't1', workspaceId: 'w' }, vi.fn());
    expect(Channel.channels.size).toBe(1);
    vi.advanceTimersByTime(31000);
    expect(Channel.channels.size).toBe(0);
  });
});
