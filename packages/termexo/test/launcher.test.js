import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import test from 'node:test';
import {
  RELEASES_URL,
  executableCandidates,
  findExecutable,
  launchExecutable,
  openDownloadPage,
} from '../lib/launcher.js';

test('TERMEXO_PATH has priority over standard installation directories', () => {
  const candidates = executableCandidates(
    {
      TERMEXO_PATH: 'D:\\Apps\\Termexo\\termexo.exe',
      LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    },
    'C:\\npm\\termexo.exe',
  );

  assert.deepEqual(candidates, [
    'D:\\Apps\\Termexo\\termexo.exe',
    'C:\\npm\\termexo.exe',
    'C:\\Users\\test\\AppData\\Local\\Termexo\\termexo.exe',
    'C:\\Users\\test\\AppData\\Local\\Programs\\Termexo\\termexo.exe',
    'C:\\Program Files\\Termexo\\termexo.exe',
    'C:\\Program Files (x86)\\Termexo\\termexo.exe',
  ]);
});

test('duplicate executable candidates are removed', () => {
  const environment = {
    TERMEXO_PATH: 'C:\\Termexo\\termexo.exe',
    ProgramFiles: 'C:\\',
  };

  assert.deepEqual(
    executableCandidates(environment, 'C:\\Termexo\\termexo.exe'),
    ['C:\\Termexo\\termexo.exe'],
  );
});

test('findExecutable returns the first existing candidate', () => {
  const environment = {
    TERMEXO_PATH: 'D:\\Missing\\termexo.exe',
    LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
  };
  const expected =
    'C:\\Users\\test\\AppData\\Local\\Programs\\Termexo\\termexo.exe';

  assert.equal(
    findExecutable(
      environment,
      (candidate) => candidate === expected,
      'C:\\npm\\termexo.exe',
    ),
    expected,
  );
});

test('findExecutable returns undefined when Termexo is not installed', () => {
  assert.equal(
    findExecutable(
      { LOCALAPPDATA: 'C:\\Local' },
      () => false,
      'C:\\npm\\termexo.exe',
    ),
    undefined,
  );
});

test('findExecutable uses the bundled executable before installed copies', () => {
  const bundledExecutable = 'C:\\npm\\termexo.exe';
  assert.equal(
    findExecutable(
      {
        LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
      },
      () => true,
      bundledExecutable,
    ),
    bundledExecutable,
  );
});

test('launchExecutable starts a detached GUI process', () => {
  let invocation;
  let unrefCalled = false;
  const spawnProcess = (command, args, options) => {
    invocation = { command, args, options };
    return {
      unref() {
        unrefCalled = true;
      },
    };
  };
  launchExecutable('C:\\Termexo\\termexo.exe', { spawnProcess, platform: 'linux' });

  assert.deepEqual(invocation, {
    command: 'C:\\Termexo\\termexo.exe',
    args: [],
    options: {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  });
  assert.equal(unrefCalled, true);
});

test('Windows npm launch starts outside the package and forwards the package and Node paths', () => {
  let invocation;
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const cachedExecutable = 'C:\\Local\\Termexo\\npm\\payload\\termexo.exe';
  const npmSource = 'C:\\npm\\node_modules\\termexo\\vendor\\win32-x64\\termexo.exe';
  const spawnProcess = (command, args, options) => {
    invocation = { command, args, options };
    return { unref() {} };
  };
  launchExecutable(cachedExecutable, { spawnProcess, platform: 'win32', nodeExecutable: node, npmSource });
  assert.equal(invocation.command, cachedExecutable);
  assert.deepEqual(invocation.args, []);
  assert.equal(invocation.options.cwd, homedir());
  assert.equal(invocation.options.env.TERMEXO_NODE_PATH, node);
  assert.equal(invocation.options.env.TERMEXO_NPM_SOURCE, npmSource);
  const pathKey = Object.keys(process.env).find((name) => name.toLowerCase() === 'path');
  if (pathKey) assert.equal(invocation.options.env[pathKey], process.env[pathKey]);
  assert.equal(invocation.options.shell, undefined);
});

test('openDownloadPage opens the official latest release URL', () => {
  let invocation;
  openDownloadPage((command, args, options) => {
    invocation = { command, args, options };
    return { unref() {} };
  }, 'win32');

  assert.deepEqual(invocation, {
    command: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler', RELEASES_URL],
    options: {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  });
});

test('macOS launches the complete app through Launch Services, including paths with spaces', () => {
  let invocation;
  launchExecutable(
    '/Users/test/Library/Caches/Termexo/npm/app with spaces/Termexo.app',
    {
      spawnProcess: (command, args) => {
        invocation = { command, args };
        return { unref() {} };
      },
      platform: 'darwin',
    },
  );
  assert.deepEqual(invocation, {
    command: '/usr/bin/open',
    args: [
      '-a',
      '/Users/test/Library/Caches/Termexo/npm/app with spaces/Termexo.app',
    ],
  });
});

test('macOS opens downloads with its system URL handler', () => {
  let invocation;
  openDownloadPage((command, args) => {
    invocation = { command, args };
    return { unref() {} };
  }, 'darwin');
  assert.deepEqual(invocation, {
    command: '/usr/bin/open',
    args: [RELEASES_URL],
  });
});

test('Linux opens downloads through xdg-open instead of rundll32', () => {
  let invocation;
  openDownloadPage((command, args) => {
    invocation = { command, args };
    return { unref() {} };
  }, 'linux');
  assert.deepEqual(invocation, { command: 'xdg-open', args: [RELEASES_URL] });
});
