import type { MailSessionReady } from '../core/models/remote-access.models';

/** A link never uses the workbench's localStorage token or its sign-in dialog. */
export interface MailLink {
  id: string;
  secret: string | null;
}

const ID = /^[\w-]{22}$/;
const SECRET = /^[\w-]{43}$/;
const key = (id: string) => 'termexo.mail.' + new URL(document.baseURI).pathname + ':' + id;

export function forgetMailLink(id: string): void {
  try {
    sessionStorage.removeItem(key(id));
  } catch {
    /* Storage may be disabled. */
  }
}

export function rememberMailLink(id: string, ready: MailSessionReady): void {
  if (!ID.test(id) || !SECRET.test(ready.resume)) return;
  try {
    sessionStorage.setItem(
      key(id),
      JSON.stringify({
        resume: ready.resume,
        until: Date.now() + ready.remainingMs,
      }),
    );
  } catch {
    /* The open socket and its in-memory reconnect credential still work. */
  }
}

/** Scrub before loading any workbench code. The original email secret is
 * single-use. Only a rotated, time-limited secret can survive a tab reload. */
export function readMailLink(url = new URL(location.href)): MailLink | null {
  const hash = new URLSearchParams(url.hash.slice(1));
  if (!hash.has('mail') && !hash.has('reply')) return null;
  const full = hash.get('mail');
  const [id, secret, ...extra] = (full ?? hash.get('reply') ?? '').split('.');
  const valid = ID.test(id);
  url.hash = valid ? 'reply=' + id : 'reply=expired';
  url.searchParams.delete('token');
  history.replaceState(null, '', url);
  if (!valid || url.protocol !== 'https:') return { id: '', secret: null };
  try {
    const stored = JSON.parse(sessionStorage.getItem(key(id)) ?? 'null');
    if (
      stored?.until > Date.now() &&
      typeof stored.resume === 'string' &&
      SECRET.test(stored.resume)
    ) {
      return { id, secret: stored.resume };
    }
    forgetMailLink(id);
  } catch {
    /* A first visit does not depend on storage. */
  }
  return { id, secret: full && !extra.length && SECRET.test(secret ?? '') ? secret : null };
}
