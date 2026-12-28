import { TestBed } from '@angular/core/testing';
import type { Terminal } from '@xterm/xterm';
import { vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { TerminalPastedImages } from './terminal-pasted-images';
import { TerminalImageViewer } from './terminal-image-viewer';

describe('terminal image viewer', () => {
  it('navigates, handles an undecodable image, restores fit and closes without sending keys', () => {
    const gallery = new TerminalPastedImages({
      buffer: { active: { baseY: 0, length: 0 } },
    } as unknown as Terminal);
    for (const file of ['one', 'two']) gallery.remember(file + '.png', btoa(file), new Map());
    gallery.open(gallery.items()[1]);
    const fixture = TestBed.createComponent(TerminalImageViewer);
    TestBed.inject(I18nService).setPreference('en');
    fixture.componentRef.setInput('gallery', gallery);
    const root = fixture.nativeElement as HTMLElement;
    const dialog = root.querySelector('dialog')!;
    dialog.showModal = vi.fn();
    dialog.close = vi.fn();
    fixture.detectChanges();
    expect(dialog.showModal).toHaveBeenCalledOnce();
    const key = (key: string) => {
      const allowed = dialog.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      fixture.detectChanges();
      expect(allowed).toBe(false);
    };
    expect(root.querySelector('img')?.src).toBe(gallery.items()[1].src);
    root.querySelector('img')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.actual')).toBeTruthy();
    key('ArrowLeft');
    expect(root.querySelector('.actual')).toBeNull();
    expect(root.querySelector('img')?.src).toBe(gallery.items()[0].src);
    root.querySelector('img')!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Unable');
    key('ArrowRight');
    expect(root.querySelector('img')?.src).toBe(gallery.items()[1].src);
    key('Escape');
    expect(gallery.selected()).toBeNull();
    fixture.destroy();
    expect(dialog.close).toHaveBeenCalledOnce();
  });
});
