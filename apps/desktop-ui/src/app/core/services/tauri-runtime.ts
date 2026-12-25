import { createId } from '../models/identifiers';

/**
 * Where the Angular app is running.
 *
 * `desktop` is the Tauri WebView, `remote` a browser served by the embedded remote-access server,
 * and `preview` a plain `npm run dev` browser with no backend at all.
 */
export type RuntimeMode = 'desktop' | 'remote' | 'preview';

export interface RemoteRuntimeInfo {
  version: string;
  secure: boolean;
  headless?: boolean;
}

const REMOTE_MARKER_SELECTOR = 'meta[name="termexo-remote"]';

/** True only in the local desktop window, where native dialogs and window controls are permitted. */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    remoteRuntimeInfo() === null
  );
}

/** The marker the remote server injects into `index.html`; null anywhere else. */
export function remoteRuntimeInfo(): RemoteRuntimeInfo | null {
  const content =
    typeof document === 'undefined'
      ? null
      : document.querySelector(REMOTE_MARKER_SELECTOR)?.getAttribute('content');
  if (!content) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(content);
    if (
      value &&
      typeof value === 'object' &&
      'version' in value &&
      typeof value.version === 'string' &&
      'secure' in value &&
      typeof value.secure === 'boolean'
    ) {
      return {
        version: value.version,
        secure: value.secure,
        ...('headless' in value && value.headless === true ? { headless: true } : {}),
      };
    }
  } catch {
    // A malformed marker must never be trusted: it would make the app open a WebSocket bridge
    // against a page that is not the remote server.
  }
  return null;
}

export function runtimeMode(): RuntimeMode {
  if (remoteRuntimeInfo()) {
    return 'remote';
  }
  return isTauriRuntime() ? 'desktop' : 'preview';
}

/** True when backend commands can be invoked, whichever transport carries them. */
export function hasBackend(): boolean {
  return runtimeMode() !== 'preview';
}

let clientId: string | undefined;

/** An opaque, per-window channel id. No command, file path or connection credential goes in the URL. */
export function workbenchWindowId(): string | null {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.hash.slice(1)).get('pane');
  return id && /^[0-9a-f]{32}$/.test(id) ? id : null;
}

/**
 * Identifies this page load to the backend.
 *
 * Workspace writes carry it so the change events they trigger can be recognised as this client's
 * own echo instead of an external edit that has to be applied again.
 */
export function runtimeClientId(): string {
  if (!clientId && isTauriRuntime()) {
    const id = workbenchWindowId();
    if (id) clientId = 'pane-' + id;
  }
  // A desktop-launched server workbench keeps this non-secret id across socket
  // reconnects. The server still verifies the credentials on both connections.
  if (!clientId && remoteRuntimeInfo()?.headless && typeof window !== 'undefined') {
    const id = new URLSearchParams(window.location.hash.slice(1)).get('desktopWindow');
    if (id && /^[a-zA-Z0-9_-]{24}$/.test(id)) {
      clientId = 'tw-' + id;
    }
  }
  return (clientId ??= createId());
}
