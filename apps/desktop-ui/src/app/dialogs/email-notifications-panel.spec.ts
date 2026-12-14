import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nService } from '../core/i18n/i18n.service';
import type { MailStatus, MailRequest } from '../core/models/email-notifications';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { EmailNotificationsPanelComponent } from './email-notifications-panel';

const invoke = vi.fn();
const viewOnly = signal(false);
let saved: MailStatus;

describe('email notifications through settings', () => {
  beforeEach(() => {
    viewOnly.set(false);
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke }, configurable: true });
    saved = {
      profile: null,
      preferences: {
        enabled: true,
        input: true,
        approval: true,
        errors: true,
        completed: false,
        includeLink: true,
        english: false,
      },
      origin: null,
      masterEnabled: true,
      last: null,
    };
    invoke
      .mockReset()
      .mockImplementation(async (cmd: string, { request }: { request: MailRequest }) => {
        expect(cmd).toBe('email_notifications');
        if (request.action === 'bind') {
          saved = {
            ...saved,
            profile: {
              ...request.profile,
              recipient: request.profile.recipient || request.profile.email,
            },
            preferences: request.preferences,
          };
        }
        if (request.action === 'update') saved = { ...saved, preferences: request.preferences };
        if (request.action === 'unbind') saved = { ...saved, profile: null };
        return saved;
      });
    TestBed.configureTestingModule({
      providers: [
        { provide: I18nService, useValue: { locale: signal('zh-CN') } },
        { provide: RemoteConnectionService, useValue: { readOnly: viewOnly } },
      ],
    });
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
  });
  async function render() {
    const fixture = TestBed.createComponent(EmailNotificationsPanelComponent);
    const el = fixture.nativeElement as HTMLElement;
    const flush = async () => {
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance['busy']()).toBeNull(), {
        interval: 5,
      });
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await flush();
    function fill(selector: string, value: string) {
      const field = el.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    }
    function button(text: string): HTMLButtonElement {
      return Array.from(el.querySelectorAll('button')).find((b) => b.textContent.includes(text))!;
    }
    return { el, fill, button, flush };
  }
  it('uses two fields, tests before enabling and never refills a saved password', async () => {
    const { el, fill, button, flush } = await render();
    expect(el.querySelectorAll('input')).toHaveLength(2);
    fill('[name=email]', 'sample@qq.com');
    expect(el.textContent).toContain('smtp.qq.com');
    fill('[type=password]', 'fixture-only');
    button('任务完成').click();
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    button('测试并启用').click();
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(saved.profile?.host).toBe('smtp.qq.com');
    expect(saved.profile?.recipient).toBe('sample@qq.com');
    expect(saved.preferences.completed).toBe(true);
    expect(el.textContent).toContain('已启用');
    expect(el.querySelector('[type=password]')).toBeNull();
    button('重新绑定').click();
    await flush();
    expect(el.querySelector<HTMLInputElement>('[type=password]')?.value).toBe('');
    button('取消').click();
    await flush();
    el.querySelector<HTMLButtonElement>('[aria-label="启用邮箱通知"]')!.click();
    await flush();
    expect(saved.preferences.enabled).toBe(false);
    button('解除绑定').click();
    await flush();
    expect(saved.profile).not.toBeNull();
    button('确认解除').click();
    await flush();
    expect(saved.profile).toBeNull();
    expect(el.textContent).toContain('已解除绑定');
  });
  it('reveals custom server fields and recovers from an auth error without losing the draft', async () => {
    const { el, fill, button, flush } = await render();
    fill('[name=email]', 'sender@example.org');
    await flush();
    fill('[name=host]', 'smtp.example.org');
    fill('[name=recipient]', 'to@example.org');
    fill('[type=password]', 'dummy');
    expect(el.querySelector('form')?.checkValidity()).toBe(true);
    invoke.mockRejectedValueOnce('auth_failed');
    button('测试并启用').click();
    await flush();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('验证未通过');
    expect(saved.profile).toBeNull();
    expect(el.querySelector<HTMLInputElement>('[name=host]')?.value).toBe('smtp.example.org');
    fill('[type=password]', 'new-sample');
    button('测试并启用').click();
    await flush();
    expect(saved.profile?.recipient).toBe('to@example.org');
    expect(el.querySelector('[role=alert]')).toBeNull();
  });
  it('requires a fresh credential after changing a sender or SMTP destination', async () => {
    const { el, fill, button, flush } = await render();
    fill('[name=email]', 'sender@qq.com');
    fill('[type=password]', 'demo-only');
    button('高级设置').click();
    await flush();
    fill('[name=recipient]', 'other@example.org');
    const field = el.querySelector<HTMLInputElement>('[type=password]')!;
    expect(field.value).toBe('demo-only');
    fill('[name=host]', 'smtp.example.org');
    expect(field.value).toBe('');
    expect(el.querySelector('[role=alert]')?.textContent).toContain('重新输入');
    fill('[type=password]', 'demo-only');
    fill('[name=email]', 'different@qq.com');
    expect(field.value).toBe('');
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('does not request host addresses or settings on a read-only connection', async () => {
    viewOnly.set(true);
    const { el } = await render();
    expect(el.textContent).toContain('只读连接');
    expect(invoke).not.toHaveBeenCalled();
    expect(el.querySelector('input')).toBeNull();
  });
  it('respects a paused master switch and explains the secure link', async () => {
    saved = { ...saved, origin: 'https://relay.example.org/d/device/', masterEnabled: false };
    const { el, button } = await render();
    expect(el.textContent).toContain('15 分钟');
    expect(el.textContent).toContain('https://relay.example.org/d/device/');
    expect(button('测试并启用').disabled).toBe(true);
  });
  it('shows retry when loading fails, then returns to the normal form', async () => {
    invoke.mockRejectedValueOnce('storage_failed');
    const { el, button, flush } = await render();
    expect(el.querySelector('[role=alert]')).not.toBeNull();
    button('重试').click();
    await flush();
    expect(el.querySelector('[role=alert]')).toBeNull();
    expect(button('测试并启用')).toBeTruthy();
  });
});
