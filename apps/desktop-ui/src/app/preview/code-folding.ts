/** One-based source lines, inclusive. Never infer a range from the rendered HTML. */
export interface CodeFold { start: number; end: number }

export function codeFolds(lines: string[]): Map<number, number> {
  const blocks = new Map<number, number>();
  const levels: { indent: number; line: number }[] = [];
  const delimiters: { close: string; line: number }[] = [];
  const pairs: Record<string, string> = { '{': '}', '[': ']', '(': ')' };
  let previous = 0;
  const add = (start: number, end: number) => {
    if (end > start) blocks.set(start, Math.max(end, blocks.get(start) ?? 0));
  };
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const text = raw.trim();
    if (!text) continue;
    const line = index + 1;
    const indent = raw.search(/\S/);
    while (levels.length && levels.at(-1)!.indent >= indent) {
      const level = levels.pop()!;
      add(level.line, previous);
    }
    levels.push({ indent, line });
    previous = line;

    // Also recognize unindented, multi-line blocks. Only consider delimiters
    // at line boundaries so quoted braces and inline tags don't start a fold.
    const closing = text.match(/^(<\/[\w:.-]+>|[}\])])/u)?.[1];
    if (closing && closing === delimiters.at(-1)?.close) add(delimiters.pop()!.line, line);
    const opening = text.match(/([({\[])\s*(?:\/\/.*)?$/u)?.[1];
    const tag = text.match(/^<([\w:.-]+)(?:\s[^>]*)?>$/u)?.[1];
    if (opening) delimiters.push({ close: pairs[opening], line });
    else if (tag && !text.endsWith('/>') && !/^(?:br|hr|img|input|meta|link|source|area|base|col|embed|param|track|wbr)$/i.test(tag))
      delimiters.push({ close: '</' + tag + '>', line });
  }
  for (const level of levels) add(level.line, previous);
  return blocks;
}

/** Keep offsets in the document even when the textarea omits some rows. */
export function foldedView(source: string, lines: string[], folded: readonly CodeFold[]) {
  const ends = new Map(folded.map(fold => [fold.start, fold.end]));
  const visible: number[] = [];
  const gaps: { at: number; length: number }[] = [];
  let at = 0;
  for (let line = 1; line <= lines.length; line++) {
    visible.push(line);
    at += lines[line - 1].length;
    const end = ends.get(line);
    if (end && end <= lines.length) {
      let length = 0;
      while (line < end) length += 1 + lines[line++].length;
      gaps.push({ at, length });
    }
    at++;
  }
  const text = gaps.length ? visible.map(n => lines[n - 1]).join('\n') : source;
  const original = (offset: number) => {
    let result = offset;
    for (const gap of gaps) {
      if (gap.at >= offset) break;
      result += gap.length;
    }
    return result;
  };
  const displayed = (offset: number) => {
    for (const gap of gaps) {
      if (gap.at >= offset) break;
      offset = Math.max(gap.at, offset - gap.length);
    }
    return offset;
  };
  return { text, visible, gaps, original, displayed };
}
