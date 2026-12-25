import { describe, expect, it, vi } from 'vitest';
import { isDevelopmentAddress, previewWebAddress } from '../core/models/preview-address';
import { developmentDocument, type PreviewResource } from './development-document';

const item = (mime: string, text: string): PreviewResource => ({ mime, base64: btoa(text) });
const signal = new AbortController().signal;
const local = 'http://localhost:5173/docs/start?view=first';

describe('development preview isolation', () => {
  it('recognizes local addresses before they can reach the viewer device', () => {
    for (const host of [
      'localhost',
      '0.0.0.0',
      '127.1',
      '[::1]',
      '[::ffff:127.0.0.1]',
      'dev.localhost',
      'localhost.',
    ]) {
      expect(isDevelopmentAddress('http://' + host + ':3000/')).toBe(true);
    }
    expect(isDevelopmentAddress('https://example.test/?localhost')).toBe(false);
    expect(isDevelopmentAddress('https://127.0.0.1.example.test/')).toBe(false);
  });

  it('allows bare development hosts without mistaking a file location for a web page', () => {
    for (const address of [
      'localhost:3000',
      '[::1]:3000/api',
      '0.0.0.0:4173?one',
      '127.0.0.1:5123#top',
    ]) {
      expect(previewWebAddress(address)).toBe('http://' + address);
    }
    for (const path of [
      'main.ts:42',
      'src/app.ts:10:1',
      'D:/file:3000',
      'localhost.ts:9000',
      './localhost:3000',
    ]) {
      expect(previewWebAddress(path)).toBeNull();
    }
  });

  it('never requests non-HTTP, external, low ports, or addresses with credentials', async () => {
    const read = vi.fn();
    for (const address of [
      'https://localhost:4430',
      'http://localhost/',
      'http://user@127.0.0.1:3000',
      'http://example.com:3000',
      'http://[::]:3000',
      'http://127.0.0.2:3000',
      'invalid',
    ]) {
      await expect(developmentDocument(address, signal, read)).rejects.toThrow(
        'preview.invalidAddress',
      );
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('resolves same-origin page assets, with CSS paths relative to the stylesheet', async () => {
    const read = vi.fn(async (port: number, path: string) => {
      expect(port).toBe(5173);
      if (path === '/docs/start?view=first')
        return item(
          'text/html',
          '<link rel="stylesheet" href="../app/style.css"><h1>Inbox</h1><img src="logo.png"><img src="logo.png">',
        );
      if (path === '/app/style.css') return item('text/css', '.a{background:url("check.png")}');
      return item('image/png', 'icon');
    });
    const doc = await developmentDocument(local, signal, read);
    expect(read.mock.calls.map(([, path]) => path).sort()).toEqual([
      '/app/check.png',
      '/app/style.css',
      '/docs/logo.png',
      '/docs/start?view=first',
    ]);
    expect(doc.html).toContain('<h1>Inbox</h1>');
    expect(doc.html.match(/data:image\/png;base64/g)).toHaveLength(3);
    expect(doc.partial).toBe(false);
  });

  it('omits active content, forms, refreshes and assets on a different port', async () => {
    const read = vi.fn(async () =>
      item(
        'text/html',
        '<base href="https://example.test"><meta http-equiv="refresh" content="0;URL=//example.test">' +
          '<script>alert(1)</script><iframe src="http://localhost:5173/"></iframe><a href="/private">ok</a><a href="#top">up</a>' +
          '<form action="/login"><input name="password"></form><img src="//localhost:3000/path" onerror="fetch(1)">' +
          '<img src="https://example.test/test.png"><object data="anything"></object>',
      ),
    );
    const doc = await developmentDocument(local, signal, read);
    expect(read).toHaveBeenCalledOnce();
    expect(doc.html).not.toMatch(
      /<script|<meta http-equiv="refresh"|<iframe|<base|<object|onerror|<form|href=|<img src=/,
    );
    expect(doc.html).toContain("default-src 'none'");
    expect(doc.html).toContain('<input disabled');
    expect(doc.partial).toBe(true);
  });

  it('keeps plain text inert, marks JS shells and refuses stale or revoked requests', async () => {
    const plain = await developmentDocument(local, signal, async () =>
      item('text/plain', '<script>x</script>'),
    );
    expect(plain.html).toContain('&lt;script&gt;');
    const app = await developmentDocument(local, signal, async () =>
      item(
        'text/html',
        '<title>Demo</title><style>html{color:red}</style><div id="app"></div><script src="/app.js"></script>',
      ),
    );
    expect(app.needsScript).toBe(true);
    const cancel = new AbortController();
    await expect(
      developmentDocument(local, cancel.signal, async () => {
        cancel.abort();
        return item('text/html', '<p>late result</p>');
      }),
    ).rejects.toBeTruthy();
    await expect(
      developmentDocument(local, signal, async (_, path) => {
        if (path.endsWith('asset')) throw new Error('preview.denied');
        return item('text/html', '<img src="asset">');
      }),
    ).rejects.toThrow('preview.denied');
  });
});
