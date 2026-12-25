import { invoke } from '../core/services/backend-bridge';

export interface PreviewResource {
  mime: string;
  base64: string;
}
export interface PreviewDocument {
  html: string;
  partial: boolean;
  needsScript: boolean;
}
type ReadResource = (port: number, path: string, signal: AbortSignal) => Promise<PreviewResource>;
const readResource: ReadResource = (port, path, signal) =>
  invoke<PreviewResource>('read_development_preview', { port, path }, signal);

const ALLOWED = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup data dd del details ' +
    'dfn div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label ' +
    'legend li link main mark menu meter nav ol optgroup option output p picture pre progress q rp rt ruby s samp ' +
    'section select small span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr'
  ).split(' '),
);
const ATTRIBUTES = new Set(
  (
    'alt aria-label checked class colspan dir disabled height hidden id lang max min multiple ' +
    'open placeholder readonly role rowspan selected size span start style title type value width'
  ).split(' '),
);
const MAX_ASSETS = 32;
const MAX_ENCODED_SIZE = 8_000_000;
const decoder = new TextDecoder();
const decode = (resource: PreviewResource) =>
  decoder.decode(Uint8Array.from(atob(resource.base64), (c) => c.charCodeAt(0)));
const dataUrl = (asset: PreviewResource) => 'data:' + asset.mime + ';base64,' + asset.base64;
const policy =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
const wrap = (body: string) =>
  '<!DOCTYPE html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="' +
  policy +
  '">' +
  '<meta name="referrer" content="no-referrer"></head><body>' +
  body +
  '</body></html>';

/** The returned document is only for a sandboxed, opaque-origin iframe. The inert
 * template is never attached to the application. Every network read is checked
 * again by the host, even when the page contains same-origin styles or images. */
export async function developmentDocument(
  value: string,
  signal: AbortSignal,
  read: ReadResource = readResource,
): Promise<PreviewDocument> {
  signal.throwIfAborted();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('preview.invalidAddress');
  }
  const port = Number(url.port);
  if (
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    port < 1024
  )
    throw new Error('preview.invalidAddress');
  const root = await read(port, url.pathname + url.search, signal);
  signal.throwIfAborted();
  const template = document.createElement('template');
  let partial = false;
  let budget = MAX_ENCODED_SIZE - root.base64.length;
  const requests = new Map<string, Promise<PreviewResource | null>>();
  const fetch = async (path: string): Promise<PreviewResource | null> => {
    signal.throwIfAborted();
    const cached = requests.get(path);
    if (cached) return cached;
    if (requests.size >= MAX_ASSETS || budget <= 0) return null;
    const pending = read(port, path, signal).catch((error) => {
      if (String(error).includes('preview.denied') || signal.aborted) throw error;
      return null;
    });
    requests.set(path, pending);
    return pending;
  };
  const asset = async (src: string, base: URL, kind: 'style' | 'image' | 'media') => {
    if (!src || src.startsWith('#')) return null;
    let location: URL;
    try {
      location = new URL(src, base);
    } catch {
      return null;
    }
    if (location.origin !== url.origin || location.username || location.password) return null;
    const resource = await fetch(location.pathname + location.search);
    if (
      !resource ||
      (kind === 'style'
        ? resource.mime !== 'text/css'
        : !resource.mime.startsWith('image/') &&
          !(kind === 'media' && resource.mime.startsWith('font/')))
    )
      return null;
    // Count each embedding, including repeated references to one cached resource.
    if (budget < resource.base64.length) return null;
    budget -= resource.base64.length;
    return { resource, location };
  };
  const css = async (source: string, base: URL) => {
    const urls = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;
    const parts: string[] = [];
    let offset = 0;
    for (const match of source.matchAll(urls)) {
      const src = match[1] ?? match[2] ?? match[3];
      if (src.startsWith('data:') || src.startsWith('#')) continue;
      const item = await asset(src, base, 'media');
      partial ||= !item;
      parts.push(
        source.slice(offset, match.index),
        item ? 'url("' + dataUrl(item.resource) + '")' : 'none',
      );
      offset = match.index! + match[0].length;
    }
    return (parts.join('') + source.slice(offset)).replace(/</g, '\\3c ');
  };
  if (root.mime.startsWith('image/')) {
    const image = document.createElement('img');
    image.src = dataUrl(root);
    image.style.maxWidth = '100%';
    return { html: wrap(image.outerHTML), partial, needsScript: false };
  }
  if (root.mime !== 'text/html') {
    if (!['text/plain', 'text/css', 'application/json'].includes(root.mime))
      throw new Error('preview.unsupported');
    const pre = document.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
    pre.textContent = decode(root);
    return { html: wrap(pre.outerHTML), partial, needsScript: false };
  }
  template.innerHTML = decode(root);
  const nodes = Array.from(template.content.querySelectorAll('*'));
  if (nodes.length > 20000) throw new Error('preview.large');
  const scripts = !!template.content.querySelector('script');
  const jobs: (() => Promise<void>)[] = [];
  for (const el of nodes) {
    if (el.getRootNode() !== template.content) continue;
    const tag = el.localName;
    if (tag === 'form') {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !ALLOWED.has(tag)) {
      el.remove();
      continue;
    }
    const src = el.getAttribute('src') ?? '';
    const href = el.getAttribute('href') ?? '';
    const stylesheet = el.getAttribute('rel')?.toLowerCase() === 'stylesheet';
    for (const attr of Array.from(el.attributes)) {
      if (!ATTRIBUTES.has(attr.name)) el.removeAttribute(attr.name);
    }
    const inline = el.getAttribute('style');
    if (inline && /url\(/i.test(inline))
      jobs.push(async () => el.setAttribute('style', await css(inline, url)));
    if (tag === 'link') {
      if (!stylesheet) {
        el.remove();
        continue;
      }
      jobs.push(async () => {
        const file = await asset(href, url, 'style');
        if (!file) {
          partial = true;
          el.remove();
          return;
        }
        const style = document.createElement('style');
        style.textContent = await css(decode(file.resource), file.location);
        el.replaceWith(style);
      });
    } else if (tag === 'style') {
      jobs.push(async () => {
        el.textContent = await css(el.textContent ?? '', url);
      });
    } else if (tag === 'img' && src) {
      if (/^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(src)) el.setAttribute('src', src);
      else
        jobs.push(async () => {
          const item = await asset(src, url, 'image');
          if (item) el.setAttribute('src', dataUrl(item.resource));
          else partial = true;
        });
    } else if (['input', 'textarea', 'button', 'select'].includes(tag))
      el.setAttribute('disabled', '');
  }
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (cursor < jobs.length) {
        signal.throwIfAborted();
        await jobs[cursor++]();
      }
    }),
  );
  signal.throwIfAborted();
  // Keep styles out of the empty-state test.
  const html = wrap(template.innerHTML);
  if (html.length > MAX_ENCODED_SIZE + 1_500_000) throw new Error('preview.large');
  for (const node of template.content.querySelectorAll('style')) node.remove();
  const needsScript =
    scripts && !template.content.textContent?.trim() && !template.content.querySelector('img[src]');
  return { html, partial, needsScript };
}
