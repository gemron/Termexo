import { describe, expect, it } from 'vitest';

import { TerminalPromptCapture } from './prompt-assets';
import {
  TERMINAL_CLEAR_INPUT_KEY,
  TERMINAL_SUBMIT_KEY,
  bracketedPaste,
  terminalPromptWrites,
} from './terminal-input';

describe('terminalPromptWrites', () => {
  it('inserts a large paste in the middle of a draft and waits for an actual Enter', () => {
    const capture = new TerminalPromptCapture();
    const suffix = 'z'.repeat(90_000);
    const data = '中文🙂\n'.repeat(35_000);
    capture.restore(suffix);
    capture.consume('\x01');
    const result = capture.consume(bracketedPaste(data));
    expect(result.submitted).toEqual([]);
    expect(result.draft).toBe(data + suffix);
    expect(capture.consume('\r').submitted).toEqual([data + suffix]);
  });

  it('caps the draft mirror at a code point boundary without swallowing the next key', () => {
    const capture = new TerminalPromptCapture();
    const result = capture.consume(bracketedPaste('🙂'.repeat(300_000)));
    expect(result.draft).toBe('🙂'.repeat(256 * 1024));
    expect(capture.consume('\r').submitted).toEqual([result.draft]);
  });

  it('keeps the clear key, the paste and the submit in separate writes', () => {
    const writes = terminalPromptWrites('first\nsecond', true);

    expect(writes).toEqual([
      TERMINAL_CLEAR_INPUT_KEY,
      bracketedPaste('first\nsecond'),
      TERMINAL_SUBMIT_KEY,
    ]);
    expect(writes.filter((write) => write.includes(TERMINAL_SUBMIT_KEY))).toEqual([
      TERMINAL_SUBMIT_KEY,
    ]);
  });

  it('omits the submit when the prompt is only being restored into the input', () => {
    const writes = terminalPromptWrites('draft', false);

    expect(writes).toEqual([TERMINAL_CLEAR_INPUT_KEY, bracketedPaste('draft')]);
  });

  it('delivers a multi-line prompt as the single submission an agent input replays', () => {
    const prompt = 'task\n\nsecond line';
    const capture = new TerminalPromptCapture();

    let result = capture.consume('leftover');
    for (const write of terminalPromptWrites(prompt, true)) {
      result = capture.consume(write);
    }

    expect(result.submitted).toEqual([prompt]);
    expect(result.draft).toBe('');
  });

  it('normalizes line endings and drops control characters the input cannot represent', () => {
    expect(bracketedPaste('lineone\r\nline two')).toBe(bracketedPaste('lineone\nline two'));
    expect(bracketedPaste(`kept${TERMINAL_CLEAR_INPUT_KEY}text`)).toContain('kepttext');
  });
});
