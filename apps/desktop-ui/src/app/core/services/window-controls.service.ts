import { Injectable, signal } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';

import '../i18n/window-close.i18n';
import { isTauriRuntime } from './tauri-runtime';

export type WindowCloseBehavior = 'ask' | 'background' | 'exit';
export type WindowCloseChoice = Exclude<WindowCloseBehavior, 'ask'> | 'cancel';
const CLOSE_EVENT = 'termexo:window-close-requested';

/**
 * Drives the window buttons that stand in for the native title bar.
 *
 * The window is created undecorated so the topbar is the only chrome above the terminals, which
 * means minimising, maximising, and closing have to be offered here. The browser preview has no
 * window to control, so `available` is false there and the topbar leaves the buttons out rather
 * than showing controls that cannot work.
 */
@Injectable({ providedIn: 'root' })
export class WindowControlsService {
  private readonly appWindow = isTauriRuntime() ? getCurrentWindow() : null;
  private readonly maximizedState = signal(false);
  private readonly behaviorState = signal<WindowCloseBehavior>('ask');
  private readonly behaviorSaving = signal(this.appWindow?.label === 'main');
  private readonly behaviorError = signal(false);
  private readonly promptOpen = signal(false);
  private readonly promptBusy = signal(false);
  private readonly promptError = signal(false);

  /**
   * macOS draws its own traffic lights over the overlaid title bar, so the buttons below are not
   * offered there and the topbar leaves room for the native ones instead.
   */
  readonly nativeChrome = this.appWindow !== null && /Mac/i.test(navigator.userAgent);
  readonly available = this.appWindow !== null && !this.nativeChrome;
  private readonly windowsDesktop = this.available && /\bWindows\b/.test(navigator.userAgent);
  readonly maximized = this.maximizedState.asReadonly();
  readonly canSetCloseBehavior = this.appWindow?.label === 'main';
  readonly closeBehavior = this.behaviorState.asReadonly();
  readonly closeBehaviorSaving = this.behaviorSaving.asReadonly();
  readonly closeBehaviorError = this.behaviorError.asReadonly();
  readonly closePromptOpen = this.promptOpen.asReadonly();
  readonly closePromptBusy = this.promptBusy.asReadonly();
  readonly closePromptError = this.promptError.asReadonly();

  constructor() {
    const appWindow = this.appWindow;
    if (!appWindow) {
      return;
    }
    void this.syncMaximized();
    // Aero Snap, the double-click on the drag region, and Win+Up all resize the window without
    // going through these buttons, so the icon follows the window instead of the last click.
    void appWindow.onResized(() => void this.syncMaximized()).catch(() => undefined);
    if (this.canSetCloseBehavior) void this.initClosePrompt();
  }

  async minimize(): Promise<void> {
    await this.appWindow?.minimize();
  }

  /** Tauri handles a first press as a native drag and the second as maximize/restore.
   * Keep maximized Windows panes in place when grabbing an empty part of the tab bar.
   * Native double-click, tab reordering and controls still receive their events. */
  guardMaximizedDrag(event: MouseEvent): void {
    if (!this.windowsDesktop || !this.maximized() || event.button !== 0 || event.detail !== 1) return;
    if (!(event.target instanceof Element)) return;
    const region = event.target.closest(
      '[data-tauri-drag-region], button, input, select, textarea, a, label, [role="tab"], [role="button"], [draggable="true"], [tabindex]',
    );
    if (region?.getAttribute('data-tauri-drag-region') === 'deep') event.stopPropagation();
  }

  async toggleMaximize(): Promise<void> {
    await this.appWindow?.toggleMaximize();
    await this.syncMaximized();
  }

  async close(): Promise<void> {
    await this.appWindow?.close();
  }

  async setCloseBehavior(behavior: WindowCloseBehavior): Promise<void> {
    if (!this.canSetCloseBehavior || this.behaviorSaving()) return;
    this.behaviorSaving.set(true);
    this.behaviorError.set(false);
    try {
      await invoke('set_window_close_behavior', { behavior });
      this.behaviorState.set(behavior);
    } catch {
      this.behaviorError.set(true);
    } finally {
      this.behaviorSaving.set(false);
    }
  }

  async resolveClosePrompt(choice: WindowCloseChoice, remember: boolean): Promise<void> {
    if (!this.promptOpen() || this.promptBusy()) return;
    this.promptBusy.set(true);
    this.promptError.set(false);
    try {
      await invoke('resolve_window_close_prompt', { choice, remember: remember && choice !== 'cancel' });
      if (remember && choice !== 'cancel') {
        this.behaviorState.set(choice);
        this.behaviorError.set(false);
      }
      this.promptOpen.set(false);
    } catch {
      this.promptError.set(true);
    } finally {
      this.promptBusy.set(false);
    }
  }

  private async initClosePrompt(): Promise<void> {
    try {
      // A system close can occur before Angular registers the listener. The host uses its native
      // fallback until this handshake completes.
      await getCurrentWebviewWindow().listen<void>(CLOSE_EVENT, () => {
        this.promptError.set(false);
        this.promptOpen.set(true);
      });
      const behavior = await invoke<WindowCloseBehavior>('init_window_close_prompt');
      this.behaviorState.set(behavior);
    } catch {
      this.behaviorError.set(true);
    } finally {
      this.behaviorSaving.set(false);
    }
  }

  /**
   * A failed read only leaves the icon showing the previous state, so it is swallowed rather than
   * surfaced — unlike the button actions, which the user is waiting on.
   */
  private async syncMaximized(): Promise<void> {
    if (!this.appWindow) {
      return;
    }
    try {
      this.maximizedState.set(await this.appWindow.isMaximized());
    } catch {
      // Keeps the last known state.
    }
  }
}
