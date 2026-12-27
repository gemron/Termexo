import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDocument, exportNote, normalizeAssetHref, renderMarkdown } from './export.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const notePath = path.join(root, 'notes', 'release-note.md');

test('1. exported HTML keeps long code blocks scrollable inside mobile viewports', () => {
  const markdown = fs.readFileSync(notePath, 'utf8');
  const html = buildDocument('QuickMark', markdown);
  assert.match(html, /pre\s*\{[^}]*max-width:\s*100%/);
  assert.match(html, /pre\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(html, /<pre><code class="lang-sh">/);
});

test('2. image paths with spaces are percent-encoded while keeping original filenames', () => {
  assert.equal(normalizeAssetHref('assets/sea view.svg'), 'assets/sea%20view.svg');
  assert.equal(normalizeAssetHref('./assets/sea view.svg'), 'assets/sea%20view.svg');
});

test('3. Windows backslash image paths are normalized to forward slashes before encoding', () => {
  assert.equal(normalizeAssetHref('assets\\sea view.svg'), 'assets/sea%20view.svg');
  const html = renderMarkdown('![Harbor](assets\\sea view.svg)');
  assert.match(html, /src="assets\/sea%20view\.svg"/);
  assert.doesNotMatch(html, /\\/);
});

test('4. exported bundle preserves original asset filename on disk for offline viewing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quickmark-'));
  try {
    const { outFile, html } = exportNote(notePath, tmp);
    assert.ok(fs.existsSync(outFile));
    assert.ok(fs.existsSync(path.join(tmp, 'assets', 'sea view.svg')));
    assert.match(html, /src="assets\/sea%20view\.svg"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. external URLs and data URIs are not rewritten as local relative paths', () => {
  assert.equal(
    normalizeAssetHref('https://example.com/img/a.png'),
    'https://example.com/img/a.png',
  );
  assert.equal(normalizeAssetHref('data:image/svg+xml,<svg/>'), 'data:image/svg+xml,<svg/>');
});

test('6. HTML special characters inside code blocks and alt text are safely escaped', () => {
  const html = renderMarkdown('![A <tag>](assets/sea view.svg)\n```html\n<script>alert(1)</script>\n```');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /alt="A &lt;tag&gt;"/);
});
