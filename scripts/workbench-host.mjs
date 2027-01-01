// This test uses the same disposable server fixture as the package smoke test.
// All clients use the UI's v2 session implementation and the host's own certificate.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withServerHome } from './server-test-host.mjs';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createRequire } from 'node:module';
const windows = process.platform === 'win32';
const ts = createRequire(join(process.cwd(), 'apps/desktop-ui/package.json'))('typescript');
const standard = readFileSync(
  'apps/desktop-ui/src/app/core/services/remote-session-crypto.ts',
  'utf8',
);
const { negotiateSession } = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      ts.transpile(standard, {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      }),
    ).toString('base64')
);

test('the workbench protects concurrent delivery, read-only PTYs and interrupted sessions', async (t) => {
  await withServerHome(async ({ root, withServer, run, cert }) => {
    const original = getCACertificates('default');
    const sockets = [];
    let control, viewer;
    try {
      await withServer(
        async (_, port) => {
          control = run('token');
          viewer = run('token', '--read-only');
          setDefaultCACertificates([cert().toString()]);
          const open = (name, credential = control) =>
            connect(port, name, credential, credential === viewer, sockets);
          await t.test('only one client can confirm a disconnected sender', () =>
            checkDeliveries(open, viewer),
          );
          await t.test(
            'personal memory protects external edits, isolation and directory changes',
            () => checkMemory(open, viewer, root),
          );
          await t.test('a live PTY resumes output and a replacement has a new identity', () =>
            checkPty(open, viewer, root),
          );
          // Do not close this socket before killing the *disposable* host. This
          // exercises startup recovery, distinct from disconnect recovery.
          const sender = await open('before-interruption');
          const claim = await sender.invoke('claim_todo_delivery', {
            delivery: {
              operationId: 'interrupted',
              taskId: 'crash-test',
              workspaceId: 'two',
              terminalId: 'shell',
              runtimeRevision: 1,
              contentHash: 'test-only',
              expectedRevision: 0,
            },
          });
          assert.equal(claim.kind, 'claimed');
        },
        { interrupt: true },
      );
      await withServer(async (_, port) => {
        const reader = await connect(port, 'after-restart', viewer, true, sockets);
        const entries = await reader.invoke('list_open_todo_deliveries');
        assert.deepEqual(
          entries.map((d) => [d.operationId, d.state]),
          [['interrupted', 'unconfirmed']],
        );
        assert.deepEqual(await reader.invoke('list_live_terminals'), []);
        reader.socket.close();
      });
    } finally {
      for (const socket of sockets) socket.close();
      setDefaultCACertificates(original);
    }
  });
});

