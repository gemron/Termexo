import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DockSource } from './dock-layout';
import { WorkbenchDock, workbenchStorageKey } from './workbench-dock';

const [a, b, tasks] = ['terminal-tab-a', 'terminal-tab-b', 'workspace-tool-tab-tasks'];
const first: DockSource = {
  workspace: 'order-desk',
  keys: [a, b, tasks],
  selected: a,
  legacyPins: [],
  mode: 'single',
  columns: 2,
  rows: 2,
};
function mount(persist = true) {
  const source = signal({ ...first });
  const compact = signal(false);
  const dock = TestBed.runInInjectionContext(
    () => new WorkbenchDock(source, compact, () => persist),
  );
  TestBed.tick();
  return { dock, source, compact };
}

describe('device-local workbench layout', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keeps hidden choices, pins and splits across reloads, not across relay hosts', () => {
    const base = vi
      .spyOn(document, 'baseURI', 'get')
      .mockReturnValue('https://example.test/d/host-a/');
    const { dock } = mount();
    dock.hide(b);
    dock.pin(tasks);
    dock.drop({ from: tasks, to: a, side: 'right' });
    dock.resize({ path: '', ratio: 0.63 });
    TestBed.tick();
    expect(workbenchStorageKey('tabs')).toBe('tabs:/d/host-a/');
    const next = mount().dock;
    expect(next.layout().hidden).toEqual([b]);
    expect(next.keys()).toEqual([tasks, a]);
    expect(next.scene().dividers[0].ratio).toBeCloseTo(0.63);
    base.mockReturnValue('https://example.test/d/host-b/');
    const other = mount().dock;
    expect(other.keys()).toEqual([a, b, tasks]);
    expect(other.split()).toBe(false);
    base.mockReturnValue('https://example.test/');
    expect(workbenchStorageKey('tabs')).toBe('tabs');
  });

  it('uses one focused pane on narrow screens and keeps the previous split for a wider view', () => {
    const { dock, compact, source } = mount(false);
    dock.arrange('columns');
    dock.focus(b);
    compact.set(true);
    expect(dock.terminalIds()).toEqual(['b']);
    compact.set(false);
    expect(dock.scene().panes.map((item) => item.active)).toEqual([a, b, tasks]);
    dock.zoom.set(true);
    source.set({ ...first, workspace: 'another' });
    expect(dock.zoom()).toBe(false);
    expect(dock.layout().mode).toBe('single');
    TestBed.tick();
    expect(localStorage.length).toBe(0);
  });

  it('remains usable if layout storage is corrupt or unavailable', () => {
    const savedKey = workbenchStorageKey('termexo.dock.v1.order-desk');
    localStorage.setItem(savedKey, '{');
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    const { dock } = mount();
    dock.shift(a, 1);
    TestBed.tick();
    expect(blocked).toHaveBeenCalled();
    expect(dock.keys()).toEqual([b, a, tasks]);
    dock.forget('order-desk');
    expect(localStorage.getItem(savedKey)).toBeNull();
  });
});
