import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseReleaseVersion } from '../packages/termexo/lib/release-version.js';
import { checkDistTag, nextVersion, versionFiles } from './release.mjs';

test('normal releases advance beta, only explicit stable promotes it', () => {
  assert.equal(nextVersion('0.29.0'), '0.29.1-beta.1');
  assert.equal(nextVersion('0.29.0', '0.30.0'), '0.30.0-beta.1');
  assert.equal(nextVersion('0.30.0-beta.9'), '0.30.0-beta.10');
  assert.equal(nextVersion('0.30.0-beta.10', undefined, true), '0.30.0');
  assert.equal(nextVersion('0.30.0', undefined, true), '0.30.1');
  assert.equal(nextVersion('0.30.0-beta.2', '0.31.0'), '0.31.0-beta.1');
  for (const target of ['0.30.0', '0.29.9', '0.30.1-beta.1', '0.30.65536', '--stabel']) {
    assert.throws(() => nextVersion('0.30.0', target));
  }
});

test('channel retries accept identical versions and reject stale or mixed releases', () => {
  checkDistTag('1.0.0-beta.9', '1.0.0-beta.10');
  checkDistTag('1.0.0', '1.0.0');
  assert.throws(() => checkDistTag('1.0.0-beta.10', '1.0.0-beta.9'));
  assert.throws(() => checkDistTag('1.0.0', '0.99.0'));
  assert.throws(() => checkDistTag('1.0.0', '1.1.0-beta.1'));
});

test('only canonical release versions can be used in launch paths and dist-tags', () => {
  assert.equal(parseReleaseVersion('1.0.0').distTag, 'latest');
  assert.equal(parseReleaseVersion('1.0.0-beta.12').distTag, 'beta');
  for (const invalid of ['1.0', 'v1.0.0', '1.0.0-rc.1', '1.0.0-beta.0', '1.0.0-beta.01',
    '1.0.0-beta.1/..', '1.0.0-beta.4294967296', '1.0.0+dev', '1.0.0\n', null]) {
    assert.equal(parseReleaseVersion(invalid), null);
  }
});

test('prepare and validate two betas and a final release in an isolated checkout', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'termexo-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('release.mjs', import.meta.url));
  const output = join(cwd, 'outputs');
  const run = (args, tag = '') => execFileSync(process.execPath, [script, ...args], {
    cwd, stdio: 'pipe', encoding: 'utf8',
    env: { ...process.env, GITHUB_REF: tag, GITHUB_OUTPUT: output },
  });
  for (const path of versionFiles) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), readFileSync(new URL('../' + path, import.meta.url)));
  }
  mkdirSync(join(cwd, 'docs/releases'), { recursive: true });
  const pkg = () => JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const before = pkg();
  const base = nextVersion(before.version).split('-')[0];
  const first = nextVersion(before.version);
  assert.ok(run(['prepare', '--dry-run']).includes(first));
  assert.deepEqual(pkg(), before);
  for (const version of [first, nextVersion(first), base]) {
    const stable = version === base;
    run(stable ? ['prepare', '--stable'] : ['prepare']);
    assert.equal(pkg().version, version);
    assert.equal(pkg().stableVersion, stable ? undefined : before.stableVersion ?? before.version);
    const tag = 'refs/tags/v' + version;
    assert.throws(() => run(['validate'], tag));
    writeFileSync(join(cwd, 'docs/releases/v' + version + '.md'), 'Release notes');
    assert.throws(() => run(['validate'], 'refs/heads/main'));
    writeFileSync(output, '');
    run(['validate'], tag);
    assert.equal(readFileSync(output, 'utf8'),
      `version=${version}\nchannel=${stable ? 'stable' : 'beta'}\ndist_tag=${stable ? 'latest' : 'beta'}\n`);
  }
  // A missing --stable flag can never publish an already prepared stable package.
  assert.throws(() => run(['publish', '--dry-run']));
});
