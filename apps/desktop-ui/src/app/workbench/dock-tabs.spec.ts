import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WorkbenchShortcutsService } from '../core/services/workbench-shortcuts.service';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DockSource } from './dock-layout';
import { DockTabsComponent } from './dock-tabs';
import { type DockTab, WorkbenchDock } from './workbench-dock';

const item = (key: string): DockTab => ({
  key,
  label: key,
  kind: 'tool',
  icon: 'history',
  title: key,
  paneId: key + '-pane',
  pinned: false,
});

function mount() {
  const source = signal<DockSource>({
    workspace: 'test',
    keys: ['one', 'two'],
    selected: 'two',
    mode: 'single',
    rows: 2,
    columns: 2,
    legacyPins: [],
  });
  const dock = TestBed.runInInjectionContext(
    () =>
      new WorkbenchDock(
        source,
        () => false,
        () => false,
      ),
  );
  const fixture = TestBed.createComponent(DockTabsComponent);
  fixture.componentRef.setInput('dock', dock);
  fixture.componentRef.setInput('tabs', [item('one'), item('two')]);
  fixture.componentRef.setInput('active', 'two');
  const actions = vi.fn();
  const moves = vi.fn();
  const windows = vi.fn();
  fixture.componentInstance.action.subscribe(actions);
  fixture.componentInstance.moved.subscribe(moves);
  fixture.componentInstance.draggedOutside.subscribe(windows);
  fixture.detectChanges();
  const button = fixture.nativeElement.querySelector('[role=tab]') as HTMLButtonElement;
  Object.assign(button, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(),
  });
  const canvas = document.createElement('div');
  canvas.className = 'dock-canvas';
  canvas.getBoundingClientRect = () => new DOMRect(100, 100, 600, 360);
  const hit = vi.fn<() => Element | null>(() => canvas);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit });
  const pointer = (name: string, x: number, y: number, type = 'mouse') => {
    const e = new MouseEvent(name, { clientX: x, clientY: y, bubbles: true, cancelable: true });
    Object.defineProperties(e, {
      pointerId: { value: 7 },
      isPrimary: { value: true },
      pointerType: { value: type },
    });
    button.dispatchEvent(e);
  };
  const click = () => button.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
  return { dock, actions, moves, windows, hit, pointer, click, button, fixture };
}

it('only advertises the active tab close shortcut and updates it without reloading', () => {
  const { fixture } = mount();
  const root = fixture.nativeElement as HTMLElement;
  const prefs = TestBed.inject(WorkbenchShortcutsService);
  const buttons = root.querySelectorAll<HTMLButtonElement>('.tab-close');
  expect(buttons).toHaveLength(2);
  expect(buttons[0].hasAttribute('aria-keyshortcuts')).toBe(false);
  expect(buttons[1].getAttribute('aria-keyshortcuts')).toBe('Control+Shift+X');
  try {
    prefs.assign('closeTab', 'Alt+X');
    fixture.detectChanges();
    expect(buttons[1].title).toContain('Alt+X');
  } finally {
    prefs.reset();
  }
});

