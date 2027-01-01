import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PersonalMemoryService } from './personal-memory.service';
import {
  composeMemoryPreface,
  lessonFor,
  type MemoryDocument,
} from '../models/personal-memory.models';
import { PersonalMemoryEditorComponent } from '../../project/personal-memory-editor';
import { PersonalMemoryLocationComponent } from '../../dialogs/personal-memory-location';
import type { TodoTask } from '../models/todo.models';

const doc = (content: string, reviewOn: string | null = null): MemoryDocument => ({
  content,
  sha256: 'example',
  mtimeMs: 0,
  warnings: [],
  reviewOn,
});

const task = {
  id: 't42',
  projectId: 'p1',
  title: 'Review checkout',
  stage: 'verified',
  verifiedAt: 1000,
  validations: [{ createdAt: 1000, outcome: 'passed', note: 'Tested on a small phone' }],
} as TodoTask;

describe('Personal memory', () => {
  let memory: PersonalMemoryService;
  beforeEach(() => {
    TestBed.configureTestingModule({});
    memory = TestBed.inject(PersonalMemoryService);
  });

  it('keeps the two bodies intact without front matter, trimming or redaction', () => {
    const long = '记忆'.repeat(3100);
    const preface = composeMemoryPreface(
      doc('---\nscope: personal\n---\nAPI_KEY=exampletest\n', '2026-05-02'),
      doc('---\r\nscope: project\r\n---\r\n' + long),
      '2027-01-01',
    );
    expect(preface).toMatchObject({
      sensitive: true,
      overLimit: true,
      overdue: true,
      personal: true,
      currentProject: true,
    });
    expect(preface.text).toBe('API_KEY=exampletest\n\n\n' + long);
    expect(composeMemoryPreface(doc('普通内容\r\n下一行')).sensitive).toBe(false);
    expect(composeMemoryPreface(doc('x'.repeat(6000))).overLimit).toBe(false);
    expect(composeMemoryPreface(doc('---\nno closing')).text).toBe('---\nno closing');
  });

  it('binds explicit consent to one project and one execution only', () => {
    memory.select('1', { projectId: 'a', text: 'private' });
    expect(memory.selection('1', 'c')).toBeUndefined();
    expect(memory.consume('1', 'a')?.text).toBe('private');
    expect(memory.consume('1', 'a')).toBeUndefined();
  });

  it('creates a reviewed-task draft and only writes on explicit save', async () => {
    expect(lessonFor({ ...task, stage: 'completed' }, (k) => k, '')).toBeNull();
    expect(lessonFor({ ...task, verifiedAt: 2222 }, (k) => k, '')).toBeNull();
    await memory.save('p1', 'Prior note', null, '');
    const save = vi.spyOn(memory, 'save');
    const fixture = TestBed.createComponent(PersonalMemoryEditorComponent);
    fixture.componentRef.setInput('lesson', task);
    fixture.detectChanges();
    await fixture.whenStable();
    const editor = fixture.componentInstance;
    await vi.waitFor(() => expect(editor['loading']()).toBe(false));
    expect(editor['text']()).toContain('Prior note\n\n## Review checkout');
    expect(editor['text']()).toContain('Tested on a small phone');
    expect(editor['text']()).toContain('t42');
    expect(save).not.toHaveBeenCalled();
    fixture.destroy();
    expect((await memory.read('p1')).project?.content).toBe('Prior note');
    const again = TestBed.createComponent(PersonalMemoryEditorComponent);
    again.componentRef.setInput('lesson', task);
    again.detectChanges();
    await again.whenStable();
    await vi.waitFor(() => expect(again.componentInstance['dirty']()).toBe(true));
    await again.componentInstance['save']();
    expect(save).toHaveBeenCalledOnce();
    expect((await memory.read('p1')).project?.content).toContain('Tested on a small phone');
    expect((await memory.read('p2')).project?.content).toBe('');
  });

  it('refreshes on focus and compares every disk revision before overwrite or discard', async () => {
    const fixture = TestBed.createComponent(PersonalMemoryEditorComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const editor = fixture.componentInstance;
    await memory.save(undefined, 'disk1', null, '');
    window.dispatchEvent(new Event('focus'));
    await fixture.whenStable();
    expect(editor['text']()).toBe('disk1');
    editor['text'].set('mine');
    await memory.save(undefined, 'disk2', '1', '');
    await editor['refresh']();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toContain('mine');
    expect(dialog.textContent).toContain('disk2');
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog));
    editor['continueEditing']();
    fixture.detectChanges();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(fixture.nativeElement.querySelector('textarea')),
    );
    expect(editor['text']()).toBe('mine');
    await editor['save']();
    expect(editor['conflict']()?.diskContent).toBe('disk2');
    await memory.save(undefined, 'disk3', '2', '');
    await editor['save'](true);
    expect(editor['conflict']()?.diskContent).toBe('disk3');
    expect(editor['text']()).toBe('mine');
    await editor['save'](true);
    expect((await memory.read()).me.content).toBe('mine');
    expect(editor['dirty']()).toBe(false);
    editor['text'].set('my other edit');
    await memory.save(undefined, 'external', '4', '');
    await editor['save']();
    await editor['reloadDisk']();
    expect(editor['text']()).toBe('external');
    expect(editor['dirty']()).toBe(false);
    expect(editor['conflict']()).toBeNull();
  });

  it('asks for a mode and shows the Git warning before changing the directory', async () => {
    const fixture = TestBed.createComponent(PersonalMemoryLocationComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    const result = { ...(await memory.inspect()), directory: 'D:/work/notes', insideGitRepo: true };
    vi.spyOn(memory, 'inspect').mockResolvedValue(result);
    const change = vi.spyOn(memory, 'change').mockResolvedValue(result);
    component['begin'](result.directory);
    await component['apply']();
    expect(change).not.toHaveBeenCalled();
    expect(component['destination']()?.insideGitRepo).toBe(true);
    component['mode'].set('switch');
    await component['apply']();
    expect(change).toHaveBeenCalledWith(result.directory, 'switch', '~/TermexoMemory');
  });
});
