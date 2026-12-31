/**
 * Finds the addresses and file paths in a line of terminal output.
 *
 * An agent spends most of its output naming things the user then wants to look at — a file it
 * changed, a test that failed at a line, a page it is quoting. Copying those out by hand is the
 * friction this removes.
 *
 * Detection is deliberately generous and never touches the disk: a match only becomes an action
 * when the user holds Ctrl and clicks, and the backend is what decides whether the path exists.
 * A word that merely looks like a path therefore costs nothing.
 */

/** What the match names, which decides how it is opened. */
export type TerminalLinkKind = 'url' | 'path';

export interface TerminalLink {
  readonly kind: TerminalLinkKind;
  readonly line?: number;
  readonly column?: number;
  /** What to open: the address, or the path with any `:line:column` suffix removed. */
  readonly text: string;
  /** Half-open range of the whole match in the line, the suffix included. */
  readonly start: number;
  readonly end: number;
}

/**
 * Parses an explicit OSC 8 hyperlink emitted by a CLI (e.g. Antigravity / Claude / Codex).
 *
 * Only credential-free HTTP(S) URLs and local `file:///` paths are accepted; arbitrary schemes
 * such as `javascript:` or remote UNC `file://host/...` shares are rejected.
 */
export function parseTerminalOscLink(uri: string): Omit<TerminalLink, 'start' | 'end'> | null {
  const trimmed = uri.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (parsed.username || parsed.password) return null;
    return { kind: 'url', text: parsed.href };
  }
  if (parsed.protocol === 'file:') {
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
    if (!decoded || /[\x00-\x1f\x7f]/.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;
    const normalized = decoded.replace(/^\/(?=[A-Za-z]:\/)/, '');
    const hashLocation = /^#L?(\d+)(?:(?:C|:)(\d+))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i.exec(parsed.hash);
    const suffixLocation = !hashLocation ? /:(\d+)(?::(\d+))?$/.exec(normalized) : null;
    const path = suffixLocation ? normalized.slice(0, suffixLocation.index) : normalized;
    if (!path) return null;
    const match = hashLocation ?? suffixLocation;
    return {
      kind: 'path',
      text: path,
      ...(match ? { line: Number(match[1]), column: Number(match[2] ?? 1) } : {}),
    };
  }
  return null;
}

/** Development servers also print bare host:port addresses. Don't capture a
 * hostname embedded in a file, email, or an unsupported protocol. */
const URL_PATTERN =
  /https?:\/\/[^\s<>"'`，。！？；：、]+|(?<![\w.@/:\\-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{4,5}(?![\w:-]|\.\w)(?:[/?#][^\s<>"'`，。！？；：、]*)?/gi;

/** Terminal output may quote or use inline code around a path with spaces. */
const QUOTED_PATH_PATTERN =
  /(["'`])((?:\/?[A-Za-z]:[\\/]|(?:\.{1,2}|~)[\\/]|\/(?!\/)(?=[^"'`\r\n]+\/))[^\r\n]+?)\1/g;

/** Unquoted paths stop at whitespace, reserved Windows characters and CJK sentence punctuation. */
const PATH_BODY = String.raw`[^\s<>"'\u0060|?*:，。！？；：、]`;

/**
 * A drive-letter path, guarded against the scheme of an address it is no part of.
 *
 * The letter may not follow another, or `file:///D:/x` would read its own `e://` as a drive, and
 * the separator may not be doubled, which is what an authority looks like and a path never does.
 */
const ABSOLUTE_PATH_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9])/?[A-Za-z]:[\\/](?![\\/])${PATH_BODY}*(?::\d+){0,2}`,
  'g',
);

// Keep the leading slash on Unix hosts. A lone slash command such as /status is not a path.
const POSIX_PATH_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}_.@~+\\/:-])\/(?!\/)(?=${PATH_BODY}+\/)${PATH_BODY}+(?::\d+){0,2}`,
  'gu',
);

/**
 * A path relative to the terminal's working directory, which needs a separator to be one at all.
 *
 * Without that requirement every bare word in a sentence would underline. `and/or` still matches,
 * and is meant to: refusing it would need a dictionary, while opening it simply reports that no
 * such file exists.
 */
const RELATIVE_PATH_PATTERN = new RegExp(
  String.raw`(?:\.{1,2}[\\/])?[\p{L}\p{M}\p{N}_.@~+-]+(?:[\\/][\p{L}\p{M}\p{N}_.@~+-]+)+(?::\d+){0,2}`,
  'gu',
);

// Select-String and stack traces often omit the current directory. Require a
// source extension and a line number to leave ordinary words and host:port alone.
const FILE_LOCATION_PATTERN =
  /(?<![\p{L}\p{M}\p{N}_.@+\\/-])[\p{L}\p{M}\p{N}_+.-]+\.(?:[cm]?[jt]sx?|vue|svelte|mdx?|html?|css|s[ac]ss|less|jsonc?|ya?ml|toml|rs|go|py|rb|java|kt|swift|cs|cpp|cc|c|h|hpp|php|lua|sh|ps1|sql|txt):\d+(?::\d+)?(?![\w-]|:\d)/giu;

