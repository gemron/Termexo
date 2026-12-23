/**
 * Chooses how a scroll reaches the program running inside the terminal.
 *
 * xterm gives one wheel event three different meanings depending on what is on the other end, and
 * a finger drag has to land on the same one the desktop wheel does. Deciding that here, rather
 * than synthesising a wheel and letting xterm route it, is what keeps a drag moving row for row:
 * xterm damps pixel deltas under 50px to 30% as a trackpad heuristic, and turns an event of any
 * size into a single arrow key for the alternate buffer. Both are right for a wheel notch and
 * leave a phone dragging four rows to move one.
 */

import { cursorKeySequences } from './terminal-key-sequences';

/** Mouse protocol names xterm reports through `Terminal.modes.mouseTrackingMode`. */
export type MouseTrackingMode = 'none' | 'x10' | 'vt200' | 'drag' | 'any';

/** Which of xterm's buffers is in front, as `Terminal.buffer.active.type` reports it. */
export type TerminalBufferType = 'normal' | 'alternate';

/** How a scroll has to be delivered for the program in the terminal to act on it. */
export type TerminalScrollRoute =
  /** The program tracks the mouse and scrolls on wheel reports, as OpenCode does. */
  | 'mouseReport'
  /** A full-screen program on the alternate buffer, which reads the wheel as arrow keys. */
  | 'cursorKeys'
  /** An ordinary program, whose output xterm holds in a scrollback of its own. */
  | 'viewport';

/** x10 reports button presses only, so under it the wheel still belongs to the buffer. */
const WHEEL_REPORTING_MODES: readonly MouseTrackingMode[] = ['vt200', 'drag', 'any'];

export function terminalScrollRoute(
  mouseTrackingMode: MouseTrackingMode,
  bufferType: TerminalBufferType,
): TerminalScrollRoute {
  if (WHEEL_REPORTING_MODES.includes(mouseTrackingMode)) {
    return 'mouseReport';
  }
  return bufferType === 'alternate' ? 'cursorKeys' : 'viewport';
}

/**
 * The arrow keys that scroll a full-screen program by `rows`.
 *
 * Negative rows move towards older output, which is what the up arrow asks for. One key per row
 * keeps the transcript following the finger: the alternate buffer scrolls a line at a time, so
 * the count has to come from us — xterm sends a single key however far the wheel turned.
 */
export function cursorScrollSequence(rows: number, applicationCursorKeys: boolean): string {
  const keys = cursorKeySequences(applicationCursorKeys);
  return (rows < 0 ? keys.up : keys.down).repeat(Math.abs(Math.trunc(rows)));
}

/** `WheelEvent.deltaMode` values, the three units the DOM measures a wheel in. */
const DELTA_MODE = { pixel: 0, line: 1, page: 2 } as const;

/** Rows one notch of a wheel scrolls: the Windows default, and what xterm's own scrollback moves. */
const ROWS_PER_WHEEL_NOTCH = 3;
/** Pixels a browser reports for one notch, already scaled by the system's own wheel setting. */
const PIXELS_PER_WHEEL_NOTCH = 100;
/** Lines a browser reports for one notch when it measures the wheel in lines, as Firefox does. */
const LINES_PER_WHEEL_NOTCH = 3;

/** The part of a wheel event that says how far it turned. */
export interface WheelDistance {
  readonly deltaY: number;
  readonly deltaMode: number;
}

/**
 * How many rows a wheel event should scroll, fractions included.
 *
 * xterm answers a wheel on the alternate buffer with a single arrow key however far the wheel
 * turned, so a full-screen agent crawled a line per notch while every other program moved three.
 * Measuring the distance here restores the notch, whichever unit the browser reports it in.
 */
