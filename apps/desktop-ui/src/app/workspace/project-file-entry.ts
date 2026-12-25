import type { ProjectEntry } from '../core/services/project-preview.service';

const types: Record<string, [string, string]> = {
  ts: ['file-code', 'blue'],
  tsx: ['file-code', 'blue'],
  js: ['file-code', 'gold'],
  jsx: ['file-code', 'gold'],
  vue: ['file-code', 'green'],
  py: ['file-code', 'blue'],
  php: ['file-code', 'violet'],
  phtml: ['file-code', 'violet'],
  go: ['file-code', 'blue'],
  rs: ['file-code', 'orange'],
  java: ['file-code', 'orange'],
  html: ['file-code', 'orange'],
  css: ['file-code', 'violet'],
  scss: ['file-code', 'violet'],
  json: ['file-json', 'gold'],
  yml: ['sliders', 'violet'],
  yaml: ['sliders', 'violet'],
  toml: ['sliders', 'violet'],
  md: ['file-text', 'blue'],
  sh: ['terminal', 'green'],
  ps1: ['terminal', 'blue'],
};

/** Keep the extension visible when long filenames are clipped in the narrow sidebar. */
export function fileRow(entry: ProjectEntry, root: string) {
  const dot = entry.name.lastIndexOf('.');
  const split = !entry.directory && dot > 0 && entry.name.length - dot <= 8;
  const suffix = split ? entry.name.slice(dot) : '';
  const ext = suffix.slice(1).toLowerCase();
  const [icon, tone] = entry.directory
    ? ['tree-folder', 'folder']
    : /^(png|svg|jpe?g|gif|webp|ico|avif)$/.test(ext)
      ? ['file-image', 'green']
      : Object.hasOwn(types, ext)
        ? types[ext]
        : ['file-text', 'plain'];
  const relative = entry.path.slice(root.length).replaceAll('\\', '/').replace(/^\//, '');
  return {
    ...entry,
    icon,
    tone,
    suffix,
    stem: split ? entry.name.slice(0, dot) : entry.name,
    parent: relative.slice(0, Math.max(0, relative.lastIndexOf('/'))) || '.',
  };
}
