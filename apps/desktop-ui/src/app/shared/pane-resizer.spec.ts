import { TestBed } from '@angular/core/testing';
import { PaneResizerComponent } from './pane-resizer';

describe('Pane resizer', () => {
  function setup(edge: 'left' | 'right' | 'columns' | 'rows') {
    const fixture = TestBed.createComponent(PaneResizerComponent);
    const element = fixture.nativeElement as HTMLElement;
    element.setPointerCapture = vi.fn();
    const split = edge === 'columns' || edge === 'rows';
    fixture.componentRef.setInput('edge', edge);
    fixture.componentRef.setInput('label', 'Resize');
    fixture.componentRef.setInput('value', split ? 50 : 320);
    if (!split) {
      fixture.componentRef.setInput('min', 200);
      fixture.componentRef.setInput('max', 600);
    }
    fixture.detectChanges();
    vi.spyOn(element.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 400));
    const resized = vi.fn();
    const committed = vi.fn();
    const reset = vi.fn();
    fixture.componentInstance.resized.subscribe(resized);
    fixture.componentInstance.committed.subscribe(committed);
    fixture.componentInstance.reset.subscribe(reset);
    const pointer = (type: string, x: number, y: number, id = 1) =>
      element.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y }));
    return { element, pointer, resized, committed, reset };
  }

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['right', 352, 600], ['left', 288, 200], ['columns', 60, 75], ['rows', 55, 75],
  ] as const)('drags the %s edge with a single pointer and clamps the size', (edge, next, limit) => {
    const { element, pointer, resized, committed } = setup(edge);
    pointer('pointerdown', 0, 0);
    expect(element.setPointerCapture).toHaveBeenCalledWith(1);
    pointer('pointermove', 1, 1, 2);
    expect(resized).not.toHaveBeenCalled();
    pointer('pointermove', 32, 20);
    expect(resized).toHaveBeenLastCalledWith(next);
    pointer('pointermove', 600, 600);
    expect(resized).toHaveBeenLastCalledWith(limit);
    pointer('pointercancel', 0, 0);
    pointer('pointermove', 0, 0);
    expect(resized).toHaveBeenCalledTimes(2);
    expect(committed).toHaveBeenCalledTimes(1);
  });

  it('moves with arrow keys and resets on Enter or double-click', () => {
    const { element, resized, reset, committed } = setup('left');
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(resized).toHaveBeenCalledWith(336);
    expect(committed).toHaveBeenCalledTimes(1);
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    element.dispatchEvent(new MouseEvent('dblclick'));
    expect(reset).toHaveBeenCalledTimes(2);
  });
});
