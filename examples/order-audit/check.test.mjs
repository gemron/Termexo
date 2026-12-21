import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

function run(...args) {
  const result = spawnSync(process.execPath, ['check.mjs', ...args], {
    cwd: new URL('.', import.meta.url),
    encoding: 'utf8'
  });
  assert.ifError(result.error);
  return result;
}

test('payment at exactly midnight belongs to March once', () => {
  for (const result of [run(), run('paid')]) {
    assert.equal(result.status, 0);
    assert.match(result.stdout, /February: 0 \| March: 37/);
    assert.match(result.stdout, /PASS/);
    assert.doesNotMatch(result.stdout, /Missing|Repeated/);
  }
});

test('using order date loses the 37 March payments', () => {
  const result = run('ordered');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /February: 37 \| March: 0/);
  assert.match(result.stdout, /Missing in March: 1, 2, .* 37\r?\n/);
});

test('a duplicate hides a missing payment from a count check', () => {
  const result = run('duplicate');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /February: 0 \| March: 37/);
  assert.match(result.stdout, /Missing in March: 19\r?\nRepeated in March: 18\r?\n/);
  assert.match(result.stdout, /FAIL/);
});

test('even a matching ID sum can hide two swapped rows', () => {
  const result = run('balanced');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /February: 0 \| March: 37/);
  assert.match(result.stdout, /ID sums: 703 \| Expected: 703/);
  assert.match(result.stdout, /Missing in March: 18, 21\r?\nRepeated in March: 19, 20\r?\n/);
});

test('bad arguments cannot accidentally show a passing result', () => {
  for (const result of [run('typo'), run('paid', 'duplicate')]) {
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage/);
    assert.equal(result.stdout, '');
  }
});
