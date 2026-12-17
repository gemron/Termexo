import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommonActionsDialogComponent } from './common-actions-dialog';
import { CommonActionsService } from '../core/services/common-actions.service';
import type { CommonAction, Workspace } from '../core/models/workspace.models';
import { DirectoryPickerService } from '../core/services/directory-picker.service';

describe('common action review and editing', () => {
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn().mockResolvedValue(undefined);
  const actions = {
    reviews: signal<Record<string, unknown>>({}),
    busy: signal(new Set()),
    save: vi.fn(),
    run: vi.fn(),
    confirm: vi.fn(),
    editSuggestion: vi.fn(),
    discard: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn(),
    reorder: vi.fn(),
    setPinned: vi.fn(),
  };
  beforeEach(() => {
    localStorage.removeItem('termexo.common-actions.layout.v1');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    actions.reviews.set({});
    actions.busy.set(new Set());
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [{ provide: CommonActionsService, useValue: actions }],
    });
  });
  afterEach(() => {
    localStorage.removeItem('termexo.common-actions.layout.v1');
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });
  function create(patch: Partial<Workspace> = {}) {
    const fixture = TestBed.createComponent(CommonActionsDialogComponent);
    fixture.componentRef.setInput('workspace', {
      id: 'w',
      name: '项目',
      projectPath: 'D:/project',
      terminals: [],
      commonActions: [
        { id: 'a', name: '前端', command: 'npm run dev', workingDirectory: 'D:/project' },
      ],
      ...patch,
    });
    fixture.detectChanges();
    return fixture;
  }

  it('offers pinning directly in both layouts and hides it for a read-only session', async () => {
    const fixture = create();
    const root: HTMLElement = fixture.nativeElement;
    const pin = () => root.querySelector<HTMLButtonElement>('.pin-action');
    expect(pin()?.getAttribute('aria-pressed')).toBe('false');
    pin()!.click();
    await fixture.whenStable();
    expect(actions.setPinned).toHaveBeenCalledWith('w', 'a', true);
    root.querySelectorAll<HTMLButtonElement>('.layout-switch button')[1].click();
    fixture.detectChanges();
    expect(pin()).toBeTruthy();
    fixture.componentRef.setInput('readOnly', true);
    fixture.detectChanges();
    expect(pin()).toBeNull();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('defaults to names and actions, preserves the query and remembers an explicit layout locally', () => {
    const fixture = create();
    const root: HTMLElement = fixture.nativeElement;
    const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
    const [compact, details] = root.querySelectorAll<HTMLButtonElement>('.layout-switch button');
    search.value = 'npm run dev';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(compact.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.saved-action strong')?.textContent).toBe('前端');
    expect(root.querySelector('.saved-action .run')).toBeTruthy();
    expect(root.querySelector('.saved-action :is(code,.card-details,.action-status,.category-icon,.sort-handle)')).toBeNull();
    details.click();
    fixture.detectChanges();
    expect(root.querySelector('.command-line code')?.textContent).toBe('npm run dev');
    expect(search.value).toBe('npm run dev');
    expect(details.getAttribute('aria-pressed')).toBe('true');
    fixture.destroy();
    const reopened = create();
    expect(reopened.nativeElement.querySelector('.command-line')).toBeTruthy();
    reopened.nativeElement.querySelector('.layout-switch button').click();
    reopened.detectChanges();
    expect(reopened.nativeElement.querySelector('.command-line')).toBeNull();
    expect(actions.save).not.toHaveBeenCalled();
  });

  const sortable = ['one', 'two', 'three'].map((id) => ({
    id, name: id, command: 'build ' + id, workingDirectory: 'D:/project',
    description: id === 'two' ? '' : 'visible',
  }));

  it('sends only the filtered order for keyboard moves, and never moves a row in view-only mode', async () => {
    const fixture = create({ commonActions: sortable });
    const root: HTMLElement = fixture.nativeElement;
    const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'visible';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const handle = root.querySelector<HTMLButtonElement>('.sort-handle')!;
    handle.focus();
    const key = (key: string) => handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    key('ArrowUp');
    expect(actions.reorder).not.toHaveBeenCalled();
    key('ArrowDown');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(actions.reorder).toHaveBeenCalledExactlyOnceWith('w', ['one', 'three'], 'one', 'three');
    expect(root.querySelector('[role=status]')?.textContent).toContain('筛选结果的第 2 位');
    expect(handle.classList.contains('order-saved')).toBe(true);
    expect(root.querySelector('.notice.success')).toBeNull();
    expect(actions.run).not.toHaveBeenCalled();
    actions.busy.set(new Set(['w']));
    fixture.detectChanges();
    expect(handle.disabled).toBe(true);
    key('End');
    expect(actions.reorder).toHaveBeenCalledTimes(1);
    actions.busy.set(new Set());
    fixture.componentRef.setInput('readOnly', true);
    fixture.detectChanges();
    expect(root.querySelector('.sort-handle')).toBeNull();
    expect(root.querySelectorAll('.copy-command')).toHaveLength(2);
  });

  it('commits one pointer drop and cancels short, escaped, lost or stale touch gestures', async () => {
    const fixture = create({ commonActions: sortable });
    const root: HTMLElement = fixture.nativeElement;
    const grip = root.querySelector<HTMLButtonElement>('.sort-handle')!;
    const first = root.querySelector<HTMLElement>('.saved-action')!;
    const target = root.querySelectorAll<HTMLElement>('.saved-action')[2];
    const previous = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
    grip.setPointerCapture = vi.fn();
    const pointer = (type: string, y: number, pointerId = 3) =>
      grip.dispatchEvent(new PointerEvent(type, {
        bubbles: true, button: 0, pointerId, pointerType: 'touch', clientY: y, isPrimary: true,
      }));
    try {
      pointer('pointerdown', 10);
      pointer('pointermove', 12);
      pointer('pointerup', 12);
      for (const cancel of ['lostpointercapture', 'pointercancel', 'Escape']) {
        pointer('pointerdown', 10);
        pointer('pointermove', 90);
        expect(first.classList.contains('is-dragging')).toBe(true);
        if (cancel === 'Escape') grip.dispatchEvent(new KeyboardEvent('keydown', { key: cancel, bubbles: true }));
        else pointer(cancel, 90);
        pointer('pointerup', 90);
        expect(first.classList.contains('is-dragging')).toBe(false);
      }
      pointer('pointerdown', 10);
      pointer('pointermove', 80);
      actions.busy.set(new Set(['w']));
      fixture.detectChanges();
      pointer('pointerup', 80);
      actions.busy.set(new Set());
      fixture.detectChanges();
      expect(actions.reorder).not.toHaveBeenCalled();
      pointer('pointerdown', 10);
      pointer('pointermove', 90);
      pointer('pointerup', 90, 7);
      expect(actions.reorder).not.toHaveBeenCalled();
      pointer('pointerup', 90);
      await fixture.whenStable();
      expect(actions.reorder).toHaveBeenCalledExactlyOnceWith('w', ['one', 'two', 'three'], 'one', 'three');
      expect(first.classList.contains('is-dragging')).toBe(false);
      expect(actions.run).not.toHaveBeenCalled();
    } finally {
      if (previous) Object.defineProperty(document, 'elementFromPoint', previous);
      else Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('previews a duplicate before saving and identifies the retained entry after merging', async () => {
    const fixture = create({ commonActions: sortable });
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('[title=编辑]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const command = root.querySelector<HTMLInputElement>('[name=command]')!;
    const directory = root.querySelector<HTMLInputElement>('[name=directory]')!;
    directory.value = '  d:\\project\\ ';
    directory.dispatchEvent(new Event('input'));
    command.value = ' build two ';
    command.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelector('.merge-hint')?.textContent).toContain('与“two”相同');
    const submit = root.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(submit.textContent).toContain('确认合并');
    actions.save.mockResolvedValueOnce('two');
    submit.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.notice.success')?.textContent).toContain('保留“two”');
    expect(actions.run).not.toHaveBeenCalled();
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('clears the final suggestion variable and reports how many selected duplicates were skipped', async () => {
    actions.reviews.set({ w: { waiting: false, suggestions: [
      { ...sortable[0], selected: true, environment: { PORT: '4300' } },
      { ...sortable[1], selected: true },
    ] } });
    const fixture = create();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('.suggestion button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    root.querySelector<HTMLButtonElement>('[aria-label="移除环境变量 1"]')!.click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(actions.editSuggestion).toHaveBeenCalledWith('w', 'one', expect.objectContaining({ environment: {} }));
    actions.confirm.mockResolvedValueOnce(1);
    root.querySelector<HTMLButtonElement>('.review-footer button.primary')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.notice.success')?.textContent).toContain('跳过 1 项重复操作');
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('shows AI-provided directories and environment values for review and pre-fills them when editing', async () => {
    actions.reviews.set({ w: { waiting: false, suggestions: [
      { id: 'ai-web', name: 'Web', command: 'pnpm dev', workingDirectory: 'D:/project/apps/web',
        environment: { NODE_ENV: 'development', PORT: '4300', EMPTY: '' }, description: 'README and package.json', selected: true },
      { id: 'ai-build', name: 'Build', command: 'pnpm build', workingDirectory: 'D:/project', environment: {}, selected: true },
    ] } });
    const fixture = create();
    const suggestions = fixture.nativeElement.querySelectorAll('.suggestion') as NodeListOf<HTMLElement>;
    expect(suggestions[0].textContent).toContain('工作目录：D:/project/apps/web');
    expect(suggestions[0].querySelector('summary')?.textContent).toContain('3 个环境变量');
    expect(suggestions[0].querySelector('dl')?.textContent).toContain('development');
    expect(suggestions[0].querySelector('dl')?.textContent).toContain('4300');
    expect(suggestions[0].querySelector('dl')?.textContent).toContain('(空值)');
    expect(suggestions[1].textContent).toContain('继承主机环境');
    suggestions[0].querySelector('button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[name="directory"]').value).toBe('D:/project/apps/web');
    expect(fixture.nativeElement.querySelector('[aria-label="环境变量名 1"]').value).toBe('NODE_ENV');
    expect(fixture.nativeElement.querySelector('[aria-label="环境变量值 2"]').value).toBe('4300');
    fixture.nativeElement.querySelector('form.editor').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(actions.editSuggestion).toHaveBeenCalledWith('w', 'ai-web', expect.objectContaining({
      workingDirectory: 'D:/project/apps/web', environment: { NODE_ENV: 'development', PORT: '4300', EMPTY: '' },
    }));
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('edits environment key/value rows and saves them with the selected working directory', async () => {
    const original = { id: 'a', name: 'Dev', command: 'npm run dev', workingDirectory: 'D:/project',
      description: '', environment: { NODE_ENV: 'development' } };
    const fixture = create({ commonActions: [original] });
    fixture.nativeElement.querySelector('.layout-switch button:last-child').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.environment-summary').textContent).toContain('NODE_ENV');
    expect(fixture.nativeElement.querySelector('.environment-summary').textContent).not.toContain('development');
    const button = (text: string) => [...fixture.nativeElement.querySelectorAll('button')].find(
      (item) => (item as HTMLButtonElement).textContent?.trim() === text) as HTMLButtonElement;
    button('编辑').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const change = async (selector: string, value: string) => {
      const field = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      await fixture.whenStable();
    };
    await change('[name="directory"]', 'D:/project/web with spaces');
    button('添加环境变量').click();
    fixture.detectChanges();
    await fixture.whenStable();
    await change('[aria-label="环境变量名 2"]', 'PORT');
    await change('[aria-label="环境变量值 2"]', ' 4300 ');
    fixture.nativeElement.querySelector('form.editor').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(actions.save).toHaveBeenCalledWith('w', expect.objectContaining({
      workingDirectory: 'D:/project/web with spaces', environment: { NODE_ENV: 'development', PORT: ' 4300 ' },
    }));
    expect(original.environment).toEqual({ NODE_ENV: 'development' });
  });

  it('uses the directory picker to change the command working directory', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
    try {
      const picker = vi.spyOn(TestBed.inject(DirectoryPickerService), 'select').mockResolvedValue('D:/selected folder');
      const fixture = create();
      const buttons = () => [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
      buttons().find((button) => button.textContent?.trim() === '编辑')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      buttons().find((button) => button.textContent?.trim() === '选择文件夹')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(picker).toHaveBeenCalledWith('D:/project', '选择命令工作目录');
      expect(fixture.nativeElement.querySelector('[name="directory"]').value).toBe('D:/selected folder');
    } finally {
      Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      vi.restoreAllMocks();
    }
  });
  it('opens and focuses the editor above saved operations without saving or running', async () => {
    const fixture = create();
    const buttons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    buttons.find((b) => b.textContent?.trim() === '编辑')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const editor = fixture.nativeElement.querySelector('.editor') as HTMLElement;
    const saved = fixture.nativeElement.querySelector('.saved-action') as HTMLElement;
    expect(editor.compareDocumentPosition(saved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(editor.querySelector('input'));
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.run).not.toHaveBeenCalled();
  });
  it('disables confirmation when every suggestion is unchecked', () => {
    actions.reviews.set({
      w: {
        waiting: false,
        suggestions: [
          {
            id: 's',
            selected: false,
            name: '服务',
            command: 'run',
            workingDirectory: 'D:/project',
          },
        ],
      },
    });
    const fixture = create();
    const buttons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    const confirm = buttons.find((b) => b.textContent?.includes('确认添加'))!;
    expect(confirm.disabled).toBe(true);
    expect(confirm.textContent).toContain('0 项');
    expect(actions.confirm).not.toHaveBeenCalled();
  });

  it('shows only relevant controls on a new operation and stays open after starting one', async () => {
    const fixture = create();
    const terminal = vi.fn();
    fixture.componentInstance.terminalRequested.subscribe(terminal);
    const card = fixture.nativeElement.querySelector('.saved-action') as HTMLElement;
    const labels = [...card.querySelectorAll('.card-buttons button')].map((button) =>
      button.textContent?.trim(),
    );
    expect(labels.filter(Boolean)).toEqual(['启动', '编辑', '复用', '移除']);
    actions.run.mockResolvedValue('terminal-1');
    await (fixture.componentInstance as unknown as { run(id: string): Promise<void> }).run('a');
    fixture.detectChanges();
    expect(actions.run).toHaveBeenCalledWith('w', 'a', false);
    expect(terminal).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('已启动');
  });

  it('automatically displays results after waiting and opens editing only for the selected suggestion', async () => {
    actions.reviews.set({
      w: { requestId: 'r', terminalId: 'agent', waiting: true, suggestions: [] },
    });
    const fixture = create();
    const tabs = () =>
      [...fixture.nativeElement.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    tabs()[0].click();
    fixture.detectChanges();
    actions.reviews.set({
      w: {
        requestId: 'r',
        waiting: false,
        suggestions: [
          {
            id: 's',
            name: '测试',
            command: 'npm test',
            workingDirectory: 'D:/project',
            description: '',
            selected: true,
          },
        ],
      },
    });
    fixture.detectChanges();
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(
      fixture.nativeElement.querySelectorAll('.suggestion input:not([type="checkbox"])'),
    ).toHaveLength(0);
    fixture.nativeElement.querySelector('.suggestion button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const command = fixture.nativeElement.querySelector(
      '.editor input[name="command"]',
    ) as HTMLInputElement;
    command.value = 'pnpm test';
    command.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('.editor').dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(actions.editSuggestion).toHaveBeenCalledWith(
      'w',
      's',
      expect.objectContaining({ command: 'pnpm test' }),
    );
    expect(actions.save).not.toHaveBeenCalled();
  });

  it('combines text, category and runtime filters and can clear an empty result', async () => {
    const fixture = create({
      commonActions: [
        {
          id: 'dev',
          name: '前端服务',
          command: 'pnpm dev',
          workingDirectory: 'D:/project/web',
          description: '浏览器热更新',
          category: 'develop',
          terminalId: 't',
        },
        {
          id: 'test',
          name: '单元测试',
          command: 'pnpm test',
          workingDirectory: 'D:/project',
          description: '验证业务逻辑',
          category: 'test',
        },
      ],
      terminals: [
        { id: 't', commonActionId: 'dev', status: 'RUNNING' } as Workspace['terminals'][number],
      ],
    });
    const change = async (selector: string, value: string) => {
      const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await change('[aria-label="搜索常用操作"]', '热更新');
    expect(fixture.nativeElement.querySelectorAll('.saved-action')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.saved-action').textContent).toContain('前端服务');
    await change('[aria-label="按分类筛选"]', 'test');
    expect(fixture.nativeElement.querySelectorAll('.saved-action')).toHaveLength(0);
    const reset = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button) => (button as HTMLButtonElement).textContent?.trim() === '清除筛选',
    ) as HTMLButtonElement;
    reset.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('.saved-action')).toHaveLength(2);
    await change('[aria-label="按状态筛选"]', 'running');
    expect(fixture.nativeElement.querySelectorAll('.saved-action')).toHaveLength(1);
  });

  it('shows completed and failed results and keeps their consoles accessible', () => {
    const fixture = create({
      commonActions: [
        {
          id: 'a',
          name: '构建',
          command: 'build',
          workingDirectory: 'D:/project',
          description: '',
          terminalId: 'done',
        },
        {
          id: 'b',
          name: '测试',
          command: 'test',
          workingDirectory: 'D:/project',
          description: '',
          terminalId: 'failed',
        },
      ],
      terminals: [
        { id: 'done', commonActionId: 'a', status: 'COMPLETED' },
        { id: 'failed', commonActionId: 'b', status: 'FAILED' },
      ] as Workspace['terminals'],
    });
    fixture.nativeElement.querySelector('.layout-switch button:last-child').click();
    fixture.detectChanges();
    const cards = [...fixture.nativeElement.querySelectorAll('.saved-action')] as HTMLElement[];
    expect(cards[0].querySelector('.action-status')?.textContent).toContain('已完成');
    expect(cards[1].querySelector('.action-status')?.textContent).toContain('执行失败');
    expect(cards[1].querySelector('.failure-hint')).not.toBeNull();
    const consoleButton = [...cards[1].querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '控制台',
    )!;
    expect(consoleButton.disabled).toBe(false);
  });

  it('copies commands and reuses an action only as an unsaved draft', async () => {
    const fixture = create();
    fixture.nativeElement.querySelector('.copy-command').click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith('npm run dev');
    const reuse = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button) => (button as HTMLButtonElement).textContent?.trim() === '复用',
    ) as HTMLButtonElement;
    reuse.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const draft = (fixture.componentInstance as unknown as { editor(): CommonAction }).editor();
    expect(draft.name).toBe('前端 副本');
    expect(draft.id).not.toBe('a');
    expect(draft.terminalId).toBeUndefined();
    expect(actions.save).not.toHaveBeenCalled();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('filters active operations, keeps the console available and confirms removal separately', async () => {
    const fixture = create({
      commonActions: [
        { id: 'live', name: '前端', command: 'pnpm dev', workingDirectory: 'D:/project', description: '', terminalId: 't', environment: { MODE: 'staging' } },
        { id: 'test', name: '测试', command: 'pnpm test', workingDirectory: 'D:/project', description: '' },
      ],
      terminals: [{ id: 't', commonActionId: 'live', status: 'RUNNING' } as Workspace['terminals'][number]],
    });
    const element: HTMLElement = fixture.nativeElement;
    const click = (selector: string) => {
      element.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };
    const reveal = vi.fn();
    fixture.componentInstance.terminalRequested.subscribe(reveal);
    click('.quick-filters .running');
    expect(element.querySelectorAll('.saved-action')).toHaveLength(1);
    expect(element.querySelector('.card-buttons')?.textContent).not.toContain('启动');
    expect(element.querySelector('[aria-label=停止]')).toBeTruthy();
    expect(element.querySelector('[aria-label=重启]')).toBeTruthy();
    click('.card-buttons .run');
    expect(reveal).toHaveBeenCalledWith('t');
    click('.card-tools .danger');
    expect(actions.remove).not.toHaveBeenCalled();
    expect(element.querySelector('.remove-note')?.textContent).toContain('保留终端');
    click('.card-buttons > .danger');
    await fixture.whenStable();
    expect(actions.remove).toHaveBeenCalledExactlyOnceWith('w', 'live');
    expect(actions.stop).not.toHaveBeenCalled();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('preserves an edited draft on Escape and saves via keyboard without executing it', async () => {
    const fixture = create();
    const element: HTMLElement = fixture.nativeElement;
    element.querySelector<HTMLButtonElement>('[title=编辑]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const command = element.querySelector<HTMLInputElement>('input[name="command"]')!;
    command.focus();
    command.value = 'pnpm run dev';
    command.dispatchEvent(new Event('input', { bubbles: true }));
    command.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(element.querySelector('.editor-footer')?.textContent).toContain('放弃未保存');
    expect(actions.save).not.toHaveBeenCalled();
    element.querySelector<HTMLButtonElement>('.editor-footer button')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(document.activeElement).toBe(command));
    expect(command.value).toBe('pnpm run dev');
    command.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 's', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(actions.save).toHaveBeenCalledExactlyOnceWith('w', expect.objectContaining({ command: 'pnpm run dev' }));
    expect(element.querySelector('form.editor')).toBeNull();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it('surfaces a failed save without losing the draft and lets the same editor retry', async () => {
    const fixture = create();
    const element: HTMLElement = fixture.nativeElement;
    actions.save.mockRejectedValueOnce(new Error('磁盘不可写')).mockResolvedValueOnce(undefined);
    element.querySelector<HTMLButtonElement>('[title=编辑]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const form = element.querySelector('form.editor')!;
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(form.textContent).toContain('磁盘不可写');
    expect(form.querySelector<HTMLInputElement>('[name=name]')!.value).toBe('前端');
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(actions.save).toHaveBeenCalledTimes(2);
    expect(element.querySelector('form.editor')).toBeNull();
  });

  it('keeps search and command copying available to a viewer without write controls', async () => {
    const fixture = create();
    fixture.componentRef.setInput('readOnly', true);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.manual-actions, .recognition-tools, .sort-handle, .more-actions')).toBeNull();
    const controls = [...element.querySelectorAll<HTMLButtonElement>('.saved-action button')];
    expect(controls.map((button) => button.getAttribute('aria-label'))).toEqual(['复制 前端 的命令']);
    expect(element.querySelector('input[type=search]')).not.toBeNull();
    element.querySelector<HTMLButtonElement>('.copy-command')!.click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith('npm run dev');
  });
});
