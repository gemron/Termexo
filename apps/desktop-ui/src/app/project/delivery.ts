import { cleanExcerpt } from './project-memory';

export type ScopeChoice = 'include' | 'context' | 'pending';
export type ReleaseChannel = 'beta' | 'stable';
export interface IssueComment {
  id: string;
  body: string;
  imageDigest?: string;
  updatedAt: string;
}
export interface IssueSnapshot {
  url: string;
  title: string;
  body: string;
  imageDigest?: string;
  updatedAt: string;
  state: 'open' | 'closed';
  comments: IssueComment[];
}
export interface EvidenceRun {
  id: string;
  era: number;
  included: boolean;
  kind: 'manual' | 'host';
  name: string;
  system: string;
  version: string;
  exitCode: number | null;
  state: 'queued' | 'running' | 'failed' | 'passed' | 'stale' | 'interrupted' | 'unknown';
  summary: string;
  at: number;
}
export interface Delivery {
  id: string;
  source: IssueSnapshot;
  choices: Record<string, ScopeChoice>;
  checkedAt: number;
  offline: boolean;
  scope: string;
  criteria: string;
  confirmedAt: number | null;
  era: number;
  taskId: string;
  change: string;
  steps: string;
  limits: string;
  runs: EvidenceRun[];
  review: string;
  reviewedAt: number | null;
  code: string;
  channel: ReleaseChannel;
  version: string;
  released: boolean;
  updatedAt: number;
}

const ISSUE =
  /^https:\/\/github\.com\/([a-z\d-]{1,100})\/([a-z\d_.-]{1,100})\/issues\/([1-9]\d{0,9})\/?(?:#issuecomment-([1-9]\d{0,23}))?$/i;
const time = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
const text = (s: unknown, cap = 8000): s is string => typeof s === 'string' && s.length <= cap;
export function issueUrl(input: string): string {
  const parts = ISSUE.exec(input.trim());
  return parts && !['.', '..'].includes(parts[2]) && Number(parts[3]) <= 4294967295
    ? `https://github.com/${parts[1]}/${parts[2]}/issues/${parts[3]}`
    : '';
}
export function issueComment(input: string): string {
  return ISSUE.exec(input.trim())?.[4] ?? '';
}

const images = /<img\b[^>]*>|!\[[^\]\n]*\]\([^)]+\)/gi;
function plain(s: string, cap: number) {
  return cleanExcerpt(s.replace(images, '[image]')).slice(0, cap);
}

