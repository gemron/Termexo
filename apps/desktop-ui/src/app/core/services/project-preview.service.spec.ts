import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStateService } from './app-state.service';
import { ProjectPreviewService } from './project-preview.service';
import { remoteBridgeClient } from './remote-bridge-client';

const invoke = vi.fn();

describe('ProjectPreviewService', () => {
  let service: ProjectPreviewService;
  const state = {
    workspaces: () => [{ id: 'w', projectPath: 'D:/项目' }],
    activeWorkspace: () => ({ id: 'w' }),
  };
  beforeEach(() => {
    vi.resetAllMocks();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = { invoke };
    TestBed.configureTestingModule({ providers: [{ provide: AppStateService, useValue: state }] });
    service = TestBed.inject(ProjectPreviewService);
  });
  it('revalidates project files in place and preserves the last successful snapshot on failure', async () => {
    const original = { path: 'D:/项目/doc.md', kind: 'markdown', content: 'v1', stamp: 's1', revision: 'r1' };
    invoke.mockResolvedValueOnce(original);
    const tab = await service.openFile('w', original.path, undefined, 7, 3);
    invoke.mockResolvedValueOnce(null);
    await tab.refreshFile();
    expect(invoke).toHaveBeenLastCalledWith('read_project_preview',
      { workspaceId: 'w', path: original.path, knownStamp: 's1' }, undefined);
    expect(tab.file()).toBe(original);
    expect(tab.loading()).toBe(false);
    invoke.mockRejectedValueOnce(new Error('file busy'));
    await tab.refreshFile();
    expect(tab.refreshError()).toBe('file busy');
    expect(tab.error()).toBe('');
    expect(tab.file()).toBe(original);
    const updated = { ...original, content: 'disk v2', stamp: 's2', revision: 'r2' };
    invoke.mockResolvedValueOnce(updated);
    await tab.refreshFile();
    expect(tab.file()).toBe(updated);
    expect(tab.refreshError()).toBe('');
    expect(tab.location()).toEqual({ line: 7, column: 3 });
  });

  it('coalesces concurrent checks, ignores late refreshes and never overwrites an editor', async () => {
    const original = { path: 'D:/other/doc.md', outsideProject: true, kind: 'markdown', content: 'v1', revision: 'r1' };
    invoke.mockResolvedValueOnce(original);
    const tab = await service.openUserPath('w', original.path);
    let resolve!: (value: unknown) => void;
    const delayed = () => new Promise(done => { resolve = done; });
    invoke.mockClear().mockImplementationOnce(delayed);
    const first = tab.refreshFile();
    await tab.refreshFile();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('read_local_preview',
      { workspaceId: 'w', path: original.path }, undefined);
    tab.editor.begin();
    tab.editor.change('my draft');
    resolve({ ...original, content: 'external', revision: 'r2' });
    await first;
    expect(tab.file()).toBe(original);
    expect(tab.editor.draft()).toBe('my draft');
    expect(tab.editor.pending()).toBeNull();
    invoke.mockClear();
    await tab.refreshFile();
    expect(invoke.mock.calls.some(([name]) => name === 'read_local_preview')).toBe(false);
    tab.editor.leave(() => undefined);
    await tab.editor.resolve('discard');
    invoke.mockImplementationOnce(delayed);
    const stale = tab.refreshFile();
    tab.openUrl('https://example.com');
    resolve({ ...original, content: 'wrong' });
    await stale;
    expect(tab.file()).toBeNull();
    expect(tab.url()).toMatch(/^https:\/\/example\.com/);
    invoke.mockClear();
    await tab.refreshFile();
    expect(invoke).not.toHaveBeenCalled();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
    document.querySelector('meta[name="termexo-remote"]')?.remove();
    vi.restoreAllMocks();
  });

  it('keeps an outside draft and its newer keystrokes across a slow save', async () => {
    const path = 'C:/worktrees/说明.md';
    invoke.mockResolvedValueOnce({
      path, kind: 'markdown', content: 'old', outsideProject: true, revision: 'r1',
    });
    const tab = await service.openUserPath('w', path);
    const editor = tab.editor;
    expect(editor.available()).toBe(true);
    editor.begin();
    editor.change('one');
    expect(tab.title()).toBe('● 说明.md');
    expect(service.unsaved()).toEqual([tab]);
    let complete!: (result: unknown) => void;
    invoke.mockReturnValueOnce(new Promise(resolve => complete = resolve));
    const write = editor.save();
    expect(invoke).toHaveBeenLastCalledWith('save_local_preview', {
      workspaceId: 'w', path, expectedRevision: 'r1', content: 'one',
    }, undefined);
    expect(service.saving()).toBe(true);
    expect(await editor.save()).toBe(false);
    service.close(tab.id);
    expect(tab.open()).toBe(true);
    editor.change('two');
    complete({ status: 'saved', revision: 'r2' });
    expect(await write).toBe(false);
    expect(tab.file()).toMatchObject({ content: 'one', revision: 'r2' });
    expect(editor.draft()).toBe('two');
    expect(editor.saved()).toBe(false);
    expect(editor.dirty()).toBe(true);
    invoke.mockResolvedValueOnce({ status: 'saved', revision: 'r3' });
    expect(await editor.save()).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('save_local_preview', {
      workspaceId: 'w', path, expectedRevision: 'r2', content: 'two',
    }, undefined);
    expect(tab.title()).toBe('说明.md');
    expect(service.unsaved()).toEqual([]);
  });

  it('protects dirty tabs from tree reuse, MCP navigation, failed saves and stale revisions', async () => {
    const path = 'D:/项目/a.ts';
    invoke.mockResolvedValueOnce({ path, kind: 'text', content: 'a', revision: 'r1' });
    await service.openFromTree('w', path);
    const tab = service.activeTab()!;
    tab.editor.begin();
    tab.editor.change('new');
    await expect(service.openFile('w', 'b', undefined, 1, 1, tab.id)).rejects.toThrow(/未保存/);
    expect(() => service.openUrl('https://example.org', 'w', tab.id)).toThrow(/未保存/);
    invoke.mockResolvedValueOnce({ path: 'D:/项目/b.ts', kind: 'text', content: 'b', revision: 'r2' });
    await service.openFromTree('w', 'D:/项目/b.ts');
    expect(service.tabs()).toHaveLength(2);
    expect(service.activeTab()).not.toBe(tab);
    tab.close();
    expect(service.activeTab()).toBe(tab);
    expect(tab.editor.pending()).toBeTruthy();
    await tab.editor.resolve('cancel');
    expect(tab.open()).toBe(true);
    expect(tab.editor.pending()).toBeNull();
    invoke.mockRejectedValueOnce(new Error('no permission'));
    tab.close();
    await tab.editor.resolve('save');
    expect(tab.editor.error()).toBe('no permission');
    expect(tab.editor.pending()).toBeNull();
    invoke.mockResolvedValueOnce({ status: 'conflict' });
    tab.close();
    await tab.editor.resolve('save');
    expect(tab.open()).toBe(true);
    expect(tab.editor.conflict()).toBe(true);
    expect(tab.editor.draft()).toBe('new');
    expect(tab.file()?.content).toBe('a');
    tab.close();
    await tab.editor.resolve('discard');
    expect(tab.open()).toBe(false);
    expect(service.unsaved()).toHaveLength(0);
    expect(invoke.mock.calls.filter(([name]) => name === 'save_local_preview')).toHaveLength(2);
  });

  it('shares a dirty flag only on transitions across all tabs and clears it after closing', async () => {
    const tabs = [service.createTab('w'), service.createTab('w')];
    TestBed.tick();
    for (const tab of tabs) {
      tab.file.set({ path: 'a', kind: 'text', content: '', mime: 'text/plain', revision: 'r' });
      tab.editor.begin();
      tab.editor.change('private draft');
      TestBed.tick();
    }
    tabs[0].editor.change('');
    TestBed.tick();
    expect(invoke.mock.calls).toEqual([['set_preview_dirty', { dirty: true }, undefined]]);
    tabs[1].close();
    invoke.mockResolvedValueOnce({ status: 'saved', revision: 'next' });
    await tabs[1].editor.resolve('save');
    TestBed.tick();
    expect(tabs[1].open()).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('set_preview_dirty', { dirty: false }, undefined);
  });

  it('keeps remote viewers, media and files without a writable revision read-only', async () => {
    const tab = service.createTab('w');
    const text = { path: 'a.txt', kind: 'text' as const, content: '', mime: 'text/plain' };
    tab.file.set(text);
    expect(tab.editor.available()).toBe(false);
    tab.file.set({ ...text, kind: 'image', revision: 'r' });
    expect(tab.editor.available()).toBe(false);
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '1', secure: true });
    document.head.append(marker);
    tab.file.set({ ...text, revision: 'r' });
    tab.editor.begin();
    expect(tab.editor.editing()).toBe(false);
    expect(await tab.editor.save()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('allows explicit desktop file clicks but never lends that access to MCP reusing a tab', async () => {
    const path = 'C:\\Users\\Demo\\.claude\\CLAUDE.md';
    invoke.mockResolvedValueOnce({
      path,
      kind: 'markdown',
      content: 'hello',
      outsideProject: true,
      usedContinuation: true,
    });
    const tab = await service.openUserPath('w', path.slice(0, -3), {
      continuation: { path, line: 4, column: 7 },
    });
    expect(invoke).toHaveBeenCalledWith(
      'read_local_preview',
      {
        workspaceId: 'w',
        path: path.slice(0, -3),
        continuedPath: path,
      },
      undefined,
    );
    expect(tab.file()?.outsideProject).toBe(true);
    expect(tab.location()).toEqual({ line: 4, column: 7 });
    invoke.mockRejectedValueOnce('outside');
    await expect(service.openFile('w', path, undefined, 1, 1, tab.id)).rejects.toBe('outside');
    expect(invoke).toHaveBeenLastCalledWith(
      'read_project_preview',
      { workspaceId: 'w', path },
      undefined,
    );
    expect(tab.file()).toBeNull();
  });

  it('lists an explicitly opened desktop directory and clears it on return to project files', async () => {
    const path = '/Users/test/.claude';
    invoke.mockResolvedValueOnce({ path, kind: 'directory', outsideProject: true });
    invoke.mockResolvedValueOnce({ path, outsideProject: true, entries: [], truncated: false });
    const tab = await service.openUserPath('w', path);
    expect(invoke).toHaveBeenLastCalledWith(
      'list_local_preview_directory',
      { workspaceId: 'w', path },
      undefined,
    );
    expect(tab.directory()?.outsideProject).toBe(true);
    invoke.mockResolvedValueOnce({ path: 'D:/项目/a.ts', kind: 'text', content: 'ok' });
    await service.openUserPath('w', 'a.ts', { tab });
    expect(invoke).toHaveBeenLastCalledWith(
      'read_project_preview',
      { workspaceId: 'w', path: 'a.ts' },
      undefined,
    );
    expect(tab.directory()).toBeNull();
    expect(tab.file()?.content).toBe('ok');
  });

  it('resolves local home paths separately and keeps ordinary project clicks on the project API', async () => {
    const workingDirectory = 'D:/项目';
    invoke.mockResolvedValue({ kind: 'text', path: 'file', content: 'example' });
    await service.openUserPath('w', '~/.claude/CLAUDE.md', { workingDirectory });
    await service.openUserPath('w', 'src/index.ts', { workingDirectory });
    await service.openUserPath('w', 'd:\\项目\\docs\\readme.md');
    await service.openUserPath('w', '../shared/README.md', { workingDirectory });
    expect(invoke.mock.calls.map(([name, { path }]) => [name, path])).toEqual([
      ['read_local_preview', '~/.claude/CLAUDE.md'],
      ['read_project_preview', 'D:/项目/src/index.ts'],
      ['read_project_preview', 'd:\\项目\\docs\\readme.md'],
      ['read_local_preview', 'D:/项目/../shared/README.md'],
    ]);
  });

  it('ignores a delayed outside directory response after the user opens a project file', async () => {
    const tab = service.createTab('w');
    let resolve!: (directory: unknown) => void;
    invoke.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    const pending = tab.browse('w', 'C:/old', 'user');
    invoke.mockResolvedValueOnce({ path: 'D:/项目/src/main.ts', kind: 'text', content: 'ok' });
    await service.openUserPath('w', 'src/main.ts', { tab });
    resolve({ path: 'C:/old', outsideProject: true, entries: [], truncated: false });
    await pending;
    expect(tab.directory()).toBeNull();
    expect(tab.listing()).toBe(false);
    expect(tab.file()?.content).toBe('ok');
  });

  it('lists sibling choices without navigating the current tab or clearing its selection', async () => {
    const path = 'D:/项目/main.ts';
    invoke.mockResolvedValueOnce({ path, kind: 'text', content: 'demo' });
    const tab = await service.openFile('w', path, undefined, 7, 4);
    for (const [directory, command] of [
      ['D:/项目', 'list_project_directory'],
      ['C:/shared', 'list_local_preview_directory'],
    ]) {
      invoke.mockResolvedValueOnce({ path: directory, entries: [], truncated: false });
      await service.listPathOptions('w', directory);
      expect(invoke).toHaveBeenLastCalledWith(command, { workspaceId: 'w', path: directory }, undefined);
    }
    expect(service.activeTab()).toBe(tab);
    expect(tab.file()?.path).toBe(path);
    expect(tab.location()).toEqual({ line: 7, column: 4 });
    expect(tab.directory()).toBeNull();
    expect(tab.error()).toBe('');
  });

  it('keeps absolute paths project-scoped on a remote client, even when a Tauri marker is present', async () => {
    const marker = document.createElement('meta');
    marker.name = 'termexo-remote';
    marker.content = JSON.stringify({ version: '0.30.0', secure: true });
    document.head.append(marker);
    const remote = vi.spyOn(remoteBridgeClient(), 'invoke').mockRejectedValue('outside');
    await expect(service.openUserPath('w', '/home/user/.claude/CLAUDE.md')).rejects.toBe('outside');
    await service.browse('w', '/home/user', 'user');
    await expect(service.listPathOptions('w', '/home/user')).rejects.toBe('outside');
    expect(remote.mock.calls.map(([command]) => command)).toEqual([
      'read_project_preview',
      'list_project_directory',
      'list_project_directory',
    ]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reuses an existing file at its current line and preserves manually opened tabs', async () => {
    invoke.mockImplementation((_name, {path}) => Promise.resolve({ path, kind: 'text', content: 'text', mime: 'text/plain' }));
    const pinned = await service.openFile('w', 'D:/项目/a.ts', undefined, 34, 6);
    const web = service.openUrl('https://example.com/', 'w');
    await service.openFromTree('w', 'D:/项目/a.ts');
    expect(service.activeTab()).toBe(pinned);
    expect(service.location()).toEqual({ line: 34, column: 6 });
    expect(invoke).toHaveBeenCalledTimes(1);
    await service.openFromTree('w', 'D:/项目/b.ts');
    const tree = service.activeTab()!;
    await service.openFromTree('w', 'D:/项目/c.ts');
    expect(service.activeTab()).not.toBe(tree);
    expect(tree.file()?.path).toBe('D:/项目/b.ts');
    await service.openFromTree('w', 'D:/项目/b.ts');
    expect(service.activeTab()).toBe(tree);
    expect(pinned.file()?.path).toBe('D:/项目/a.ts');
    expect(web.url()).toBe('https://example.com/');
    await service.openFromTree('w', 'D:/项目/c.ts', true);
    expect(service.tabs()).toHaveLength(5);
    expect(service.activeTab()).not.toBe(tree);
    tree.openUrl('https://example.org/', 'w');
    await service.openFromTree('w', 'D:/项目/d.ts');
    expect(tree.url()).toBe('https://example.org/');
    expect(service.tabs()).toHaveLength(6);
  });

  it('keeps outside-directory files in separate editable tabs without weakening tree access', async () => {
    invoke.mockImplementation((_command, { path }) => Promise.resolve({
      path, kind: 'text', content: 'sample', outsideProject: true, revision: 'r1',
    }));
    await service.openFromDirectory('w', 'C:/other/first.txt');
    const first = service.activeTab()!;
    expect(first.editor.editing()).toBe(true);
    first.editor.change('keep');
    await service.openFromDirectory('w', 'C:/other/second.txt');
    expect(service.tabs()).toHaveLength(2);
    expect(invoke.mock.calls[1][0]).toBe('read_local_preview');
    await service.openFromDirectory('w', 'C:/other/first.txt');
    expect(service.activeTab()).toBe(first);
    expect(first.editor.draft()).toBe('keep');
    await service.openFromTree('w', 'C:/other/third.txt');
    expect(invoke.mock.calls[2][0]).toBe('read_project_preview');
  });

  it('reads relative terminal paths against their working directory, preserving requested line/column', async () => {
    vi.mocked(invoke).mockResolvedValue({
      path: 'D:/项目/web/src/main.ts',
      kind: 'text',
      content: 'code',
      mime: 'text/plain',
    });
    await service.openFile('w', 'src/main.ts', 'D:/项目/web', 12, 3);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'read_project_preview',
      {
        workspaceId: 'w',
        path: 'D:/项目/web/src/main.ts',
      },
      undefined,
    );
    expect(service.file()?.path).toBe('D:/项目/web/src/main.ts');
    expect(service.location()).toEqual({ line: 12, column: 3 });
  });

  it('sends the continued path to the host and uses its position when the host resolves it', async () => {
    invoke.mockResolvedValue({
      path: 'D:/项目/Output/install-x64.exe',
      kind: 'unsupported',
      mime: 'application/octet-stream',
      content: '',
      usedContinuation: true,
    });
    await service.openFile('w', 'Output/install-', 'D:/项目', 1, 1, undefined, {
      path: 'Output/install-x64.exe', line: 12, column: 7,
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('read_project_preview', {
      workspaceId: 'w', path: 'D:/项目/Output/install-', continuedPath: 'D:/项目/Output/install-x64.exe',
    }, undefined);
    expect(service.file()?.path).toBe('D:/项目/Output/install-x64.exe');
    expect(service.location()).toEqual({ line: 12, column: 7 });
    expect(service.failedPath()).toBe('');
  });

  it('rejects unknown workspaces before any host read', async () => {
    await expect(service.openFile('missing', 'file.txt')).rejects.toThrow('项目不存在');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not replace a newer web preview with an older file response and cancels loading on close', async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = service.openFile('w', 'src/old.ts');
    service.openUrl('http://localhost:3000', 'w');
    resolve({ path: 'D:/项目/src/old.ts', kind: 'text', content: 'old', mime: 'text/plain' });
    await pending;
    expect(service.url()).toBe('http://localhost:3000/');
    expect(service.file()).toBeNull();
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    const second = service.openFile('w', 'src/new.ts');
    const closed = service.activeTab()!;
    service.close(closed.id);
    expect(closed.loading()).toBe(false);
    finish({ path: 'new.ts', kind: 'text', content: 'new', mime: 'text/plain' });
    await second;
    expect(service.open()).toBe(true);
    expect(service.tabs()).not.toContain(closed);
    expect(closed.file()).toBeNull();
    expect(service.file()).toBeNull();
  });

  it('retains independent files, positions and directories, and reuses only an explicitly targeted tab', async () => {
    invoke.mockResolvedValueOnce({
      path: 'D:/项目/one.ts',
      kind: 'text',
      content: 'one',
      mime: 'text/plain',
    });
    const first = await service.openFile('w', 'one.ts', undefined, 3, 2);
    invoke.mockResolvedValueOnce({
      path: 'D:/项目/two.ts',
      kind: 'text',
      content: 'two',
      mime: 'text/plain',
    });
    const second = await service.openFile('w', 'two.ts');
    expect(service.tabs()).toHaveLength(2);
    expect(first.file()?.content).toBe('one');
    expect(first.location()).toEqual({ line: 3, column: 2 });
    expect(second.file()?.content).toBe('two');
    const activation = service.activation();
    invoke.mockResolvedValueOnce({ path: 'D:/项目/docs', entries: [], truncated: false });
    await first.browse('w', 'docs');
    expect(first.directory()?.path).toBe('D:/项目/docs');
    expect(second.directory()).toBeNull();
    expect(service.activeTab()?.id).toBe(second.id);
    expect(service.activation()).toBe(activation);
    service.openUrl('https://example.com', 'w', first.id);
    expect(service.tabs()).toHaveLength(2);
    expect(service.activeTab()?.id).toBe(first.id);
    expect(second.file()?.content).toBe('two');
    expect(() => service.openUrl('https://example.com', 'w', 'missing')).toThrow('预览标签不存在');
  });

  it('does not change the active tab when another tab is closed', () => {
    const first = service.openUrl('https://example.com', 'w');
    const second = service.openUrl('https://example.org', 'w');
    const activation = service.activation();
    service.close(first.id);
    expect(service.activeTab()?.id).toBe(second.id);
    expect(service.activation()).toBe(activation);
    expect(second.url()).toBe('https://example.org/');
  });

  it('selects the adjacent preview when the active tab closes', () => {
    const first = service.openUrl('https://example.com/1', 'w');
    const second = service.openUrl('https://example.com/2', 'w');
    const third = service.openUrl('https://example.com/3', 'w');
    service.activate(first.id);
    service.close(first.id);
    expect(service.activeTab()?.id).toBe(second.id);
    service.close(second.id);
    expect(service.activeTab()?.id).toBe(third.id);
  });

  it('ignores a directory response and its errors after the same tab navigates to a webpage', async () => {
    let reject!: (error: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const tab = service.createTab('w');
    const pending = tab.browse('w', 'src');
    tab.openUrl('http://localhost:3000', 'w');
    expect(tab.listing()).toBe(false);
    reject(new Error('late error'));
    await pending;
    expect(tab.url()).toBe('http://localhost:3000/');
    expect(tab.error()).toBe('');
    expect(tab.directory()).toBeNull();
  });

  it('navigates directories from terminal links and surfaces read failures with an external-open path', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      path: 'D:/项目/docs',
      kind: 'directory',
      content: '',
      mime: '',
    });
    vi.mocked(invoke).mockResolvedValueOnce({
      path: 'D:/项目/docs',
      entries: [],
      truncated: false,
    });
    await service.openFile('w', 'docs');
    expect(service.directory()?.path).toBe('D:/项目/docs');
    expect(service.loading()).toBe(false);
    vi.mocked(invoke).mockRejectedValueOnce('文件超过限制');
    await expect(service.openFile('w', 'huge.pdf')).rejects.toBe('文件超过限制');
    expect(service.error()).toContain('文件超过限制');
    expect(service.failedPath()).toBe('huge.pdf');
    expect(
      vi
        .mocked(invoke)
        .mock.calls.every(([name]) =>
          ['read_project_preview', 'list_project_directory'].includes(name),
        ),
    ).toBe(true);
  });
});
