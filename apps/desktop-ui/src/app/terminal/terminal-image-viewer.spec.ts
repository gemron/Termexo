import { TestBed } from '@angular/core/testing';
import type { Terminal } from '@xterm/xterm';
import { vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { TerminalPastedImages } from './terminal-pasted-images';
import { TerminalImageHover, TerminalImageViewer } from './terminal-image-viewer';

describe('terminal image viewer', () => {
  it('previews four thumbnails and counts the rest of a grouped message', () => {
    const group = Array.from({ length: 5 }, (_, i) => ({ name: i + '.png', src: 'data:image/png;base64,' + btoa(String(i)) }));
    const fixture = TestBed.createComponent(TerminalImageHover);
    fixture.componentRef.setInput('preview', { image: group[0], group, x: 20, y: 20 });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(Array.from(root.querySelectorAll('img'), (el) => el.src)).toEqual(group.slice(0, 4).map((i) => i.src));
    expect(root.querySelector('.image-group span')?.textContent).toBe('+1');
    fixture.componentRef.setInput('preview', { image: group[4], x: 20, y: 20 });
    fixture.detectChanges();
    expect(root.querySelector('.image-group')).toBeNull();
    expect(root.querySelector('img')?.src).toBe(group[4].src);
  });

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
    gallery.remember('three.png', btoa('three'), new Map());
    gallery.remember('four.png', btoa('four'), new Map());
    gallery.open(gallery.items()[1], gallery.items().slice(1, 3));
    fixture.detectChanges();
    key('ArrowLeft');
    expect(gallery.selected()).toBe(gallery.items()[1]);
    key('ArrowRight');
    key('ArrowRight');
    expect(gallery.selected()).toBe(gallery.items()[2]);
    expect(root.querySelector('[aria-live]')?.textContent).toContain('2 / 2');
    key('Escape');
    expect(gallery.viewerItems()).toHaveLength(4);
    fixture.destroy();
    expect(dialog.close).toHaveBeenCalledOnce();
  });
});