// Retain evidence of attachment replacements, never the URLs or a digest supplied by a file.
async function identifyImages(raw: string, cleaned: IssueSnapshot | IssueComment) {
  const refs = raw.match(images);
  if (!refs) return;
  if (!globalThis.crypto?.subtle) {
    cleaned.imageDigest = 'unavailable';
    return;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(refs));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  cleaned.imageDigest = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export async function snapshotForImport(value: unknown): Promise<IssueSnapshot> {
  const snapshot = parseSnapshot(value);
  const input = value as IssueSnapshot;
  await Promise.all([
    identifyImages(input.body, snapshot),
    ...snapshot.comments.map((c, i) => identifyImages(input.comments[i].body, c)),
  ]);
  return snapshot;
}

function sameBody(a: IssueComment | IssueSnapshot, b: IssueComment | IssueSnapshot) {
  if (a.body !== b.body || a.imageDigest !== b.imageDigest) return false;
  // Old snapshots only kept "[image]". Recheck if we cannot establish identity.
  if (b.imageDigest === 'unavailable') return false;
  return !!b.imageDigest || !b.body.includes('[image]') || a.updatedAt === b.updatedAt;
}
export function parseSnapshot(value: unknown): IssueSnapshot {
  const v = value as IssueSnapshot;
  const invalid = () => {
    throw new Error('delivery.invalid');
  };
  if (
    !v ||
    !text(v.url, 400) ||
    !issueUrl(v.url) ||
    !text(v.title, 512) ||
    !v.title.trim() ||
    !text(v.body, 100000) ||
    !text(v.updatedAt, 50) ||
    !['open', 'closed'].includes(v.state) ||
    !Array.isArray(v.comments) ||
    v.comments.length > 300
  )
    invalid();
  const ids = new Set<string>();
  const comments = v.comments.map((c) => {
    if (
      !c ||
      !text(c.id, 24) ||
      !/^[1-9]\d*$/.test(c.id) ||
      ids.has(c.id) ||
      !text(c.body, 100000) ||
      !text(c.updatedAt, 50)
    )
      invalid();
    ids.add(c.id);
    return { id: c.id, body: plain(c.body, 100000), updatedAt: c.updatedAt };
  });
  const result = {
    url: issueUrl(v.url),
    title: plain(v.title, 512),
    body: plain(v.body, 100000),
    updatedAt: v.updatedAt,
    state: v.state,
    comments,
  };
  if (new TextEncoder().encode(JSON.stringify(result)).length > 650_000)
    throw new Error('delivery.tooLarge');
  return result;
}
export function newDelivery(source: IssueSnapshot, offline: boolean, now = Date.now()): Delivery {
  return {
    id: source.url.toLowerCase(),
    source,
    choices: Object.fromEntries(source.comments.map((c) => [c.id, 'pending'])),
    checkedAt: now,
    offline,
    scope: '',
    criteria: '',
    confirmedAt: null,
    era: 1,
    taskId: '',
    change: '',
    steps: '',
    limits: '',
    runs: [],
    review: '',
    reviewedAt: null,
    code: '',
    channel: 'beta',
    version: '',
    released: false,
    updatedAt: now,
  };
}
export function mergeIssue(
  previous: Delivery,
  source: IssueSnapshot,
  offline: boolean,
  now = Date.now(),
) {
  if (source.url.toLowerCase() !== previous.id) throw new Error('delivery.badUrl');
  // An imported file can predate the last successful refresh. Never erase newer replies.
  const older = (incoming: string, current: string) =>
    Number.isFinite(Date.parse(current)) &&
    (!Number.isFinite(Date.parse(incoming)) || Date.parse(incoming) < Date.parse(current));
  const old = new Map(previous.source.comments.map((c) => [c.id, c]));
  if (
    offline &&
    (older(source.updatedAt, previous.source.updatedAt) ||
      source.comments.some((c) => {
        const last = old.get(c.id);
        return last && older(c.updatedAt, last.updatedAt);
      }))
  )
    throw new Error('delivery.older');
  const pending = new Set<string>();
  const choices = Object.fromEntries(
    source.comments.map((c) => {
      const last = old.get(c.id);
      old.delete(c.id);
      const same = last && last.updatedAt === c.updatedAt && sameBody(last, c);
      if (!same) pending.add(c.id);
      return [c.id, same ? previous.choices[c.id] : 'pending'];
    }),
  ) as Record<string, ScopeChoice>;
  const issueChanged = previous.source.title !== source.title || !sameBody(previous.source, source);
  const changed = issueChanged || pending.size > 0 || old.size > 0;
  const next = { ...previous, source, checkedAt: now, updatedAt: now, offline, choices };
  return {
    changed,
    issueChanged,
    addedOrEdited: pending.size,
    removed: old.size,
    record: changed ? invalidateScope(next) : next,
  };
}
export function invalidateScope(record: Delivery): Delivery {
  return {
    ...record,
    confirmedAt: null,
    reviewedAt: null,
    era: record.confirmedAt !== null ? record.era + 1 : record.era,
  };
}
function isRun(value: unknown): value is EvidenceRun {
  const r = value as EvidenceRun;
  return (
    !!r &&
    text(r.id, 110) &&
    !!r.id &&
    time(r.era) &&
    typeof r.included === 'boolean' &&
    ['manual', 'host'].includes(r.kind) &&
    text(r.name, 1000) &&
    text(r.system, 240) &&
    text(r.version, 64) &&
    (r.exitCode === null || Number.isInteger(r.exitCode)) &&
    ['queued', 'running', 'failed', 'passed', 'stale', 'interrupted', 'unknown'].includes(
      r.state,
    ) &&
    text(r.summary, 2500) &&
    time(r.at)
  );
}
export function isDelivery(value: unknown): value is Delivery {
  const r = value as Delivery;
  try {
    const source = parseSnapshot(r.source);
    return (
      r.id === source.url.toLowerCase() &&
      typeof r.offline === 'boolean' &&
      !!r.choices &&
      source.comments.every((c) => ['include', 'context', 'pending'].includes(r.choices[c.id])) &&
      time(r.checkedAt) &&
      time(r.updatedAt) &&
      time(r.era) &&
      (r.confirmedAt === null || time(r.confirmedAt)) &&
      (r.reviewedAt === null || time(r.reviewedAt)) &&
      [r.scope, r.criteria, r.change, r.steps, r.limits, r.review].every((s) => text(s)) &&
      text(r.taskId, 512) &&
      text(r.code, 64) &&
      text(r.version, 70) &&
      Array.isArray(r.runs) &&
      r.runs.every(isRun) &&
      new Set(r.runs.map((i) => i.id)).size === r.runs.length &&
      ['beta', 'stable'].includes(r.channel) &&
      typeof r.released === 'boolean'
    );
  } catch {
    return false;
  }
}
export function scopeRequirement(d: Delivery) {
  const count = d.source.comments.filter(
    (c) => !['include', 'context'].includes(d.choices[c.id]),
  ).length;
  if (count) return { kind: 'comments', count } as const;
  if (!d.scope.trim()) return { kind: 'scope' } as const;
  if (!d.criteria.trim()) return { kind: 'criteria' } as const;
  return null;
}
export function canConfirm(d: Delivery) {
  return scopeRequirement(d) === null;
}
export function validTag(d: Delivery) {
  const v = d.version.trim();
  const parts = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.[1-9]\d*)?$/.exec(v);
  return parts && !!parts[4] === (d.channel === 'beta') ? 'v' + v.replace(/^v/, '') : '';
}
export function headOk(code: string) {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(code);
}
// Git emits lowercase object IDs, but a full ID pasted from a report can use either case.
export function sameCommit(a: string | null, b: string) {
  return !!a && headOk(a) && headOk(b) && a.toLowerCase() === b.toLowerCase();
}
export function activeRuns(d: Delivery) {
  return d.runs.filter((r) => r.included && r.era === d.era);
}
// The disabled state and the link to the first missing field must agree, including
// old receipts from another scope and failures amongst several selected checks.
export function reviewRequirement(d: Delivery) {
  if (!d.confirmedAt || !canConfirm(d)) return { kind: 'scope' } as const;
  if (!d.change.trim()) return { kind: 'result' } as const;
  if (!d.steps.trim()) return { kind: 'steps' } as const;
  if (!headOk(d.code)) return { kind: 'code' } as const;
  const runs = activeRuns(d);
  if (!runs.length) return { kind: 'evidence' } as const;
  for (const run of runs) {
    if (run.state !== 'passed' || run.exitCode !== 0) return { kind: 'check', run } as const;
    if (!sameCommit(run.version, d.code)) return { kind: 'commit', run } as const;
    if (!run.name.trim() || !run.system.trim() || !run.summary.trim())
      return { kind: 'incomplete', run } as const;
  }
  if (!d.review.trim()) return { kind: 'review' } as const;
  return null;
}
export function canReview(d: Delivery) {
  return reviewRequirement(d) === null;
}
export function readyForDraft(d: Delivery) {
  return !!validTag(d) && canReview(d) && !!d.reviewedAt;
}

