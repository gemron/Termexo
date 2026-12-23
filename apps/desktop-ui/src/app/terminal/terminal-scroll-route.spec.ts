import { describe, expect, it } from 'vitest';

import {
  cursorScrollSequence,
  isUnpressedMouseMoveReport,
  mouseWheelTargetPoint,
  ScrollRowAccumulator,
  terminalScrollRoute,
  wheelScrollRows,
} from './terminal-scroll-route';

const DELTA_MODE_PIXEL = 0;
const DELTA_MODE_LINE = 1;
const DELTA_MODE_PAGE = 2;

describe('terminalScrollRoute', () => {
  it('reports the wheel to an agent that tracks the mouse', () => {
    expect(terminalScrollRoute('any', 'alternate')).toBe('mouseReport');
    expect(terminalScrollRoute('drag', 'normal')).toBe('mouseReport');
    expect(terminalScrollRoute('vt200', 'normal')).toBe('mouseReport');
  });

  it('leaves x10 to the buffer, since that protocol carries no wheel', () => {
    expect(terminalScrollRoute('x10', 'alternate')).toBe('cursorKeys');
    expect(terminalScrollRoute('x10', 'normal')).toBe('viewport');
  });

  it('sends cursor keys to a full-screen agent, which has no scrollback to move', () => {
    expect(terminalScrollRoute('none', 'alternate')).toBe('cursorKeys');
  });

  it('scrolls xterm itself for an ordinary program', () => {
    expect(terminalScrollRoute('none', 'normal')).toBe('viewport');
  });
});

describe('cursorScrollSequence', () => {
  it('sends one up arrow per row towards older output', () => {
    expect(cursorScrollSequence(-3, false)).toBe('\x1b[A\x1b[A\x1b[A');
  });

  it('sends one down arrow per row towards newer output', () => {
    expect(cursorScrollSequence(2, false)).toBe('\x1b[B\x1b[B');
  });

  it('uses the application form while DECCKM is set', () => {
    expect(cursorScrollSequence(-1, true)).toBe('\x1bOA');
    expect(cursorScrollSequence(1, true)).toBe('\x1bOB');
  });

  it('sends nothing when the drag has not covered a row', () => {
    expect(cursorScrollSequence(0, false)).toBe('');
  });
});

describe('wheelScrollRows', () => {
  it('turns one notch of a pixel-reporting wheel into three rows', () => {
    expect(wheelScrollRows({ deltaY: 100, deltaMode: DELTA_MODE_PIXEL }, 24)).toBe(3);
    expect(wheelScrollRows({ deltaY: -100, deltaMode: DELTA_MODE_PIXEL }, 24)).toBe(-3);
  });

  it('turns one notch of a line-reporting wheel into three rows', () => {
    expect(wheelScrollRows({ deltaY: 3, deltaMode: DELTA_MODE_LINE }, 24)).toBe(3);
  });

  it('reads a page as the terminal own height', () => {
    expect(wheelScrollRows({ deltaY: 1, deltaMode: DELTA_MODE_PAGE }, 24)).toBe(24);
  });

  it('keeps a high-resolution wheel fraction of a row', () => {
    expect(wheelScrollRows({ deltaY: 10, deltaMode: DELTA_MODE_PIXEL }, 24)).toBeCloseTo(0.3);
  });
});

describe('ScrollRowAccumulator', () => {
  it('reports whole rows only once the fractions add up to one', () => {
    const rows = new ScrollRowAccumulator();

    expect(rows.take(0.3)).toBe(0);
    expect(rows.take(0.3)).toBe(0);
    expect(rows.take(0.3)).toBe(0);
    expect(rows.take(0.3)).toBe(1);
  });

  it('carries the remainder rather than dropping it', () => {
    const rows = new ScrollRowAccumulator();

    expect(rows.take(1.5)).toBe(1);
    expect(rows.take(0.5)).toBe(1);
  });

  it('forgets the remainder once reset', () => {
    const rows = new ScrollRowAccumulator();
    rows.take(0.9);
    rows.reset();

    expect(rows.take(0.9)).toBe(0);
  });

  it('ignores a row count that is not a number', () => {
    const rows = new ScrollRowAccumulator();

    expect(rows.take(Number.NaN)).toBe(0);
    expect(rows.take(1)).toBe(1);
  });
});

describe('isUnpressedMouseMoveReport', () => {
  it('matches bare SGR and VT200 hover motion reports from DECSET 1003', () => {
    expect(isUnpressedMouseMoveReport('\x1b[<35;12;8M')).toBe(true);
    expect(isUnpressedMouseMoveReport('\x1b[<39;12;8M')).toBe(true); // Shift + hover
    expect(isUnpressedMouseMoveReport('\x1b[<51;12;8M')).toBe(true); // Ctrl + hover
    expect(isUnpressedMouseMoveReport('\x1b[MC!!')).toBe(true); // VT200 hover (35 + 32 = 67 = 'C')
  });

  it('preserves wheel reports, clicks, button drags and ordinary input', () => {
    expect(isUnpressedMouseMoveReport('\x1b[<64;12;8M')).toBe(false); // Wheel up
    expect(isUnpressedMouseMoveReport('\x1b[<65;12;8M')).toBe(false); // Wheel down
    expect(isUnpressedMouseMoveReport('\x1b[<0;12;8M')).toBe(false); // Left press
    expect(isUnpressedMouseMoveReport('\x1b[<0;12;8m')).toBe(false); // Left release
    expect(isUnpressedMouseMoveReport('\x1b[<32;12;8M')).toBe(false); // Left drag
    expect(isUnpressedMouseMoveReport('\x1b[<34;12;8M')).toBe(false); // Right drag
    expect(isUnpressedMouseMoveReport('\x1b[M`!!')).toBe(false); // VT200 wheel up (64 + 32 = 96 = '`')
    expect(isUnpressedMouseMoveReport('\x1b[A')).toBe(false);
    expect(isUnpressedMouseMoveReport('hello')).toBe(false);
  });
});

describe('mouseWheelTargetPoint', () => {
  const screen = { left: 10, top: 20, width: 480, height: 270 };

  it('clamps points outside the terminal grid into the rendered screen', () => {
    expect(mouseWheelTargetPoint(screen, { x: 900, y: 600 })).toEqual({ x: 489, y: 289 });
    expect(mouseWheelTargetPoint(screen, { x: 0, y: 0 })).toEqual({ x: 11, y: 21 });
  });

  it('keeps synthetic Codex wheel targets above the bottom composer/status area', () => {
    const clamped = mouseWheelTargetPoint(screen, { x: 200, y: 275 }, {
      avoidBottomRows: 9,
      rowHeight: 15,
    });
    expect(clamped.x).toBe(200);
    // 270 * 0.45 = 121.5 reserved -> maxY = 20 + 270 - 121.5 - 1 = 167.5 (inside transcript rows).
    expect(clamped.y).toBeCloseTo(167.5);
    // A pointer already inside the transcript area stays put.
    expect(mouseWheelTargetPoint(screen, { x: 200, y: 90 }, {
      avoidBottomRows: 9,
      rowHeight: 15,
    })).toEqual({ x: 200, y: 90 });
  });
});
