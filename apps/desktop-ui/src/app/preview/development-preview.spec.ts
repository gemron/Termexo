import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '../core/i18n/i18n.service';
import { DevelopmentPreviewComponent } from './development-preview';

const invoke = vi.fn();

const resource = (text: string, mime = 'text/html') => ({ mime, base64: btoa(text) });

describe('host development preview', () => {
  beforeEach(() => {
    invoke.mockReset();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    TestBed.configureTestingModule({});
    TestBed.inject(I18nService).setPreference('en');
  });
  afterEach(() => vi.unstubAllGlobals());

  function open(address = 'http://localhost:5173/orders') {
    const fixture = TestBed.createComponent(DevelopmentPreviewComponent);
    fixture.componentRef.setInput('address', address);
    fixture.detectChanges();
    return fixture;
  }

  it('shows host-only authorization guidance and retries without opening the phone browser', async () => {
    invoke
      .mockRejectedValueOnce(new Error('preview.denied'))
      .mockResolvedValueOnce(resource('{"orders":37}', 'application/json'));
    const fixture = open();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('[role="status"]')).toBeTruthy();
    await vi.waitFor(() =>
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('--preview-port 5173'),
    );
    expect(root.querySelector('iframe')).toBeNull();
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await vi.waitFor(() => expect(root.querySelector('iframe')).toBeTruthy());
    const frame = root.querySelector('iframe')!;
    expect(frame.hasAttribute('src')).toBe(false);
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('{"orders":37}');
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('does not replace a new page with late results and explains script-dependent pages', async () => {
    let release!: (value: ReturnType<typeof resource>) => void;
    invoke
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      )
      .mockResolvedValueOnce(resource('<div id="root"></div><script src="/main.js"></script>'));
    const fixture = open();
    fixture.componentRef.setInput('address', 'http://localhost:5173/app');
    fixture.detectChanges();
    release(resource('<h1>stale</h1>'));
    await vi.waitFor(() => expect(fixture.nativeElement.textContent).toContain('JavaScript'));
    expect(fixture.nativeElement.querySelector('iframe')).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('clears the old snapshot on revoke and gives malformed addresses a recoverable error', async () => {
    invoke
      .mockResolvedValueOnce(resource('<h1>Orders</h1>'))
      .mockRejectedValueOnce(new Error('preview.denied'));
    const fixture = open();
    await vi.waitFor(() => expect(fixture.nativeElement.querySelector('iframe')).toBeTruthy());
    fixture.componentInstance.reload();
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.nativeElement.textContent).toContain('not authorized'));
    expect(fixture.nativeElement.querySelector('iframe')).toBeNull();
    fixture.componentRef.setInput('address', 'invalid');
    await vi.waitFor(() =>
      expect(fixture.nativeElement.textContent).toContain('http://localhost:PORT'),
    );
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
