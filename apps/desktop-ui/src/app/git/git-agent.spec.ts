import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import type { GitTask } from '../core/models/git-agent';
import type { TerminalSession } from '../core/models/workspace.models';
import { GitAgentComponent } from './git-agent';
import './git-workbench.i18n';

const repository = { available: true, branch: 'main', head: 'abcd1234', root: 'D:/Other', detached: false };
const agent: TerminalSession = {
  id: 'agent', runtimeRevision: 2, workingDirectory: 'd:/other/', name: 'Review',
  agentType: 'claude', shell: 'pwsh', model: 'default', branch: '', status: 'IDLE',
};
const send = vi.fn<(task: GitTask) => Promise<void>>();

describe('Git agent instructions', () => {
  beforeEach(() => {
    send.mockReset().mockResolvedValue(undefined);
    TestBed.inject(I18nService).setPreference('en');
  });

  function open(terminals: TerminalSession[], detached = false) {
    const fixture = TestBed.createComponent(GitAgentComponent);
    fixture.componentRef.setInput('workspace', { id: 'w', terminals });
    fixture.componentRef.setInput('repository', { ...repository, detached });
    fixture.componentRef.setInput('send', send);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const dialog = element.querySelector('dialog')!;
    dialog.showModal = vi.fn();
    dialog.close = vi.fn();
    element.querySelector<HTMLButtonElement>('.launch')!.click();
    fixture.detectChanges();
    return { fixture, dialog, submit: dialog.querySelector<HTMLButtonElement>('.primary')! };
  }

  it('only offers matching idle agents, retains edited templates and sends nothing before confirmation', async () => {
    const { fixture, dialog, submit } = open([
      { ...agent, id: 'other', workingDirectory: 'D:/Other/nested' },
      { ...agent, id: 'busy', status: 'RUNNING' },
      { ...agent, id: 'login', accountLogin: true },
      { ...agent, id: 'shell', agentType: 'shell' },
      agent,
    ]);
    const select = dialog.querySelector('select')!;
    expect(select.options).toHaveLength(2);
    expect(select.value).toBe('agent');
    const presets = dialog.querySelectorAll<HTMLButtonElement>('.templates button');
    presets[2].click();
    fixture.detectChanges();
    const prompt = dialog.querySelector('textarea')!;
    expect(prompt.value).toContain('staged changes only');
    prompt.value = 'Review only';
    prompt.dispatchEvent(new Event('input'));
    presets[0].click();
    fixture.detectChanges();
    presets[2].click();
    fixture.detectChanges();
    expect(prompt.value).toBe('Review only');
    expect(send).not.toHaveBeenCalled();
    submit.click();
    await fixture.whenStable();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agent: { id: 'agent', revision: 2 }, workspaceId: 'w', root: 'D:/Other',
      prompt: expect.stringMatching(/D:\/Other.*main.*abcd1234[\s\S]+Review only/),
    }));
    expect(dialog.close).toHaveBeenCalledOnce();
  });

  it('never silently switches to a new agent or a new branch while composing', () => {
    const { fixture, submit, dialog } = open([agent]);
    fixture.componentRef.setInput('workspace', { id: 'w', terminals: [] });
    fixture.detectChanges();
    expect(submit.disabled).toBe(true);
    expect(dialog.querySelector('[role=alert]')?.textContent).toContain('unavailable');
    fixture.componentRef.setInput('workspace', { id: 'w', terminals: [agent] });
    fixture.componentRef.setInput('repository', { ...repository, branch: 'release' });
    fixture.detectChanges();
    expect(submit.disabled).toBe(true);
    submit.click();
    expect(send).not.toHaveBeenCalled();
  });

  it('offers new Codex, disables branch operations on detached HEAD and keeps failures retryable', async () => {
    const { fixture, submit, dialog } = open([], true);
    const presets = dialog.querySelectorAll<HTMLButtonElement>('.templates button');
    expect(presets[3].disabled).toBe(true);
    expect(presets[4].disabled).toBe(true);
    expect(submit.textContent).toContain('Configure Codex');
    send.mockRejectedValueOnce(new Error('unavailable'));
    submit.click();
    await fixture.whenStable();
    expect(dialog.querySelector('[role=alert]')?.textContent).toContain('unavailable');
    expect(dialog.close).not.toHaveBeenCalled();
    submit.click();
    await fixture.whenStable();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ agent: null }));
    expect(dialog.close).toHaveBeenCalledOnce();
  });
});
