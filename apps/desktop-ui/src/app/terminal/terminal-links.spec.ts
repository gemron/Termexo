import { describe, expect, it } from 'vitest';

import {
  detectTerminalLinks,
  locateTerminalLinks,
  parseTerminalOscLink,
  readLogicalLine,
  terminalPreviewLinks,
  TerminalCell,
} from './terminal-links';

describe('detectTerminalLinks', () => {
  it('finds an address and hands over exactly what it covers', () => {
    const [link] = detectTerminalLinks('See https://termexo.com/guide for details');

    expect(link).toEqual({
      kind: 'url',
      text: 'https://termexo.com/guide',
      start: 4,
      end: 29,
    });
  });

  it('recognizes bare development addresses without taking over file positions or unrelated hosts', () => {
    const output =
      'Local: localhost:5173/orders?limit=37, 127.0.0.1:3000 [::1]:4500. src/main.ts:42:7';
    const found = detectTerminalLinks(output);
    expect(found.map((item) => item.text)).toEqual([
      'localhost:5173/orders?limit=37',
      '127.0.0.1:3000',
      '[::1]:4500',
      'src/main.ts',
    ]);
    expect(found.at(-1)).toMatchObject({ kind: 'path', line: 42, column: 7 });
    for (const item of found.slice(0, 3))
      expect(output.slice(item.start, item.end)).toBe(item.text);
    for (const other of [
      'ws://localhost:3000',
      'sub.localhost:3000',
      './localhost:5173',
      'a@localhost:3000',
      'localhost:3000.org',
    ]) {
      expect(detectTerminalLinks(other).some((item) => item.kind === 'url')).toBe(false);
    }
  });

  it('reads a line in the current directory from Select-String and stack traces', () => {
    const output = 'check.mjs:23: mar[...] at (订单.test.ts:10:4), README.md:5';
    const found = detectTerminalLinks(output);
    expect(found.map(({ text, line, column }) => [text, line, column])).toEqual([
      ['check.mjs', 23, 1],
      ['订单.test.ts', 10, 4],
      ['README.md', 5, 1],
    ]);
    expect(found.map(({ start, end }) => output.slice(start, end))).toEqual([
      'check.mjs:23',
      '订单.test.ts:10:4',
      'README.md:5',
    ]);
    expect(
      detectTerminalLinks('README.md example.com:443 a@file.rs:3 127.0.0.2:80 x.ts:3ms'),
    ).toEqual([]);
    expect(detectTerminalLinks('src/test.ts:4:5 https://example.org/test.ts:5')).toHaveLength(2);
  });

  it('leaves the punctuation that ended the sentence out of the address', () => {
    expect(detectTerminalLinks('Docs at https://termexo.com/guide.')[0].text).toBe(
      'https://termexo.com/guide',
    );
    expect(detectTerminalLinks('(see https://termexo.com/guide)')[0].text).toBe(
      'https://termexo.com/guide',
    );
  });

  it('stops before Chinese prose attached to an address or path', () => {
    const path = '/D:/develop/inv3d/target/jar-20261207-12eb8a5/target/inv3d-0.0.1-SNAPSHOT.jar';
    const output = `已打包（${path}），包含前端资源和管理界面`;
    const [link] = detectTerminalLinks(output);
    expect(link.text).toBe(path.slice(1));
    expect(output.slice(link.start, link.end)).toBe(path);

    expect(detectTerminalLinks(`已打包(${path})，包含资源`)[0].text).toBe(path.slice(1));
    expect(detectTerminalLinks('文档 https://termexo.com/使用说明，可在浏览器打开')[0].text).toBe(
      'https://termexo.com/使用说明',
    );
    expect(detectTerminalLinks('文档 [https://[::1]/使用说明]详见这里')[0].text).toBe(
      'https://[::1]/使用说明',
    );
  });

  it('keeps balanced brackets within targets and punctuation within quoted paths', () => {
    expect(detectTerminalLinks('查看 (D:/工程(内部)/发版（最终版）.jar)已就绪')[0].text).toBe(
      'D:/工程(内部)/发版（最终版）.jar',
    );
    expect(detectTerminalLinks('打开 `D:/输出目录/开发版，含资源.jar`')[0].text).toBe(
      'D:/输出目录/开发版，含资源.jar',
    );
  });

  it('ignores a scheme a browser should not be handed', () => {
    expect(detectTerminalLinks('javascript:alert(1)')).toEqual([]);
    expect(detectTerminalLinks('mailto:someone@example.com')).toEqual([]);
  });

  it('reads the path inside a file address rather than following the scheme', () => {
    // Nothing is handed to a browser, but the drive path it wraps is still a path, and opening
    // it goes through the same rules as any other.
    const [link] = detectTerminalLinks('file:///D:/secret.txt');

    expect(link.kind).toBe('path');
    expect(link.text).toBe('D:/secret.txt');
    expect(link.start).toBe(0);
    expect(detectTerminalLinks('file://host/share/dir/file.txt')).toEqual([]);
    expect(detectTerminalLinks('file:////host/share/dir/file.txt')).toEqual([]);
    expect(detectTerminalLinks('file:///D:/docs/a%20b.txt#L5')[0]).toMatchObject({
      text: 'D:/docs/a b.txt', line: 5,
    });
  });

  it('finds a drive-letter path', () => {
    const [link] = detectTerminalLinks('wrote D:\\devlop\\Termexo\\src\\main.rs');

    expect(link.kind).toBe('path');
    expect(link.text).toBe('D:\\devlop\\Termexo\\src\\main.rs');
  });

  it('preserves home, Unix and Windows paths from Agent replies without claiming slash commands', () => {
    const links = detectTerminalLinks(
      'C:\\Users\\Demo\\.claude\\CLAUDE.md /Users/Zoë/.claude/settings.json:4:2 ~/.claude/rules/ "/home/小林/my files" /status',
    );
    expect(links.map((link) => link.text)).toEqual([
      'C:\\Users\\Demo\\.claude\\CLAUDE.md',
      '/Users/Zoë/.claude/settings.json',
      '~/.claude/rules',
      '/home/小林/my files',
    ]);
    expect(links[1]).toMatchObject({ line: 4, column: 2 });
    expect(detectTerminalLinks('/status /config /help `/status` "/permissions"')).toEqual([]);
  });

  it('takes a quoted path whole, which is the only way one may hold spaces', () => {
    const [link] = detectTerminalLinks('opening "C:\\Program Files\\app\\readme.md" now');

    expect(link.text).toBe('C:\\Program Files\\app\\readme.md');
    // The quotes delimit the path rather than belong to it, so the range still covers them.
    expect(link.start).toBe(8);
    expect(link.end).toBe(40);
  });

  it('finds a path relative to the working directory', () => {
    expect(detectTerminalLinks('edited src/app/main.ts')[0]).toEqual({
      kind: 'path',
      text: 'src/app/main.ts',
      start: 7,
      end: 22,
    });
    expect(detectTerminalLinks('see ./docs/readme.md')[0].text).toBe('./docs/readme.md');
  });

  it('opens the file a compiler blamed, without its line and column', () => {
    const [withLine] = detectTerminalLinks('error at src/main.rs:42');
    expect(withLine.text).toBe('src/main.rs');
    // The range still covers the suffix, so the whole reference underlines as one.
    expect(withLine.end).toBe(23);

    expect(detectTerminalLinks('error at src/main.rs:42:8')[0].text).toBe('src/main.rs');
    expect(detectTerminalLinks('D:\\repo\\src\\main.rs:9')[0].text).toBe('D:\\repo\\src\\main.rs');
  });

  it('keeps Unicode path segments and a file name quoted as inline code', () => {
    const [relative, absolute] = detectTerminalLinks(
      '打开 输出目录/安装结果.txt 和 `D:/build/install report.zip`',
    );
    expect(relative.text).toBe('输出目录/安装结果.txt');
    expect(absolute.text).toBe('D:/build/install report.zip');
  });

  it('refuses a bare word, which without a separator names no path', () => {
    expect(detectTerminalLinks('running tests now')).toEqual([]);
    expect(detectTerminalLinks('README')).toEqual([]);
  });

  it('does not read an address as the relative path its host resembles', () => {
    const links = detectTerminalLinks('https://termexo.com/guide/index.html');

    expect(links).toHaveLength(1);
    expect(links[0].kind).toBe('url');
  });

  it('reports several links in the order they appear', () => {
    const links = detectTerminalLinks('src/a.ts and https://termexo.com then D:\\b\\c.txt');

    expect(links.map((link) => link.text)).toEqual([
      'src/a.ts',
      'https://termexo.com',
      'D:\\b\\c.txt',
    ]);
  });
});

