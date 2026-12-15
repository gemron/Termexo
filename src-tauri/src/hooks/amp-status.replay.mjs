// Run with node --test src-tauri/src/hooks/amp-status.replay.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const source = readFileSync(new URL('./amp-status.js', import.meta.url));
const { default: install } = await import('data:text/javascript;base64,' + source.toString('base64'));

function observable(current) {
  const listeners = new Set();
  return {
    current,
    subscribe(listener) {
      listeners.add(listener);
      listener(this.current);
      return { unsubscribe: () => listeners.delete(listener) };
    },
    set(value) {
      this.current = value;
      for (const listener of listeners) listener(value);
    },
  };
}

test('Amp reports only the foreground thread and stores metadata without prompt or tool content', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'termexo-amp-test-'));
  const eventFile = join(directory, 'events.jsonl');
  const variables = {
    TERMEXO_AMP_TERMINAL_ID: 'terminal-1',
    TERMEXO_AMP_EVENT_FILE: eventFile,
    TERMEXO_AMP_SESSION_DIR: directory,
    TERMEXO_AMP_WORKING_DIRECTORY: join(directory, 'project with spaces'),
    TERMEXO_AMP_RUNTIME_REVISION: '3',
  };
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(variables)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(directory, { recursive: true, force: true });
  });
  delete process.env.TERMEXO_AMP_TERMINAL_ID;
  install({}); // A normal Amp session must not register any hooks.
  Object.assign(process.env, variables);
  const thread = { id: 'T-first' };
  const second = { id: 'T-second' };
  const activeThread = observable(thread);
  const handles = new Map([thread, second].map(({ id }) => [
    id, { title: observable(null), state: observable('idle') },
  ]));
  const handlers = {};
  let dispose;
  install({
    activeThread,
    threads: handles,
    onDispose: (fn) => { dispose = fn; },
    on: (event, fn) => { handlers[event] = fn; },
    logger: { log: (message) => assert.fail(message) },
  });
  const first = handles.get(thread.id);
  handlers['session.start']({ thread });
  first.title.set('Fix navigation');
  handlers['agent.start']({ thread, message: 'secret prompt' });
  first.state.set('awaiting-approval');
  handlers['tool.result']({ thread, status: 'done', tool: 'Read', input: 'secret input' });
  handlers['agent.end']({ thread: second, status: 'done', messages: [] });
  handlers['agent.end']({
    thread, status: 'done', messages: [
      { role: 'user', content: 'secret prompt' },
      { role: 'assistant', content: 'secret response', usage: { model: 'vendor/model' } },
    ],
  });
  activeThread.set(second);
  first.state.set('running');
  first.title.set('stale title');
  handlers['agent.end']({ thread: second, status: 'cancelled', messages: [] });
  handlers['agent.end']({ thread: second, status: 'error', messages: [] });
  activeThread.set({ id: 'T-../invalid' });
  dispose();
  activeThread.set(thread);

  const read = (name) => readFileSync(join(directory, name), 'utf8');
  const events = read('events.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.every((event) => event.agentType === 'amp' && event.terminalId === 'terminal-1'));
  assert.equal(new Set(events.map((event) => event.eventKey)).size, events.length);
  assert.ok(events.every((event) => event.payload.detail.runtime_revision === 3));
  assert.deepEqual(events.map(({ payload }) => [payload.native_session_id, payload.event_type]), [
    ['T-first', 'session.ready'], ['T-first', 'agent.thinking'],
    ['T-first', 'approval.required'], ['T-first', 'tool.completed'], ['T-first', 'task.completed'],
    ['T-second', 'session.ready'], ['T-second', 'agent.interrupted'], ['T-second', 'agent.failed'],
  ]);
  const saved = JSON.parse(read('T-first.json'));
  assert.equal(saved.cwd, variables.TERMEXO_AMP_WORKING_DIRECTORY);
  assert.equal(saved.title, 'Fix navigation');
  assert.equal(saved.messageCount, 2);
  assert.equal(saved.model, 'vendor/model');
  assert.deepEqual(readdirSync(directory).sort(), ['T-first.json', 'T-second.json', 'events.jsonl']);
  assert.doesNotMatch(readdirSync(directory).map(read).join(''), /secret/);
});
