import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { quickmarkExample } from './quickmark-example';
import {
  maxBytes,
  parseWorkflow,
  previewTask,
  serializeWorkflow,
  strategyLabel,
  strategies,
  type Strategy,
  templateFrom,
  criteriaForReview,
  WorkflowError,
  type LocalSource,
  type LocalOption,
  type PortableWorkflow,
  type TaskPreview,
} from './workflow-package';

type ListField = 'commands' | 'steps' | 'acceptance';
type Mode = 'import' | 'export';
type Result = { json: string; task: TaskPreview; source?: LocalSource };
export interface DraftRequest {
  task: TaskPreview;
  target: string;
  agent: string;
}

// Called only after JSON.parse succeeded. Preceding list entries have already
// been validated as strings and may contain escaped quotes or commas.
function fieldOffset(text: string, field: keyof PortableWorkflow, item?: number) {
  const key = new RegExp('"' + field + '"\\s*:\\s*').exec(text);
  if (!key) return undefined;
  let pos = key.index + key[0].length;
  if (!item || text[pos] !== '[') return pos;
  const prefix = /\s*"(?:[^"\\]|\\.)*"\s*,/y;
  pos++;
  for (let n = 1; n < item; n++) {
    prefix.lastIndex = pos;
    if (!prefix.test(text)) return key.index;
    pos = prefix.lastIndex;
  }
  return pos + (text.slice(pos).match(/^\s*/)?.[0].length ?? 0);
}