/** Turns plain text into cells, giving every CJK character the two columns it draws in. */
function cells(text: string): TerminalCell[] {
  return [...text].flatMap((char) =>
    /[一-鿿　-〿＀-￯]/.test(char)
      ? [
          { chars: char, width: 2 },
          { chars: '', width: 0 },
        ]
      : [{ chars: char, width: 1 }],
  );
}

describe('locateTerminalLinks', () => {
  function lines(...rows: string[]) {
    return rows.map((text, index) => readLogicalLine([{ row: index + 1, cells: cells(text) }]));
  }

  it('lists a bounded snapshot with recent links first, distinct code lines and no URL credentials', () => {
    const result = terminalPreviewLinks(
      lines(
        'src/main.ts:5',
        'localhost:5173',
        'src/main.ts:7',
        'http://user:secret@localhost:5173',
        'localhost:5173',
      ),
      80,
    );
    expect(result.map((item) => [item.link.text, item.link.line])).toEqual([
      ['localhost:5173', undefined],
      ['src/main.ts', 7],
      ['src/main.ts', 5],
    ]);
    expect(
      terminalPreviewLinks(lines(...Array.from({ length: 40 }, (_, i) => 'src/' + i + '.ts')), 80),
    ).toHaveLength(24);
    expect(
      terminalPreviewLinks(lines('Project: D:/sample', 'ai feature/checkout > localhost:5'), 80, {
        branch: 'feature/checkout',
        directory: 'D:/sample',
      }),
    ).toEqual([]);
  });

  it('opens both complete installer paths when a continuation shares a row with the next link', () => {
    const prefix =
      'D:/devlop/Termexo/src-tauri/target/windows-local-20261206-200002/release/bundle/';
    const exe = 'nsis/Termexo_0.21.3_x64-setup.exe';
    const msi = 'Termexo_0.21.3_x64_en-US.msi';
    const [first, second] = locateTerminalLinks(
      lines(`Windows x64 EXE (/${prefix}`, `${exe}) · MSI (/${prefix}msi/`, `${msi})`),
      150,
    );
    expect(first.link.text).toBe(prefix + exe);
    expect(first.fallback?.text).toBe(prefix);
    expect(first.range).toEqual({ start: { y: 1, x: 18 }, end: { y: 2, x: exe.length } });
    expect(second.link.text).toBe(prefix + 'msi/' + msi);
    expect(second.range.start.y).toBe(2);
    expect(second.range.end).toEqual({ y: 3, x: msi.length });
  });

  it('joins multiple rows and keeps a line and column suffix', () => {
    const prefix = 'D:/output/';
    const [match] = locateTerminalLinks(lines(prefix, '  reports/', '  setup.txt:9:4'), 80);
    expect(match.link).toMatchObject({ text: prefix + 'reports/setup.txt', line: 9, column: 4 });
    expect(match.range.end).toEqual({ y: 3, x: 15 });
  });

  it('ends a wrapped path before the closing bracket and attached prose', () => {
    const file = '发版（最终版）.jar';
    const [match] = locateTerminalLinks(
      lines('已打包（/D:/output/', `${file}），包含前端资源`),
      80,
    );
    expect(match.link.text).toBe('D:/output/' + file);
    expect(match.range.end).toEqual({ y: 2, x: cells(file).length });
  });

  it('keeps the first path as the fallback for a wrap at the edge', () => {
    const prefix = 'D:/output/very-long';
    const [match] = locateTerminalLinks(lines(prefix, 'name.zip'), 19);
    expect(match.link.text).toBe(prefix + 'name.zip');
    expect(match.fallback?.text).toBe(prefix);
  });

  it('keeps separate addresses and prose on following rows out of the path', () => {
    for (const following of ['D:/other/file.exe', 'https://example.com/test', 'another message']) {
      const [match] = locateTerminalLinks(lines('D:/output/file', following), 80);
      expect(match.link.text).toBe('D:/output/file');
      expect(match.range.end.y).toBe(1);
    }
  });

  it('joins web addresses across rows without consuming the next sentence', () => {
    const prefix = 'https://termexo.com/';
    const [joined] = locateTerminalLinks(lines(prefix, 'docs/install?lang=zh'), prefix.length);
    expect(joined.link.text).toBe(prefix + 'docs/install?lang=zh');
    expect(joined.range.end.y).toBe(2);
    const [standalone] = locateTerminalLinks(
      lines(prefix, 'Read more in the manual.'),
      prefix.length,
    );
    expect(standalone.link.text).toBe(prefix);
  });
});

