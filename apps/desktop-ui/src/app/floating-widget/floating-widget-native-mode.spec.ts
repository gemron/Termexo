import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type FloatingWidgetModePayload } from '../core/models/floating-widget.models';
import { type BackendEvent } from '../core/services/backend-bridge';
import { FloatingWidgetApp } from './floating-widget-app';

function pendingMode() {
  let resolve!: (value: FloatingWidgetModePayload) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<FloatingWidgetModePayload>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('FloatingWidgetApp desktop geometry', () => {
  const modeEvent = 'floating-widget:mode';
  const invoke = vi.fn<(command: string, args: Record<string, unknown>) => Promise<unknown>>();
  let listeners: Map<string, (event: BackendEvent<unknown>) => void>;
  let fixture: ComponentFixture<FloatingWidgetApp> | undefined;

  beforeEach(() => {
    listeners = new Map();
    const callbacks: ((event: BackendEvent<unknown>) => void)[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', {
      transformCallback: (callback: (event: BackendEvent<unknown>) => void) =>
        callbacks.push(callback) - 1,
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === 'plugin:event|listen') {
          const id = args['handler'] as number;
          listeners.set(args['event'] as string, callbacks[id]);
          return id;
        }
        if (command === 'plugin:event|unlisten') return;
        return invoke(command, args);
      },
    });
    vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', {
      unregisterListener: (event: string) => listeners.delete(event),
    });
    invoke.mockReset();
    invoke.mockImplementation(async (command) =>
      command === 'read_floating_widget_mode' ? { mode: 'compact' } : null,
    );
    TestBed.configureTestingModule({ imports: [FloatingWidgetApp] }).overrideComponent(
      FloatingWidgetApp,
      {
        set: {
          template: '<output [attr.data-edge]="dockEdge()">{{ displayMode() }}</output>',
          styles: [],
        },
      },
    );
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    vi.unstubAllGlobals();
  });

  function waitForStartup() {
    return vi.waitFor(() => expect(invoke.mock.calls.map(([command]) => command))
      .toContain('read_floating_widget_mode'));
  }

  function notifyMode(payload: FloatingWidgetModePayload): void {
    listeners.get(modeEvent)?.({ event: modeEvent, payload });
  }

  function createWidget() {
    const widget = TestBed.createComponent(FloatingWidgetApp);
    fixture = widget;
    const element = widget.nativeElement as HTMLElement;
    widget.detectChanges();
    return {
      dock: () => widget.componentInstance['dockToEdge'](new Event('click')),
      collapse: () => widget.componentInstance['collapseFromExpanded'](new Event('click')),
      output: () => {
        widget.detectChanges();
        return element.querySelector('output')!;
      },
    };
  }

  it('keeps the old shape through a rejected resize and applies a successful retry once', async () => {
    const widget = createWidget();
    await waitForStartup();
    const rejected = pendingMode();
    invoke.mockReturnValueOnce(rejected.promise);
    const attempt = widget.dock();
    await widget.dock();
    expect(widget.output().textContent).toBe('compact');
    expect(invoke.mock.calls.filter(([name]) => name === 'set_floating_widget_mode'))
      .toHaveLength(1);
    rejected.reject(new Error('Native resize failed'));
    await attempt;
    expect(widget.output().textContent).toBe('compact');

    invoke.mockResolvedValueOnce({ mode: 'docked', dockEdge: 'left' });
    await widget.dock();
    expect(widget.output().textContent).toBe('docked');
    expect(widget.output().getAttribute('data-edge')).toBe('left');
  });

  it('keeps a newer dock event when the original mode read finishes late', async () => {
    const initial = pendingMode();
    invoke.mockImplementation(async (command) =>
      command === 'read_floating_widget_mode' ? initial.promise : null,
    );
    const widget = createWidget();
    await waitForStartup();
    notifyMode({ mode: 'docked', dockEdge: 'left' });
    initial.resolve({ mode: 'compact' });
    // Let the async bridge finish delivering the initial IPC response.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(widget.output().textContent).toBe('docked');
    expect(widget.output().getAttribute('data-edge')).toBe('left');
  });

  it('keeps the expanded deck visible when a native collapse fails', async () => {
    const widget = createWidget();
    await waitForStartup();
    notifyMode({ mode: 'expanded' });
    invoke.mockRejectedValueOnce(new Error('Native resize failed'));
    await widget.collapse();
    expect(invoke).toHaveBeenCalledWith('resize_floating_widget', { expanded: false });
    expect(widget.output().textContent).toBe('expanded');
  });
});
