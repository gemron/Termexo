#!/usr/bin/env node
/**
 * QuickMark — minimal zero-dependency offline Markdown-to-HTML exporter.
 *
 * Demonstrates fixing GitHub Issue #42:
 *   1. Long code blocks must scroll inside <pre> instead of overflowing mobile viewports.
 *   2. Follow-up comment #1842: local image paths with spaces and Windows backslashes
 *      must resolve cleanly in exported HTML while keeping original filenames intact.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Normalizes a local relative asset path for HTML src attributes while preserving
 * the original on-disk filename (no file renaming).
 */
export function normalizeAssetHref(rawPath, options = {}) {
  const trimmed = String(rawPath).trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:')) {
    return trimmed;
  }
  if (options.simulateWinBug) {
    // Reproduces the pre-fix bug on Windows: raw backslashes and unencoded spaces.
    return trimmed;
  }
  const normalized = trimmed.replaceAll('\\', '/').replace(/^\.\//, '');
  return normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function renderMarkdown(markdown, options = {}) {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let inCode = false;
  let codeLang = '';
  let codeLines = [];

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (!inCode) {
        inCode = true;
        codeLang = line.slice(3).trim();
        codeLines = [];
      } else {
        const cls = codeLang ? ` class="lang-${escapeHtml(codeLang)}"` : '';
        html.push(`<pre><code${cls}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
        codeLang = '';
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${escapeHtml(heading[2])}</h${level}>`);
      continue;
    }
    const image = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (image) {
      const alt = escapeHtml(image[1]);
      const src = escapeHtml(normalizeAssetHref(image[2], options));
      html.push(
        `<figure><img src="${src}" alt="${alt}" loading="lazy"><figcaption>${alt}</figcaption></figure>`,
      );
      continue;
    }
    if (line.trim()) {
      const inline = escapeHtml(line).replace(/`([^`]+)`/g, '<code>$1</code>');
      html.push(`<p>${inline}</p>`);
    }
  }
  return html.join('\n');
}

export function buildDocument(title, markdown, options = {}) {
  const responsiveCss = options.simulateOverflowBug
    ? 'pre { background: #0f172a; color: #e2e8f0; padding: 14px; border-radius: 10px; }'
    : 'pre { background: #0f172a; color: #e2e8f0; padding: 14px; border-radius: 10px; max-width: 100%; overflow-x: auto; box-sizing: border-box; }';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0 auto; max-width: 720px; padding: 20px 16px; line-height: 1.65; overflow-x: clip; }
    ${responsiveCss}
    pre code { white-space: pre; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
    figure { margin: 18px 0; }
    img { max-width: 100%; height: auto; border-radius: 12px; display: block; border: 1px solid #cbd5e1; }
    figcaption { font-size: 13px; color: #64748b; margin-top: 6px; }
  </style>
</head>
<body>
${renderMarkdown(markdown, options)}
</body>
</html>
`;
}

export function exportNote(inputFile = path.join(root, 'notes', 'release-note.md'), outDir = path.join(root, 'dist'), options = {}) {
  const markdown = fs.readFileSync(inputFile, 'utf8');
  const html = buildDocument('QuickMark · Release Note', markdown, options);
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'release-note.html');
  fs.writeFileSync(outFile, html, 'utf8');

  // Copy referenced local assets preserving original filenames (including spaces).
  const assetDir = path.join(root, 'assets');
  if (fs.existsSync(assetDir)) {
    const destAssets = path.join(outDir, 'assets');
    fs.mkdirSync(destAssets, { recursive: true });
    for (const file of fs.readdirSync(assetDir)) {
      fs.copyFileSync(path.join(assetDir, file), path.join(destAssets, file));
    }
  }
  return { outFile, html };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const simulateWinBug = process.argv.includes('--simulate-win-bug');
  const simulateOverflowBug = process.argv.includes('--simulate-overflow-bug');
  const { outFile } = exportNote(undefined, undefined, { simulateWinBug, simulateOverflowBug });
  console.log(`QuickMark exported: ${outFile}`);
}
