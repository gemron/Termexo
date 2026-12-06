import { parseAnsiScreenSnapshot } from './terminal-screen-snapshot';

describe('parseAnsiScreenSnapshot', () => {
  it('decodes ANSI 16, 256, and RGB colors while stripping non-SGR control sequences', () => {
    const ansi = [
      '\x1b[?1049h\x1b[1;32mPASS\x1b[0m \x1b[38;2;88;199;160mTermexo\x1b[0m   ',
      '\x1b[2;38;5;214mwarning\x1b[0m \x1b]0;Window Title\x07\x1b[7mINV\x1b[27m',
      '\x1b[0m\x1b[3;1H\x1b[?25l',
    ].join('\r\n');

    const snapshot = parseAnsiScreenSnapshot(ansi, 28, 110, {
      background: '#0b120f',
      foreground: '#e4ebe7',
      green: '#4cc38a',
    });

    expect(snapshot).not.toBeNull();
    expect(snapshot?.background).toBe('#0b120f');
    expect(snapshot?.foreground).toBe('#e4ebe7');
    expect(snapshot?.lines.length).toBe(2);

    const line0 = snapshot!.lines[0].spans;
    expect(line0[0]).toEqual({ text: 'PASS', fg: '#4cc38a', bold: true });
    expect(line0[1]).toEqual({ text: ' ' });
    expect(line0[2]).toEqual({ text: 'Termexo', fg: '#58c7a0' });

    const line1 = snapshot!.lines[1].spans;
    expect(line1[0].text).toBe('warning');
    expect(line1[0].dim).toBe(true);
    expect(line1[0].fg).toBe('#ffaf00');
    expect(line1[2]).toEqual({ text: 'INV', fg: '#0b120f', bg: '#e4ebe7' });
  });

  it('keeps only the bottom-most maxRows non-empty lines and caps column width', () => {
    const ansi = Array.from({ length: 40 }, (_, i) => `row-${i} ${'x'.repeat(120)}`).join('\r\n');
    const snapshot = parseAnsiScreenSnapshot(ansi, 10, 30);

    expect(snapshot).not.toBeNull();
    expect(snapshot?.lines.length).toBe(10);
    expect(snapshot?.lines[0].spans[0].text.startsWith('row-30 ')).toBe(true);
    expect(snapshot?.lines[9].spans[0].text.startsWith('row-39 ')).toBe(true);
    expect(snapshot?.lines[9].spans[0].text.length).toBe(30);
  });

  it('returns null when only blank lines or control sequences are present', () => {
    expect(parseAnsiScreenSnapshot('\x1b[2J\x1b[H   \r\n  ')).toBeNull();
  });
});