/** Trailing characters that end a sentence rather than an address. */
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/;

/** The `:12` or `:12:7` a compiler or test runner appends to a path. */
const LINE_SUFFIX = /(?::\d+){1,2}$/;

/**
 * The links in one line, ordered by position and never overlapping.
 *
 * Earlier patterns win the characters they cover, so an address is not also read as the relative
 * path its host and port resemble.
 */
export function detectTerminalLinks(line: string): TerminalLink[] {
  const links: TerminalLink[] = [];
  const fileUris: { start: number; end: number }[] = [];
  const claim = (start: number, end: number): boolean =>
    !links.some((link) => start < link.end && end > link.start) &&
    !fileUris.some((uri) => start < uri.end && end > uri.start);

  for (const match of line.matchAll(URL_PATTERN)) {
    const start = match.index;
    const text = unquotedLinkText(match[0]);
    if (text && claim(start, start + text.length)) {
      links.push({ kind: 'url', text, start, end: start + text.length });
    }
  }

  // Claim the whole URI even if it is rejected, so a remote host or an invalid
  // escape cannot turn into a second, seemingly local path.
  for (const match of line.matchAll(/\bfile:\/\/[^\s<>"'\x60，。！？；：、]+/gi)) {
    const text = unquotedLinkText(match[0]);
    const start = match.index;
    const end = start + text.length;
    if (!claim(start, end)) continue;
    fileUris.push({ start, end });
    const path = parseTerminalOscLink(text);
    if (path) links.push({ ...path, start, end });
  }

  for (const match of line.matchAll(QUOTED_PATH_PATTERN)) {
    // The quotes delimit the path rather than belong to it, so the range covers them and the
    // text does not.
    addPath(links, claim, match.index, match[0].length, match[2]);
  }

  for (const pattern of [
    ABSOLUTE_PATH_PATTERN,
    POSIX_PATH_PATTERN,
    RELATIVE_PATH_PATTERN,
    FILE_LOCATION_PATTERN,
  ]) {
    for (const match of line.matchAll(pattern)) {
      const matched = unquotedLinkText(match[0]);
      if (matched) {
        addPath(links, claim, match.index, matched.length, matched);
      }
    }
  }

  return links.sort((left, right) => left.start - right.start);
}

function addPath(
  links: TerminalLink[],
  claim: (start: number, end: number) => boolean,
  start: number,
  length: number,
  matched: string,
): void {
  const end = start + length;
  if (!claim(start, end)) {
    return;
  }
  const text = matched.replace(LINE_SUFFIX, '').replace(/^\/(?=[a-z]:[\\/])/i, '');
  if (text) {
    const location = /:(\d+)(?::(\d+))?$/.exec(matched);
    links.push({
      kind: 'path',
      text,
      start,
      end,
      ...(location ? { line: Number(location[1]), column: Number(location[2] ?? 1) } : {}),
    });
  }
}

/**
 * The first unmatched closing bracket ends a link, even when the sentence continues
 * immediately after the bracket. Brackets paired inside the link belong to it.
 *
 * An unfinished opening bracket stays in the candidate so a wrapped path can complete it.
 */
function unquotedLinkText(value: string): string {
  const openings = '([{（【《';
  const closings = ')]}）】》';
  const expected: string[] = [];
  let end = value.length;
  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const opening = openings.indexOf(character);
    if (opening >= 0) {
      expected.push(closings[opening]);
    } else if (closings.includes(character) && expected.pop() !== character) {
      end = i;
      break;
    }
  }
  return value.slice(0, end).replace(TRAILING_PUNCTUATION, '');
}

/** One cell as the buffer holds it: the characters in it, and the columns it spans. */
export interface TerminalCell {
  /** Empty for a cell nothing was written to, and for the second half of a wide one. */
  readonly chars: string;
  /** 2 for a full-width character, 0 for the column it spills into, 1 otherwise. */
  readonly width: number;
}

/** A row of the buffer, numbered the way a buffer position is: from one. */
export interface TerminalRow {
  readonly row: number;
  readonly cells: readonly TerminalCell[];
}

/** A logical line as text, with the buffer position every character of it came from. */
export interface TerminalLineText {
  readonly text: string;
  /** One entry per character of `text`, holding the 1-based column and row it sits at. */
  readonly positions: readonly { readonly x: number; readonly y: number }[];
}

type TerminalPosition = TerminalLineText['positions'][number];

export interface LocatedTerminalLink {
  readonly link: TerminalLink;
  readonly range: { readonly start: TerminalPosition; readonly end: TerminalPosition };
  readonly fallback?: TerminalLink;
}

/** A stable, newest-first snapshot. The terminal can redraw while a finger
 * is over the menu, so resolving a screen coordinate again could open another link. */
export function terminalPreviewLinks(
  lines: readonly TerminalLineText[],
  columns: number,
  context: { branch?: string; directory?: string } = {},
): LocatedTerminalLink[] {
  const seen = new Set<string>();
  const links = [];
  for (const item of locateTerminalLinks(lines, columns).reverse()) {
    const { kind, text, line, column } = item.link;
    if (kind === 'path' && !line && (text === context.branch || text === context.directory))
      continue;
    if (kind === 'url') {
      try {
        const target = new URL(/^https?:\/\//i.test(text) ? text : 'http://' + text);
        if (target.username || target.password) continue;
      } catch {
        continue;
      }
    }
    const key = JSON.stringify([kind, text, line, column]);
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(item);
    if (links.length === 24) break;
  }
  return links;
}

/**
 * Codex and other TUIs can wrap with explicit newlines. Join adjacent fragments for link matching
 * while keeping their original buffer positions, so continuation rows share the same target.
 */
export function locateTerminalLinks(
  lines: readonly TerminalLineText[],
  columns: number,
): LocatedTerminalLink[] {
  const matches: LocatedTerminalLink[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    for (const link of detectTerminalLinks(line.text)) {
      const start = line.positions[link.start];
      const covered = matches.at(-1)?.range.end;
      if (covered && (start.y < covered.y || (start.y === covered.y && start.x <= covered.x)))
        continue;
      matches.push(extendTerminalLink(link, lines, lineIndex, columns));
    }
  }
  return matches;
}

function extendTerminalLink(
  original: TerminalLink,
  lines: readonly TerminalLineText[],
  lineIndex: number,
  columns: number,
): LocatedTerminalLink {
  let link = original;
  let { text, positions } = lines[lineIndex];
  let preferJoined = false;
  for (let index = lineIndex + 1; index < lines.length; index += 1) {
    const written = text.trimEnd();
    const remainder = written.slice(link.end);
    const last = positions[written.length - 1];
    const atEdge = last.x >= columns - 2;
    const wrappedAtSeparator = link.kind === 'path' && /[\\/_-]$/.test(link.text);
    if (
      link.line !== undefined ||
      (!atEdge && !wrappedAtSeparator) ||
      (remainder && !(atEdge && /^\.+$/.test(remainder)))
    )
      break;

    const next = lines[index];
    const tail = next.text.trimStart();
    if (
      !/^[\p{L}\p{M}\p{N}._~+%#?&=\\/-]/u.test(tail) ||
      /^(?:[a-z]:|[\\/]{2}|[a-z][\w+.-]*:\/\/)/i.test(tail)
    )
      break;
    const joined = written + tail;
    const candidate = detectTerminalLinks(joined).find(
      (value) =>
        value.start === link.start && value.kind === link.kind && value.end > written.length,
    );
    if (!candidate) break;
    const after = joined.slice(candidate.end).trimEnd();
    const added = joined.slice(written.length, candidate.end);
    if (link.kind === 'url' && /^\s+\S/.test(after) && !/[/?#=&%._-]/.test(added)) break;

    // A directory ending in a separator is itself a valid path. Prefer its full child path
    // when the wrap is visible, retaining the original as a fallback for an ambiguous join.
    preferJoined ||=
      atEdge || /[\\/]$/.test(link.text) || /^[)\]}）】》]/.test(joined.slice(candidate.end));
    link = candidate;
    text = joined;
    positions = [
      ...positions.slice(0, written.length),
      ...next.positions.slice(next.text.length - tail.length),
    ];
  }
  const range = { start: positions[link.start], end: positions[link.end - 1] };
  if (link === original || link.kind === 'url') return { link, range };
  return preferJoined
    ? { link, range, fallback: original }
    : { link: original, range, fallback: link };
}

/**
 * Joins the rows of a wrapped line into the text the agent wrote, remembering where each
 * character came from.
 *
 * Offsets cannot be turned back into columns by arithmetic. A full-width character — every CJK
 * one — is a single character occupying two columns, so counting characters puts a match one
 * column to the left for each that preceded it, which is exactly how far a Chinese line drifts.
 * Recording the position while reading is the only mapping that survives them.
 */
export function readLogicalLine(rows: readonly TerminalRow[]): TerminalLineText {
  let text = '';
  const positions: { x: number; y: number }[] = [];
  for (const [index, { row, cells }] of rows.entries()) {
    let end = cells.length;
    if (index < rows.length - 1) {
      // When a wide glyph wraps, xterm leaves an unwritten cell at the end of the
      // previous row. It is padding, while a space actually printed by the app is text.
      while (end > 0 && cells[end - 1].width > 0 && cells[end - 1].chars === '') end -= 1;
    }
    let column = 1;
    for (const cell of cells.slice(0, end)) {
      if (cell.width === 0) {
        // The second column of a full-width character, which carries no characters of its own.
        continue;
      }
      // A cell nothing was written to reads as the blank it draws, so words stay separated.
      const chars = cell.chars === '' ? ' ' : cell.chars;
      for (let index = 0; index < chars.length; index += 1) {
        positions.push({ x: column, y: row });
      }
      text += chars;
      column += cell.width;
    }
  }
  return { text, positions };
}
