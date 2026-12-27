import { describe, expect, it } from 'vitest';
import {
  criteriaForReview,
  WorkflowError,
  maxBytes,
  parseWorkflow,
  previewTask,
  serializeWorkflow,
  templateFrom,
  type LocalSource,
  type PortableWorkflow,
} from './workflow-package';
import { orderExample } from './order-example';

const raw = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ ...orderExample(false), ...patch });

describe('portable workflows, version 1', () => {
  it('preserves the reference procedure, including the expected failing control and all declared access', () => {
    for (const zh of [false, true]) {
      const w = orderExample(zh);
      const parsed = parseWorkflow(serializeWorkflow(w));
      expect(parsed).toEqual(w);
      const task = previewTask(parsed, zh);
      for (const cmd of w.commands) expect(task.description).toContain(cmd);
      expect(task.description).toContain(zh ? '禁止联网' : 'No network');
      expect(task.description).toContain(w.stopIf);
      expect(task.description).toContain(zh ? '只读' : 'Read only');
      expect(task.acceptance).toContain(w.acceptance[1]);
      expect(task.workflow).toBe('multi_node');
    }
  });
  it('reports only known fields and item numbers, never the rejected material', () => {
    for (const [patch, field, item] of [
      [{ goal: ' ' }, 'goal', undefined],
      [{ network: 'unsupported' }, 'network', undefined],
      [{ steps: Array(13).fill('Review') }, 'steps', 13],
      [{ commands: ['npm test', 'node run.mjs && notForErrors'] }, 'commands', 2],
      [{ acceptance: ['ok', 'notForErrors@example.org'] }, 'acceptance', 2],
      [{ stopIf: undefined }, 'stopIf', undefined],
    ] as const) {
      try {
        parseWorkflow(raw(patch));
        expect.fail('invalid input accepted');
      } catch (error) {
        expect(error).toBeInstanceOf(WorkflowError);
        expect((error as WorkflowError).location).toEqual({ field, item });
        expect(JSON.stringify(error)).not.toContain('notForErrors');
        expect(String(error)).not.toContain('notForErrors');
      }
    }
  });
  it('shows non-default requests as plain descriptions and never as operational options', () => {
    const w = parseWorkflow(raw({ access: 'project-write', network: 'ask', commands: [] }));
    const draft = previewTask(w, true);
    expect(draft.description).toContain('仅修改当前项目');
    expect(draft.description).toContain('联网前逐次询问');
    expect(draft.description).toContain('没有提供命令');
    expect(Object.keys(draft).sort()).toEqual(['acceptance', 'description', 'title', 'workflow']);
  });
  it('rejects unsupported versions, duplicate keys, hidden fields and coercion', () => {
    expect(() => parseWorkflow(raw({ version: 2 }))).toThrow('version');
    expect(() => parseWorkflow(raw().replace('{', '{"access":"anything",'))).toThrow('format');
    for (const v of [null, [], {}, { version: 1 }, 'text'])
      expect(() => parseWorkflow(JSON.stringify(v))).toThrow();
    for (const fields of [
      { access: 'full' },
      { network: true },
      { workflow: 'custom' },
      { commands: [{}] },
      { env: {} },
      { profileId: 'a' },
      { tools: [] },
      { mcp: [] },
      { autoDispatch: true },
      { role: 'root' },
      { steps: [1] },
      { steps: [] },
      { goal: ' ' },
      { stopIf: '' },
      { acceptance: [] },
      { steps: 'x' },
    ])
      expect(() => parseWorkflow(raw(fields))).toThrow();
    expect(() => parseWorkflow(raw().replace('{', '{"__proto__":{"polluted":true},'))).toThrow();
    expect(parseWorkflow(raw({ title: 'Test "A": one' })).title).toBe('Test "A": one');
  });
  it('limits byte size, fields, number of commands and line length', () => {
    expect(() => parseWorkflow(' '.repeat(maxBytes + 1))).toThrow('size');
    expect(() => parseWorkflow(raw({ commands: Array(13).fill('node test') }))).toThrow('size');
    expect(() => parseWorkflow(raw({ commands: ['a '.repeat(160)] }))).toThrow('size');
    expect(() =>
      parseWorkflow(
        raw({
          steps: Array(12).fill('天'.repeat(400)),
          acceptance: Array(12).fill('天'.repeat(400)),
        }),
      ),
    ).toThrow('size');
  });
  it('rejects private content from every field, including text extracted from local criteria', () => {
    for (const s of [
      'D:\\repo\\app',
      '/home/person/project',
      '~/anything',
      '../other',
      'C:/Users/abc',
      'team@demo.com',
      'https://private.invalid',
      'api_key=short',
      'PASSWORD: secret',
      'ACCESS_TOKEN=hello',
      'Bearer abcdefgh',
      'github_pat_xxxxx',
      'sk-123456789123',
      '-----BEGIN PRIVATE KEY-----',
      'U\u202e2020',
      'sk\u200b-test',
      'new\nline',
      'abc\u0000xyz',
      'ssh://a:b@host',
      '密钥：xxx',
      'http：//intranet',
      'localhost:7777',
    ]) {
      for (const key of ['title', 'goal', 'stopIf', 'steps', 'commands', 'acceptance']) {
        expect(
          () =>
            parseWorkflow(
              raw({ [key]: ['steps', 'commands', 'acceptance'].includes(key) ? [s] : s }),
            ),
          s,
        ).toThrow();
      }
    }
    expect(() =>
      criteriaForReview({
        id: 't',
        label: 't',
        workflow: 'direct',
        criteria: ['ok\npassword: xyz'],
      }),
    ).toThrow('private');
  });
  it('keeps commands as simple examples and rejects unsafe syntax', () => {
    const commands = [
      'cargo test --workspace --locked',
      'npm run build:server',
      'npm run test -- --watch=false',
      'node examples/order-audit/check.mjs paid',
      'go test ./...',
    ];
    expect(parseWorkflow(raw({ commands })).commands).toEqual(commands);
    for (const cmd of [
      'npm run build && whoami',
      'node x | sh',
      'npm install >out.txt',
      'node x; echo foo',
      'sh test',
      'cmd.exe /c test',
      'sudo go test',
      'curl local',
      'node %USERPROFILE%',
      'node $HOME',
      'node /tmp/a',
      'node a/../../b',
      'node -H xxx',
      'node --token xyz',
      'node -p x',
      'node a\nnode b',
    ]) {
      expect(() => parseWorkflow(raw({ commands: [cmd] })), cmd).toThrow();
    }
  });
  it('inherits structure without copying the task prompt, identities or raw validation details', () => {
    const source: LocalSource = {
      id: 'private-id',
      label: 'private order',
      workflow: 'multi_node',
      criteria: ['Confirm total.\nRead ID frequency.'],
    };
    const draft = templateFrom(
      { ...source, account: 'private account', description: 'not for sharing' } as LocalSource,
      true,
    );
    expect(draft.commands).toEqual([]);
    expect(draft.access).toBe('read-only');
    expect(draft.network).toBe('none');
    expect(draft.steps.join(' ')).toContain('各台机器');
    expect(JSON.stringify(draft)).not.toMatch(/private|not for sharing|frequency/);
    expect(() => serializeWorkflow(draft)).toThrow('incomplete');
    const reviewed: PortableWorkflow = {
      ...draft,
      title: 'Orders',
      goal: 'Review IDs',
      acceptance: criteriaForReview(source),
    };
    expect(parseWorkflow(serializeWorkflow(reviewed)).acceptance).toEqual([
      'Confirm total.',
      'Read ID frequency.',
    ]);
  });
});

it('round trips numbered criteria without accumulating prefixes or stripping meaningful numbers', () => {
  const w = orderExample(true);
  const source: LocalSource = {
    label: 'local',
    id: 'a',
    workflow: 'direct',
    criteria: [previewTask(w, true).acceptance],
  };
  expect(criteriaForReview(source)).toEqual(w.acceptance);
  expect(criteriaForReview({ ...source, criteria: ['19. Missing\n18. Duplicate'] })).toEqual([
    '19. Missing',
    '18. Duplicate',
  ]);
});
