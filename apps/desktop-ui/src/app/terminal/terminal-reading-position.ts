import type { IBuffer } from '@xterm/xterm';

export interface ReadingPosition {
  line: number;
  base: number;
  offset: number;
  text: string;
}

export function readingHistory(buffer: IBuffer): boolean {
  return buffer.type === 'normal' && buffer.viewportY < buffer.baseY;
}

/** A full snapshot clears xterm markers. Keep a short sample of the first nonblank row instead. */
export function captureReadingPosition(buffer: IBuffer): ReadingPosition | undefined {
  if (!readingHistory(buffer)) return;
  const line = buffer.viewportY;
  for (let offset = 0; offset < 5; offset++) {
    const text = buffer.getLine(line + offset)?.translateToString(true, 0, 96);
    if (text) return { line, base: buffer.baseY, offset, text };
  }
  return { line, base: buffer.baseY, offset: 0, text: '' };
}

/** Prefer the same row, then account for history trimmed by the host and recent output. */
export function restoredReadingLine(buffer: IBuffer, position: ReadingPosition): number {
  const { line, base, offset, text } = position;
  const fromEnd = Math.max(0, line + buffer.baseY - base);
  const matches = (row: number) =>
    row >= 0 &&
    row <= buffer.baseY &&
    buffer.getLine(row + offset)?.translateToString(true, 0, 96) === text;
  if (!text) return Math.min(line, fromEnd);
  if (matches(line)) return line;
  if (matches(fromEnd)) return fromEnd;
  // Never scan a whole 10,000-line log on the rendering thread.
  for (let distance = 1; distance <= 64; distance++) {
    if (matches(fromEnd - distance)) return fromEnd - distance;
    if (matches(fromEnd + distance)) return fromEnd + distance;
  }
  return fromEnd;
}
