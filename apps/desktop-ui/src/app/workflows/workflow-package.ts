// Standalone file format shared by Termexo and Termexo Fleet. Never treat imported text as executable settings.
export const maxBytes = 24 * 1024;
export const strategies = [
  'direct',
  'implement_verify_review',
  'multi_node',
  'planner_dag',
] as const;
export type Strategy = (typeof strategies)[number];
export interface PortableWorkflow {
  format: 'termexo.workflow';
  version: 1;
  title: string;
  workflow: Strategy;
  goal: string;
  steps: string[];
  commands: string[];
  access: 'read-only' | 'project-write';
  network: 'none' | 'ask';
  stopIf: string;
  acceptance: string[];
}
export interface LocalSource {
  id: string;
  label: string;
  workflow: Strategy;
  criteria: string[];
}
export interface LocalOption {
  id: string;
  caption?: string;
  label: string;
}
export interface TaskPreview {
  title: string;
  description: string;
  acceptance: string;
  workflow: Strategy;
}
export type Problem = 'format' | 'version' | 'size' | 'private' | 'command' | 'incomplete';
export class WorkflowError extends Error {
  constructor(
    readonly problem: Problem,
    readonly location: { field?: keyof PortableWorkflow; item?: number; offset?: number } = {},
  ) {
    super(problem);
  }
}
const fail = (code: Problem, field?: keyof PortableWorkflow, item?: number): never => {
  throw new WorkflowError(code, { field, item });
};
const keys: (keyof PortableWorkflow)[] = [
  'format',
  'version',
  'title',
  'workflow',
  'goal',
  'steps',
  'commands',
  'access',
  'network',
  'stopIf',
  'acceptance',
];
// Keep the file transport free of paths, credentials, hidden instructions and contact details.
// This is a tripwire, not a substitute for manual privacy review.
function privateText(v: string) {
  const s = v.normalize('NFKC');
  return (
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) ||
    /(?:[a-z]+:\/\/|www\.|\b[\w.+-]+@[\w.-]+\.\w+|[a-z]:[\\/]|\\|(?:^|[\s"'(=~])\/|(?:^|[^\w])\.\.\/|(?:localhost|(?:\d{1,3}\.){3}\d{1,3})(?=\b|:)|\.\s*env(?:\W|$))/i.test(
      s,
    ) ||
    /(?:-----BEGIN|[a-z0-9_~+/-]{32,}|gh[pousr]_|github_pat_|sk-[a-z0-9_-]{8}|xox[baprs]-|AKIA[A-Z0-9]{12}|\b(?:authorization|cookie|bearer|basic)\s+[\w+/]|(?:passw(?:or)?d|passwd|passphrase|(?:api|private|access)[_-]?key|secret|token|密码|密钥|令牌|凭证)["']?\s*[:=\s]|(?:^|\s)[A-Z_][A-Z_\d]*=|\$\{?[\w_]|%[\w_]+%)/i.test(
      s,
    )
  );
}
function literal(x: unknown, limit: number, field: keyof PortableWorkflow, item?: number): string {
  if (typeof x !== 'string') return fail('format', field, item);
  if (!x.trim()) return fail('incomplete', field, item);
  if (x.length > limit) return fail('size', field, item);
  if (privateText(x)) return fail('private', field, item);
  return x.trim();
}
function lines(x: unknown, field: 'steps' | 'acceptance' | 'commands' = 'acceptance') {
  const commands = field === 'commands';
  if (!Array.isArray(x)) return fail('format', field);
  if (!x.length && !commands) return fail('incomplete', field);
  if (x.length > 12) return fail('size', field, 13);
  return x.map((v, i) => {
    const s = literal(v, commands ? 300 : 400, field, i + 1);
    // Deliberately limit examples to simple command lines. They stay inside the task description.
    if (
      commands &&
      (!/^[A-Za-z0-9][A-Za-z0-9._+-]*(?: +[\w./:+@=-]+)*$/.test(s) ||
        /(?:^|[ =])(?:\/|\.\.\/)|(?:^|[ .])(?:--?(?:password|token|key|secret|auth|header|pass|authorization|api-key)|-(?:p|H))\b/i.test(
          s,
        ) ||
        /^(?:sh|bash|zsh|cmd(?:\.exe)?|pwsh|powershell|sudo|runas|curl|wget|rm|del|format)(?: |$)/i.test(
          s,
        ))
    )
      return fail('command', field, i + 1);
    return s;
  });
}
export function parseWorkflow(raw: string): PortableWorkflow {
  if (raw.length > maxBytes || new TextEncoder().encode(raw).length > maxBytes) return fail('size');
  let v: PortableWorkflow;
  try {
    v = JSON.parse(raw);
  } catch (error) {
    // Parser messages may quote the input. Keep only a valid numeric position.
    const offset =
      error instanceof SyntaxError
        ? Number(/\bat position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error.message)?.[1])
        : NaN;
    if (Number.isSafeInteger(offset) && offset >= 0 && offset <= raw.length)
      throw new WorkflowError('format', { offset });
    return fail('format');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('format');
  if (v.format !== 'termexo.workflow') return fail('format', 'format');
  if (v.version !== 1) return fail('version', 'version');
  // Count JSON names too. JSON.parse alone would silently prefer the last duplicate.
  const fields = raw.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g);
  const missing = keys.find((k) => !Object.hasOwn(v, k));
  if (missing) return fail('format', missing);
  if (!fields || fields.length !== keys.length || Object.keys(v).length !== keys.length)
    return fail('format');
  if (!strategies.includes(v.workflow)) return fail('format', 'workflow');
  if (!['read-only', 'project-write'].includes(v.access)) return fail('format', 'access');
  if (!['none', 'ask'].includes(v.network)) return fail('format', 'network');
  return {
    format: 'termexo.workflow',
    version: 1,
    title: literal(v.title, 110, 'title'),
    workflow: v.workflow,
    goal: literal(v.goal, 650, 'goal'),
    steps: lines(v.steps, 'steps'),
    commands: lines(v.commands, 'commands'),
    access: v.access,
    network: v.network,
    stopIf: literal(v.stopIf, 500, 'stopIf'),
    acceptance: lines(v.acceptance),
  };
}
export function serializeWorkflow(value: PortableWorkflow) {
  const result = JSON.stringify(parseWorkflow(JSON.stringify(value)), null, 2);
  parseWorkflow(result);
  return result;
}
export function strategyLabel(s: Strategy, zh: boolean) {
  const labels = {
    direct: ['单项任务', 'Single task'],
    implement_verify_review: ['实施与复核', 'Implement and review'],
    planner_dag: ['规划与分工', 'Plan and delegate'],
    multi_node: ['多机协作', 'Multiple machines'],
  };
  return labels[s][zh ? 0 : 1];
}
export function previewTask(w: PortableWorkflow, zh: boolean): TaskPreview {
  const msg = (a: string, b: string) => (zh ? a : b);
  const numbered = (items: string[]) => items.map((v, i) => i + 1 + '. ' + v).join('\n');
  const description = [
    w.goal,
    msg('工作流建议 · ', 'Suggested workflow · ') + strategyLabel(w.workflow, zh),
    numbered(w.steps),
    msg('操作范围 · ', 'Requested access · ') +
      (w.access === 'read-only'
        ? msg('只读，不修改文件', 'Read only. Do not modify files.')
        : msg('仅修改当前项目', 'Changes in this project only.')),
    msg('网络 · ', 'Network · ') +
      (w.network === 'none'
        ? msg('禁止联网', 'No network access.')
        : msg('联网前逐次询问', 'Ask before every connection.')),
    msg('停止条件 · ', 'Stop if · ') + w.stopIf,
    w.commands.length
      ? msg(
          '参考命令，执行前必须先经本人确认。',
          'Reference commands. Ask me for confirmation before running them.',
        ) +
        '\n' +
        w.commands.join('\n')
      : msg(
          '没有提供命令，请先确认执行方法。',
          'No commands supplied. Confirm the method with me first.',
        ),
  ].join('\n\n');
  return { title: w.title, workflow: w.workflow, description, acceptance: numbered(w.acceptance) };
}

// Only the strategy is inherited automatically. Names, prompts and raw checks stay with the author.
export function templateFrom(source: LocalSource, zh: boolean): PortableWorkflow {
  const msg = (a: string, b: string) => (zh ? a : b);
  const steps = [msg('先确认项目和验收口径。', 'Confirm the project and acceptance criteria.')];
  if (source.workflow === 'multi_node')
    steps.push(
      msg(
        '在各台机器核对同一个干净的 Git 提交，再分别记录环境和结果。',
        'Check the same clean Git commit on each machine. Record each environment and result.',
      ),
    );
  if (source.workflow === 'planner_dag')
    steps.push(
      msg(
        '先列出依赖关系和分工，每一步完成后再继续。',
        'Map dependencies and owners. Complete prerequisites before starting each step.',
      ),
    );
  if (source.workflow === 'implement_verify_review')
    steps.push(
      msg(
        '完成变更，记录版本和自测结果，交给独立复核者。',
        'Record changes, revision and checks for an independent reviewer.',
      ),
    );
  steps.push(
    msg(
      '核对每项结果和退出码，标明尚未验证的部分。',
      'Review results and exit codes. List anything not verified.',
    ),
  );
  return {
    format: 'termexo.workflow',
    version: 1,
    workflow: source.workflow,
    title: '',
    goal: '',
    steps,
    commands: [],
    access: 'read-only',
    network: 'none',
    stopIf: msg(
      '遇到结果不符、权限不足或需要访问项目外资源时，停止并说明原因。',
      'Stop and explain any mismatch, missing permission or need for external resources.',
    ),
    acceptance: [],
  };
}
export function criteriaForReview(source: LocalSource) {
  return lines(
    source.criteria.flatMap((v) => {
      const list = v
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      // Strip only the complete ordered prefix emitted by previewTask.
      return list.every((s, i) => s.startsWith(i + 1 + '. '))
        ? list.map((s, i) => s.slice(String(i + 1).length + 2))
        : list;
    }),
  );
}
