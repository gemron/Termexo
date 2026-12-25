import { parseReleaseVersion } from './release-version.js';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { WINDOWS_PAYLOAD_FILES } from './windows-payload.js';

function windowsCacheRoot() {
  const localAppData = process.env.LOCALAPPDATA;
  const base = localAppData && isAbsolute(localAppData) ? localAppData : join(homedir(), 'AppData', 'Local');
  return join(base, 'Termexo', 'npm');
}

/** Copy the complete native payload before any process can lock files or directories in node_modules. */
export function prepareWindowsApplication({ executable, version, cacheRoot = windowsCacheRoot() }) {
  if (!parseReleaseVersion(version)) throw new Error('Invalid Termexo package version');
  const source = dirname(executable);
  const payload = WINDOWS_PAYLOAD_FILES.map((name) => {
    const bytes = readFileSync(join(source, name));
    if (bytes.subarray(0, 2).toString('ascii') !== 'MZ') {
      throw new Error(`Invalid Windows npm payload: ${name}`);
    }
    return { name, bytes };
  });
  const hash = createHash('sha256');
  for (const { name, bytes } of payload) {
    hash.update(name).update(createHash('sha256').update(bytes).digest());
  }
  const destination = join(cacheRoot, `${version}-win32-x64-${hash.digest('hex').slice(0, 16)}`);
  const complete = () => payload.every(({ name, bytes }) => {
    const file = statSync(join(destination, name), { throwIfNoEntry: false });
    return file?.isFile() && file.size === bytes.length;
  });
  if (complete()) return join(destination, 'termexo.exe');

  mkdirSync(cacheRoot, { recursive: true });
  const temporary = mkdtempSync(join(cacheRoot, '.stage-'));
  try {
    for (const { name, bytes } of payload) writeFileSync(join(temporary, name), bytes);
    try {
      renameSync(temporary, destination);
    } catch (error) {
      // Another launcher may have published the same payload while we were copying it.
      if (!complete()) throw error;
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  return join(destination, 'termexo.exe');
}
