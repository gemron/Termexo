// Run against the packaged binary with a private, disposable service home.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';
const bin = process.env.TERMEXO_SERVER_BIN || resolve('artifacts/server', windows ? 'termexo-server.exe' : 'termexo-server');

async function availablePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

function request(port, ca, path) {
  return new Promise((resolve, reject) => {
    const req = get({ host: '127.0.0.1', port, ca, path, agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('HTTPS timeout')));
    req.on('error', reject);
  });
}

test('packaged service serves the workbench over HTTPS and protects its credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'termexo-test-'));
  const args = (...values) => [...values, '--data-dir', root];
  const options = { windowsHide: true, encoding: 'utf8', timeout: 10000 };
  const run = (...values) => execFileSync(bin, args(...values), options).trim();
  const cert = () => readFileSync(join(root, 'remote', 'cert.pem'));
  let output = '';
  async function withServer(check) {
    const port = await availablePort();
    const child = spawn(bin, args('serve', '--port', String(port)), {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => { output += chunk; });
    }
    try {
      for (let i = 0; ; ++i) {
        assert.equal(child.exitCode, null, 'service exited during startup');
        try {
          const health = await request(port, cert(), '/api/health');
          assert.equal(health.status, 200);
          assert.equal(JSON.parse(health.body).version, run('--version'));
          break;
        } catch (error) {
          if (i >= 100 || !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
          await delay(100);
        }
      }
      await check((path) => request(port, cert(), path));
    } finally {
      child.kill();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
      try {
        const [code] = await closed;
        if (!windows) assert.equal(code, 0, 'SIGTERM should stop the service cleanly');
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  try {
    let control, viewer, certificate;
    await withServer(async (fetch) => {
      const page = await fetch('/');
      assert.equal(page.status, 200);
      assert.match(page.body, /termexo-remote/);
      assert.match(page.body, /headless/);
      const script = page.body.match(/src="(main-[^"]+\.js)"/)?.[1];
      assert.ok(script, 'missing workbench script');
      assert.equal((await fetch('/' + script)).status, 200);
      assert.equal((await fetch('/master.key')).status, 404);
      certificate = cert();
      control = run('token');
      viewer = run('token', '--read-only');
      assert.ok(control && viewer && control !== viewer);
      assert.ok(!page.body.includes(control) && !page.body.includes(viewer));
      assert.equal(spawnSync(bin, args('rotate-token'), options).status, 1);
    });
    await withServer(async () => {
      assert.ok(cert().equals(certificate));
      assert.ok(run('token') === control && run('token', '--read-only') === viewer);
    });
    assert.ok(!output.includes(control) && !output.includes(viewer));
    run('rotate-token');
    assert.ok(run('token') !== control && run('token', '--read-only') !== viewer);
    assert.equal(spawnSync(bin, args('serve', '--relay-only'), options).status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
