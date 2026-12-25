import {
  arrange,
  type DockSource,
  dropSide,
  focusTab,
  groupList,
  hideTab,
  measureLayout,
  paneDropAt,
  placeTab,
  reconcile,
  reorderTab,
  resizeSplit,
  togglePin,
  visibleOrder,
} from './dock-layout';

const [a, b, c, file, git, tasks] = [
  'terminal-tab-a',
  'terminal-tab-b',
  'terminal-tab-c',
  'file',
  'git',
  'tasks',
];
const source = (keys: string[], selected = keys[0]): DockSource => ({
  keys,
  selected,
  workspace: 'w',
  legacyPins: [],
  mode: 'single',
  columns: 2,
  rows: 2,
});

describe('workbench layout', () => {
  it('keeps every tab when switching from three terminals to a file and back', () => {
    const current = reconcile(source([a, b, c]));
    const opened = reconcile(source([a, b, c, file], file), current);
    expect(visibleOrder(opened)).toEqual([a, b, c, file]);
    const back = focusTab(opened, b);
    expect(groupList(back.root)).toEqual([{ tabs: [a, b, c, file], active: b }]);
    expect(groupList(opened.root)[0].active).toBe(file);
  });

  it.each(['columns', 'rows'] as const)('puts three tabs into three equal %s', (mode) => {
    const layout = arrange(reconcile(source([a, b, c], b)), mode);
    const { panes } = measureLayout(layout.root);
    expect(panes.map((p) => p.active)).toEqual([a, b, c]);
    for (const p of panes) expect(mode === 'columns' ? p.width : p.height).toBeCloseTo(100 / 3);
  });

  it('includes the current file and destination agent when there are more tabs than panes', () => {
    const layout = arrange(reconcile(source([a, b, c, git, tasks, file], file)), 'columns', c);
    expect(groupList(layout.root).map((g) => g.active)).toEqual([a, c, file]);
    expect(
      groupList(layout.root)
        .flatMap((g) => g.tabs)
        .sort(),
    ).toEqual([a, b, c, git, tasks, file].sort());
  });

  it('creates nested splits, resizes, merges, and prunes only the panes that disappear', () => {
    let layout = reconcile(source([a, b, file, git]));
    layout = placeTab(layout, file, a, 'right');
    layout = placeTab(layout, git, file, 'bottom');
    layout = resizeSplit(layout, 'b', 0.3);
    const { panes } = measureLayout(layout.root);
    expect(panes.map((p) => p.active)).toEqual([a, file, git]);
    expect(panes[1]).toMatchObject({ x: 50, y: 0, width: 50, height: 30 });
    expect(panes[2]).toMatchObject({ x: 50, y: 30, width: 50, height: 70 });
    layout = placeTab(layout, git, b, 'center');
    expect(groupList(layout.root).map((g) => g.active)).toEqual([git, file]);
    layout = reconcile(source([a, b, git], git), layout);
    expect(groupList(layout.root)).toEqual([{ active: git, tabs: [a, b, git] }]);
    expect(measureLayout(layout.root).dividers).toHaveLength(0);
  });

  it('can split the selected tab away from its own stack and ignores a lone drop on itself', () => {
    const layout = placeTab(reconcile(source([a, b], b)), b, b, 'left');
    expect(groupList(layout.root).map((g) => g.active)).toEqual([b, a]);
    expect(placeTab(layout, b, b, 'top')).toBe(layout);
    expect(placeTab(layout, 'missing', a, 'center')).toBe(layout);
  });

  it('local shelving, pinning, reordering, and restoring never remove the host tab', () => {
    const layout = reconcile(source([a, b, c]));
    const pin = togglePin(reorderTab(layout, c, b, false), b);
    expect(visibleOrder(pin)).toEqual([b, a, c]);
    const hidden = hideTab(pin, a);
    expect(visibleOrder(hidden)).toEqual([b, c]);
    expect(hidden.order).toHaveLength(3);
    expect(groupList(hidden.root)[0].active).toBe(hidden.focus);
    expect(focusTab(hidden, a).focus).toBe(a);
    const empty = hideTab(hideTab(hidden, b), c);
    expect(empty.root).toBeNull();
    expect(groupList(focusTab(empty, a).root)[0].active).toBe(a);
  });

  it('ignores unknown and duplicated IDs, malformed ratios and invalid storage', () => {
    const input = source([a, b]);
    const layout = reconcile(input, {
      root: {
        axis: 'x',
        ratio: NaN,
        first: { tabs: [a, a, 'closed'], active: 'closed' },
        second: { tabs: [a, b], active: a },
      },
      custom: true,
      order: [a, a, 'missing'],
      pins: ['stale'],
      hidden: ['stale'],
    });
    expect(layout.order).toEqual([a, b]);
    expect(visibleOrder(layout)).toEqual([a, b]);
    expect(measureLayout(layout.root).panes.map((p) => p.width)).toEqual([50, 50]);
    expect(reconcile(input, { root: 12, pins: true, order: 'bad' } as never).focus).toBe(a);
  });

  it('keeps nested targets usable on small screens without losing their preferred proportions', () => {
    const layout = placeTab(arrange(reconcile(source([a, b, c])), 'columns'), c, b, 'bottom');
    const wide = resizeSplit(layout, '', 0.8);
    const small = measureLayout(wide.root, { width: 600, height: 400 });
    expect(small.min).toEqual({ width: 528, height: 360 });
    expect(small.panes[0].width).toBeCloseTo(56);
    expect(paneDropAt(small.panes, 80, 3)).toEqual({ to: b, side: 'top' });
    expect(paneDropAt(small.panes, 80, 75)).toEqual({ to: c, side: 'center' });
    expect(paneDropAt(small.panes, -1, 5)).toBeNull();
    expect(measureLayout(wide.root, { width: 1600, height: 900 }).panes[0].width).toBeCloseTo(80);
  });

  it('describes every drop zone and keeps all content after repeated operations', () => {
    expect(
      [
        [0.1, 0.5],
        [0.9, 0.5],
        [0.5, 0.1],
        [0.5, 0.9],
        [0.5, 0.5],
      ].map(([x, y]) => dropSide(x, y)),
    ).toEqual(['left', 'right', 'top', 'bottom', 'center']);
    const keys = [a, b, c, file, git, tasks];
    let layout = arrange(reconcile(source(keys)), 'grid');
    for (let i = 0; i < 96; i++) {
      layout = placeTab(
        layout,
        keys[i % 6],
        keys[(i * 3 + 1) % 6],
        (['left', 'bottom', 'center', 'right', 'top'] as const)[i % 5],
      );
      const { panes } = measureLayout(layout.root);
      expect(panes.flatMap((p) => p.tabs).sort()).toEqual([...keys].sort());
      expect(panes.every((p) => p.tabs.includes(p.active))).toBe(true);
      expect(panes.reduce((n, p) => n + p.width * p.height, 0)).toBeCloseTo(10000);
    }
  });
});
