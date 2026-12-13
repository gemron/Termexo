import {
  DEFAULT_TERMINAL_GRID_DIMENSION,
  LayoutMode,
  normalizeTerminalGridDimension,
  TerminalSession,
} from '../core/models/workspace.models';

/** Choose membership only. The tab strip renders these IDs in the user's saved order. */
export function quickTerminalTabs(
  terminals: readonly Pick<TerminalSession, 'id' | 'tabPinned'>[],
  activeId: string,
  recentIds: readonly string[],
  availableWidth: number,
  uiSize: number,
) {
  // Reserve space for the active terminal's identity and controls without measuring the
  // changing title, status or model. Compress the group slightly before folding the last pair.
  const scale = Math.max(0, uiSize - 13);
  const tabWidth = 128 + scale * 8;
  const actionsWidth = Math.max(340 + scale * 18, Math.min(392 + scale * 20, availableWidth - 2 * tabWidth));
  const capacity = Math.min(6, Math.floor((availableWidth - actionsWidth) / tabWidth));
  if (capacity < 2 || terminals.length < 2) return null;

  const ids = new Set([activeId]);
  const available = new Set(terminals.map(t => t.id));
  const add = (id: string) => {
    if (ids.size < capacity && available.has(id)) ids.add(id);
  };
  for (const terminal of terminals) if (terminal.tabPinned) add(terminal.id);
  for (const id of recentIds) add(id);
  for (const terminal of terminals) add(terminal.id);
  return { ids, actionsWidth };
}

export function layoutTerminalCapacity(
  layout: LayoutMode,
  gridColumns = DEFAULT_TERMINAL_GRID_DIMENSION,
  gridRows = DEFAULT_TERMINAL_GRID_DIMENSION,
): number {
  return layout === 'grid'
    ? normalizeTerminalGridDimension(gridColumns) * normalizeTerminalGridDimension(gridRows)
    : layout === 'single'
      ? 1
      : 2;
}

export function resolveVisibleTerminalIds(
  terminals: readonly Pick<TerminalSession, 'id'>[],
  activeTerminalId: string | null,
  preferredIds: readonly string[],
  layout: LayoutMode,
  terminalMaximized = false,
  gridColumns = DEFAULT_TERMINAL_GRID_DIMENSION,
  gridRows = DEFAULT_TERMINAL_GRID_DIMENSION,
): string[] {
  const capacity = layoutTerminalCapacity(layout, gridColumns, gridRows);
  const availableIds = new Set(terminals.map((terminal) => terminal.id));
  if (terminalMaximized && activeTerminalId && availableIds.has(activeTerminalId)) {
    return [activeTerminalId];
  }
  const visibleIds = preferredIds
    .filter(
      (terminalId, index, items) =>
        availableIds.has(terminalId) && items.indexOf(terminalId) === index,
    )
    .slice(0, capacity);

  if (
    activeTerminalId &&
    availableIds.has(activeTerminalId) &&
    !visibleIds.includes(activeTerminalId)
  ) {
    if (visibleIds.length < capacity) {
      visibleIds.push(activeTerminalId);
    } else {
      visibleIds[visibleIds.length - 1] = activeTerminalId;
    }
  }

  for (const terminal of terminals) {
    if (visibleIds.length >= capacity) {
      break;
    }
    if (!visibleIds.includes(terminal.id)) {
      visibleIds.push(terminal.id);
    }
  }

  return visibleIds;
}

export function revealTerminalInLayout(
  visibleIds: readonly string[],
  activeTerminalId: string | null,
  requestedTerminalId: string,
  layout: LayoutMode,
  gridColumns = DEFAULT_TERMINAL_GRID_DIMENSION,
  gridRows = DEFAULT_TERMINAL_GRID_DIMENSION,
): string[] {
  const capacity = layoutTerminalCapacity(layout, gridColumns, gridRows);
  const nextIds = visibleIds.slice(0, capacity);
  if (nextIds.includes(requestedTerminalId)) {
    return nextIds;
  }

  if (nextIds.length < capacity) {
    return [...nextIds, requestedTerminalId];
  }

  const activeIndex = activeTerminalId ? nextIds.indexOf(activeTerminalId) : -1;
  nextIds[activeIndex >= 0 ? activeIndex : nextIds.length - 1] = requestedTerminalId;
  return nextIds;
}