async function connect(port, name, credential, readOnly, sockets) {
  const socket = new WebSocket('wss://127.0.0.1:' + port + '/ws');
  sockets.push(socket);
  const [challenge] = await once(socket, 'message', {
    signal: AbortSignal.timeout(4000),
  });
  const { session, nonceC, proof } = await negotiateSession(
    credential,
    JSON.parse(challenge.data).nonceS,
  );
  socket.send(
    JSON.stringify({
      type: 'auth',
      protocol: 2,
      clientId: name,
      nonceC,
      proof,
      terminalSubscriptions: true,
    }),
  );
  const [answer] = await once(socket, 'message', {
    signal: AbortSignal.timeout(4000),
  });
  const ready = JSON.parse(await session.open(JSON.parse(answer.data)));
  assert.equal(ready.type, 'ready');
  assert.equal(ready.readOnly ?? false, readOnly);
  let pending = new Map(),
    events = [],
    next = 1;
  socket.addEventListener('message', async ({ data: buf }) => {
    const frame = JSON.parse(await session.open(JSON.parse(buf.toString())));
    if (frame.type === 'event') events.push(frame.name);
    if (frame.type === 'result') pending.get(frame.id)?.(frame);
  });
  return {
    socket,
    events,
    async invoke(command, args = {}) {
      const id = next++;
      const payload = await session.seal(JSON.stringify({ type: 'invoke', id, command, args }));
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('timeout: ' + command)), 6000);
        pending.set(id, (r) => {
          pending.delete(id);
          clearTimeout(timeout);
          resolve(r);
        });
        socket.send(payload);
      });
      if (!result.ok) throw new Error(command + ' ' + JSON.stringify(result.error));
      return result.value;
    },
  };
}
async function checkMemory(open, viewer, root) {
  const owner = await open('memory-control');
  const read = await open('memory-read', viewer);
  const source = join(root, 'rules');
  const destination = join(root, 'moved');
  try {
    // Switch the disposable database to a private directory before reading or writing any file.
    const selected = await owner.invoke('set_personal_memory_dir', {
      targetDir: source,
      mode: 'switch',
    });
    assert.equal(selected.directory, source);
    const empty = await owner.invoke('read_personal_memory', {
      projectId: 'one',
    });
    assert.equal(empty.me.content, '');
    assert.equal(empty.project.content, '');
    assert.ok(!existsSync(source), 'reading memory created a directory');
    const args = {
      expectedDir: source,
      target: 'me',
      content: 'Use Unicode ☕',
      expectedHash: null,
    };
    await assert.rejects(() => read.invoke('save_personal_memory', args), /只读/);
    const saved = await owner.invoke('save_personal_memory', args);
    assert.equal(saved.kind, 'saved');
    const project = await owner.invoke('save_personal_memory', {
      ...args,
      target: { projectId: 'one' },
      content: 'Only for one',
    });
    assert.equal(project.kind, 'saved');
    const second = await owner.invoke('read_personal_memory', {
      projectId: 'two',
    });
    assert.equal(second.me.content, args.content);
    assert.equal(second.project.content, '');
    assert.ok(!JSON.stringify(second).includes('Only for one'));
    writeFileSync(join(source, 'ME.md'), '外部编辑 · 版本二');
    const conflict = await owner.invoke('save_personal_memory', {
      ...args,
      expectedHash: saved.document.sha256,
      content: 'My local draft',
    });
    assert.equal(conflict.kind, 'conflict');
    assert.equal(conflict.diskContent, '外部编辑 · 版本二');
    const move = { expectedDir: source, targetDir: destination, mode: 'move' };
    await assert.rejects(() => read.invoke('set_personal_memory_dir', move), /只读/);
    const moved = await owner.invoke('set_personal_memory_dir', move);
    assert.equal(moved.directory, destination);
    assert.equal(readFileSync(join(destination, 'ME.md'), 'utf8'), conflict.diskContent);
    assert.equal(readFileSync(join(destination, 'projects', 'one.md'), 'utf8'), 'Only for one');
    assert.ok(!existsSync(join(source, 'ME.md')));
    await assert.rejects(
      () =>
        owner.invoke('save_personal_memory', {
          ...args,
          expectedHash: conflict.diskHash,
        }),
      /memory[.]rootChanged/,
    );
    const after = await owner.invoke('read_personal_memory', {
      projectId: 'one',
    });
    assert.equal(after.me.content, conflict.diskContent);
    assert.equal(after.project.content, 'Only for one');
  } finally {
    owner.socket.close();
    read.socket.close();
  }
}

