import { approvedTask, linkedTaskReady } from './task-acceptance';
import { describe, expect, it } from 'vitest';
import {
  canConfirm,
  canReview,
  invalidateScope,
  isDelivery,
  issueComment,
  issueUrl,
  materials,
  mergeIssue,
  newDelivery,
  parseSnapshot,
  snapshotForImport,
  readyForDraft,
  scopeRequirement,
  reviewRequirement,
  sameCommit,
  validTag,
  type Delivery,
  type IssueSnapshot,
} from './delivery';

function source(): IssueSnapshot {
  return {
    url: 'https://github.com/gemron/Termexo/issues/68',
    title: 'Preview',
    body: 'Do not copy this raw text.',
    state: 'open',
    updatedAt: '2026-12-26',
    comments: [
      { id: '8090086607', body: 'Horizontal scrolling', updatedAt: '2026-12-26' },
      { id: '8091020657', body: 'Already replied', updatedAt: '2026-12-26' },
    ],
  };
}
function record(): Delivery {
  const code = 'b'.repeat(40);
  return {
    ...newDelivery(source(), false),
    choices: { '8090086607': 'include', '8091020657': 'context' },
    scope: 'Review the split toolbar',
    criteria: 'Keep all tools reachable',
    confirmedAt: 50,
    change: 'Keep the current reading position.',
    steps: 'Scroll part way up, open a link, then close the preview.',
    limits: 'Existing history only.',
    code,
    review: 'Private reviewer notes',
    reviewedAt: 60,
    version: '0.30.1-beta.2',
    runs: [
      {
        id: 'r',
        era: 1,
        included: true,
        kind: 'manual',
        name: 'npm test',
        system: 'win32',
        version: code,
        exitCode: 0,
        state: 'passed',
        summary: '189 passed · private.log',
        at: 55,
      },
    ],
  };
}

