import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize } from './bench-workbench.mjs';

const fixture = () => ({
  samples: { open: Array.from({ length: 100 }, (_, n) => n + 1), echo: Array(100).fill(17) },
  dataset: { workspaces: 10, terminals: 50, tasks: 1000 },
  load: { background: 10, linesEach: 150, durationMs: 3000 },
  browser: 'Chrome/130',
  viewport: [1440, 960, 1],
});

test('reports the nearest rank and fails only when the inclusive budget is exceeded', () => {
  const data = fixture();
  data.samples.echo.fill(100);
  const report = summarize(data);
  assert.equal(report.passed, true);
  assert.deepEqual(report.summary.open, {
    count: 100,
    p50: 50,
    p95: 95,
    max: 100,
    budget: 300,
    passed: true,
  });
  data.samples.echo.fill(101, 94);
  assert.equal(summarize(data).passed, false);
});

test('rejects lost samples, invalid measurements, missing tasks and insufficient load', () => {
  for (const change of [
    (data) => data.samples.echo.pop(),
    (data) => (data.samples.open[9] = NaN),
    (data) => (data.samples.echo[3] = 0),
    (data) => data.dataset.tasks--,
    (data) => data.load.background--,
    (data) => (data.load.linesEach = 60),
  ]) {
    const data = fixture();
    change(data);
    assert.throws(() => summarize(data));
  }
});
