import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { withServerHome } from './server-test-host.mjs';

test('packaged service serves the workbench over HTTPS and protects its credentials', async () => {
  await withServerHome(async ({args, options, run, cert, withServer, bin, output}) => {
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
    assert.ok(!output().includes(control) && !output().includes(viewer));
    run('rotate-token');
    assert.ok(run('token') !== control && run('token', '--read-only') !== viewer);
    assert.equal(spawnSync(bin, args('serve', '--relay-only'), options).status, 1);
  });
});