// External copy is composed from the user's edited summary and steps only. Issue bodies,
// local paths, task identifiers, command output and the private review stay out of it.
function quoted(text: string) {
  return cleanExcerpt(text)
    .replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!)
    .replace(/!\[/g, '\\![');
}
export function materials(d: Delivery, zh: boolean) {
  if (!readyForDraft(d)) throw new Error('delivery.incompleteDraft');
  const l = (a: string, b: string) => (zh ? a : b);
  const tag = validTag(d);
  const channel = d.channel === 'beta' ? l('测试版', 'beta') : l('正式版', 'stable');
  const base = d.source.url.split('/issues/')[0];
  const ref = d.released ? `[${tag}](${base}/releases/tag/${tag})` : tag;
  const label = d.released
    ? l(`已发布的${channel} ${ref}`, `the published ${channel} ${ref}`)
    : l(`计划中的${channel} ${ref}`, `the proposed ${channel} ${ref}`);
  const source = d.source.url;
  const follow = d.source.comments.filter((c) => d.choices[c.id] === 'include');
  const scope = [source, ...follow.map((c) => source + '#issuecomment-' + c.id)].join('\n');
  const change = quoted(d.change);
  const limits = d.limits.trim()
    ? '\n\n' + l('已知限制', 'Known limitations') + '\n\n' + quoted(d.limits)
    : '';
  const steps = quoted(d.steps);
  const reply = [
    l('谢谢你提供复现步骤！', 'Thanks for sharing the reproduction steps.'),
    l(`这次复核对应${label}。`, `This verification covers ${label}.`),
    change + limits,
    d.released
      ? l('方便的话，请帮忙复测以下步骤。', 'Could you try the following steps?')
      : l('版本可用后的复测步骤', 'Steps to try once the build is available'),
    steps,
    l(
      '如果仍能复现，请补充系统、版本和出问题的那一步。截图里请遮住私人信息。',
      'If it still happens, please share your OS, build and the step that failed. Please redact private details from screenshots.',
    ),
  ].join('\n\n');
  const release = [
    `# ${tag} · ${channel} · ${l('发布说明草稿', 'Release notes draft')}`,
    source,
    change + limits,
    '## ' + l('复测步骤', 'Retest'),
    steps,
  ].join('\n\n');
  const logs = activeRuns(d)
    .map((r, i) =>
      [
        `### ${i + 1}. ${quoted(r.name)}`,
        [
          r.kind === 'manual' ? l('手录', 'Manual') : l('主机回执', 'Host receipt'),
          quoted(r.system),
          new Date(r.at).toISOString(),
          l('退出码', 'Exit') + ' ' + r.exitCode,
        ].join(' · '),
        quoted(r.summary),
      ].join('\n\n'),
    )
    .join('\n\n');
  const report = [
    '# ' + l('本地交付记录', 'Local delivery record') + ' · ' + quoted(d.source.title),
    l(
      '仅本地草稿，未发布、未发送。发布前请再核对最新评论、安装包、版本和外发授权。',
      'Local draft only. Nothing was published or sent. Recheck the latest comments, artifacts, version and authorization before sharing.',
    ),
    l('来源', 'Source') +
      ' · ' +
      (d.offline ? l('离线快照', 'Offline snapshot') : l('公开 Issue', 'Public issue')) +
      ' · ' +
      new Date(d.checkedAt).toISOString(),
    scope,
    '## ' + l('确认范围', 'Agreed scope'),
    quoted(d.scope),
    '## ' + l('验收条件', 'Acceptance criteria'),
    quoted(d.criteria),
    '## ' + l('检查依据', 'Verification evidence'),
    d.code,
    logs,
    '## ' + l('人工复核', 'Manual review'),
    quoted(d.review),
    new Date(d.reviewedAt!).toISOString(),
    '---',
    release,
    '---',
    '## ' + l('回复草稿', 'Reply draft'),
    reply,
  ].join('\n\n');
  return { report, release, reply };
}
