import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [version, directory] = process.argv.slice(2);
assert.match(version ?? '', /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected a stable version.');
assert.ok(directory, 'Expected a release download directory.');
const releaseDirectory = resolve(directory);
const archiveName = `termexo-${version}.tgz`;
const archive = join(releaseDirectory, archiveName);

const checksums = await readFile(join(releaseDirectory, 'SHA256SUMS.txt'), 'utf8');
const sha256 = createHash('sha256');
const sha512 = createHash('sha512');
for await (const chunk of createReadStream(archive)) {
  sha256.update(chunk);
  sha512.update(chunk);
}
const entries = checksums.split(/\r?\n/).filter((line) => line.endsWith(`  ${archiveName}`));
assert.deepEqual(entries, [`${sha256.digest('hex')}  ${archiveName}`], 'Release checksum mismatch.');

const response = await fetch(`https://registry.npmjs.org/termexo/${version}`, {
  signal: AbortSignal.timeout(15000),
});
assert.ok(response.ok, `Cannot verify termexo@${version} on npmjs.org (HTTP ${response.status}).`);
const metadata = await response.json();
assert.equal(metadata.dist.integrity, `sha512-${sha512.digest('base64')}`, 'npm integrity mismatch.');

const staging = await mkdtemp(join(releaseDirectory, 'scoped-'));
execFileSync('tar', ['-xzf', archive, '-C', staging], { stdio: 'inherit' });
const manifestPath = join(staging, 'package', 'package.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
assert.equal(manifest.name, 'termexo');
assert.equal(manifest.version, version);
assert.equal(manifest.repository?.url, 'git+https://github.com/gemron/Termexo.git');

manifest.name = '@gemron/termexo';
manifest.publishConfig.registry = 'https://npm.pkg.github.com';
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(join(staging, 'package'));
