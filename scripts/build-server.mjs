// Build separately from the Tauri target so the desktop executable stays intact.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const suffix = process.platform === 'win32' ? '.exe' : '';
const target = resolve('src-tauri/target/server');
const triple = process.env.TERMEXO_SERVER_TARGET;
const targetArgs = triple ? ['--target', triple] : [];
const output = resolve('artifacts/server');
const executable = resolve(output, 'termexo-server' + suffix);
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(process.execPath, [process.env.npm_execpath, 'run', 'build']);
run('cargo', [
  'build', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--release',
  '--no-default-features', '--bin', 'termexo', '--target-dir', target, ...targetArgs,
]);
mkdirSync(output, { recursive: true });
copyFileSync(resolve(target, triple || '', 'release', 'termexo' + suffix), executable);
run(executable, ['--version']);
console.log(executable);
