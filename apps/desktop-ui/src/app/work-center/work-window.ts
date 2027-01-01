import type { WorkItem } from '../core/models/work-center';

export interface RowRange {
  start: number;
  end: number;
  height: number;
}

// The list is at most 510 px tall. Cover a second viewport for fast scrolling.
const bufferRows = 9;
export const WINDOW_THRESHOLD = 48;

export function visibleRange(
  length: number,
  top: number,
  bottom: number,
  height: number,
  extraAt: number,
  extraHeight: number,
): RowRange {
  // An expanded reason card occupies flow space outside its fixed-height row.
  // Map either edge inside that card to the parent row.
  const index = (edge: number) => {
    const boundary = (extraAt + 1) * height;
    if (extraAt < 0 || edge < boundary) return edge / height;
    return Math.max(extraAt, (edge - extraHeight) / height);
  };
  const start = Math.min(length - 1, Math.max(0, Math.floor(index(top)) - bufferRows));
  const end = Math.min(length, Math.max(start + 1, Math.ceil(index(bottom)) + bufferRows));
  return { start, end, height };
}

export function workWindow(
  items: WorkItem[],
  measured: RowRange | undefined,
  expanded: string | null,
  focused: string | null,
) {
  const large = items.length > WINDOW_THRESHOLD;
  const { start, end, height } = large
    ? (measured ?? { start: 0, end: 24, height: 56 })
    : { start: 0, end: items.length, height: 0 };
  const indexes = new Set<number>();
  for (let i = Math.min(start, Math.max(0, items.length - 1)); i < Math.min(end, items.length); i++)
    indexes.add(i);
  // Keep the focused DOM node and an expanded card alive while scrolling.
  // In particular a keyboard End operation must work before that row is painted.
  if (large) {
    for (const key of [expanded, focused]) {
      if (key === null) continue;
      const index = items.findIndex((item) => item.key === key);
      if (index >= 0) indexes.add(index);
    }
  }
  let cursor = 0;
  const rows = Array.from(indexes)
    .sort((a, b) => a - b)
    .map((index) => {
      const before = (index - cursor) * height;
      cursor = index + 1;
      return { item: items[index], index, before };
    });
  return { large, rows, after: (items.length - cursor) * height };
}
