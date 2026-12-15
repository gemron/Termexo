// Termexo status integration for Amp. Inactive outside an Amp terminal launched by Termexo.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const description = 'Reports foreground thread status and local session metadata to Termexo when launched from Termexo.';

export default function termexo(amp) {
  const { TERMEXO_AMP_TERMINAL_ID: terminalId, TERMEXO_AMP_EVENT_FILE: eventFile,
    TERMEXO_AMP_SESSION_DIR: sessionDir } = process.env;
  if (!terminalId || !eventFile || !sessionDir) return;
  const revision = Number(process.env.TERMEXO_AMP_RUNTIME_REVISION || 0);

  let active;
  let subscriptions = [];
  const dispose = () => {
    for (const subscription of subscriptions) subscription.unsubscribe();
    subscriptions = [];
  };

  // Neither the event spool nor the local thread index needs conversation text or tool inputs.
  function emit(type, detail = {}) {
    try {
      appendFileSync(eventFile, JSON.stringify({
        eventKey: randomUUID(), agentType: 'amp', terminalId, receivedAt: Date.now(),
        payload: {
          native_session_id: active.id,
          event_type: type,
          detail: { ...detail, runtime_revision: revision },
        },
      }) + '\n');
    } catch (error) {
      amp.logger.log('Termexo could not report Amp status', error.message);
    }
  }

  function saveThread() {
    const path = join(sessionDir, active.id + '.json');
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      active.lastUsedAt = Date.now();
      writeFileSync(temporary, JSON.stringify(active));
      renameSync(temporary, path);
    } catch (error) {
      try { unlinkSync(temporary); } catch {}
      amp.logger.log('Termexo could not index this Amp thread', error.message);
    }
  }

  function selectThread(thread) {
    if (active?.id === thread?.id) return;
    dispose();
    active = undefined;
    if (!thread || !/^T-[a-zA-Z0-9-]{1,128}$/.test(thread.id)) return;
    const id = thread.id;
    let previous;
    try {
      previous = JSON.parse(readFileSync(join(sessionDir, id + '.json'), 'utf8'));
    } catch {} // First visit, or an interrupted write by an older version.
    active = {
      id, cwd: process.env.TERMEXO_AMP_WORKING_DIRECTORY || process.cwd(),
      title: previous?.title, model: previous?.model,
      createdAt: previous?.createdAt ?? Date.now(), messageCount: previous?.messageCount ?? 0,
    };
    saveThread();
    emit('session.ready');
    const handle = amp.threads.get(id);
    subscriptions.push(handle.title.subscribe((title) => {
      if (active?.id !== id || !title || active.title === title) return;
      active.title = title.slice(0, 256);
      saveThread();
    }));
    subscriptions.push(handle.state.subscribe((state) => {
      if (active?.id !== id) return;
      if (state === 'awaiting-approval') emit('approval.required');
      if (state === 'running') emit('agent.thinking');
      if (state === 'error') emit('agent.failed');
    }));
  }

  // The same CLI hosts background threads too. Their turns must not finish the foreground task.
  const selection = amp.activeThread.subscribe(selectThread);
  selectThread(amp.activeThread.current);
  amp.onDispose(() => {
    selection.unsubscribe();
    dispose();
  });
  function isActive(event) {
    const current = amp.activeThread.current;
    if (current?.id !== event.thread.id) return false;
    selectThread(current);
    return active?.id === event.thread.id;
  }
  amp.on('session.start', (event) => { isActive(event); });
  amp.on('agent.start', (event) => {
    if (isActive(event)) emit('agent.thinking');
    return {};
  });
  amp.on('tool.result', (event) => {
    if (isActive(event)) {
      emit(event.status === 'done' ? 'tool.completed' : 'tool.failed', { tool_name: event.tool });
    }
  });
  amp.on('agent.end', (event) => {
    if (!isActive(event)) return;
    const messages = event.messages ?? [];
    active.messageCount += messages.filter((item) => item.role === 'user' || item.role === 'assistant').length;
    const usage = messages.findLast((item) => item.role === 'assistant' && item.usage?.model)?.usage;
    if (usage) active.model = usage.model;
    saveThread();
    const outcome = { done: 'task.completed', cancelled: 'agent.interrupted', error: 'agent.failed' };
    emit(outcome[event.status] ?? 'agent.failed', { model: active.model, stop_reason: event.status });
  });
}
