import { Component, computed, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../core/i18n/i18n.service';
import {
  EMPTY_PROFILE,
  isPreset,
  mailError,
  mailPreset,
  withAddress,
  type MailEvent,
  type MailPreferences,
  type MailProfile,
  type MailRequest,
  type MailStatus,
} from '../core/models/email-notifications';
import { invoke } from '../core/services/backend-bridge';
import { RemoteConnectionService } from '../core/services/remote-connection.service';
import { runtimeMode } from '../core/services/tauri-runtime';
import { ThirdPartyNotificationsService } from '../core/services/third-party-notifications.service';
import { IconComponent } from '../shared/icon/icon';

@Component({
  selector: 'app-email-notifications-panel',
  imports: [FormsModule, IconComponent],
  templateUrl: './email-notifications-panel.html',
  styleUrl: './email-notifications-panel.scss',
})
export class EmailNotificationsPanelComponent {
  readonly remoteRequested = output<void>();
  private readonly credential = viewChild<ElementRef<HTMLInputElement>>('credential');
  private credentialFor: MailProfile | null = null;
  private readonly language = inject(I18nService);
  private readonly master = inject(ThirdPartyNotificationsService);
  protected readonly viewOnly = inject(RemoteConnectionService).readOnly;
  protected readonly mode = runtimeMode();
  protected readonly status = signal<MailStatus | null>(null);
  protected readonly editing = signal(false);
  protected readonly advanced = signal(false);
  protected readonly confirmRemoval = signal(false);
  protected readonly draft = signal<MailProfile>({ ...EMPTY_PROFILE });
  protected readonly preset = computed(() => mailPreset(this.draft().email));
  protected readonly recognized = computed(() => isPreset(this.draft()));
  protected readonly needServer = computed(
    () => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(this.draft().email.trim()) && !this.preset(),
  );
  protected readonly busy = signal<MailRequest['action'] | 'resume' | null>(null);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly english = computed(() => this.language.locale() !== 'zh-CN');
  protected readonly events: ReadonlyArray<{ key: MailEvent; zh: string; en: string }> = [
    { key: 'input', zh: '等待输入', en: 'Waiting for input' },
    { key: 'approval', zh: '待审批', en: 'Approval requested' },
    { key: 'errors', zh: '错误或限流', en: 'Errors or rate limits' },
    { key: 'completed', zh: '任务完成', en: 'Task completed' },
  ];
  protected readonly active = computed(() => {
    const state = this.status();
    return !!(state?.profile && state.preferences.enabled && state.masterEnabled);
  });

  constructor() {
    if (this.mode !== 'preview' && !this.viewOnly()) void this.reload();
  }
  protected t(zh: string, en: string): string {
    return this.english() ? en : zh;
  }
  protected errorText(error: unknown): string {
    return mailError(error, this.english());
  }
  protected time(at: number): string {
    return new Intl.DateTimeFormat(this.language.locale(), {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(at);
  }
  protected changeEmail(value: string): void {
    this.updateDraft(withAddress(this.draft(), value));
  }
  protected editProfile(value: Partial<MailProfile>): void {
    this.updateDraft({ ...this.draft(), ...value });
  }
  protected secretChanged(): void {
    this.clearFeedback();
    this.credentialFor = this.draft();
  }
  private updateDraft(profile: MailProfile): void {
    this.clearFeedback();
    this.draft.set(profile);
    const previous = this.credentialFor;
    if (!previous) return;
    const field = this.credential()?.nativeElement;
    const changedAccount = previous.email && profile.email.trim() !== previous.email.trim();
    const changedHost =
      previous.host && profile.host.trim().toLowerCase() !== previous.host.trim().toLowerCase();
    if (field?.value && (changedAccount || changedHost)) {
      field.value = '';
      this.credentialFor = null;
      this.error.set(
        this.t(
          '发件账号或服务器已更改，请重新输入授权码。',
          'The sender or SMTP host changed. Re-enter your app password.',
        ),
      );
    }
  }
  protected clearFeedback(): void {
    this.error.set('');
    this.message.set('');
  }
  protected edit(start: boolean): void {
    this.clearFeedback();
    this.confirmRemoval.set(false);
    this.credentialFor = null;
    const profile = this.status()?.profile;
    this.draft.set(
      profile
        ? {
            ...profile,
            recipient: profile.recipient === profile.email ? '' : profile.recipient,
            username: profile.username === profile.email ? '' : profile.username,
          }
        : { ...EMPTY_PROFILE },
    );
    this.advanced.set(
      !!profile &&
        (!isPreset(profile) ||
          profile.recipient !== profile.email ||
          profile.username !== profile.email),
    );
    this.editing.set(start);
  }
  protected async reload(): Promise<void> {
    await this.request({ action: 'read' });
  }
  protected async resume(): Promise<void> {
    if (this.busy()) return;
    this.busy.set('resume');
    this.clearFeedback();
    try {
      await this.master.setEnabled(true);
    } catch {
      this.error.set(
        this.t('恢复失败，请稍后重试。', 'Could not resume notifications. Try again.'),
      );
      return;
    } finally {
      this.busy.set(null);
    }
    await this.reload();
  }
  protected async bind(field: HTMLInputElement): Promise<void> {
    if (this.busy()) return;
    const settings = this.status();
    if (!settings?.masterEnabled) return;
    const profile = {
      ...this.draft(),
      email: this.draft().email.trim(),
      host: this.draft().host.trim(),
    };
    if (!profile.host || !profile.port) {
      this.advanced.set(true);
      this.error.set(this.errorText('invalid_smtp'));
      return;
    }
    let secret = field.value;
    if (this.recognized() && this.preset()?.name === 'Gmail') secret = secret.replaceAll(' ', '');
    if (!secret.trim()) {
      this.error.set(this.errorText('invalid_secret'));
      field.focus();
      return;
    }
    const preferences = { ...settings.preferences, enabled: true, english: this.english() };
    this.credentialFor = profile;
    if (await this.request({ action: 'bind', profile, secret, preferences })) {
      this.credentialFor = null;
      field.value = '';
      this.editing.set(false);
      this.advanced.set(false);
      this.draft.set({ ...EMPTY_PROFILE });
    }
  }
  protected toggle(key: MailEvent): void {
    const status = this.status();
    if (status) void this.change({ [key]: !status.preferences[key] });
  }
  protected async change(patch: Partial<MailPreferences>): Promise<void> {
    const settings = this.status();
    if (!settings) return;
    const preferences = { ...settings.preferences, ...patch };
    if (preferences.enabled && !this.events.some((e) => preferences[e.key])) {
      this.error.set(this.errorText('no_events'));
      return;
    }
    if (!settings.profile) {
      this.clearFeedback();
      this.status.set({ ...settings, preferences });
      return;
    }
    await this.request({ action: 'update', preferences });
  }
  protected async request(request: MailRequest): Promise<boolean> {
    if (this.busy() || this.viewOnly() || this.mode === 'preview') return false;
    this.busy.set(request.action);
    this.clearFeedback();
    try {
      const result = await invoke<MailStatus>('email_notifications', { request });
      const current = this.status();
      this.status.set(
        request.action === 'read' && current && !current.profile && !result.profile
          ? { ...result, preferences: current.preferences }
          : result,
      );
      this.confirmRemoval.set(false);
      switch (request.action) {
        case 'bind':
          this.message.set(
            this.t(
              '已启用邮箱通知。测试邮件已提交，请查看收件箱。',
              'Email enabled. Check your inbox for the test message.',
            ),
          );
          break;
        case 'test':
          this.message.set(
            this.t(
              '测试邮件已提交，请查看收件箱或垃圾邮件。',
              'Test sent. Check your inbox or spam folder.',
            ),
          );
          break;
        case 'update':
          this.message.set(this.t('通知设置已保存。', 'Notification settings saved.'));
          break;
        case 'unbind':
          this.edit(false);
          this.message.set(
            this.t(
              '已解除绑定，之前的快捷链接已失效。',
              'Mailbox disconnected. Previous links have expired.',
            ),
          );
          break;
      }
      return true;
    } catch (error) {
      this.error.set(this.errorText(error));
      return false;
    } finally {
      this.busy.set(null);
    }
  }
}
