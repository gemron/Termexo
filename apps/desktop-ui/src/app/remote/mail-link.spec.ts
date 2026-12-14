import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetMailLink, readMailLink, rememberMailLink } from './mail-link';

describe('email link handoff', () => {
  const id = 'a'.repeat(22);
  const secret = 'b'.repeat(43);
  const resume = 'c'.repeat(43);
  const base = 'https://relay.example.org/d/demo/';
  const tokenKey = 'termexo.remote.token';
  afterEach(() => {
    forgetMailLink(id);
    localStorage.removeItem(tokenKey);
    vi.restoreAllMocks();
  });
  it('scrubs the fragment and query, retains the relay base, and never overwrites regular access', () => {
    const clean = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    localStorage.setItem(tokenKey, 'original');
    expect(readMailLink(new URL(base + '#token=regular'))).toBeNull();
    expect(clean).not.toHaveBeenCalled();
    const value = readMailLink(new URL(base + '?token=discard#mail=' + id + '.' + secret));
    expect(value).toEqual({ id, secret });
    expect(String(clean.mock.calls[0][2])).toBe(base + '#reply=' + id);
    expect(Object.values(sessionStorage).some((v) => String(v).includes(secret))).toBe(false);
    rememberMailLink(id, {
      resume,
      remainingMs: 900000,
      terminal: 'A',
      workspace: 'B',
      agent: 'C',
    });
    expect(readMailLink(new URL(base + '#reply=' + id))).toEqual({ id, secret: resume });
    forgetMailLink(id);
    expect(readMailLink(new URL(base + '#reply=' + id))?.secret).toBeNull();
    expect(localStorage.getItem(tokenKey)).toBe('original');
  });
  it('rejects expired, malformed and insecure inputs', () => {
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    rememberMailLink(id, { resume, remainingMs: -1, terminal: '', workspace: '', agent: '' });
    for (const href of [
      base + '#reply=' + id,
      base + '#mail=bad',
      base + '#mail=' + id + '.' + secret + '.oops',
      'http://example.org/#mail=' + id + '.' + secret,
    ]) {
      expect(readMailLink(new URL(href))?.secret).toBeNull();
    }
  });
});
