import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseReleaseVersion } from '../../../packages/termexo/lib/release-version.js';
import { resolve } from 'node:path';

const repositoryRoot = resolve('../..');
const projectNode = resolve(
  'node_modules',
  'node',
  'bin',
  process.platform === 'win32' ? 'node.exe' : 'node',
);
const tauriCli = resolve('node_modules', '@tauri-apps', 'cli', 'tauri.js');
const args = process.argv.slice(2);
if (process.platform === 'win32' && ['build', 'bundle'].includes(args[0])) {
  const { version } = JSON.parse(readFileSync(resolve(repositoryRoot, 'src-tauri/tauri.conf.json'), 'utf8'));
  const release = parseReleaseVersion(version);
  if (release?.beta) {
    // MSI ProductVersion is numeric. Keep the full SemVer in the app and artifact names.
    args.splice(1, 0, '--config', JSON.stringify({ bundle: { windows: { wix: { version: release.core } } } }));
  }
}
const result = spawnSync(projectNode, [tauriCli, ...args], {
  cwd: repositoryRoot,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Unable to start the Tauri CLI: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