describe('Issue to release draft', () => {
  it('only accepts canonical public issue URLs', () => {
    const url = source().url;
    expect(issueUrl(' ' + url + '/ ')).toBe(url);
    expect(issueUrl(url + '#issuecomment-8090086607')).toBe(url);
    expect(issueComment(url + '#issuecomment-8090086607')).toBe('8090086607');
    for (const invalid of [
      url + '#issuecomment-0',
      url + '#issuecomment-8090086607?extra=1',
      url + '#issuecomment-8090086607/other',
      'http://github.com/a/b/issues/1',
      'https://github.com/a/../issues/1',
      'https://github.com@example.org/a/b/issues/1',
      url + '?key=1',
      url + '#x',
      url.replace('issues', 'pull'),
    ])
      expect(issueUrl(invalid)).toBe('');
  });
  it('rejects ambiguous or oversized snapshots and strips images, escapes and credentials', () => {
    const snap = source();
    snap.body = '<img src="https://test.invalid/"> token=fake-token-test \u001b[31mvisible';
    const clean = parseSnapshot(snap);
    expect(clean.body).toContain('visible');
    expect(clean.body).not.toMatch(/test.invalid|fake-token|\u001b/);
    expect(() =>
      parseSnapshot({ ...snap, comments: [snap.comments[0], snap.comments[0]] }),
    ).toThrow();
    expect(() => parseSnapshot({ ...snap, body: ' '.repeat(100001) })).toThrow();
    expect(() => parseSnapshot({ ...snap, url: 'file:///a/b' })).toThrow();
  });
  it('detects changes to a redacted image, even if timestamps match, without persisting its URL', async () => {
    for (const html of [false, true]) {
      const image = (id: number) => {
        const ref = 'https://example.invalid/receipt-' + id + '.png?private=value';
        return html ? '<img src="' + ref + '">' : '![example](' + ref + ')';
      };
      const a = await snapshotForImport({ ...source(), body: image(1) });
      const b = await snapshotForImport({
        ...source(),
        body: image(2),
        imageDigest: a.imageDigest,
      });
      expect(JSON.stringify(a)).not.toContain('example.invalid');
      expect(a.body).toBe('[image]');
      const prior = { ...record(), source: a };
      const next = mergeIssue(prior, b, true);
      expect(next.issueChanged).toBe(true);
      expect(next.record.reviewedAt).toBeNull();
      expect(next.record.confirmedAt).toBeNull();
      expect(next.record.era).toBe(prior.era + 1);
      if (a.imageDigest !== 'unavailable') {
        expect(a.imageDigest).toMatch(/^[0-9a-f]{64}$/);
        const same = await snapshotForImport({
          ...source(),
          body: image(1),
          updatedAt: '2026-12-27',
        });
        expect(mergeIssue(prior, same, true).changed).toBe(false);
      }
      const legacy = { ...prior, source: parseSnapshot({ ...source(), body: image(1) }) };
      expect(isDelivery(legacy)).toBe(true);
      expect(mergeIssue(legacy, b, true).changed).toBe(true);
    }
  });
  it('rechecks a changed image in a comment and keeps other comment decisions', async () => {
    const snap = source();
    snap.comments[0].body = '![one](https://example.invalid/one)';
    const a = await snapshotForImport(snap);
    snap.comments[0].body = '![one](https://example.invalid/two)';
    const b = await snapshotForImport(snap);
    const next = mergeIssue({ ...record(), source: a }, b, false);
    expect(next.issueChanged).toBe(false);
    expect(next.record.choices).toEqual({ '8090086607': 'pending', '8091020657': 'context' });
    expect(next.record.reviewedAt).toBeNull();
  });
  it('starts at beta, waits for every follow-up decision and never includes a comment by default', () => {
    const draft = newDelivery(source(), false);
    draft.scope = 'Approved summary';
    draft.criteria = 'Criteria';
    expect(draft.channel).toBe('beta');
    expect(draft.released).toBe(false);
    expect(canConfirm(draft)).toBe(false);
    draft.choices['8090086607'] = 'include';
    expect(canConfirm(draft)).toBe(false);
    draft.choices['8091020657'] = 'context';
    expect(canConfirm(draft)).toBe(true);
  });
  it('retains unchanged decisions, but edits, removal, additions and source changes revoke signoff', () => {
    const prior = record();
    expect(mergeIssue(prior, source(), false).record.reviewedAt).toBe(60);
    const edited = source();
    edited.comments[0].body = 'additional details';
    const result = mergeIssue(prior, edited, false);
    expect(result.addedOrEdited).toBe(1);
    expect(result.record.choices).toEqual({ '8090086607': 'pending', '8091020657': 'context' });
    for (const source of [
      edited,
      { ...edited, body: 'updated', comments: prior.source.comments },
      { ...edited, comments: [] },
      { ...edited, comments: [...edited.comments, { id: '9', body: 'extra', updatedAt: 'today' }] },
    ]) {
      const next = mergeIssue(prior, source, false).record;
      expect(next.confirmedAt).toBe(null);
      expect(next.reviewedAt).toBe(null);
      expect(next.runs[0].era).not.toBe(next.era);
      expect(readyForDraft(next)).toBe(false);
    }
    expect(invalidateScope(invalidateScope(prior)).era).toBe(2);
  });
  it('matches full Git IDs regardless of letter case without accepting prefixes or other commits', () => {
    for (const size of [40, 64]) {
      const r = record();
      r.code = 'aB12'.repeat(size / 4);
      r.runs[0].version = r.code.toLowerCase();
      expect(canReview(r)).toBe(true);
      expect(readyForDraft(r)).toBe(true);
      expect(sameCommit(r.code.toUpperCase(), r.runs[0].version)).toBe(true);
      expect(sameCommit(r.code, r.code.slice(0, 12))).toBe(false);
      expect(sameCommit('bad', 'BAD')).toBe(false);
      expect(sameCommit(null, r.code)).toBe(false);
      r.runs[0].version = r.code.slice(0, -1) + '3';
      expect(canReview(r)).toBe(false);
    }
  });
  it('does not treat a missing, failed, stale or different revision as a completed check', () => {
    const r = record();
    expect(canReview(r)).toBe(true);
    for (const fields of [
      { included: false },
      { exitCode: null },
      { exitCode: 2 },
      { state: 'failed' as const },
      { version: '1'.repeat(40) },
      { summary: '' },
    ]) {
      const invalid = { ...r, runs: [{ ...r.runs[0], ...fields }] };
      expect(canReview(invalid)).toBe(false);
      expect(() => materials(invalid, true)).toThrow();
    }
    expect(isDelivery(r)).toBe(true);
    expect(isDelivery({ ...r, runs: [{}, {}] })).toBe(false);
  });
  it('keeps each next step and its guard consistent without approving a comment or receipt', () => {
    const d = record();
    const unreviewed = newDelivery(source(), true);
    expect(scopeRequirement(unreviewed)).toEqual({ kind: 'comments', count: 2 });
    unreviewed.choices['8090086607'] = 'context';
    expect(scopeRequirement(unreviewed)).toEqual({ kind: 'comments', count: 1 });
    expect(scopeRequirement({ ...d, scope: ' ' })).toEqual({ kind: 'scope' });
    expect(scopeRequirement({ ...d, criteria: ' ' })).toEqual({ kind: 'criteria' });
    const cases: [Partial<Delivery>, string][] = [
      [{ confirmedAt: null }, 'scope'],
      [{ scope: '  ' }, 'scope'],
      [{ choices: {} }, 'scope'],
      [{ change: '' }, 'result'],
      [{ steps: ' ' }, 'steps'],
      [{ code: d.code.slice(0, 10) }, 'code'],
      [{ runs: [] }, 'evidence'],
      [{ runs: [{ ...d.runs[0], included: false }] }, 'evidence'],
      [{ runs: [{ ...d.runs[0], era: 5 }] }, 'evidence'],
      [{ review: ' ' }, 'review'],
    ];
    for (const [patch, kind] of cases) {
      expect(reviewRequirement({ ...d, ...patch })?.kind).toBe(kind);
      expect(canReview({ ...d, ...patch })).toBe(false);
    }
    for (const [changed, kind] of [
      [{ state: 'running' }, 'check'],
      [{ exitCode: 1 }, 'check'],
      [{ version: 'c'.repeat(40) }, 'commit'],
      [{ system: ' ' }, 'incomplete'],
      [{ name: '' }, 'incomplete'],
      [{ summary: '' }, 'incomplete'],
    ] as const) {
      const run = { ...d.runs[0], id: 'bad', ...changed };
      const mixed = { ...d, runs: [...d.runs, run] };
      expect(reviewRequirement(mixed)).toEqual({ kind, run });
      expect(readyForDraft(mixed)).toBe(false);
    }
    expect(reviewRequirement(d)).toBeNull();
    expect(readyForDraft(d)).toBe(true);
  });

  it('requires an explicit matching channel and never fabricates a release link', () => {
    const r = record();
    expect(validTag(r)).toBe('v0.30.1-beta.2');
    expect(validTag({ ...r, version: 'v0.30.1' })).toBe('');
    expect(validTag({ ...r, channel: 'stable' })).toBe('');
    expect(validTag({ ...r, channel: 'stable', version: '0.30.1' })).toBe('v0.30.1');
    expect(validTag({ ...r, version: '0.30.1-beta.0' })).toBe('');
    expect(materials(r, true).reply).not.toContain('releases/tag/');
    expect(materials({ ...r, released: true }, false).reply).toContain(
      '/releases/tag/v0.30.1-beta.2',
    );
  });
  it('separates review evidence from public-facing text', () => {
    const r = record();
    const { reply, report, release } = materials(r, false);
    expect(report).toContain('issuecomment-8090086607');
    expect(report).not.toContain('issuecomment-8091020657');
    expect(report).toContain('189 passed');
    expect(report).toContain(r.review);
    for (const s of [reply, release]) {
      expect(s).not.toMatch(/raw text|Already replied|reviewer|private\.log|npm test/);
      expect(s).toContain(r.steps);
      expect(s).toContain(r.change);
    }
  });
});

