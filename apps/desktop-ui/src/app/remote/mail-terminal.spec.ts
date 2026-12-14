import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import { RemoteBridgeClient } from '../core/services/remote-bridge-client';
import { forgetMailLink } from './mail-link';
import { MAIL_LINK, MailTerminalComponent } from './mail-terminal';

describe('email terminal quick reply', () => {
  const id = 'm'.repeat(22);
  const resume = 'r'.repeat(43);
  afterEach(() => {
    TestBed.resetTestingModule();
    forgetMailLink(id);
    vi.restoreAllMocks();
  });

  async function render(valid = true) {
    const link = { id, secret: valid ? 's'.repeat(43) : null };
    TestBed.configureTestingModule({
      providers: [
        { provide: MAIL_LINK, useValue: link },
        { provide: I18nService, useValue: { locale: signal('zh-CN') } },
      ],
    });
    const opening = vi.spyOn(RemoteBridgeClient.prototype, 'setToken').mockImplementation(function (
      this: RemoteBridgeClient,
    ) {
      this['mail']?.ready({
        resume,
        terminal: 'Claude',
        workspace: 'Example',
        agent: 'Agent',
        remainingMs: 15 * 60000,
      });
      this['setState']('ready', null);
    });
    const send = vi.fn().mockResolvedValue(null);
    const invoke = vi
      .spyOn(RemoteBridgeClient.prototype, 'invoke')
      .mockImplementation(async (command, args) => {
        if (command === 'mail_screen')
          return { sequence: 1, text: 'Waiting for reply\n<unsafe>text</unsafe>' };
        if (command === 'mail_reply') return send(args);
        throw new Error('unexpected command');
      });
    const fixture = TestBed.createComponent(MailTerminalComponent);
    const root = fixture.nativeElement as HTMLElement;
    async function flush() {
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance['sending']()).toBe(false), {
        interval: 5,
      });
      await fixture.whenStable();
      fixture.detectChanges();
    }
    await flush();
    const input = root.querySelector('textarea')!;
    const button = root.querySelector<HTMLButtonElement>('button.primary')!;
    function write(value: string) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    }
    const state = (s: 'ready' | 'unauthorized' | 'reconnecting') =>
      fixture.componentInstance['client']['setState'](s, null);
    return { root, fixture, input, button, write, send, opening, invoke, flush, state, link };
  }
  it('does not start a session for a missing or expired credential', async () => {
    const { root, opening, invoke } = await render(false);
    expect(root.textContent).toContain('快捷访问已结束');
    expect(root.querySelector('textarea')).toBeNull();
    expect(opening).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('renders terminal text literally and only submits deliberate replies', async () => {
    const { root, input, button, write, send, flush, link } = await render();
    expect(link.secret).toBeNull();
    expect(root.querySelector('pre')?.textContent).toContain('<unsafe>text</unsafe>');
    expect(root.querySelector('unsafe')).toBeNull();
    expect(button.disabled).toBe(true);
    write('继续');
    for (const args of [{ isComposing: true }, { shiftKey: true }]) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...args }));
    }
    expect(send).not.toHaveBeenCalled();
    const key = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    input.dispatchEvent(key);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(key.defaultPrevented).toBe(true);
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith({ action: 'text', text: '继续' });
    expect(input.value).toBe('');
    expect(root.textContent).toContain('已发送到终端');
    root.querySelector<HTMLButtonElement>('[aria-label="向下"]')!.click();
    await flush();
    expect(send).toHaveBeenLastCalledWith({ action: 'down', text: '' });
  });
  it('retains drafts while offline or uncertain, never resends, and erases the page on revocation', async () => {
    const { root, state, button, input, write, send, flush } = await render();
    write('未发出的回复');
    state('reconnecting');
    await flush();
    expect(button.disabled).toBe(true);
    expect(root.textContent).toContain('草稿已保留');
    expect(input.value).toBe('未发出的回复');
    state('ready');
    await flush();
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error('lost response'));
    button.click();
    await flush();
    expect(input.value).toBe('未发出的回复');
    expect(root.textContent).toContain('未确认送达');
    expect(send).toHaveBeenCalledTimes(1);
    expect(Object.values(sessionStorage).some((v) => String(v).includes(resume))).toBe(true);
    state('unauthorized');
    await flush();
    expect(root.textContent).toContain('快捷访问已结束');
    expect(root.textContent).not.toContain('Waiting for reply');
    expect(root.querySelector('textarea')).toBeNull();
    expect(Object.values(sessionStorage).some((v) => String(v).includes(resume))).toBe(false);
  });
  it('does not erase a newer draft when the last reply is acknowledged', async () => {
    const { root, button, input, write, send, flush } = await render();
    let resolve!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    write('first');
    button.click();
    write('second');
    expect(button.disabled).toBe(true);
    resolve();
    await flush();
    expect(input.value).toBe('second');
    expect(root.querySelector('textarea')).not.toBeNull();
  });
  it('expires the open view on return from a background tab', async () => {
    const { root, flush } = await render();
    const future = Date.now() + 16 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(future);
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(root.textContent).toContain('快捷访问已结束');
    expect(root.querySelector('pre')).toBeNull();
  });
});