describe('workbench pointer and keyboard controls', () => {
  it('keeps stable tab IDs and handles F2 in the pane when there is no global strip', () => {
    const { fixture, actions } = mount();
    fixture.componentRef.setInput('local', true);
    fixture.componentRef.setInput('tabs', [{ ...item('one'), kind: 'terminal' }]);
    fixture.componentRef.setInput('active', 'one');
    fixture.detectChanges();
    const tab = fixture.nativeElement.querySelector('[role=tab]') as HTMLButtonElement;
    expect(tab.id).toBe('one');
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
    expect(actions).toHaveBeenCalledWith(expect.objectContaining({ key: 'one', action: 'rename' }));
    const renamed = vi.fn();
    fixture.componentInstance.renamed.subscribe(renamed);
    fixture.componentRef.setInput('renaming', 'one');
    fixture.detectChanges();
    const field = fixture.nativeElement.querySelector('.tab-rename-input') as HTMLInputElement;
    field.value = 'Panel title';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(renamed).toHaveBeenCalledWith({ key: 'one', name: 'Panel title', refocus: true });
  });

  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  afterEach(() => {
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
    TestBed.resetTestingModule();
  });

  it('keeps the pointer over the next close target after a background tab closes', async () => {
    const { fixture } = mount();
    const strip = fixture.nativeElement.querySelector('[role=tablist]') as HTMLElement;
    const active = strip.querySelector('[data-key="two"]') as HTMLElement;
    Object.defineProperties(strip, { clientWidth: { value: 240 }, scrollWidth: { value: 540 } });
    Object.defineProperties(active, { offsetLeft: { value: 360 }, offsetWidth: { value: 178 } });
    fixture.componentRef.setInput('tabs', [item('one'), item('three'), item('two')]);
    fixture.detectChanges();
    await Promise.resolve();
    expect(strip.scrollLeft).toBe(298);
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event('scroll'));
    fixture.componentRef.setInput('tabs', [item('three'), item('two')]);
    fixture.detectChanges();
    await Promise.resolve();
    expect(strip.scrollLeft).toBe(0);
    expect(strip.classList.contains('more-after')).toBe(true);
    fixture.componentRef.setInput('tabs', [item('three'), { ...item('two'), tone: 'attention' }]);
    fixture.detectChanges();
    await Promise.resolve();
    expect(strip.scrollLeft).toBe(0);
  });

  it('preserves clicks and touch scrolling and suppresses the synthetic click after a drop', () => {
    const { dock, actions, moves, windows, pointer, click } = mount();
    pointer('pointerdown', 130, 20);
    pointer('pointermove', 132, 21);
    pointer('pointerup', 132, 21);
    click();
    expect(actions).toHaveBeenCalledOnce();
    pointer('pointerdown', 130, 20, 'touch');
    pointer('pointermove', 200, 20, 'touch');
    pointer('pointerup', 200, 20, 'touch');
    expect(dock.drag()).toBe('');
    pointer('pointerdown', 130, 20);
    pointer('pointermove', 115, 270);
    expect(dock.dropTarget()).toEqual({ from: 'one', to: 'two', side: 'left' });
    pointer('pointerup', 115, 270);
    click();
    expect(moves).toHaveBeenCalledWith({ from: 'one', to: 'two', side: 'left' });
    expect(actions).toHaveBeenCalledOnce();
    expect(windows).not.toHaveBeenCalled();
    expect(dock.drag()).toBe('');
    expect(dock.dropTarget()).toBeNull();
  });

  it('cancels without opening a window on Escape or loss of pointer capture', () => {
    const { dock, moves, windows, pointer } = mount();
    for (const event of ['Escape', 'lostpointercapture', 'pointercancel', 'blur']) {
      pointer('pointerdown', 130, 20);
      pointer('pointermove', 200, 175);
      if (event === 'Escape')
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      else if (event === 'blur') window.dispatchEvent(new Event('blur'));
      else pointer(event, 200, 175);
      pointer('pointerup', -40, 200);
      expect(dock.drag()).toBe('');
    }
    expect(moves).not.toHaveBeenCalled();
    expect(windows).not.toHaveBeenCalled();
  });

  it('tears off via the visible target or outside the workbench and respects the child-window guard', () => {
    const { pointer, hit, windows, fixture } = mount();
    const popout = document.createElement('div');
    popout.dataset['dockPopout'] = '';
    hit.mockReturnValue(popout);
    pointer('pointerdown', 130, 20);
    pointer('pointermove', 540, 60);
    pointer('pointerup', 540, 60);
    hit.mockReturnValue(null);
    pointer('pointerdown', 130, 20);
    pointer('pointermove', 30, 50);
    pointer('pointerup', -30, 50);
    expect(windows.mock.calls).toEqual([['one'], ['one']]);
    fixture.componentRef.setInput('allowPopout', false);
    pointer('pointerdown', 130, 20);
    pointer('pointermove', 30, 50);
    pointer('pointerup', -50, 50);
    expect(windows).toHaveBeenCalledTimes(2);
  });

  it('selects adjacent tabs by keyboard and only offers moves within a pin group', () => {
    const { button, actions, dock } = mount();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(actions).toHaveBeenCalledWith(expect.objectContaining({ action: 'select', key: 'two' }));
    expect(dock.neighbour('one', 1)).toBe('two');
    dock.pin('one');
    expect(dock.neighbour('one', 1)).toBeUndefined();
    expect(dock.shift('two', -1)).toBe(false);
  });
});
