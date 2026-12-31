import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { AppStateService } from '../core/services/app-state.service';
import { ProjectPreviewService } from '../core/services/project-preview.service';
import { ProjectFilesComponent } from './project-files';

describe('Project files', () => {
  let fixture: ComponentFixture<ProjectFilesComponent>;
  let root: HTMLElement;
  let anchor: HTMLButtonElement;
  const invoke = vi.fn();
  let preview: ProjectPreviewService;
  const workspace = { id: 'w', projectPath: '/project' };
  const folder = { name: 'src', path: '/project/src', directory: true };
  const file = { name: 'main.ts', path: '/project/src/main.ts', directory: false };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AppStateService,
          useValue: {
            workspaces: () => [workspace],
            activeWorkspace: () => workspace,
          },
        },
      ],
    });
    preview = TestBed.inject(ProjectPreviewService);
    fixture = TestBed.createComponent(ProjectFilesComponent);
    anchor = document.createElement('button');
    document.body.append(anchor);
    fixture.componentRef.setInput('anchor', anchor);
    fixture.componentRef.setInput('canDock', true);
    fixture.componentRef.setInput('workspaceId', 'w');
    fixture.componentRef.setInput('projectPath', '/project');
    fixture.detectChanges();
    root = fixture.nativeElement;
  });
  afterEach(() => {
    anchor.remove();
    vi.unstubAllGlobals();
  });

  async function show(mode: 'floating' | 'docked' = 'floating') {
    fixture.componentRef.setInput(mode, true);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.tree [role="status"]')).toBeNull();
    });
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function click(selector: string, waitForList = true) {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    fixture.detectChanges();
    if (waitForList) {
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(root.querySelector('.tree [role="status"]')).toBeNull();
      });
    }
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('references the folder in place and uses the same menu for a file on touch', async () => {
    invoke
      .mockResolvedValueOnce({ path: workspace.projectPath, entries: [folder] })
      .mockResolvedValueOnce({ path: folder.path, entries: [file] });
    const target = {
      id: 't',
      name: 'Claude',
      workspaceId: 'w',
      revision: 0,
      workingDirectory: '/project',
    };
    fixture.componentRef.setInput('target', target);
    const insert = vi.fn();
    fixture.componentInstance.insertRequested.subscribe(insert);
    await show('docked');
    const menu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 50,
    });
    root.querySelector('.entry')!.dispatchEvent(menu);
    fixture.detectChanges();
    expect(menu.defaultPrevented).toBe(true);
    expect(root.querySelector('.file-actions')?.textContent).toContain('@src/');
    await click('.file-actions .insert');
    expect(insert).toHaveBeenCalledExactlyOnceWith({
      target,
      file: { path: folder.path, directory: true },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    await click('.entry');
    root.querySelectorAll<HTMLButtonElement>('.more')[1].click();
    fixture.detectChanges();
    await click('.file-actions .insert');
    expect(insert).toHaveBeenLastCalledWith({
      target,
      file: { path: file.path, directory: false },
    });
    expect(preview.tabs()).toHaveLength(0);
  });

  it('lists only expanded folders and reuses its own preview tab', async () => {
    expect(invoke).not.toHaveBeenCalled();
    invoke
      .mockResolvedValueOnce({ path: '/project', entries: [folder] })
      .mockResolvedValueOnce({ path: folder.path, entries: [file] });
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);
    await show('docked');
    expect(invoke).toHaveBeenCalledTimes(1);
    await click('.entry');
    expect(invoke).toHaveBeenLastCalledWith(
      'list_project_directory',
      {
        workspaceId: 'w',
        path: folder.path,
      },
      undefined,
    );
    invoke.mockResolvedValueOnce({
      path: file.path,
      content: 'test',
      kind: 'text',
      mime: 'text/plain',
    });
    await click('.entry[title="/project/src/main.ts"]');
    await click('.entry[title="/project/src/main.ts"]');
    expect(preview.tabs()).toHaveLength(1);
    expect(preview.file()?.path).toBe(file.path);
    expect(dismissed).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(3);
    await click('.entry');
    expect(root.textContent).not.toContain('main.ts');
  });

  it('only dismisses the popover on a file pick and remembers expanded folders on reopening', async () => {
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);
    invoke
      .mockResolvedValueOnce({ path: workspace.projectPath, entries: [folder] })
      .mockResolvedValueOnce({ path: folder.path, entries: [file] })
      .mockResolvedValueOnce({ path: file.path, kind: 'text', content: '', mime: 'text/plain' });
    expect(root.querySelector('.panel')).toBeNull();
    await show();
    expect(root.querySelector('[role="dialog"]')).toBeTruthy();
    await click('.entry');
    expect(dismissed).not.toHaveBeenCalled();
    await click('[title="/project/src/main.ts"]');
    expect(dismissed).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('floating', false);
    fixture.detectChanges();
    expect(root.querySelector('.panel')).toBeNull();
    await show();
    expect(root.querySelector('[aria-selected="true"]')?.getAttribute('title')).toBe(file.path);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('offers distinct dock positions and keeps a keyboard menu inside the popover', async () => {
    invoke.mockResolvedValueOnce({ path: workspace.projectPath, entries: [folder] });
    fixture.componentRef.setInput('canDockRight', true);
    const right = vi.fn();
    const dismissed = vi.fn();
    fixture.componentInstance.pinRightRequested.subscribe(right);
    fixture.componentInstance.dismissed.subscribe(dismissed);
    await show();
    const entry = root.querySelector<HTMLButtonElement>('.entry')!;
    entry.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
    );
    fixture.detectChanges();
    expect(root.querySelector('.file-actions .insert:disabled')).toBeTruthy();
    root
      .querySelector('.file-actions')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(root.querySelector('.file-actions')).toBeNull();
    expect(document.activeElement).toBe(entry);
    expect(dismissed).not.toHaveBeenCalled();
    expect(root.querySelector('.pin')).toBeTruthy();
    await click('.pin-right');
    expect(right).toHaveBeenCalledOnce();
  });

  it('moves the same tree between the popover and dock without reading folders twice', async () => {
    invoke
      .mockResolvedValueOnce({ path: workspace.projectPath, entries: [folder] })
      .mockResolvedValueOnce({ path: folder.path, entries: [file] });
    fixture.componentInstance.pinChanged.subscribe((pinned) => {
      fixture.componentRef.setInput('docked', pinned);
      fixture.componentRef.setInput('floating', !pinned);
    });
    await show();
    await click('.entry');
    await click('.pin');
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(root.querySelectorAll('aside .entry')).toHaveLength(2);
    await click('.pin');
    expect(root.querySelectorAll('[role="dialog"] .entry')).toHaveLength(2);
    expect(invoke).toHaveBeenCalledTimes(2);
    fixture.componentRef.setInput('canDock', false);
    fixture.detectChanges();
    expect(root.querySelector('.pin')).toBeNull();
    const close = vi.fn();
    fixture.componentInstance.closed.subscribe(close);
    await click('.close-files');
    expect(close).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(anchor);
  });

  it('reveals a nested file from preview and supports keyboard navigation and refresh', async () => {
    invoke.mockImplementation((_command, { path }) =>
      Promise.resolve({
        path: path || workspace.projectPath,
        entries: path ? [file] : [folder],
      }),
    );
    preview.revealInTree.set({ workspaceId: 'w', path: file.path });
    await show();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.getAttribute('title')).toBe(file.path);
    });
    const key = (key: string) => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      fixture.detectChanges();
    };
    key('ArrowLeft');
    expect(document.activeElement?.getAttribute('title')).toBe(folder.path);
    key('ArrowRight');
    expect(document.activeElement?.getAttribute('title')).toBe(file.path);
    await click('.reload');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(4));
    expect(root.querySelectorAll('.entry')).toHaveLength(2);
    await click('.collapse-all');
    expect(root.querySelectorAll('.entry')).toHaveLength(1);
  });

  it('keeps results flat over expanded folders and locates a nested file from its menu', async () => {
    invoke
      .mockResolvedValueOnce({ path: '/project', entries: [folder] })
      .mockResolvedValueOnce({ path: folder.path, entries: [file] })
      .mockResolvedValueOnce({ path: '/project', entries: [folder, file] });
    await show('docked');
    await click('.entry');
    await click('.filters');
    await click('[data-mode="fuzzy"]');
    const skip = root.querySelector<HTMLInputElement>('.exclusion input')!;
    skip.value = 'docs, *.log';
    skip.dispatchEvent(new Event('input'));
    const search = root.querySelector('input')!;
    search.value = 'sr';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelectorAll('.result')).toHaveLength(2);
    });
    expect(invoke).toHaveBeenLastCalledWith('search_project_files', {
      workspaceId: 'w', query: 'sr', options: { mode: 'fuzzy', exclude: 'docs, *.log' },
    }, undefined);
    root.querySelectorAll('.entry')[1].dispatchEvent(new MouseEvent('contextmenu'));
    fixture.detectChanges();
    await click('.file-actions .reveal');
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('title')).toBe(file.path));
    expect(search.value).toBe('');
    expect(root.querySelector('.result')).toBeNull();
    expect(preview.tabs()).toHaveLength(0);
  });

  it('recovers from an invalid expression and reveals a folder with the keyboard', async () => {
    invoke
      .mockResolvedValueOnce({ path: '/project', entries: [folder] })
      .mockRejectedValueOnce('invalid search regex')
      .mockResolvedValueOnce({ path: '/project', entries: [folder] });
    await show('docked');
    await click('.filters');
    await click('[data-mode="regex"]');
    const search = root.querySelector('input')!;
    search.value = '[';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/正则|regular expression/);
    });
    search.value = '^src';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.result .entry')).toBeTruthy();
    });
    root.querySelector('.result .entry')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('title')).toBe(folder.path));
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(search.value).toBe('');
    expect(preview.tabs()).toHaveLength(0);
  });

  it('searches unopened folders and restores the tree after clearing', async () => {
    invoke
      .mockResolvedValueOnce({ path: '/project', entries: [folder] })
      .mockResolvedValueOnce({ path: '/project', entries: [file] });
    await show();
    const input = root.querySelector('input')!;
    input.value = 'main';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.result .name')?.textContent).toBe('main.ts');
    });
    expect(invoke).toHaveBeenLastCalledWith(
      'search_project_files',
      { workspaceId: 'w', query: 'main' },
      undefined,
    );
    expect(root.querySelector('.parent')?.textContent).toBe('src');
    await click('.filter-box button');
    expect(root.querySelector('.entry')?.getAttribute('title')).toBe(folder.path);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('can retry and ignores a late response after changing projects', async () => {
    let finish!: (result: unknown) => void;
    invoke
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce({ entries: [] });
    await show();
    expect(root.textContent).toContain('offline');
    await click('.retry', false);
    fixture.componentRef.setInput('workspaceId', 'other');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.tree [role="status"]')).toBeNull();
    });
    await fixture.whenStable();
    finish({ entries: [folder] });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.textContent).not.toContain('src');
    expect(root.querySelector('.entry')).toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });
});
