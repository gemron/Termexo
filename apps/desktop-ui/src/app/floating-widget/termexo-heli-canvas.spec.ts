import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TermexoHeliCanvasComponent } from './termexo-heli-canvas';

function createStubContext() {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn((...args: unknown[]) => calls.push({ op: 'fillRect', args })),
    clearRect: vi.fn((...args: unknown[]) => calls.push({ op: 'clearRect', args })),
    setTransform: vi.fn((...args: unknown[]) => calls.push({ op: 'setTransform', args })),
    createLinearGradient: vi.fn(() => gradient),
    createRadialGradient: vi.fn(() => gradient),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('TermexoHeliCanvasComponent', () => {
  let originalDpr: PropertyDescriptor | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDpr) {
      Object.defineProperty(window, 'devicePixelRatio', originalDpr);
    }
  });

  it('clears the full physical backing store and outer 1px perimeter under fractional DPR', async () => {
    originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 1.25,
    });
    const { ctx, calls } = createStubContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    await TestBed.configureTestingModule({
      imports: [TermexoHeliCanvasComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(TermexoHeliCanvasComponent);
    fixture.componentRef.setInput('size', 66);
    fixture.componentRef.setInput('activeCount', 1);
    fixture.detectChanges();

    calls.length = 0;
    (fixture.componentInstance as unknown as { renderFrame: (dt: number) => void }).renderFrame(0.016);

    const canvas = fixture.nativeElement.querySelector('canvas') as HTMLCanvasElement;
    // 66 * 1.25 = 82.5 -> 83 physical pixels; clearing in identity coordinates prevents a
    // stale 0.5px residual line on the right and bottom edges.
    expect(canvas.width).toBe(83);
    expect(canvas.height).toBe(83);

    expect(calls[0]).toEqual({ op: 'setTransform', args: [1, 0, 0, 1, 0, 0] });
    expect(calls[1]).toEqual({ op: 'clearRect', args: [0, 0, 83, 83] });
    expect(calls[2]).toEqual({
      op: 'setTransform',
      args: [83 / 66, 0, 0, 83 / 66, 0, 0],
    });

    const perimeterClears = calls.filter((entry) => entry.op === 'clearRect').slice(1);
    expect(perimeterClears).toEqual([
      { op: 'clearRect', args: [0, 0, 83, 1] },
      { op: 'clearRect', args: [0, 82, 83, 1] },
      { op: 'clearRect', args: [0, 0, 1, 83] },
      { op: 'clearRect', args: [82, 0, 1, 83] },
    ]);
  });
});
