import { expect, it } from 'vitest';
import type { WorkItem } from '../core/models/work-center';
import { visibleRange, workWindow } from './work-window';

it('accounts for an expanded reason card and never loses or duplicates vertical space', () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({ key: String(i) }) as WorkItem);
  const height = 54;
  const after = visibleRange(1000, 180 + height * 500, 180 + height * 510, height, 12, 180);
  const normal = visibleRange(1000, height * 500, height * 510, height, -1, 0);
  expect(after).toEqual(normal);
  for (const top of [-1000, 0, 500, 720, 10000, height * 1000 - 180, height * 1000 + 2000]) {
    const range = visibleRange(1000, top, top + 500, height, 12, 180);
    const { rows, after } = workWindow(items, range, '12', '997');
    expect(rows.length).toBeLessThan(35);
    expect(rows.filter((r) => r.index === 12)).toHaveLength(1);
    expect(rows.filter((r) => r.index === 997)).toHaveLength(1);
    expect(rows.reduce((n, r) => n + r.before + height, after)).toBe(1000 * height);
  }
});
