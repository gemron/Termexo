import { type LayoutMode, normalizeTerminalGridDimension } from '../core/models/workspace.models';

/** The layout contains only tab identities. Components and PTYs stay mounted when a tab moves. */
export interface TabGroup {
  tabs: string[];
  active: string;
}

interface Split {
  axis: 'x' | 'y';
  ratio: number;
  first: DockNode;
  second: DockNode;
}

export type DockNode = TabGroup | Split;
export type DropSide = 'left' | 'right' | 'top' | 'bottom' | 'center';
export interface DockLayout {
  mode: LayoutMode;
  columns: number;
  rows: number;
  custom: boolean;
  order: string[];
  pins: string[];
  hidden: string[];
  focus: string;
  root: DockNode | null;
}

export interface DockSource {
  workspace: string | null;
  keys: string[];
  selected: string;
  legacyPins: string[];
  mode: LayoutMode;
  columns: number;
  rows: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Divider extends Rect {
  path: string;
  axis: Split['axis'];
  ratio: number;
}
export interface Pane extends Rect, TabGroup {
  path: string;
}

export const MAX_PANES = 36;
const MAX_DEPTH = 16;
const clampRatio = (n: number) => Math.min(0.9, Math.max(0.1, n));
const unique = (keys: string[]) => Array.from(new Set(keys));

export function groupList(node: DockNode | null): TabGroup[] {
  if (!node) return [];
  return 'tabs' in node ? [node] : [...groupList(node.first), ...groupList(node.second)];
}

function modify(node: DockNode, tab: string, replace: (group: TabGroup) => DockNode): DockNode {
  if ('tabs' in node) return node.tabs.includes(tab) ? replace(node) : node;
  const first = modify(node.first, tab, replace);
  const second = modify(node.second, tab, replace);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** Prune closed tabs, collapse empty splits and validate persisted layouts before rendering. */
function prune(node: DockNode | null, available: Set<string>, depth = 0): DockNode | null {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return null;
  if ('tabs' in node) {
    if (!Array.isArray(node.tabs)) return null;
    const tabs = node.tabs.filter((key) => available.delete(key));
    if (!tabs.length) return null;
    const active = tabs.includes(node.active)
      ? node.active
      : tabs[Math.max(0, Math.min(tabs.length - 1, node.tabs.indexOf(node.active)))];
    return { tabs, active };
  }
  if (node.axis !== 'x' && node.axis !== 'y') return null;
  const first = prune(node.first, available, depth + 1);
  const second = prune(node.second, available, depth + 1);
  if (!first || !second) return first ?? second;
  const ratio = Number.isFinite(node.ratio) ? clampRatio(node.ratio) : 0.5;
  return { axis: node.axis, ratio, first, second };
}

function partition(nodes: DockNode[], axis: Split['axis']): DockNode {
  if (nodes.length === 1) return nodes[0];
  const half = Math.ceil(nodes.length / 2);
  return {
    axis,
    ratio: half / nodes.length,
    first: partition(nodes.slice(0, half), axis),
    second: partition(nodes.slice(half), axis),
  };
}

export function layoutCapacity(layout: DockLayout): number {
  if (layout.custom) return groupList(layout.root).length;
  if (layout.mode === 'grid') return layout.columns * layout.rows;
  return layout.mode === 'single' ? 1 : 3;
}

export function visibleOrder(layout: DockLayout): string[] {
  const pins = new Set(layout.pins);
  const hidden = new Set(layout.hidden);
  const keys = layout.order.filter((key) => !hidden.has(key));
  return [...keys.filter((key) => pins.has(key)), ...keys.filter((key) => !pins.has(key))];
}

/** Keep the current document and its companion in view when more tabs than cells are open. */
export function arrange(layout: DockLayout, mode: LayoutMode, companion?: string): DockLayout {
  const next = { ...layout, mode, custom: false };
  const tabs = visibleOrder(next);
  if (!tabs.length) return { ...next, root: null, focus: '' };
  const focus = tabs.includes(layout.focus) ? layout.focus : tabs[0];
  const priority = unique([
    focus,
    companion ?? '',
    ...groupList(layout.root).map((g) => g.active),
    ...tabs,
  ])
    .filter((key) => tabs.includes(key))
    .slice(0, layoutCapacity(next));
  const cells = tabs
    .filter((key) => priority.includes(key))
    .map((active) => ({ active, tabs: [active] }));
  // Unshown tabs remain accessible in the last group, without creating empty panes.
  cells[cells.length - 1].tabs.push(...tabs.filter((key) => !priority.includes(key)));
  const columns = mode === 'grid' ? next.columns : mode === 'rows' ? 1 : cells.length;
  const rows: DockNode[] = [];
  for (let i = 0; i < cells.length; i += columns)
    rows.push(partition(cells.slice(i, i + columns), 'x'));
  return { ...next, focus, root: partition(rows, 'y') };
}

export function reconcile(source: DockSource, saved?: Partial<DockLayout>): DockLayout {
  const valid = new Set(source.keys);
  const keep = (list?: string[]) =>
    Array.isArray(list) ? unique(list.filter((k) => valid.has(k))) : [];
  const order = unique([...keep(saved?.order), ...source.keys]);
  const pins = keep(saved?.pins ?? source.legacyPins);
  const hidden = keep(saved?.hidden).filter((key) => key.startsWith('terminal-tab-'));
  const available = new Set(order.filter((k) => !hidden.includes(k)));
  const focus = available.has(source.selected)
    ? source.selected
    : saved?.focus && available.has(saved.focus)
      ? saved.focus
      : (available.values().next().value ?? '');
  const mode =
    saved?.mode && ['single', 'rows', 'columns', 'grid'].includes(saved.mode)
      ? saved.mode
      : source.mode;
  const root = prune(saved?.root ?? null, available);
  const layout: DockLayout = {
    mode,
    custom: saved?.custom === true,
    focus,
    pins,
    hidden,
    order,
    root,
    columns: normalizeTerminalGridDimension(saved?.columns ?? source.columns),
    rows: normalizeTerminalGridDimension(saved?.rows ?? source.rows),
  };
  const groups = groupList(root);
  if (
    !root ||
    groups.length > MAX_PANES ||
    (!layout.custom &&
      groups.length < Math.min(layoutCapacity(layout), order.length - hidden.length))
  ) {
    return arrange(layout, mode);
  }
  const host = groups.find((g) => g.tabs.includes(saved?.focus ?? '')) ?? groups[0];
  host.tabs.push(...available);
  for (const group of groups) if (group.tabs.includes(focus)) group.active = focus;
  return layout;
}

export function focusTab(layout: DockLayout, key: string): DockLayout {
  if (!layout.order.includes(key)) return layout;
  if (layout.hidden.includes(key)) {
    const hidden = layout.hidden.filter((id) => id !== key);
    const root = layout.root
      ? modify(layout.root, layout.focus, (g) => ({ tabs: [...g.tabs, key], active: key }))
      : { tabs: [key], active: key };
    return { ...layout, root, hidden, focus: key };
  }
  if (!layout.root || key === layout.focus) return layout;
  return { ...layout, focus: key, root: modify(layout.root, key, (g) => ({ ...g, active: key })) };
}

export function hideTab(layout: DockLayout, key: string): DockLayout {
  if (!layout.order.includes(key) || layout.hidden.includes(key)) return layout;
  const hidden = [...layout.hidden, key];
  const previous = groupList(layout.root).find((g) => g.tabs.includes(key));
  const root = prune(layout.root, new Set(layout.order.filter((k) => !hidden.includes(k))));
  const groups = groupList(root);
  const neighbour = groups.find((g) => previous?.tabs.includes(g.active)) ?? groups[0];
  return {
    ...layout,
    root,
    hidden,
    focus: layout.focus === key ? (neighbour?.active ?? '') : layout.focus,
  };
}

export function reorderTab(
  layout: DockLayout,
  key: string,
  target: string,
  after: boolean,
): DockLayout {
  if (key === target || !layout.order.includes(key) || !layout.order.includes(target))
    return layout;
  const order = layout.order.filter((k) => k !== key);
  order.splice(order.indexOf(target) + Number(after), 0, key);
  return { ...layout, order };
}

export function togglePin(layout: DockLayout, key: string): DockLayout {
  const pins = layout.pins.includes(key)
    ? layout.pins.filter((k) => k !== key)
    : [...layout.pins, key];
  return { ...layout, pins };
}

export function placeTab(
  layout: DockLayout,
  key: string,
  target: string,
  side: DropSide,
): DockLayout {
  const groups = groupList(layout.root);
  const source = groups.find((g) => g.tabs.includes(key));
  const destination = groups.find((g) => g.tabs.includes(target));
  if (!layout.root || !source || !destination) return layout;
  if (source === destination && side === 'center') return focusTab(layout, key);
  if (source === destination && source.tabs.length < 2) return layout;
  if (side !== 'center' && groups.length >= MAX_PANES && source.tabs.length > 1) return layout;
  const anchor = destination.tabs.find((k) => k !== key)!;
  const remaining = prune(layout.root, new Set(visibleOrder(layout).filter((k) => k !== key)))!;
  const root = modify(remaining, anchor, (group) => {
    if (side === 'center') return { active: key, tabs: [...group.tabs, key] };
    const before = side === 'left' || side === 'top';
    const inserted = { active: key, tabs: [key] };
    return {
      axis: side === 'left' || side === 'right' ? 'x' : 'y',
      ratio: 0.5,
      first: before ? inserted : group,
      second: before ? group : inserted,
    };
  });
  if (measureLayout(root).panes.some((p) => p.path.length > MAX_DEPTH)) return layout;
  return { ...layout, focus: key, custom: true, mode: 'tabs' in root ? 'single' : 'grid', root };
}

export function resizeSplit(layout: DockLayout, path: string, ratio: number): DockLayout {
  if (!layout.root || !Number.isFinite(ratio)) return layout;
  const update = (node: DockNode, i: number): DockNode => {
    if ('tabs' in node) return node;
    if (i === path.length) return { ...node, ratio: clampRatio(ratio) };
    const field = path[i] === 'a' ? 'first' : 'second';
    return { ...node, [field]: update(node[field], i + 1) };
  };
  return { ...layout, root: update(layout.root, 0), custom: true };
}

interface Size {
  width: number;
  height: number;
}

/** Accumulate space through the tree. A stacked pair needs only one column of
 * width. Clamp the rendered ratio, preserving the user's preference on resize. */
export function measureLayout(root: DockNode | null, viewport?: Size) {
  const minimums = new Map<DockNode, Size>();
  function minimum(node: DockNode): Size {
    if ('tabs' in node) return { width: 264, height: 180 };
    const a = minimum(node.first);
    const b = minimum(node.second);
    minimums.set(node.first, a);
    minimums.set(node.second, b);
    return node.axis === 'x'
      ? { width: a.width + b.width, height: Math.max(a.height, b.height) }
      : { width: Math.max(a.width, b.width), height: a.height + b.height };
  }
  const min = root && !('tabs' in root) ? minimum(root) : { width: 0, height: 0 };
  const panes: Pane[] = [];
  const dividers: Divider[] = [];
  function visit(node: DockNode, path: string, rect: Rect): void {
    if ('tabs' in node) {
      panes.push({ ...rect, ...node, path });
      return;
    }
    const { axis } = node;
    let ratio = node.ratio;
    const dimension = axis === 'x' ? 'width' : 'height';
    if (viewport?.width && viewport.height) {
      const pixels = (rect[dimension] / 100) * Math.max(viewport[dimension], min[dimension]);
      const left = minimums.get(node.first)![dimension] / pixels;
      const right = minimums.get(node.second)![dimension] / pixels;
      ratio = Math.max(left, Math.min(1 - right, ratio));
    }
    const size = rect[dimension] * ratio;
    dividers.push({ ...rect, path, axis, ratio });
    visit(node.first, path + 'a', { ...rect, [dimension]: size });
    visit(node.second, path + 'b', {
      ...rect,
      [axis]: rect[axis] + size,
      [dimension]: rect[dimension] - size,
    });
  }
  if (root) visit(root, '', { x: 0, y: 0, width: 100, height: 100 });
  return { panes, dividers, min };
}

export function dropSide(x: number, y: number): DropSide {
  const distance = Math.min(x, y, 1 - x, 1 - y);
  if (distance > 0.26) return 'center';
  if (distance === x) return 'left';
  if (distance === 1 - x) return 'right';
  return distance === y ? 'top' : 'bottom';
}

/** Coordinates are relative to the complete, possibly scrolled workbench surface. */
export function paneDropAt(panes: readonly Pane[], x: number, y: number) {
  const pane = panes.find((p) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height);
  if (!pane) return null;
  return { to: pane.active, side: dropSide((x - pane.x) / pane.width, (y - pane.y) / pane.height) };
}
