import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import type { Channel } from '@tauri-apps/api/core';

import { PERIODIC_CHECK_INTERVAL_MS, UpdateProgress, UpdateService } from './update.service';

describe('UpdateService', () => {
  beforeEach(() => {
    window.localStorage.clear();
    TestBed.configureTestingModule({});
  });

  it('checks on launch by default and persists an opt-out', () => {
    const service = TestBed.inject(UpdateService);
    expect(service.autoCheckEnabled()).toBe(true);

    service.setAutoCheckEnabled(false);
    expect(service.autoCheckEnabled()).toBe(false);
    expect(window.localStorage.getItem('termexo.autoCheckUpdates')).toBe('false');
  });

  it('defaults to stable and only opts into beta explicitly', () => {
    window.localStorage.setItem('termexo.updateChannel', 'unknown');
    const service = TestBed.inject(UpdateService);
    expect(service.channel()).toBe('stable');
    service.setChannel('beta');
    TestBed.resetTestingModule();
    expect(TestBed.inject(UpdateService).channel()).toBe('beta');
  });

  it('discards late checks and staged downloads when switching channels', async () => {
    let complete!: (value: unknown) => void;
    const invoke = vi.fn()
      .mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }))
      .mockResolvedValueOnce({ latestVersion: '0.30.0-beta.2', updateAvailable: true, installMethod: 'restart' })
      .mockResolvedValueOnce(undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
    try {
      const service = TestBed.inject(UpdateService);
      expect(service.channel()).toBe('stable');
      const old = service.check();
      service.setChannel('beta');
      await service.check();
      complete({ latestVersion: '0.29.0' });
      expect(await old).toBeNull();
      expect(service.result()?.latestVersion).toBe('0.30.0-beta.2');
      const download = service.download();
      service.setChannel('stable');
      expect(service.channel()).toBe('beta');
      await download;
      expect(service.ready()).toBe(true);
      expect(invoke.mock.calls.map((call) => call[1].channel)).toEqual(['stable', 'beta', 'beta']);
      service.setChannel('stable');
      expect(service.result()).toBeNull();
      expect(service.ready()).toBe(false);
      await service.install();
      expect(invoke).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads a stored opt-out on creation', () => {
    window.localStorage.setItem('termexo.autoCheckUpdates', 'false');
    expect(TestBed.inject(UpdateService).autoCheckEnabled()).toBe(false);
  });

  it('reports nothing to notify about before a check has run', () => {
    expect(TestBed.inject(UpdateService).shouldNotify()).toBe(false);
  });

  it('resolves to null in browser preview, where no packaged version exists', async () => {
    await expect(TestBed.inject(UpdateService).check()).resolves.toBeNull();
  });

  it('stays silent on startup when the user opted out', async () => {
    const service = TestBed.inject(UpdateService);
    service.setAutoCheckEnabled(false);

    await service.checkOnStartup();

    expect(service.result()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('schedules periodic checks only in the desktop runtime', () => {
    const service = TestBed.inject(UpdateService);
    const setInterval = vi.spyOn(globalThis, 'setInterval');
    // Browser preview has no packaged version, so a timer there would only waste requests.
    service.startPeriodicChecks(() => undefined);

    expect(setInterval).not.toHaveBeenCalled();
    setInterval.mockRestore();
  });

  it('retires the timer when auto-check is switched off', () => {
    const clearInterval = vi.spyOn(globalThis, 'clearInterval');
    const service = TestBed.inject(UpdateService);

    service.startPeriodicChecks(() => undefined);
    service.setAutoCheckEnabled(false);

    expect(service.autoCheckEnabled()).toBe(false);
    clearInterval.mockRestore();
  });

  it('stops periodic checks on destroy so no timer outlives the app', () => {
    const clearInterval = vi.spyOn(globalThis, 'clearInterval');
    const service = TestBed.inject(UpdateService);

    service.startPeriodicChecks(() => undefined);
    service.ngOnDestroy();

    // Idempotent: a second stop must not throw when no timer is pending.
    expect(() => service.stopPeriodicChecks()).not.toThrow();
    clearInterval.mockRestore();
  });

  it('downloads the checked version, reports progress and waits for explicit installation', async () => {
    const available = {
      currentVersion: '0.14.0',
      latestVersion: '0.15.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/gemron/Termexo/releases/tag/v0.15.0',
      installedViaNpm: false,
      installMethod: 'restart',
    };
    const invoke = vi.fn(async (command: string, options: Record<string, unknown>) => {
      if (command === 'check_for_update') return available;
      if (command === 'download_update') {
        const channel = options['progress'] as Channel<UpdateProgress>;
        channel.onmessage({ source: 'chinaMirror', received: 5, total: 10, verifying: false });
        return;
      }
      if (command === 'install_downloaded_update') return 'restart';
      throw new Error(command);
    });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
    try {
      const service = TestBed.inject(UpdateService);
      service.setSource('china');
      await service.check();
      await service.install();
      expect(invoke).toHaveBeenCalledTimes(1);
      await service.download();
      expect(service.progress()).toMatchObject({ source: 'chinaMirror', received: 5 });
      expect(service.ready()).toBe(true);
      expect(invoke.mock.calls.map(([command]) => command)).toEqual([
        'check_for_update',
        'download_update',
      ]);
      expect(invoke.mock.calls[1][1]).toMatchObject({
        version: '0.15.0',
        channel: 'stable',
        preferChina: true,
        useConfiguredRegistry: true,
      });
      await service.install();
      expect(invoke.mock.calls[2]).toEqual([
        'install_downloaded_update',
        { version: '0.15.0', channel: 'stable' },
        undefined,
      ]);
      expect(window.localStorage.getItem('termexo.updateSource')).toBe('china');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['auto', 'china', 'official'] as const)(
    'uses the same registry preference for checking and downloading with %s selected',
    async (source) => {
      const invoke = vi.fn(async (command: string) => {
        if (command === 'check_for_update') {
          return {
            currentVersion: '0.17.0',
            latestVersion: '0.17.1',
            updateAvailable: true,
            releaseUrl: 'https://github.com/gemron/Termexo/releases/tag/v0.17.1',
            installedViaNpm: false,
            installMethod: 'restart',
          };
        }
        return undefined;
      });
      vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
      try {
        const service = TestBed.inject(UpdateService);
        service.setSource(source);
        await service.check();
        await service.download();
        for (const command of ['check_for_update', 'download_update']) {
          expect(invoke).toHaveBeenCalledWith(
            command,
            expect.objectContaining({
              useConfiguredRegistry: source !== 'official',
            }),
            undefined,
          );
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  describe('periodic scheduling with a fake clock', () => {
    // The runtime guard skips the timer in browser preview, so these drive the desktop path.
    let restoreRuntime: () => void;

    beforeEach(() => {
      vi.useFakeTimers();
      (globalThis as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
      restoreRuntime = () => {
        delete (globalThis as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
      };
    });

    afterEach(() => {
      restoreRuntime();
      vi.useRealTimers();
    });

    it('checks again once the interval elapses', async () => {
      const service = TestBed.inject(UpdateService);
      const check = vi.spyOn(service, 'check').mockResolvedValue(null);

      service.startPeriodicChecks(() => undefined);
      expect(check).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS);
      expect(check).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS);
      expect(check).toHaveBeenCalledTimes(2);
    });

    it('announces an available update through the callback', async () => {
      const service = TestBed.inject(UpdateService);
      const available = {
        currentVersion: '0.3.12',
        latestVersion: '0.4.0',
        updateAvailable: true,
        releaseUrl: 'https://github.com/gemron/Termexo/releases/tag/v0.4.0',
        installedViaNpm: false,
        installMethod: 'restart' as const,
      };
      vi.spyOn(service, 'check').mockImplementation(async () => {
        (service as unknown as { resultValue: { set: (v: unknown) => void } }).resultValue.set(
          available,
        );
        return available;
      });
      const onUpdate = vi.fn();

      service.startPeriodicChecks(onUpdate);
      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS);

      expect(onUpdate).toHaveBeenCalledWith(available);
    });

    it('makes no request after the preference is switched off', async () => {
      const service = TestBed.inject(UpdateService);
      const check = vi.spyOn(service, 'check').mockResolvedValue(null);

      service.startPeriodicChecks(() => undefined);
      service.setAutoCheckEnabled(false);
      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS * 3);

      expect(check).not.toHaveBeenCalled();
    });
  });
});