describe('readLogicalLine', () => {
  it('reports the column each character sits in', () => {
    const { text, positions } = readLogicalLine([{ row: 5, cells: cells('abc') }]);

    expect(text).toBe('abc');
    expect(positions).toEqual([
      { x: 1, y: 5 },
      { x: 2, y: 5 },
      { x: 3, y: 5 },
    ]);
  });

  it('counts a full-width character as the two columns it draws in', () => {
    // Reading this as a string would put everything after 文件 one column early per character,
    // which is the drift a Chinese line showed under the cursor.
    const { text, positions } = readLogicalLine([{ row: 2, cells: cells('文件 a') }]);

    expect(text).toBe('文件 a');
    expect(positions).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 2 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
    ]);
  });

  it('carries on through the rows a wrapped line continues onto', () => {
    const { text, positions } = readLogicalLine([
      { row: 3, cells: cells('ab') },
      { row: 4, cells: cells('cd') },
    ]);

    expect(text).toBe('abcd');
    expect(positions[2]).toEqual({ x: 1, y: 4 });
    expect(positions[3]).toEqual({ x: 2, y: 4 });
  });

  it('keeps an absolute path together when a wide character wraps past one unused column', () => {
    const { text, positions } = readLogicalLine([
      { row: 3, cells: [...cells('D:/build/setup-'), { chars: '', width: 1 }] },
      { row: 4, cells: cells('安装包.exe') },
    ]);
    const [link] = detectTerminalLinks(text);
    expect(link.text).toBe('D:/build/setup-安装包.exe');
    expect(positions[link.end - 1].y).toBe(4);
  });

  it('keeps a space actually printed at the wrap boundary', () => {
    const { text } = readLogicalLine([
      { row: 3, cells: cells('"D:/build/install ') },
      { row: 4, cells: cells('report.zip"') },
    ]);
    expect(detectTerminalLinks(text)[0].text).toBe('D:/build/install report.zip');
  });

  it('reads an empty cell as the blank it draws, so words stay apart', () => {
    const { text } = readLogicalLine([
      {
        row: 1,
        cells: [
          { chars: 'a', width: 1 },
          { chars: '', width: 1 },
          { chars: 'b', width: 1 },
        ],
      },
    ]);

    expect(text).toBe('a b');
  });
});

