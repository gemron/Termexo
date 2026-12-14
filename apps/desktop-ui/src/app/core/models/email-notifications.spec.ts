import { describe, expect, it } from 'vitest';
import { EMPTY_PROFILE, isPreset, mailError, mailPreset, withAddress } from './email-notifications';

describe('host email settings', () => {
  it('identifies only exact supported email domains and resets old credentials on domain changes', () => {
    for (const [email, host, port] of [
      ['USER@QQ.COM', 'smtp.qq.com', 465],
      ['me@163.com', 'smtp.163.com', 465],
      ['a@126.com', 'smtp.126.com', 465],
      ['sample@gmail.com', 'smtp.gmail.com', 465],
      ['joe@icloud.com', 'smtp.mail.me.com', 587],
    ] as const) {
      const profile = withAddress(EMPTY_PROFILE, email);
      expect(profile.host).toBe(host);
      expect(profile.port).toBe(port);
      expect(isPreset(profile)).toBe(true);
      expect(isPreset({ ...profile, host: 'another.test' })).toBe(false);
    }
    expect(mailPreset('me@qq.com.evil.invalid')).toBeNull();
    expect(mailPreset('x@x@qq.com')).toBeNull();
    const custom = withAddress(
      { ...EMPTY_PROFILE, email: 'me@qq.com', username: 'old', host: 'smtp.qq.com' },
      'me@company.invalid',
    );
    expect(custom.host).toBe('');
    expect(custom.username).toBe('');
    expect(withAddress({ ...custom, host: 'custom.invalid' }, 'x@company.invalid').host).toBe(
      'custom.invalid',
    );
  });
  it('never exposes raw server responses or password errors', () => {
    expect(mailError('auth_failed', false)).toContain('授权码');
    expect(mailError(new Error('confidential'), true)).not.toContain('confidential');
    expect(mailError('host echoed secret', true)).not.toContain('secret');
  });
});