export function wheelScrollRows(event: WheelDistance, terminalRows: number): number {
  switch (event.deltaMode) {
    case DELTA_MODE.line:
      return (event.deltaY / LINES_PER_WHEEL_NOTCH) * ROWS_PER_WHEEL_NOTCH;
    case DELTA_MODE.page:
      return event.deltaY * terminalRows;
    default:
      return (event.deltaY / PIXELS_PER_WHEEL_NOTCH) * ROWS_PER_WHEEL_NOTCH;
  }
}

/**
 * Adds up fractional rows and reports whole ones, keeping the remainder for the next call.
 *
 * Scrolling arrives in fractions of a row from every direction — a drag of a few pixels, a
 * trackpad's high-resolution wheel — and discarding what falls short of a row would leave the
 * smallest movements scrolling nothing at all, however long they continued.
 */
export class ScrollRowAccumulator {
  private carried = 0;

  take(rows: number): number {
    if (!Number.isFinite(rows)) {
      return 0;
    }
    this.carried += rows;
    const whole = Math.trunc(this.carried);
    this.carried -= whole;
    return whole;
  }

  reset(): void {
    this.carried = 0;
  }
}

const MOUSE_MOTION_BIT = 32;
const MOUSE_BUTTON_MASK = 3;
const MOUSE_NO_BUTTON = 3;
const MOUSE_NON_POINTER_MASK = 64 | 128;
const SGR_MOUSE_MOTION = /^\x1b\[<(\d+);\d+;\d+M$/;

function isUnpressedMotionCode(code: number): boolean {
  return (
    code >= 0 &&
    (code & MOUSE_MOTION_BIT) !== 0 &&
    (code & MOUSE_BUTTON_MASK) === MOUSE_NO_BUTTON &&
    (code & MOUSE_NON_POINTER_MASK) === 0
  );
}

/**
 * Whether `data` is a bare mouse-hover movement report emitted under DECSET 1003 (`any` mode).
 *
 * Agents built on crossterm (including Codex CLI) enable `?1003;1006h` by default even though they
 * only act on clicks, drags and wheel reports. Forwarding every cell-crossing hover over a remote
 * WebSocket floods the ordered `write_terminal` queue and stalls real wheel reports behind it.
 * Clicks, drags (buttons 0-2) and wheel events (bit 64) are never matched here.
 */
export function isUnpressedMouseMoveReport(data: string): boolean {
  const sgr = SGR_MOUSE_MOTION.exec(data);
  if (sgr) {
    return isUnpressedMotionCode(Number(sgr[1]));
  }
  if (data.length === 6 && data.startsWith('\x1b[M')) {
    return isUnpressedMotionCode(data.charCodeAt(3) - 32);
  }
  return false;
}

export interface ScreenBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportPoint {
  readonly x: number;
  readonly y: number;
}

export interface WheelTargetOptions {
  /** Rows at the bottom of the screen that ignore wheel reports (e.g. Codex's composer/status bar). */
  readonly avoidBottomRows?: number;
  readonly rowHeight?: number;
}

/**
 * Clamps a pointer position into the terminal's rendered grid so synthetic wheel events always
 * report valid cells — and, when requested, stay above a fixed bottom input bar.
 */
export function mouseWheelTargetPoint(
  screen: ScreenBounds,
  pointer: ViewportPoint,
  options?: WheelTargetOptions,
): ViewportPoint {
  const minX = screen.left + Math.min(1, screen.width / 2);
  const maxX = screen.left + Math.max(0, screen.width - 1);
  const minY = screen.top + Math.min(1, screen.height / 2);
  const avoidRows = Math.max(0, options?.avoidBottomRows ?? 0);
  const rowHeight = Math.max(0, options?.rowHeight ?? 0);
  const reserved = avoidRows > 0 && rowHeight > 0
    ? Math.min(avoidRows * rowHeight, screen.height * 0.45)
    : 0;
  const maxY = screen.top + Math.max(0, screen.height - reserved - 1);
  return {
    x: Math.min(Math.max(pointer.x, minX), Math.max(minX, maxX)),
    y: Math.min(Math.max(pointer.y, minY), Math.max(minY, maxY)),
  };
}
