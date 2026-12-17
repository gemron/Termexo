import { describe, expect, it } from 'vitest';

import {
  promptAssetMatches,
  redactSensitiveContent,
  TerminalPromptCapture,
  type PromptAsset,
} from './prompt-assets';

describe('TerminalPromptCapture', () => {
  it('captures edits and commits a prompt without mixing terminal output', () => {
    const capture = new TerminalPromptCapture();

    capture.consume('helo');
    capture.consume('\u001b[D');
    capture.consume('l');
    const result = capture.consume('\r');

    expect(result.submitted).toEqual(['hello']);
    expect(result.draft).toBe('');
  });

  it('keeps newlines inside bracketed paste until the final submit', () => {
    const capture = new TerminalPromptCapture();
    capture.consume('\u001b[200~first\nsecond\u001b[201~');

    expect(capture.draft).toBe('first\nsecond');
    expect(capture.consume('\r').submitted).toEqual(['first\nsecond']);
  });

  it('supports readline deletion controls and Unicode characters', () => {
    const capture = new TerminalPromptCapture();
    capture.consume('修复 abc');
    capture.consume('\u0017');
    capture.consume('输入框');

    expect(capture.draft).toBe('修复 输入框');
    capture.consume('\u0003');
    expect(capture.draft).toBe('');
  });

  it('moves over full Unicode code points and deletes on both sides of a multiline paste', () => {
    const capture = new TerminalPromptCapture();
    capture.consume('\x1b[200~一🙂\n二🪴三\x1b[201~');
    capture.consume('\x1b[D\x7f');
    expect(capture.draft).toBe('一🙂\n二三');
    capture.consume('\x01\x1b[C\x1b[3~');
    expect(capture.draft).toBe('一\n二三');
    capture.consume('🙂\x1b[D\x1b[C\x0b');
    expect(capture.draft).toBe('一🙂');
    capture.consume('\x15inserted');
    expect(capture.consume('\r').submitted).toEqual(['inserted']);
  });

  it('frees the right number of code points after deleting a long pasted word', () => {
    const capture = new TerminalPromptCapture();
    const value = '🙂'.repeat(256 * 1024);
    capture.restore(value);
    expect(capture.consume('full').changed).toBe(false);
    expect(capture.consume('\x17').draft).toBe('');
    expect(capture.consume('\x1b[200~' + value + 'overflow\x1b[201~').draft).toBe(value);
    capture.consume('\x7f!');
    expect(capture.draft).toBe(value.slice(0, -2) + '!');
  });

  it('restores an unsent draft', () => {
    const capture = new TerminalPromptCapture();
    capture.restore('继续完成 V0.5');
    capture.consume('，并测试');
    expect(capture.draft).toBe('继续完成 V0.5，并测试');
  });
});

describe('prompt asset safety and search', () => {
  it('redacts common tokens and labeled secrets before persistence', () => {
    const result = redactSensitiveContent(
      'Authorization: Bearer abcdefghijklmnop api_key=sk-abcdefghijklmnop password="hunter22"',
    );

    expect(result.content).not.toContain('abcdefghijklmnop');
    expect(result.content).not.toContain('hunter22');
    expect(result.redactions).toBeGreaterThanOrEqual(2);
  });

  it('searches content, terminal name, and agent type case-insensitively', () => {
    const asset: PromptAsset = {
      id: '1',
      workspaceId: 'w1',
      terminalId: 't1',
      terminalName: 'Claude Review',
      agentType: 'claude',
      kind: 'history',
      content: 'Fix the composition cursor',
      redacted: false,
      favorite: false,
      pinned: false,
      createdAt: 1,
      updatedAt: 1,
    };

    expect(promptAssetMatches(asset, 'CURSOR')).toBe(true);
    expect(promptAssetMatches(asset, 'review')).toBe(true);
    expect(promptAssetMatches(asset, '  REVIEW  cursor Code  fix ')).toBe(true);
    expect(promptAssetMatches(asset, 'claude release')).toBe(false);
    expect(promptAssetMatches(asset, 'codex')).toBe(false);
  });
});
