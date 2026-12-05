import { TestBed } from '@angular/core/testing';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { vi } from 'vitest';

import { WindowControlsService } from './window-controls.service';

describe('WindowControlsService', () => {
  it('stays inert outside the desktop runtime so the browser preview keeps working', async () => {
    const service = TestBed.inject(WindowControlsService);

    expect(service.available).toBe(false);
    expect(service.maximized()).toBe(false);
    // The topbar hides the buttons here, but a stray call must not reject either.
    await expect(service.minimize()).resolves.toBeUndefined();
    await expect(service.toggleMaximize()).resolves.toBeUndefined();
    await expect(service.close()).resolves.toBeUndefined();
  });

  it('does not remember cancellation and only updates the preference after a saved choice', async () => {
    const ipc = vi.fn((command: string) => command === 'init_window_close_prompt' ? 'ask' : undefined);
    mockWindows('main');
    mockIPC(ipc, { shouldMockEvents: true });
    try {
      const service = TestBed.inject(WindowControlsService);
      await vi.waitFor(() => expect(service.closeBehaviorSaving()).toBe(false));
      await emit('termexo:window-close-requested');
      expect(service.closePromptOpen()).toBe(true);

      await service.resolveClosePrompt('cancel', true);
      expect(ipc).toHaveBeenCalledWith('resolve_window_close_prompt', { choice: 'cancel', remember: false });
      expect(service.closeBehavior()).toBe('ask');
      expect(service.closePromptOpen()).toBe(false);

      await emit('termexo:window-close-requested');
      await service.resolveClosePrompt('background', true);
      expect(ipc).toHaveBeenCalledWith('resolve_window_close_prompt', { choice: 'background', remember: true });
      expect(service.closeBehavior()).toBe('background');
      expect(service.closePromptOpen()).toBe(false);
    } finally {
      clearMocks();
    }
  });
});
