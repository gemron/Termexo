import { createId } from '../core/models/identifiers';
import { invoke } from '../core/services/backend-bridge';
import { runtimeMode } from '../core/services/tauri-runtime';

export type PaneTarget = { workspaceId: string | null } & (
  | { kind: 'terminal'; terminalId: string }
  | {
      kind: 'preview';
      url?: string;
      path?: string;
      directory?: string;
      outsideProject?: boolean;
      line: number;
      column: number;
    }
  | { kind: 'tool'; tool: 'git' | 'tasks' | 'sessions' | 'common-actions' }
);

const channelName = (id: string) => 'termexo.workbench.' + id;

/** The new view reads its data using its own existing host authentication. Only the
 * identity of the selected tab crosses this private, same-origin channel. */
export async function openPaneWindow(target: PaneTarget, focusSource: () => void): Promise<void> {
  const id = createId().replace(/-/g, '');
  const channel = new BroadcastChannel(channelName(id));
  let timer = window.setTimeout(() => channel.close(), 30000);
  channel.onmessage = ({ data }) => {
    if (data === 'ready') {
      window.clearTimeout(timer);
      channel.postMessage({ target });
    } else if (data === 'focus') {
      focusSource();
      window.focus();
    } else if (data === 'closed') {
      // Keep the handshake alive across a refresh in the child.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => channel.close(), 15000);
    }
  };
  try {
    if (runtimeMode() === 'desktop') {
      await invoke('open_workbench_window', { id });
    } else {
      const url = new URL(document.baseURI);
      url.search = '';
      url.hash = 'pane=' + id;
      const popup = window.open(url.href, '_blank', 'popup,width=980,height=720,resizable=yes');
      if (!popup) throw new Error('Popup blocked');
      // Do not leave a window.opener reference available to subsequent navigations.
      popup.opener = null;
    }
  } catch (error) {
    window.clearTimeout(timer);
    channel.close();
    throw error;
  }
}

export class PaneWindow {
  private readonly channel: BroadcastChannel;
  readonly target: Promise<PaneTarget | null>;
  constructor(id: string) {
    this.channel = new BroadcastChannel(channelName(id));
    this.target = new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(null), 12000);
      this.channel.onmessage = ({ data }) => {
        if (!data?.target) return;
        window.clearTimeout(timer);
        this.channel.onmessage = null;
        resolve(data.target);
      };
      this.channel.postMessage('ready');
    });
    window.addEventListener('pagehide', (event) => {
      if (event.persisted) return;
      this.channel.postMessage('closed');
      this.channel.close();
    });
  }

  focusSource() {
    this.channel.postMessage('focus');
    if (runtimeMode() === 'desktop') void invoke('focus_main_workbench').catch(() => {});
  }
}
