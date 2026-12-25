import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseVersion } from '../lib/release-version.js';
import { LINUX_TARGETS, linuxPayloadComplete } from '../lib/linux.js';

assert.equal(process.platform, 'linux', 'Stage Linux payloads on Linux.');
const arch = process.arch;
const target = LINUX_TARGETS[arch];
assert.ok(target, `Unsupported Linux build architecture: ${arch}`);
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const debName = `Termexo_${pkg.version}_${target.deb}.deb`;
const deb = resolve(
  repository,
  process.argv[2] ?? `src-tauri/target/release/bundle/deb/${debName}`,
);
const output = resolve(
  repository,
  process.env.TERMEXO_LINUX_ARTIFACT_DIR ?? 'validation-results/linux-npm/build',
);
const field = (name) =>
  execFileSync('dpkg-deb', ['--field', deb, name], { encoding: 'utf8' }).trim();
assert.equal(field('Version'), pkg.version, 'Debian package version mismatch');
assert.equal(field('Architecture'), target.deb, 'Debian package architecture mismatch');
const temporary = mkdtempSync(join(tmpdir(), 'termexo-linux-stage-'));
try {
  execFileSync('dpkg-deb', ['-x', deb, temporary]);
  assert(!existsSync(join(temporary, 'usr/lib/Termexo/one-ring')), 'Removed runtime remains in Debian staging');
  assert(
    linuxPayloadComplete(temporary),
    'The Debian package is missing the complete executable/runtime payload',
  );
  for (const name of ['usr/bin/termexo']) {
    const header = readFileSync(join(temporary, name)).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString(), '\x7fELF', `${name}: invalid ELF`);
    assert.equal(header[4], 2, `${name}: expected ELF64`);
    assert.equal(header[5], 1, `${name}: expected little endian`);
    assert.equal(header.readUInt16LE(18), target.elf, `${name}: expected ${target.rust}`);
  }
  mkdirSync(output, { recursive: true });
  const archiveName = `Termexo_${pkg.version}_linux_${arch}.tar.gz`;
  execFileSync('tar', ['-czf', join(output, archiveName), '-C', temporary, 'usr']);
  const release = parseReleaseVersion(pkg.version);
  assert.ok(release, 'Invalid package version');
  const destination = join(output, debName);
  if (release.beta) {
    // Debian orders "-beta.N" after the final release. Use "~" inside the package only.
    const debVersion = `${release.core}~beta.${release.beta}`;
    const root = join(temporary, 'debian');
    execFileSync('dpkg-deb', ['--raw-extract', deb, root]);
    const control = join(root, 'DEBIAN/control');
    writeFileSync(control, readFileSync(control, 'utf8').replace(/^Version: .*$/m, `Version: ${debVersion}`));
    execFileSync('dpkg-deb', ['--build', '--root-owner-group', root, destination]);
    assert.equal(execFileSync('dpkg-deb', ['--field', destination, 'Version'], { encoding: 'utf8' }).trim(), debVersion);
    execFileSync('dpkg', ['--compare-versions', debVersion, 'lt', release.core]);
  } else {
    copyFileSync(deb, destination);
  }
  const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const files = [debName, archiveName].map((name) => ({
    name,
    sha256: sha256(join(output, name)),
  }));
  writeFileSync(
    join(output, 'SHA256SUMS.txt'),
    files.map(({ name, sha256: hash }) => `${hash}  ${name}\n`).join(''),
  );
  const commit =
    process.env.GITHUB_SHA ??
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
  const dirty =
    !process.env.GITHUB_SHA &&
    Boolean(
      execFileSync('git', ['status', '--porcelain'], { cwd: repository, encoding: 'utf8' }).trim(),
    );
  writeFileSync(
    join(output, 'build-info.json'),
    `${JSON.stringify({ version: pkg.version, commit, dirty, target: target.rust, files }, null, 2)}\n`,
  );
  const vendor = fileURLToPath(new URL(`../vendor/linux-${arch}/Termexo.tar.gz`, import.meta.url));
  mkdirSync(dirname(vendor), { recursive: true });
  copyFileSync(join(output, archiveName), vendor);
  console.log(`Staged Linux ${arch} application and resources: ${output}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
