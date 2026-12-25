/** Preserve path:line syntax except for an explicit development host and port. */
export function previewWebAddress(input: string): string | null {
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(value)) {
    return 'http://' + value;
  }
  return null;
}

/** Never resolve a loopback link against the phone. Unsupported aliases should
 * show the host preview's address error instead of falling back to an iframe. */
export function isDevelopmentAddress(value: string): boolean {
  if (!value) return false;
  try {
    const host = new URL(value).hostname.replace(/\.$/, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      /^127\.\d+\.\d+\.\d+$/.test(host) ||
      ['[::1]', '[::]', '0.0.0.0'].includes(host) ||
      host.startsWith('[::ffff:7f')
    );
  } catch {
    return false;
  }
}
