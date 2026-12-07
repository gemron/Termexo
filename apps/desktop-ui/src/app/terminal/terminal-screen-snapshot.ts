import type { IBufferCell, ITheme, Terminal } from '@xterm/xterm';

export const TERMINAL_PREVIEW_ROWS = 64;
export const TERMINAL_PREVIEW_COLUMNS = 200;

export interface TerminalScreenSpan {
  readonly text: string;
  readonly fg?: string;
  readonly bg?: string;
  readonly bold?: boolean;
  readonly dim?: boolean;
}

export interface TerminalScreenLine {
  readonly spans: readonly TerminalScreenSpan[];
}

export interface TerminalScreenSnapshot {
  readonly background?: string;
  readonly foreground?: string;
  readonly cols: number;
  readonly lines: readonly TerminalScreenLine[];
  readonly fingerprint: string;
}

const DEFAULT_ANSI_16: readonly string[] = [
  '#111513',
  '#e06c75',
  '#70bd91',
  '#d6a34a',
  '#68a9e8',
  '#b494d6',
  '#61b8b5',
  '#d8dcd9',
  '#656b68',
  '#f07178',
  '#89d1a5',
  '#f0c674',
  '#82b8f0',
  '#c7a9e6',
  '#7cd4d1',
  '#ffffff',
];

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

function hex2(value: number): string {
  return value.toString(16).padStart(2, '0');
}

