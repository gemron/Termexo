export type MailSecurity = 'tls' | 'starttls';
export interface MailProfile {
  email: string;
  recipient: string;
  username: string;
  host: string;
  port: number;
  security: MailSecurity;
}
export interface MailPreferences {
  enabled: boolean;
  input: boolean;
  approval: boolean;
  errors: boolean;
  completed: boolean;
  includeLink: boolean;
  english: boolean;
}
export type MailEvent = 'input' | 'approval' | 'errors' | 'completed';
export interface MailStatus {
  profile: MailProfile | null;
  preferences: MailPreferences;
  origin: string | null;
  masterEnabled: boolean;
  last: { at: number; error: string | null; test: boolean; linked: boolean } | null;
}
export type MailRequest =
  | { action: 'read' | 'test' | 'unbind' }
  | { action: 'bind'; profile: MailProfile; secret: string; preferences: MailPreferences }
  | { action: 'update'; preferences: MailPreferences };

export const EMPTY_PROFILE: MailProfile = {
  email: '',
  recipient: '',
  username: '',
  host: '',
  port: 465,
  security: 'tls',
};

interface Preset {
  name: string;
  host: string;
  security: MailSecurity;
  port: number;
}
const qq: Preset = { name: 'QQ', host: 'smtp.qq.com', port: 465, security: 'tls' };
const gmail: Preset = { name: 'Gmail', host: 'smtp.gmail.com', port: 465, security: 'tls' };
const icloud: Preset = {
  name: 'iCloud',
  host: 'smtp.mail.me.com',
  port: 587,
  security: 'starttls',
};
const PRESETS = new Map<string, Preset>([
  ['qq.com', qq],
  ['foxmail.com', qq],
  ['163.com', { name: '163', host: 'smtp.163.com', port: 465, security: 'tls' }],
  ['126.com', { name: '126', host: 'smtp.126.com', port: 465, security: 'tls' }],
  ['yeah.net', { name: 'Yeah', host: 'smtp.yeah.net', port: 465, security: 'tls' }],
  ['gmail.com', gmail],
  ['googlemail.com', gmail],
  ['icloud.com', icloud],
  ['me.com', icloud],
  ['mac.com', icloud],
]);

/** Never guess an SMTP destination from an arbitrary email domain. */
export function mailPreset(email: string): Preset | null {
  const parts = email.trim().toLowerCase().split('@');
  return parts.length === 2 && parts[0] ? (PRESETS.get(parts[1]) ?? null) : null;
}

export function withAddress(previous: MailProfile, email: string): MailProfile {
  const oldDomain = previous.email.trim().toLowerCase().split('@')[1];
  const newDomain = email.trim().toLowerCase().split('@')[1];
  if (oldDomain === newDomain) return { ...previous, email };
  const preset = mailPreset(email);
  return {
    ...previous,
    email,
    host: preset?.host ?? '',
    port: preset?.port ?? 465,
    security: preset?.security ?? 'tls',
    username: '',
  };
}

export function isPreset(profile: MailProfile): boolean {
  const preset = mailPreset(profile.email);
  return (
    !!preset &&
    preset.host === profile.host &&
    preset.port === profile.port &&
    preset.security === profile.security
  );
}

const ERRORS: Record<string, readonly [string, string]> = {
  invalid_email: ['请检查发件和收件邮箱地址。', 'Check the sender and recipient addresses.'],
  invalid_smtp: [
    '请填写 SMTP 主机名和端口，主机名无需协议前缀。',
    'Enter an SMTP hostname and port without a URL prefix.',
  ],
  invalid_secret: [
    '请输入邮箱客户端授权码或应用专用密码。',
    'Enter a client authorization code or app password.',
  ],
  no_events: [
    '至少选择一项提醒，或直接暂停邮箱通知。',
    'Choose at least one event, or pause email notifications.',
  ],
  paused: [
    '第三方通知已暂停，请先恢复总开关。',
    'External notifications are paused. Turn them back on first.',
  ],
  auth_failed: [
    '验证未通过。请检查 SMTP 是否开启，使用新生成的授权码或应用专用密码。',
    'Authentication failed. Enable SMTP and check your app password or authorization code.',
  ],
  tls_failed: [
    '无法建立安全连接，请检查主机名、证书、端口和加密方式。',
    'Check the SMTP host, certificate, port and encryption mode.',
  ],
  smtp_busy: [
    '发信服务暂时不可用或已限流，请稍后重试。',
    'The mail server is busy or rate limited. Try again later.',
  ],
  smtp_refused: [
    '发信服务拒绝了邮件。请检查授权码、发信权限及收件地址。',
    'The server rejected this message. Check credentials, sender permissions and recipient.',
  ],
  connection_failed: [
    '未能连接发信服务。请检查网络、SMTP 主机、端口和加密方式。',
    'Check network access, SMTP host, port and encryption.',
  ],
  timeout: [
    '等待邮件服务器超时。请先查看收件箱，再决定是否重试。',
    'The mail server timed out. Check the inbox before retrying.',
  ],
  credential_unavailable: [
    '无法访问主机的凭据存储。请先解锁或恢复凭据库，再重新绑定。',
    'Unlock or restore the host credential store, then reconnect the mailbox.',
  ],
  storage_failed: [
    '无法保存或读取主机上的通知设置，请检查数据目录。',
    'Cannot access notification settings. Check the host data directory.',
  ],
  busy: [
    '正在处理上次操作，请稍后刷新。',
    'A previous request is still in progress. Refresh shortly.',
  ],
  secure_connection_required: [
    '请通过 HTTPS 或安全中继连接后设置邮箱。',
    'Use HTTPS or a secure relay to configure email.',
  ],
  not_bound: ['邮箱尚未绑定，请刷新设置。', 'No mailbox is connected. Refresh settings.'],
  queue_full: [
    '邮件积压，部分提醒未发送。请检查发信服务。',
    'Some notifications could not be queued. Check the mail service.',
  ],
  events_failed: [
    '读取 Agent 事件失败，请检查主机数据目录。',
    'Cannot read agent events. Check the host data directory.',
  ],
};

export function mailError(error: unknown, english: boolean): string {
  const key = typeof error === 'string' ? error : '';
  const message = Object.hasOwn(ERRORS, key) ? ERRORS[key] : null;
  return (
    message?.[english ? 1 : 0] ??
    (english
      ? 'Could not complete the request. Check your host connection and version.'
      : '操作未完成，请检查主机连接和版本后重试。')
  );
}