@Component({
  selector: 'workflow-shelf',
  imports: [FormsModule],
  templateUrl: './workflow-shelf.html',
  styleUrl: './workflow-shelf.scss',
})
export class WorkflowShelfComponent {
  readonly zh = input(true);
  readonly sources = input.required<LocalSource[]>();
  readonly targets = input.required<LocalOption[]>();
  readonly agents = input<LocalOption[]>([]);
  readonly draft = input.required<(args: DraftRequest) => Promise<void | string>>();
  readonly taskRequested = output<string>();
  protected readonly createdTask = signal('');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly save = input<((json: string) => Promise<boolean>) | null>(null);
  readonly fleet = input(false);
  readonly loading = input(false);
  readonly loadError = input('');
  protected readonly mode = signal<Mode>('import');
  protected readonly busy = signal(false);
  protected readonly discard = signal(false);
  protected readonly warning = signal('');
  protected readonly notice = signal('');
  protected readonly raw = signal('');
  protected readonly result = signal<Result | null>(null);
  protected readonly source = signal<LocalSource | null>(null);
  protected readonly form = signal<PortableWorkflow | null>(null);
  protected readonly targetId = signal('');
  protected readonly agentId = signal('');
  protected readonly ack = signal('');
  protected readonly target = computed(() => this.targets().find((t) => t.id === this.targetId()));
  protected readonly agent = computed(() => this.agents().find((a) => a.id === this.agentId()));
  protected readonly fields = ['steps', 'commands', 'acceptance'] as const;
  protected readonly token = computed(() => {
    const result = this.result();
    if (!result || this.busy()) return '';
    if (result.source) {
      if (
        this.loadError() ||
        this.loading() ||
        !this.sources().some(
          (s) => s.id === result.source?.id && s.workflow === result.source.workflow,
        )
      )
        return '';
    } else if (!this.target() || (this.agents().length && !this.agent())) return '';
    return JSON.stringify([result, this.target(), this.agent(), this.zh()]);
  });
  protected readonly lang = (a: string, b: string) => (this.zh() ? a : b);
  protected readonly label = strategyLabel;
  protected readonly strategies = strategies;
  protected changeStrategy(workflow: Strategy) {
    const source = this.source(),
      form = this.form();
    if (!source || !form || !strategies.includes(workflow)) return;
    const last = templateFrom({ ...source, workflow: form.workflow }, this.zh()).steps;
    const unchanged = last.join('\n') === form.steps.join('\n');
    this.change('workflow', workflow);
    if (unchanged) this.change('steps', templateFrom({ ...source, workflow }, this.zh()).steps);
  }
  protected readonly recoverable = signal('');
  private readonly changed = signal(false);
  private nextMode?: Mode;
  private lastField = 'title';
  private caret?: [number, number];
  protected readonly invalid = signal('');
  private focusEditor(field: string, range?: [number, number]) {
    afterNextRender(
      () => {
        // Wait until ngModel has restored the editor's text after returning from the preview.
        queueMicrotask(() => {
          const input = this.host.nativeElement.querySelector<
            HTMLInputElement | HTMLTextAreaElement
          >('[data-testid="wf-' + field + '"]');
          if (!input?.isConnected || input.disabled) return;
          // The native editor reveals its current caret on focus, not on setSelectionRange.
          if (range && (input instanceof HTMLTextAreaElement || input.type === 'text'))
            input.setSelectionRange(...range);
          input.focus();
          input.scrollIntoView?.({ block: 'center' });
        });
      },
      { injector: this.injector },
    );
  }
  protected returnToEditor() {
    this.back();
    this.focusEditor(this.mode() === 'import' ? 'json' : this.lastField, this.caret);
  }
  private focusNext(selector: string) {
    afterNextRender(
      () => {
        const root = this.host.nativeElement;
        // Empty, loading and unavailable export views have no task selector.
        const el = root.querySelector<HTMLElement>(selector) ?? root.querySelector('section');
        if (el?.isConnected) {
          if (el.matches('section')) el.scrollTop = 0;
          // NgModel re-enables the recovered text area in a microtask after rendering.
          if (el.matches(':disabled')) queueMicrotask(() => el.isConnected && el.focus());
          else el.focus();
        }
      },
      { injector: this.injector },
    );
  }
  protected readonly missing = computed(() => {
    const r = this.result();
    if (!r || this.busy() || this.notice()) return null;
    if (!r.source && !this.target()) return this.targets().length ? 'target' : null;
    if (!r.source && this.agents().length && !this.agent()) return 'agent';
    return this.token() && this.token() !== this.ack() ? 'ack' : null;
  });
  protected jumpToMissing() {
    const id = this.missing();
    if (!id) return;
    const field = this.host.nativeElement.querySelector<HTMLElement>(`[data-testid="wf-${id}"]`);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView?.({ block: 'center' });
  }
  allowLeave() {
    if (this.busy()) return false;
    if (this.changed()) {
      this.nextMode = undefined;
      this.discard.set(true);
      this.focusNext('[data-testid="wf-keep"]');
      return false;
    }
    return true;
  }
  protected keepDraft() {
    this.nextMode = undefined;
    this.discard.set(false);
    if (this.result()) this.focusNext('section');
    else
      this.focusNext(
        '[data-testid="wf-recover"], [data-testid="wf-json"], [data-testid="wf-title"]',
      );
  }
  protected discardDraft() {
    this.reset(this.nextMode);
    this.focusNext('[data-testid="wf-json"], [data-testid="wf-source"]');
  }
  protected reset(mode = this.mode()) {
    this.nextMode = undefined;
    this.recoverable.set('');
    this.createdTask.set('');
    this.mode.set(mode);
    this.lastField = 'title';
    this.caret = undefined;
    this.invalid.set('');
    this.form.set(null);
    this.result.set(null);
    this.ack.set('');
    this.changed.set(false);
    this.source.set(null);
    this.raw.set('');
    this.agentId.set('');
    this.targetId.set('');
    this.notice.set('');
    this.warning.set('');
    this.discard.set(false);
  }
  protected switchMode(mode: Mode) {
    if (this.mode() === mode || this.busy()) return;
    if (this.allowLeave()) this.reset(mode);
    else this.nextMode = mode;
  }
  protected update(text: string, edited = true) {
    this.createdTask.set('');
    this.recoverable.set('');
    this.discard.set(false);
    this.invalid.set('');
    this.changed.set(edited && !!text.trim());
    this.raw.set(text);
    this.result.set(null);
    this.ack.set('');
    this.warning.set('');
    this.notice.set('');
  }
  protected example() {
    this.update(serializeWorkflow(quickmarkExample(this.zh())), false);
    this.preview();
  }
  async openFile(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || this.busy()) return;
    const previous = this.changed() ? this.raw() || this.recoverable() : '';
    this.busy.set(true);
    try {
      if (file.size > maxBytes) throw new WorkflowError('size');
      const text = await file.text();
      parseWorkflow(text);
      if (previous && previous !== text) {
        this.update(previous);
        this.warning.set(
          this.lang(
            '已有输入。请先清空或使用当前模板，再选择其他文件。',
            'Clear or use the current template before opening a different file.',
          ),
        );
        return;
      }
      this.update(text, !!previous);
      this.preview();
    } catch (e) {
      // Do not display a previous draft as if it came from the failed file.
      this.update('');
      if (previous) {
        this.recoverable.set(previous);
        this.changed.set(true);
      }
      this.showError(e);
    } finally {
      this.busy.set(false);
    }
  }
  protected recoverDraft() {
    this.update(this.recoverable());
    this.focusNext('[data-testid="wf-json"]');
  }
  protected pick(id: string) {
    const source = this.sources().find((v) => v.id === id);
    this.reset('export');
    if (source) {
      this.source.set(source);
      this.form.set(templateFrom(source, this.zh()));
    }
  }
  protected change<K extends keyof PortableWorkflow>(key: K, value: PortableWorkflow[K]) {
    const form = this.form();
    if (!form) return;
    this.form.set({ ...form, [key]: value });
    this.lastField = key === 'workflow' ? 'strategy' : key;
    this.changed.set(true);
    this.back();
  }
  protected list(key: ListField, text: string) {
    this.change(key, text === '' ? [] : text.split(/\r?\n/));
  }
  protected extract() {
    const source = this.source();
    if (!source) return;
    try {
      this.change('acceptance', criteriaForReview(source));
    } catch (e) {
      this.showError(e);
    }
  }
  private back() {
    this.invalid.set('');
    this.ack.set('');
    this.result.set(null);
    this.warning.set('');
    this.notice.set('');
    this.discard.set(false);
  }
  protected preview() {
    this.back();
    try {
      const importing = this.mode() === 'import';
      const form = this.form();
      if (!importing && (!form || !this.source())) return;
      const clean = importing
        ? parseWorkflow(this.raw())
        : parseWorkflow(
            JSON.stringify({
              ...form,
              steps: form!.steps.filter((x) => x.trim()),
              commands: form!.commands.filter((x) => x.trim()),
              acceptance: form!.acceptance.filter((x) => x.trim()),
            }),
          );
      const json = serializeWorkflow(clean);
      const field = importing ? 'json' : this.lastField;
      const input = this.host.nativeElement.querySelector<HTMLTextAreaElement | HTMLInputElement>(
        '[data-testid="wf-' + field + '"]',
      );
      this.caret =
        input &&
        (!importing || input.value === this.raw()) &&
        input.selectionStart != null &&
        input.selectionEnd != null
          ? [input.selectionStart, input.selectionEnd]
          : undefined;
      this.result.set({
        json,
        task: previewTask(clean, this.zh()),
        source: importing ? undefined : this.source()!,
      });
      if (importing && this.targets().length === 1) this.targetId.set(this.targets()[0].id);
      this.focusNext('section');
    } catch (e) {
      this.showError(e, true);
    }
  }
  protected async confirm() {
    const data = this.result(),
      token = this.token();
    if (this.busy() || !data || !token || token !== this.ack()) return;
    const msg = this.lang;
    this.ack.set('');
    this.busy.set(true);
    this.notice.set('');
    this.warning.set('');
    try {
      if (data.source) {
        const save = this.save();
        if (save && !(await save(data.json))) return;
        this.changed.set(false);
        this.notice.set(
          save
            ? msg('已保存模板，未对外发送。', 'Workflow saved locally. Nothing was sent.')
            : msg(
                '已生成 JSON。请复制下方内容保存为 .json 文件。',
                'JSON is ready. Copy it into a .json file.',
              ),
        );
      } else {
        const id = await this.draft()({
          task: data.task,
          target: this.targetId(),
          agent: this.agentId(),
        });
        this.reset();
        if (id && !this.fleet()) {
          this.createdTask.set(id);
          this.focusNext('[data-testid="wf-open-task"]');
        }
        this.notice.set(
          msg(
            '待办已创建。运行前请在任务看板核对内容和权限。',
            'Created a pending task. Review the text and permissions on the task board before starting.',
          ),
        );
      }
    } catch (e) {
      this.warning.set(
        data.source
          ? msg(
              '无法保存模板。请核对目标文件后重试。',
              'Could not save. Check the destination and retry.',
            )
          : msg(
              '项目或看板有变化。请核对是否已经创建，再重试。',
              'The project or board changed. Check for an existing draft before retrying.',
            ),
      );
    } finally {
      this.busy.set(false);
    }
  }
  protected async copy(box: HTMLTextAreaElement) {
    box.focus();
    box.select();
    try {
      await navigator.clipboard.writeText(box.value);
      this.notice.set(this.lang('已复制模板 JSON。', 'Workflow JSON copied.'));
    } catch {
      this.notice.set(
        this.lang(
          '已选中，请用系统复制快捷键。',
          'Selected the text. Use your system copy shortcut.',
        ),
      );
    }
  }
  private showError(e: unknown, editing = false) {
    const l = this.lang;
    const { field, item, offset } = e instanceof WorkflowError ? e.location : {};
    const importing = this.mode() === 'import';
    const name =
      field &&
      {
        format: 'format',
        version: 'version',
        title: l('公开标题', 'Public title'),
        workflow: l('工作流建议', 'Workflow'),
        goal: l('目标', 'Goal'),
        steps: l('步骤', 'Steps'),
        commands: l('参考命令', 'Commands'),
        acceptance: l('验收标准', 'Acceptance criteria'),
        stopIf: l('停止条件', 'Stop condition'),
        access: l('申请权限', 'Access'),
        network: l('网络', 'Network'),
      }[field];
    let location = name ? name + (item ? l('第 ' + item + ' 项', ' item ' + item) : '') : '';
    if (importing && name && field !== name) location += ' (' + field + ')';
    if (editing && importing && offset != null) {
      const before = this.raw().slice(0, offset);
      const line = before.split('\n').length;
      const column = offset - before.lastIndexOf('\n');
      location = l(`第 ${line} 行，第 ${column} 列`, `Line ${line}, column ${column}`);
    }
    const message = {
      format: l(
        '无法读取。请选择 Termexo 工作流 JSON，检查格式和多余字段。',
        'Choose a Termexo workflow JSON file. Check formatting and unexpected fields.',
      ),
      version: l(
        '暂不支持此格式版本。请使用第 1 版。',
        'Unsupported version. Use workflow format 1.',
      ),
      size: l(
        '模板最多 24 KiB。每组最多 12 行，步骤和条件每行 400 字，命令每行 300 字。',
        'Limit the file to 24 KiB, each list to 12 lines, steps and criteria to 400 characters, and commands to 300.',
      ),
      private: l(
        '发现疑似凭据、地址、路径或隐藏字符。请脱敏后再试。',
        'Remove possible credentials, addresses, paths or invisible characters and try again.',
      ),
      command: l(
        '每行只写一条简单命令，不支持脚本串联、变量、重定向或提权。',
        'Use a simple command per line. No chaining, variables, redirection or privilege changes.',
      ),
      incomplete: l(
        '请填写标题、目标、步骤、验收标准和停止条件。',
        'Fill in a title, goal, steps, acceptance criteria and a stop condition.',
      ),
    }[e instanceof WorkflowError ? e.problem : 'format'];
    this.warning.set(
      location
        ? location +
            ' · ' +
            (offset != null
              ? l('请检查 JSON 语法。', 'Check JSON syntax.')
              : e instanceof WorkflowError && e.problem === 'incomplete'
                ? l('请填写此项。', 'Complete this field.')
                : message)
        : message,
    );
    if (!editing) return;
    const editor = importing ? 'json' : field;
    if (!editor) return;
    this.invalid.set(editor);
    let start = offset;
    if (importing && field) {
      start = fieldOffset(this.raw(), field, item);
    } else if (
      !importing &&
      item &&
      (field === 'steps' || field === 'commands' || field === 'acceptance')
    ) {
      // The preview drops empty lines. Map the item number back to the original editor.
      const lines = this.form()?.[field] ?? [];
      let ordinal = 0;
      const index = lines.findIndex((s) => !!s.trim() && ++ordinal === item);
      if (index >= 0) start = lines.slice(0, index).reduce((n, s) => n + s.length + 1, 0);
    }
    this.focusEditor(editor, start == null ? undefined : [start, start]);
  }
}
