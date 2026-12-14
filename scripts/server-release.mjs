// Package only the standalone host and its public deployment files. The
// desktop/npm bundles and all user-supplied Agent packages stay separate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const serverTargets = {
  'x86_64-unknown-linux-musl': 'linux_x64_musl.tar.gz',
  'aarch64-unknown-linux-musl': 'linux_arm64_musl.tar.gz',
  'x86_64-pc-windows-msvc': 'windows_x64.zip',
  'x86_64-apple-darwin': 'macos_x64.tar.gz',
  'aarch64-apple-darwin': 'macos_arm64.tar.gz',
};

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function payload(target) {
  assert.ok(Object.hasOwn(serverTargets, target), 'Unknown standalone server target');
  const windows = target.includes('windows');
  const binary = 'artifacts/server/termexo-server' + (windows ? '.exe' : '');
  const files = [binary, 'LICENSE', 'docs/headless.md'];
  if (target.includes('linux')) {
    files.push('deploy/systemd/termexo-server.service', 'deploy/openwrt/termexo', 'deploy/openwrt/termexo.config');
  }
  return { binary, files, archive: 'Termexo-server_' + version + '_' + serverTargets[target] };
}

function pack(target, commit) {
  const { binary, files, archive } = payload(target);
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(run(resolve(binary), ['--version']), version);
  if (target.includes('linux')) {
    chmodSync('deploy/openwrt/termexo', 0o755);
    const elf = run('readelf', ['-h', binary]);
    assert.match(elf, target.startsWith('aarch64') ? /Machine:\s+AArch64/ : /Machine:.*X86-64/);
    assert.doesNotMatch(run('readelf', ['-l', binary]), /\bINTERP\b/, 'Expected a static Linux executable');
  } else if (target.includes('darwin')) {
    run('lipo', [binary, '-verify_arch', target.startsWith('aarch64') ? 'arm64' : 'x86_64']);
  } else {
    const pe = readFileSync(binary);
    assert.equal(pe.readUInt16LE(pe.readUInt32LE(0x3c) + 4), 0x8664, 'Expected a Windows x64 executable');
  }

  const output = 'artifacts/server-release';
  mkdirSync(output, { recursive: true });
  const path = join(output, archive);
  run('tar', [archive.endsWith('.zip') ? '-acf' : '-czf', path, ...files]);
  const entries = run('tar', ['-tf', path]).split(/\r?\n/);
  assert.deepEqual(entries.sort(), [...files].sort(), 'Unexpected files in server archive');
  const temp = mkdtempSync(join(tmpdir(), 'termexo-package-'));
  try {
    run('tar', ['-xf', path, '-C', temp]);
    for (const file of files) {
      assert.equal(sha256(readFileSync(join(temp, file))), sha256(readFileSync(file)), file);
    }
    execFileSync(process.execPath, ['--test', 'scripts/server-smoke.test.mjs'], {
      stdio: 'inherit', env: { ...process.env, TERMEXO_SERVER_BIN: join(temp, binary) },
    });
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
  const info = { version, commit, target, archive, sha256: sha256(readFileSync(path)) };
  writeFileSync(join(output, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
  console.log(archive, info.sha256);
}

function collect(commit) {
  for (const target of Object.keys(serverTargets)) {
    const { archive } = payload(target);
    const dir = join('downloaded', 'Termexo-server-' + target);
    const record = join(dir, 'build-info.json');
    const path = join(dir, archive);
    const info = JSON.parse(readFileSync(record, 'utf8'));
    assert.deepEqual(info, { version, commit, target, archive, sha256: sha256(readFileSync(path)) }, target);
    copyFileSync(path, join('release-assets', archive));
    copyFileSync(record, join('release-assets', 'build-info-server-' + target + '.json'));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const commit = process.env.GITHUB_SHA;
  assert.match(commit, /^[a-f0-9]{40}$/, 'Expected the source commit in GITHUB_SHA');
  if (process.argv[2] === 'pack') pack(process.env.TERMEXO_SERVER_TARGET, commit);
  else if (process.argv[2] === 'collect') collect(commit);
  else throw new Error('Usage: node scripts/server-release.mjs pack|collect');
}
