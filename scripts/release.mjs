import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseVersion } from '../packages/termexo/lib/release-version.js';

const manifests = ['package.json', 'apps/desktop-ui/package.json', 'packages/termexo/package.json', 'src-tauri/tauri.conf.json'];
const locks = ['apps/desktop-ui/package-lock.json', 'packages/termexo/package-lock.json'];
const cargo = {
  'src-tauri/Cargo.toml': /(\[package\][\s\S]*?^version = ")([^"]+)"/m,
  'src-tauri/Cargo.lock': /(\[\[package\]\]\r?\nname = "termexo"\r?\nversion = ")([^"]+)"/,
};
export const versionFiles = [...manifests, ...locks, ...Object.keys(cargo)];

function release(version) {
  const parsed = parseReleaseVersion(version);
  assert.ok(parsed, 'Expected X.Y.Z or X.Y.Z-beta.N');
  const [major, minor, patch] = parsed.core.split('.').map(Number);
  assert.ok(major <= 255 && minor <= 255 && patch <= 65535, 'Version exceeds Windows Installer limits');
  return { ...parsed, major, minor, patch };
}

// A slower build or a retry must not move a channel back to an older package.
export function checkDistTag(current, candidate) {
  const old = release(current);
  const next = release(candidate);
  assert.equal(next.distTag, old.distTag, 'The published package belongs to a different channel');
  const change = next.major - old.major || next.minor - old.minor || next.patch - old.patch || next.beta - old.beta;
  assert.ok(change >= 0, `Refusing to move ${old.distTag} from ${current} back to ${candidate}`);
}

export function nextVersion(current, target, stable = false) {
  const old = release(current);
  const core = target ?? (old.beta ? old.core : `${old.major}.${old.minor}.${old.patch + 1}`);
  const next = release(core);
  assert.ok(!next.beta, 'Specify a base version without a suffix');
  const increment = next.major - old.major || next.minor - old.minor || next.patch - old.patch;
  assert.ok(increment > 0 || (increment === 0 && old.beta), 'Version must increase');
  const version = stable ? core : `${core}-beta.${increment ? 1 : old.beta + 1}`;
  release(version);
  return version;
}

function validate(files, version) {
  release(version);
  for (const path of [...manifests, ...locks]) {
    const pkg = JSON.parse(files[path]);
    assert.equal(pkg.version, version, path);
    if (locks.includes(path)) assert.equal(pkg.packages[''].version, version, path);
  }
  for (const [path, pattern] of Object.entries(cargo)) {
    assert.equal(files[path].match(pattern)?.[2], version, path);
  }
}

export function prepare(files, target, stable) {
  const pkg = JSON.parse(files['package.json']);
  validate(files, pkg.version);
  const version = nextVersion(pkg.version, target, stable);
  const updated = { ...files };
  for (const path of [...manifests, ...locks]) {
    let remaining = locks.includes(path) ? 2 : 1;
    updated[path] = files[path].replace(/("version":\s*")([^"]+)"/g, (entry, prefix, old) =>
      remaining-- > 0 && old === pkg.version ? prefix + version + '"' : entry);
  }
  // Keep the website download checks pinned to the last public stable build.
  if (!stable && !release(pkg.version).beta) {
    updated['package.json'] = updated['package.json'].replace(/("version": "[^"]+",)(\r?\n)/,
      `$1$2  "stableVersion": "${pkg.version}",$2`);
  } else if (stable) {
    updated['package.json'] = updated['package.json'].replace(/^  "stableVersion": "[^"]+",\r?\n/m, '');
  }
  for (const [path, pattern] of Object.entries(cargo)) {
    updated[path] = files[path].replace(pattern, (_, prefix) => prefix + version + '"');
  }
  validate(updated, version);
  return { updated, version };
}

function main([command, ...args]) {
  const files = Object.fromEntries(versionFiles.map(path => [path, readFileSync(path, 'utf8')]));
  const { version } = JSON.parse(files['package.json']);
  const { channel, distTag } = release(version);
  const stable = args.includes('--stable');
  const dry = args.includes('--dry-run');
  const targets = args.filter(arg => !['--stable', '--dry-run'].includes(arg));
  if (command === 'prepare') {
    assert.ok(targets.length <= 1, 'Expected at most one target version');
    const next = prepare(files, targets[0], stable);
    if (!dry) for (const path of versionFiles) writeFileSync(path, next.updated[path]);
    console.log(`${dry ? 'Dry run' : 'Prepared'}: v${next.version} (npm ${release(next.version).distTag})`);
    console.log(`Release notes: docs/releases/v${next.version}.md`);
    return;
  }
  validate(files, version);
  if (command === 'validate') {
    assert.equal(process.env.GITHUB_REF, `refs/tags/v${version}`, 'Expected the matching release tag');
    assert.ok(readFileSync(`docs/releases/v${version}.md`, 'utf8').trim(), 'Release notes are required');
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nchannel=${channel}\ndist_tag=${distTag}\n`);
    return;
  }
  assert.ok(command === 'publish' && !targets.length && process.env.npm_execpath, 'Use npm run npm:publish');
  assert.equal(channel, stable ? 'stable' : 'beta', 'Prepare a beta version first or explicitly select --stable');
  execFileSync(process.execPath, [process.env.npm_execpath, 'publish', './packages/termexo',
    '--access', 'public', '--tag', distTag, ...(dry ? ['--dry-run'] : [])], { stdio: 'inherit' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