function rgbIntToHex(value: number): string {
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

function paletteColor(index: number, theme?: ITheme): string | undefined {
  if (index < 0 || index > 255) return undefined;
  if (index < 16) {
    const themeMap: readonly (string | undefined)[] = [
      theme?.black,
      theme?.red,
      theme?.green,
      theme?.yellow,
      theme?.blue,
      theme?.magenta,
      theme?.cyan,
      theme?.white,
      theme?.brightBlack,
      theme?.brightRed,
      theme?.brightGreen,
      theme?.brightYellow,
      theme?.brightBlue,
      theme?.brightMagenta,
      theme?.brightCyan,
      theme?.brightWhite,
    ];
    return themeMap[index] ?? DEFAULT_ANSI_16[index];
  }
  if (index < 232) {
    const offset = index - 16;
    const r = CUBE_LEVELS[Math.floor(offset / 36)];
    const g = CUBE_LEVELS[Math.floor((offset % 36) / 6)];
    const b = CUBE_LEVELS[offset % 6];
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  const gray = 8 + (index - 232) * 10;
  return `#${hex2(gray)}${hex2(gray)}${hex2(gray)}`;
}

function resolveFg(cell: IBufferCell, theme?: ITheme): string | undefined {
  if (cell.isFgDefault()) return undefined;
  if (cell.isFgRGB()) return rgbIntToHex(cell.getFgColor());
  if (cell.isFgPalette()) return paletteColor(cell.getFgColor(), theme);
  return undefined;
}

function resolveBg(cell: IBufferCell, theme?: ITheme): string | undefined {
  if (cell.isBgDefault()) return undefined;
  if (cell.isBgRGB()) return rgbIntToHex(cell.getBgColor());
  if (cell.isBgPalette()) return paletteColor(cell.getBgColor(), theme);
  return undefined;
}

/**
 * Captures the exact visible viewport currently rendered in an xterm.js buffer,
 * preserving TUI layout, wide characters, and ANSI/RGB cell colors so miniature
 * window previews match what the user actually sees in the terminal.
 */
export function captureTerminalScreenSnapshot(
  terminal: Pick<Terminal, 'buffer' | 'rows' | 'cols' | 'options'>,
  maxRows = 28,
  maxCols = 110,
): TerminalScreenSnapshot | null {
  const buffer = terminal.buffer?.active;
  if (!buffer || terminal.rows <= 0 || terminal.cols <= 0) return null;

  const theme = terminal.options?.theme;
  const startY = Math.max(0, buffer.viewportY);
  const endY = Math.min(buffer.length, startY + terminal.rows);
  if (endY <= startY) return null;

  const rawLines: { spans: TerminalScreenSpan[]; empty: boolean }[] = [];
  const reusableCell = buffer.getNullCell();
  const scanLimit = Math.min(terminal.cols, maxCols);

  for (let row = startY; row < endY; row += 1) {
    const line = buffer.getLine(row);
    if (!line) {
      rawLines.push({ spans: [], empty: true });
      continue;
    }

    // Find the last non-blank / styled column within visible card width.
    let lastVisibleCol = -1;
    const cols = Math.min(line.length, scanLimit);
    for (let col = cols - 1; col >= 0; col -= 1) {
      const cell = line.getCell(col, reusableCell);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars();
      const hasBg = !cell.isBgDefault() || cell.isInverse() !== 0;
      if ((chars && chars !== ' ') || hasBg) {
        lastVisibleCol = col;
        break;
      }
    }

    if (lastVisibleCol < 0) {
      rawLines.push({ spans: [], empty: true });
      continue;
    }

    const spans: TerminalScreenSpan[] = [];
    let currentText = '';
    let currentFg: string | undefined;
    let currentBg: string | undefined;
    let currentBold = false;
    let currentDim = false;

    const flush = (): void => {
      if (!currentText) return;
      spans.push({
        text: currentText,
        ...(currentFg ? { fg: currentFg } : {}),
        ...(currentBg ? { bg: currentBg } : {}),
        ...(currentBold ? { bold: true } : {}),
        ...(currentDim ? { dim: true } : {}),
      });
      currentText = '';
    };

    for (let col = 0; col <= lastVisibleCol; col += 1) {
      const cell = line.getCell(col, reusableCell);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      let fg = resolveFg(cell, theme);
      let bg = resolveBg(cell, theme);
      if (cell.isInverse()) {
        const nextFg = bg ?? theme?.background ?? '#0d1110';
        const nextBg = fg ?? theme?.foreground ?? '#d8dcd9';
        fg = nextFg;
        bg = nextBg;
      }
      const bold = Boolean(cell.isBold());
      const dim = Boolean(cell.isDim());

      if (
        currentText &&
        (fg !== currentFg || bg !== currentBg || bold !== currentBold || dim !== currentDim)
      ) {
        flush();
      }
      if (!currentText) {
        currentFg = fg;
        currentBg = bg;
        currentBold = bold;
        currentDim = dim;
      }
      currentText += chars;
    }
    flush();
    rawLines.push({ spans, empty: false });
  }

  let firstNonEmpty = rawLines.findIndex((item) => !item.empty);
  if (firstNonEmpty < 0) return null;
  let lastNonEmpty = rawLines.length - 1;
  while (lastNonEmpty > firstNonEmpty && rawLines[lastNonEmpty].empty) {
    lastNonEmpty -= 1;
  }

  // Keep the bottom-most visible block (up to maxRows) so live prompts & latest replies stay visible.
  const sliceStart = Math.max(firstNonEmpty, lastNonEmpty - maxRows + 1);
  const lines: TerminalScreenLine[] = rawLines
    .slice(sliceStart, lastNonEmpty + 1)
    .map(({ spans }) => ({ spans }));

  let fingerprint = `${theme?.background ?? ''}|${theme?.foreground ?? ''}`;
  for (const line of lines) {
    fingerprint += '\n';
    for (const span of line.spans) {
      fingerprint += `${span.fg ?? ''}:${span.bg ?? ''}:${span.bold ? 1 : 0}${span.dim ? 1 : 0}:${span.text}\x1f`;
    }
  }

  return {
    background: theme?.background,
    foreground: theme?.foreground,
    cols: terminal.cols,
    lines,
    fingerprint,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.trunc(n) || 0));
  return `#${hex2(clamp(r))}${hex2(clamp(g))}${hex2(clamp(b))}`;
}

/**
 * Parses backend ANSI scrollback (as encoded by `read_terminal_scrollback`) into a styled
 * {@link TerminalScreenSnapshot}. Used on remote/mobile clients where hidden tabs attach lazily
 * and do not yet hold a populated local xterm.js buffer.
 */
export function parseAnsiScreenSnapshot(
  ansi: string,
  maxRows = 28,
  maxCols = 110,
  theme?: ITheme,
): TerminalScreenSnapshot | null {
  if (!ansi) return null;

  // Keep only the tail window of lines so huge scrollback histories stay sub-millisecond on mobile.
  const allRawRows = ansi.split(/\r?\n/);
  const tailRows = allRawRows.slice(-Math.max(maxRows * 3, 96));

  let fg: string | undefined;
  let bg: string | undefined;
  let bold = false;
  let dim = false;
  let inverse = false;

  const applySgr = (paramsStr: string): void => {
    const codes = paramsStr ? paramsStr.split(';').map((part) => Number.parseInt(part, 10) || 0) : [0];
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i];
      if (code === 0) {
        fg = undefined;
        bg = undefined;
        bold = false;
        dim = false;
        inverse = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 7) {
        inverse = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 27) {
        inverse = false;
      } else if (code >= 30 && code <= 37) {
        fg = paletteColor(code - 30, theme);
      } else if (code >= 90 && code <= 97) {
        fg = paletteColor(code - 90 + 8, theme);
      } else if (code === 39) {
        fg = undefined;
      } else if (code >= 40 && code <= 47) {
        bg = paletteColor(code - 40, theme);
      } else if (code >= 100 && code <= 107) {
        bg = paletteColor(code - 100 + 8, theme);
      } else if (code === 49) {
        bg = undefined;
      } else if (code === 38 || code === 48) {
        const isFg = code === 38;
        const mode = codes[i + 1];
        if (mode === 5 && i + 2 < codes.length) {
          const resolved = paletteColor(codes[i + 2], theme);
          if (isFg) fg = resolved;
          else bg = resolved;
          i += 2;
        } else if (mode === 2 && i + 4 < codes.length) {
          const resolved = rgbToHex(codes[i + 2], codes[i + 3], codes[i + 4]);
          if (isFg) fg = resolved;
          else bg = resolved;
          i += 4;
        }
      }
    }
  };

  const parsedRows: { spans: TerminalScreenSpan[]; empty: boolean }[] = [];
  let widestRow = 0;

  for (const rawRow of tailRows) {
    const spans: TerminalScreenSpan[] = [];
    let currentText = '';
    let currentFg: string | undefined;
    let currentBg: string | undefined;
    let currentBold = false;
    let currentDim = false;
    let visibleChars = 0;

    const flush = (): void => {
      if (!currentText) return;
      spans.push({
        text: currentText,
        ...(currentFg ? { fg: currentFg } : {}),
        ...(currentBg ? { bg: currentBg } : {}),
        ...(currentBold ? { bold: true } : {}),
        ...(currentDim ? { dim: true } : {}),
      });
      currentText = '';
    };

    for (let i = 0; i < rawRow.length; i += 1) {
      const ch = rawRow.charCodeAt(i);
      if (ch === 0x1b) {
        const next = rawRow[i + 1];
        if (next === '[') {
          let j = i + 2;
          while (j < rawRow.length) {
            const code = rawRow.charCodeAt(j);
            if (code >= 0x40 && code <= 0x7e) break;
            j += 1;
          }
          if (j < rawRow.length && rawRow[j] === 'm') {
            applySgr(rawRow.slice(i + 2, j));
          }
          i = j;
          continue;
        }
        if (next === ']') {
          let j = i + 2;
          while (j < rawRow.length) {
            if (rawRow.charCodeAt(j) === 0x07) break;
            if (rawRow.charCodeAt(j) === 0x1b && rawRow[j + 1] === '\\') {
              j += 1;
              break;
            }
            j += 1;
          }
          i = j;
          continue;
        }
        if (next) i += 1;
        continue;
      }
      if (ch < 0x20 || ch === 0x7f) continue;
      if (visibleChars >= maxCols) continue;

      const resolvedFg = inverse ? (bg ?? theme?.background ?? '#0d1110') : fg;
      const resolvedBg = inverse ? (fg ?? theme?.foreground ?? '#d8dcd9') : bg;
      if (
        currentText &&
        (resolvedFg !== currentFg ||
          resolvedBg !== currentBg ||
          bold !== currentBold ||
          dim !== currentDim)
      ) {
        flush();
      }
      if (!currentText) {
        currentFg = resolvedFg;
        currentBg = resolvedBg;
        currentBold = bold;
        currentDim = dim;
      }
      currentText += rawRow[i];
      visibleChars += 1;
    }
    flush();

    // Trim trailing unstyled spaces from the right edge of the line.
    while (spans.length > 0) {
      const last = spans[spans.length - 1];
      if (last.bg) break;
      const trimmed = last.text.replace(/[ \t]+$/, '');
      if (!trimmed) {
        spans.pop();
        continue;
      }
      if (trimmed !== last.text) {
        spans[spans.length - 1] = { ...last, text: trimmed };
      }
      break;
    }

    if (visibleChars > widestRow) widestRow = visibleChars;
    parsedRows.push({ spans, empty: spans.length === 0 });
  }

  const firstNonEmpty = parsedRows.findIndex((item) => !item.empty);
  if (firstNonEmpty < 0) return null;
  let lastNonEmpty = parsedRows.length - 1;
  while (lastNonEmpty > firstNonEmpty && parsedRows[lastNonEmpty].empty) {
    lastNonEmpty -= 1;
  }

  const sliceStart = Math.max(firstNonEmpty, lastNonEmpty - maxRows + 1);
  const lines: TerminalScreenLine[] = parsedRows
    .slice(sliceStart, lastNonEmpty + 1)
    .map(({ spans }) => ({ spans }));

  let fingerprint = `${theme?.background ?? ''}|${theme?.foreground ?? ''}`;
  for (const line of lines) {
    fingerprint += '\n';
    for (const span of line.spans) {
      fingerprint += `${span.fg ?? ''}:${span.bg ?? ''}:${span.bold ? 1 : 0}${span.dim ? 1 : 0}:${span.text}\x1f`;
    }
  }

  return {
    background: theme?.background,
    foreground: theme?.foreground,
    cols: Math.max(1, widestRow),
    lines,
    fingerprint,
  };
}
