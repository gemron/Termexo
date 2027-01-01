// Runs only on the loopback benchmark origin. No Angular internals or timing hooks.
(() => {
  const fixture = window.benchFixture;
  const count = 100;
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const problems = [];
  const record = (value) => {
    if (problems.length < 4) problems.push(String(value?.message ?? value).slice(0, 240));
  };
  window.addEventListener('error', (e) => record(e.error));
  window.addEventListener('unhandledrejection', (e) => record(e.reason));
  const $ = (selector) => document.querySelector(selector);
  const visible = (node) =>
    node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const assert = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  async function until(condition, description, timeout = 5000) {
    const deadline = performance.now() + timeout;
    while (!condition()) {
      assert(performance.now() < deadline, 'Timed out waiting for ' + description);
      await frame();
    }
  }
  const report = async (result) => {
    const response = await fetch('/result', {
      method: 'POST',
      body: JSON.stringify(result),
      headers: { 'Content-Type': 'application/json' },
    });
    const pre = document.createElement('pre');
    pre.textContent = await response.text();
    pre.style.cssText =
      'max-width:850px;margin:12vh auto;padding:32px;font:15px/1.7 monospace;white-space:pre-wrap;overflow-wrap:anywhere';
    document.title = 'Termexo · Workbench benchmark';
    document.body.replaceChildren(pre);
  };
  const run = async () => {
    localStorage.removeItem('termexo.workCenter.collapsedGroups');
    const trigger = () => $('button.work-center-trigger');
    const terminal = '.terminal-panel[data-terminal-id="term-0"]';
    const input = () => $(terminal + ' textarea.xterm-helper-textarea');
    const glyphs = () => $(terminal + ' .xterm-rows')?.textContent ?? '';
    await until(
      () =>
        visible(trigger()) &&
        input() &&
        visible($(terminal + ' .xterm-rows')) &&
        fixture.attached.size >= 11 &&
        fixture.counters.has('list_todo_snapshots'),
      'desktop ready',
      25000,
    );
    await sleep(500);
    const dataset = {
      workspaces: fixture.workspaces.length,
      terminals: fixture.terminals.length,
      tasks: fixture.boards.reduce((sum, b) => sum + b.tasks.length, 0),
    };
    const samples = { open: [], echo: [] };
    const rowReady = () => {
      const row = $('app-work-center .work-item:not(:disabled)');
      if (!visible(row)) return false;
      const box = row.getBoundingClientRect();
      return row.contains(
        document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
      );
    };
    const painted = () => {
      assert(!document.hidden, 'Keep the benchmark tab in the foreground');
      assert(!problems.length, problems.join(' / '));
    };
    for (let i = 0; i < count; i++) {
      document.title = 'Termexo · Work Center ' + (i + 1) + ' / ' + count;
      await frame();
      painted();
      const control = trigger();
      const start = performance.now();
      control.click();
      await until(rowReady, 'interactive work item');
      // A second frame boundary means the compositor has had a chance to paint it.
      await frame();
      assert(rowReady(), 'Row lost interactivity');
      samples.open.push(performance.now() - start);
      if (!i) {
        const total = [...document.querySelectorAll('app-work-center .group-label b')].reduce(
          (sum, b) => sum + Number(b.textContent),
          0,
        );
        assert(
          total >= dataset.tasks ||
            document.querySelectorAll('app-work-center .work-item').length >= dataset.tasks,
          'Expected all 1,000 tasks in the work center, got ' + total + ' in headers',
        );
      }
      control.click();
      await until(() => !$('app-work-center .work-item'), 'work center closed');
    }
    await sleep(200);
    const others = [...fixture.attached].filter((id) => id !== 'term-0').slice(0, 10);
    assert(others.length === 10, 'Need 10 live background terminals');
    const begin = performance.now();
    let lines = 0;
    function tick() {
      const due = Math.floor((performance.now() - begin) / 20);
      while (lines < due) {
        ++lines;
        for (const id of others)
          fixture.output(id, '[build] ' + lines + '  100% compiled successfully\r\n');
      }
    }
    const timer = setInterval(tick, 10);
    try {
      await sleep(400);
      input().focus();
      for (let n = 0; n < count; n++) {
        document.title = 'Termexo · Terminal ' + (n + 1) + ' / ' + count;
        painted();
        const key = String.fromCharCode(97 + (n % 26));
        const control = input(),
          expected = fixture.writes.length;
        const start = performance.now();
        for (const type of ['keydown', 'keyup']) {
          const code = key.toUpperCase().charCodeAt(0);
          control.dispatchEvent(
            new KeyboardEvent(type, {
              bubbles: true,
              cancelable: true,
              key,
              code: 'Key' + key.toUpperCase(),
              which: code,
              keyCode: code,
              charCode: 0,
            }),
          );
        }
        await until(
          () => fixture.writes.length > expected && glyphs().trimEnd().endsWith(key),
          'local terminal echo ' + (n + 1),
        );
        assert(
          fixture.writes.length === expected + 1 &&
            fixture.writes[expected].id === 'term-0' &&
            fixture.writes[expected].data === key,
          'Unexpected key delivery',
        );
        samples.echo.push(performance.now() - start);
      }
      tick();
    } finally {
      clearInterval(timer);
    }
    const duration = performance.now() - begin;
    painted();
    return {
      samples,
      dataset,
      load: { background: others.length, linesEach: lines, durationMs: duration },
      browser: navigator.userAgent,
      viewport: [innerWidth, innerHeight, devicePixelRatio],
    };
  };
  window.addEventListener(
    'load',
    async () => {
      try {
        await report(await run());
      } catch (error) {
        await report({
          error: error.message,
          details: problems,
          attached: fixture.attached.size,
          calls: [...fixture.counters.keys()].slice(0, 100),
        });
      }
    },
    { once: true },
  );
})();