describe('local signoff checks', () => {
  it('protects newer comments against an older file even when the issue timestamp matches', () => {
    const old = source();
    old.comments[0].updatedAt = '2026-12-01';
    expect(() => mergeIssue(record(), old, true)).toThrow('delivery.older');
    expect(() => mergeIssue(record(), { ...source(), updatedAt: '2026-12-05' }, true)).toThrow(
      'delivery.older',
    );
    expect(() => mergeIssue(record(), { ...source(), updatedAt: 'unknown' }, true)).toThrow(
      'delivery.older',
    );
  });
  it('a linked task must be verified in its latest cycle and still match when writing a draft', () => {
    const task = {
      id: 'a',
      stage: 'verified' as const,
      verifiedAt: 40,
      validations: [{ id: 'v', createdAt: 40, outcome: 'passed' as const, note: '' }],
    };
    const r = { ...record(), taskId: 'a' };
    expect(approvedTask(task)).toBe(true);
    expect(linkedTaskReady(r, task)).toBe(true);
    expect(linkedTaskReady(r, undefined)).toBe(false);
    expect(linkedTaskReady({ ...r, taskId: '' }, undefined)).toBe(true);
    expect(linkedTaskReady({ ...r, taskId: 'b' }, task)).toBe(false);
    expect(linkedTaskReady(r, { ...task, stage: 'completed' })).toBe(false);
    expect(linkedTaskReady(r, { ...task, validations: [] })).toBe(false);
    expect(
      linkedTaskReady(r, { ...task, validations: [{ ...task.validations[0], outcome: 'failed' }] }),
    ).toBe(false);
    const later = {
      ...task,
      verifiedAt: 70,
      validations: [{ ...task.validations[0], createdAt: 70 }],
    };
    expect(approvedTask(later)).toBe(true);
    expect(linkedTaskReady(r, later)).toBe(false);
    expect(linkedTaskReady({ ...r, reviewedAt: null }, later)).toBe(true);
  });
});
