import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import ini from 'highlight.js/lib/languages/ini';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

for (const [name, grammar] of Object.entries({
  bash, c, cpp, csharp, css, go, java, javascript, json, markdown,
  powershell, python, rust, sql, typescript, xml, yaml, php, ini, diff, dockerfile,
})) hljs.registerLanguage(name, grammar);

const LANGUAGES: Readonly<Record<string, string>> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  json: 'json', jsonc: 'json', css: 'css', scss: 'css', less: 'css',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml',
  py: 'python', pyw: 'python', rs: 'rust', go: 'go', java: 'java', cs: 'csharp',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell',
  sql: 'sql', yaml: 'yaml', yml: 'yaml', md: 'markdown', markdown: 'markdown',
  php: 'php', php8: 'php', phtml: 'php', inc: 'php',
  ini: 'ini', toml: 'ini', env: 'ini', properties: 'ini',
  patch: 'diff', diff: 'diff', dockerfile: 'dockerfile',
};

export function codeLanguage(path: string): string | undefined {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (name.startsWith('.env.')) return 'ini';
  if (name.startsWith('dockerfile.')) return 'dockerfile';
  const extension = name.replace(/[?#].*$/, '').replace(/:\d+(?::\d+)?$/, '').split('.').at(-1) ?? '';
  return Object.hasOwn(LANGUAGES, extension) ? LANGUAGES[extension] : undefined;
}

function escapeCode(content: string): string {
  return content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Adds token spans only. Source whitespace and line endings are never reformatted. */
export function highlightCode(path: string, content: string, firstRow = 0): string {
  const language = codeLanguage(path);
  if (!language) return escapeCode(content);
  // Large generated reports still need color. Bound grammar work on long files
  // and never cut a token or a surrogate pair in the middle of a source line.
  const limit = 200_000;
  let start = 0;
  if (content.length > limit && firstRow > 0) {
    let at = 0;
    for (let i = 0; i < firstRow; i++) {
      const next = content.indexOf('\n', at);
      if (next < 0) break;
      at = next + 1;
    }
    // Include preceding markup so embedded style/script scopes can be recognized.
    if (at > limit / 2) start = content.indexOf('\n', at - limit / 4) + 1;
  }
  const end = content.length <= start + limit ? content.length : content.lastIndexOf('\n', start + limit) + 1;
  const tokens = end > start ? hljs.highlight(content.slice(start, end), { language, ignoreIllegals: true }).value : '';
  return escapeCode(content.slice(0, start)) + tokens + escapeCode(content.slice(Math.max(start, end)));
}
