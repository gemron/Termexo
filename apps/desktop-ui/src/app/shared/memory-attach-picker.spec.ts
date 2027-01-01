import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalMemoryService } from '../core/services/personal-memory.service';
import { MemoryAttachPickerComponent } from './memory-attach-picker';
import { LaunchDialogShellComponent } from '../dialogs/launch-dialog-shell';

describe('Opt-in personal memory', () => {
  let memory: PersonalMemoryService;
  beforeEach(async () => {
    TestBed.configureTestingModule({});
    memory = TestBed.inject(PersonalMemoryService);
    await memory.save(undefined, 'My note', null, '');
    await memory.save('A', 'Do not show project A elsewhere', null, '');
    await memory.save('C', 'Only project C', null, '');
  });

  it('revokes selection when switching projects, including out-of-order reads', async () => {
    const fixture = TestBed.createComponent(MemoryAttachPickerComponent);
    const component = fixture.componentInstance;
    fixture.componentRef.setInput('agent', 'claude');
    fixture.componentRef.setInput('projectId', 'A');
    fixture.detectChanges();
    await vi.waitFor(() => expect(component['summary']()?.text).toContain('project A'));
    fixture.detectChanges();
    const choice = () => fixture.nativeElement.querySelector('[type=checkbox]') as HTMLInputElement;
    expect(choice().checked).toBe(false);
    choice().click();
    fixture.detectChanges();
    expect(component.current()?.text).toContain('project A');
    const a = await memory.read('A');
    let finish!: (data: typeof a) => void;
    vi.spyOn(memory, 'read').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const earlier = component['refresh']();
    fixture.componentRef.setInput('projectId', 'C');
    fixture.detectChanges();
    expect(component.current()).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('project A');
    await vi.waitFor(() => expect(component['summary']()?.text).toContain('project C'));
    finish(a);
    await earlier;
    fixture.detectChanges();
    expect(choice().checked).toBe(false);
    choice().click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('pre').textContent).toBe(
      'My note\n\nOnly project C',
    );
    expect(fixture.nativeElement.textContent).not.toContain('project A');
    await memory.save('C', 'changed', '3', '');
    await component['refresh']();
    expect(component.current()).toBeNull();
    expect(component['changed']()).toBe(true);
  });

  it('keeps the complete long preface and disables unsupported empty launches', async () => {
    const text = 'api_key=very_secret\n' + '字'.repeat(6001);
    await memory.save(undefined, text, '1', '');
    const fixture = TestBed.createComponent(MemoryAttachPickerComponent);
    fixture.componentRef.setInput('agent', 'opencode');
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance['summary']()?.text).toBe(text));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input').disabled).toBe(true);
    fixture.componentRef.setInput('hasTask', true);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('input').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.warn')).toHaveLength(2);
    expect(fixture.nativeElement.querySelector('pre').textContent).toBe(text);
  });

  it.each(['claude', 'codex', 'pi', 'grok'])(
    'only passes reviewed memory for a new %s session',
    async (agentType) => {
      const fixture = TestBed.createComponent(LaunchDialogShellComponent);
      const component = fixture.componentInstance;
      for (const [key, value] of Object.entries({
        icon: 'play',
        heading: 'New',
        detecting: 'Loading',
        installation: { agentType, healthy: true },
        canLaunch: true,
      }))
        fixture.componentRef.setInput(key, value);
      const launch = vi.fn();
      component.launched.subscribe(launch);
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('input[type=checkbox]')).toBeTruthy();
      });
      component['submit']();
      expect(launch).toHaveBeenLastCalledWith(undefined);
      fixture.nativeElement.querySelector('input[type=checkbox]').click();
      component['submit']();
      expect(launch).toHaveBeenLastCalledWith('My note');
      fixture.componentRef.setInput('resuming', true);
      fixture.detectChanges();
      component['submit']();
      expect(launch).toHaveBeenLastCalledWith(undefined);
    },
  );
});
