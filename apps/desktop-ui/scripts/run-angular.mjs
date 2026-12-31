import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const projectNode = resolve(
  'node_modules',
  'node',
  'bin',
  process.platform === 'win32' ? 'node.exe' : 'node',
);
const angularCli = resolve('node_modules', '@angular', 'cli', 'bin', 'ng.js');
// Each Vitest worker loads Angular and jsdom. On a desktop running multiple
// terminals the CPU-based default can exhaust the system commit limit.
if (process.argv[2] === 'test') {
  process.env.VITEST_MAX_WORKERS ||= '2';
  process.env.NG_BUILD_MAX_WORKERS ||= '2';
}

const result = spawnSync(projectNode, [angularCli, ...process.argv.slice(2)], {
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Unable to start the project Node runtime: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
