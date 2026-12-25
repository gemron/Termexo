// Only canonical release versions are safe in cache paths and release URLs.
export function parseReleaseVersion(version) {
  if (typeof version !== 'string') return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/.exec(version);
  if (!match || match.slice(1).some((n) => Number(n) > 0xffffffff)) return null;
  const [, major, minor, patch, beta] = match;
  return {
    core: [major, minor, patch].join('.'),
    beta: Number(beta ?? 0),
    channel: beta ? 'beta' : 'stable',
    distTag: beta ? 'beta' : 'latest',
  };
}