describe('parseTerminalOscLink', () => {
  it('accepts credential-free http and https links', () => {
    expect(parseTerminalOscLink('https://www.termexo.com/')).toEqual({
      kind: 'url',
      text: 'https://www.termexo.com/',
    });
    expect(parseTerminalOscLink('http://localhost:5173/orders?limit=5')).toEqual({
      kind: 'url',
      text: 'http://localhost:5173/orders?limit=5',
    });
    expect(parseTerminalOscLink('https://user:secret@example.com/')).toBeNull();
  });

  it('converts local file URIs to normalized paths with optional line numbers', () => {
    expect(parseTerminalOscLink('file:///D:/devlop/Termexo/README.md#L12-L20')).toEqual({
      kind: 'path',
      text: 'D:/devlop/Termexo/README.md',
      line: 12,
      column: 1,
    });
    expect(parseTerminalOscLink('file:///Users/dev/my%20notes/spec.ts#L9C4')).toEqual({
      kind: 'path',
      text: '/Users/dev/my notes/spec.ts',
      line: 9,
      column: 4,
    });
    expect(parseTerminalOscLink('file://attacker-host/share/payload.exe')).toBeNull();
  });

  it('rejects unsafe or malformed schemes', () => {
    expect(parseTerminalOscLink('javascript:alert(1)')).toBeNull();
    expect(parseTerminalOscLink('data:text/html,<h1>hi</h1>')).toBeNull();
    expect(parseTerminalOscLink('mailto:test@example.com')).toBeNull();
    expect(parseTerminalOscLink('not a url')).toBeNull();
  });
});
