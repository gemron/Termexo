import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { WINDOWS_PAYLOAD_FILES } from '../lib/windows-payload.js';
import { prepareWindowsApplication } from '../lib/windows.js';

test('the Windows npm launcher copies the full payload outside the package and reuses it by content', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'termexo-windows-npm-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = join(root, 'node_modules', 'termexo');
  const vendor = join(packageRoot, 'vendor', 'win32-x64');
  mkdirSync(vendor, { recursive: true });
  const options = {
    executable: join(vendor, 'termexo.exe'),
    cacheRoot: join(root, 'appdata', 'Termexo', 'npm'),
    version: '0.20.1',
  };
  for (const name of WINDOWS_PAYLOAD_FILES) writeFileSync(join(vendor, name), `MZ${name}`);

  const first = prepareWindowsApplication(options);
  assert.equal(dirname(dirname(first)), options.cacheRoot);
  assert.notEqual(prepareWindowsApplication({ ...options, version: '0.20.1-beta.2' }), first);
  assert.equal(prepareWindowsApplication(options), first);
  assert.deepEqual(readdirSync(dirname(first)).sort(), [...WINDOWS_PAYLOAD_FILES].sort());

  writeFileSync(join(vendor, 'conpty.dll'), 'MZnew conpty.dll');
  const second = prepareWindowsApplication(options);
  assert.notEqual(second, first);
  renameSync(packageRoot, join(root, 'retired-package'));
  assert.equal(readFileSync(join(dirname(first), 'conpty.dll'), 'utf8'), 'MZconpty.dll');
  assert.equal(readFileSync(join(dirname(second), 'conpty.dll'), 'utf8'), 'MZnew conpty.dll');
});
