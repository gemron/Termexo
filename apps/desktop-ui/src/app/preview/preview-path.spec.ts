import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ProjectPreviewService,
  type ProjectDirectory,
} from '../core/services/project-preview.service';
import { PreviewPathComponent } from './preview-path';

const root = 'D:/代码';
const sample = 'D:\\代码\\work\\batch\\test.md';
const listing = (path: string, ...names: string[]): ProjectDirectory => ({
  path,
  truncated: false,
  entries: names.map((item) => {
    const name = item.replace(/\/$/, '');
    return { name, path: path.replace(/\/$/, '') + '/' + name, directory: item.endsWith('/') };
  }),
});

describe('preview path', () => {
  let fixture: ComponentFixture<PreviewPathComponent>;
  let host: HTMLElement;
  const read = vi.fn();
  const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
  const search = () => host.querySelector<HTMLInputElement>('.path-picker input')!;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const key = (target: HTMLElement, value: string) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
    );

  beforeEach(() => {
    read.mockReset();
    TestBed.configureTestingModule({
      providers: [{ provide: ProjectPreviewService, useValue: { listPathOptions: read } }],
    });
    fixture = TestBed.createComponent(PreviewPathComponent);
    fixture.componentRef.setInput('workspaceId', 'w');
    fixture.componentRef.setInput('path', sample);
    fixture.componentRef.setInput('root', root);
    fixture.detectChanges();
    host = fixture.nativeElement;
  });

  it('places the filename after the directory trail and closes the picker on navigation', () => {
    const labels = () => [...host.querySelectorAll('.path-trail .path-segment, .path-trail .filename')]
      .map(el => el.textContent?.trim());
    expect(labels()).toEqual(['代码', 'work', 'batch', 'test.md']);
    button('.more-folders').click();
    fixture.detectChanges();
    expect(button('.more-folders').getAttribute('aria-expanded')).toBe('true');
    expect([...host.querySelectorAll('.path-option')].map(el => el.textContent?.trim()))
      .toEqual(['代码', 'work', 'batch']);
    expect(read).not.toHaveBeenCalled();
    fixture.componentRef.setInput('path', 'D:/代码/other/new/test.md');
    fixture.detectChanges();
    expect(labels()).toEqual(['代码', 'other', 'new', 'test.md']);
    expect(button('.more-folders').getAttribute('aria-expanded')).toBe('false');
    expect(read).not.toHaveBeenCalled();
  });

  it('opens a compact breadcrumb folder by keyboard and retains its real parent', async () => {
    read.mockResolvedValueOnce(listing(root + '/work', 'a.md')).mockResolvedValueOnce(listing(root));
    key(button('.more-folders'), 'ArrowDown');
    await settle();
    search().value = 'work';
    search().dispatchEvent(new Event('input'));
    await settle();
    key(search(), 'Enter');
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root + '/work');
    key(search(), 'Backspace');
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root);
  });

  it('lists peer folders, drills down and filters before opening a new file by keyboard', async () => {
    const selected = vi.fn();
    fixture.componentInstance.openRequested.subscribe(selected);
    read
      .mockResolvedValueOnce(listing(root + '/work', 'audit/', 'batch/', 'src/'))
      .mockResolvedValueOnce(listing(root + '/work/src', 'file.ts', '说明.md'));
    expect(read).not.toHaveBeenCalled();
    button('.path-segment:last-child').click();
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root + '/work');
    expect(button('.path-option[aria-current]').textContent?.trim()).toBe('batch');
    key(search(), 'ArrowDown');
    expect(document.activeElement).toBe(button('.path-option'));
    key(document.activeElement as HTMLElement, 'End');
    key(document.activeElement as HTMLElement, 'ArrowRight');
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root + '/work/src');
    expect(selected).not.toHaveBeenCalled();
    search().value = '说明';
    search().dispatchEvent(new Event('input'));
    await settle();
    expect(host.querySelectorAll('.path-option')).toHaveLength(1);
    key(search(), 'Enter');
    await settle();
    expect(selected).toHaveBeenCalledWith(root + '/work/src/说明.md');
    expect(host.querySelector('.path-picker')).toBeNull();
  });

  it('stops at the project root and restores focus on Escape or a second click', async () => {
    read.mockResolvedValue(listing(root, 'work/'));
    const segment = button('.path-segment');
    segment.click();
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root);
    expect(button('.path-picker header button').disabled).toBe(true);
    key(search(), 'Escape');
    await settle();
    expect(document.activeElement).toBe(segment);
    segment.click();
    await settle();
    segment.focus();
    segment.click();
    await settle();
    expect(host.querySelector('.path-picker')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps external drive and Unix roots intact and resets the picker on file changes', async () => {
    fixture.componentRef.setInput('outsideProject', true);
    for (const [file, base] of [
      ['C:\\Users\\Me\\.claude\\CLAUDE.md', 'C:/'],
      ['/home/me/a.md', '/'],
    ]) {
      fixture.componentRef.setInput('path', file);
      fixture.detectChanges();
      expect(host.querySelector('.path-picker')).toBeNull();
      read.mockResolvedValueOnce(listing(base));
      button('.path-segment').click();
      await settle();
      expect(read).toHaveBeenLastCalledWith('w', base);
      expect(button('.path-picker header button').disabled).toBe(true);
      expect(host.querySelector('.path-state')).not.toBeNull();
    }
  });

  it('recovers after a failed read and ignores a late result after going up', async () => {
    let finish!: (result: ProjectDirectory) => void;
    read
      .mockRejectedValueOnce('Folder unavailable')
      .mockReturnValueOnce(new Promise<ProjectDirectory>((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(listing(root + '/work', 'new.md'));
    button('.filename').click();
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Folder unavailable');
    button('.path-state button').click();
    fixture.detectChanges();
    expect(host.querySelector('.path-state[role="status"]')).not.toBeNull();
    button('.path-picker header button').click();
    await settle();
    expect(read).toHaveBeenLastCalledWith('w', root + '/work');
    finish(listing(root + '/work/batch', 'stale.md'));
    await settle();
    expect(button('.path-option').textContent?.trim()).toBe('new.md');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