async function checkDeliveries(open, viewer) {
  const owner = await open('demo-owner'),
    other = await open('demo-observer'),
    read = await open('demo-viewer', viewer);
  const board = {
    version: 1,
    workspaceId: 'one',
    projects: [{ id: 'p', workspaceId: 'one', name: 'test', path: 'D:/test' }],
    tasks: [
      {
        id: 'demo-task',
        workspaceId: 'one',
        projectId: 'p',
        title: 'Verify',
        promptDeliveryState: 'sending',
        promptOperationId: 'demo-1',
      },
    ],
  };
  const payload = {
    delivery: {
      operationId: 'demo-1',
      taskId: 'demo-task',
      workspaceId: 'one',
      terminalId: 'demo-shell',
      runtimeRevision: 1,
      contentHash: 'synthetic',
      expectedRevision: 1,
    },
  };
  const save = await owner.invoke('save_todo_snapshot', {
    snapshot: board,
    expectedRevision: 0,
  });
  assert.equal(save.kind, 'saved');
  assert.equal((await owner.invoke('claim_todo_delivery', payload)).kind, 'claimed');
  assert.equal((await other.invoke('claim_todo_delivery', payload)).kind, 'duplicate');
  assert.equal(
    (
      await other.invoke('claim_todo_delivery', {
        delivery: { ...payload.delivery, operationId: 'demo-2' },
      })
    ).kind,
    'busy',
  );
  await assert.rejects(() => read.invoke('claim_todo_delivery', payload), /只读/);
  const manual = {
    boards: [
      {
        snapshot: {
          ...board,
          tasks: board.tasks.map((t) => ({
            ...t,
            promptDeliveryState: 'failed',
          })),
        },
        expectedRevision: 1,
      },
    ],
    confirmedOperationId: 'demo-1',
  };
  assert.equal((await other.invoke('save_todo_boards', manual)).kind, 'conflict');
  assert.equal((await read.invoke('list_open_todo_deliveries'))[0].state, 'claimed');
  owner.socket.close();
  for (let i = 0; i < 60 && !other.events.includes('todo-delivery-interrupted'); i++)
    await delay(20);
  assert.ok(other.events.includes('todo-delivery-interrupted'), 'missing interrupted event');
  assert.equal((await read.invoke('list_open_todo_deliveries'))[0].state, 'unconfirmed');
  const returned = await open('demo-owner');
  assert.equal(
    await returned.invoke('settle_todo_delivery', { operationId: 'demo-1', state: 'failed' }),
    false,
    'a late failure must not release an interrupted delivery',
  );
  assert.equal((await read.invoke('list_open_todo_deliveries'))[0].state, 'unconfirmed');
  const confirmed = await Promise.all([
    returned.invoke('save_todo_boards', manual),
    other.invoke('save_todo_boards', manual),
  ]);
  assert.deepEqual(confirmed.map((c) => c.kind).sort(), ['conflict', 'saved']);
  assert.deepEqual(await read.invoke('list_open_todo_deliveries'), []);
  const result = await other.invoke('list_todo_snapshots', {
    withRevision: true,
  });
  assert.equal(result[0].revision, 2);

  other.socket.close();
  read.socket.close();
  returned.socket.close();
}
async function checkPty(open, viewer, root) {
  const other = await open('demo-observer'),
    read = await open('demo-viewer', viewer),
    returned = await open('reconnecting-viewer');
  const terminalId = 'pty-qa',
    runtimeRevision = 4;
  const readScreen = (connection) =>
    connection.invoke('read_terminal_scrollback', {
      terminalId,
      request: { kind: 'screen', includeScrollback: false },
    });
  const close = () =>
    other.invoke('close_terminal', {
      terminalId,
      preserveRepositoryBaseline: false,
    });
  const create = () =>
    other.invoke('create_terminal', {
      request: {
        terminalId,
        runtimeRevision,
        agentType: 'shell',
        shell: windows ? 'cmd.exe' : '/bin/sh',
        workingDirectory: root,
        viewerId: 'demo-observer',
        cols: 86,
        rows: 28,
      },
    });
  await create();
  const line = 'echo PTY_QA_OUTPUT_531' + String.fromCharCode(13);
  const first = await readScreen(read);
  assert.ok(first.stream);
  const launching = (await other.invoke('list_live_terminals')).find(
    (t) => t.terminalId === terminalId,
  );
  assert.ok(launching.instanceId);
  assert.equal(launching.instanceId, first.instanceId);
  const subscriber = await readScreen(returned);
  assert.equal(subscriber.instanceId, launching.instanceId);
  await assert.rejects(
    () =>
      read.invoke('write_terminal', {
        terminalId,
        runtimeRevision,
        data: line,
      }),
    /只读/,
  );
  await assert.rejects(() =>
    other.invoke('write_terminal', {
      terminalId,
      runtimeRevision: 3,
      data: line,
    }),
  );
  returned.socket.close();
  await other.invoke('write_terminal', {
    terminalId,
    runtimeRevision,
    data: line,
  });
  let next;
  for (let i = 0; i < 50; i++) {
    next = await readScreen(read);
    if ((next.data.match(/PTY_QA_OUTPUT_531/g) ?? []).length >= 2) break;
    await delay(80);
  }
  assert.ok(next.data.includes('PTY_QA_OUTPUT_531'), 'live shell echo');
  assert.equal(launching.instanceId, next.instanceId);
  assert.deepEqual(next.grid, first.grid);
  const back = await open('reconnecting-viewer');
  const delta = await back.invoke('read_terminal_scrollback', {
    terminalId,
    request: {
      kind: 'resume',
      sequence: subscriber.sequence,
      stream: subscriber.stream,
    },
  });
  assert.ok(delta.delta, 'same launch must resume');
  assert.ok(delta.data.includes('PTY_QA_OUTPUT_531'));
  await close();
  await create();
  const replaced = (await back.invoke('list_live_terminals')).find(
    (t) => t.terminalId === terminalId,
  );
  assert.notEqual(replaced.instanceId, launching.instanceId);
  const fresh = await readScreen(back);
  assert.ok(!fresh.data.includes('PTY_QA_OUTPUT_531'));
  await close();

  other.socket.close();
  read.socket.close();
  back.socket.close();
}
