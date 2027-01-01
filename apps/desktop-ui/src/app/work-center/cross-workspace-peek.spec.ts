import { TestBed } from '@angular/core/testing';
import { expect, it, vi } from 'vitest';
import {
  TerminalGatewayService,
  type TerminalScrollback,
} from '../core/services/terminal-gateway.service';
import { CrossWorkspacePeekComponent } from './cross-workspace-peek';

it('ignores late screens and releases following without attaching or resizing a terminal', async () => {
  const fixture = TestBed.createComponent(CrossWorkspacePeekComponent);
  const gateway = TestBed.inject(TerminalGatewayService);
  const write = vi.spyOn(gateway, 'write');
  const resize = vi.spyOn(gateway, 'resize');
  const stop = vi.fn();
  const listen = vi.spyOn(gateway, 'observeReadOnly').mockResolvedValue(stop);
  let resolve!: (result: TerminalScrollback) => void;
  vi.spyOn(gateway, 'readScreenSnapshot')
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValue({ sequence: 5, runtimeRevision: 2, data: 'Second terminal' });
  const target = { workspaceId: 'other', terminalId: 'one', runtimeRevision: 2 };
  fixture.componentRef.setInput('target', target);
  fixture.detectChanges();
  fixture.componentRef.setInput('target', { ...target, terminalId: 'two' });
  fixture.detectChanges();
  await fixture.whenStable();
  resolve({ sequence: 12, runtimeRevision: 2, data: 'First terminal' });
  await fixture.whenStable();
  const root: HTMLElement = fixture.nativeElement;
  expect(root.textContent).toContain('Second terminal');
  expect(root.textContent).not.toContain('First terminal');
  root.querySelector<HTMLButtonElement>('[aria-pressed]')!.click();
  await fixture.whenStable();
  listen.mock.calls[0][2].onInvalidated('restarted');
  fixture.detectChanges();
  expect(root.querySelector('[role=alert]')).toBeTruthy();
  expect(stop).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
});

it('keeps following across metadata changes and freezes a reused revision until explicit reopen', async () => {
  const fixture = TestBed.createComponent(CrossWorkspacePeekComponent);
  const gateway = TestBed.inject(TerminalGatewayService);
  const stop = vi.fn();
  const watch = vi.spyOn(gateway, 'observeReadOnly').mockResolvedValue(stop);
  const current = {
    runtimeRevision: 4,
    instanceId: 'first',
    sequence: 10,
    data: 'original screen',
  };
  const screens = vi.spyOn(gateway, 'readScreenSnapshot').mockResolvedValue(current);
  const target = {
    workspaceId: 'a',
    terminalId: 'id',
    runtimeRevision: 4,
    terminalName: 'Old label',
  };
  fixture.componentRef.setInput('target', target);
  fixture.detectChanges();
  await fixture.whenStable();
  const peek = fixture.componentInstance;
  peek['toggleFollow']();
  await fixture.whenStable();
  expect(watch.mock.calls[0][2].instanceId).toBe('first');
  fixture.componentRef.setInput('target', { ...target, terminalName: 'Renamed' });
  fixture.detectChanges();
  await fixture.whenStable();
  expect(peek['following']()).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  screens.mockResolvedValue({ ...current, instanceId: 'second', sequence: 1, data: 'new output' });
  await peek['refresh']();
  fixture.detectChanges();
  expect(peek['reason']()).toBe('restarted');
  expect(fixture.nativeElement.textContent).toContain('original screen');
  expect(fixture.nativeElement.textContent).not.toContain('new output');
  expect(stop).toHaveBeenCalledOnce();
  peek['reopen']();
  await fixture.whenStable();
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('new output');
});
