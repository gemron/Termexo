import { describe, expect, it } from 'vitest';
import { highlightCode } from './code-highlight';

describe('code highlighting', () => {
  it.each([
    ['main.ts', 'const value: number = 42;'],
    ['MAIN.PY', 'def greeting():\n\treturn "hello"\n'],
    ['main.rs', 'fn main() { let value = 42; }'],
    ['config.json', '{\n  "enabled": true\n}'],
    ['index.html', '<main class="content">text</main>'],
    ['D:/docs/index.html?ver=5', '<main class="content">text</main>'],
    ['D:/docs/index.html:5:3', '<p>Hello</p>'],
    ['setup.ps1', '$value = "hello"\nWrite-Output $value'],
    ['src/Order.PHP', '<?php\nfunction submit($id) { return $id; }'],
    ['config.toml', '[env]\nport = 8080'],
    ['.env.local', 'PORT=3000'],
    ['Dockerfile', 'FROM busybox:latest'],
    ['changes.diff', '+new line\n-old line'],
  ])('adds tokens without changing the text of %s', (path, content) => {
    const html = highlightCode(path, content);
    expect(html).toContain('class="hljs-');
    const element = document.createElement('pre');
    element.innerHTML = html;
    expect(element.textContent).toBe(content);
  });

  it('colors the start of a long generated report without truncating or interpreting its tail', () => {
    const report = '<main>report</main>\n' + 'x'.repeat(210_000) + '<script>no()</script>';
    const html = highlightCode('report.html', report);
    expect(html).toContain('hljs-name');
    expect(html).toContain('&lt;script&gt;');
    const element = document.createElement('pre');
    element.innerHTML = html;
    expect(element.textContent).toBe(report);
    expect(highlightCode('report.html', report + '\n<footer>End</footer>', 2)).toContain('hljs-name">footer');
  });

  it('escapes unknown text formats and falls back for very large files', () => {
    const raw = '<script>alert("x")</script> &  text\n\t';
    for (const [path, content] of [['file.txt', raw], ['large.ts', raw.repeat(10_000)]]) {
      const html = highlightCode(path, content);
      expect(html).not.toContain('<script>');
      const element = document.createElement('pre');
      element.innerHTML = html;
      expect(element.textContent).toBe(content);
    }
  });
});
